// [lc130-p3] sealed-tree trust check (q1 rules 1-6): refused layout rows, real-folder rows and
// markers; no real ~/.pi or network is touched (row 15 is measured separately, read-only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealedTreeCheck, realKeyFs, createKeyLogin, inspectAuth, KEY_TESTED_PI_VERSIONS, type KeyLoginDeps, type KeyFs, type KeyStat } from "./keylogin.ts";
import { isProviderKey, parseAuthText } from "./credentials.ts";
import { readFileSync, readdirSync, statSync, chmodSync as chmod } from "node:fs";

const UID = 1000;
const ROOT_UID = 0;

interface FakeNode { kind: "dir" | "file" | "link"; uid: number; mode: number; nlink?: number; data?: string; target?: string }
function fakeFs(nodes: Record<string, FakeNode>): KeyFs {
  const norm = (p: string) => p.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  const m = new Map<string, FakeNode>();
  for (const [k, v] of Object.entries(nodes)) m.set(norm(k), v);
  const stat = (p: string, n: FakeNode): KeyStat => ({
    uid: n.uid, mode: n.mode, size: n.data?.length ?? 0, nlink: n.nlink ?? 1, dev: 1, ino: 1,
    isFile: () => n.kind === "file", isDirectory: () => n.kind === "dir", isSymbolicLink: () => n.kind === "link",
  });
  const resolve = (p: string): string => {
    const segs = norm(p).split("/").filter(Boolean);
    let cur = "";
    for (const s of segs) {
      cur = `${cur}/${s}`;
      const n = m.get(cur);
      if (n?.kind === "link") cur = norm(n.target!.startsWith("/") ? n.target! : `${cur.slice(0, -s.length)}/${n.target!}`);
    }
    return cur || "/";
  };
  return {
    async lstat(p) { const n = m.get(norm(p)); if (!n) throw Object.assign(new Error("enoent"), { code: "ENOENT" }); return stat(p, n); },
    async realpath(p) { const r = resolve(p); if (!m.has(r)) throw Object.assign(new Error("enoent"), { code: "ENOENT" }); return r; },
    async readdir(p) {
      const base = norm(p); if (m.get(base)?.kind !== "dir") throw Object.assign(new Error("enoent"), { code: "ENOENT" });
      const out = new Set<string>();
      for (const k of m.keys()) if (k.startsWith(`${base}/`)) out.add(k.slice(base.length + 1).split("/")[0]!);
      return [...out];
    },
    async readlink(p) { const n = m.get(norm(p)); if (n?.kind !== "link") throw Object.assign(new Error("einval"), { code: "EINVAL" }); return n.target!; },
    async readFileNoFollow(p, max) {
      const raw = norm(p); const n = m.get(raw);
      if (!n) return { ok: false, reason: "missing" };
      if (n.kind === "link") return { ok: false, reason: "unsafe" };
      if (n.kind !== "file") return { ok: false, reason: "unsafe" };
      if ((n.data?.length ?? 0) > max) return { ok: false, reason: "too_large" };
      return { ok: true, data: Buffer.from(n.data ?? ""), mode: n.mode, nlink: n.nlink ?? 1, uid: n.uid };
    },
  };
}

const baseChain = (over: Record<string, FakeNode> = {}): Record<string, FakeNode> => ({
  "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
  "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
  "/home/u": { kind: "dir", uid: UID, mode: 0o755 }, // strict, not a seal
  "/home/u/releases": { kind: "dir", uid: UID, mode: 0o755 },
  "/home/u/releases/v": { kind: "dir", uid: UID, mode: 0o700 }, // the seal
  "/home/u/releases/v/node_modules": { kind: "dir", uid: UID, mode: 0o775 },
  "/home/u/releases/v/node_modules/a": { kind: "dir", uid: UID, mode: 0o775 },
  "/home/u/releases/v/node_modules/a/index.js": { kind: "file", uid: UID, mode: 0o664, data: "1" },
  ...over,
});

