// deploy/containers: entry.sh, the Containerfile, build.sh and bridge.sh ([lc35] T15). Nothing here starts a container or touches the
// network: entry.sh runs under bash with recorder stubs on PATH (socat, herdr); bridge.sh runs with a stub npm and HOME/--data-dir in a temp
// dir; the source rows read the files. The real image build and a smoke run are deploy/containers/build.sh + smoke.sh (run by hand and at T20).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, lstatSync, openSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
const mk = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));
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
    const sc = spawnSync("shellcheck", [ENTRY, BUILD, BRIDGE, join(DIR, "smoke.sh")], { encoding: "utf8" });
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
  assert.match(code, /bash git openssh-client ca-certificates curl procps socat/);
  assert.ok(!/\b(sudo|openssh-server|catatonit|sshd)\b/.test(code), "no sudo/sshd/catatonit");
  assert.ok(!/\|\s*(sh|bash)\b/.test(code), "no curl | sh");
  assert.ok(!/^\s*ADD\s+https?:/im.test(code), "no ADD of remote content");
  assert.ok(!/^(CMD|ENTRYPOINT|USER)\b/m.test(code), "no CMD / ENTRYPOINT / USER (the run template names entry.sh and --user)");
  assert.match(code, /^COPY entry\.sh \/usr\/local\/bin\/entry\.sh$/m);
  assert.ok(!/(TOKEN|SECRET|PASSWORD|KEY)=/i.test(code), "no secret in the image");
  assert.match(readFileSync(join(DIR, ".containerignore"), "utf8"), /^\*\n!entry\.sh\n?$/);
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

// ---- bridge.sh -------------------------------------------------------------------------------------------------------

interface Bridge {
  root: string; home: string; data: string; from: string; npmLog: string;
  run(args?: string[], o?: { npmFail?: "all" | "ci"; home?: string }): ReturnType<typeof spawnSync>;
  cleanup(): void;
}
/** `locked`: the installed package lies at <npmroot>/node_modules/pi-claude-bridge with a package-lock.json next to node_modules. */
function bridge(opts: { version?: string; name?: string; locked?: boolean } = {}): Bridge {
  const version = opts.version ?? "9.8.7";
  const root = mk("hw-bridge-");
  const home = join(root, "home");
  const data = join(root, "data");
  const npmroot = join(root, "npmroot");
  const from = opts.locked === true ? join(npmroot, "node_modules", "pi-claude-bridge") : join(root, "installed", "pi-claude-bridge");
  mkdirSync(home, { recursive: true });
  put(join(from, "package.json"), JSON.stringify({ name: opts.name ?? "pi-claude-bridge", version }), 0o644);
  if (opts.locked === true) {
    put(join(npmroot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
      "": { name: "owner", dependencies: { "pi-claude-bridge": "^9", other: "1" } },
      "node_modules/pi-claude-bridge": { version, dependencies: { "dep-a": "1" }, peerDependencies: { "@earendil-works/pi-ai": ">=1" } },
      "node_modules/dep-a": { version: "1.0.0" },
      "node_modules/other": { version: "1.0.0" },
    } }), 0o644);
  }
  const stub = join(root, "stub");
  mkdirSync(stub);
  const npmLog = join(root, "npm.log");
  for (const t of ["bash", "cat", "chmod", "cut", "dirname", "du", "id", "mkdir", "mv", "rm", "sha256sum"]) symlinkSync(which(t), join(stub, t));
  symlinkSync(NODE, join(stub, "node"));
  const run: Bridge["run"] = (args = [], o = {}) => {
    // the stub npm: records argv, cwd, the staged project files, and fakes the install (or fails)
    put(join(stub, "npm"), `#!${NODE}
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const log = (x) => fs.appendFileSync(${JSON.stringify(npmLog)}, x + "\\n");
log("argv " + a.join(" "));
log("cwd " + process.cwd());
log("cwd-mode " + (fs.statSync(process.cwd()).mode & 0o777).toString(8));
for (const f of ["package.json", "package-lock.json"]) log(f + " " + (fs.existsSync(f) ? fs.readFileSync(f, "utf8").replace(/\\s+/g, " ") : "(absent)"));
for (const f of ["userconfig", "globalconfig"]) { const v = a.find((x) => x.startsWith("--" + f + "=")); if (v) { const p = v.split("=")[1]; log(f + "-empty " + (fs.existsSync(p) && fs.statSync(p).size === 0) + " " + (fs.statSync(p).mode & 0o777).toString(8)); } }
${o.npmFail === "all" ? "process.exit(1);" : o.npmFail === "ci" ? "if (a[0] === 'ci') process.exit(1);" : ""}
const prefix = a.includes("--prefix") ? a[a.indexOf("--prefix") + 1] : process.cwd();
const w = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
w(path.join(prefix, "node_modules/pi-claude-bridge/package.json"), JSON.stringify({ name: "pi-claude-bridge", version: ${JSON.stringify(version)} }));
w(path.join(prefix, "node_modules/@anthropic-ai/claude-agent-sdk/package.json"), JSON.stringify({ version: "0.0.1" }));
w(path.join(prefix, "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude"), "#!/bin/sh\\n");
w(path.join(prefix, "node_modules/.package-lock.json"), "tree:" + a[0]);
w(path.join(prefix, "node_modules/marker"), String(Date.now()));
`);
    return spawnSync("bash", [BRIDGE, ...args], { env: { HOME: o.home ?? home, PATH: stub }, cwd: root, encoding: "utf8" });
  };
  return { root, home, data, from, npmLog, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const snap = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => { for (const n of readdirSync(d).sort()) { const p = join(d, n); const st = lstatSync(p); out.push(`${st.isDirectory() ? "d" : "f"} ${p}`); if (st.isDirectory()) walk(p); } };
  if (existsSync(dir)) walk(dir);
  return out;
};
const SAFE = (cfg: RegExp): RegExp => new RegExp(`--userconfig=${cfg.source}/user\\.npmrc --globalconfig=${cfg.source}/global\\.npmrc --registry=https://registry\\.npmjs\\.org/ --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund`);

