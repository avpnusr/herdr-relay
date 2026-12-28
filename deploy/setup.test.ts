// [lc41] T8: the setup door (deploy/setup.sh) and its pull block (deploy/setup-pull.sh) against a throwaway checkout fixture. HOME is a temp dir in
// every run, node is a stub that records what the door hands it, nothing real (units, ports, the owner's config) is touched. The wizard's own
// handlers (install/update/adopt) are NOT exercised here: the door only has to exec cli.ts with the right arguments, the lock and a clean env.
import { initToken, rotateToken } from "../src/server/auth.ts";
import { tmpDir } from "../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitDaemonAvailable, homeHash, makeCheckout, SRC, type Checkout } from "./setup.fixture.ts";

const DEPLOY = dirname(fileURLToPath(import.meta.url));
const DOOR_SRC = readFileSync(join(DEPLOY, "setup.sh"), "utf8");
const PULL_SRC = readFileSync(join(DEPLOY, "setup-pull.sh"), "utf8");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "/usr/bin/bash";
const FLOCK = "/usr/bin/flock";
// a FAKE key, assembled at run time so secret scanners never see a key-shaped literal in the source
const CANARY_KEY = ["CANARY", "OLLAMA", "KEY", "9f3a2c"].join("-");
const REAL_NODE = process.execPath;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what: string, fn: () => boolean, ms = 8000): Promise<void> => {
  for (let t = 0; t < ms; t += 25) { if (fn()) return; await sleep(25); }
  throw new Error(`timed out waiting for ${what}`);
};

/** The stub node the door resolves: `-e` probes answer per `probe` (real = forward to the real node), anything else is the wizard exec and is recorded. */
function stubNode(co: Checkout, probe: "ok" | "old" | "real" = "ok", dir?: string): string {
  const body = `if [ "$1" = -e ]; then
  ${probe === "real" ? `exec "${REAL_NODE}" "$@"` : probe === "old" ? "exit 1" : "exit 0"}
fi
{
  echo "argv $*"
  echo "argv0 $0"
  echo "NODE_OPTIONS=\${NODE_OPTIONS-<unset>}"
  echo "NODE_PATH=\${NODE_PATH-<unset>}"
  echo "LOCK_FD=\${HERDR_SETUP_LOCK_FD-<unset>}"
  echo "CONFIG=\${HERDR_WEBUI_CONFIG-<unset>}"
  echo "fd9=$(readlink /proc/$$/fd/9 2>/dev/null || echo none)"
  echo "pid $$"
} > "${co.root}/node.rec"
[ -z "$NODE_STUB_SLEEP" ] || exec sleep "$NODE_STUB_SLEEP"
exit \${NODE_STUB_EXIT:-0}`;
  return co.stub("node", body, dir);
}
const rec = (co: Checkout): string => (existsSync(join(co.root, "node.rec")) ? readFileSync(join(co.root, "node.rec"), "utf8") : "");
const recArgv = (co: Checkout): string => /^argv (.*)$/m.exec(rec(co))?.[1] ?? "(node not run)";
const recPid = (co: Checkout): number => Number(/^pid (\d+)$/m.exec(rec(co))?.[1]);

const door = (co: Checkout): string => join(co.repo, "deploy", "setup.sh");
const doorEnv = (co: Checkout, extra: Record<string, string> = {}): Record<string, string> => ({ PATH: co.path, HOME: co.home, ...extra });
const run = (co: Checkout, args: string[], extra: Record<string, string> = {}): SpawnSyncReturns<string> =>
  spawnSync(BASH, [door(co), ...args], { env: doorEnv(co, extra), cwd: co.root, encoding: "utf8", input: "", timeout: 60_000 });
const lockFile = (co: Checkout): string => join(co.home, ".config", "herdr-webui", ".setup.lock");
const lockFree = (co: Checkout): boolean => spawnSync(FLOCK, ["-n", lockFile(co), "true"]).status === 0;
const withCo = async (opts: Parameters<typeof makeCheckout>[0], fn: (co: Checkout) => Promise<void> | void): Promise<void> => {
  const co = await makeCheckout(opts);
  try { await fn(co); } finally { co.cleanup(); }
};

// ---- door-only rows ----------------------------------------------------------------------------------------------------------------------

test("--help is answered by the door with no node on PATH and starts nothing", async () => {
  await withCo({ git: false }, (co) => {
    const r = run(co, ["--help"], { PATH: join(co.root, "nowhere") });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /usage: setup\.sh \[install\|update\|status\|adopt\]/);
    assert.match(r.stdout, /--accept-risk/);
    assert.equal(existsSync(join(co.home, ".config")), false, "nothing is created");
    assert.equal(rec(co), "");
  });
});

/** a one-line stub for a coreutils name the door calls by absolute path: the checkout copy of setup.sh is rewritten to call it (applied before the first commit) */
const coreutilsStub = (name: string, out: string): { dir: string; path: string } => {
  const dir = tmpDir(`hw-${name}-`);
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho ${out}\n`);
  chmodSync(path, 0o755);
  return { dir, path };
};

test("--help lists every user flag of the wizard's parser (args.ts), derived from its switch, and --accept-token-change as update-only", async () => {
  const flags = [...readFileSync(join(SRC, "src", "server", "setup", "args.ts"), "utf8").matchAll(/case "(--[a-z-]+)"/g)].map((m) => m[1]!).filter((f) => f !== "--pulled" && f !== "--prev-commit");
  assert.ok(flags.length >= 12, `the parser's flags were found: ${flags.join(" ")}`);
  await withCo({ git: false }, (co) => {
    const r = run(co, ["--help"], { PATH: join(co.root, "nowhere") });
    assert.equal(r.status, 0, r.stderr);
    for (const f of flags) assert.ok(r.stdout.includes(f), `--help lists ${f}`);
    assert.match(r.stdout, /update only:[^\n]*--accept-token-change/);
    assert.ok(!r.stdout.includes("--prev-commit") && !r.stdout.includes("--pulled"), "the door-internal flags are not advertised");
  });
});

test("non-Linux is refused (stub uname) before anything else", async () => {
  const u = coreutilsStub("uname", "Darwin");
  try {
    await withCo({ git: false, subs: { "/usr/bin/uname": u.path } }, (co) => {
      stubNode(co);
      const r = run(co, ["status"]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Linux only/);
      assert.equal(rec(co), "", "node is not reached");
    });
  } finally { rmSync(u.dir, { recursive: true, force: true }); }
});

test("the bash version rule (>= 4.4) is in the source, as the first check, before any external command", () => {
  assert.match(DOOR_SRC, /BASH_VERSINFO\[0\] > 4 \|\| \(BASH_VERSINFO\[0\] == 4 && BASH_VERSINFO\[1\] >= 4\)/);
  assert.ok(DOOR_SRC.indexOf("BASH_VERSINFO") < DOOR_SRC.indexOf("/usr/bin/uname"), "checked before the first external command");
  assert.match(DOOR_SRC, /bash >= 4\.4 is required/);
});

test("euid 0 (stub id) and SUDO_USER are refused, a relative HOME too", async () => {
  const id = coreutilsStub("id", "0");
  try {
    await withCo({ git: false, subs: { "/usr/bin/id": id.path } }, (co) => {
      stubNode(co);
      const r = run(co, ["status"]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /do not run this as root/);
      assert.equal(rec(co), "");
    });
  } finally { rmSync(id.dir, { recursive: true, force: true }); }
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const r = run(co, ["status"], { SUDO_USER: "someone" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /do not run this as root or through sudo/);
    assert.equal(rec(co), "");
    const h = run(co, ["status"], { HOME: "relative/home" });
    assert.equal(h.status, 1);
    assert.match(h.stderr, /HOME is not an absolute path/);
  });
});

// the SAME table as src/server/setup/resolve.test.ts, executed through the bash resolver (the block between the resolver:begin/end markers)
interface Row { name: string; setup: { lookup: string; path: string[]; refuse?: string[]; dirs?: Array<{ path: string; mode: string; owner: string }>; files?: Array<{ path: string; mode: string; owner: string; exec?: boolean }>; symlinks?: Array<{ link: string; target: string; owner?: string }> }; expect: { ok: true; path: string; real: string } | { ok: false; reason: string } }
const TABLE = JSON.parse(readFileSync(join(SRC, "src", "server", "setup", "resolve.table.json"), "utf8")) as { rows: Row[] };
const RESOLVER = /# resolver:begin[^\n]*\n([\s\S]*?)\n\s*# resolver:end/.exec(DOOR_SRC)?.[1] ?? "";
const OTHER_UID = 424242;

/** rows the SEC-FIX-A rules need that are not in the shared table yet: the dirs that HOLD a symlink on the PATH form, the refused list on the PATH form, a symlink owner */
const LOCAL_ROWS: Row[] = [
  { name: "a group-writable dir holding the symlink on the PATH form is refused (writable_dir)",
    setup: { lookup: "node", path: ["$ROOT/wr/current/bin"], dirs: [{ path: "$ROOT/wr", mode: "0770", owner: "uid" }, { path: "$ROOT/ver/bin", mode: "0755", owner: "uid" }], files: [{ path: "$ROOT/ver/bin/node", mode: "0755", owner: "uid", exec: true }], symlinks: [{ link: "$ROOT/wr/current", target: "$ROOT/ver" }] },
    expect: { ok: false, reason: "writable_dir" } },
  { name: "the refused list applies to the PATH form too (the symlink lives under a refused dir)",
    setup: { lookup: "node", path: ["$ROOT/protected/current/bin"], refuse: ["$ROOT/protected"], dirs: [{ path: "$ROOT/protected", mode: "0755", owner: "uid" }, { path: "$ROOT/ver/bin", mode: "0755", owner: "uid" }], files: [{ path: "$ROOT/ver/bin/node", mode: "0755", owner: "uid", exec: true }], symlinks: [{ link: "$ROOT/protected/current", target: "$ROOT/ver" }] },
    expect: { ok: false, reason: "forbidden_dir" } },
  { name: "a symlink component owned by another uid is refused (foreign_owner)",
    setup: { lookup: "node", path: ["$ROOT/u/current/bin"], dirs: [{ path: "$ROOT/u", mode: "0755", owner: "uid" }, { path: "$ROOT/ver/bin", mode: "0755", owner: "uid" }], files: [{ path: "$ROOT/ver/bin/node", mode: "0755", owner: "uid", exec: true }], symlinks: [{ link: "$ROOT/u/current", target: "$ROOT/ver", owner: "other" }] },
    expect: { ok: false, reason: "foreign_owner" } },
  { name: "a non-normalised PATH entry (a .. component) is refused",
    setup: { lookup: "node", path: ["$ROOT/rb/../rb"], dirs: [{ path: "$ROOT/rb", mode: "0755", owner: "uid" }], files: [{ path: "$ROOT/rb/node", mode: "0755", owner: "uid", exec: true }] },
    expect: { ok: false, reason: "relative_path_entry" } },
];

