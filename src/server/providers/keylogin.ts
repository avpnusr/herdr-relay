// [lc130-p3] Trusted-pi key entry (M1-M7, q1): the sealed-tree check for the release folder,
// the host's auth.json read rules, the helper runner, and removal through pi's own logout.
// A key travels only through the helper's stdin pipe; it is never logged or returned.
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, readlinkSync } from "node:fs";
import { readdir, lstat as lstatAsync, readlink, realpath, open } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { AUTH_FILE_MAX, authPath, isProviderKey, parseAuthText } from "./credentials.ts";
import { trustedExecutable, type ResolveCtx } from "../setup/resolve.ts";
import { readModelsSnapshot } from "./modelsfile.ts";
import { createProviderRegistry, type EndpointRecord, type ProviderRegistry } from "./registry.ts";
import { ENDPOINT_ID_RE, PROVIDER_KEY_PROVIDERS, type ProviderKeyExisting, type ProviderKeyReason, type ProviderKeyStateAnswer } from "../../shared/providers.ts";

export interface KeyStat {
  uid: number;
  mode: number;
  size: number;
  nlink: number;
  dev: number;
  ino: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
export type KeyRead =
  | { ok: true; data: Buffer; mode: number; nlink: number; uid: number }
  | { ok: false; reason: "missing" | "unsafe" | "too_large" | "unreadable" };
export interface KeyFs {
  lstat(path: string): Promise<KeyStat>;
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  readlink(path: string): Promise<string>;
  readFileNoFollow(path: string, max: number): Promise<KeyRead>;
}

export const realKeyFs: KeyFs = {
  async lstat(path) {
    const st = await lstatAsync(path);
    return {
      uid: st.uid, mode: st.mode, size: st.size, nlink: st.nlink, dev: st.dev, ino: st.ino,
      isFile: () => st.isFile(), isDirectory: () => st.isDirectory(), isSymbolicLink: () => st.isSymbolicLink(),
    };
  },
  async realpath(path) { return realpath(path); },
  async readdir(path) { return readdir(path); },
  async readlink(path) { return readlink(path); },
  async readFileNoFollow(path, max) {
    let fd: number;
    try {
      fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { ok: false, reason: "missing" };
      return { ok: false, reason: code === "ELOOP" ? "unsafe" : "unreadable" };
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return { ok: false, reason: "unsafe" };
      if (st.size > max) return { ok: false, reason: "too_large" };
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) {
        const n = readSync(fd, buf, off, st.size - off, off);
        if (n <= 0) break;
        off += n;
      }
      return { ok: true, data: buf.subarray(0, off), mode: st.mode, nlink: st.nlink, uid: st.uid };
    } catch {
      return { ok: false, reason: "unreadable" };
    } finally {
      try { closeSync(fd); } catch { /* never fatal */ }
    }
  },
};

const inside = (dir: string, base: string): boolean => {
  const b = base.length > 1 ? base.replace(/\/+$/, "") : base;
  return dir === b || dir.startsWith(`${b}/`);
};

export const SEALED_MAX_ENTRIES = 100_000;
export const SEALED_MAX_MS = 10_000;

export type SealedReason = "not_private" | "foreign_owner" | "leaves_folder" | "too_large" | "layout";
export interface SealedCtx {
  uid: number;
  fs?: KeyFs;
  refuse?: readonly string[];
  now?: () => number;
  maxEntries?: number;
  maxMs?: number;
}

