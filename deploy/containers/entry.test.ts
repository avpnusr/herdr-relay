// deploy/containers: entry.sh, team-run.sh, the Containerfile and build.sh ([lc35] T15, [lc40] T1). Nothing here starts a container or touches the
// network: entry.sh runs under bash with recorder stubs on PATH (socat, herdr); the source rows read the files. bridge.sh: bridge.test.ts. The real image build and a smoke run are deploy/containers/build.sh + smoke.sh (run by hand and at T20).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)));
const ENTRY = join(DIR, "entry.sh");
const BUILD = join(DIR, "build.sh");
const BRIDGE = join(DIR, "bridge.sh");
const NODE = process.execPath;
const which = (n: string): string => {
  for (const d of ["/usr/bin", "/bin", "/usr/local/bin", "/usr/sbin", "/sbin"]) if (existsSync(join(d, n))) return join(d, n);
  throw new Error(`${n} not found`);
};
const mk = (prefix: string): string => tmpDir(prefix);
const put = (file: string, text: string, mode = 0o755): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); chmodSync(file, mode); };

// ---- entry.sh -------------------------------------------------------------------------------------------------------

/**
 * entry.sh waits for a listener on 127.0.0.1:3128 (/proc/net/tcp). The rows run it inside a PRIVATE network namespace (`unshare -Urn`, lo brought up),
 * so they never see or collide with a foreign listener on the host's 3128 (another test run, a real proxy) and are safe under the parallel suite.
 * Where an unprivileged user namespace or `ip` is unavailable the rows fall back to the host namespace and skip when 3128 is busy.
 */
const UNSHARE = (() => { try { return which("unshare"); } catch { return undefined; } })();
const IP = (() => { try { return which("ip"); } catch { return undefined; } })();
const ISOLATED = UNSHARE !== undefined && IP !== undefined && spawnSync(UNSHARE, ["-Urn", "true"], { stdio: "ignore" }).status === 0;
const portFree = (): Promise<boolean> => ISOLATED ? Promise.resolve(true) : new Promise((res) => {
  const s = createServer();
  s.once("error", () => res(false));
  s.listen(3128, "127.0.0.1", () => s.close(() => res(true)));
});

interface Rig { root: string; entry: string; bin: string; log: string; run(args: string[], env?: Record<string, string>): ReturnType<typeof spawnSync>; cleanup(): void }
/**
 * entry.sh is copied with its two absolute paths rewritten: the herdr exec target becomes a recorder and /proc/net/tcp stays real.
 * `socatMode`: "listen" = a node stub that records argv and really listens on 127.0.0.1:3128 for ~4 s; "exit" = exits at once (every time);
 * "idle" = alive, never listens; "flaky" = the FIRST call exits at once, later calls listen (entry.sh must restart it).
 */
function rig(socatMode: "listen" | "exit" | "idle" | "flaky"): Rig {
  const root = mk("hw-entry-");
  const bin = join(root, "bin");
  const log = join(root, "calls.log");
  const herdr = join(root, "herdr-stub");
  put(herdr, `#!/bin/sh\necho "herdr $*" >> "${log}"\n`);
  const socat =
    socatMode === "exit" ? `#!/bin/sh\necho "socat $*" >> "${log}"\nexit 3\n`
    : socatMode === "idle" ? `#!/bin/sh\necho "socat $*" >> "${log}"\nexec sleep 4\n`
    : `#!${NODE}\nconst fs = require("fs");\nfs.appendFileSync(${JSON.stringify(log)}, "socat " + process.argv.slice(2).join(" ") + "\\n");\n${socatMode === "flaky" ? `const seen = ${JSON.stringify(join(root, "socat.seen"))}; if (!fs.existsSync(seen)) { fs.writeFileSync(seen, "1"); process.exit(3); }\n` : ""}const s = require("net").createServer(); s.listen(3128, "127.0.0.1"); setTimeout(() => process.exit(0), 4000);\n`;
  put(join(bin, "socat"), socat);
  for (const t of ["bash", "grep", "sleep"]) symlinkSync(which(t), join(bin, t));
  const entry = join(root, "entry.sh");
  const src = readFileSync(ENTRY, "utf8");
  assert.ok(src.includes("/usr/local/bin/herdr --session"), "the exec target is the documented absolute path");
  put(entry, src.replace("/usr/local/bin/herdr", herdr));
  return {
    root, entry, bin, log,
    // stdout/stderr go to FILES: the supervisor loop of a successful run outlives entry.sh and would hold a pipe open forever
    run: (args, env = {}) => {
      const out = openSync(join(root, "stdout.txt"), "w"), err = openSync(join(root, "stderr.txt"), "w");
      try {
        const argv = ISOLATED ? [UNSHARE!, ["-Urn", "bash", "-c", `${IP!} link set lo up; exec bash "$0" "$@"`, entry, ...args]] as const : ["bash", [entry, ...args]] as const;
        const r = spawnSync(argv[0], argv[1], { env: { PATH: bin, ...env }, stdio: ["ignore", out, err], timeout: 90_000 });
        return { ...r, stdout: readFileSync(join(root, "stdout.txt"), "utf8"), stderr: readFileSync(join(root, "stderr.txt"), "utf8") } as ReturnType<typeof spawnSync>;
      } finally { closeSync(out); closeSync(err); }
    },
    // the supervisor loop of a successful run outlives entry.sh (it is the forwarder's restarter): stop it by its script path
    cleanup: () => { spawnSync("pkill", ["-f", entry]); spawnSync("pkill", ["-f", join(bin, "socat")]); rmSync(root, { recursive: true, force: true }); },
  };
}