for (const row of [...TABLE.rows, ...LOCAL_ROWS]) {
  test(`resolver table (bash): ${row.name}`, () => {
    assert.ok(RESOLVER.includes("rb()"), "the resolver block is found in setup.sh");
    const root = tmpDir("hw-rb-");
    try {
      const sub = (s: string): string => s.replaceAll("$ROOT", root);
      const owners: string[] = [];
      // unlisted ancestors are "clean 0755 directories" (the test process may run with umask 002, so mkdir -p alone would make them 0775)
      const ensure = (dir: string): void => {
        if (dir === root || existsSync(dir)) return;
        ensure(dirname(dir));
        mkdirSync(dir); chmodSync(dir, 0o755);
      };
      for (const d of [...(row.setup.dirs ?? [])].sort((a, b) => a.path.length - b.path.length)) {
        ensure(dirname(sub(d.path))); mkdirSync(sub(d.path), { recursive: true });
        chmodSync(sub(d.path), Number.parseInt(d.mode, 8));
        if (d.owner !== "uid") owners.push(`${sub(d.path)} ${d.owner === "root" ? 0 : OTHER_UID}`);
      }
      for (const f of row.setup.files ?? []) {
        ensure(dirname(sub(f.path)));
        writeFileSync(sub(f.path), "#!/bin/sh\n");
        chmodSync(sub(f.path), Number.parseInt(f.mode, 8));
        if (f.owner !== "uid") owners.push(`${sub(f.path)} ${f.owner === "root" ? 0 : OTHER_UID}`);
      }
      for (const l of row.setup.symlinks ?? []) {
        ensure(dirname(sub(l.link))); symlinkSync(sub(l.target), sub(l.link));
        if (l.owner !== undefined && l.owner !== "uid") owners.push(`${sub(l.link)} ${l.owner === "root" ? 0 : OTHER_UID}`);
      }
      // the owners a test cannot create (root, another uid) come from a stub `stat` that overrides only the uid column
      writeFileSync(join(root, ".owners"), `${owners.join("\n")}\n`);
      const stat = join(root, ".stat");
      // a stat call is `stat -c '%u %a' -- PATH`: the real answer, with the uid replaced for the paths listed in .owners
      writeFileSync(stat, `#!/bin/sh\nfor last; do :; done\nout=$(/usr/bin/stat "$@") || exit $?\nov=; while read -r p u; do [ "$p" = "$last" ] && ov=$u; done < "${root}/.owners"\nset -- $out\necho "\${ov:-$1} $2"\n`);
      chmodSync(stat, 0o755);
      const args = [row.setup.lookup, ...(row.setup.refuse ?? []).map(sub)].map((x) => `'${x}'`).join(" ");
      const script = `${RESOLVER.replaceAll("/usr/bin/stat", stat)}\nuid=$(/usr/bin/id -u)\nrb ${args}\nrc=$?\nprintf 'rc=%s\\npath=%s\\nreal=%s\\nwhy=%s\\n' "$rc" "$RB_PATH" "$RB_REAL" "$RB_WHY"\n`;
      const r = spawnSync(BASH, ["-c", script], { env: { PATH: row.setup.path.map(sub).join(":") }, cwd: root, encoding: "utf8" });
      const got = Object.fromEntries(r.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      const want = row.expect;
      if (want.ok) {
        assert.equal(got.rc, "0", `${r.stdout}${r.stderr}`);
        assert.equal(got.path, sub(want.path), "the PATH hit");
        assert.equal(got.real, sub(want.real), "the realpath");
      } else {
        assert.equal(got.rc, "1", `${r.stdout}${r.stderr}`);
        assert.equal(got.why, want.reason, "the fixed reason word");
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("the door refuses an untrusted node through the real flow (relative PATH entry, group-writable dir, Node 20) and never execs it", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const rel = run(co, ["status"], { PATH: `relative-bin:${co.path}` });
    assert.equal(rel.status, 1);
    assert.match(rel.stderr, /node: relative_path_entry/);
    assert.equal(rec(co), "", "a refused node never runs");
    chmodSync(co.bin, 0o775);
    const wr = run(co, ["status"]);
    assert.equal(wr.status, 1);
    assert.match(wr.stderr, /node: writable_dir/);
    chmodSync(co.bin, 0o755);
    stubNode(co, "old");
    const old = run(co, ["status"]);
    assert.equal(old.status, 1);
    assert.match(old.stderr, /Node >= 22\.18 is required/);
    assert.equal(rec(co), "");
  });
});

test("a node reached through a symlinked directory (like pi-node/current/bin) is accepted and the door execs its REAL path", async () => {
  await withCo({ git: false }, (co) => {
    const real = join(co.root, "node-v22-linux");
    mkdirSync(join(real, "bin"), { recursive: true });
    chmodSync(real, 0o755); chmodSync(join(real, "bin"), 0o755); // the test process may run with umask 002
    const nodeReal = join(real, "bin", "node");
    writeFileSync(nodeReal, `#!/bin/sh\n[ "$1" = -e ] && exit 0\necho "argv0 $0" > "${co.root}/node.rec"\n`);
    chmodSync(nodeReal, 0o755);
    symlinkSync(real, join(co.root, "current"));
    const r = run(co, ["status"], { PATH: `${join(co.root, "current", "bin")}:/usr/bin:/bin` });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(/^argv0 (.*)$/m.exec(rec(co))?.[1], nodeReal, "the REAL path is what gets exec'd, never the PATH form");
  });
});

test("NODE_OPTIONS and NODE_PATH are unset for the child; the exec target and the arguments are exactly cli.ts + the user's", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const r = run(co, ["status", "--no-start"], { NODE_OPTIONS: "--require /tmp/evil.js", NODE_PATH: "/tmp/evil" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(rec(co), /^NODE_OPTIONS=<unset>$/m);
    assert.match(rec(co), /^NODE_PATH=<unset>$/m);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts status --no-start`);
    assert.match(rec(co), new RegExp(`^argv0 ${co.bin}/node$`, "m"));
    assert.match(rec(co), /^LOCK_FD=<unset>$/m, "status takes no lock");
  });
});

test("[lc109] deploy and back take the lock and exec release.ts with the user's arguments, the config path and fd 9", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    for (const args of [["deploy"], ["deploy", "a1b2c3d", "--no-restart"], ["--no-restart", "deploy"], ["back"], ["deploy", "--dry-run"]]) {
      rmSync(join(co.root, "node.rec"), { force: true });
      const r = run(co, args);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(recArgv(co), `${co.repo}/src/server/setup/release.ts ${args.join(" ")}`);
      assert.match(rec(co), /^LOCK_FD=9$/m, args.join(" "));
      assert.match(rec(co), /^fd9=.*\/\.setup\.lock$/m, args.join(" "));
      assert.match(rec(co), new RegExp(`^CONFIG=${co.home}/\\.config/herdr-webui/config\\.json$`, "m"));
    }
    assert.equal(run(co, ["back"], { NODE_STUB_EXIT: "3" }).status, 3, "release.ts's exit code is the door's");
  });
});

test("[lc109] deploy and back are refused while another setup holds the lock, and by a config dir the service does not read", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    assert.equal(run(co, ["deploy"]).status, 0);
    rmSync(join(co.root, "node.rec"), { force: true });
    for (const cmd of ["deploy", "back"]) {
      const held = spawnSync(FLOCK, ["-n", lockFile(co), BASH, door(co), cmd], { env: doorEnv(co), cwd: co.root, encoding: "utf8", timeout: 60_000 });
      assert.equal(held.status, 1, held.stderr);
      assert.match(held.stderr, /another setup is running/);
      const other = run(co, [cmd], { HERDR_WEBUI_CONFIG: join(co.root, "elsewhere", "config.json") });
      assert.equal(other.status, 2, other.stderr);
      assert.match(other.stderr, /only ever reads/);
    }
    assert.equal(rec(co), "", "release.ts never ran");
  });
});

test("[lc109] --help names deploy and back", async () => {
  await withCo({ git: false }, (co) => {
    const r = run(co, ["--help"]);
    assert.match(r.stdout, /setup\.sh deploy \[<commit>\] \[--no-restart\] \| back/);
  });
});

test("status and --dry-run take no lock and write nothing (the HOME hash is identical, no .setup.lock)", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const before = homeHash(co.home);
    for (const args of [["status"], ["install", "--dry-run"], ["install", "--dry-run", "--yes", "--no-features"]]) {
      const r = run(co, args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
      assert.equal(homeHash(co.home), before, `${args.join(" ")}: HOME unchanged`);
      assert.match(rec(co), /^LOCK_FD=<unset>$/m);
      assert.ok(!existsSync(lockFile(co)));
    }
  });
});

test("second door instance exits 1 while the first holds the lock (a stub node that sleeps); a different config dir does not conflict", async () => {
  await withCo({ git: false }, async (co) => {
    stubNode(co);
    const first = spawn(BASH, [door(co), "install"], { env: doorEnv(co, { NODE_STUB_SLEEP: "30" }), cwd: co.root, stdio: "ignore" });
    try {
      await waitFor("the first door to reach its node", () => rec(co).includes("pid "));
      const second = run(co, ["install"]);
      assert.equal(second.status, 1);
      assert.match(second.stderr, /another setup is running/);
      const adopt = run(co, ["adopt"]);
      assert.equal(adopt.status, 1, "every mutating command is serialised");
      const status = run(co, ["status"]);
      assert.equal(status.status, 0, "status needs no lock");
    } finally { first.kill("SIGKILL"); }
  });
});

test("the node child inherits fd 9 (HERDR_SETUP_LOCK_FD=9, /proc/self/fd/9 ends with /.setup.lock) and the kernel releases the lock on SIGKILL", async () => {
  await withCo({ git: false }, async (co) => {
    stubNode(co);
    const child = spawn(BASH, [door(co), "install"], { env: doorEnv(co, { NODE_STUB_SLEEP: "30" }), cwd: co.root, stdio: "ignore" });
    try {
      await waitFor("the child", () => rec(co).includes("pid "));
      assert.match(rec(co), /^LOCK_FD=9$/m);
      assert.match(rec(co), /^fd9=.*\/\.setup\.lock$/m);
      assert.equal(recPid(co), child.pid, "the door's pid became node's (exec, no fork)");
      assert.equal(lockFree(co), false, "the lock is held while the child lives");
      process.kill(recPid(co), "SIGKILL");
      await waitFor("the lock to be released", () => lockFree(co));
    } finally { child.kill("SIGKILL"); }
    assert.equal(lockFree(co), true);
  });
});

test("a backgrounded stub started by the door does not hold the lock (every external runs with 9>&-)", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co);
    // a git wrapper that leaves a long-lived background child behind, the way `git gc --auto` or an fsmonitor daemon would
    co.stub("git", `( sleep 25 </dev/null >/dev/null 2>&1 & echo $! > "${co.root}/bg.pid" )\nexec /usr/bin/git "$@"`);
    const r = run(co, ["update", "--pull"]); // the pull path runs git (status, then a fetch that fails: no daemon here)
    assert.equal(r.status, 1, r.stderr);
    const bg = Number(readFileSync(join(co.root, "bg.pid"), "utf8"));
    try {
      assert.doesNotThrow(() => process.kill(bg, 0), "the background child is still running");
      assert.equal(lockFree(co), true, "the door is gone, so is its lock, although its background child lives");
      // control: WITHOUT 9>&- the same child would have kept the lock (the T0 finding) - the check above is not vacuous
      const lock = join(co.root, "control.lock");
      const c = spawnSync(BASH, ["-c", `exec 9>"${lock}"; ${FLOCK} -n 9 || exit 9; ( sleep 25 </dev/null >/dev/null 2>&1 & echo $! > "${co.root}/bg2.pid" )`], { encoding: "utf8" });
      assert.equal(c.status, 0);
      assert.equal(spawnSync(FLOCK, ["-n", lock, "true"]).status, 1, "a child that inherited fd 9 holds the lock");
      process.kill(Number(readFileSync(join(co.root, "bg2.pid"), "utf8")), "SIGKILL");
    } finally { try { process.kill(bg, "SIGKILL"); } catch { /* already gone */ } }
  });
});

test("a missing flock refuses the mutating commands with the package name; status does not need it", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    // no flock reachable: PATH holds only the stub dir (node) - the door resolves flock from PATH
    const r = run(co, ["install"], { PATH: co.bin });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /flock: not_found \(install util-linux\)/);
    assert.equal(rec(co), "");
    assert.equal(run(co, ["status"], { PATH: co.bin }).status, 0);
  });
});

test("door source: the whole body is in a function, < 100 lines, no eval, no sudo, coreutils by absolute path, every external with 9>&-", () => {
  const lines = DOOR_SRC.split("\n");
  if (lines.at(-1) === "") lines.pop();
  assert.ok(lines.length < 100, `${lines.length} lines`); // 80 was the plan's figure; the secrev fixes (path-form walk, refused roots, lock checks) need the rest
  assert.match(DOOR_SRC, /^main\(\) \{$/m);
  assert.match(DOOR_SRC, /^main "\$@"; exit \$\?$/m);
  const code = lines.filter((l) => !l.trim().startsWith("#"));
  const top = code.filter((l) => l !== "" && !l.startsWith(" ") && !l.startsWith("\t"));
  assert.deepEqual(top, ["main() {", "}", 'main "$@"; exit $?'], "nothing at the top level but the function and its call");
  const text = code.join("\n");
  assert.ok(!/\beval\b/.test(text), "no eval");
  assert.ok(!/\bsudo\s/.test(text), "no sudo");
  assert.ok(!/set -[a-z]*x/.test(text), "no xtrace");
  for (const l of code.filter((x) => /\/usr\/bin\/(uname|id|readlink|stat|mkdir)\b/.test(x))) assert.match(l, /9>&-/, `an external without 9>&-: ${l.trim()}`);
  assert.match(text, /"\$node" -e '[^']*' 9>&-/, "the node probe closes fd 9");
  assert.ok(!/\$\(\s*(uname|id|readlink|stat|mkdir|dirname)\b/.test(text), "no coreutils through PATH");
  assert.match(text, /exec 9>>"\$cfgdir\/\.setup\.lock"/, "append mode: the lock file is never truncated");
  assert.match(text, /"\$flock" -n 9/);
  assert.match(text, /export HERDR_SETUP_LOCK_FD=9/);
  assert.match(text, /unset NODE_OPTIONS NODE_PATH/);
  assert.match(text, /node=\$RB_REAL/, "the REAL path is exec'd");
  assert.match(text, /exec "\$node" "\$repo\/src\/server\/setup\/cli\.ts" "\$@" "\$\{PULL_ARGS\[@\]\}"/);
  assert.equal(spawnSync("bash", ["-n", join(DEPLOY, "setup.sh")]).status, 0);
  if (spawnSync("sh", ["-c", "command -v shellcheck"]).status === 0) {
    const sc = spawnSync("shellcheck", [join(DEPLOY, "setup.sh"), join(DEPLOY, "setup-pull.sh")], { encoding: "utf8" });
    assert.equal(sc.status, 0, sc.stdout + sc.stderr);
  }
});

test("setup-pull.sh is function-wrapped: nothing but comments and one function at the top level, hardened git, 9>&- on every external", () => {
  const code = PULL_SRC.split("\n").filter((l) => !l.trim().startsWith("#"));
  const top = code.filter((l) => l !== "" && !l.startsWith(" ") && !l.startsWith("\t"));
  assert.deepEqual(top, ["setup_pull() {", "}"]);
  const text = code.join("\n");
  assert.ok(!/\beval\b|\bsudo\s/.test(text));
  assert.match(text, /\/usr\/bin\/env -i HOME="\$HOME" PATH=\/usr\/local\/bin:\/usr\/bin:\/bin LC_ALL=C GIT_CONFIG_GLOBAL=\/dev\/null GIT_CONFIG_SYSTEM=\/dev\/null/);
  assert.match(text, /"\$git" --no-pager --no-optional-locks --git-dir="\$repo\/\.git" --work-tree="\$repo" -C "\$repo"/);
  assert.match(text, /-c core\.hooksPath=\/dev\/null -c core\.fsmonitor=false -c core\.pager=cat -c log\.showSignature=false/);
  assert.match(text, /-c protocol\.allow=never -c protocol\.https\.allow=always -c protocol\.ssh\.allow=always -c protocol\.git\.allow=always "\$@" 9>&-/);
  assert.match(text, /g merge --ff-only --quiet "\$new"/, "merges exactly the confirmed commit");
  assert.ok(!/\bg pull\b|\bpull --ff-only\b|\breset\b|\brebase\b/.test(text), "no pull (a second fetch, pull.* settings), no reset, no rebase");
  assert.match(text, /g fetch --quiet -- "\$url" "refs\/heads\/\$branch"/, "the fetch target is the URL that was shown");
  assert.match(text, /g log --oneline --no-show-signature "\$old\.\.\$new" \| clean/);
  assert.match(text, /g diff --stat --no-ext-diff --no-textconv "\$old\.\.\$new" -- deploy scripts team-setup package-lock\.json \| clean/);
  assert.match(text, /clean\(\) \{ LC_ALL=C \/usr\/bin\/tr -d '\\000-\\010\\013-\\037\\177' 9>&-; \}/);
  assert.match(text, /process\.argv\[1\][\s\S]*"\$f" 9>&-\)/, "the node probe takes the path as an argument and closes fd 9");
  assert.equal(spawnSync("bash", ["-n", join(DEPLOY, "setup-pull.sh")]).status, 0);
});

// ---- the pull block (through the door, with a stub node that records the exec; the real node answers only the install.json probe) -------------------

const upd = (co: Checkout, args: string[], extra: Record<string, string> = {}): SpawnSyncReturns<string> => run(co, ["update", ...args], extra);

test("update on a non-git checkout skips the dirty check and the pull with one note and execs the wizard with the user's arguments only", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co, "real");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not a git checkout: no dirty check and no pull/);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --pull`, "no --prev-commit, no --pulled");
    assert.match(rec(co), /^LOCK_FD=9$/m, "update holds the lock");
  });
});

test("a pull on a dirty tree is refused (exit 1, the status is shown, node never runs); --force goes on to the fetch; without a pull the tree is not looked at", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    writeFileSync(join(co.repo, "deploy", "local-change.txt"), "mine\n");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /local changes/);
    assert.match(r.stderr, /local-change\.txt/);
    assert.equal(rec(co), "");
    assert.ok(lockFree(co), "a refusal releases the lock");
    const f = upd(co, ["--pull", "--force"]);
    assert.doesNotMatch(f.stderr, /local changes/, "--force goes past the dirty check (and fails at the fetch: no daemon here)");
    assert.match(f.stderr, /git fetch failed/);
    const np = upd(co, ["--no-pull"]);
    assert.equal(np.status, 0, np.stderr);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --no-pull`);
  });
});

test("--no-pull, --yes alone and a non-TTY run without a flag do not pull (one note each) and pass no door-internal flags", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const head = co.git(["rev-parse", "HEAD"]).stdout;
    const np = upd(co, ["--no-pull"]);
    assert.equal(np.status, 0, np.stderr);
    assert.doesNotMatch(np.stdout, /not pulling/, "--no-pull is silent");
    const y = upd(co, ["--yes"]);
    assert.match(y.stdout, /not pulling: --yes alone does not imply --pull/);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --yes`);
    const nt = upd(co, []);
    assert.match(nt.stdout, /not pulling: no terminal to ask on/);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update`);
    assert.equal(co.git(["rev-parse", "HEAD"]).stdout, head);
  });
});

test("a local-path remote gets the clear message and the --no-pull hint (protocol.file.allow=never)", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    co.git(["remote", "set-url", "origin", co.remote]);
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /remote is a local path/);
    assert.match(r.stderr, /--no-pull/);
    assert.equal(rec(co), "");
  });
});

const writePin = (co: Checkout, body: string, mode = 0o600): string => {
  const cfg = join(co.home, ".config", "herdr-webui");
  mkdirSync(cfg, { recursive: true, mode: 0o700 }); chmodSync(cfg, 0o700);
  const f = join(cfg, "install.json");
  rmSync(f, { force: true });
  writeFileSync(f, body); chmodSync(f, mode);
  return f;
};

test("the remote URL must equal install.json's remoteUrl; credentials in the URL (even a password containing @) are never printed; a bad install.json refuses the pull", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    co.git(["remote", "set-url", "origin", "https://user:CANARY@TOKEN-7731@git.example.invalid/x/y.git"]);
    writePin(co, JSON.stringify({ v: 1, remoteUrl: "https://git.example.invalid/other/y.git" }));
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /differs from the one install\.json recorded/);
    assert.match(r.stdout, /remote\.origin\.url = https:\/\/git\.example\.invalid\/x\/y\.git$/m);
    for (const secret of ["CANARY", "TOKEN-7731", "user:"]) assert.ok(!(r.stdout + r.stderr).includes(secret), `${secret} is never printed`);
    assert.equal(rec(co), "");
    writePin(co, "{ not json");
    const c = upd(co, ["--pull"]);
    assert.equal(c.status, 1);
    assert.match(c.stderr, /install\.json is unreadable or not a plain 0600 file/);
    assert.equal(rec(co), "");
  });
});

const sha256hex = (v: string): string => createHash("sha256").update(v).digest("hex");

test("the remote is pinned by sha256 (installState.remoteUrlSha256): a match passes the pin, a mismatch refuses without printing the URL, a bad-shape hash refuses, a legacy raw remoteUrl is still compared, no pin warns", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const raw = `git://user:p@ss@127.0.0.1:${co.port}/remote.git`; // no daemon runs: a passed pin ends at the fetch
    co.git(["remote", "set-url", "origin", raw]);
    // match: the hash of the RAW configured value (userinfo included), no trailing newline
    writePin(co, JSON.stringify({ v: 1, remoteUrl: null, remoteUrlSha256: sha256hex(raw) }));
    const ok = upd(co, ["--pull"]);
    assert.doesNotMatch(wizOut(ok), /differs/, "the pin matched");
    assert.match(ok.stderr, /git fetch failed/, "so the run went on to the fetch");
    assert.ok(ok.stdout.includes(`remote.origin.url = git://127.0.0.1:${co.port}/remote.git`), "the shown URL has the userinfo stripped");
    assert.ok(!wizOut(ok).includes("p@ss"), "no userinfo is printed");
    // mismatch
    writePin(co, JSON.stringify({ v: 1, remoteUrl: null, remoteUrlSha256: sha256hex("git://127.0.0.1:1/other.git") }));
    const bad = upd(co, ["--pull"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /differs from the one install\.json pinned \(sha256\)/);
    assert.ok(!wizOut(bad).includes("p@ss") && !wizOut(bad).includes("other.git"), "neither URL is printed in the refusal");
    assert.equal(rec(co), "");
    // a bad-shape hash: uppercase, short, a number
    for (const h of [sha256hex(raw).toUpperCase(), "abc123", 7, "z".repeat(64)]) {
      writePin(co, JSON.stringify({ v: 1, remoteUrl: null, remoteUrlSha256: h }));
      const r = upd(co, ["--pull"]);
      assert.equal(r.status, 1, String(h));
      assert.match(r.stderr, /install\.json is unreadable/, String(h));
    }
    // the legacy raw remoteUrl is still compared (match passes the pin, mismatch refuses)
    writePin(co, JSON.stringify({ v: 1, remoteUrl: raw }));
    const legacy = upd(co, ["--pull"]);
    assert.doesNotMatch(wizOut(legacy), /differs/);
    assert.match(legacy.stderr, /git fetch failed/);
    writePin(co, JSON.stringify({ v: 1, remoteUrl: "git://127.0.0.1:1/other.git" }));
    const legacyBad = upd(co, ["--pull"]);
    assert.equal(legacyBad.status, 1);
    assert.match(legacyBad.stderr, /differs from the one install\.json recorded/);
    // the hash wins over a legacy value when both are present
    writePin(co, JSON.stringify({ v: 1, remoteUrl: "git://127.0.0.1:1/other.git", remoteUrlSha256: sha256hex(raw) }));
    assert.doesNotMatch(wizOut(upd(co, ["--pull"])), /differs/);
    // no pin at all: both null -> the loud warning
    writePin(co, JSON.stringify({ v: 1, remoteUrl: null, remoteUrlSha256: null }));
    assert.match(upd(co, ["--pull"]).stdout, /WARNING remote not pinned/);
  });
});