/** q1 rules 1-4: strict until the first own-0700 folder (the seal), then owner/no-world-write. */
async function chainCheck(realRoot: string, ctx: SealedCtx): Promise<{ ok: true; sealFound: boolean } | { ok: false; reason: SealedReason }> {
  const fs = ctx.fs ?? realKeyFs;
  const parts = realRoot.split("/").filter((x) => x !== "");
  const chain = ["/"];
  for (let i = 0; i < parts.length; i++) chain.push(`/${parts.slice(0, i + 1).join("/")}`);
  let sealFound = false;
  for (let i = 0; i < chain.length; i++) {
    const p = chain[i]!;
    let st: KeyStat;
    try { st = await fs.lstat(p); } catch { return { ok: false, reason: "layout" }; }
    if (!st.isDirectory()) return { ok: false, reason: "layout" };
    if (!sealFound) {
      if (st.uid !== 0 && st.uid !== ctx.uid) return { ok: false, reason: "foreign_owner" };
      if (st.uid === ctx.uid && (st.mode & 0o077) === 0) { sealFound = true; continue; }
      if ((st.mode & 0o022) !== 0) {
        const isRoot = i === chain.length - 1;
        const stickyRootAncestor = !isRoot && (st.mode & 0o1000) !== 0 && st.uid === 0;
        if (!stickyRootAncestor) return { ok: false, reason: "not_private" };
      }
    } else {
      if (st.uid !== 0 && st.uid !== ctx.uid) return { ok: false, reason: "foreign_owner" };
      if ((st.mode & 0o002) !== 0) return { ok: false, reason: "not_private" };
    }
  }
  return { ok: true, sealFound };
}

/** q1 rules 1-6: resolve root, check the refused folders, the chain and the whole tree below root. */
export async function sealedTreeCheck(root: string, ctx: SealedCtx): Promise<{ ok: true; root: string; entries: number; ms: number } | { ok: false; reason: SealedReason }> {
  const fs = ctx.fs ?? realKeyFs;
  const now = ctx.now ?? Date.now;
  const maxEntries = ctx.maxEntries ?? SEALED_MAX_ENTRIES;
  const maxMs = ctx.maxMs ?? SEALED_MAX_MS;
  const start = now();
  if (!isAbsolute(root)) return { ok: false, reason: "layout" };
  const refused = ctx.refuse ?? [];
  if (refused.some((r) => inside(root, r))) return { ok: false, reason: "leaves_folder" };
  let realRoot: string;
  try { realRoot = await fs.realpath(root); } catch { return { ok: false, reason: "layout" }; }
  if (!isAbsolute(realRoot)) return { ok: false, reason: "layout" };
  if (refused.some((r) => inside(realRoot, r))) return { ok: false, reason: "leaves_folder" };
  const ch = await chainCheck(realRoot, ctx);
  if (!ch.ok) return ch;
  let entries = 0;
  const stack: string[] = [realRoot];
  while (stack.length > 0) {
    if (now() - start > maxMs) return { ok: false, reason: "too_large" };
    const dir = stack.pop()!;
    let names: string[];
    try { names = await fs.readdir(dir); } catch { return { ok: false, reason: "layout" }; }
    for (const name of names) {
      entries++;
      if (entries > maxEntries) return { ok: false, reason: "too_large" };
      if ((entries & 63) === 0 && now() - start > maxMs) return { ok: false, reason: "too_large" };
      const p = join(dir, name);
      let st: KeyStat;
      try { st = await fs.lstat(p); } catch { return { ok: false, reason: "layout" }; }
      if (st.uid !== 0 && st.uid !== ctx.uid) return { ok: false, reason: "foreign_owner" };
      if (st.isSymbolicLink()) {
        let target: string;
        try { target = await fs.realpath(p); } catch { return { ok: false, reason: "leaves_folder" }; }
        if (!inside(target, realRoot)) return { ok: false, reason: "leaves_folder" };
        continue;
      }
      if (!st.isFile() && !st.isDirectory()) return { ok: false, reason: "layout" };
      if ((st.mode & 0o002) !== 0) return { ok: false, reason: "not_private" };
      if (!ch.sealFound && (st.mode & 0o020) !== 0) return { ok: false, reason: "not_private" };
      if (st.isFile() && st.nlink > 1 && (st.mode & 0o020) !== 0) return { ok: false, reason: "not_private" };
      if (st.isDirectory()) stack.push(p);
    }
  }
  return { ok: true, root: realRoot, entries, ms: Math.max(0, now() - start) };
}

// --- layout, auth read rules and the helper service -----------------------------------------

