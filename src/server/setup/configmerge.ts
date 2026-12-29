// [lc41] T3: the ONE config write (spec section 8). All patches merge into a single
// object; the app's validateConfig + configWarnings run BEFORE any backup or write (an
// invalid key stops the run naming the key, nothing written, no backup); keys the wizard
// does not manage survive verbatim in their original order; arrays append-unique by
// JSON equality; `containers` deep-merges only the managed keys. The backup is
// `config.json.bak-<UTC stamp>` created O_EXCL 0600 (a same-second collision bumps the
// stamp so the name stays in the prune pattern), pruned to the newest 5 by the exact
// pattern `^config\.json\.bak-\d{8}T\d{6}Z$`; the write itself is temp + fsync + rename
// 0600 in the same directory. A dry run validates and reports, writes nothing.
import { join } from "node:path";
import { validateConfig, configWarnings } from "../config.ts";
import type { ConfigPatch, Ctx, SetupFs } from "./types.ts";

/** The keys the wizard writes (dotted for the containers sub-keys). */
export const MANAGED_KEYS: readonly string[] = [
  "port", "herdrBin", "cookieSecure", "host", "allowExternalBind", "allowedOrigins", "pushSubject",
  "sessionPath", "ollamaKeyFile", "claudeCredentialsFile", "radiusKeyFile", "teamSetupDir",
  "containers.enabled", "containers.roots", "containers.image", "containers.credentials.claudeCli", "containers.allow",
];

const jsonEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Read one dotted path from an object (containers.credentials.claudeCli). */
const getAt = (o: Record<string, unknown> | undefined, path: string): unknown => {
  let cur: unknown = o;
  for (const seg of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
};

/** Write one dotted path, creating the intermediate objects (key order kept). */
const setAt = (o: Record<string, unknown>, path: string, v: unknown): void => {
  const segs = path.split(".");
  let cur = o;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    if (typeof cur[seg] !== "object" || cur[seg] === null || Array.isArray(cur[seg])) cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[segs.at(-1)!] = v;
};

/** Delete one dotted path from an object (used by `unset`). */
const deleteAt = (o: Record<string, unknown>, path: string): void => {
  const segs = path.split(".");
  let cur: Record<string, unknown> = o;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    const nxt = cur[seg];
    if (typeof nxt !== "object" || nxt === null || Array.isArray(nxt)) return;
    cur = nxt as Record<string, unknown>;
  }
  delete cur[segs.at(-1)!];
};

/** The merged config: a deep clone of the current object (key order kept by JSON
 *  round-trip; the input is NEVER mutated - a refused merge must have no side effects),
 *  the patches applied in order. Only MANAGED_KEYS are touched; everything else
 *  survives verbatim. `unset` removes managed keys (and is applied after set/append). */
export function mergeConfig(current: Record<string, unknown>, patches: readonly ConfigPatch[]): Record<string, unknown> {
  const out = JSON.parse(JSON.stringify(current)) as Record<string, unknown>;
  for (const patch of patches) {
    // [secrev m11] what the user sees is what is written: a patch key outside
    // MANAGED_KEYS throws (nothing is silently dropped)
    for (const key of [...Object.keys(patch.set ?? {}), ...Object.keys(patch.append ?? {}), ...(patch.unset ?? [])]) {
      if (!MANAGED_KEYS.includes(key)) throw new Error(`config merge: the key "${key}" is not managed by the wizard`);
    }
    for (const [key, value] of Object.entries(patch.set ?? {})) setAt(out, key, value);
    for (const [key, add] of Object.entries(patch.append ?? {})) {
      const existing = getAt(out, key) ?? [];
      if (!Array.isArray(existing)) {
        setAt(out, key, [...add]);
        continue;
      }
      const fresh = add.filter((x) => !existing.some((y) => jsonEq(x, y))); // append-unique by JSON equality
      if (fresh.length > 0) setAt(out, key, [...existing, ...fresh]);
    }
    for (const key of patch.unset ?? []) deleteAt(out, key);
  }
  return out;
}

/** The managed keys whose value differs between the two objects. */
export function changedManaged(current: Record<string, unknown>, merged: Record<string, unknown>): string[] {
  return MANAGED_KEYS.filter((k) => !jsonEq(getAt(current, k), getAt(merged, k)));
}

export type ApplyConfigResult =
  | { ok: true; backup?: string; warnings: string[]; written: boolean; changed: string[] }
  | { ok: false; why: "invalid" | "io"; message: string };

const BAK_RE = /^config\.json\.bak-(\d{8}T\d{6})Z$/;
const stampOf = (ms: number): string => {
  const d = new Date(ms);
  const p = (n: number, w = 2): string => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
};