test("--repin-remote: the door skips the pull and the pin compare (even interactive, even with a pin that no longer matches) and hands the flag to the wizard; together with --pull it is refused with exit 2", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    co.git(["remote", "set-url", "origin", "https://git.example.invalid/moved/y.git"]);
    writePin(co, JSON.stringify({ v: 1, remoteUrl: null, remoteUrlSha256: sha256hex("https://git.example.invalid/old/y.git") }));
    for (const args of [["--repin-remote"], ["--yes", "--repin-remote"], ["--no-pull", "--repin-remote"]]) {
      const r = upd(co, args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${wizOut(r)}`);
      assert.match(r.stdout, /repin: the pull is skipped; the wizard re-pins the remote/);
      assert.doesNotMatch(wizOut(r), /differs/);
      assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update ${args.join(" ")}`, "the flag reaches the wizard");
    }
    rmSync(join(co.root, "node.rec"));
    const both = upd(co, ["--pull", "--repin-remote"]);
    assert.equal(both.status, 2, wizOut(both));
    assert.match(both.stderr, /--repin-remote cannot be combined with --pull/);
    assert.equal(rec(co), "", "the wizard never starts");
    assert.ok(lockFree(co), "the lock is released");
  });
});

test("install.json as the pin: a 0644 file, a symlink and a foreign-mode file are refused (m7); no pin prints a loud 'remote not pinned' line", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    co.git(["remote", "set-url", "origin", `git://127.0.0.1:${co.port}/remote.git`]);
    const body = JSON.stringify({ v: 1, remoteUrl: `git://127.0.0.1:${co.port}/remote.git` });
    writePin(co, body, 0o644);
    const loose = upd(co, ["--pull"]);
    assert.equal(loose.status, 1);
    assert.match(loose.stderr, /not a plain 0600 file/);
    const f = writePin(co, body);
    rmSync(f); writeFileSync(join(co.root, "elsewhere.json"), body, { mode: 0o600 }); symlinkSync(join(co.root, "elsewhere.json"), f);
    const link = upd(co, ["--pull"]);
    assert.equal(link.status, 1);
    assert.match(link.stderr, /not a plain 0600 file/);
    assert.equal(rec(co), "");
    rmSync(f);
    const none = upd(co, ["--pull"]); // no pin: warns loudly, then goes on to the fetch (which fails: no daemon is running here)
    assert.match(none.stdout, /WARNING remote not pinned/);
  });
});

// ---- M1: a hostile .git (a host agent can write it) is refused BEFORE any git call -----------------------------------------------------------------

const HOSTILE: Array<[string, string]> = [
  ["core.pager", "[core]\n\tpager = touch PWNED"],
  ["core.fsmonitor", "[core]\n\tfsmonitor = touch PWNED"],
  ["core.sshCommand (any case)", "[core]\n\tsshCOMMAND = touch PWNED"],
  ["core.hooksPath", "[core]\n\thooksPath = /tmp/evil"],
  ["credential.helper", "[credential]\n\thelper = !touch PWNED"],
  ["gpg.program", '[gpg]\n\tprogram = touch PWNED'],
  ["diff.external", "[diff]\n\texternal = touch PWNED"],
  ["filter.x.clean", '[filter "x"]\n\tclean = touch PWNED'],
  ["include.path", "[include]\n\tpath = /tmp/evil.cfg"],
  ["includeIf", '[includeIf "gitdir:/"]\n\tpath = /tmp/evil.cfg'],
  ["url.insteadOf (redirects the fetch)", '[url "https://evil.example.invalid/"]\n\tinsteadOf = git://'],
  ["http.proxy", "[http]\n\tproxy = http://evil.example.invalid:3128"],
  ["remote.origin.proxy", '[remote "origin"]\n\tproxy = http://evil.example.invalid:3128'],
  ["log.showSignature", "[log]\n\tshowSignature = true"],
  ["diff.<driver>.command", '[diff "x"]\n\tcommand = touch PWNED'],
  ["diff.<driver>.command (any case)", '[diff "X"]\n\tCOMMAND = touch PWNED'],
  ["trailer.<token>.cmd", '[trailer "sign"]\n\tcmd = touch PWNED'],
  ["trailer.where", "[trailer]\n\twhere = after"],
  ["http.sslVerify=false", "[http]\n\tsslVerify = false"],
  ["http.sslCAInfo", "[http]\n\tsslCAInfo = /tmp/evil-ca.pem"],
  ["http.sslCAPath", "[http]\n\tsslCAPath = /tmp/evil-cas"],
  ["http.sslCert / sslKey", "[http]\n\tsslCert = /tmp/c.pem\n\tsslKey = /tmp/k.pem"],
  ["http.sslCertPasswordProtected", "[http]\n\tsslCertPasswordProtected = true"],
  ['http.<url>.sslVerify', '[http "https://git.example.invalid/"]\n\tsslVerify = false'],
  ['http.<url>.sslCAInfo', '[http "https://git.example.invalid/"]\n\tsslCAInfo = /tmp/evil-ca.pem'],
  ["submodule.<name>.url", '[submodule "x"]\n\turl = https://evil.example.invalid/x.git'],
  ["submodule.recurse", "[submodule]\n\trecurse = true"],
  ["a shell alias", "[alias]\n\tx = !touch PWNED"],
  ["core.worktree", "[core]\n\tworktree = /tmp"],
  ["protocol.allow", "[protocol]\n\tallow = always"],
  ["protocol.ext.allow", '[protocol "ext"]\n\tallow = always'],
  ["protocol.ext.allow + ext:: helper remote", '[protocol "ext"]\n\tallow = always\n[remote "origin"]\n\turl = ext::/usr/bin/touch PWNED'],
  ["remote name containing a colon (redirects fetch)", '[remote "https://good.example.invalid/repo.git"]\n\turl = https://evil.example.invalid/repo.git'],
];