export const KEY_TESTED_PI_VERSIONS = ["1.12.0"] as const;
const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";
const PI_PACKAGE_MAX = 128 * 1024;
const KEY_MARKER_MAX = 64 * 1024;
const BUILTIN_BASE: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
};
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const plainObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
/** [lc130-s4b] pi lets a model entry carry its own baseUrl, which wins over the provider's. */
const hasModelBaseUrl = (block: Record<string, unknown>): boolean => {
  const models = block.models;
  return Array.isArray(models) && models.some((m) => plainObj(m) && Object.hasOwn(m, "baseUrl"));
};

export interface ResolveKeyPiOpts {
  home: string;
  uid: number;
  env: NodeJS.ProcessEnv;
  fs?: KeyFs;
  refuse?: readonly string[];
  now?: () => number;
  maxEntries?: number;
  maxMs?: number;
}
export type ResolvedKeyPi =
  | { ok: true; root: string; pkgDir: string; entry: string; version: string; entries: number; ms: number }
  | { ok: false; reason: ProviderKeyReason };

async function readOwnedMeta(fs: KeyFs, path: string, uid: number, max: number): Promise<{ ok: true; text: string } | { ok: false; missing?: true }> {
  const rr = await fs.readFileNoFollow(path, max);
  if (!rr.ok) return { ok: false, ...(rr.reason === "missing" ? { missing: true as const } : {}) };
  // [lc130-s4b note] q1 trusts root as well as us: a system-wide npm install can have a root-owned package.json.
  if ((rr.uid !== uid && rr.uid !== 0) || (rr.mode & 0o002) !== 0) return { ok: false };
  return { ok: true, text: rr.data.toString("utf8") };
}

async function packageCheck(fs: KeyFs, pkgDir: string, rootReal: string, expectedVersion: string, uid: number): Promise<{ ok: true } | { ok: false; reason: ProviderKeyReason }> {
  let realPkg: string;
  try { realPkg = await fs.realpath(pkgDir); } catch { return { ok: false, reason: "layout" }; }
  if (!inside(realPkg, rootReal)) return { ok: false, reason: "leaves_folder" };
  let st: KeyStat;
  try { st = await fs.lstat(realPkg); } catch { return { ok: false, reason: "layout" }; }
  if (!st.isDirectory()) return { ok: false, reason: "layout" };
  const pj = await readOwnedMeta(fs, join(realPkg, "package.json"), uid, PI_PACKAGE_MAX);
  if (!pj.ok) return { ok: false, reason: "layout" };
  let j: unknown;
  try { j = JSON.parse(pj.text); } catch { return { ok: false, reason: "layout" }; }
  if (!plainObj(j) || j.name !== PI_PACKAGE_NAME) return { ok: false, reason: "layout" };
  if (typeof j.version !== "string" || !VERSION_RE.test(j.version)) return { ok: false, reason: "version" };
  if (j.version !== expectedVersion) return { ok: false, reason: "version" };
  if (!(KEY_TESTED_PI_VERSIONS as readonly string[]).includes(j.version)) return { ok: false, reason: "version" };
  return { ok: true };
}

