// deploy/containers: bridge.sh + bridge-lock.mjs ([lc35] T15, [lc40] T2: ONE tree for pi-claude-bridge + pi-intercom + pi-ollama-cloud).
// Nothing here touches the network: bridge.sh runs with a stub npm and HOME/--data-dir in a temp dir.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)));
const BRIDGE = join(DIR, "bridge.sh");
const LOCK_CLI = join(DIR, "bridge-lock.mjs");
const NODE = process.execPath;
const which = (n: string): string => {
  for (const d of ["/usr/bin", "/bin", "/usr/local/bin", "/usr/sbin", "/sbin"]) if (existsSync(join(d, n))) return join(d, n);
  throw new Error(`${n} not found`);
};
const mk = (prefix: string): string => tmpDir(prefix);
const put = (file: string, text: string, mode = 0o755): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); chmodSync(file, mode); };

/** a lock entry the way npm writes a registry package: a tarball URL on the public registry and an integrity hash */
const reg = (version: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ version, resolved: `https://registry.npmjs.org/x/-/x-${version}.tgz`, integrity: "sha512-AAAA", ...extra });
const V = { bridge: "9.8.7", intercom: "8.7.6", ollama: "7.6.5" };
interface Bridge {
  root: string; home: string; data: string; from: string; npmLog: string;
  run(args?: string[], o?: { npmFail?: "all" | "ci"; home?: string; omit?: "tsx" | "esbuild"; wrongVersion?: string }): ReturnType<typeof spawnSync>;
  cleanup(): void;
}
/** `locked`: the three installed packages lie at <npmroot>/node_modules/<name> with a package-lock.json next to node_modules. */
function bridge(opts: { locked?: boolean } = {}): Bridge {
  const root = mk("hw-bridge-");
  const home = join(root, "home");
  const data = join(root, "data");
  const npmroot = join(root, "npmroot");
  const nm = opts.locked === true ? join(npmroot, "node_modules") : join(root, "installed");
  const from = join(nm, "pi-claude-bridge");
  mkdirSync(home, { recursive: true });
  put(join(from, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version: V.bridge }), 0o644);
  put(join(nm, "pi-intercom", "package.json"), JSON.stringify({ name: "pi-intercom", version: V.intercom }), 0o644);
  put(join(nm, "pi-ollama-cloud", "package.json"), JSON.stringify({ name: "pi-ollama-cloud", version: V.ollama }), 0o644);
  if (opts.locked === true) {
    put(join(npmroot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
      "": { name: "owner", dependencies: { "pi-claude-bridge": "^9", "pi-intercom": "^8", "pi-ollama-cloud": "^7", other: "1" } },
      "node_modules/pi-claude-bridge": reg(V.bridge, { dependencies: { "dep-a": "1" }, peerDependencies: { "@earendil-works/pi-ai": ">=1" } }),
      "node_modules/pi-intercom": reg(V.intercom, { dependencies: { tsx: "^4" } }),
      "node_modules/pi-ollama-cloud": reg(V.ollama),
      "node_modules/tsx": reg("4.1.0", { dependencies: { esbuild: "~0.28" } }),
      "node_modules/esbuild": reg("0.28.2", { optionalDependencies: { "@esbuild/linux-x64": "0.28.2", "@esbuild/win32-x64": "0.28.2" } }),
      "node_modules/@esbuild/linux-x64": reg("0.28.2", { optional: true }),
      "node_modules/@esbuild/win32-x64": reg("0.28.2", { optional: true }),
      "node_modules/dep-a": reg("1.0.0"),
      "node_modules/other": reg("1.0.0"),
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
w(path.join(prefix, "node_modules/pi-claude-bridge/package.json"), JSON.stringify({ name: "pi-claude-bridge", version: ${JSON.stringify(V.bridge)} }));
w(path.join(prefix, "node_modules/pi-intercom/package.json"), JSON.stringify({ name: "pi-intercom", version: ${JSON.stringify(o.wrongVersion ?? V.intercom)} }));
w(path.join(prefix, "node_modules/pi-ollama-cloud/package.json"), JSON.stringify({ name: "pi-ollama-cloud", version: ${JSON.stringify(V.ollama)} }));
${o.omit === "tsx" ? "" : `w(path.join(prefix, "node_modules/tsx/package.json"), JSON.stringify({ name: "tsx", version: "4.1.0" }));`}
${o.omit === "esbuild" ? "" : `w(path.join(prefix, "node_modules/@esbuild/linux-x64/bin/esbuild"), "#!/bin/sh\\\\n");`}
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
const SPECS = `pi-claude-bridge@${V.bridge} pi-intercom@${V.intercom} pi-ollama-cloud@${V.ollama}`;

test("bridge.sh LOCKED: the owner's lock subtree of all three packages + an exact package.json are staged, `npm ci` runs in the stage with the owner's npmrc replaced by empty files and the registry forced; one tree lands in container-assets/bridge; the sha256 and all three versions are printed", () => {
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
    const pkg = log.find((l) => l.startsWith("package.json "))!;
    for (const [n, v] of [["pi-claude-bridge", V.bridge], ["pi-intercom", V.intercom], ["pi-ollama-cloud", V.ollama]]) assert.ok(pkg.includes(`"${n}": "${v}"`), `an exact version of ${n} in the staged package.json: ${pkg}`);
    const lock = log.find((l) => l.startsWith("package-lock.json "))!;
    for (const k of ["pi-claude-bridge", "pi-intercom", "pi-ollama-cloud", "dep-a", "tsx", "esbuild", "@esbuild/linux-x64"]) assert.ok(lock.includes(`"node_modules/${k}"`), `the closure stages ${k}`);
    assert.ok(!lock.includes("node_modules/other") && !lock.includes("node_modules/@earendil-works"), "unrelated and peer packages are not");
    assert.ok(log.some((l) => l.startsWith("userconfig-empty true")) && log.some((l) => l.startsWith("globalconfig-empty true")), "both npm configs are EMPTY files");
    const dest = join(b.data, "container-assets", "bridge");
    for (const p of ["pi-claude-bridge/package.json", "pi-intercom/package.json", "pi-ollama-cloud/package.json", "tsx/package.json", "@esbuild/linux-x64/bin/esbuild"]) assert.ok(existsSync(join(dest, "node_modules", p)), p);
    assert.equal((statSync(join(b.data, "container-assets")).mode & 0o777).toString(8), "700");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"], "no staging, npmrc or old dir is left");
    const out = String(r.stdout);
    assert.match(out, /pi-claude-bridge: 9\.8\.7/);
    assert.match(out, /pi-intercom\s*: 8\.7\.6/);
    assert.match(out, /pi-ollama-cloud\s*: 7\.6\.5/);
    assert.match(out, /claude-agent-sdk: 0\.0\.1/);
    assert.match(out, /size\s+: \d+ MiB/);
    assert.match(out, /install mode\s+: LOCKED/);
    assert.match(out, /tree sha256\s+: [0-9a-f]{64}/);
    assert.match(out, /\/opt\/hw\/bridge\/node_modules/);
    assert.match(out, /Supply chain/);
  } finally { b.cleanup(); }
});

test("bridge.sh --unlocked (explicit): `npm install ... --prefix <stage> pi-claude-bridge@v1 pi-intercom@v2 pi-ollama-cloud@v3` with the same safety flags, and the output says UNLOCKED", () => {
  const b = bridge();
  try {
    const r = b.run(["--from", b.from, "--data-dir", b.data, "--unlocked"]);
    assert.equal(r.status, 0, String(r.stderr));
    const log = readFileSync(b.npmLog, "utf8").split("\n");
    const argv = log.find((l) => l.startsWith("argv "))!;
    assert.match(argv, new RegExp(`^argv install ${SAFE(new RegExp(`${b.data}/container-assets/\\.bridge-npmrc\\.\\d+`)).source} --prefix ${b.data}/container-assets/\\.bridge-stage\\.\\d+ ${SPECS.replaceAll(".", "\\.")}$`));
    assert.match(log.find((l) => l.startsWith("cwd "))!, /\.bridge-stage\.\d+$/);
    assert.match(String(r.stdout), /install mode\s+: UNLOCKED/);
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
  } finally { b.cleanup(); }
});

test("bridge.sh --unlocked skips the lock even when one exists (explicit means explicit): `npm install`, never `npm ci`", () => {
  const b = bridge({ locked: true });
  try {
    const r = b.run(["--from", b.from, "--data-dir", b.data, "--unlocked"]);
    assert.equal(r.status, 0, String(r.stderr));
    const argvs = readFileSync(b.npmLog, "utf8").split("\n").filter((l) => l.startsWith("argv "));
    assert.equal(argvs.length, 1);
    assert.match(argvs[0]!, /^argv install /);
    assert.match(String(r.stdout), /install mode\s+: UNLOCKED/);
  } finally { b.cleanup(); }
});

test("bridge.sh fails closed (secrev m2): no lock next to the packages -> dies naming --unlocked, npm never runs, nothing is written", () => {
  const b = bridge();
  try {
    const before = snap(b.root);
    const r = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.notEqual(r.status, 0);
    assert.match(String(r.stderr), /no package-lock\.json next to/);
    assert.match(String(r.stderr), /--unlocked/);
    assert.ok(!existsSync(b.npmLog), "npm must not run");
    assert.ok(!existsSync(join(b.data, "container-assets", "bridge")), "no tree is created");
    assert.deepEqual(snap(b.root).filter((l) => !l.includes("/stub") && !l.includes("/data")), before.filter((l) => !l.includes("/stub")));
  } finally { b.cleanup(); }
});

test("bridge.sh fails closed (secrev m2): a lock that cannot be cut (a package missing from it) dies, runs no npm, keeps the old tree", () => {
  const b = bridge({ locked: true });
  try {
    assert.equal(b.run(["--from", b.from, "--data-dir", b.data]).status, 0);
    const dest = join(b.data, "container-assets", "bridge");
    const marker = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    const lockPath = join(b.root, "npmroot", "package-lock.json");
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    delete lock.packages["node_modules/pi-intercom"];
    writeFileSync(lockPath, JSON.stringify(lock));
    rmSync(b.npmLog);
    const r = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.notEqual(r.status, 0);
    assert.match(String(r.stderr), /pi-intercom is not in the lock file/, "the reason of the lock cut is shown");
    assert.match(String(r.stderr), /--unlocked/);
    assert.ok(!existsSync(b.npmLog), "no npm after a failed cut");
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), marker, "the old tree is untouched");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
  } finally { b.cleanup(); }
});