test("[lc130-p3] sealed tree rows 1-7 and 11-12: accept below a seal, refuse no seal/odd seal/owner/world", async () => {
  // row 1: seal at releases/v, everything below 0775/0664 -> accept (fake)
  assert.equal((await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain()) })).ok, true, "row 1");
  // row 2: releases 0775, no seal above -> refuse
  assert.equal((await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain({ "/home/u/releases": { kind: "dir", uid: UID, mode: 0o775 }, "/home/u/releases/v": { kind: "dir", uid: UID, mode: 0o755 } })) })).ok, false, "row 2");
  // row 3: no seal, one dependency folder 0775 -> refuse
  assert.equal((await sealedTreeCheck("/home/other/releases/v", { uid: UID, fs: fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
    "/home/other": { kind: "dir", uid: UID, mode: 0o755 }, "/home/other/releases": { kind: "dir", uid: UID, mode: 0o755 },
    "/home/other/releases/v": { kind: "dir", uid: UID, mode: 0o755 },
    "/home/other/releases/v/node_modules": { kind: "dir", uid: UID, mode: 0o755 },
    "/home/other/releases/v/node_modules/a": { kind: "dir", uid: UID, mode: 0o775 },
  }) })).ok, false, "row 3");
  // row 4: 0700 only at the pi package, node_modules 0775, no seal above -> refuse
  assert.equal((await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
    "/home/u": { kind: "dir", uid: UID, mode: 0o755 }, "/home/u/releases": { kind: "dir", uid: UID, mode: 0o755 },
    "/home/u/releases/v": { kind: "dir", uid: UID, mode: 0o755 },
    "/home/u/releases/v/node_modules": { kind: "dir", uid: UID, mode: 0o775 },
    "/home/u/releases/v/node_modules/pkg": { kind: "dir", uid: UID, mode: 0o700 },
  }) })).ok, false, "row 4");
  // row 5: odds seals 0710, 0701, 0750 with 0775 below -> refuse
  for (const mode of [0o710, 0o701, 0o750]) {
    const fs = fakeFs(baseChain({ "/home/u/releases": { kind: "dir", uid: UID, mode: 0o755 }, "/home/u/releases/v": { kind: "dir", uid: UID, mode } }));
    assert.equal((await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs })).ok, false, `row 5 ${mode.toString(8)}`);
  }
  // row 6: seal owned by another user, or by root -> not a seal
  const other = baseChain({ "/home/u": { kind: "dir", uid: 1001, mode: 0o700 } });
  const r6a = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(other) });
  assert.equal(r6a.ok, false, "row 6 other owner"); assert.equal((r6a as any).reason, "foreign_owner");
  const rootOwned = baseChain({ "/home/u": { kind: "dir", uid: ROOT_UID, mode: 0o700 }, "/home/u/releases": { kind: "dir", uid: UID, mode: 0o775 }, "/home/u/releases/v": { kind: "dir", uid: UID, mode: 0o775 } });
  const r6b = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(rootOwned) });
  assert.equal(r6b.ok, false, "row 6 root-owned 0700 is strict, below 0775 no seal");
  // row 7: below the seal: foreign owner, 0777 folder, 0666 file -> each refused
  const r7owner = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain({ "/home/u/releases/v/node_modules/a/index.js": { kind: "file", uid: ROOT_UID, mode: 0o644, data: "1" } })) });
  // root-owned below seal is allowed by rule 5 (owner root or us); use a truly foreign uid instead
  assert.equal(r7owner.ok, true, "row 7 root-owned file below seal is allowed");
  const r7foreign = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain({ "/home/u/releases/v/node_modules/a/extra": { kind: "file", uid: 65534, mode: 0o644, data: "x" } })) });
  assert.equal(r7foreign.ok, false, "row 7 foreign owner"); assert.equal((r7foreign as any).reason, "foreign_owner");
  const r7dir = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain({ "/home/u/releases/v/node_modules/a/extra": { kind: "dir", uid: UID, mode: 0o777 } })) });
  assert.equal(r7dir.ok, false, "row 7 0777 folder"); assert.equal((r7dir as any).reason, "not_private");
  const r7file = await sealedTreeCheck("/home/u/releases/v", { uid: UID, fs: fakeFs(baseChain({ "/home/u/releases/v/node_modules/a/extra": { kind: "file", uid: UID, mode: 0o666, data: "x" } })) });
  assert.equal(r7file.ok, false, "row 7 0666 file"); assert.equal((r7file as any).reason, "not_private");
  // row 11: root below a refused folder, sealed -> refuse leaves_folder
  const r11 = await sealedTreeCheck("/home/u/containers/c/releases/v", { uid: UID, fs: fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
    "/home/u": { kind: "dir", uid: UID, mode: 0o700 },
    "/home/u/containers": { kind: "dir", uid: UID, mode: 0o700 },
    "/home/u/containers/c": { kind: "dir", uid: UID, mode: 0o700 },
    "/home/u/containers/c/releases": { kind: "dir", uid: UID, mode: 0o700 },
    "/home/u/containers/c/releases/v": { kind: "dir", uid: UID, mode: 0o700 },
  }), refuse: ["/home/u/containers"] });
  assert.equal(r11.ok, false, "row 11"); assert.equal((r11 as any).reason, "leaves_folder");
  // row 12: sticky root-owned /tmp above a seal -> accept
  const r12 = fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/tmp": { kind: "dir", uid: ROOT_UID, mode: 0o1777 },
    "/tmp/u": { kind: "dir", uid: UID, mode: 0o700 }, "/tmp/u/v": { kind: "dir", uid: UID, mode: 0o755 },
    "/tmp/u/v/f": { kind: "file", uid: UID, mode: 0o775, data: "1" },
  });
  assert.equal((await sealedTreeCheck("/tmp/u/v", { uid: UID, fs: r12 })).ok, true, "row 12");
  // rule 4: no seal up to and including root; root sticky exception does not apply -> refuse
  const rRootSticky = fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/tmp": { kind: "dir", uid: ROOT_UID, mode: 0o1777 },
    "/tmp/x": { kind: "dir", uid: UID, mode: 0o755 }, "/tmp/x/f": { kind: "file", uid: UID, mode: 0o644, data: "1" },
  });
  assert.equal((await sealedTreeCheck("/tmp", { uid: UID, fs: rRootSticky })).ok, false, "root sticky no exception");
});

test("[lc130-p3] sealed tree real-folder rows 1, 8, 9, 10: seal with 0775 below, symlink out, hard links", async () => {
  const base = mkdtempSync(join(tmpdir(), "lc130-key-tree-"));
  const cleanup = () => { try { chmodSync(base, 0o700); } catch {} rmSync(base, { recursive: true, force: true }); };
  try {
    // base is under /tmp (root sticky ancestor allowed) and is 0700 seal
    const rel = join(base, "releases", "v"); const nm = join(rel, "node_modules");
    mkdirSync(join(nm, "a"), { recursive: true });
    chmodSync(base, 0o700); chmodSync(join(base, "releases"), 0o775); chmodSync(rel, 0o755); chmodSync(nm, 0o775); chmodSync(join(nm, "a"), 0o775);
    const f = join(nm, "a", "index.js"); writeFileSync(f, "x"); chmodSync(f, 0o664);
    const ok = await sealedTreeCheck(rel, { uid: process.getuid!(), fs: realKeyFs });
    assert.equal(ok.ok, true, `row 1 real: ${JSON.stringify(ok)}`);
    if (ok.ok) { assert.equal(ok.root, rel); assert.ok(ok.entries >= 3); }
    // row 8: symlink in tree to a folder outside -> leaves_folder
    const outside = join(base, "outside"); mkdirSync(outside); writeFileSync(join(outside, "x"), "1");
    symlinkSync(outside, join(nm, "escape"));
    const r8 = await sealedTreeCheck(rel, { uid: process.getuid!(), fs: realKeyFs });
    assert.equal(r8.ok, false, "row 8"); assert.equal((r8 as any).reason, "leaves_folder");
    rmSync(join(nm, "escape"));
    // row 9/10: group-writable file with a second hard link outside refuses; 0644 accepts
    const hard = join(base, "hardlink"); linkSync(f, hard);
    const r9 = await sealedTreeCheck(rel, { uid: process.getuid!(), fs: realKeyFs });
    assert.equal(r9.ok, false, "row 9 group-writable hard link"); assert.equal((r9 as any).reason, "not_private");
    chmodSync(f, 0o644);
    const r10 = await sealedTreeCheck(rel, { uid: process.getuid!(), fs: realKeyFs });
    assert.equal(r10.ok, true, `row 10 0644 hard link: ${JSON.stringify(r10)}`);
  } finally { cleanup(); }
});


// --- layout, auth rules, helper and service ------------------------------------------------

const SENTINEL = "sk-SENTINEL-lc130";