test("bridge.sh LOCKED: the owner's lock subtree + an exact package.json are staged, `npm ci` runs in the stage with the owner's npmrc replaced by empty files and the registry forced; the tree lands in container-assets/bridge; the sha256 is printed", () => {
  const b = bridge({ locked: true });
  try {
    const r = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(r.status, 0, String(r.stderr));
    const log = readFileSync(b.npmLog, "utf8").split("\n");
    const argv = log.find((l) => l.startsWith("argv "))!;
    assert.match(argv, new RegExp(`^argv ci ${SAFE(new RegExp(`${b.data}/container-assets/\\.bridge-npmrc\\.\\d+`)).source}$`));
    const cwd = log.find((l) => l.startsWith("cwd "))!;
    assert.match(cwd, new RegExp(`^cwd ${b.data}/container-assets/\\.bridge-stage\\.\\d+$`), "npm runs INSIDE the stage");
    assert.ok(log.includes("cwd-mode 700"));
    assert.ok(log.some((l) => l.startsWith("package.json ") && l.includes('"pi-claude-bridge": "9.8.7"')), "an exact version in the staged package.json");
    const lock = log.find((l) => l.startsWith("package-lock.json "))!;
    assert.ok(lock.includes("node_modules/dep-a") && lock.includes("node_modules/pi-claude-bridge"), "the closure is staged");
    assert.ok(!lock.includes("node_modules/other") && !lock.includes("node_modules/@earendil-works"), "unrelated and peer packages are not");
    assert.ok(log.some((l) => l.startsWith("userconfig-empty true")) && log.some((l) => l.startsWith("globalconfig-empty true")), "both npm configs are EMPTY files");
    const dest = join(b.data, "container-assets", "bridge");
    assert.ok(existsSync(join(dest, "node_modules", "pi-claude-bridge", "package.json")));
    assert.equal((statSync(join(b.data, "container-assets")).mode & 0o777).toString(8), "700");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"], "no staging, npmrc or old dir is left");
    const out = String(r.stdout);
    assert.match(out, /pi-claude-bridge: 9\.8\.7/);
    assert.match(out, /claude-agent-sdk: 0\.0\.1/);
    assert.match(out, /size\s+: \d+ MiB/);
    assert.match(out, /install mode\s+: LOCKED/);
    assert.match(out, /tree sha256\s+: [0-9a-f]{64}/);
    assert.match(out, /\/opt\/hw\/bridge\/node_modules/);
    assert.match(out, /Supply chain/);
  } finally { b.cleanup(); }
});