test("bridge.sh: a FAILED `npm ci` DIES (no silent fallback, secrev m2), keeps the old tree and leaves nothing behind; a failed --unlocked install likewise; a later successful run replaces the tree", () => {
  const b = bridge({ locked: true });
  try {
    const dest = join(b.data, "container-assets", "bridge");
    const first = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(first.status, 0, String(first.stderr));
    const m1 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    const r1 = b.run(["--from", b.from, "--data-dir", b.data], { npmFail: "ci" });
    assert.notEqual(r1.status, 0);
    assert.match(String(r1.stderr), /locked install failed/);
    assert.match(String(r1.stderr), /--unlocked/);
    assert.ok(!/install mode/.test(String(r1.stdout)), "no tree was installed");
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), m1, "the old tree is untouched");
    assert.equal(readFileSync(b.npmLog, "utf8").split("\n").filter((l) => l.startsWith("argv install")).length, 0, "no install after the failed ci");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"], "stage and npmrc dirs are removed");
    const bad = b.run(["--from", b.from, "--data-dir", b.data, "--unlocked"], { npmFail: "all" });
    assert.notEqual(bad.status, 0);
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), m1);
    assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
    const ok = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(ok.status, 0, String(ok.stderr));
    assert.deepEqual(readdirSync(join(b.data, "container-assets")).sort(), ["bridge", "bridge.prev"]);
    assert.match(String(ok.stdout), /install mode\s+: LOCKED/);
  } finally { b.cleanup(); }
});