function fakePackageSource(behavior: string): string {
  return `
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
export class ModelRuntime {
  static async create(opts) {
    if (opts.refreshOnCreate !== false) throw new Error("refreshOnCreate");
    if (opts.allowModelNetwork !== false) throw new Error("network");
    return new ModelRuntime(opts);
  }
  constructor(opts) { this.authPath = opts.authPath; }
  read() {
    if (!existsSync(this.authPath)) return {};
    try { const j = JSON.parse(readFileSync(this.authPath, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
  }
  write(j) { mkdirSync(dirname(this.authPath), { recursive: true, mode: 0o700 }); writeFileSync(this.authPath, JSON.stringify(j) + "\\n", { mode: 0o600 }); }
  async login(provider, type, interaction, options) {
    if (type !== "api_key") throw new Error("type");
    const b = ${JSON.stringify(behavior)};
    if (b === "appear") { const j = this.read(); j[provider] = { type: "api_key", key: "appeared-key" }; this.write(j); }
    if (b === "swap_to_subscription") { const j = this.read(); j[provider] = { type: "oauth", access: "a", refresh: "r", expires: 1 }; this.write(j); }
    if (b === "vanish") { const j = this.read(); delete j[provider]; this.write(j); }
    if (b === "non_secret") return await interaction.prompt({ type: "text", message: "who?" });
    const key = await interaction.prompt({ type: "secret", message: "API key" });
    if (JSON.stringify(process.argv).includes(key) || JSON.stringify(process.env).includes(key)) throw new Error("LEAK");
    if (b === "two_prompts") { await interaction.prompt({ type: "secret", message: "again" }); return { type: "api_key", key }; }
    if (b === "lock") {
      await new Promise((_, reject) => {
        if (interaction.signal.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        interaction.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    }
    const j = this.read(); j[provider] = { type: "api_key", key }; this.write(j);
    if (b === "hang_after_ok") setInterval(() => {}, 60_000);
    if (b === "sync_error") throw Object.assign(new Error("sync"), { name: "CredentialSynchronizationError", credential: { type: "api_key", key } });
    return { type: "api_key", key };
  }
  async logout(provider) {
    if (${JSON.stringify(behavior)} === "logout_keeps") return;
    const j = this.read(); delete j[provider]; this.write(j);
  }
}
`;
}

const waitFor = async (pred: () => boolean, what: string, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timeout waiting for ${what}`);
};

function makeFixture(o: { behavior?: string; version?: string; pkgVersion?: string; pkgName?: string; homeMode?: number; markerMode?: number; current?: string; fs?: KeyFs; keyhelperPath?: string; helperTimeoutMs?: number; models?: KeyLoginDeps["models"]; clearMarks?: KeyLoginDeps["clearMarks"] } = {}) {
  const home = mkdtempSync(join(tmpdir(), "lc130-key-home-"));
  const uid = process.getuid!();
  const agent = join(home, ".pi", "agent");
  const install = join(agent, "install");
  const version = o.version ?? "1.12.0";
  const rel = join(install, "releases", version);
  const pkg = join(rel, "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  mkdirSync(join(agent, "bin"), { recursive: true });
  writeFileSync(join(agent, "bin", "pi"), "#!/bin/sh\nexit 0\n");
  chmod(join(agent, "bin", "pi"), 0o755);
  writeFileSync(join(install, "managed-install.json"), JSON.stringify({ kind: "managed", layout: "releases" }) + "\n");
  writeFileSync(join(install, "current-version"), (o.current ?? version) + "\n");
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: o.pkgName ?? "@earendil-works/pi-coding-agent", version: o.pkgVersion ?? version }) + "\n");
  writeFileSync(join(pkg, "dist", "index.js"), fakePackageSource(o.behavior ?? "normal"));
  chmod(home, o.homeMode ?? 0o700);
  for (const d of [join(home, ".pi"), agent, join(agent, "bin"), install]) chmod(d, 0o755);
  if (o.markerMode !== undefined) chmod(join(install, "current-version"), o.markerMode);
  const authFile = join(agent, "auth.json");
  const cleanup = () => { try { chmod(home, 0o700); } catch {} for (const d of [home]) { try { rmSync(d, { recursive: true, force: true }); } catch {} } };
  const svc = createKeyLogin({
    home, configDir: join(home, "cfg"), uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1,
    keyhelperPath: o.keyhelperPath ?? join(process.cwd(), "src/server/providers/keyhelper.ts"),
    ...(o.helperTimeoutMs !== undefined ? { helperTimeoutMs: o.helperTimeoutMs } : {}),
    ...(o.fs !== undefined ? { fs: o.fs } : {}),
    ...(o.models !== undefined ? { models: o.models } : {}),
    ...(o.clearMarks !== undefined ? { clearMarks: o.clearMarks } : {}),
  });
  return { home, agent, install, rel, pkg, version, authFile, uid, svc, cleanup };
}

const allFiles = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); const st = statSync(p); if (st.isDirectory()) walk(p); else out.push(p); } };
  walk(dir);
  return out;
};

test("[lc130-p3] key format M2 and auth parser", () => {
  assert.equal(isProviderKey("sk-abc_123-XYZ"), true);
  for (const bad of ["", "!touch x", "$HOME", "${A}", "a b", "a\nb", "a\tb", "é", "x$", "x".repeat(1025)]) assert.equal(isProviderKey(bad), false, JSON.stringify(bad));
  assert.equal((parseAuthText("") as any).empty, true);
  assert.equal(parseAuthText("{}").ok, true);
  assert.deepEqual(Object.keys((parseAuthText(JSON.stringify({ p: { type: "api_key", key: "k", extra: 1 }, o: { type: "oauth", access: "a", refresh: "r", expires: 1 } })) as any).entries), ["p", "o"]);
  for (const bad of ["[]", "null", "\"str\"", "42", "{bad", "{\"mine\":5}", "{\"p\":{\"type\":\"api_key\",\"env\":{\"A\":1}}}"]) {
    const r = parseAuthText(bad); assert.equal(r.ok, false, bad); assert.equal((r as any).reason, "auth_broken");
  }
});

test("[lc130-p3] auth read rules q1 row16: foreign owner, hard links, size, folder chain (fake fs)", async () => {
  const auth = "/home/u/.pi/agent/auth.json";
  const base = (node: Partial<FakeNode>, extra: Record<string, FakeNode> = {}): KeyFs => {
    const nodes: Record<string, FakeNode> = {
      "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
      "/home/u": { kind: "dir", uid: UID, mode: 0o700 },
      "/home/u/.pi": { kind: "dir", uid: UID, mode: 0o755 },
      "/home/u/.pi/agent": { kind: "dir", uid: UID, mode: 0o700 },
      [auth]: { kind: "file", uid: UID, mode: 0o600, data: "{}", ...node }, ...extra,
    };
    return fakeFs(nodes);
  };
  assert.equal(((await inspectAuth(auth, { uid: UID, fs: base({ uid: 65534 }) })) as any).reason, "auth_unsafe");
  assert.equal(((await inspectAuth(auth, { uid: UID, fs: base({ nlink: 2 }) })) as any).reason, "auth_unsafe");
  assert.equal(((await inspectAuth(auth, { uid: UID, fs: base({ mode: 0o640 }) })) as any).reason, "auth_open");
  assert.equal(((await inspectAuth(auth, { uid: UID, fs: base({}, { "/home/u/.pi/agent/auth.json": { kind: "link", uid: UID, mode: 0o777, target: "/home/u/.pi/agent/other.json" } }) })) as any).reason, "auth_unsafe");
  // no seal, group-writable home -> auth folder chain fails auth_unsafe
  const noSeal = base({}, { "/home/u": { kind: "dir", uid: UID, mode: 0o775 } });
  assert.equal(((await inspectAuth(auth, { uid: UID, fs: noSeal })) as any).reason, "auth_unsafe");
  // parent folder missing: nearest existing parent must pass chain; /home/u is the seal
  const missing = fakeFs({
    "/": { kind: "dir", uid: ROOT_UID, mode: 0o755 }, "/home": { kind: "dir", uid: ROOT_UID, mode: 0o755 },
    "/home/u": { kind: "dir", uid: UID, mode: 0o700 },
  });
  assert.deepEqual(await inspectAuth(auth, { uid: UID, fs: missing }), { ok: true, entries: {} });
});

test("[lc130-p3] layout rows 13/14: markers, untested version, package name, wrong folder, NODE_OPTIONS dropped", async () => {
  const f1 = makeFixture({ current: "../../x" });
  try { assert.deepEqual(await f1.svc.state(), { available: false, reason: "version" }); } finally { f1.cleanup(); }
  const f2 = makeFixture({ version: "1.13.0", current: "1.13.0" });
  try { assert.deepEqual(await f2.svc.state(), { available: false, reason: "version" }); } finally { f2.cleanup(); }
  const f3 = makeFixture({ pkgName: "other" });
  try { assert.deepEqual(await f3.svc.state(), { available: false, reason: "layout" }); } finally { f3.cleanup(); }
  const f4 = makeFixture({ pkgVersion: "1.12.1" });
  try { assert.deepEqual(await f4.svc.state(), { available: false, reason: "version" }); } finally { f4.cleanup(); }
  const f5 = makeFixture({ homeMode: 0o775 });
  try { assert.deepEqual(await f5.svc.state(), { available: false, reason: "not_private" }); } finally { f5.cleanup(); }
  const f6 = makeFixture({ markerMode: 0o666 });
  try { assert.deepEqual(await f6.svc.state(), { available: false, reason: "layout" }); } finally { f6.cleanup(); }
  // wrong folder: env sets PI_CODING_AGENT_DIR
  const f7 = makeFixture();
  try {
    const svc = createKeyLogin({ home: f7.home, configDir: join(f7.home, "cfg"), uid: f7.uid, env: { PATH: "/usr/bin:/bin", PI_CODING_AGENT_DIR: join(f7.home, "other") }, authRetryMs: 1 });
    assert.deepEqual(await svc.state(), { available: false, reason: "wrong_folder" });
    assert.deepEqual(await svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "wrong_folder" });
  } finally { f7.cleanup(); }
  // row 14: NODE_OPTIONS in Relay's env is not passed to the helper; --import file never runs
  const f8 = makeFixture();
  const marker = join(f8.home, "PRELOAD-RAN");
  const preload = join(f8.home, "preload.mjs"); writeFileSync(preload, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");\n`);
  try {
    const svc = createKeyLogin({ home: f8.home, configDir: join(f8.home, "cfg"), uid: f8.uid, env: { PATH: "/usr/bin:/bin", NODE_OPTIONS: `--import ${preload}` }, authRetryMs: 1 });
    const r = await svc.save({ provider: "openai", key: SENTINEL });
    assert.deepEqual(r, { ok: true });
    assert.equal(existsSync(marker), false, "NODE_OPTIONS dropped");
  } finally { f8.cleanup(); }
  assert.ok(KEY_TESTED_PI_VERSIONS.includes("1.12.0"));
});

