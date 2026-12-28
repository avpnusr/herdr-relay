// [lc41] T1: the trusted binary resolver (decision 3). ONE rule, used by the wizard and
// (re-implemented in bash, pinned by the same table) by the door: the directory that
// holds the binary is owned by root or our uid with no group/world write bit (NO sticky
// exception - the teamtrust chainOk/entryOk rule, reimplemented: they are private); every
// ANCESTOR is owned by root or our uid and not group/world writable, except a ROOT-owned
// ancestor with the sticky bit; PATH entries must be absolute (an empty or relative entry
// poisons the whole lookup once it precedes the hit); a candidate under a refused
// directory (containers.roots, a mode-file dir, the data dir, ...) never runs. A symlinked
// binary is accepted when its REALPATH passes the same rule; both paths are returned.
// [T1-FIX] SYMLINKED ANCESTOR DIRECTORIES are canonicalised first (realpath of the
// binary's dir): the chain rule runs on the REAL chain, so an nvm-style
// ~/.local/share/pi-node/current/bin works while a symlink into a writable or refused
// dir is still caught - the refused list is checked on BOTH the PATH-entry form and the
// real path.
import { dirname, resolve } from "node:path";
import type { SetupFs, SetupStat } from "./types.ts";

export type ResolveVerdict =
  | { ok: true; path: string; real: string }
  | { ok: false; reason: "not_found" | "relative_path_entry" | "writable_dir" | "foreign_owner" | "forbidden_dir" | "not_executable" };

export interface ResolveCtx {
  env: NodeJS.ProcessEnv;
  uid: number;
  fs: Pick<SetupFs, "lstat" | "realpath" | "readlink">;
  refuse: readonly string[];
}

/** Path-boundary containment: `dir` is `base` or lies under it (never a string prefix). */
const inside = (dir: string, base: string): boolean => dir === base || dir.startsWith(`${base}/`);

/** root or our uid: the only trusted owners. */
const ownedOk = (st: { uid: number }, uid: number): boolean => st.uid === 0 || st.uid === uid;

/** The g/w write bits. */
const loose = (st: { mode: number }): boolean => (st.mode & 0o022) !== 0;

/** One directory of the chain: the binary's own dir has NO sticky exception; an ancestor
 *  may be sticky, but only when root-owned (a sticky uid-owned dir is still writable by
 *  the group, so someone can plant a binary under it). */
const dirOk = (st: SetupStat, uid: number, isAncestor: boolean): "foreign_owner" | "writable_dir" | undefined => {
  if (!ownedOk(st, uid)) return "foreign_owner";
  if (loose(st)) {
    const sticky = (st.mode & 0o1000) !== 0;
    if (isAncestor && sticky && st.uid === 0) return undefined; // the /tmp exception, root-owned only
    return "writable_dir";
  }
  return undefined;
};

export async function resolveBinary(name: string, ctx: ResolveCtx): Promise<ResolveVerdict> {
  const entries = (ctx.env.PATH ?? "").split(":");
  let sawBadEntry = false;
  for (const entry of entries) {
    if (entry === "" || !entry.startsWith("/")) {
      sawBadEntry = true; // a relative/empty entry makes the WHOLE lookup refuse once it precedes the hit
      continue;
    }
    const cand = `${entry.replace(/\/+$/, "")}/${name}`;
    const first = await ctx.fs.lstat(cand).catch(() => undefined);
    if (first === undefined) continue; // not here: keep looking
    if (sawBadEntry) return { ok: false, reason: "relative_path_entry" }; // the bad entry PRECEDED the hit
    // [T1-FIX] the candidate is canonicalised ALWAYS (a leaf symlink AND symlinked
    // ancestors both resolve here); the trust rule runs on the REALPATH only, and both
    // the hit path and the real path are returned. A dangling anything is not_found.
    const real = await ctx.fs.realpath(cand).catch(() => undefined);
    if (real === undefined) return { ok: false, reason: "not_found" };
    const st = await ctx.fs.lstat(real).catch(() => undefined);
    if (st === undefined) return { ok: false, reason: "not_found" };
    if (!st.isFile()) return { ok: false, reason: "not_found" }; // not a regular file = nothing usable
    if ((st.mode & 0o111) === 0) return { ok: false, reason: "not_executable" };
    // [T1-FIX] the ANCESTORS may be symlinks (nvm-style `current` -> a versioned dir):
    // canonicalise the binary's directory ONCE and run the chain rule on the REAL chain
    // (the owner/mode of every real ancestor) - a symlink is never trusted by itself.
    // A dangling ancestor (realpath refuses) is not_found.
    const entryDir = dirname(cand);
    const realDir = await ctx.fs.realpath(dirname(real)).catch(() => undefined);
    if (realDir === undefined) return { ok: false, reason: "not_found" };
    // the refused directories: checked on BOTH the PATH-entry form and the real path
    for (const r of ctx.refuse) if (inside(entryDir, r) || inside(realDir, r)) return { ok: false, reason: "forbidden_dir" };
    // the chain: the binary's own real dir first (no sticky exception), then every real ancestor
    let p = realDir;
    let isAncestor = false;
    for (;;) {
      const dst = await ctx.fs.lstat(p).catch(() => undefined);
      if (dst === undefined) return { ok: false, reason: "not_found" }; // the chain must be readable
      if (!dst.isDirectory()) return { ok: false, reason: "not_found" };
      const bad = dirOk(dst, ctx.uid, isAncestor);
      if (bad !== undefined) return { ok: false, reason: bad };
      if (p === "/") break;
      p = dirname(p);
      isAncestor = true;
    }
    // [secrev M3] the PATH-ENTRY FORM is walked too (the caller may exec through it, and
    // its shape is what gets baked into units/config): real dir components by the dir
    // rule (root-owned sticky ancestors ok), SYMLINK components by OWNER ONLY (root or
    // uid - the link's own lstat), and the directory HOLDING a symlink passes the dir rule
    // itself, so a foreign-owned or group-writable PATH dir with node -> /usr/bin/node
    // never runs. Only when this walk passes is the entry form trusted at all.
    let cur = "";
    for (const seg of entryDir.split("/").filter((x) => x !== "")) {
      cur = `${cur}/${seg}`;
      const st = await ctx.fs.lstat(cur).catch(() => undefined);
      if (st === undefined) return { ok: false, reason: "not_found" };
      if (st.isSymbolicLink()) {
        if (!ownedOk(st, ctx.uid)) return { ok: false, reason: "foreign_owner" }; // a symlink: owner only
        continue;
      }
      if (!st.isDirectory()) return { ok: false, reason: "not_found" };
      const bad2 = dirOk(st, ctx.uid, cur !== entryDir); // the leaf dir gets no sticky exception
      if (bad2 !== undefined) return { ok: false, reason: bad2 };
    }
    return { ok: true, path: cand, real };
  }
  return { ok: false, reason: "not_found" };
}

