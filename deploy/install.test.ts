// install.sh against a temp HOME and a fake systemctl: nothing real is touched.
import { tmpDir } from "../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A copy of the installer and unit template as a "checkout" at `<root>/<dirName>`, plus a temp HOME with a token. */
function setup(dirName = "repo", opts: { token?: boolean } = {}) {
  const root = tmpDir("hw-install-");
  const repo = join(root, dirName);
  mkdirSync(join(repo, "deploy"), { recursive: true });
  mkdirSync(join(repo, "dist", "web"), { recursive: true });
  cpSync(join(REPO, "deploy", "install.sh"), join(repo, "deploy", "install.sh"));
  cpSync(join(REPO, "deploy", "herdr-webui.service"), join(repo, "deploy", "herdr-webui.service"));
  writeFileSync(join(repo, "dist", "web", "index.html"), "<html></html>");
  const home = join(root, "home");
  mkdirSync(join(home, ".config", "herdr-webui"), { recursive: true });
  if (opts.token !== false) writeFileSync(join(home, ".config", "herdr-webui", "token.hash"), "x");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\necho \"$@\" >> \"$HOME/systemctl.log\"\n");
  chmodSync(join(bin, "systemctl"), 0o755);
  const unit = join(home, ".config", "systemd", "user", "herdr-webui.service");
  const run = (nodeBinDir?: string) => spawnSync("bash", [join(repo, "deploy", "install.sh")], {
    env: { PATH: `${nodeBinDir ?? ""}:${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home }, encoding: "utf8",
  });
  return { root, repo, home, unit, bin, run };
}

test("installs the unit with substituted paths and never enables or starts it", () => {
  const s = setup("repo");
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    const unit = readFileSync(s.unit, "utf8");
    assert.ok(unit.includes(`ExecStart="${process.execPath}" "${s.repo}/src/server/main.ts"`));
    assert.ok(unit.includes("Environment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json"));
    assert.ok(unit.includes(`Environment=PATH=%h/.local/bin:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`)); // no pi-node dir
    assert.ok(!unit.includes("@@"));
    assert.equal(readFileSync(join(s.home, "systemctl.log"), "utf8").trim(), "--user daemon-reload"); // no enable/start
    assert.equal(existsSync(`${s.unit}.tmp`), false);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test("the unit has the required limits and NoNewPrivileges", () => {
  const unit = readFileSync(join(REPO, "deploy", "herdr-webui.service"), "utf8");
  assert.match(unit, /^KillMode=control-group$/m);
  assert.match(unit, /^TasksMax=200$/m);
  assert.match(unit, /^MemoryMax=1G$/m);
  // the flag stays on the app itself; the sessions it starts are separate transient units without it
  assert.match(unit, /^NoNewPrivileges=yes$/m);
});

test("the unit and the README no longer claim that the app never starts a session", () => {
  const unit = readFileSync(join(REPO, "deploy", "herdr-webui.service"), "utf8");
  const readme = readFileSync(join(REPO, "deploy", "README.md"), "utf8");
  for (const text of [unit, readme]) {
    assert.doesNotMatch(text, /never starts a herdr session/i);
    assert.doesNotMatch(text, /the app starts no sessions/i);
  }
  // the sessions are transient services of their own, not children of the app unit
  assert.match(unit, /systemd-run --user --collect/);
  assert.match(readme, /herdr-webui-<name>-<8 hex>\.service/);
  assert.match(readme, /KillMode=control-group/); // documented for the web-started sessions
  // the app spawns herdr, systemd-run and systemctl - not only herdr
  assert.doesNotMatch(unit, /spawns only the herdr binary/);
  assert.doesNotMatch(readme, /spawns only this binary/);
});

test("the README documents the lifecycle config keys", () => {
  const readme = readFileSync(join(REPO, "deploy", "README.md"), "utf8");
  for (const key of ["sessionPath", "sessionNamePrefix", "systemdRunBin", "systemctlBin"]) {
    assert.ok(readme.includes(`\`${key}\``), `README must document ${key}`);
  }
  // the secrets pitfall and the leftovers of a crashed create are documented
  assert.match(readme, /Secrets in web-started panes/);
  assert.match(readme, /list-units 'herdr-webui-\*\.service'/);
  // the example must show the linuxbrew directory and the default must be named as containing it
  assert.match(readme, /"sessionPath": "[^"]*\.linuxbrew\/bin/);
  assert.match(readme, /default: the app's `PATH` plus `~\/\.linuxbrew\/bin`/);
  // the pane is the user's bash: the pane does not run "the launcher found in sessionPath"
  assert.doesNotMatch(readme, /launcher found in `sessionPath`/);
  // LANG/XDG_CONFIG_HOME are only passed when the app's value is non-empty
  assert.match(readme, /\[--setenv=LANG\]/);
});