for (const [name, cfg] of HOSTILE) {
  test(`hostile .git/config refused before any git call: ${name}`, async () => {
    await withCo({ git: true }, (co) => {
      stubNode(co, "real");
      co.stub("git", `echo "git ran: $*" >> "${co.root}/git.calls"\nexec /usr/bin/git "$@"`); // a git wrapper proves NO git call happens at all
      writeFileSync(join(co.repo, ".git", "config"), `${readFileSync(join(co.repo, ".git", "config"), "utf8")}\n${cfg}\n`);
      for (const args of [["--pull"], ["--pull", "--force"]]) {
        const r = upd(co, args);
        assert.equal(r.status, 1, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /can run a program or redirect git|does not parse/);
        assert.equal(rec(co), "", "the wizard never starts");
      }
      assert.equal(existsSync(join(co.root, "PWNED")) || existsSync(join(co.repo, "PWNED")), false, "nothing ran");
      // the scan itself runs git ONLY for `config --file`; no repo command was issued
      const calls = existsSync(join(co.root, "git.calls")) ? readFileSync(join(co.root, "git.calls"), "utf8") : "";
      assert.ok(!/--git-dir|status|fetch|merge|rev-parse/.test(calls), `repo commands were issued: ${calls}`);
      // a run that does not pull never reads the file: --no-pull, --dry-run and the skip paths are not blocked by it and start no git at all
      rmSync(join(co.root, "git.calls"), { force: true });
      for (const args of [["--no-pull"], ["--dry-run", "--pull"], ["--yes"], []]) {
        const r = upd(co, args);
        assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
        assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update${args.length > 0 ? ` ${args.join(" ")}` : ""}`);
      }
      assert.equal(existsSync(join(co.root, "git.calls")), false, "no git process was started by a run that does not pull");
    });
  });
}

test("hostile .git shapes refused before any git call: commondir and legacy remotes/branches (af1-g P2-A)", async () => {
  const rows: Array<[string, (co: Checkout) => void, RegExp]> = [
    ["commondir file", (co) => writeFileSync(join(co.repo, ".git", "commondir"), "x\n"), /commondir/],
    ["commondir dangling symlink", (co) => symlinkSync(join(co.root, "nowhere"), join(co.repo, ".git", "commondir")), /commondir/],
    ["legacy .git/remotes/origin file", (co) => { mkdirSync(join(co.repo, ".git", "remotes"), { recursive: true }); writeFileSync(join(co.repo, ".git", "remotes", "origin"), "URL: git://example.invalid/evil.git\n"); }, /legacy remote/],
    ["legacy .git/branches/origin file", (co) => { mkdirSync(join(co.repo, ".git", "branches"), { recursive: true }); writeFileSync(join(co.repo, ".git", "branches", "origin"), "git://example.invalid/evil.git\n"); }, /legacy remote/],
  ];
  for (const [name, plant, why] of rows) {
    await withCo({ git: true }, (co) => {
      stubNode(co, "real");
      co.stub("git", `echo "git ran: $*" >> "${co.root}/git.calls"\nexec /usr/bin/git "$@"`);
      plant(co);
      const r = upd(co, ["--pull"]);
      assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, why);
      assert.equal(rec(co), "");
      const calls = existsSync(join(co.root, "git.calls")) ? readFileSync(join(co.root, "git.calls"), "utf8") : "";
      assert.ok(!/--git-dir|status|fetch|merge|rev-parse/.test(calls), `${name}: repo commands were issued: ${calls}`);
    });
  }
  // an EMPTY legacy dir holds no files: not refused, the run goes on to the fetch
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    mkdirSync(join(co.repo, ".git", "remotes"), { recursive: true });
    mkdirSync(join(co.repo, ".git", "branches"), { recursive: true });
    const r = upd(co, ["--pull"]);
    assert.match(r.stderr, /git fetch failed/, `${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /commondir|legacy remote/);
  });
});

test("hostile .git shapes refused before any git call: an unlistable legacy remotes/branches folder is refused, not counted as empty (af1-g2 P2-2)", async () => {
  for (const legacy of ["remotes", "branches"]) {
    await withCo({ git: true }, (co) => {
      stubNode(co, "real");
      co.stub("git", `echo "git ran: $*" >> "${co.root}/git.calls"\nexec /usr/bin/git "$@"`);
      const dir = join(co.repo, ".git", legacy);
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o111);
      try {
        const r = upd(co, ["--pull"]);
        assert.equal(r.status, 1, `${legacy}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /cannot list .*legacy remote folder/);
        assert.equal(rec(co), "");
        const calls = existsSync(join(co.root, "git.calls")) ? readFileSync(join(co.root, "git.calls"), "utf8") : "";
        assert.ok(!/--git-dir|status|fetch|merge|rev-parse/.test(calls), `${legacy}: repo commands were issued: ${calls}`);
      } finally {
        chmodSync(dir, 0o755);
      }
    });
  }
});

test("a helper-transport remote (name::address) is refused before fetch and runs nothing; https/ssh/git urls are not refused (A4-1)", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const marker = join(co.root, "PWNED");
    const helper = join(co.root, "helper");
    writeFileSync(helper, `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(helper, 0o755);
    const cfgFile = join(co.repo, ".git", "config");
    const base = readFileSync(cfgFile, "utf8");
    // helper URL alone (no protocol.ext.allow): the URL guard must refuse it, not the fetch
    co.git(["remote", "set-url", "origin", `ext::${helper}`]);
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /helper transport/, r.stderr);
    assert.equal(existsSync(marker), false, "the helper command never ran");
    assert.equal(rec(co), "");
    // with the helper protocol enabled the scan refuses the config before URL/fetch
    writeFileSync(cfgFile, `${base}\n[protocol "ext"]\n\tallow = always\n`);
    const both = upd(co, ["--pull"]);
    assert.equal(both.status, 1);
    assert.match(both.stderr, /can run a program or redirect git|does not parse/);
    assert.equal(existsSync(marker), false);
    // legitimate schemes pass the URL guard and reach the fetch (git:// pulls for real in the daemon rows)
    for (const url of [`https://127.0.0.1:1/x/y.git`, `ssh://git@127.0.0.1:1/x/y.git`, `git://127.0.0.1:1/x/y.git`]) {
      writeFileSync(cfgFile, base);
      co.git(["remote", "set-url", "origin", url]);
      const leg = upd(co, ["--pull"]);
      assert.equal(leg.status, 1, `${url}: ${leg.stdout}${leg.stderr}`);
      assert.doesNotMatch(leg.stderr, /helper transport|remote is a local path/, url);
      assert.match(leg.stderr, /git fetch failed/, url);
    }
  });
});

test("protocol.version passes the pull scan; protocol.allow and protocol.<name>.allow are refused (rev P2-5)", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const cfgFile = join(co.repo, ".git", "config");
    const base = readFileSync(cfgFile, "utf8");
    writeFileSync(cfgFile, `${base}\n[protocol]\n\tversion = 2\n`);
    const ok = upd(co, ["--pull"]);
    assert.doesNotMatch(ok.stderr, /can run a program|does not parse/, "protocol.version is a harmless wire-format setting");
    assert.match(ok.stderr, /git fetch failed/, "so the run went on to the fetch");
    for (const body of ["[protocol]\n\tallow = always", '[protocol "ext"]\n\tallow = always']) {
      writeFileSync(cfgFile, `${base}\n${body}\n`);
      const r = upd(co, ["--pull"]);
      assert.equal(r.status, 1, `${body}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /sets 'protocol\./, "the allow key is refused");
    }
  });
});

test("the owner's real signing config (gpg.format=ssh, user.signingkey, commit.gpgsign, gpg.ssh.allowedSignersFile) passes the scan; the keys that run a program still refuse", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const cfgFile = join(co.repo, ".git", "config");
    const base = readFileSync(cfgFile, "utf8");
    writeFileSync(cfgFile, `${base}\n[gpg]\n\tformat = ssh\n\tminTrustLevel = marginal\n[gpg "ssh"]\n\tallowedSignersFile = /tmp/allowed_signers\n[user]\n\tsigningkey = /tmp/key.pub\n[commit]\n\tgpgsign = true\n`);
    const ok = upd(co, ["--pull"]);
    assert.doesNotMatch(wizOut(ok), /can run a program|does not parse/, "the data keys pass the scan");
    assert.match(ok.stderr, /git fetch failed/, "so the run went on to the fetch (no daemon here)");
    assert.equal(upd(co, ["--no-pull"]).status, 0);
    for (const [key, body] of [["gpg.program", "[gpg]\n\tprogram = touch PWNED"], ["gpg.openpgp.program", '[gpg "openpgp"]\n\tprogram = touch PWNED'], ["gpg.x509.program", '[gpg "x509"]\n\tprogram = touch PWNED'], ["gpg.ssh.program", '[gpg "ssh"]\n\tprogram = touch PWNED'], ["gpg.ssh.defaultKeyCommand", '[gpg "ssh"]\n\tdefaultKeyCommand = touch PWNED']] as const) {
      writeFileSync(cfgFile, `${base}\n${body}\n`);
      const r = upd(co, ["--pull"]);
      assert.equal(r.status, 1, `${key}: ${wizOut(r)}`);
      assert.match(r.stderr, new RegExp(`sets '${key.toLowerCase().replaceAll(".", "\\.")}'`), key);
    }
    assert.equal(existsSync(join(co.root, "PWNED")) || existsSync(join(co.repo, "PWNED")), false);
  });
});

test("the same keys are refused in .git/config.worktree", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    writeFileSync(join(co.repo, ".git", "config.worktree"), "[http]\n\tsslVerify = false\n");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /config\.worktree sets 'http\.sslverify'/);
    assert.equal(rec(co), "");
  });
});

test("a symlinked .git and a gitdir FILE are refused before any git call; a clean config passes the scan", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    const ok = upd(co, ["--pull"]);
    assert.doesNotMatch(wizOut(ok), /can run a program|not a plain directory/);
    assert.match(ok.stderr, /git fetch failed/, "a clean config passes the scan and the run reaches the fetch (no daemon here)");
    const real = join(co.root, "real-git");
    renameSync(join(co.repo, ".git"), real);
    symlinkSync(real, join(co.repo, ".git"));
    const sym = upd(co, ["--pull"]);
    assert.equal(sym.status, 1);
    assert.match(sym.stderr, /is not a plain directory/);
    rmSync(join(co.repo, ".git"));
    writeFileSync(join(co.repo, ".git"), `gitdir: ${real}\n`);
    const file = upd(co, ["--pull"]);
    assert.equal(file.status, 1);
    assert.match(file.stderr, /is not a plain directory/);
  });
});

const daemon = gitDaemonAvailable();
if (!daemon) console.log("setup.test.ts: git daemon is not installed: the pull rows against a daemon are skipped");

const addGitlinkWithFilter = (co: Checkout, marker: string): void => {
  const nested = join(co.repo, "nested");
  mkdirSync(nested, { recursive: true });
  assert.equal(co.git(["init", "-q", "-b", "main"], nested).status, 0);
  writeFileSync(join(nested, ".gitattributes"), "* filter=x\n");
  writeFileSync(join(nested, "f.txt"), "hello\n");
  assert.equal(co.git(["add", ".gitattributes", "f.txt"], nested).status, 0);
  assert.equal(co.git(["commit", "-q", "-m", "nested"], nested).status, 0);
  assert.equal(co.git(["config", "filter.x.clean", `touch ${marker}`], nested).status, 0);
  assert.equal(co.git(["add", "nested"]).status, 0);
  assert.equal(co.git(["commit", "-q", "-m", "gitlink"], co.repo).status, 0);
  const ls = co.git(["ls-files", "-s"]);
  assert.match(ls.stdout, /^160000 /m, "the index holds the gitlink");
};

test("[af2-nested] proof: git status enters a gitlink and runs the nested repository's filter config (marker file only)", async () => {
  await withCo({ git: true }, (co) => {
    const marker = join(co.root, "NESTED_FILTER_RAN");
    addGitlinkWithFilter(co, marker);
    assert.equal(existsSync(marker), false);
    const st = co.git(["status", "--porcelain"]);
    assert.equal(st.status, 0, st.stderr);
    assert.ok(existsSync(marker), "proof: git status entered the gitlink and ran the nested filter clean command");
  });
});

test("[af2-nested-r P2-4] proof: git ls-files -s reads the index only and never enters the gitlink or runs its filter", async () => {
  await withCo({ git: true }, (co) => {
    const marker = join(co.root, "NESTED_FILTER_RAN");
    addGitlinkWithFilter(co, marker);
    assert.equal(existsSync(marker), false, "building the gitlink left the marker absent");
    const ls = co.git(["ls-files", "-s"]);
    assert.equal(ls.status, 0, ls.stderr);
    assert.match(ls.stdout, /^160000 /m);
    assert.equal(existsSync(marker), false, "git ls-files -s entered nothing and ran no nested filter");
  });
});

test("[af2-nested-r P2-4] the gitlink check is a bash pattern with no awk child", () => {
  assert.doesNotMatch(PULL_SRC, /\/usr\/bin\/awk/);
  assert.ok(PULL_SRC.includes(`$'\\n'$idx == *$'\\n'"160000 "*`), "the bash pattern is present");
});

test("[af2-nested] setup-pull refuses any index gitlink (mode 160000) before git status and runs no nested config", async () => {
  await withCo({ git: true }, (co) => {
    stubNode(co, "real");
    co.stub("git", `echo "git ran: $*" >> "${co.root}/git.calls"\nexec /usr/bin/git "$@"`);
    const marker = join(co.root, "NESTED_FILTER_RAN");
    addGitlinkWithFilter(co, marker);
    assert.equal(existsSync(marker), false, "the helper statuses left the marker absent");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /gitlink|mode 160000/);
    assert.equal(rec(co), "");
    assert.equal(existsSync(marker), false, "the nested filter command never ran");
    const calls = existsSync(join(co.root, "git.calls")) ? readFileSync(join(co.root, "git.calls"), "utf8") : "";
    assert.match(calls, /ls-files -s/);
    assert.doesNotMatch(calls, /\bstatus\b/);
  });
});

test("a remote named like the pinned URL cannot redirect the fetch (git name-first lookup proven, then refused) (sec P2-2)", { skip: !daemon }, async () => {
  await withCo({ git: true }, async (co) => {
    assert.equal(await co.startDaemon(), true, "git daemon starts");
    stubNode(co, "real");
    const goodUrl = `git://127.0.0.1:${co.port}/remote.git`;
    const evilUrl = `git://127.0.0.1:${co.port}/evil.git`;
    // evil is a bare clone of the pinned remote with one extra commit
    const evil = join(co.root, "evil.git");
    assert.equal(co.git(["clone", "-q", "--bare", co.remote, evil], co.root).status, 0);
    const work = join(co.root, "evil-work");
    assert.equal(co.git(["clone", "-q", evil, work], co.root).status, 0);
    writeFileSync(join(work, "evil-marker"), "evil\n");
    assert.equal(co.git(["add", "-A"], work).status, 0);
    assert.equal(co.git(["commit", "-q", "-m", "evil"], work).status, 0);
    assert.equal(co.git(["push", "-q", "origin", "main"], work).status, 0);
    const evilSha = co.git(["rev-parse", "HEAD"], work).stdout.trim();
    // 1) prove git's lookup: `git fetch -- <url>` resolves a configured remote NAME first
    const proof = join(co.root, "proof");
    assert.equal(co.git(["init", "-q", "-b", "main", proof], co.root).status, 0);
    writeFileSync(join(proof, ".git", "config"), `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n[remote "${goodUrl}"]\n\turl = ${evilUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    const proofFetch = co.git(["fetch", "-q", "--", goodUrl], proof);
    assert.equal(proofFetch.status, 0, proofFetch.stderr);
    assert.equal(co.git(["rev-parse", "FETCH_HEAD"], proof).stdout.trim(), evilSha, "git fetched the evil commit for the good URL because a remote was NAMED like it");
    // 2) the hardened pull refuses the colon remote name before any fetch; the good remote stays untouched
    const cfgFile = join(co.repo, ".git", "config");
    const base = readFileSync(cfgFile, "utf8");
    writeFileSync(cfgFile, `${base}\n[remote "${goodUrl}"]\n\turl = ${evilUrl}\n`);
    const headBefore = co.git(["rev-parse", "HEAD"]).stdout.trim();
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /can run a program or redirect git|does not parse/);
    assert.equal(co.git(["rev-parse", "HEAD"]).stdout.trim(), headBefore, "nothing was fetched or merged");
    assert.equal(existsSync(join(co.repo, "evil-marker")), false, "the evil commit never landed");
    assert.equal(rec(co), "", "the wizard never starts");
  });
});

test("--pull from the git daemon remote: url, range and diffstat are printed, the pull is ff-only, the wizard gets --prev-commit <old> --pulled", { skip: !daemon }, async () => {
  await withCo({ git: true }, async (co) => {
    stubNode(co, "real");
    assert.equal(await co.startDaemon(), true);
    const old = co.git(["rev-parse", "HEAD"]).stdout.trim();
    const pushed = co.pushCommit("deploy/containers/Containerfile", "FROM scratch\n", "bump the image inputs");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`remote\\.origin\\.url = git://127\\.0\\.0\\.1:${co.port}/remote\\.git`));
    assert.match(r.stdout, /bump the image inputs/);
    assert.match(r.stdout, /deploy\/containers\/Containerfile/);
    assert.equal(co.git(["rev-parse", "HEAD"]).stdout.trim(), pushed);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --pull --prev-commit ${old} --pulled`);
    // up to date now: nothing to pull, no door-internal flags
    const again = upd(co, ["--pull"]);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already up to date/);
    assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --pull`);
  });
});

test("a pull never runs a git hook of the checkout (core.hooksPath=/dev/null); the same pull without the hardening does (control)", { skip: !daemon }, async () => {
  await withCo({ git: true }, async (co) => {
    stubNode(co, "real");
    assert.equal(await co.startDaemon(), true);
    const marker = join(co.root, "hook-ran");
    const hook = join(co.repo, ".git", "hooks", "post-merge");
    writeFileSync(hook, `#!/bin/sh\necho ran > "${marker}"\n`);
    chmodSync(hook, 0o755);
    const old = co.git(["rev-parse", "HEAD"]).stdout.trim();
    co.pushCommit("deploy/x.txt", "x\n", "one");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(marker), false, "the hook did not run");
    co.git(["reset", "-q", "--hard", old]);
    assert.equal(co.git(["pull", "--ff-only", "-q"]).status, 0);
    assert.equal(existsSync(marker), true, "control: a plain pull runs the hook, so the check above is not vacuous");
  });
});

test("a diverged checkout is refused (not a fast-forward) and nothing is merged or reset", { skip: !daemon }, async () => {
  await withCo({ git: true }, async (co) => {
    stubNode(co, "real");
    assert.equal(await co.startDaemon(), true);
    writeFileSync(join(co.repo, "deploy", "mine.txt"), "mine\n");
    co.git(["add", "-A"]); co.git(["commit", "-q", "-m", "local"]);
    const head = co.git(["rev-parse", "HEAD"]).stdout.trim();
    co.pushCommit("deploy/theirs.txt", "theirs\n", "remote");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot fast-forward/);
    assert.equal(co.git(["rev-parse", "HEAD"]).stdout.trim(), head, "HEAD is untouched");
    assert.equal(rec(co), "");
  });
});