test("[af2-host A4-2] a re-run keeps the old tree as bridge.prev and removes only the older one; the output says to restart container sessions", () => {
  const b = bridge({ locked: true });
  try {
    const dest = join(b.data, "container-assets", "bridge");
    const prev = join(b.data, "container-assets", "bridge.prev");
    const run1 = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(run1.status, 0, String(run1.stderr));
    const marker1 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    assert.match(String(run1.stdout), /restart container sessions to use the new tree/);
    assert.ok(!existsSync(prev), "no previous tree after the first run");
    const run2 = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(run2.status, 0, String(run2.stderr));
    const marker2 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    assert.notEqual(marker2, marker1, "a newer tree is current");
    assert.equal(readFileSync(join(prev, "node_modules", "marker"), "utf8"), marker1, "the old tree survives at bridge.prev for bind-mounted running containers");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")).sort(), ["bridge", "bridge.prev"]);
    const run3 = b.run(["--from", b.from, "--data-dir", b.data]);
    assert.equal(run3.status, 0, String(run3.stderr));
    assert.equal(readFileSync(join(prev, "node_modules", "marker"), "utf8"), marker2, "only one old generation is kept: the previous bridge.prev was removed at the start");
    assert.deepEqual(readdirSync(join(b.data, "container-assets")).sort(), ["bridge", "bridge.prev"]);
  } finally { b.cleanup(); }
});