/** [w99197bf0-sec-r P1-3] A trusted executable file or symlink: the REAL file is a
 *  regular executable, and both its entry folder and its real folder chain pass the
 *  resolver rule (owner, modes, refused dirs). Follows resolveBinary's rule: npm's
 *  ~/.local/bin/pi symlink is accepted, a link into a writable/refused folder is not. */
export async function trustedExecutable(path: string, ctx: ResolveCtx): Promise<boolean> {
  if (!path.startsWith("/")) return false;
  // [r2 sec4] follow every symlink one step at a time and check each folder on the way:
  // realpath alone skips a writable folder that only appears as a link target
  let cur = path;
  const seen = new Set<string>();
  for (let hops = 0; hops < 40; hops++) {
    if (seen.has(cur)) return false;
    seen.add(cur);
    const dir = dirname(cur);
    if (!(await dirTrusted(dir, ctx))) return false;
    const st = await ctx.fs.lstat(cur).catch(() => undefined);
    if (st === undefined) return false;
    if (st.isSymbolicLink()) {
      if (!ownedOk(st, ctx.uid)) return false;
      const target = await ctx.fs.readlink?.(cur).catch(() => undefined);
      if (typeof target !== "string" || target === "") return false;
      cur = resolve(dir, target);
      continue;
    }
    if (!st.isFile() || (st.mode & 0o111) === 0) return false;
    return true;
  }
  return false;
}

/** [secrev M5] Is ONE PATH-entry directory trusted enough to appear in a child's PATH?
 *  Both forms must pass: the entry form (the M3 component walk) and the real chain, and
 *  the dir must lie under no refused entry. Throws nothing: false = drop the entry. */
export async function dirTrusted(dir: string, ctx: ResolveCtx): Promise<boolean> {
  if (dir === "" || !dir.startsWith("/")) return false;
  const real = await ctx.fs.realpath(dir).catch(() => undefined);
  if (real === undefined) return false;
  for (const r of ctx.refuse) if (inside(dir, r) || inside(real, r)) return false;
  // the real chain
  let p = real;
  let isAncestor = false;
  for (;;) {
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined || !st.isDirectory()) return false;
    if (dirOk(st, ctx.uid, isAncestor) !== undefined) return false;
    if (p === "/") break;
    p = dirname(p);
    isAncestor = true;
  }
  // the entry-form walk (symlink components: owner only)
  let cur = "";
  for (const seg of dir.split("/").filter((x) => x !== "")) {
    cur = `${cur}/${seg}`;
    const st = await ctx.fs.lstat(cur).catch(() => undefined);
    if (st === undefined) return false;
    if (st.isSymbolicLink()) {
      if (!ownedOk(st, ctx.uid)) return false;
      continue;
    }
    if (!st.isDirectory()) return false;
    if (dirOk(st, ctx.uid, cur !== dir) !== undefined) return false;
  }
  return true;
}

/** [secrev M5] The child PATH, computed ONCE: the absolute entries whose dir passes the
 *  rule (both forms, no refused dir), plus the real node's dir - never the user's PATH
 *  verbatim. */
export async function trustedPath(ctx: ResolveCtx & { nodeReal?: string }): Promise<string> {
  const out: string[] = [];
  for (const entry of (ctx.env.PATH ?? "").split(":")) {
    if (entry === "" || !entry.startsWith("/")) continue;
    if (await dirTrusted(entry, ctx)) {
      const clean = entry.replace(/\/+$/, "");
      if (!out.includes(clean)) out.push(clean);
    }
  }
  if (ctx.nodeReal !== undefined) {
    const nd = dirname(ctx.nodeReal);
    if (!out.includes(nd)) out.push(nd);
  }
  return out.join(":");
}