test("the README documents the lifecycle requirements, the audit events and the smoke test", () => {
  const readme = readFileSync(join(REPO, "deploy", "README.md"), "utf8");
  // requirements: unified cgroup v2 and a running user manager
  assert.match(readme, /\/sys\/fs\/cgroup\/cgroup\.controllers/);
  assert.match(readme, /systemctl --user is-system-running/);
  // the lifecycle audit events and their fields
  for (const event of ["session_new", "session_start", "session_delete", "session_stop_failed", "session_new_cleanup", "_refused"]) {
    assert.ok(readme.includes(event), `README must mention ${event}`);
  }
  assert.match(readme, /line per second/); // the refusal limiter
  assert.match(readme, /Never\*\* the directory/);
  // every lifecycle event logs the session name under the key `name`
  assert.match(readme, /the session name \(`name`\)/);
  assert.doesNotMatch(readme, /log it as `session`/);
  // the shutdown behaviour is described as the code implements it: refuse first, then drain
  assert.match(readme, /refuses first, then drains/);
  assert.match(readme, /waits up to \*\*15 s\*\*/);
  assert.match(readme, /refused with `busy`/);
  assert.match(readme, /no new connection and no new WebSocket upgrade is accepted/);
  assert.match(readme, /second\*\* SIGINT\/SIGTERM during the drain exits at once/);
  // a planned restart drains the running operations, a crash does not
  assert.match(readme, /waits up to \*\*15 s\*\*/);
  assert.match(readme, /running session without/); // a workspace is missing: the server runs, no agent in it
  // the smoke test under the installed unit
  assert.match(readme, /journalctl --user -u herdr-webui -o cat/);
  assert.match(readme, /"event":"session_new"/);
});

test("refuses without dist/web or token.hash", () => {
  const noToken = setup("repo", { token: false });
  try {
    const r = noToken.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No login token/);
    rmSync(join(noToken.repo, "dist"), { recursive: true });
    assert.match(noToken.run().stderr, /dist\/web is missing/);
    assert.equal(existsSync(noToken.unit), false);
  } finally { rmSync(noToken.root, { recursive: true, force: true }); }
});

for (const [label, dirName] of [["&", "re&po"], ["|", "re|po"], ["space", "re po"], ["%", "re%po"], ["$", "re$po"]] as const) {
  test(`a repo path with '${label}' is refused and an installed unit stays byte-identical`, () => {
    const s = setup(dirName);
    try {
      mkdirSync(dirname(s.unit), { recursive: true });
      writeFileSync(s.unit, "# existing unit\n[Service]\nExecStart=/bin/true\n");
      const before = readFileSync(s.unit);
      const r = s.run();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /refusing path/);
      assert.deepEqual(readFileSync(s.unit), before);
      assert.equal(existsSync(`${s.unit}.tmp`), false);
    } finally { rmSync(s.root, { recursive: true, force: true }); }
  });
}