/** `text` as `config.json.bak-<UTC stamp>` (O_EXCL, 0600), then pruned to the newest 5.
 *  Returns the name; undefined = it could not be written. */
export async function backupConfig(ctx: Pick<Ctx, "fs" | "now" | "configDir">, text: string): Promise<string | undefined> {
  const fs: SetupFs = ctx.fs;
  let backup: string | undefined;
  let at = ctx.now();
  for (let i = 0; i < 5 && backup === undefined; i++) {
    const name = `config.json.bak-${stampOf(at)}Z`;
    const path = join(ctx.configDir, name);
    try {
      await fs.writeNew(path, text, 0o600);
      await fs.fsyncPath(path); // the original is replaced next
      backup = name;
    } catch (err) {
      if ((err as { code?: string }).code !== "EEXIST") {
        await fs.unlink(path).catch(() => {}); // a partial copy must not count among the 5
        return undefined;
      }
      at += 1_000; // a same-second collision bumps the stamp: the name stays in the prune pattern
    }
  }
  if (backup === undefined) return undefined;
  // prune to the newest 5 (only the exact stamp pattern; nothing else is ever touched).
  // [secrev m10] the backup JUST WRITTEN is never deleted - a future-stamped file in the
  // directory must not win over the fresh one.
  try {
    const names = await fs.readdir(ctx.configDir);
    const baks = names.filter((n) => BAK_RE.test(n)).sort(); // the stamp sorts chronologically
    const doomed = baks.filter((n) => n !== backup).slice(0, Math.max(0, baks.length - 5));
    for (const n of doomed) await fs.unlink(join(ctx.configDir, n)).catch(() => {});
  } catch { /* a listing failure never blocks the write */ }
  return backup;
}

/** The single validated write. `invalid` = the app validator refused the merged object:
 *  nothing written, no backup, the message is the validator's own text (it names the
 *  key). `io` = a disk failure after the backup: the config itself is unchanged. */
export async function applyConfig(ctx: Pick<Ctx, "fs" | "now" | "configDir" | "home" | "runner">, patches: readonly ConfigPatch[], o: { dryRun: boolean }): Promise<ApplyConfigResult> {
  const fs: SetupFs = ctx.fs;
  const path = join(ctx.configDir, "config.json");
  // [secrev m12] the read is fd-based (O_NOFOLLOW|O_NONBLOCK + fstat: regular, ours,
  // size cap): a FIFO swapped in refuses instead of hanging, a symlink REFUSES (the
  // rename below must never silently replace a symlinked config with a regular file)
  let current: Record<string, unknown> = {};
  let existed = false;
  const rd = await fs.fdRead(path, { uid: process.getuid?.() ?? 0, max: 1024 * 1024 }).catch(() => undefined);
  if (rd !== undefined && rd.ok) {
    existed = true;
    try {
      const parsed = JSON.parse(rd.text) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "invalid", message: "config.json is not a JSON object" };
      current = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, why: "invalid", message: "config.json is not valid JSON" };
    }
  } else if (rd !== undefined && !rd.ok && rd.why === "symlink") {
    return { ok: false, why: "invalid", message: "config.json is a symlink - refusing to replace it; remove the symlink and re-run" };
  } else if (rd !== undefined && !rd.ok && rd.why !== "missing") {
    return { ok: false, why: "invalid", message: `config.json cannot be read safely (${rd.why})` };
  }
  const merged = mergeConfig(current, patches);
  let cfg;
  try {
    cfg = validateConfig(merged, ctx.home);
  } catch (err) {
    return { ok: false, why: "invalid", message: (err as Error).message };
  }
  const warnings = configWarnings(cfg);
  const changed = changedManaged(current, merged);
  if (changed.length === 0) return { ok: true, warnings, written: false, changed };
  if (o.dryRun) return { ok: true, warnings, written: false, changed };
  // the backup: the CURRENT config, O_EXCL 0600
  let backup: string | undefined;
  if (existed) {
    backup = await backupConfig(ctx, JSON.stringify(current, null, 2) + "\n");
    if (backup === undefined) return { ok: false, why: "io", message: "the backup could not be written" };
  }
  // the atomic write: temp in the SAME dir, fsync, rename, 0600
  const temp = join(ctx.configDir, `.config.json.new-${stampOf(ctx.now())}`);
  const out = JSON.stringify(merged, null, 2) + "\n";
  try {
    await fs.writeNew(temp, out, 0o600);
    await fs.fsyncPath(temp);
    await fs.rename(temp, path);
  } catch (err) {
    await fs.unlink(temp).catch(() => {}); // never a partial file
    void err;
    return { ok: false, why: "io", message: "config.json could not be written" };
  }
  return { ok: true, ...(backup !== undefined ? { backup } : {}), warnings, written: true, changed };
}