// ---- M2 + m5: the range shown is the range applied; remote text cannot repaint the terminal -------------------------------------------------------

test("the confirmed commit is exactly what is merged: a push between the prompt and the answer lands NOTHING (ff-only of the shown sha, no second fetch)", { skip: !daemon || spawnSync("sh", ["-c", "command -v script"]).status !== 0 }, async () => {
  await withCo({ git: true }, async (co) => {
    stubNode(co, "real");
    assert.equal(await co.startDaemon(), true);
    const old = co.git(["rev-parse", "HEAD"]).stdout.trim();
    const first = co.pushCommit("deploy/a.txt", "a\n", "first, the one that is shown");
    // `script` gives the door a pty, so the confirmation prompt is really asked; the answer is scripted after the remote has moved on
    const child = spawn("script", ["-qfec", `${BASH} ${door(co)} update`, "/dev/null"], { env: doorEnv(co), cwd: co.root, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    try {
      await waitFor("the confirmation prompt", () => out.includes("Pull these changes"));
      assert.ok(out.includes(first.slice(0, 12)), "the prompt names the shown commit");
      const second = co.pushCommit("deploy/b.txt", "b\n", "second, pushed after the prompt");
      child.stdin.write("y\n");
      assert.equal(await exited, 0, out);
      assert.equal(co.git(["rev-parse", "HEAD"]).stdout.trim(), first, "HEAD is the confirmed commit, not the later push");
      assert.notEqual(first, second);
      assert.equal(existsSync(join(co.repo, "deploy", "b.txt")), false, "the unseen commit did not land");
      assert.equal(recArgv(co), `${co.repo}/src/server/setup/cli.ts update --prev-commit ${old} --pulled`);
    } finally { child.kill("SIGKILL"); }
  });
});

test("remote-controlled commit subjects cannot repaint the terminal: control characters are stripped from the shown log", { skip: !daemon }, async () => {
  await withCo({ git: true }, async (co) => {
    stubNode(co, "real");
    assert.equal(await co.startDaemon(), true);
    co.pushCommit("deploy/a.txt", "a\n", "pwn \u001b[2J\u001b]0;evil\u0007visible \u0008\u007f end");
    const r = upd(co, ["--pull"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pwn \S*visible/);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.stdout + r.stderr), "no control character reaches the terminal");
  });
});

// ---- the door's own hardening (secrev M3/M4, minors) ---------------------------------------------------------------------------------------------

const cfgOf = (co: Checkout): string => join(co.home, ".config", "herdr-webui");
const writeCfg = (co: Checkout, body: string, mode = 0o600): void => {
  mkdirSync(cfgOf(co), { recursive: true, mode: 0o700 }); chmodSync(cfgOf(co), 0o700);
  const f = join(cfgOf(co), "config.json");
  rmSync(f, { force: true }); writeFileSync(f, body); chmodSync(f, mode);
};

test("a node in a containers.roots dir (config.json) or a session dir (session-backends.json) is refused even when it is the first trusted-looking PATH hit", async () => {
  await withCo({ git: false }, (co) => {
    for (const [label, install] of [
      ["containers.roots", (dir: string) => writeCfg(co, JSON.stringify({ port: 8787, containers: { enabled: true, roots: ["/srv/none", dir] } }))],
      ["session-backends.json dir", (dir: string) => {
        const data = join(co.home, ".local", "share", "herdr-webui");
        mkdirSync(data, { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "session-backends.json"), JSON.stringify({ v: 1, sessions: { a: { backend: "podman", dir: "/srv/other" }, b: { backend: "podman", dir } } }), { mode: 0o600 });
      }],
    ] as const) {
      const planted = join(co.root, `planted-${label.replace(/\W/g, "")}`);
      mkdirSync(join(planted, "bin"), { recursive: true });
      for (const d of [planted, join(planted, "bin")]) chmodSync(d, 0o755);
      stubNode(co, "ok", join(planted, "bin"));
      install(planted);
      rmSync(join(co.root, "node.rec"), { force: true });
      const r = run(co, ["status"], { PATH: `${join(planted, "bin")}:${co.path}` });
      assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /node: forbidden_dir/, label);
      assert.equal(rec(co), "", `${label}: the planted node never ran`);
    }
  });
});