test("[lc130-p3] save M1/M2/M4/M5: sentinel only in auth.json, external entries kept, exists+replace, moved, unknown", async () => {
  const f = makeFixture();
  try {
    assert.deepEqual(await f.svc.state(), { available: true });
    assert.deepEqual(await f.svc.state("openai"), { available: true });
    assert.deepEqual(await f.svc.state("ollama-cloud"), { available: false, reason: "unknown_provider" });
    // pre-existing external entries survive
    const external = { otherKey: { type: "api_key", key: "external-key", extra: 1 }, sub: { type: "oauth", access: "a", refresh: "r", expires: 99 } };
    writeFileSync(f.authFile, JSON.stringify(external) + "\n", { mode: 0o600 });
    chmod(f.authFile, 0o600);
    assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: true });
    const saved = JSON.parse(readFileSync(f.authFile, "utf8"));
    assert.deepEqual(saved.otherKey, external.otherKey); assert.deepEqual(saved.sub, external.sub);
    assert.deepEqual(saved.openai, { type: "api_key", key: SENTINEL });
    assert.equal(statSync(f.authFile).mode & 0o777, 0o600);
    // sentinel appears only in auth.json below the temp home
    for (const file of allFiles(f.home)) {
      const hit = readFileSync(file).includes(Buffer.from(SENTINEL));
      if (file === f.authFile) assert.equal(hit, true, "auth.json holds it");
      else assert.equal(hit, false, `sentinel leaked to ${file}`);
    }
    // M5: existing key asks again; existing subscription asks again; replace carries the type shown
    const before = readFileSync(f.authFile);
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-second-key" }), { ok: false, reason: "exists", existing: "key" });
    assert.ok(readFileSync(f.authFile).equals(before), "unchanged without replace");
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-wrong-kind", replace: "subscription" }), { ok: false, reason: "changed", existing: "key" });
    assert.ok(readFileSync(f.authFile).equals(before), "a wrong replace type changes nothing");
    saved.openai = { type: "oauth", access: "a", refresh: "r", expires: 1 }; writeFileSync(f.authFile, JSON.stringify(saved) + "\n");
    chmod(f.authFile, 0o600);
    const subBefore = readFileSync(f.authFile);
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-third-key" }), { ok: false, reason: "exists", existing: "subscription" });
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-wrong-kind", replace: "key" }), { ok: false, reason: "changed", existing: "subscription" });
    assert.ok(readFileSync(f.authFile).equals(subBefore), "a wrong replace type keeps the subscription");
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-fourth-key", replace: "subscription" }), { ok: true });
    assert.deepEqual(JSON.parse(readFileSync(f.authFile, "utf8")).openai, { type: "api_key", key: "sk-fourth-key" });
    // M4: models.json moving built-in openai refuses moved
    writeFileSync(join(f.agent, "models.json"), JSON.stringify({ providers: { openai: { baseUrl: "http://127.0.0.1:9/v1" } } }) + "\n", { mode: 0o600 });
    assert.deepEqual(await f.svc.state("openai"), { available: false, reason: "moved" });
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "sk-fifth-key" }), { ok: false, reason: "moved" });
    // M2 bad keys refused before any helper run (invalid layout proves no helper needed)
    const bad = createKeyLogin({ home: join(f.home, "nope"), configDir: join(f.home, "cfg"), uid: f.uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1 });
    for (const k of ["!touch x", "$HOME", "${A}", "a b", "a\nb", "x".repeat(1025)]) assert.deepEqual(await bad.save({ provider: "openai", key: k }), { ok: false, reason: "bad_key" });
    assert.deepEqual(await bad.save({ provider: "openai", key: "sk-ok" }), { ok: false, reason: "layout" });
  } finally { f.cleanup(); }
});

