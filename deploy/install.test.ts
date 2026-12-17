// install.sh against a temp HOME and a fake systemctl: nothing real is touched.
import { tmpDir } from "../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