/** q1 rule 7-8 + M7: resolve the managed install by markers (or an npm package found by trustedExecutable). */
export async function resolveKeyPi(o: ResolveKeyPiOpts): Promise<ResolvedKeyPi> {
  const fs = o.fs ?? realKeyFs;
  const refuse = o.refuse ?? [];
  if (o.env.PI_CODING_AGENT_DIR !== undefined) return { ok: false, reason: "wrong_folder" };
  const agentDir = join(o.home, ".pi", "agent");
  const installDir = join(agentDir, "install");
  const rctx: ResolveCtx = { env: o.env, uid: o.uid, fs: fs as unknown as ResolveCtx["fs"], refuse };
  const managedMeta0 = await readOwnedMeta(fs, join(installDir, "managed-install.json"), o.uid, KEY_MARKER_MAX);
  const currentVer0 = await readOwnedMeta(fs, join(installDir, "current-version"), o.uid, KEY_MARKER_MAX);
  const anyManaged = !(managedMeta0 as { missing?: true }).missing || !(currentVer0 as { missing?: true }).missing;
  if (anyManaged) {
    if (!managedMeta0.ok || !currentVer0.ok) return { ok: false, reason: "layout" };
    // marker folder chain by q1 rules 2-4; re-read the markers AFTER the chain check
    let realInstall: string;
    try { realInstall = await fs.realpath(installDir); } catch { return { ok: false, reason: "layout" }; }
    const ch = await chainCheck(realInstall, { uid: o.uid, fs, refuse, now: o.now, maxEntries: o.maxEntries, maxMs: o.maxMs });
    if (!ch.ok) return { ok: false, reason: ch.reason };
    const managedMeta = await readOwnedMeta(fs, join(installDir, "managed-install.json"), o.uid, KEY_MARKER_MAX);
    const currentVer = await readOwnedMeta(fs, join(installDir, "current-version"), o.uid, KEY_MARKER_MAX);
    if (!managedMeta.ok || !currentVer.ok) return { ok: false, reason: "layout" };
    if (!(await trustedExecutable(join(agentDir, "bin", "pi"), rctx))) return { ok: false, reason: "layout" };
    try { JSON.parse(managedMeta.text); } catch { return { ok: false, reason: "layout" }; }
    const version = currentVer.text.split(/\r?\n/, 1)[0]!.trim();
    if (!VERSION_RE.test(version)) return { ok: false, reason: "version" };
    if (!(KEY_TESTED_PI_VERSIONS as readonly string[]).includes(version)) return { ok: false, reason: "version" };
    const rootGiven = join(realInstall, "releases", version);
    const sc = await sealedTreeCheck(rootGiven, { uid: o.uid, fs, refuse, now: o.now, maxEntries: o.maxEntries, maxMs: o.maxMs });
    if (!sc.ok) return { ok: false, reason: sc.reason };
    const root = sc.root;
    const pkgDir = join(root, "node_modules", "@earendil-works", "pi-coding-agent");
    const pc = await packageCheck(fs, pkgDir, root, version, o.uid);
    if (!pc.ok) return pc;
    let entry: string;
    try { entry = await fs.realpath(join(pkgDir, "dist", "index.js")); } catch { return { ok: false, reason: "layout" }; }
    if (!inside(entry, root)) return { ok: false, reason: "leaves_folder" };
    let est: KeyStat;
    try { est = await fs.lstat(entry); } catch { return { ok: false, reason: "layout" }; }
    if (!est.isFile()) return { ok: false, reason: "layout" };
    return { ok: true, root, pkgDir: await fs.realpath(pkgDir), entry, version, entries: sc.entries, ms: sc.ms };
  }
  // npm install: find pi with trustedExecutable on PATH, follow it to its package folder
  const entries = (o.env.PATH ?? "").split(":");
  const seenPkg = new Set<string>();
  for (const dir of entries) {
    if (dir === "" || !dir.startsWith("/")) continue;
    const cand = join(dir, "pi");
    const st = await fs.lstat(cand).catch(() => undefined);
    if (st === undefined) continue;
    if (!(await trustedExecutable(cand, rctx))) continue;
    let real: string;
    try { real = await fs.realpath(cand); } catch { continue; }
    // walk up from the real launcher to its package.json
    let cur = dirname(real);
    for (let i = 0; i < 8; i++) {
      const pj = await readOwnedMeta(fs, join(cur, "package.json"), o.uid, PI_PACKAGE_MAX);
      if (pj.ok) {
        try {
          const j = JSON.parse(pj.text) as unknown;
          if (plainObj(j) && j.name === PI_PACKAGE_NAME) {
            if (seenPkg.has(cur)) break;
            seenPkg.add(cur);
            if (typeof j.version !== "string" || !VERSION_RE.test(j.version) || !(KEY_TESTED_PI_VERSIONS as readonly string[]).includes(j.version)) return { ok: false, reason: "version" };
            const pkgDir = cur;
            // package folder if it holds its own node_modules with pi-ai, else the node_modules folder around it
            let ownAi = false;
            try { ownAi = (await fs.lstat(join(pkgDir, "node_modules", "@earendil-works", "pi-ai"))).isDirectory(); } catch { ownAi = false; }
            let rootGiven = pkgDir;
            if (!ownAi) {
              let p = dirname(pkgDir); let found = "";
              for (let k = 0; k < 8 && p !== "/" && p !== ""; k++) { if (p.endsWith("/node_modules") || p === "node_modules") { found = p; break; } p = dirname(p); }
              if (found === "") return { ok: false, reason: "layout" };
              rootGiven = found;
            }
            const sc = await sealedTreeCheck(rootGiven, { uid: o.uid, fs, refuse, now: o.now, maxEntries: o.maxEntries, maxMs: o.maxMs });
            if (!sc.ok) return { ok: false, reason: sc.reason };
            const pc = await packageCheck(fs, pkgDir, sc.root, j.version, o.uid);
            if (!pc.ok) return pc;
            let entry: string;
            try { entry = await fs.realpath(join(pkgDir, "dist", "index.js")); } catch { return { ok: false, reason: "layout" }; }
            if (!inside(entry, sc.root)) return { ok: false, reason: "leaves_folder" };
            const est = await fs.lstat(entry).catch(() => undefined);
            if (est === undefined || !est.isFile()) return { ok: false, reason: "layout" };
            return { ok: true, root: sc.root, pkgDir: await fs.realpath(pkgDir), entry, version: j.version, entries: sc.entries, ms: sc.ms };
          }
        } catch { /* not this package */ }
      }
      const up = dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return { ok: false, reason: "layout" };
}

export interface AuthInspectCtx { uid: number; fs?: KeyFs; retryMs?: number; sleep?: (ms: number) => Promise<void> }
export type AuthInspect =
  | { ok: true; entries: Record<string, { kind: "key" | "subscription"; key?: string }> }
  | { ok: false; reason: "auth_broken" | "auth_open" | "auth_unsafe" };

async function authFolderOk(authFile: string, ctx: AuthInspectCtx): Promise<boolean> {
  const fs = ctx.fs ?? realKeyFs;
  let p = dirname(authFile);
  for (let i = 0; i < 64; i++) {
    try {
      const st = await fs.lstat(p);
      if (!st.isDirectory()) return false;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false;
      const up = dirname(p);
      if (up === p) return false;
      p = up;
    }
  }
  let real: string;
  try { real = await fs.realpath(p); } catch { return false; }
  const ch = await chainCheck(real, { uid: ctx.uid, fs });
  return ch.ok;
}

/** q1 auth table: parent chain, file type/owner/nlink/mode, retries for empty/broken, strict object shape. */
export async function inspectAuth(authFile: string, ctx: AuthInspectCtx, o: { allowOpen?: boolean } = {}): Promise<AuthInspect> {
  const fs = ctx.fs ?? realKeyFs;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!(await authFolderOk(authFile, ctx))) return { ok: false, reason: "auth_unsafe" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const rr = await fs.readFileNoFollow(authFile, AUTH_FILE_MAX);
    if (!rr.ok) {
      if (rr.reason === "missing") return { ok: true, entries: {} };
      return { ok: false, reason: "auth_unsafe" };
    }
    if (rr.uid !== ctx.uid || rr.nlink > 1) return { ok: false, reason: "auth_unsafe" };
    if (!o.allowOpen && (rr.mode & 0o077) !== 0) return { ok: false, reason: "auth_open" };
    const parsed = parseAuthText(rr.data.toString("utf8"));
    if (parsed.ok && !parsed.empty) return { ok: true, entries: parsed.entries };
    if (attempt < 2) { await sleep(ctx.retryMs ?? 100); continue; }
    if (parsed.ok) return { ok: true, entries: {} };
    return { ok: false, reason: "auth_broken" };
  }
  return { ok: false, reason: "auth_broken" };
}

export interface KeyLoginDeps {
  home: string;
  configDir: string;
  uid?: number;
  env?: NodeJS.ProcessEnv;
  refuse?: readonly string[];
  fs?: KeyFs;
  now?: () => number;
  maxEntries?: number;
  maxMs?: number;
  helperTimeoutMs?: number;
  authRetryMs?: number;
  sleep?: (ms: number) => Promise<void>;
  registry?: ProviderRegistry;
  /** [lc130-b3] asks pi for a fresh model list after a saved key, before the answer. */
  models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<unknown> };
  /** [lc130-b3] drops the provider's old reply/tools test marks after a saved key. */
  clearMarks?: (provider: string) => void;
  keyhelperPath?: string;
  timeoutSpawnFail?: boolean;
}
export type HelperWord = "ok" | "bad_key" | "exists" | "changed" | "unknown_provider" | "locked" | "more_prompts" | "auth_broken" | "auth_open" | "auth_unsafe" | "unsure" | "failed";
export interface KeyLoginService {
  state(provider?: string): Promise<ProviderKeyStateAnswer>;
  save(input: { provider: string; key: string; replace?: ProviderKeyExisting }): Promise<{ ok: true } | { ok: false; reason: ProviderKeyReason; existing?: ProviderKeyExisting }>;
  logout(provider: string): Promise<{ ok: true } | { ok: false; reason: ProviderKeyReason }>;
  keyLeft(provider: string): Promise<boolean>;
  addressClass(provider: string): Promise<string>;
}