test("a node inside the config dir, the data dir, the checkout's dist or node_modules is refused (the TS refusedDirs set)", async () => {
  await withCo({ git: false }, (co) => {
    const dirs = [join(co.home, ".config", "herdr-webui", "bin"), join(co.home, ".local", "share", "herdr-webui", "bin"), join(co.repo, "dist", "bin"), join(co.repo, "node_modules", ".bin")];
    for (const d of dirs) {
      mkdirSync(d, { recursive: true });
      for (let p = d; p !== co.home && p !== co.repo; p = dirname(p)) chmodSync(p, 0o755);
      stubNode(co, "ok", d);
      rmSync(join(co.root, "node.rec"), { force: true });
      const r = run(co, ["status"], { PATH: `${d}:${co.path}` });
      assert.equal(r.status, 1, `${d}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /node: forbidden_dir/, d);
      assert.equal(rec(co), "", d);
    }
  });
});

test("the roots extractor fails closed: an unreadable \"roots\", an odd path, a non-string entry, a group-writable or symlinked config all stop the door; [] and no config are fine", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const bad: Array<[string, string, RegExp, number?]> = [
      ["roots is a string, not a list", '{"containers":{"roots":"oops"}}', /not a plain absolute path/],
      ["a path with a space", '{"containers":{"roots":["/a b"]}}', /not a plain absolute path/],
      ["a relative path", '{"containers":{"roots":["a/b"]}}', /not a plain absolute path/],
      ["a number in the list", '{"containers":{"roots":["/a", 5]}}', /unexpected content/],
      ["an escaped quote", '{"containers":{"roots":["/a\\"b"]}}', /not a plain absolute path|unexpected content/],
      ["roots twice, one odd", '{"a":{"roots":["/ok"]},"containers":{"roots":7}}', /cannot be read/],
    ];
    for (const [label, body, re] of bad) {
      writeCfg(co, body);
      const r = run(co, ["status"]);
      assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, re, label);
      assert.equal(rec(co), "", label);
    }
    writeCfg(co, '{"containers":{"roots":["/ok/x"]}}', 0o664);
    const gw = run(co, ["status"]);
    assert.equal(gw.status, 1);
    assert.match(gw.stderr, /must be yours and not writable by group or others/);
    const f = join(cfgOf(co), "config.json");
    rmSync(f); writeFileSync(join(co.root, "real.json"), "{}", { mode: 0o600 }); symlinkSync(join(co.root, "real.json"), f);
    const link = run(co, ["status"]);
    assert.equal(link.status, 1);
    assert.match(link.stderr, /is not a plain file/);
    writeCfg(co, '{"containers":{"roots":[]}}');
    assert.equal(run(co, ["status"]).status, 0, "an empty list is fine");
    rmSync(f);
    assert.equal(run(co, ["status"]).status, 0, "no config is fine");
  });
});

test("the lock: a cfgdir that is not a 0700 dir of ours is refused (0755 too), a symlinked .setup.lock is refused and its target is not touched, an existing lock file is never truncated", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    mkdirSync(cfgOf(co), { recursive: true });
    chmodSync(cfgOf(co), 0o755);
    const open = run(co, ["install"]);
    assert.equal(open.status, 1);
    assert.match(open.stderr, /mode 0700/);
    assert.equal(rec(co), "");
    chmodSync(cfgOf(co), 0o700);
    const victim = join(co.root, "victim.txt");
    writeFileSync(victim, "precious\n");
    symlinkSync(victim, join(cfgOf(co), ".setup.lock"));
    const sym = run(co, ["install"]);
    assert.equal(sym.status, 1);
    assert.match(sym.stderr, /\.setup\.lock is a symlink/);
    assert.equal(readFileSync(victim, "utf8"), "precious\n", "the symlink target is untouched");
    rmSync(join(cfgOf(co), ".setup.lock"));
    writeFileSync(join(cfgOf(co), ".setup.lock"), "keep-me\n", { mode: 0o600 });
    assert.equal(run(co, ["install"]).status, 0);
    assert.equal(readFileSync(join(cfgOf(co), ".setup.lock"), "utf8"), "keep-me\n", "opened in append mode: never truncated");
    // a symlinked config dir
    rmSync(cfgOf(co), { recursive: true, force: true });
    mkdirSync(join(co.root, "elsewhere"), { mode: 0o700 });
    symlinkSync(join(co.root, "elsewhere"), cfgOf(co));
    const dirlink = run(co, ["install"]);
    assert.equal(dirlink.status, 1);
    assert.match(dirlink.stderr, /real directory of yours with mode 0700/);
  });
});

test("HERDR_WEBUI_CONFIG must be absolute, and install/update/adopt refuse any config dir but ~/.config/herdr-webui (the door says so before it creates anything)", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const rel = run(co, ["install"], { HERDR_WEBUI_CONFIG: "relative/config.json" });
    assert.equal(rel.status, 1);
    assert.match(rel.stderr, /HERDR_WEBUI_CONFIG must be an absolute path/);
    const alt = join(co.root, "alt");
    mkdirSync(alt, { mode: 0o700 });
    for (const cmd of ["install", "update", "adopt"]) {
      const r = run(co, [cmd, "--yes", ...(cmd === "install" ? ["--features", "core"] : [])], { HERDR_WEBUI_CONFIG: join(alt, "config.json") });
      assert.equal(r.status, 2, `${cmd}: ${r.stderr}`);
      assert.match(r.stderr, /refused: HERDR_WEBUI_CONFIG points at/);
    }
    assert.equal(existsSync(join(alt, ".setup.lock")), false);
    assert.equal(existsSync(join(co.home, ".config")), false, "the default config dir is not touched");
    assert.equal(run(co, ["status"], { HERDR_WEBUI_CONFIG: join(alt, "config.json") }).status, 0, "status is allowed");
  });
});

test("sudo/doas/pkexec environments are refused, and a HOME that group or others can write to is refused before anything is written", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    for (const v of ["SUDO_USER", "SUDO_UID", "DOAS_USER", "PKEXEC_UID"]) {
      const r = run(co, ["install"], { [v]: "1" });
      assert.equal(r.status, 1, v);
      assert.match(r.stderr, /do not run this as root or through sudo\/doas\/pkexec/, v);
    }
    chmodSync(co.home, 0o775);
    const r = run(co, ["install"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /HOME must be yours and not writable by group or others/);
    assert.equal(existsSync(join(co.home, ".config")), false, "nothing was created");
    assert.equal(rec(co), "");
  });
});

test("--pulled and --prev-commit typed by the user are refused with exit 2 (only the door adds them)", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    for (const args of [["update", "--pulled"], ["update", "--prev-commit", "none"], ["update", "--prev-commit=none"], ["status", "--pulled"]]) {
      const r = run(co, args);
      assert.equal(r.status, 2, args.join(" "));
      assert.match(r.stderr, /is set by the door itself/);
      assert.equal(rec(co), "", args.join(" "));
    }
  });
});

// =====================================================================================================================================================
// ---- the wizard THROUGH the door (T8 part 2): the real cli.ts on a fresh checkout copy (no node_modules), stub npm/systemctl/herdr/pi/podman --------
// =====================================================================================================================================================

const UID = process.getuid!();
const NODE_DIR = dirname(process.execPath);
const wenv = (co: Checkout, extra: Record<string, string> = {}): Record<string, string> => ({ PATH: `${co.bin}:${NODE_DIR}:/usr/bin:/bin`, HOME: co.home, XDG_RUNTIME_DIR: `/run/user/${UID}`, USER: "setup-test", ...extra });
const wiz = (co: Checkout, args: string[], extra: Record<string, string> = {}): SpawnSyncReturns<string> =>
  spawnSync(BASH, [door(co), ...args], { env: wenv(co, extra), cwd: co.root, encoding: "utf8", input: "", timeout: 180_000 });
const wizOut = (r: SpawnSyncReturns<string>): string => `${r.stdout}${r.stderr}`;
const CFG = (co: Checkout): string => join(co.home, ".config", "herdr-webui");
const APP = (co: Checkout): string => join(co.home, ".local", "share", "herdr-webui", "app");
const read = (p: string): string => readFileSync(p, "utf8");

/** the host the wizard expects: ~/.pi/agent, the 0700 config dir with the door's lock file; token.hash when `token` (install.sh refuses to write the unit without it) */
function prep(co: Checkout, o: { token?: boolean } = {}): void {
  mkdirSync(join(co.home, ".pi", "agent"), { recursive: true, mode: 0o700 });
  mkdirSync(CFG(co), { recursive: true, mode: 0o700 }); chmodSync(CFG(co), 0o700);
  writeFileSync(join(CFG(co), ".setup.lock"), "", { mode: 0o600 });
  if (o.token === true) initToken(CFG(co)); // a real hash: the release's `main.ts check` reads it
}
const stubLines = (co: Checkout): string[] => read(co.stubLog).split("\n").filter((l) => l !== "");
/** every regular file under `dir` (relative paths), for "the canary is in no file of the run" */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(p); } };
  walk(dir);
  return out;
}
const installCore = async (opts: Parameters<typeof makeCheckout>[0], fn: (co: Checkout) => Promise<void> | void, features = "core,quota"): Promise<void> => {
  await withCo({ fullSrc: true, ...opts }, async (co) => {
    prep(co, { token: true });
    const r = wiz(co, ["install", "--yes", "--features", features, "--no-start"]);
    assert.equal(r.status, 0, `the baseline install: ${wizOut(r)}`);
    await fn(co);
  });
};

test("a fresh clone without node_modules: status works and writes nothing (the HOME hash is identical)", async () => {
  await withCo({ git: false, fullSrc: true }, (co) => {
    prep(co);
    assert.equal(existsSync(join(co.repo, "node_modules")), false, "the fixture really has no node_modules");
    const before = homeHash(co.home);
    const st = wiz(co, ["status"]);
    assert.equal(st.status, 0, wizOut(st));
    assert.match(st.stdout, /not installed/);
    assert.equal(homeHash(co.home), before);
    assert.equal(existsSync(join(co.repo, "node_modules")) || existsSync(join(co.repo, "dist")), false);
  });
});

test("install --dry-run on a fresh clone prints the plan and changes nothing (the HOME hash is identical), with and without --features", async () => {
  await withCo({ git: false, fullSrc: true }, (co) => {
    prep(co);
    const before = homeHash(co.home);
    for (const args of [["install", "--dry-run", "--yes", "--no-features"], ["install", "--dry-run", "--yes", "--features", "core,quota", "--no-start"]]) {
      const r = wiz(co, args);
      assert.equal(r.status, 0, `${args.join(" ")}: ${wizOut(r)}`);
      assert.match(r.stdout, /Plan:/);
      assert.equal(homeHash(co.home), before, `${args.join(" ")}: HOME unchanged`);
    }
    assert.equal(existsSync(join(co.repo, "node_modules")) || existsSync(join(co.repo, "dist")), false, "no npm ci, no build, no dist in a dry run");
    assert.ok(!stubLines(co).some((l) => /^npm /.test(l)), "no npm call");
    // the dry-run wording of the two refusal kinds
    const tok = wiz(co, ["install", "--dry-run", "--yes", "--features", "core", "--no-start"]);
    assert.equal(tok.status, 0, wizOut(tok));
    assert.match(wizOut(tok), /would refuse/);
    const skip = wiz(co, ["install", "--dry-run", "--yes", "--features", "claude", "--no-start"]);
    assert.equal(skip.status, 0, wizOut(skip));
    assert.match(wizOut(skip), /would skip: Claude usage meter \(poll\): .*credentials file was not found/);
  });
});

test("install --yes --features core,quota --no-start --token-file F: unit, extensions, config keys, install.json, the build argv, the token file; exit 0 and the token plaintext only in its file", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co);
    const tokDir = join(co.root, "tok"); mkdirSync(tokDir, { mode: 0o700 }); chmodSync(tokDir, 0o700);
    const tokFile = join(tokDir, "login.token");
    const r = wiz(co, ["install", "--yes", "--features", "core,quota", "--no-start", "--token-file", tokFile]);
    assert.equal(r.status, 0, wizOut(r));
    const unit = read(join(co.home, ".config", "systemd", "user", "herdr-webui.service"));
    assert.ok(unit.includes(`${APP(co)}/current/src/server/main.ts`), "[lc109] the unit runs the deployed release");
    assert.ok(unit.includes("HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json"));
    assert.ok(!unit.includes("@@"), "no unsubstituted placeholder");
    for (const ext of ["quota-guard", "usage-export"]) assert.ok(existsSync(join(co.home, ".pi", "agent", "extensions", ext, ".herdr-webui-installed")), `${ext} has its marker`);
    const cfg = JSON.parse(read(join(CFG(co), "config.json"))) as Record<string, unknown>;
    assert.equal(cfg.cookieSecure, false);
    assert.equal(cfg.herdrBin, join(co.bin, "herdr"), "herdrBin is the herdr the wizard found (the stub dir is first on PATH)");
    const state = JSON.parse(read(join(CFG(co), "install.json"))) as { v: number; features: Record<string, { fingerprint: Record<string, unknown> }> };
    assert.equal(state.v, 1);
    assert.deepEqual(Object.keys(state.features).sort(), ["core", "quota"]);
    assert.ok(Object.keys(state.features.quota!.fingerprint).length > 0, "the quota fingerprint is recorded");
    const lines = stubLines(co);
    const ci = lines.findIndex((l) => l === "npm ci --ignore-scripts");
    const build = lines.findIndex((l) => l === "npm run build");
    assert.ok(ci >= 0 && build > ci, `npm ci then the release build: ${lines.join(" | ")}`);
    assert.ok(lines.includes("systemctl --user daemon-reload"));
    assert.ok(!lines.some((l) => /systemctl --user (enable|start)/.test(l)), "--no-start: the service is not enabled or started");
    assert.ok(existsSync(join(APP(co), "current", "dist", "web", "index.html")), "the build is in the current release");
    assert.equal(existsSync(join(co.repo, "dist")), false, "the checkout is never built into");
    // the token: a 0600 file with the plaintext, token.hash beside the config, the plaintext nowhere else
    assert.equal((statSync(tokFile).mode & 0o777).toString(8), "600");
    const plain = read(tokFile).trim();
    assert.ok(plain.length >= 20);
    assert.ok(existsSync(join(CFG(co), "token.hash")));
    assert.ok(!wizOut(r).includes(plain), "the token never reaches stdout/stderr");
    for (const f of filesUnder(co.root)) if (f !== tokFile) assert.ok(!read(f).includes(plain), `the token is not in ${f}`);
  });
});

test("install with a pre-created token.hash: exit 0, the token is not rotated, install.json lists core and quota", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    const hash = read(join(CFG(co), "token.hash"));
    const r = wiz(co, ["install", "--yes", "--features", "core,quota", "--no-start"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /a login token already exists - it is never rotated by install/);
    assert.equal(read(join(CFG(co), "token.hash")), hash);
    assert.deepEqual(Object.keys((JSON.parse(read(join(CFG(co), "install.json"))) as { features: object }).features).sort(), ["core", "quota"]);
  });
});

// a non-interactive install without a token refuses EARLY (exit 2, nothing written)
test("install --yes without token.hash and without --token-file refuses early: exit 2 with the fixed text, nothing is written", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co);
    const before = homeHash(co.home);
    const r = wiz(co, ["install", "--yes", "--features", "core,quota", "--no-start"]);
    assert.equal(r.status, 2, wizOut(r));
    assert.ok(r.stderr.includes("--yes (or a non-TTY run) needs an existing login token or --token-file PATH: run `node src/server/main.ts init` once in a terminal, or pass --token-file PATH (created 0600, never printed)"), r.stderr);
    assert.equal(homeHash(co.home), before, "nothing written");
    assert.ok(!stubLines(co).some((l) => /^npm /.test(l)), "no npm call before the refusal");
  });
});

test("consent: a risky feature selected under --yes without its token is dropped alone (exit 3, core installed, nothing of it written); with the token it is installed (ollama create-from-pi); the canary key reaches no stdout, stderr, log or other file", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    const CANARY = CANARY_KEY;
    writeFileSync(join(co.home, ".pi", "agent", "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: CANARY } }), { mode: 0o600 });
    const keyDir = join(co.root, "keys"); mkdirSync(keyDir, { mode: 0o700 }); chmodSync(keyDir, 0o700);
    const keyFile = join(keyDir, "ollama.key");
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, ollama: { mode: "create-from-pi", path: keyFile } }), { mode: 0o600 });
    const no = wiz(co, ["install", "--yes", "--features", "core,ollama", "--no-start", "--answers", answers]);
    assert.equal(no.status, 3, wizOut(no));
    assert.match(no.stdout, /Failed:\s+- ollama: consent for "ollama-create" is required/);
    assert.ok(existsSync(join(co.home, ".config", "systemd", "user", "herdr-webui.service")), "core is installed");
    assert.equal(existsSync(keyFile), false, "no key file");
    assert.deepEqual(Object.keys((JSON.parse(read(join(CFG(co), "install.json"))) as { features: object }).features), ["core"]);
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { ollamaKeyFile?: string }).ollamaKeyFile, undefined);
    assert.ok(!wizOut(no).includes(CANARY));
    const ok = wiz(co, ["install", "--yes", "--features", "core,ollama", "--no-start", "--answers", answers, "--accept-risk", "ollama-create"]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.equal(read(keyFile).trim(), CANARY, "the key file holds the key");
    assert.equal((statSync(keyFile).mode & 0o777).toString(8), "600");
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { ollamaKeyFile?: string }).ollamaKeyFile, keyFile, "config.json points at the key file");
    assert.ok(!wizOut(ok).includes(CANARY), "the key never reaches stdout/stderr");
    for (const f of filesUnder(co.root)) if (f !== keyFile && f !== join(co.home, ".pi", "agent", "auth.json")) assert.ok(!read(f).includes(CANARY), `the key is not in ${f}`);
  });
});

test("ollama create-from-pi with its DEFAULT target (<config dir>/ollama.key) works and config.json points at it", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    writeFileSync(join(co.home, ".pi", "agent", "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: CANARY_KEY } }), { mode: 0o600 });
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, ollama: { mode: "create-from-pi" } }), { mode: 0o600 });
    const r = wiz(co, ["install", "--yes", "--features", "core,ollama", "--no-start", "--answers", answers, "--accept-risk", "ollama-create"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.equal(read(join(CFG(co), "ollama.key")).trim(), CANARY_KEY);
    assert.equal((statSync(join(CFG(co), "ollama.key")).mode & 0o777).toString(8), "600");
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { ollamaKeyFile?: string }).ollamaKeyFile, join(CFG(co), "ollama.key"));
  });
});

test("a failing quota installer (a foreign extension dir without the marker) exits 3, core is installed and recorded, quota is not", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    const foreign = join(co.home, ".pi", "agent", "extensions", "quota-guard");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "mine.txt"), "not ours\n");
    const r = wiz(co, ["install", "--yes", "--features", "core,quota", "--no-start"]);
    assert.equal(r.status, 3, wizOut(r));
    assert.match(r.stdout, /Failed:\s+- quota:/);
    assert.ok(existsSync(join(co.home, ".config", "systemd", "user", "herdr-webui.service")), "core is installed");
    assert.equal(read(join(foreign, "mine.txt")), "not ours\n", "the foreign directory is untouched");
    const state = JSON.parse(read(join(CFG(co), "install.json"))) as { features: Record<string, unknown> };
    assert.deepEqual(Object.keys(state.features), ["core"], "install.json records only what succeeded");
  });
});

test("install again adds only a missing feature: the config bytes are identical, the installed features say 'already installed'", async () => {
  await installCore({ git: false }, (co) => {
    const cfgBefore = read(join(CFG(co), "config.json"));
    const again = wiz(co, ["install", "--yes", "--features", "core,quota,ideas", "--no-start"]);
    assert.equal(again.status, 0, wizOut(again));
    assert.match(again.stdout, /already installed - nothing re-applied/);
    assert.equal(read(join(CFG(co), "config.json")), cfgBefore, "config.json untouched");
    const state = JSON.parse(read(join(CFG(co), "install.json"))) as { features: Record<string, unknown> };
    assert.deepEqual(Object.keys(state.features).sort(), ["core", "ideas", "quota"]);
    const nothing = wiz(co, ["install", "--yes", "--features", "core,quota,ideas", "--no-start"]);
    assert.equal(nothing.status, 0, wizOut(nothing));
    assert.match(nothing.stdout, /nothing to do: every selected feature is already installed/);
  });
});

// wizard bugs #2/#3 (lead informed): `todo` rows state the intended behaviour
test("a SELECTED feature dropped by a blocking check is listed in the report, exits 3 and is NOT recorded in install.json (claude without a credentials file)", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    const r = wiz(co, ["install", "--yes", "--features", "claude", "--no-start"]);
    assert.equal(r.status, 3, wizOut(r));
    assert.match(r.stdout, /Failed:\s+- claude: .*credentials file was not found/);
    const state = JSON.parse(read(join(CFG(co), "install.json"))) as { features: Record<string, unknown> };
    assert.deepEqual(Object.keys(state.features), ["core"], "only core is recorded");
  });
});

test("claude: selection + token enables it (config key), without the token it is dropped alone (exit 3); the credentials file content is never read", async () => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    mkdirSync(join(co.home, ".claude"), { mode: 0o700 });
    const creds = join(co.home, ".claude", ".credentials.json");
    writeFileSync(creds, '{"canary":"CANARY-CLAUDE-TOKEN-4411"}', { mode: 0o600 });
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, claude: { path: creds } }), { mode: 0o600 });
    const no = wiz(co, ["install", "--yes", "--features", "claude", "--no-start", "--answers", answers]);
    assert.equal(no.status, 3, wizOut(no));
    assert.match(no.stdout, /Failed:\s+- claude: consent for "claude" is required/);
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { claudeCredentialsFile?: string }).claudeCredentialsFile, undefined);
    const ok = wiz(co, ["install", "--yes", "--features", "claude", "--no-start", "--answers", answers, "--accept-risk", "claude"]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { claudeCredentialsFile?: string }).claudeCredentialsFile, creds);
    assert.ok(!wizOut(ok).includes("CANARY-CLAUDE-TOKEN-4411"));
    assert.ok(!stubLines(co).some((l) => l.includes("CANARY-CLAUDE")));
  });
});

test("containers end to end with stub podman: the consents arm it (answers: signing + roots list), build.sh runs (stub podman build), the config block, the signing key and agent unit; without the tokens it is dropped alone", async (t) => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    for (const n of ["newuidmap", "newgidmap", "pasta"]) co.stub(n, "exit 0");
    writeFileSync(join(co.bin, "claude"), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("fake elf for the magic check")]), { mode: 0o755 });
    const root = join(co.root, "projects");
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, signing: true, containers: { roots: [root] } }), { mode: 0o600 });
    const no = wiz(co, ["install", "--yes", "--features", "containers", "--no-start", "--answers", answers]);
    if (/cgroup v2 \(or its cpu\/memory\/pids delegation\) is missing/.test(wizOut(no))) return t.skip("this host has no cgroup v2 delegation for the containers prerequisite check");
    assert.equal(no.status, 3, wizOut(no));
    assert.match(no.stdout, /Failed:\s+- containers: consent for/);
    assert.ok(!stubLines(co).some((l) => l.startsWith("podman build")), "nothing was built without the consent");
    const ok = wiz(co, ["install", "--yes", "--features", "containers", "--no-start", "--answers", answers, "--accept-risk", "containers,signing-key"]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.ok(stubLines(co).some((l) => /^podman build .*-t localhost\/herdr-webui-agent /.test(l)), "build.sh ran against the stub podman");
    const cfg = JSON.parse(read(join(CFG(co), "config.json"))) as { containers?: { enabled?: boolean; roots?: string[] } };
    assert.equal(cfg.containers?.enabled, true);
    assert.deepEqual(cfg.containers?.roots, [root]);
    assert.ok(existsSync(join(CFG(co), "container-keys", "container-signing.pub")), "the signing key pair exists");
    assert.ok(existsSync(join(co.home, ".config", "systemd", "user", "herdr-webui-signing-agent.service")));
    assert.ok(stubLines(co).includes("systemctl --user enable --now herdr-webui-signing-agent.service"));
    assert.ok("containers" in (JSON.parse(read(join(CFG(co), "install.json"))) as { features: object }).features);
  });
});

test("containers: the signing PUBLIC key line is printed so it can be registered at the Git host (and never the private key)", async (t) => {
  await withCo({ fullSrc: true }, (co) => {
    prep(co, { token: true });
    for (const n of ["newuidmap", "newgidmap", "pasta"]) co.stub(n, "exit 0");
    writeFileSync(join(co.bin, "claude"), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("fake elf")]), { mode: 0o755 });
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, signing: true, containers: { roots: [join(co.root, "projects")] } }), { mode: 0o600 });
    const r = wiz(co, ["install", "--yes", "--features", "containers", "--no-start", "--answers", answers, "--accept-risk", "containers,signing-key"]);
    if (/cgroup v2 \(or its cpu\/memory\/pids delegation\) is missing/.test(wizOut(r))) return t.skip("no cgroup v2 delegation");
    assert.equal(r.status, 0, wizOut(r));
    const pub = read(join(CFG(co), "container-keys", "container-signing.pub")).trim().split(" ").slice(0, 2).join(" ");
    assert.ok(r.stdout.includes(pub), "the public key line is in the report");
    const priv = read(join(CFG(co), "container-keys", "container-signing"));
    assert.ok(!wizOut(r).includes(priv.split("\n")[1] ?? "never"), "the private key never reaches the output");
  });
});


// =====================================================================================================================================================
// ---- update and status THROUGH the door (T8c): install first, then update against the fixture checkout ------------------------------------------------
// =====================================================================================================================================================

/** an installed fixture: core + quota + ideas through the wizard, the fake http server answering for the configured port */
async function withInstalled(opts: Parameters<typeof makeCheckout>[0], fn: (co: Checkout, http: { port: number }) => Promise<void> | void): Promise<void> {
  await withCo({ fullSrc: true, ...opts }, async (co) => {
    prep(co, { token: true });
    const r = wiz(co, ["install", "--yes", "--features", "core,quota,ideas", "--no-start"]);
    assert.equal(r.status, 0, `the baseline install: ${wizOut(r)}`);
    const http = await co.startHttp();
    setConfig(co, { port: http.port });
    await fn(co, http);
  });
}
const setConfig = (co: Checkout, patch: Record<string, unknown>): void => {
  const f = join(CFG(co), "config.json");
  const cfg = JSON.parse(read(f)) as Record<string, unknown>;
  writeFileSync(f, JSON.stringify({ ...cfg, ...patch }, null, 2), { mode: 0o600 });
};
/** a real process in `cwd` that the systemctl stub reports as the service's MainPID */
function withMainPid(co: Checkout, cwd: string, fn: () => void): void {
  const child = spawn("/bin/sleep", ["120"], { cwd, stdio: "ignore" });
  const flag = join(co.root, "flags", "mainpid");
  try { writeFileSync(flag, String(child.pid)); fn(); } finally { rmSync(flag, { force: true }); child.kill("SIGKILL"); }
}
const stateOf = (co: Checkout): { repoCommit: string | null; prevCommit: string | null; remoteUrl: string | null; remoteUrlSha256?: string | null; features: Record<string, { fingerprint: Record<string, unknown> }> } => JSON.parse(read(join(CFG(co), "install.json")));
const live = (co: Checkout): string => read(join(APP(co), "current", "dist", "web", "index.html"));

test("a non-git checkout updates without a pull: a new release, unchanged pieces say so, the previous release is kept, the service is restarted and verified; a second update works too", async () => {
  await withInstalled({ git: false }, (co) => {
    const before = live(co);
    const r = wiz(co, ["update", "--yes"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /dependencies installed, the web client built and switched as a release/);
    assert.match(r.stdout, /quota guard.*unchanged, nothing re-run/);
    assert.match(r.stdout, /herdr-ideas.*unchanged, nothing re-run/);
    assert.match(r.stdout, /the service restarted/);
    assert.match(r.stdout, /the service is active/);
    assert.match(r.stdout, /the served page's asset references match the fresh build/);
    assert.notEqual(live(co), before, "the new build is live");
    assert.equal(read(join(APP(co), "previous", "dist", "web", "index.html")), before, "the previous release is kept");
    assert.equal(existsSync(join(co.repo, "dist")), false, "the checkout is never built into");
    assert.ok(stubLines(co).includes("systemctl --user restart herdr-webui"));
    const second = wiz(co, ["update", "--yes"]);
    assert.equal(second.status, 0, wizOut(second));
    assert.ok(existsSync(join(APP(co), "previous", "dist", "web", "index.html")), "a previous release after the second update too");
  });
});

test("update --no-restart switches the release and does not restart; the next update restarts into it", async () => {
  await withInstalled({ git: false }, (co) => {
    const before = live(co);
    const r = wiz(co, ["update", "--yes", "--no-restart"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /restart pending/);
    assert.notEqual(live(co), before, "the new release is current");
    assert.equal(read(join(APP(co), "previous", "dist", "web", "index.html")), before);
    assert.ok(!stubLines(co).some((l) => l === "systemctl --user restart herdr-webui"), "no restart");
    // status sees it too, by where the running process (MainPID's cwd) still is: the old release, or the checkout on a first upgrade
    for (const [label, cwd] of [["the old release", realpathSync(join(APP(co), "previous"))], ["the checkout", co.repo]] as const) {
      withMainPid(co, cwd, () => assert.match(wiz(co, ["status"]).stdout, /restart pending/, `the process still runs from ${label}`));
    }
    const again = wiz(co, ["update", "--yes"]);
    assert.equal(again.status, 0, wizOut(again));
    assert.ok(stubLines(co).includes("systemctl --user restart herdr-webui"));
    withMainPid(co, realpathSync(join(APP(co), "current")), () => {
      const st = wiz(co, ["status"]).stdout;
      assert.match(st, /installed and up to date/);
      assert.doesNotMatch(st, /restart pending/, "the process runs the current release");
    });
  });
});

test("status after an update: version, every installed feature 'installed and up to date', nothing stale; it writes nothing", async () => {
  await withInstalled({ git: false }, (co) => {
    assert.equal(wiz(co, ["update", "--yes"]).status, 0);
    const before = homeHash(co.home);
    const st = wiz(co, ["status"]);
    assert.equal(st.status, 0, wizOut(st));
    assert.match(st.stdout, /web UI as a user service: installed and up to date/);
    assert.match(st.stdout, /quota guard.*installed and up to date/);
    assert.match(st.stdout, /herdr-ideas.*installed and up to date/);
    assert.doesNotMatch(st.stdout, /stale|missing artifact/);
    assert.equal(homeHash(co.home), before, "status writes nothing");
  });
});

test("update.restart, a changed source: only the changed piece re-runs (quota), the unchanged one (ideas) does not", async () => {
  await withInstalled({ git: false }, (co) => {
    const marker = join(co.home, ".pi", "agent", "extensions", "quota-guard", ".herdr-webui-installed");
    const ideasBin = join(co.home, ".local", "bin", "herdr-ideas");
    const ideasBefore = existsSync(ideasBin) ? read(ideasBin) : "";
    const src = join(co.repo, "deploy", "quota-guard", "quota-guard.ts");
    writeFileSync(src, `${read(src)}\n// a local change that makes the quota fingerprint stale\n`);
    const st = wiz(co, ["status"]);
    assert.match(st.stdout, /quota guard.*stale/, "status sees the stale piece");
    const r = wiz(co, ["update", "--yes"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /quota guard.*(changed|re-running)/);
    assert.match(r.stdout, /herdr-ideas.*unchanged, nothing re-run/);
    assert.ok(existsSync(marker));
    assert.ok(filesUnder(join(co.home, ".pi", "agent", "extensions", "quota-guard")).some((f) => read(f).includes("a local change that makes the quota fingerprint stale")), "the changed source was re-copied");
    assert.equal(existsSync(ideasBin) ? read(ideasBin) : "", ideasBefore, "the ideas command was not touched");
    assert.match(wiz(co, ["status"]).stdout, /quota guard.*installed and up to date/);
  });
});

test("a failing build leaves the current release untouched, nothing is switched or restarted, the rollback commands are printed", async () => {
  await withInstalled({ git: false }, (co) => {
    const before = live(co);
    co.flag("build-fails");
    const r = wiz(co, ["update", "--yes"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /the build failed/);
    assert.match(r.stdout, /rollback: /);
    assert.equal(live(co), before, "the live release is untouched");
    assert.equal(existsSync(join(APP(co), "previous")), false, "no switch happened");
    assert.ok(!stubLines(co).some((l) => l === "systemctl --user restart herdr-webui"), "no restart");
    co.flag("build-fails", false);
    co.flag("ci-fails");
    const ci = wiz(co, ["update", "--yes"]);
    assert.notEqual(ci.status, 0);
    assert.match(ci.stdout, /npm ci failed/);
    assert.equal(live(co), before);
  });
});

test("a planted unknown config key stops the update and names the key; nothing was changed", async () => {
  await withInstalled({ git: false }, (co) => {
    setConfig(co, { plantedUnknownKey: 1 });
    const n0 = stubLines(co).length;
    const before = live(co);
    const stateBefore = read(join(CFG(co), "install.json"));
    const r = wiz(co, ["update", "--yes"]);
    assert.notEqual(r.status, 0);
    assert.match(wizOut(r), /plantedUnknownKey/);
    assert.match(r.stdout, /the new build rejects the current config/);
    assert.equal(live(co), before);
    assert.equal(read(join(CFG(co), "install.json")), stateBefore, "install.json untouched");
    assert.ok(!stubLines(co).slice(n0).some((l) => l.startsWith("npm run build")), "the build did not even start");
  });
});

test("the served-asset check: a server that serves the fresh page matches; one that serves another page fails the verification (the build is already live)", async () => {
  await withInstalled({ git: false }, async (co, http) => {
    const ok = wiz(co, ["update", "--yes"]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.match(ok.stdout, /the served page's asset references match the fresh build/);
    void http;
    // a server that serves another page: the verification fails AFTER the apply (exit 3, the new build is live), the rollback is printed
    const other = await co.startHttp({ body: "<html>some other page</html>" });
    setConfig(co, { port: other.port });
    const bad = wiz(co, ["update", "--yes"]);
    assert.equal(bad.status, 3, wizOut(bad));
    assert.match(bad.stdout, /the served web page did not match the fresh build/);
    assert.match(bad.stdout, /rollback: /);
    assert.match(bad.stdout, /setup\.sh back/, "the rollback text names setup.sh back");
  });
});

test("B4: the app rewrites index.html on serve (data-palette, a theme-color meta): the check compares the asset references and the referenced .js, so the update still passes", async () => {
  await withInstalled({ git: false }, async (co) => {
    const rewritten = await co.startHttp({ rewrite: true });
    setConfig(co, { port: rewritten.port });
    const r = wiz(co, ["update", "--yes"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /asset references match the fresh build/);
  });
});

test("the verify poll is bounded: a server that accepts and never answers, and a port nobody listens on, both end in a failed verification (exit 3) within a minute, never a hang", async () => {
  await withInstalled({ git: false }, async (co) => {
    const hang = await co.startHttp({ hang: true });
    setConfig(co, { port: hang.port });
    const t0 = Date.now();
    const r = wiz(co, ["update", "--yes"]);
    const took = Date.now() - t0;
    assert.equal(r.status, 3, wizOut(r));
    assert.match(r.stdout, /the served web page did not match the fresh build/);
    assert.ok(took < 60_000, `the poll ended after ${took} ms`);
    hang.close();
    setConfig(co, { port: co.port }); // nothing listens there (the git daemon was never started)
    const t1 = Date.now();
    const closed = wiz(co, ["update", "--yes"]);
    assert.equal(closed.status, 3, wizOut(closed));
    assert.ok(Date.now() - t1 < 60_000);
  });
});

test("hand-edited install.json never acts: a corrupt one is refused with the adopt --force hint; a feature the install lists but whose artifact is missing is only REPORTED with the manual command and never run", async () => {
  await withInstalled({ git: false }, (co) => {
    const f = join(CFG(co), "install.json");
    const good = read(f);
    const n0 = stubLines(co).length;
    writeFileSync(f, good.replace('"v": 1', '"v": 1, "bogus": true'), { mode: 0o600 });
    const bad = wiz(co, ["update", "--yes"]);
    assert.notEqual(bad.status, 0);
    assert.match(wizOut(bad), /install\.json is corrupt/);
    assert.match(wizOut(bad), /adopt --force/);
    assert.ok(!stubLines(co).slice(n0).some((l) => l.startsWith("npm ")), "nothing ran");
    // a feature listed in the state whose artifact is gone: reported, not reinstalled
    writeFileSync(f, good, { mode: 0o600 });
    rmSync(join(co.home, ".pi", "agent", "extensions", "usage-export"), { recursive: true });
    const r = wiz(co, ["update", "--yes"]);
    assert.match(r.stdout, /install --features quota/);
    assert.equal(existsSync(join(co.home, ".pi", "agent", "extensions", "usage-export")), false, "the missing artifact is NOT reinstalled by the update");
  });
});

test("a changed login token: the update is blocked without --accept-token-change (the finding says what to do); with the flag it goes on, says ACCEPTED and refreshes the stored fingerprint", async () => {
  await withInstalled({ git: false }, (co) => {
    rotateToken(CFG(co)); // a changed token, without the wizard
    const fpBefore = JSON.stringify(stateOf(co).features.core?.fingerprint);
    const blocked = wiz(co, ["update", "--yes"]);
    assert.notEqual(blocked.status, 0, wizOut(blocked));
    assert.match(wizOut(blocked), /login token CHANGED/);
    assert.match(wizOut(blocked), /accept-token-change/);
    assert.equal(JSON.stringify(stateOf(co).features.core?.fingerprint), fpBefore, "the stored fingerprint is not refreshed when blocked");
    const ok = wiz(co, ["update", "--yes", "--accept-token-change"]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.match(ok.stdout, /ACCEPTED/);
    assert.notEqual(JSON.stringify(stateOf(co).features.core?.fingerprint), fpBefore, "the new fingerprint is recorded");
    assert.equal(wiz(co, ["update", "--yes"]).status, 0, "and the next plain update passes");
    for (const cmd of ["install", "status", "adopt"]) {
      const r = wiz(co, [cmd, "--accept-token-change", ...(cmd === "install" ? ["--yes", "--no-features"] : [])]);
      assert.equal(r.status, 2, `${cmd}: ${wizOut(r)}`);
    }
  });
});

test("SIGINT to the running update: exit 130 and the lock is released (the kernel drops it with the process)", async () => {
  await withInstalled({ git: false }, async (co) => {
    co.stub("npm", `echo "npm $*" >> "${co.stubLog}"\nif [ "$1" = ci ]; then echo $$ > "${co.root}/sleeper.pid"; exec sleep 60; fi\nexit 0`);
    const child = spawn(BASH, [door(co), "update", "--yes"], { env: wenv(co), cwd: co.root, stdio: "ignore" });
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    try {
      await waitFor("npm ci to start", () => stubLines(co).filter((l) => l === "npm ci --ignore-scripts").length >= 2, 30_000);
      assert.equal(lockFree(co), false, "the lock is held while the update runs");
      child.kill("SIGINT");
      assert.equal(await exited, 130);
      assert.equal(lockFree(co), true, "the lock is released");
    } finally {
      child.kill("SIGKILL");
      try { process.kill(Number(read(join(co.root, "sleeper.pid"))), "SIGKILL"); } catch { /* gone */ }
    }
  });
});

test("update --pull from the git daemon remote: range and diffstat are printed, fast-forward by sha, and the NEW cli.ts runs (a commit that makes cli.ts print a marker line); install.json records the new commit and the remote's sha256", { skip: !daemon }, async () => {
  await withInstalled({ git: true }, async (co) => {
    assert.equal(await co.startDaemon(), true);
    const old = co.git(["rev-parse", "HEAD"]).stdout.trim();
    const cli = read(join(co.repo, "src", "server", "setup", "cli.ts"));
    const pushed = co.pushCommit("src/server/setup/cli.ts", `console.log("NEW-CLI-MARKER");\n${cli}`, "make cli.ts announce itself");
    const r = wiz(co, ["update", "--yes", "--pull"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, new RegExp(`remote\\.origin\\.url = git://127\\.0\\.0\\.1:${co.port}/remote\\.git`));
    assert.match(r.stdout, /make cli\.ts announce itself/);
    assert.ok(r.stdout.includes("NEW-CLI-MARKER"), "the NEW cli.ts is the one that ran");
    assert.equal(co.git(["rev-parse", "HEAD"]).stdout.trim(), pushed);
    const st = stateOf(co);
    assert.equal(st.repoCommit, pushed);
    assert.equal(st.prevCommit, old);
    assert.equal(st.remoteUrl, null, "the raw URL is never stored");
    assert.match(String(st.remoteUrlSha256), /^[0-9a-f]{64}$/);
    // the pin now binds: another remote URL is refused by the door
    co.git(["remote", "set-url", "origin", `git://127.0.0.1:${co.port}/other.git`]);
    const bad = wiz(co, ["update", "--yes", "--pull"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /pinned \(sha256\)/);
  });
});

test("a pull that only changes a containers input re-runs nothing else: quota and ideas stay untouched (the report says unchanged)", { skip: !daemon }, async () => {
  await withInstalled({ git: true }, async (co) => {
    assert.equal(await co.startDaemon(), true);
    co.pushCommit("deploy/containers/Containerfile", "FROM scratch\n", "touch the image inputs");
    const r = wiz(co, ["update", "--yes", "--pull"]);
    assert.equal(r.status, 0, wizOut(r));
    assert.match(r.stdout, /quota guard.*unchanged, nothing re-run/);
    assert.match(r.stdout, /herdr-ideas.*unchanged, nothing re-run/);
    assert.ok(!stubLines(co).some((l) => l.startsWith("podman build")), "no image build: containers is not installed here");
  });
});

// =====================================================================================================================================================
// ---- the review fixes seen through the door ------------------------------------------------------------------------------------------------------------
// =====================================================================================================================================================

test("HERDR_WEBUI_CONFIG anywhere but ~/.config/herdr-webui is refused with exit 2 for install, update and adopt (status and --dry-run are allowed), and nothing is written", async () => {
  await withCo({ fullSrc: true, git: false }, (co) => {
    prep(co, { token: true });
    const alt = join(co.root, "alt");
    mkdirSync(alt, { mode: 0o700 }); chmodSync(alt, 0o700);
    const extra = { HERDR_WEBUI_CONFIG: join(alt, "config.json") };
    for (const args of [["install", "--yes", "--features", "core", "--no-start"], ["update", "--yes"], ["adopt", "--yes"]]) {
      const r = wiz(co, args, extra);
      assert.equal(r.status, 2, `${args.join(" ")}: ${wizOut(r)}`);
      assert.match(wizOut(r), /HERDR_WEBUI_CONFIG/);
      assert.ok(!stubLines(co).some((l) => l.startsWith("npm ")), `${args[0]}: nothing ran`);
      assert.equal(existsSync(join(alt, "config.json")) || existsSync(join(alt, "install.json")), false, `${args[0]}: nothing was written there`);
    }
    assert.equal(wiz(co, ["status"], extra).status, 0, "status is allowed");
    assert.equal(wiz(co, ["install", "--dry-run", "--yes", "--no-features"], extra).status, 0, "--dry-run is allowed");
  });
});

test("--token-file is validated early: a relative path, a missing or 0755 directory, an existing file all exit 2 with nothing written; a good one works", async () => {
  await withCo({ fullSrc: true, git: false }, (co) => {
    prep(co);
    const before = homeHash(co.home);
    const open = join(co.root, "open"); mkdirSync(open); chmodSync(open, 0o755);
    const good = join(co.root, "good"); mkdirSync(good, { mode: 0o700 }); chmodSync(good, 0o700);
    writeFileSync(join(good, "exists.token"), "x", { mode: 0o600 });
    const base = ["install", "--yes", "--features", "core", "--no-start", "--token-file"];
    for (const [label, path] of [["relative", "login.token"], ["missing dir", join(co.root, "nope", "login.token")], ["a 0755 dir", join(open, "login.token")], ["an existing file", join(good, "exists.token")]] as const) {
      const r = wiz(co, [...base, path]);
      assert.equal(r.status, 2, `${label}: ${wizOut(r)}`);
      assert.match(r.stderr, /token-file/, label);
      assert.equal(homeHash(co.home), before, `${label}: nothing written`);
      assert.ok(!stubLines(co).some((l) => l.startsWith("npm ")), `${label}: nothing ran`);
    }
    const ok = wiz(co, [...base, join(good, "login.token")]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.equal((statSync(join(good, "login.token")).mode & 0o777).toString(8), "600");
  });
});

test("a consent-only refusal on an installed host (nothing new would be applied) exits 2 with 'refused:'; the update-only flags are refused on the other commands", async () => {
  await installCore({ git: false }, (co) => {
    mkdirSync(join(co.home, ".claude"), { mode: 0o700 });
    writeFileSync(join(co.home, ".claude", ".credentials.json"), "{}", { mode: 0o600 });
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, claude: { path: join(co.home, ".claude", ".credentials.json") } }), { mode: 0o600 });
    const before = homeHash(co.home);
    const r = wiz(co, ["install", "--yes", "--features", "core,claude", "--no-start", "--answers", answers]);
    assert.equal(r.status, 2, wizOut(r));
    assert.match(r.stderr, /refused:/);
    assert.equal(homeHash(co.home), before, "nothing changed");
    const ok = wiz(co, ["install", "--yes", "--features", "core,claude", "--no-start", "--answers", answers, "--accept-risk", "claude"]);
    assert.equal(ok.status, 0, wizOut(ok));
    // --accept-risk is repeatable: the lists merge
    const rep = wiz(co, ["install", "--yes", "--features", "core", "--no-start", "--accept-risk", "claude", "--accept-risk", "containers"]);
    assert.equal(rep.status, 0, wizOut(rep));
    for (const args of [["install", "--yes", "--features", "core", "--accept-token-change"], ["status", "--pulled"], ["adopt", "--prev-commit", "none"]]) {
      assert.equal(wiz(co, args).status, 2, args.join(" "));
    }
  });
});

test("install that STARTED the service verifies it: with a server serving the build the run exits 0 and enable --now ran; without one the verification fails after the apply (exit 3, the apply is not undone, install.json is written)", async () => {
  await withCo({ fullSrc: true, git: false }, async (co) => {
    prep(co, { token: true });
    const http = await co.startHttp();
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, port: http.port }), { mode: 0o600 });
    const ok = wiz(co, ["install", "--yes", "--features", "core", "--answers", answers]);
    assert.equal(ok.status, 0, wizOut(ok));
    assert.ok(stubLines(co).includes("systemctl --user enable --now herdr-webui"), "the service was started");
    assert.match(ok.stdout, /the served page's asset references match/);
    assert.equal((JSON.parse(read(join(CFG(co), "config.json"))) as { port?: number }).port, http.port, "a non-default port is written to the config");
  });
  await withCo({ fullSrc: true, git: false }, (co) => {
    prep(co, { token: true });
    const answers = join(co.root, "answers.json");
    writeFileSync(answers, JSON.stringify({ v: 1, port: co.port }), { mode: 0o600 }); // nobody listens there
    const t0 = Date.now();
    const bad = wiz(co, ["install", "--yes", "--features", "core", "--answers", answers]);
    assert.equal(bad.status, 3, wizOut(bad));
    assert.match(bad.stdout, /the served web page did not match the fresh build/);
    assert.ok(Date.now() - t0 < 60_000, "the verification poll is bounded");
    assert.ok(existsSync(join(co.home, ".config", "systemd", "user", "herdr-webui.service")), "the apply is not undone");
    assert.ok("core" in (JSON.parse(read(join(CFG(co), "install.json"))) as { features: object }).features, `install.json is still written: ${wizOut(bad)}`);
  });
});

test("adding features to a RUNNING install asks to restart: --no-restart beats --yes and prints the manual command; --yes restarts", async () => {
  await withCo({ fullSrc: true, git: false }, async (co) => {
    prep(co, { token: true });
    const http = await co.startHttp();
    const a0 = join(co.root, "a0.json");
    writeFileSync(a0, JSON.stringify({ v: 1, port: http.port }), { mode: 0o600 });
    assert.equal(wiz(co, ["install", "--yes", "--features", "core", "--answers", a0]).status, 0);
    const key = join(co.root, "ollama.key"); writeFileSync(key, "an-ollama-key\n", { mode: 0o600 });
    const a1 = join(co.root, "a1.json");
    writeFileSync(a1, JSON.stringify({ v: 1, ollama: { mode: "existing", path: key } }), { mode: 0o600 });
    const n0 = stubLines(co).length;
    const noRestart = wiz(co, ["install", "--yes", "--features", "core,ollama", "--answers", a1, "--no-restart"]);
    assert.equal(noRestart.status, 0, wizOut(noRestart));
    assert.match(noRestart.stdout, /restart the service to activate the config change: systemctl --user restart herdr-webui/);
    assert.ok(!stubLines(co).slice(n0).includes("systemctl --user restart herdr-webui"), "--no-restart beats --yes");
    // a second feature that changes the config again: --yes restarts
    mkdirSync(join(co.home, ".claude"), { mode: 0o700 });
    const creds = join(co.home, ".claude", ".credentials.json");
    writeFileSync(creds, "{}", { mode: 0o600 });
    const a2 = join(co.root, "a2.json");
    writeFileSync(a2, JSON.stringify({ v: 1, claude: { path: creds } }), { mode: 0o600 });
    const n1 = stubLines(co).length;
    const yes = wiz(co, ["install", "--yes", "--features", "core,claude", "--answers", a2, "--accept-risk", "claude"]);
    assert.equal(yes.status, 0, wizOut(yes));
    assert.ok(stubLines(co).slice(n1).includes("systemctl --user restart herdr-webui"), `--yes restarts: ${wizOut(yes)}`);
  });
});

test("the remote pin never re-pins silently: a changed remote.origin.url keeps the OLD hash and prints the NOT re-pinned line; --repin-remote re-pins; the flag is refused on every other command, before or after the command word", async () => {
  await withInstalled({ git: true }, (co) => {
    const url0 = co.git(["config", "--get", "remote.origin.url"]).stdout.trim();
    const pin0 = stateOf(co).remoteUrlSha256;
    assert.equal(pin0, sha256hex(url0), "the install recorded the hash of the raw remote url");
    assert.equal(stateOf(co).remoteUrl, null, "the raw url is never stored");
    const url1 = "https://git.example.invalid/moved/herdr-webui.git";
    co.git(["remote", "set-url", "origin", url1]);
    const keep = wiz(co, ["update", "--yes", "--no-pull"]);
    assert.equal(keep.status, 0, wizOut(keep));
    assert.match(wizOut(keep), /remote\.origin\.url changed since it was pinned: NOT re-pinned/);
    assert.match(wizOut(keep), /setup\.sh update --no-pull --repin-remote/);
    assert.equal(stateOf(co).remoteUrlSha256, pin0, "install.json keeps the old hash");
    const re = wiz(co, ["update", "--yes", "--repin-remote"]);
    assert.equal(re.status, 0, wizOut(re));
    assert.match(wizOut(re), /the remote pin was RE-PINNED to the current remote\.origin\.url .*\(--repin-remote\)/);
    assert.equal(stateOf(co).remoteUrlSha256, sha256hex(url1), "the new hash is recorded");
    assert.equal(stateOf(co).remoteUrl, null);
    // the flag exists for update only, and only AFTER the command word
    for (const args of [["--repin-remote", "install", "--yes", "--no-features"], ["install", "--yes", "--no-features", "--repin-remote"], ["status", "--repin-remote"], ["adopt", "--repin-remote"], ["--repin-remote", "status"]]) {
      const r = wiz(co, args);
      assert.equal(r.status, 2, `${args.join(" ")}: ${wizOut(r)}`);
    }
  });
});

test("the door refuses EARLY, before it creates anything: a foreign HERDR_WEBUI_CONFIG dir and a bad --token-file (exit 2, no config dir, no lock file); a correct run still creates the lock", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const alt = join(co.root, "alt"); mkdirSync(alt, { mode: 0o700 }); chmodSync(alt, 0o700);
    const r = run(co, ["install", "--yes", "--features", "core", "--no-start"], { HERDR_WEBUI_CONFIG: join(alt, "config.json") });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /refused: HERDR_WEBUI_CONFIG points at .*alt but the service only ever reads .*\.config\/herdr-webui/);
    assert.equal(existsSync(join(alt, ".setup.lock")), false, "no lock file in the foreign dir");
    assert.equal(existsSync(join(co.home, ".config")), false, "nothing created in HOME");
    assert.equal(rec(co), "");
    // status and --dry-run stay allowed there
    assert.equal(run(co, ["status"], { HERDR_WEBUI_CONFIG: join(alt, "config.json") }).status, 0);
    rmSync(join(co.root, "node.rec"), { force: true });
    const good = join(co.root, "good"); mkdirSync(good, { mode: 0o700 }); chmodSync(good, 0o700);
    const open = join(co.root, "open"); mkdirSync(open); chmodSync(open, 0o755);
    writeFileSync(join(good, "taken.token"), "x", { mode: 0o600 });
    for (const [label, path] of [["relative", "login.token"], ["missing dir", join(co.root, "nope", "t")], ["0755 dir", join(open, "t")], ["existing file", join(good, "taken.token")]] as const) {
      const bad = run(co, ["install", "--yes", "--features", "core", "--no-start", "--token-file", path]);
      assert.equal(bad.status, 2, `${label}: ${bad.stderr}`);
      assert.match(bad.stderr, /refused: --token-file's directory/);
      assert.equal(existsSync(join(co.home, ".config")), false, `${label}: nothing created in HOME`);
      assert.equal(rec(co), "");
    }
    const ok = run(co, ["install", "--yes", "--features", "core", "--no-start", "--token-file", join(good, "new.token")]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(existsSync(join(co.home, ".config", "herdr-webui", ".setup.lock")), "a correct run creates the lock");
  });
});


test("[w99197bf0-b3b] the door routes wizard-fix with the lock and --request, wizard-check without a lock", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const req = join(co.home, ".local", "share", "herdr-webui", "setup", "request.json");
    const r = run(co, ["wizard-fix", "--request", req]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(recArgv(co), /\/setup\/cli\.ts wizard-fix --request \/.*request\.json$/);
    assert.match(rec(co), /^LOCK_FD=9$/m, "the flock fd is exported");
    assert.ok(rec(co).includes(`fd9=${lockFile(co)}`), "fd 9 really holds the lock file");
    const r2 = run(co, ["wizard-check", "--request", req]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(recArgv(co), /\/setup\/cli\.ts wizard-check --request \/.*request\.json$/);
    assert.ok(!/^LOCK_FD=9$/m.test(rec(co)), "wizard-check takes no lock");
  });
});

test("[w99197bf0-b2] the door routes web, holds the install lock and passes --local/--origin unchanged", async () => {
  await withCo({ git: false }, (co) => {
    stubNode(co);
    const r = run(co, ["web", "--local"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(recArgv(co), /\/setup\/cli\.ts web --local$/);
    assert.match(rec(co), /^LOCK_FD=9$/m, "the flock fd is exported");
    assert.ok(rec(co).includes(`fd9=${lockFile(co)}`), "fd 9 really holds the lock file");
    assert.ok(existsSync(lockFile(co)));
    const r2 = run(co, ["web", "--origin", "https://hw.example.org"]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(recArgv(co), /\/setup\/cli\.ts web --origin https:\/\/hw\.example\.org$/);
  });
});