test("bridge.sh UNLOCKED fallback: no lock next to the package -> `npm install ... --prefix <stage> pi-claude-bridge@<exact>` with the same safety flags, and the output says UNLOCKED", () => {
  const b = bridge();
  try {
    const r = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(r.status, 0, String(r.stderr));
    const log = readFileSync(b.npmLog, "utf8").split("\n");
    const argv = log.find((l) => l.startsWith("argv "))!;
    assert.match(argv, new RegExp(`^argv install ${SAFE(new RegExp(`${b.data}/container-assets/\\.bridge-npmrc\\.\\d+`)).source} --prefix ${b.data}/container-assets/\\.bridge-stage\\.\\d+ pi-claude-bridge@9\\.8\\.7$`));
    assert.match(log.find((l) => l.startsWith("cwd "))!, /\.bridge-stage\.\d+$/);
    assert.match(String(r.stdout), /install mode\s+: UNLOCKED/);
    assert.match(String(r.stderr), /no package-lock\.json next to/);
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
  } finally { b.cleanup(); }
});

test("bridge.sh: a FAILED `npm ci` falls back to the unlocked install (with a notice); a failed install keeps the old tree and leaves nothing behind; a second run replaces the tree", () => {
  const b = bridge({ locked: true });
  try {
    const r1 = b.run(["--from", b.from, "--data-dir", b.data], { npmFail: "ci" });
    assert.equal(r1.status, 0, String(r1.stderr));
    assert.match(String(r1.stderr), /locked install failed/);
    assert.match(String(r1.stdout), /install mode\s+: UNLOCKED/);
    const dest = join(b.data, "container-assets", "bridge");
    const m1 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    const bad = b.run(["--from", b.from, "--data-dir", b.data], { npmFail: "all" });
    assert.notEqual(bad.status, 0);
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), m1, "the old tree is untouched");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"], "stage and npmrc dirs are removed");
    const ok = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(ok.status, 0, String(ok.stderr));
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
    assert.match(String(ok.stdout), /install mode\s+: LOCKED/);
  } finally { b.cleanup(); }
});