test("a node path with a special character is refused, an old Node is refused, the existing unit stays", () => {
  const s = setup();
  try {
    mkdirSync(dirname(s.unit), { recursive: true });
    writeFileSync(s.unit, "# existing unit\n");
    const before = readFileSync(s.unit);
    const odd = join(s.root, "no&de");
    mkdirSync(odd);
    writeFileSync(join(odd, "node"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    chmodSync(join(odd, "node"), 0o755);
    let r = s.run(odd);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /refusing path/);
    const old = join(s.root, "oldnode");
    mkdirSync(old);
    writeFileSync(join(old, "node"), "#!/bin/sh\ncase \"$*\" in *process.exit*) exit 1;; *) echo 20.0.0;; esac\n");
    chmodSync(join(old, "node"), 0o755);
    r = s.run(old);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Node >= 22\.18/);
    assert.deepEqual(readFileSync(s.unit), before);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test("a missing config.json is a note with the next step, not an error; a present one gives no note", () => {
  const s = setup();
  try {
    let r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /config\.json not found.*herdrBin/);
    writeFileSync(join(s.home, ".config", "herdr-webui", "config.json"), '{"herdrBin":"/opt/herdr"}');
    r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /config\.json not found/);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test("a node that resolves to a relative path (relative PATH entry) is refused", () => {
  const s = setup();
  try {
    mkdirSync(join(s.root, "rel"));
    writeFileSync(join(s.root, "rel", "node"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    chmodSync(join(s.root, "rel", "node"), 0o755);
    const r = spawnSync("bash", [join(s.repo, "deploy", "install.sh")], { cwd: s.root, env: { PATH: `rel:${s.bin}:/usr/bin:/bin`, HOME: s.home }, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not an absolute path/);
    assert.equal(existsSync(s.unit), false);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

// ---- [lc109] the fixed-copy release: app/current, and the saved old unit ---------------------------------------------------------------

/** A release folder <home>/.local/share/herdr-webui/app/releases/<id> (what deploy builds) and the `current` link to it. */
function release(s: ReturnType<typeof setup>, id = "0123456789ab") {
  const app = join(s.home, ".local", "share", "herdr-webui", "app");
  const dir = join(app, "releases", id);
  mkdirSync(join(dir, "deploy"), { recursive: true });
  mkdirSync(join(dir, "src", "server"), { recursive: true });
  mkdirSync(join(dir, "dist", "web"), { recursive: true });
  cpSync(join(REPO, "deploy", "install.sh"), join(dir, "deploy", "install.sh"));
  cpSync(join(REPO, "deploy", "herdr-webui.service"), join(dir, "deploy", "herdr-webui.service"));
  writeFileSync(join(dir, "src", "server", "main.ts"), "");
  writeFileSync(join(dir, "dist", "web", "index.html"), "<html></html>");
  const current = join(app, "current");
  rmSync(current, { force: true });
  symlinkSync(join("releases", id), current);
  return { app, dir, current };
}
const runsFrom = (unit: string, dir: string): void => {
  assert.ok(unit.includes(`ExecStart="${process.execPath}" "${dir}/src/server/main.ts"`), unit);
  assert.match(unit, new RegExp(`^WorkingDirectory=${dir}$`, "m"));
};

test("[lc109] with app/current the unit runs app/current, from the checkout (no dist/web needed there) and from a release folder", () => {
  const s = setup();
  try {
    const rel = release(s);
    rmSync(join(s.repo, "dist"), { recursive: true });
    for (const script of [join(s.repo, "deploy", "install.sh"), join(rel.dir, "deploy", "install.sh"), join(rel.current, "deploy", "install.sh")]) {
      rmSync(s.unit, { force: true });
      const r = spawnSync("bash", [script], { env: { PATH: `${s.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: s.home }, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      runsFrom(readFileSync(s.unit, "utf8"), rel.current); // the LINK path: the next deploy moves it, not the unit
      assert.ok(r.stdout.includes(rel.current), "says what the unit runs");
    }
    assert.deepEqual([...new Set(readFileSync(join(s.home, "systemctl.log"), "utf8").trim().split("\n"))], ["--user daemon-reload"], "starts nothing");
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test("[lc109] a current link that is not a usable release stops: the unit stays, nothing falls back to the checkout", () => {
  // `back` and `deploy` refuse a dangling or non-link current, so only "remove it" gets the user out; `back` is the way out of a release that lacks files
  const remove = /is not a release link: remove \S+\/app\/current, then run \S+\/deploy\/setup\.sh deploy \(or install\.sh again to run from the checkout\)/;
  const back = /is not a usable release: run '\S+\/deploy\/setup\.sh back'/;
  const cases: [string, RegExp, (rel: ReturnType<typeof release>) => void][] = [
    ["dangling link", remove, (rel) => rmSync(rel.dir, { recursive: true })],
    ["no main.ts", back, (rel) => rmSync(join(rel.dir, "src"), { recursive: true })],
    ["no dist/web", back, (rel) => rmSync(join(rel.dir, "dist"), { recursive: true })],
    ["not a link", remove, (rel) => { rmSync(rel.current); cpSync(rel.dir, rel.current, { recursive: true }); }],
  ];
  for (const [label, says, breakIt] of cases) {
    const s = setup();
    try {
      const rel = release(s);
      mkdirSync(dirname(s.unit), { recursive: true });
      writeFileSync(s.unit, "# existing unit\n");
      breakIt(rel);
      const r = s.run();
      assert.equal(r.status, 1, label);
      assert.match(r.stderr, says, label);
      assert.equal(readFileSync(s.unit, "utf8"), "# existing unit\n", label);
      assert.equal(existsSync(`${s.unit}.prev`), false, label);
      assert.equal(existsSync(join(s.home, "systemctl.log")), false, label);
    } finally { rmSync(s.root, { recursive: true, force: true }); }
  }
});

test("[lc109] the old unit is saved byte for byte as .prev; a first install has none", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    assert.equal(existsSync(`${s.unit}.prev`), false, "nothing to save");
    const old = "# hand-edited unit\n[Service]\nExecStart=/bin/true\n";
    writeFileSync(s.unit, old);
    release(s);
    assert.equal(s.run().status, 0);
    assert.equal(readFileSync(`${s.unit}.prev`, "utf8"), old);
    assert.notEqual(readFileSync(s.unit, "utf8"), old);
    assert.equal(existsSync(`${s.unit}.prev.tmp`), false);
    // a second run writes the same unit: .prev must still hold the hand-edited one, not a copy of ours
    assert.equal(s.run().status, 0);
    assert.equal(readFileSync(`${s.unit}.prev`, "utf8"), old);
    assert.equal(existsSync(`${s.unit}.tmp`), false);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});

test("[lc109] a release under a HOME with a character the unit cannot hold is refused", () => {
  const s = setup();
  try {
    const odd = join(s.root, "ho me");
    cpSync(s.home, odd, { recursive: true });
    release({ ...s, home: odd });
    const r = spawnSync("bash", [join(s.repo, "deploy", "install.sh")], { env: { PATH: `${s.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: odd }, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /refusing path/);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});


test("[w99197bf0-b2] install.sh accepts setup.code in place of token.hash", () => {
  const s = setup("repo", { token: false });
  try {
    writeFileSync(join(s.home, ".config", "herdr-webui", "setup.code"), "{}", { mode: 0o600 });
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(s.unit), true);
  } finally { rmSync(s.root, { recursive: true, force: true }); }
});