test("entry.sh: a valid name starts socat with exactly the documented argv, THEN execs herdr --session <name> server, silently", async (t) => {
  if (!(await portFree())) return t.skip("127.0.0.1:3128 is in use on this host and no private network namespace is available");
  const r = rig("listen");
  try {
    const res = r.run(["my-session.1"], { CLAUDE_CODE_OAUTH_TOKEN: "fake-claude-token-0000" });
    assert.equal(res.status, 0, String(res.stderr));
    assert.deepEqual(readFileSync(r.log, "utf8").trim().split("\n"), [
      "socat TCP-LISTEN:3128,fork,bind=127.0.0.1,reuseaddr UNIX-CONNECT:/run/hw/net/p.sock",
      "herdr --session my-session.1 server",
    ]);
    assert.equal(res.stdout, "");
    assert.equal(res.stderr, "");
    assert.ok(!String(res.stdout + res.stderr).includes("fake-claude-token"), "the token is never echoed");
  } finally { r.cleanup(); }
});

test("entry.sh: an invalid session name exits 2 and starts nothing", () => {
  const r = rig("exit");
  try {
    for (const bad of ["", "../x", "a b", "-x", ".hidden", "a..b", "a/b", "x".repeat(65), "a\nb", "a;b", "$HOME"]) {
      const res = r.run([bad]);
      assert.equal(res.status, 2, `name ${JSON.stringify(bad)}: status ${res.status} ${res.stderr}`);
      assert.match(String(res.stderr), /invalid session name/);
      assert.ok(!existsSync(r.log), `name ${JSON.stringify(bad)}: nothing may be started`);
    }
    assert.equal(r.run([]).status, 2, "no argument");
  } finally { r.cleanup(); }
});

test("entry.sh: the longest valid name (64) is accepted by the name rule", async (t) => {
  if (!(await portFree())) return t.skip("127.0.0.1:3128 is in use on this host and no private network namespace is available");
  const r = rig("listen");
  try {
    const name = `a${"b".repeat(63)}`;
    assert.equal(r.run([name]).status, 0);
    assert.match(readFileSync(r.log, "utf8"), new RegExp(`herdr --session ${name} server`));
  } finally { r.cleanup(); }
});

test("entry.sh: a socat that keeps exiting (restarted every second) never listens -> exit 1 after the ~10 s window and herdr is NOT exec'd", async (t) => {
  if (!(await portFree())) return t.skip("127.0.0.1:3128 is in use on this host and no private network namespace is available");
  const r = rig("exit");
  try {
    const res = r.run(["s1"]);
    assert.equal(res.status, 1, String(res.stderr));
    assert.match(String(res.stderr), /did not start/);
    const log = readFileSync(r.log, "utf8");
    assert.ok(!log.includes("herdr"), "herdr must not start without the forwarder");
    // the supervisor loop outlives entry.sh until cleanup(): poll (condition-based) for its second spawn instead of reading the log once
    const socatLines = (): number => readFileSync(r.log, "utf8").split("\n").filter((l) => l.startsWith("socat ")).length;
    for (let i = 0; i < 300 && socatLines() < 2; i++) await new Promise((res) => setTimeout(res, 100));
    assert.ok(socatLines() >= 2, "the supervisor restarted socat");
  } finally { r.cleanup(); }
});