test("[af2-host-r rev 5] bridge.prev is removed only in the swap: a failed install keeps it, and a missing bridge is restored from it", () => {
  const b = bridge({ locked: true });
  try {
    const assets = join(b.data, "container-assets");
    const dest = join(assets, "bridge");
    const prev = join(assets, "bridge.prev");
    const args = ["--from", b.from, "--data-dir", b.data];
    assert.equal(b.run(args).status, 0);
    const m1 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    assert.equal(b.run(args).status, 0);
    const m2 = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    assert.notEqual(m2, m1);
    assert.equal(readFileSync(join(prev, "node_modules", "marker"), "utf8"), m1, "old generation at prev");
    // a failed install before the swap must NOT delete bridge.prev
    const failed = b.run(args, { npmFail: "ci" });
    assert.notEqual(failed.status, 0);
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), m2, "current tree unchanged");
    assert.equal(readFileSync(join(prev, "node_modules", "marker"), "utf8"), m1, "bridge.prev survives a failed run");
    assert.deepEqual(readdirSync(assets).sort(), ["bridge", "bridge.prev"]);
    // simulate an interrupted swap: bridge is missing, only bridge.prev remains
    rmSync(prev, { recursive: true, force: true });
    renameSync(dest, prev);
    const retry = b.run(args, { npmFail: "ci" });
    assert.notEqual(retry.status, 0, "the install still fails");
    assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), m2, "the old tree was restored into bridge before the install");
    assert.ok(!existsSync(prev), "the restored prev is gone");
    assert.deepEqual(readdirSync(assets), ["bridge"]);
  } finally { b.cleanup(); }
});

test("[af2-host-r rev 5] bridge.sh tells the owner to restart container sessions before running it again", () => {
  const b = bridge();
  try {
    const r = b.run(["--from", b.from, "--data-dir", b.data, "--unlocked"]);
    assert.equal(r.status, 0, String(r.stderr));
    assert.match(String(r.stdout), /restart container sessions to use the new tree; restart them BEFORE running bridge\.sh again/);
  } finally { b.cleanup(); }
});