test("[lc130-p3] auth row16 refusals and row18 credential appears at prompt", async () => {
  const cases: Array<[string, string, number?]> = [
    ["[]", "auth_broken"], ["null", "auth_broken"], ["\"str\"", "auth_broken"], ["42", "auth_broken"], ["{bad", "auth_broken"],
    ["{\"mine\":5}", "auth_broken"], ["{\"p\":{\"type\":\"api_key\",\"key\":\"sk-SENTINEL-lc130\"}", "auth_broken"], ["{}", "ok"],
  ];
  for (const [text, expect] of cases) {
    const f = makeFixture();
    try {
      writeFileSync(f.authFile, text, { mode: 0o600 }); chmod(f.authFile, 0o600);
      const before = readFileSync(f.authFile);
      const r = await f.svc.save({ provider: "openai", key: SENTINEL });
      if (expect === "ok") assert.deepEqual(r, { ok: true });
      else {
        assert.equal(r.ok, false); assert.equal((r as any).reason, expect);
        assert.ok(readFileSync(f.authFile).equals(before), "byte-identical on refusal");
        assert.deepEqual(await f.svc.state(), { available: false, reason: expect });
      }
    } finally { f.cleanup(); }
  }
  // mode 0644 / 0640 auth_open unchanged; symlink auth_unsafe unchanged target
  for (const mode of [0o644, 0o640]) {
    const f = makeFixture();
    try {
      writeFileSync(f.authFile, "{\"other\":{\"type\":\"api_key\",\"key\":\"x\"}}\n");
      chmod(f.authFile, mode);
      const before = readFileSync(f.authFile);
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "auth_open" });
      assert.ok(readFileSync(f.authFile).equals(before));
    } finally { f.cleanup(); }
  }
  {
    const f = makeFixture();
    try {
      const target = join(f.agent, "target.json"); writeFileSync(target, "{}\n", { mode: 0o600 });
      symlinkSync(target, f.authFile);
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "auth_unsafe" });
      assert.equal(readFileSync(target, "utf8"), "{}\n");
    } finally { f.cleanup(); }
  }
  // empty file after retries = nothing stored, go on
  {
    const f = makeFixture();
    try { writeFileSync(f.authFile, "", { mode: 0o600 }); chmod(f.authFile, 0o600); assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: true }); }
    finally { f.cleanup(); }
  }
  // row18: a credential appears between page load and prompt -> exists, not replaced
  {
    const f = makeFixture({ behavior: "appear" });
    try {
      const r = await f.svc.save({ provider: "openai", key: SENTINEL });
      assert.deepEqual(r, { ok: false, reason: "exists", existing: "key" });
      const txt = readFileSync(f.authFile, "utf8");
      assert.ok(txt.includes("appeared-key") && !txt.includes(SENTINEL), "appeared entry kept, sentinel not written");
    } finally { f.cleanup(); }
  }
});

test("[lc130-p3] helper words: more_prompts, sync_error saved=ok, lock row17 locked in ~10 s, logout/keyLeft", async () => {
  for (const behavior of ["non_secret", "two_prompts"]) {
    const f = makeFixture({ behavior });
    try { assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "more_prompts" }); }
    finally { f.cleanup(); }
  }
  {
    const f = makeFixture({ behavior: "sync_error" });
    try {
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: true });
      assert.ok(readFileSync(f.authFile, "utf8").includes(SENTINEL));
      assert.equal(await f.svc.keyLeft("openai"), true);
      assert.deepEqual(await f.svc.logout("openai"), { ok: true });
      assert.equal(await f.svc.keyLeft("openai"), false);
    } finally { f.cleanup(); }
  }
  {
    const f = makeFixture({ behavior: "logout_keeps" });
    try {
      writeFileSync(f.authFile, JSON.stringify({ openai: { type: "api_key", key: SENTINEL }, other: { type: "api_key", key: "x" } }) + "\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      assert.deepEqual(await f.svc.logout("openai"), { ok: false, reason: "unsure" });
      assert.ok(readFileSync(f.authFile, "utf8").includes(SENTINEL));
    } finally { f.cleanup(); }
  }
  {
    const f = makeFixture();
    try {
      writeFileSync(f.authFile, JSON.stringify({ openai: { type: "api_key", key: SENTINEL }, other: { type: "api_key", key: "x" } }) + "\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      assert.deepEqual(await f.svc.logout("openai"), { ok: true });
      const j = JSON.parse(readFileSync(f.authFile, "utf8"));
      assert.deepEqual(Object.keys(j), ["other"]); assert.deepEqual(j.other, { type: "api_key", key: "x" });
    } finally { f.cleanup(); }
  }
  // row17: lock held; helper abort after 10 s -> locked, file unchanged
  {
    const f = makeFixture({ behavior: "lock" });
    try {
      writeFileSync(f.authFile, JSON.stringify({ other: { type: "api_key", key: "x" } }) + "\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      const before = readFileSync(f.authFile);
      const t0 = Date.now();
      const r = await f.svc.save({ provider: "openai", key: SENTINEL });
      const dt = Date.now() - t0;
      assert.deepEqual(r, { ok: false, reason: "locked" });
      assert.ok(dt >= 9_000 && dt < 15_000, `wait ${dt}`);
      assert.ok(readFileSync(f.authFile).equals(before));
    } finally { f.cleanup(); }
  }
});

test("[lc130-b3] a saved key clears marks and refreshes the model list before answering", async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const calls: Array<[boolean | undefined, number | undefined]> = [];
  const cleared: string[] = [];
  let settled = false;
  const f = makeFixture({
    models: { get: async (refresh, maxAge) => { calls.push([refresh, maxAge]); await hold; return { state: "ok" }; } },
    clearMarks: (id) => { cleared.push(id); },
  });
  try {
    const p = f.svc.save({ provider: "openai", key: SENTINEL }).then((r) => { settled = true; return r; });
    await waitFor(() => calls.length === 1, "the save called the model probe");
    assert.deepEqual(calls, [[false, 0]], "save asks the model probe once with max age 0");
    assert.deepEqual(cleared, ["openai"], "the old test marks are dropped");
    assert.equal(settled, false, "the answer waits for the probe");
    release();
    assert.deepEqual(await p, { ok: true });
    // a refusal does not clear marks or probe
    cleared.length = 0; calls.length = 0;
    assert.deepEqual(await f.svc.save({ provider: "openai", key: "bad key" }), { ok: false, reason: "bad_key" });
    assert.deepEqual(cleared, []);
    assert.deepEqual(calls, []);
  } finally { release(); f.cleanup(); }
  // a probe failure never turns a saved key into an error
  const f2 = makeFixture({ models: { get: async () => { throw new Error("probe failed"); } } });
  try { assert.deepEqual(await f2.svc.save({ provider: "openai", key: SENTINEL }), { ok: true }); } finally { f2.cleanup(); }
});