test("entry.sh: a socat that dies once is restarted by the supervisor and the session starts (exit 0, socat twice, then herdr)", async (t) => {
  if (!(await portFree())) return t.skip("127.0.0.1:3128 is in use on this host and no private network namespace is available");
  const r = rig("flaky");
  try {
    const res = r.run(["s1"]);
    assert.equal(res.status, 0, String(res.stderr));
    const lines = readFileSync(r.log, "utf8").trim().split("\n");
    assert.equal(lines.filter((l) => l.startsWith("socat ")).length, 2, lines.join("|"));
    assert.equal(lines.at(-1), "herdr --session s1 server");
  } finally { r.cleanup(); }
});

test("entry.sh: a socat that stays alive but never listens -> exit 1 after the ~10 s window, herdr NOT exec'd", async (t) => {
  if (!(await portFree())) return t.skip("127.0.0.1:3128 is in use on this host and no private network namespace is available");
  const r = rig("idle");
  try {
    const t0 = Date.now();
    const res = r.run(["s1"]);
    const ms = Date.now() - t0;
    assert.equal(res.status, 1, String(res.stderr));
    assert.match(String(res.stderr), /did not start/);
    assert.ok(ms >= 9000 && ms < 80_000, `waited ${ms} ms (the window is ~10 s; the upper bound only proves it does not wait forever)`);
    assert.ok(!readFileSync(r.log, "utf8").includes("herdr"));
  } finally { r.cleanup(); }
});

test("source rows: entry.sh has set -eu, no eval, no set -x, no env dump, only quoted expansions", () => {
  const src = readFileSync(ENTRY, "utf8");
  const code = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /^set -eu$/m);
  assert.match(code, /^while :; do\n  socat TCP-LISTEN:3128,fork,bind=127\.0\.0\.1,reuseaddr UNIX-CONNECT:\/run\/hw\/net\/p\.sock \|\| true\n  sleep 1\ndone &$/m, "the forwarder is supervised");
  assert.ok(!/\beval\b/.test(code), "no eval");
  assert.ok(!/set -[a-z]*x/.test(code), "no xtrace");
  assert.ok(!/\b(env|printenv|export -p)\b/.test(code), "never dumps the environment");
  assert.ok(!/echo[^\n]*\$/.test(code.replace(/echo "entry: [^$\n]*"/g, "")), "no echo of a variable");
  // every $var / ${var} is inside double quotes (the quoted segments are blanked, then no `$name` may remain)
  const unquoted = code.split("\n").map((l) => l.replace(/"[^"]*"/g, '""')).filter((l) => /\$[A-Za-z_{]/.test(l));
  assert.deepEqual(unquoted, [], `unquoted expansions: ${unquoted.join(" | ")}`);
  if (spawnSync("sh", ["-c", "command -v shellcheck"]).status === 0) {
    const sc = spawnSync("shellcheck", [ENTRY, TEAM_RUN, BUILD, BRIDGE, join(DIR, "smoke.sh")], { encoding: "utf8" });
    assert.equal(sc.status, 0, sc.stdout + sc.stderr);
  }
});

test("source rows: the Containerfile pins the base by digest, builds user agent from the build args, installs no sudo/sshd, no curl|sh, no remote ADD", () => {
  const cf = readFileSync(join(DIR, "Containerfile"), "utf8");
  const code = cf.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /^ARG BASE=docker\.io\/library\/debian:13-slim@sha256:[0-9a-f]{64}$/m);
  assert.match(code, /^FROM \$\{BASE\}$/m);
  assert.match(code, /^ARG UID=\d+$/m);
  assert.match(code, /^ARG GID=\d+$/m);
  assert.match(code, /groupadd -g "\$\{GID\}" agent/);
  assert.match(code, /useradd -u "\$\{UID\}" -g "\$\{GID\}" -m -d \/home\/agent -s \/bin\/bash agent/);
  assert.match(code, /bash git openssh-client ca-certificates curl procps socat jq/);
  assert.ok(!/\b(sudo|openssh-server|catatonit|sshd)\b/.test(code), "no sudo/sshd/catatonit");
  assert.ok(!/\|\s*(sh|bash)\b/.test(code), "no curl | sh");
  assert.ok(!/^\s*ADD\s+https?:/im.test(code), "no ADD of remote content");
  assert.ok(!/^(CMD|ENTRYPOINT|USER)\b/m.test(code), "no CMD / ENTRYPOINT / USER (the run template names entry.sh and --user)");
  assert.match(code, /^COPY entry\.sh \/usr\/local\/bin\/entry\.sh$/m);
  assert.ok(!/(TOKEN|SECRET|PASSWORD|KEY)=/i.test(code), "no secret in the image");
  assert.match(readFileSync(join(DIR, ".containerignore"), "utf8"), /^\*\n!entry\.sh\n!team-run\.sh\n?$/);
});