test("bridge.sh post-install check: a stage without tsx, without @esbuild/linux-x64, or with a wrong sibling version dies and the OLD tree is kept", () => {
  const b = bridge({ locked: true });
  try {
    assert.equal(b.run(["--from", b.from, "--data-dir", b.data]).status, 0);
    const dest = join(b.data, "container-assets", "bridge");
    const marker = readFileSync(join(dest, "node_modules", "marker"), "utf8");
    for (const [o, re] of [[{ omit: "tsx" as const }, /no tsx/], [{ omit: "esbuild" as const }, /no @esbuild\/linux-x64/], [{ wrongVersion: "1.0.0" }, /pi-intercom '1\.0\.0', expected '8\.7\.6'/]] as const) {
      const r = b.run(["--from", b.from, "--data-dir", b.data], o);
      assert.notEqual(r.status, 0, JSON.stringify(o));
      assert.match(String(r.stderr), re);
      assert.equal(readFileSync(join(dest, "node_modules", "marker"), "utf8"), marker, `${JSON.stringify(o)}: the old tree is untouched`);
      assert.deepEqual(readdirSync(join(b.data, "container-assets")), ["bridge"]);
    }
  } finally { b.cleanup(); }
});

test("bridge-lock.mjs: a multi-root closure follows dependencies + optionalDependencies through nested node_modules, de-duplicates a shared dependency, skips peers, musl builds and absent optionals, and refuses a missing root, a wrong version, a missing required dependency", async () => {
  const { derive } = await import("./bridge-lock.mjs");
  const lock = { lockfileVersion: 3, packages: {
    "": { name: "owner" },
    "node_modules/pi-claude-bridge": reg("1.0.0", { dependencies: { sdk: "1", "dep-b": "2", shared: "1" }, peerDependencies: { "pi-ai": "*" } }),
    "node_modules/pi-intercom": reg("2.0.0", { dependencies: { shared: "1", tsx: "4" } }),
    "node_modules/pi-ollama-cloud": reg("3.0.0"),
    "node_modules/tsx": reg("4.1.0"),
    "node_modules/sdk": reg("1.1.0", { optionalDependencies: { "sdk-linux-x64": "1", "sdk-linux-x64-musl": "1", "sdk-win32": "1" } }),
    "node_modules/sdk-linux-x64": reg("1.1.0", { optional: true }),
    "node_modules/sdk-linux-x64-musl": reg("1.1.0", { optional: true }),
    "node_modules/dep-b": reg("2.0.0", { dependencies: { shared: "1" } }),
    "node_modules/dep-b/node_modules/shared": reg("1.5.0"),
    "node_modules/shared": reg("2.0.0"),
    "node_modules/unrelated": { version: "1.0.0", link: true }, // never kept: not in the closure, so never judged
    "node_modules/pi-ai": { version: "1.0.0" },
  } };
  const roots = [{ name: "pi-claude-bridge", version: "1.0.0" }, { name: "pi-intercom", version: "2.0.0" }, { name: "pi-ollama-cloud", version: "3.0.0" }];
  const d = derive(lock, roots);
  assert.deepEqual(Object.keys(d.lock.packages), ["", "node_modules/dep-b", "node_modules/dep-b/node_modules/shared", "node_modules/pi-claude-bridge", "node_modules/pi-intercom", "node_modules/pi-ollama-cloud", "node_modules/sdk", "node_modules/sdk-linux-x64", "node_modules/shared", "node_modules/tsx"]);
  assert.equal(d.count, 9, "each package once");
  assert.equal(d.lock.packages["node_modules/dep-b/node_modules/shared"].version, "1.5.0", "the NESTED copy wins for dep-b's dependency");
  assert.equal(d.lock.packages["node_modules/shared"].version, "2.0.0", "the shared top-level copy serves the two roots");
  const all = { "pi-claude-bridge": "1.0.0", "pi-intercom": "2.0.0", "pi-ollama-cloud": "3.0.0" };
  assert.deepEqual(d.lock.packages[""], { name: "hw-bridge", version: "0.0.0", dependencies: all });
  assert.deepEqual(d.pkg.dependencies, all);
  assert.throws(() => derive(lock, [roots[0]!, { name: "pi-intercom", version: "9.9.9" }]), /expected 9\.9\.9/);
  assert.throws(() => derive(lock, [...roots, { name: "nope", version: "1.0.0" }]), /nope is not in the lock file/);
  assert.throws(() => derive(lock, []), /no root packages/);
  const broken = structuredClone(lock);
  delete (broken.packages as Record<string, unknown>)["node_modules/sdk"];
  assert.throws(() => derive(broken, roots), /required dependency sdk/);
  assert.throws(() => derive({}, roots), /not an npm lockfile/);
});