const HELPER_WORDS: readonly HelperWord[] = [
  "ok", "bad_key", "exists", "changed", "unknown_provider", "locked", "more_prompts", "auth_broken", "auth_open", "auth_unsafe", "unsure", "failed",
];

function completeWord(raw: Buffer): HelperWord | undefined {
  const w = raw.toString("utf8").trim();
  return (HELPER_WORDS as readonly string[]).includes(w) ? (w as HelperWord) : undefined;
}

export function createKeyLogin(o: KeyLoginDeps): KeyLoginService {
  const fs = o.fs ?? realKeyFs;
  const uid = o.uid ?? process.getuid?.() ?? -1;
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const refuse = o.refuse ?? [];
  const registry = o.registry ?? createProviderRegistry({ configDir: o.configDir });
  const authFile = authPath(o.home);
  const modelsFile = join(o.home, ".pi", "agent", "models.json");
  const helperPath = o.keyhelperPath ?? fileURLToPath(new URL("./keyhelper.ts", import.meta.url));

  const authCtx = (): AuthInspectCtx => ({ uid, fs, retryMs: o.authRetryMs ?? 100, ...(o.sleep ? { sleep: o.sleep } : {}) });
  const trustCtx = (): SealedCtx => ({ uid, fs, refuse, now, ...(o.maxEntries !== undefined ? { maxEntries: o.maxEntries } : {}), ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}) });

  async function providerCheck(provider: string): Promise<{ ok: true; record?: EndpointRecord; address: string } | { ok: false; reason: ProviderKeyReason }> {
    const builtin = (PROVIDER_KEY_PROVIDERS as readonly string[]).includes(provider);
    let rec: EndpointRecord | undefined;
    if (!builtin) {
      if (!ENDPOINT_ID_RE.test(provider)) return { ok: false, reason: "unknown_provider" };
      let rd;
      try { rd = registry.read(); } catch { return { ok: false, reason: "failed" }; }
      if (!rd.ok) return { ok: false, reason: "failed" };
      rec = rd.record.endpoints[provider];
      if (rec === undefined) return { ok: false, reason: "unknown_provider" };
    }
    const snap = readModelsSnapshot(o.home, uid);
    // [lc130-s4c] a broken, unsafe or unreadable models.json is not an unknown pi layout.
    if (snap.obstacle !== undefined && snap.commentsParsed !== true) return { ok: false, reason: "models_json" };
    const block = snap.providers[provider];
    if (builtin) {
      if (plainObj(block)) {
        if (Object.hasOwn(block, "baseUrl")) {
          const base = block.baseUrl;
          if (typeof base !== "string" || base.replace(/\/+$/, "") !== BUILTIN_BASE[provider]!.replace(/\/+$/, "")) return { ok: false, reason: "moved" };
        }
        if (hasModelBaseUrl(block)) return { ok: false, reason: "moved" };
      }
      return { ok: true, address: "public" };
    }
    // [lc130-s4b] Relay's endpoint block must still point at the recorded address, and no model entry may move it.
    if (!plainObj(block) || typeof block.baseUrl !== "string" || block.baseUrl !== rec!.savedUrl || hasModelBaseUrl(block)) return { ok: false, reason: "moved" };
    return { ok: true, record: rec, address: rec!.address };
  }

  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  };

  async function runHelper(mode: "login" | "logout", provider: string, entry: string, replaceArg: string, key: string | undefined): Promise<HelperWord> {
    const tmp = mkdtempSync(join(tmpdir(), "relay-key-"));
    const storeFile = join(tmp, "models-store.json");
    const args = ["--max-old-space-size=256", helperPath, mode, provider, entry, authFile, modelsFile, storeFile, replaceArg];
    const cmd = process.platform === "linux" && (() => { try { return lstatSync("/usr/bin/prlimit").isFile(); } catch { return false; } })() ? "/usr/bin/prlimit" : process.execPath;
    const spawnArgs = cmd === "/usr/bin/prlimit" ? ["--core=0", "--", process.execPath, ...args] : args;
    const childEnv = { PATH: "/usr/bin:/bin", HOME: tmp, PI_OFFLINE: "1" };
    try {
      const word = await new Promise<HelperWord>((resolveWord) => {
        let done = false;
        const finish = (w: HelperWord) => { if (!done) { done = true; resolveWord(w); } };
        let child;
        try {
          child = spawn(cmd, spawnArgs, { cwd: tmp, env: childEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
        } catch { finish("failed"); return; }
        const chunks: Buffer[] = [];
        let total = 0;
        const timer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch { /* gone */ }
          finish(completeWord(Buffer.concat(chunks)) ?? "unsure");
        }, o.helperTimeoutMs ?? 30_000);
        child.stdout?.on("data", (d: Buffer) => {
          total += d.length;
          if (total > 64) { try { child.kill("SIGKILL"); } catch { /* gone */ } finish("unsure"); return; }
          chunks.push(d);
        });
        child.on("error", () => finish("failed"));
        child.on("close", () => {
          clearTimeout(timer);
          finish(completeWord(Buffer.concat(chunks)) ?? "unsure");
        });
        child.stdin?.on("error", () => { /* helper exited early */ });
        if (key !== undefined) child.stdin?.end(Buffer.from(key, "utf8"));
        else child.stdin?.end();
      });
      return word;
    } finally {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  // [lc130-s4b] GETs share one running pi-tree walk; save and logout keep their own fresh check.
  let stateWalk: Promise<ResolvedKeyPi> | undefined;
  const resolveForState = (): Promise<ResolvedKeyPi> => {
    if (stateWalk !== undefined) return stateWalk;
    const current = resolveKeyPi({ home: o.home, uid, env, fs, refuse, now, ...(o.maxEntries !== undefined ? { maxEntries: o.maxEntries } : {}), ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}) });
    let shared: Promise<ResolvedKeyPi>;
    shared = current.finally(() => { if (stateWalk === shared) stateWalk = undefined; });
    stateWalk = shared;
    return shared;
  };

  return {
    async state(provider?: string): Promise<ProviderKeyStateAnswer> {
      try {
        if (env.PI_CODING_AGENT_DIR !== undefined) return { available: false, reason: "wrong_folder" };
        const res = await resolveForState();
        if (!res.ok) return { available: false, reason: res.reason };
        if (provider !== undefined) {
          const pc = await providerCheck(provider);
          if (!pc.ok) return { available: false, reason: pc.reason };
        }
        const auth = await inspectAuth(authFile, authCtx());
        if (!auth.ok) return { available: false, reason: auth.reason };
        return { available: true };
      } catch {
        return { available: false, reason: "failed" };
      }
    },
    save(input) {
      return exclusive(async (): Promise<{ ok: true } | { ok: false; reason: ProviderKeyReason; existing?: ProviderKeyExisting }> => {
        try {
          if (typeof input.provider !== "string" || typeof input.key !== "string") return { ok: false, reason: "bad_request" };
          if (input.replace !== undefined && input.replace !== "key" && input.replace !== "subscription") return { ok: false, reason: "bad_request" };
          if (!isProviderKey(input.key)) return { ok: false, reason: "bad_key" };
          if (env.PI_CODING_AGENT_DIR !== undefined) return { ok: false, reason: "wrong_folder" };
          const res = await resolveKeyPi({ home: o.home, uid, env, fs, refuse, now, ...(o.maxEntries !== undefined ? { maxEntries: o.maxEntries } : {}), ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}) });
          if (!res.ok) return { ok: false, reason: res.reason };
          const pc = await providerCheck(input.provider);
          if (!pc.ok) return { ok: false, reason: pc.reason };
          const pre = await inspectAuth(authFile, authCtx());
          if (!pre.ok) return { ok: false, reason: pre.reason };
          const existing = pre.entries[input.provider];
          if (existing !== undefined && input.replace === undefined) return { ok: false, reason: "exists", existing: existing.kind };
          // [lc130-s4c] replace carries the login type the user was shown; the helper checks it again at the prompt.
          if (input.replace !== undefined && (existing === undefined || existing.kind !== input.replace)) {
            return { ok: false, reason: "changed", ...(existing !== undefined ? { existing: existing.kind } : {}) };
          }
          const word = await runHelper("login", input.provider, res.entry, input.replace ?? "none", input.key);
          const afterSave = async (): Promise<void> => {
            // [lc130-b3] old test marks belong to the old key; ask pi for a fresh list before answering.
            try { o.clearMarks?.(input.provider); } catch { /* marks stay; the key is saved */ }
            if (o.models !== undefined) {
              try { await o.models.get(false, 0); } catch { /* a probe failure never turns a saved key into an error */ }
            }
          };
          if (word === "ok") {
            if (pc.record !== undefined) {
              // [lc130-s4b] re-read after the wait and change only this entry, preserving concurrent changes.
              try {
                const latest = registry.read();
                if (latest.ok) {
                  const cur = latest.record.endpoints[input.provider];
                  if (cur !== undefined) {
                    const next = { ...latest.record, endpoints: { ...latest.record.endpoints, [input.provider]: { ...cur, keySavedAt: now() } } };
                    registry.write(next);
                  }
                }
              } catch { /* key is saved in pi; keySavedAt stays absent */ }
            }
            await afterSave();
            return { ok: true };
          }
          if (word === "unsure") {
            // [lc130-b4] the key may have been saved: refresh and drop the old marks as for ok.
            await afterSave();
            return { ok: false, reason: "unsure" };
          }
          if (word === "exists" || word === "changed") {
            const after = await inspectAuth(authFile, authCtx());
            return { ok: false, reason: word, ...(after.ok && after.entries[input.provider] !== undefined ? { existing: after.entries[input.provider]!.kind } : {}) };
          }
          return { ok: false, reason: word };
        } catch {
          return { ok: false, reason: "failed" };
        }
      });
    },
    logout(provider) {
      return exclusive(async (): Promise<{ ok: true } | { ok: false; reason: ProviderKeyReason }> => {
        try {
          if (typeof provider !== "string" || provider.length === 0) return { ok: false, reason: "bad_request" };
          if (env.PI_CODING_AGENT_DIR !== undefined) return { ok: false, reason: "wrong_folder" };
          const res = await resolveKeyPi({ home: o.home, uid, env, fs, refuse, now, ...(o.maxEntries !== undefined ? { maxEntries: o.maxEntries } : {}), ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}) });
          if (!res.ok) return { ok: false, reason: res.reason };
          const word = await runHelper("logout", provider, res.entry, "none", undefined);
          return word === "ok" ? { ok: true } : { ok: false, reason: word };
        } catch {
          return { ok: false, reason: "failed" };
        }
      });
    },
    async keyLeft(provider: string): Promise<boolean> {
      try {
        const a = await inspectAuth(authFile, authCtx(), { allowOpen: true });
        return a.ok && a.entries[provider] !== undefined;
      } catch { return false; }
    },
    async addressClass(provider: string): Promise<string> {
      try { const pc = await providerCheck(provider); return pc.ok ? pc.address : "unknown"; } catch { return "unknown"; }
    },
  };
}