test("source rows: build.sh refuses root, passes the uid/gid build args, tags localhost/herdr-webui-agent, prints the digest", () => {
  const b = readFileSync(BUILD, "utf8");
  assert.match(b, /refusing to build as root/);
  assert.match(b, /--build-arg "UID=\$uid" --build-arg "GID=\$gid"/);
  assert.match(b, /tag="localhost\/herdr-webui-agent"/);
  assert.match(b, /\{\{\.Digest\}\}/);
  assert.match(b, /dpkg-query -W/);
  assert.ok(!/\bsudo\b/.test(b));
  // a bad tag is refused before podman is looked for
  const r = spawnSync("bash", [BUILD, "--tag", "Bad Tag;x"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(String(r.stderr), /not a valid image name/);
});

// ---- team-run.sh ([lc40] T1) ---------------------------------------------------------------------------------------------

const TEAM_RUN = join(DIR, "team-run.sh");
interface TeamRig { root: string; script: string; log: string; run(args: string[]): ReturnType<typeof spawnSync>; cleanup(): void }
/** team-run.sh is copied with its `/usr/bin/timeout` replaced by a recorder (argv, HERDR_BIN, cwd) that exits with the code in `code`. */
function teamRig(code = 0): TeamRig {
  const root = mk("hw-teamrun-");
  const log = join(root, "calls.log");
  const stub = join(root, "timeout-stub");
  put(stub, `#!/bin/sh\n{ echo "argv $*"; echo "herdr_bin $HERDR_BIN"; echo "cwd $(pwd -P)"; } >> "${log}"\nexit ${code}\n`);
  const src = readFileSync(TEAM_RUN, "utf8");
  assert.ok(src.includes("/usr/bin/timeout -s TERM -k 2"), "the documented absolute timeout path");
  const script = join(root, "team-run.sh");
  put(script, src.replace("/usr/bin/timeout", stub));
  return { root, script, log, run: (args) => spawnSync("/bin/bash", [script, ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" }), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("team-run.sh: valid arguments exec the timeout line byte-exactly, in the project dir, with HERDR_BIN, and pass the exit code through", () => {
  for (const code of [0, 3, 124]) {
    const r = teamRig(code);
    try {
      const dir = join(r.root, "proj");
      mkdirSync(dir);
      const real = realpathSync(dir);
      const res = r.run(["s1", "backend,tests", "120", real]);
      assert.equal(res.status, code, String(res.stderr));
      assert.deepEqual(readFileSync(r.log, "utf8").trim().split("\n"), [
        `argv -s TERM -k 2 120 /bin/bash /opt/hw/team/herdr-team-full.sh up --session s1 --dir ${real} --roles backend,tests`,
        "herdr_bin /usr/local/bin/herdr",
        `cwd ${real}`,
      ]);
      assert.equal(res.stdout, "");
    } finally { r.cleanup(); }
  }
});

test("team-run.sh: every invalid argument exits 2 with one fixed line and execs nothing", () => {
  const r = teamRig();
  try {
    const dir = join(r.root, "proj");
    mkdirSync(dir);
    const real = realpathSync(dir);
    const link = join(r.root, "link");
    symlinkSync(real, link);
    const sixteen = Array.from({ length: 16 }, (_, i) => `r${i}`).join(",");
    const rows: { name: string; args: string[] }[] = [
      { name: "argc 3", args: ["s1", "a", "5"] },
      { name: "argc 5", args: ["s1", "a", "5", real, "x"] },
      { name: "argc 0", args: [] },
      ...["", "-x", "a..b", "x".repeat(65), "a b", "a/b", "$HOME"].map((s) => ({ name: `session ${JSON.stringify(s)}`, args: [s, "a", "5", real] })),
      ...["", "Backend", "a,,b", "a,", ",a", `${sixteen},extra`, `a${"b".repeat(20)}`, "1a", "a b", "a;b"].map((x) => ({ name: `roles ${JSON.stringify(x)}`, args: ["s1", x, "5", real] })),
      ...["0", "601", "1e3", "-1", " 5", "5 ", "", "05", "5\n", "1000"].map((d) => ({ name: `deadline ${JSON.stringify(d)}`, args: ["s1", "a", d, real] })),
      ...["rel/dir", "", "/a/../b", `${real} x`, join(r.root, "missing"), link, `${real}/`, "/tmp/a;b"].map((d) => ({ name: `dir ${JSON.stringify(d)}`, args: ["s1", "a", "5", d] })),
    ];
    for (const row of rows) {
      const res = r.run(row.args);
      assert.equal(res.status, 2, `${row.name}: status ${res.status} ${res.stderr}`);
      assert.equal(String(res.stderr).trim().split("\n").length, 1, `${row.name}: one line: ${res.stderr}`);
      assert.match(String(res.stderr), /^team-run: /);
      assert.ok(!existsSync(r.log), `${row.name}: nothing may be exec'd`);
    }
    // the boundaries that ARE valid: 16 roles of 20 chars, deadline 1 and 600, a 64-char session
    for (const [s, ro, d] of [["a".repeat(64), Array.from({ length: 16 }, () => `a${"b".repeat(19)}`).join(","), "600"], ["s", "a", "1"]]) {
      assert.equal(r.run([s, ro, d, real]).status, 0, `${s.length}/${d}`);
    }
  } finally { r.cleanup(); }
});

test("source rows: team-run.sh has set -eu, no eval/setsid/pid file/xtrace, only quoted expansions, ends in the exec of the timeout line", () => {
  const src = readFileSync(TEAM_RUN, "utf8");
  assert.match(src, /^#!\/bin\/bash\n/);
  const code = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /^set -eu$/m);
  assert.ok(!/\beval\b/.test(code), "no eval");
  assert.ok(!/\bsetsid\b/.test(code), "no setsid");
  assert.ok(!/\.pid\b|\bpidfile\b/i.test(code), "no pid file");
  assert.ok(!/set -[a-z]*x/.test(code), "no xtrace");
  assert.ok(!/\b(env|printenv|export -p)\b/.test(code), "never dumps the environment");
  const unquoted = code.split("\n").map((l) => l.replace(/"[^"]*"/g, '""')).filter((l) => /\$[A-Za-z_{]/.test(l));
  assert.deepEqual(unquoted, [], `unquoted expansions: ${unquoted.join(" | ")}`);
  assert.equal(code.trim().split("\n").at(-1), 'exec /usr/bin/timeout -s TERM -k 2 "$deadline" /bin/bash /opt/hw/team/herdr-team-full.sh up --session "$s" --dir "$dir" --roles "$roles"');
  assert.equal(statSync(TEAM_RUN).mode & 0o111, 0o111, "executable in the repo (the Containerfile also chmods it)");
  assert.equal(spawnSync("bash", ["-n", TEAM_RUN]).status, 0);
});

test("source rows: the image has jq, copies team-run.sh at 0755, carries the image-rev label; smoke.sh checks all three; the build context allows the file", () => {
  const code = readFileSync(join(DIR, "Containerfile"), "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.match(code, /bash git openssh-client ca-certificates curl procps socat jq/);
  assert.match(code, /^COPY team-run\.sh \/usr\/local\/bin\/team-run\.sh$/m);
  assert.match(code, /chmod 0755 \/usr\/local\/bin\/entry\.sh \/usr\/local\/bin\/team-run\.sh/);
  assert.match(code, /^LABEL herdr-webui\.image-rev="2"$/m);
  const smoke = readFileSync(join(DIR, "smoke.sh"), "utf8");
  assert.match(smoke, /jq --version/);
  assert.match(smoke, /test -x \/usr\/local\/bin\/team-run\.sh/);
  assert.match(smoke, /herdr-webui\.image-rev/);
  assert.match(readFileSync(join(DIR, ".containerignore"), "utf8"), /^\*\n!entry\.sh\n!team-run\.sh\n?$/);
});