test("bridge-lock.mjs: esbuild in the closure without @esbuild/linux-x64 is refused (--ignore-scripts leaves no fallback); with it, it passes", async () => {
  const { derive } = await import("./bridge-lock.mjs");
  const lock = { lockfileVersion: 3, packages: {
    "": {},
    "node_modules/pi-intercom": reg("2.0.0", { dependencies: { tsx: "4" } }),
    "node_modules/tsx": reg("4.1.0", { dependencies: { esbuild: "0.28" } }),
    "node_modules/esbuild": reg("0.28.2", { optionalDependencies: { "@esbuild/linux-x64": "0.28.2", "@esbuild/darwin-arm64": "0.28.2" } }),
    "node_modules/@esbuild/darwin-arm64": reg("0.28.2", { optional: true }),
  } };
  const roots = [{ name: "pi-intercom", version: "2.0.0" }];
  assert.throws(() => derive(lock, roots), /@esbuild\/linux-x64 is not in the lock file/);
  (lock.packages as Record<string, unknown>)["node_modules/@esbuild/linux-x64"] = reg("0.28.2", { optional: true });
  assert.ok("node_modules/@esbuild/linux-x64" in derive(lock, roots).lock.packages);
});

test("bridge-lock.mjs refuses (secrev m3) a kept entry that is a link, has no integrity, or does not resolve to the public registry; the root project entry and entries outside the closure are not judged; LOCKED means registry tarballs with hashes", async () => {
  const { derive } = await import("./bridge-lock.mjs");
  const roots = [{ name: "pi-intercom", version: "2.0.0" }];
  const make = (dep: Record<string, unknown>) => ({ lockfileVersion: 3, packages: {
    "": { name: "owner", link: true, resolved: "file:../x" }, // the root project entry is exempt
    "node_modules/pi-intercom": reg("2.0.0", { dependencies: { dep: "1" } }),
    "node_modules/dep": dep,
    "node_modules/stray": { version: "1.0.0", resolved: "git+ssh://x/y.git" }, // not in the closure
  } });
  assert.ok("node_modules/dep" in derive(make(reg("1.0.0")), roots).lock.packages, "the happy path");
  const rows: [string, Record<string, unknown>, RegExp][] = [
    ["a link", reg("1.0.0", { link: true }), /link/],
    ["no integrity", { version: "1.0.0", resolved: "https://registry.npmjs.org/dep/-/dep-1.0.0.tgz" }, /integrity/],
    ["an empty integrity", reg("1.0.0", { integrity: "" }), /integrity/],
    ["no resolved", { version: "1.0.0", integrity: "sha512-AAAA" }, /does not resolve to https:\/\/registry\.npmjs\.org\//],
    ["a git source", reg("1.0.0", { resolved: "git+ssh://git@github.com/x/y.git#abc" }), /does not resolve to https:\/\/registry\.npmjs\.org\//],
    ["a file source", reg("1.0.0", { resolved: "file:../dep" }), /does not resolve to https:\/\/registry\.npmjs\.org\//],
    ["another registry", reg("1.0.0", { resolved: "https://registry.example.invalid/dep/-/dep-1.0.0.tgz" }), /does not resolve to https:\/\/registry\.npmjs\.org\//],
    ["a lookalike host", reg("1.0.0", { resolved: "https://registry.npmjs.org.evil.example/dep.tgz" }), /does not resolve to https:\/\/registry\.npmjs\.org\//],
    ["plain http", reg("1.0.0", { resolved: "http://registry.npmjs.org/dep/-/dep-1.0.0.tgz" }), /does not resolve to https:\/\/registry\.npmjs\.org\//],
  ];
  for (const [name, dep, re] of rows) assert.throws(() => derive(make(dep), roots), (e: Error) => re.test(e.message) && e.message.includes("node_modules/dep"), name);
  const rootBad = make(reg("1.0.0"));
  (rootBad.packages as Record<string, unknown>)["node_modules/pi-intercom"] = { version: "2.0.0", dependencies: { dep: "1" } };
  assert.throws(() => derive(rootBad, roots), /node_modules\/pi-intercom/, "a root package is judged too");
});

test("bridge-lock.mjs CLI: <lock> <out dir> <name@version>... writes the project; a malformed spec or a missing argument exits 1 and writes nothing", () => {
  const root = mk("hw-bridgelock-");
  try {
    const lock = join(root, "package-lock.json");
    put(lock, JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/@scope/a": reg("1.0.0"), "node_modules/b": reg("2.0.0") } }), 0o644);
    const out = join(root, "out");
    mkdirSync(out);
    const ok = spawnSync(NODE, [LOCK_CLI, lock, out, "@scope/a@1.0.0", "b@2.0.0"], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).dependencies, { "@scope/a": "1.0.0", b: "2.0.0" });
    const out2 = join(root, "out2");
    mkdirSync(out2);
    for (const args of [[lock, out2, "b"], [lock, out2, "@b"], [lock, out2], [lock]]) {
      const r = spawnSync(NODE, [LOCK_CLI, ...args], { encoding: "utf8" });
      assert.equal(r.status, 1, args.join(" "));
      assert.deepEqual(readdirSync(out2), []);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("bridge.sh refusals write nothing and never call npm: wrong package name (also a sibling), bad version, missing package.json (also a sibling), relative / spaced / dotted paths, symlinked dest, no HOME", () => {
  const sib = (b: Bridge, n: string): string => join(dirname(b.from), n, "package.json");
  const rows: { name: string; setup(b: Bridge): string[]; env?: { home?: string }; re: RegExp }[] = [
    { name: "a different package", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "evil", version: "1.0.0" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not the pi-claude-bridge package/ },
    { name: "a different sibling package", setup: (b) => { put(sib(b, "pi-intercom"), JSON.stringify({ name: "evil", version: "1.0.0" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not the pi-intercom package/ },
    { name: "a version that is a shell fragment", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version: "1.0.0; touch x" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not a plain semver/ },
    { name: "a sibling version that is a shell fragment", setup: (b) => { put(sib(b, "pi-ollama-cloud"), JSON.stringify({ name: "pi-ollama-cloud", version: "$(touch x)" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not a plain semver/ },
    { name: "a version with a path", setup: (b) => { put(join(b.from, "package.json"), JSON.stringify({ name: "pi-claude-bridge", version: "../../x" }), 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /not a plain semver/ },
    { name: "no package.json", setup: (b) => ["--from", join(b.root, "nothing"), "--data-dir", b.data], re: /no package\.json/ },
    { name: "a missing sibling package", setup: (b) => { rmSync(join(dirname(b.from), "pi-intercom"), { recursive: true }); return ["--from", b.from, "--data-dir", b.data]; }, re: /no package\.json in '[^']*pi-intercom'/ },
    { name: "invalid JSON", setup: (b) => { put(join(b.from, "package.json"), "{", 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /cannot read the package/ },
    { name: "invalid JSON in a sibling", setup: (b) => { put(sib(b, "pi-ollama-cloud"), "{", 0o644); return ["--from", b.from, "--data-dir", b.data]; }, re: /cannot read the package/ },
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