test("bridge-lock.mjs: the closure follows dependencies + optionalDependencies through nested node_modules, skips peers, musl builds and absent optionals, and refuses a missing required dependency or a wrong version", async () => {
  const { derive } = await import("./bridge-lock.mjs");
  const lock = { lockfileVersion: 3, packages: {
    "": { name: "owner" },
    "node_modules/pi-claude-bridge": { version: "1.0.0", dependencies: { sdk: "1", "dep-b": "2" }, peerDependencies: { "pi-ai": "*" } },
    "node_modules/sdk": { version: "1.1.0", optionalDependencies: { "sdk-linux-x64": "1", "sdk-linux-x64-musl": "1", "sdk-win32": "1" } },
    "node_modules/sdk-linux-x64": { version: "1.1.0", optional: true },
    "node_modules/sdk-linux-x64-musl": { version: "1.1.0", optional: true },
    "node_modules/dep-b": { version: "2.0.0", dependencies: { shared: "1" } },
    "node_modules/dep-b/node_modules/shared": { version: "1.5.0" },
    "node_modules/shared": { version: "2.0.0" },
    "node_modules/unrelated": { version: "1.0.0" },
    "node_modules/pi-ai": { version: "1.0.0" },
  } };
  const d = derive(lock, "pi-claude-bridge", "1.0.0");
  assert.deepEqual(Object.keys(d.lock.packages), ["", "node_modules/dep-b", "node_modules/dep-b/node_modules/shared", "node_modules/pi-claude-bridge", "node_modules/sdk", "node_modules/sdk-linux-x64"]);
  assert.equal(d.lock.packages["node_modules/dep-b/node_modules/shared"].version, "1.5.0", "the NESTED copy wins for dep-b's dependency");
  assert.deepEqual(d.lock.packages[""], { name: "hw-bridge", version: "0.0.0", dependencies: { "pi-claude-bridge": "1.0.0" } });
  assert.deepEqual(d.pkg.dependencies, { "pi-claude-bridge": "1.0.0" });
  assert.throws(() => derive(lock, "pi-claude-bridge", "2.0.0"), /expected 2\.0\.0/);
  assert.throws(() => derive(lock, "nope", "1.0.0"), /not in the lock file/);
  const broken = structuredClone(lock);
  delete (broken.packages as Record<string, unknown>)["node_modules/sdk"];
  assert.throws(() => derive(broken, "pi-claude-bridge", "1.0.0"), /required dependency sdk/);
  assert.throws(() => derive({}, "pi-claude-bridge", "1.0.0"), /not an npm lockfile/);
});

test("bridge.sh refusals write nothing and never call npm: wrong package name, bad version, missing package.json, relative / spaced / dotted paths, symlinked dest, no HOME", () => {
  const rows: { name: string; setup(b: Bridge): string[]; env?: { home?: string }; re: RegExp }[] = [
    { name: "a different package", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "evil", version: "1.0.0" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not the pi-claude-bridge package/ },
    { name: "a version that is a shell fragment", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version: "1.0.0; touch x" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not a plain semver/ },
    { name: "a version with a path", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version: "../../x" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not a plain semver/ },
    { name: "no package.json", setup: (b) => ["--from", join(b.root, "nothing"), "--data-dir", b.data], re: /no package\.json/ },
    { name: "invalid JSON", setup: (b) => { put(join(b.from, "package.json"), "{", 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /cannot read the package/ },
    { name: "a relative data dir", setup: (b) => ["--from", b.from, "--data-dir", "rel"], re: /not an absolute path/ },
    { name: "a data dir with a space", setup: (b) => ["--from", b.from, "--data-dir", `${b.root}/a b`], re: /no spaces/ },
    { name: "a data dir with ..", setup: (b) => ["--from", b.from, "--data-dir", `${b.root}/x/../y`], re: /not a normalised path/ },
    { name: "a symlinked container-assets dir", setup: (b) => { mkdirSync(b.data, { recursive: true }); mkdirSync(join(b.root, "elsewhere")); symlinkSync(join(b.root, "elsewhere"), join(b.data, "container-assets")); return ["--from", b.from, "--data-dir", b.data]; }, re: /symlink/ },
    { name: "an unknown argument", setup: (b) => ["--frm", b.from], re: /unknown argument/ },
    { name: "HOME unset", setup: (b) => ["--from", b.from, "--data-dir", b.data], env: { home: "" }, re: /HOME is not set/ },
  ];
  for (const row of rows) {
    const b = bridge();
    try {
      const args = row.setup(b);
      const before = snap(b.root);
      const r = b.run(args, row.env);
      assert.notEqual(r.status, 0, `${row.name}: must fail`);
      assert.match(String(r.stderr), row.re, `${row.name}: ${r.stderr}`);
      assert.ok(!existsSync(b.npmLog), `${row.name}: npm must not run`);
      assert.deepEqual(snap(b.root).filter((l) => !l.includes("/stub")), before.filter((l) => !l.includes("/stub")), `${row.name}: nothing written`);
    } finally { b.cleanup(); }
  }
});