test("[lc130-s4c] replace is checked again at the prompt; a changed or removed login is refused as changed", async () => {
  for (const [behavior, existing] of [["swap_to_subscription", "subscription"], ["vanish", undefined]] as const) {
    const f = makeFixture({ behavior });
    try {
      writeFileSync(f.authFile, JSON.stringify({ openai: { type: "api_key", key: "sk-old-key" } }) + "\n", { mode: 0o600 });
      chmod(f.authFile, 0o600);
      const r = await f.svc.save({ provider: "openai", key: SENTINEL, replace: "key" });
      assert.deepEqual(r, { ok: false, reason: "changed", ...(existing !== undefined ? { existing } : {}) }, behavior);
      const afterTxt = readFileSync(f.authFile, "utf8");
      assert.equal(afterTxt.includes(SENTINEL), false, "nothing written when the login changed at the prompt");
      const after = JSON.parse(afterTxt);
      if (existing !== undefined) assert.equal(after.openai?.type, "oauth");
      else assert.equal(Object.hasOwn(after, "openai"), false);
    } finally { f.cleanup(); }
  }
  {
    const f = makeFixture();
    try {
      writeFileSync(f.authFile, "{}\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL, replace: "key" }), { ok: false, reason: "changed" });
      assert.equal(readFileSync(f.authFile, "utf8").includes(SENTINEL), false);
    } finally { f.cleanup(); }
  }
});

test("[lc130-s4c] a broken or unsafe models.json has its own reason, not layout", async () => {
  const cases: Array<[string, (models: string) => void]> = [
    ["invalid json", (p) => { writeFileSync(p, "{ not json\n"); chmod(p, 0o600); }],
    ["broken comments", (p) => { writeFileSync(p, "{ // comment\n \"providers\": {\n"); chmod(p, 0o600); }],
    ["loose mode", (p) => { writeFileSync(p, "{\"providers\":{}}\n"); chmod(p, 0o644); }],
    ["symlink", (p) => { writeFileSync(join(p, "..", "models-real.json"), "{\"providers\":{}}\n", { mode: 0o600 }); symlinkSync(join(p, "..", "models-real.json"), p); }],
  ];
  for (const [name, write] of cases) {
    const f = makeFixture();
    try {
      assert.deepEqual(await f.svc.state("openai"), { available: true }, name);
      write(join(f.agent, "models.json"));
      assert.deepEqual(await f.svc.state("openai"), { available: false, reason: "models_json" }, name);
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "models_json" }, name);
      assert.equal(existsSync(f.authFile), false, "no helper ran and no key was written");
    } finally { f.cleanup(); }
  }
  {
    const f = makeFixture();
    try {
      writeFileSync(join(f.agent, "models.json"), "{ // comment\n \"providers\": {}\n}\n", { mode: 0o600 }); chmod(join(f.agent, "models.json"), 0o600);
      assert.deepEqual(await f.svc.state("openai"), { available: true }, "parseable comments still allow key entry");
    } finally { f.cleanup(); }
  }
});

test("[lc130-s4b] root-owned system-wide npm install is accepted (s4 note 3)", async () => {
  const pkg = "/usr/lib/node_modules/@earendil-works/pi-coding-agent";
  const dir = (uid: number, mode: number): FakeNode => ({ kind: "dir", uid, mode });
  const file = (uid: number, mode: number, data: string): FakeNode => ({ kind: "file", uid, mode, data });
  const fs = fakeFs({
    "/": dir(ROOT_UID, 0o755), "/usr": dir(ROOT_UID, 0o755),
    "/usr/local": dir(ROOT_UID, 0o755), "/usr/local/bin": dir(ROOT_UID, 0o755),
    "/usr/local/bin/pi": { kind: "link", uid: ROOT_UID, mode: 0o777, target: `${pkg}/dist/cli.js` },
    "/usr/lib": dir(ROOT_UID, 0o755), "/usr/lib/node_modules": dir(ROOT_UID, 0o755),
    "/usr/lib/node_modules/@earendil-works": dir(ROOT_UID, 0o755),
    [pkg]: dir(ROOT_UID, 0o755),
    [`${pkg}/package.json`]: file(ROOT_UID, 0o644, JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.12.0" })),
    [`${pkg}/dist`]: dir(ROOT_UID, 0o755),
    [`${pkg}/dist/cli.js`]: file(ROOT_UID, 0o755, "#!/usr/bin/env node\n"),
    [`${pkg}/dist/index.js`]: file(ROOT_UID, 0o644, "1"),
    [`${pkg}/node_modules`]: dir(ROOT_UID, 0o755),
    [`${pkg}/node_modules/@earendil-works`]: dir(ROOT_UID, 0o755),
    [`${pkg}/node_modules/@earendil-works/pi-ai`]: dir(ROOT_UID, 0o755),
    "/home": dir(ROOT_UID, 0o755), "/home/u": dir(UID, 0o700),
    "/home/u/.pi": dir(UID, 0o755), "/home/u/.pi/agent": dir(UID, 0o755),
  });
  const svc = createKeyLogin({ home: "/home/u", configDir: "/home/u/cfg", uid: UID, env: { PATH: "/usr/local/bin" }, fs, authRetryMs: 1 });
  assert.deepEqual(await svc.state(), { available: true });
});

test("[lc130-p3] npm layout: trusted PATH pi symlink -> package folder / node_modules root", async () => {
  const home = mkdtempSync(join(tmpdir(), "lc130-key-npm-"));
  const uid = process.getuid!();
  try {
    const pkg = join(home, "lib", "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(pkg, "dist"), { recursive: true });
    mkdirSync(join(pkg, "node_modules", "@earendil-works", "pi-ai"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.12.0" }) + "\n");
    writeFileSync(join(pkg, "dist", "index.js"), fakePackageSource("normal"));
    writeFileSync(join(pkg, "dist", "cli.js"), "#!/usr/bin/env node\n");
    chmod(join(pkg, "dist", "cli.js"), 0o755);
    mkdirSync(join(home, "bin"), { recursive: true });
    symlinkSync(join(pkg, "dist", "cli.js"), join(home, "bin", "pi"));
    chmod(home, 0o700);
    for (const d of [join(home, "bin"), join(home, "lib"), join(home, "lib", "node_modules"), join(home, "lib", "node_modules", "@earendil-works"), pkg, join(pkg, "dist"), join(pkg, "node_modules"), join(pkg, "node_modules", "@earendil-works"), join(pkg, "node_modules", "@earendil-works", "pi-ai")]) chmod(d, 0o755);
    const svc = createKeyLogin({ home, configDir: join(home, "cfg"), uid, env: { PATH: join(home, "bin") }, authRetryMs: 1 });
    assert.deepEqual(await svc.state(), { available: true });
    assert.deepEqual(await svc.save({ provider: "openai", key: SENTINEL }), { ok: true });
  } finally { chmod(home, 0o700); rmSync(home, { recursive: true, force: true }); }
});

test("[lc130-p3] endpoint save sets keySavedAt only after Relay save; failed save leaves it unset", async () => {
  const id = "relay-lab-aaaa0001";
  const f = makeFixture();
  try {
    const cfg = join(f.home, "cfg"); mkdirSync(cfg, { recursive: true, mode: 0o700 });
    const recFile = join(cfg, "providers.json");
    const seed: any = { v: 1, endpoints: { [id]: { id, origin: "http://127.0.0.1:1234", savedUrl: "http://127.0.0.1:1234/v1", label: "Lab", address: "this_computer", at: 1_700_000_000_000 } }, detached: [] };
    writeFileSync(recFile, JSON.stringify(seed) + "\n", { mode: 0o600 }); chmod(recFile, 0o600);
    writeFileSync(join(f.agent, "models.json"), JSON.stringify({ providers: { [id]: { name: "Lab", baseUrl: "http://127.0.0.1:1234/v1", api: "openai-completions", apiKey: "relay-local", models: [] } } }) + "\n", { mode: 0o600 }); chmod(join(f.agent, "models.json"), 0o600);
    assert.deepEqual(await f.svc.save({ provider: id, key: SENTINEL }), { ok: true });
    const rec = JSON.parse(readFileSync(recFile, "utf8"));
    assert.equal(typeof rec.endpoints[id].keySavedAt, "number");
    assert.deepEqual(JSON.parse(readFileSync(f.authFile, "utf8"))[id], { type: "api_key", key: SENTINEL });
    assert.deepEqual(await f.svc.logout(id), { ok: true });
    // a failed save (two prompts) never sets keySavedAt
    const id2 = "relay-lab-bbbb0002";
    seed.endpoints[id2] = { ...seed.endpoints[id], id: id2 };
    writeFileSync(recFile, JSON.stringify(seed) + "\n"); chmod(recFile, 0o600);
    const f2 = makeFixture({ behavior: "non_secret" });
    try {
      const cfg2 = join(f2.home, "cfg"); mkdirSync(cfg2, { recursive: true, mode: 0o700 });
      const rf2 = join(cfg2, "providers.json");
      const seed2 = { v: 1, endpoints: { [id2]: { id: id2, origin: "http://127.0.0.1:1234", savedUrl: "http://127.0.0.1:1234/v1", label: "Lab", address: "this_computer", at: 1_700_000_000_000 } }, detached: [] };
      writeFileSync(rf2, JSON.stringify(seed2) + "\n", { mode: 0o600 }); chmod(rf2, 0o600);
      writeFileSync(join(f2.agent, "models.json"), JSON.stringify({ providers: { [id2]: { name: "Lab", baseUrl: "http://127.0.0.1:1234/v1", api: "openai-completions", apiKey: "relay-local", models: [] } } }) + "\n", { mode: 0o600 }); chmod(join(f2.agent, "models.json"), 0o600);
      assert.deepEqual(await f2.svc.save({ provider: id2, key: SENTINEL }), { ok: false, reason: "more_prompts" });
      assert.equal(Object.hasOwn(JSON.parse(readFileSync(rf2, "utf8")).endpoints[id2], "keySavedAt"), false);
    } finally { f2.cleanup(); }
  } finally { f.cleanup(); }
});

const seedEndpointRecord = (f: ReturnType<typeof makeFixture>, id: string, savedUrl = "http://127.0.0.1:1234/v1") => {
  const cfg = join(f.home, "cfg"); mkdirSync(cfg, { recursive: true, mode: 0o700 }); chmod(cfg, 0o700);
  const rec = { v: 1, endpoints: { [id]: { id, origin: "http://127.0.0.1:1234", savedUrl, label: "Lab", address: "this_computer", at: 1_700_000_000_000 } }, detached: [] };
  writeFileSync(join(cfg, "providers.json"), JSON.stringify(rec) + "\n", { mode: 0o600 }); chmod(join(cfg, "providers.json"), 0o600);
  return join(cfg, "providers.json");
};
const writeModelsJson = (f: ReturnType<typeof makeFixture>, value: unknown): void => {
  writeFileSync(join(f.agent, "models.json"), JSON.stringify(value) + "\n", { mode: 0o600 }); chmod(join(f.agent, "models.json"), 0o600);
};

test("[lc130-s4b] P1: a model-entry baseUrl or an endpoint block mismatch is refused moved; auth.json unchanged", async () => {
  // built-in provider with baseUrl on a single model entry
  {
    const f = makeFixture();
    try {
      writeFileSync(f.authFile, JSON.stringify({ other: { type: "api_key", key: "x" } }) + "\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      const before = readFileSync(f.authFile);
      writeModelsJson(f, { providers: { openai: { models: [{ id: "m", baseUrl: "http://127.0.0.1:9/v1" }] } } });
      assert.deepEqual(await f.svc.state("openai"), { available: false, reason: "moved" });
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "moved" });
      assert.ok(readFileSync(f.authFile).equals(before), "auth.json stays byte-identical");
    } finally { f.cleanup(); }
  }
  const id = "relay-lab-aaaa0001";
  const savedUrl = "http://127.0.0.1:1234/v1";
  const cases: Array<{ name: string; block?: Record<string, unknown>; modelBase?: string }> = [
    { name: "endpoint block missing" },
    { name: "endpoint baseUrl edited", block: { name: "Lab", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "relay-local", models: [] } },
    { name: "endpoint model entry baseUrl", block: { name: "Lab", baseUrl: savedUrl, api: "openai-completions", apiKey: "relay-local", models: [] }, modelBase: "http://127.0.0.1:9/v1" },
  ];
  for (const c of cases) {
    const f = makeFixture();
    try {
      seedEndpointRecord(f, id, savedUrl);
      writeFileSync(f.authFile, JSON.stringify({ other: { type: "api_key", key: "x" } }) + "\n", { mode: 0o600 }); chmod(f.authFile, 0o600);
      const before = readFileSync(f.authFile);
      if (c.block !== undefined) {
        const block = { ...c.block, ...(c.modelBase !== undefined ? { models: [{ id: "m", name: "m", contextWindow: 4096, baseUrl: c.modelBase }] } : {}) };
        writeModelsJson(f, { providers: { [id]: block } });
      }
      assert.deepEqual(await f.svc.state(id), { available: false, reason: "moved" }, `${c.name}: state`);
      assert.deepEqual(await f.svc.save({ provider: id, key: SENTINEL }), { ok: false, reason: "moved" }, `${c.name}: save`);
      assert.ok(readFileSync(f.authFile).equals(before), `${c.name}: auth.json unchanged`);
    } finally { f.cleanup(); }
  }
  // matching block: both accepted
  {
    const f = makeFixture();
    try {
      seedEndpointRecord(f, id, savedUrl);
      writeModelsJson(f, { providers: { [id]: { name: "Lab", baseUrl: savedUrl, api: "openai-completions", apiKey: "relay-local", models: [{ id: "m", name: "m", contextWindow: 4096 }] } } });
      assert.deepEqual(await f.svc.state(id), { available: true });
      assert.deepEqual(await f.svc.save({ provider: id, key: SENTINEL }), { ok: true });
    } finally { f.cleanup(); }
  }
});

test("[lc130-s4b] P2-1: save re-reads Relay's record after the helper and changes only keySavedAt", async () => {
  const id = "relay-lab-aaaa0001";
  const idB = "relay-other-bbbb0002";
  const savedUrl = "http://127.0.0.1:1234/v1";
  const f = makeFixture();
  try {
    const started = join(f.home, "helper-started"); const release = join(f.home, "helper-release");
    const helper = join(f.home, "held-helper.mjs");
    writeFileSync(helper, `import { existsSync, writeFileSync } from "node:fs";
process.stdin.resume();
writeFileSync(${JSON.stringify(started)}, "1");
const t = setInterval(() => { if (existsSync(${JSON.stringify(release)})) { clearInterval(t); process.stdout.write("ok\\n", () => process.exit(0)); } }, 5);
`);
    const svc = createKeyLogin({ home: f.home, configDir: join(f.home, "cfg"), uid: f.uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1, keyhelperPath: helper });
    const recFile = seedEndpointRecord(f, id, savedUrl);
    writeModelsJson(f, { providers: { [id]: { name: "Lab", baseUrl: savedUrl, api: "openai-completions", apiKey: "relay-local", models: [] } } });
    const saving = svc.save({ provider: id, key: SENTINEL });
    await waitFor(() => existsSync(started), "helper started");
    const before = JSON.parse(readFileSync(recFile, "utf8"));
    const updated = {
      ...before,
      endpoints: {
        [id]: { ...before.endpoints[id], label: "Renamed" },
        [idB]: { id: idB, origin: "http://127.0.0.1:5678", savedUrl: "http://127.0.0.1:5678/v1", label: "Other", address: "this_computer", at: 1_700_000_000_000 },
      },
      detached: ["relay-gone-cccc0003"],
    };
    writeFileSync(recFile, JSON.stringify(updated) + "\n"); chmod(recFile, 0o600);
    writeFileSync(release, "1");
    assert.deepEqual(await saving, { ok: true });
    const after = JSON.parse(readFileSync(recFile, "utf8"));
    assert.equal(typeof after.endpoints[id].keySavedAt, "number");
    assert.equal(after.endpoints[id].label, "Renamed", "other change to this entry kept");
    assert.deepEqual(after.endpoints[idB], updated.endpoints[idB], "a connection finished meanwhile kept");
    assert.deepEqual(after.detached, ["relay-gone-cccc0003"], "detached ids kept");
  } finally { f.cleanup(); }
});

test("[lc130-b4] unsure refreshes the model list and drops the old marks, like ok", async () => {
  const f = makeFixture({ helperTimeoutMs: 250 });
  try {
    const helper = join(f.home, "unsure-helper.mjs");
    writeFileSync(helper, `process.stdin.resume(); setInterval(() => {}, 60000);`);
    const cleared: string[] = [];
    const calls: Array<[boolean | undefined, number | undefined]> = [];
    const svc = createKeyLogin({
      home: f.home, configDir: join(f.home, "cfg"), uid: f.uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1,
      keyhelperPath: helper, helperTimeoutMs: 250,
      models: { get: async (refresh, maxAge) => { calls.push([refresh, maxAge]); return { state: "ok" }; } },
      clearMarks: (id) => { cleared.push(id); },
    });
    assert.deepEqual(await svc.save({ provider: "openai", key: SENTINEL }), { ok: false, reason: "unsure" });
    assert.deepEqual(cleared, ["openai"], "the old marks are dropped even when the answer was lost");
    assert.deepEqual(calls, [[false, 0]], "the model list is refreshed with max age 0");
  } finally { f.cleanup(); }
});

test("[lc130-s4b] P2-2: helper exits after its word; parent uses a complete word else unsure", async () => {
  {
    const f = makeFixture({ behavior: "hang_after_ok", helperTimeoutMs: 4000 });
    try {
      const t0 = Date.now();
      assert.deepEqual(await f.svc.save({ provider: "openai", key: SENTINEL }), { ok: true });
      const dt = Date.now() - t0;
      assert.ok(dt < 2500, `helper exits right after writing its word (${dt} ms)`);
    } finally { f.cleanup(); }
  }
  for (const [name, script, expect] of [
    ["complete word before timeout", `process.stdin.resume(); setTimeout(() => process.stdout.write("ok\\n"), 5); setInterval(() => {}, 60000);`, { ok: true }],
    ["no word before timeout", `process.stdin.resume(); setInterval(() => {}, 60000);`, { ok: false, reason: "unsure" }],
  ] as const) {
    const f = makeFixture({ helperTimeoutMs: 200 });
    try {
      const helper = join(f.home, "custom-helper.mjs"); writeFileSync(helper, script);
      const svc = createKeyLogin({ home: f.home, configDir: join(f.home, "cfg"), uid: f.uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1, keyhelperPath: helper, helperTimeoutMs: 200 });
      assert.deepEqual(await svc.save({ provider: "openai", key: SENTINEL }), expect, name);
    } finally { f.cleanup(); }
  }
});

test("[lc130-s4b] P2-3: concurrent state checks share one pi-tree walk; save still walks fresh", async () => {
  const f = makeFixture();
  try {
    const relReal = realpathSync(f.rel);
    let walks = 0;
    let releaseWalk!: () => void;
    const gate = new Promise<void>((r) => { releaseWalk = r; });
    const fs: KeyFs = {
      ...realKeyFs,
      async readdir(p) {
        if (p === relReal) { walks++; await gate; }
        return realKeyFs.readdir(p);
      },
    };
    const svc = createKeyLogin({ home: f.home, configDir: join(f.home, "cfg"), uid: f.uid, env: { PATH: "/usr/bin:/bin" }, authRetryMs: 1, fs, keyhelperPath: join(process.cwd(), "src/server/providers/keyhelper.ts") });
    const p1 = svc.state();
    await waitFor(() => walks >= 1, "first walk entered");
    const p2 = svc.state("openai");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(walks, 1, "a second GET shares the running walk");
    releaseWalk();
    assert.deepEqual(await p1, { available: true });
    assert.deepEqual(await p2, { available: true });
    assert.equal(walks, 1);
    // save does its own fresh walk, never the state single-flight
    const saved = await svc.save({ provider: "openai", key: SENTINEL });
    assert.deepEqual(saved, { ok: true });
    assert.equal(walks, 2, "save runs a fresh walk of its own");
  } finally { f.cleanup(); }
});
