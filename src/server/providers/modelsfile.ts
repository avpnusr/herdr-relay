// [lc130-p2a] Safe writer for pi's models.json (M13/M14/M15): reads without following symlinks,
// requires a private 0600 regular file, refuses comments/invalid JSON/symlink/looser mode,
// writes only Relay's own provider block in an atomic 0600 rename, keeps every other provider's
// bytes intact, and rolls back from memory until verification succeeds (no temporary copy of keys).
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { EndpointForm } from "../../shared/providers.ts";
import type { EndpointObstacle } from "../../shared/providers.ts";
import { ENDPOINT_CONTEXT_MAX, ENDPOINT_CONTEXT_MIN } from "../../shared/providers.ts";
import { readPrivateBuffer, writePrivateFile } from "../privatefile.ts";

export const MODELS_FILE_MAX = 256 * 1024;
export const LOCAL_DUMMY_KEY = "relay-local";

export const modelsPath = (home: string): string => join(home, ".pi", "agent", "models.json");
const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

export interface ModelsSnapshot {
  path: string;
  exists: boolean;
  raw: string;
  providers: Record<string, unknown>;
  baseHash: string;
  obstacle?: EndpointObstacle;
  /** [lc130-p2d] true when a comment-laden file's JSON parsed cleanly (still an obstacle for rewrites). */
  commentsParsed?: true;
}

/** Comments outside strings (pi accepts them; a rewrite would delete them). */
const hasComments = (s: string): boolean => {
  let inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!, n = s[i + 1];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === "/" && (n === "/" || n === "*")) return true;
  }
  return false;
};
const stripComments = (s: string): string => {
  let out = "", inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!, n = s[i + 1];
    if (inStr) { out += c; if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === "/" && n === "/") { i++; while (i + 1 < s.length && s[i + 1] !== "\n" && s[i + 1] !== "\r") i++; continue; }
    if (c === "/" && n === "*") { i++; while (i + 1 < s.length && !(s[i + 1] === "*" && s[i + 2] === "/")) i++; i += 2; continue; }
    out += c;
  }
  return out;
};

const parentObstacle = (home: string, uid: number | undefined): EndpointObstacle | "missing" | undefined => {
  for (const p of [join(home, ".pi"), join(home, ".pi", "agent")]) {
    let st;
    try { st = lstatSync(p); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return "invalid";
    }
    if (st.isSymbolicLink()) return "symlink";
    if (!st.isDirectory()) return "invalid";
    if (uid !== undefined && st.uid !== uid) return "mode";
  }
  return undefined;
};

/** Read models.json safely. Missing is normal; every unsafe or unparseable state becomes an obstacle. */
export function readModelsSnapshot(home: string, uid: number | undefined = process.getuid?.()): ModelsSnapshot {
  const path = modelsPath(home);
  const base: ModelsSnapshot = { path, exists: false, raw: "", providers: {}, baseHash: "missing" };
  const po = parentObstacle(home, uid);
  if (po === "symlink" || po === "invalid" || po === "mode") return { ...base, exists: true, baseHash: "unsafe", obstacle: po };
  let st;
  try { st = lstatSync(path); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return base;
    return { ...base, exists: true, baseHash: "unsafe", obstacle: "invalid" };
  }
  if (st.isSymbolicLink()) return { ...base, exists: true, baseHash: "unsafe", obstacle: "symlink" };
  if (!st.isFile()) return { ...base, exists: true, baseHash: "unsafe", obstacle: "invalid" };
  if (st.uid !== undefined && uid !== undefined && st.uid !== uid) return { ...base, exists: true, baseHash: "unsafe", obstacle: "mode" };
  if ((st.mode & 0o777) !== 0o600) return { ...base, exists: true, baseHash: "unsafe", obstacle: "mode" };
  if (st.size > MODELS_FILE_MAX) return { ...base, exists: true, baseHash: "unsafe", obstacle: "invalid" };
  const rd = readPrivateBuffer(path, MODELS_FILE_MAX, { requireUid: uid, requireMode: 0o600 });
  if (!rd.ok) {
    const why: EndpointObstacle = rd.reason === "wrong mode" || rd.reason === "foreign owner" ? "mode" : rd.reason === "not a regular file" ? "symlink" : "invalid";
    return { ...base, exists: true, baseHash: "unsafe", obstacle: why };
  }
  const raw = rd.data.toString("utf8");
  const baseHash = sha256(rd.data);
  const comments = hasComments(raw);
  if (comments) {
    let providers: Record<string, unknown> = {};
    let commentsParsed: true | undefined;
    try {
      const j: unknown = JSON.parse(stripComments(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw));
      if (plain(j) && (!Object.hasOwn(j, "providers") || plain(j.providers))) {
        commentsParsed = true;
        if (plain(j.providers)) providers = j.providers;
      }
    } catch { /* copy/paste block only */ }
    return { path, exists: true, raw, providers, baseHash, obstacle: "comments", ...(commentsParsed === true ? { commentsParsed } : {}) };
  }
  let j: unknown;
  try { j = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); } catch {
    return { path, exists: true, raw, providers: {}, baseHash, obstacle: "invalid" };
  }
  if (!plain(j)) return { path, exists: true, raw, providers: {}, baseHash, obstacle: "invalid" };
  if (Object.hasOwn(j, "providers") && !plain(j.providers)) return { path, exists: true, raw, providers: {}, baseHash, obstacle: "invalid" };
  const providers = plain(j.providers) ? j.providers : {};
  return { path, exists: true, raw, providers, baseHash };
}

const BLOCK_KEYS = ["name", "baseUrl", "api", "apiKey", "models"] as const;
const MODEL_KEYS = ["id", "name", "contextWindow"] as const;
const onlyBlockKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const freshModel = (o: { model: string; contextWindow: number }): Record<string, unknown> => ({ id: o.model, name: o.model, contextWindow: o.contextWindow });

/** P1-1: keep the user's other models in our block, update only the same id; refuse unknown block/model fields. */
const mergeExistingBlock = (existing: unknown, o: { label: string; model: string; contextWindow: number; savedUrl: string; needsKey: boolean }): Record<string, unknown> | undefined => {
  if (!plain(existing) || !onlyBlockKeys(existing, BLOCK_KEYS)) return undefined;
  if (Object.hasOwn(existing, "apiKey") && existing.apiKey !== LOCAL_DUMMY_KEY) return undefined;
  if (!Array.isArray(existing.models)) return undefined;
  const models: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const raw of existing.models) {
    if (!plain(raw) || !onlyBlockKeys(raw, MODEL_KEYS)) return undefined;
    if (typeof raw.id !== "string" || raw.id.length === 0 || typeof raw.name !== "string" || raw.name.length === 0) return undefined;
    if (typeof raw.contextWindow !== "number" || !Number.isSafeInteger(raw.contextWindow) || raw.contextWindow < ENDPOINT_CONTEXT_MIN || raw.contextWindow > ENDPOINT_CONTEXT_MAX) return undefined;
    if (seen.has(raw.id)) return undefined;
    seen.add(raw.id);
    models.push({ id: raw.id, name: raw.name, contextWindow: raw.contextWindow });
  }
  const fresh = freshModel(o);
  const idx = models.findIndex((m) => m.id === o.model);
  if (idx >= 0) models[idx] = fresh; else models.push(fresh);
  return {
    name: o.label,
    baseUrl: o.savedUrl,
    api: "openai-completions",
    ...(o.needsKey ? {} : { apiKey: LOCAL_DUMMY_KEY }),
    models,
  };
};

export function providerBlockOf(o: { label: string; model: string; contextWindow: number; savedUrl: string; needsKey: boolean }): Record<string, unknown> {
  const values = [o.label, o.model, o.savedUrl, ...(o.needsKey ? [] : [LOCAL_DUMMY_KEY])];
  for (const v of values) if (v.startsWith("!") || v.includes("$")) throw new Error("unsafe");
  const cfg: Record<string, unknown> = {
    name: o.label,
    baseUrl: o.savedUrl,
    api: "openai-completions",
    ...(o.needsKey ? {} : { apiKey: LOCAL_DUMMY_KEY }),
    models: [freshModel(o)],
  };
  return cfg;
}

/** The provider entry as pasted inside `"providers": { ... }` (no outer braces), readable and valid. */
export function renderBlock(id: string, config: Record<string, unknown>): string {
  const inner = JSON.stringify({ [id]: config }, null, 2).slice(1, -1).trim();
  return inner.split("\n").map((line, i) => (i > 0 && line.startsWith("  ") ? line.slice(2) : line)).join("\n");
}

// --- a tiny JSON text scanner to insert or replace one provider property without touching others ---
interface Entry { key: string; start: number; valStart: number; valEnd: number }
interface ObjScan { end: number; entries: Entry[] }
const skipWs = (s: string, i: number): number => { while (i < s.length && /\s/.test(s[i]!)) i++; return i; };
const skipString = (s: string, i: number): number => {
  let esc = false;
  for (i++; i < s.length; i++) {
    const c = s[i]!;
    if (esc) esc = false;
    else if (c === "\\") esc = true;
    else if (c === '"') return i + 1;
  }
  return s.length;
};
const skipValue = (s: string, i: number): number | undefined => {
  i = skipWs(s, i);
  const c = s[i];
  if (c === undefined) return undefined;
  if (c === '"') return skipString(s, i);
  if (c === "{" || c === "[") {
    const close = c === "{" ? "}" : "]";
    let depth = 0;
    for (; i < s.length; i++) {
      const x = s[i]!;
      if (x === '"') { i = skipString(s, i) - 1; continue; }
      if (x === "{" || x === "[") depth++;
      else if (x === "}" || x === "]") { depth--; if (depth === 0) return i + 1; void close; }
    }
    return undefined;
  }
  while (i < s.length && !/[\s,}\]]/.test(s[i]!)) i++;
  return i;
};
const scanObject = (s: string, start: number): ObjScan | undefined => {
  start = skipWs(s, start);
  if (s[start] !== "{") return undefined;
  let i = start + 1;
  const entries: Entry[] = [];
  for (;;) {
    i = skipWs(s, i);
    if (s[i] === "}") return { end: i + 1, entries };
    if (s[i] !== '"') return undefined;
    const start = i;
    const keyEnd = skipString(s, i);
    let key: string;
    try { key = JSON.parse(s.slice(i, keyEnd)) as string; } catch { return undefined; }
    i = skipWs(s, keyEnd);
    if (s[i] !== ":") return undefined;
    const valStart = skipWs(s, i + 1);
    const valEnd = skipValue(s, valStart);
    if (valEnd === undefined) return undefined;
    entries.push({ key, start, valStart, valEnd });
    i = skipWs(s, valEnd);
    if (s[i] === ",") { i++; continue; }
    if (s[i] === "}") return { end: i + 1, entries };
    return undefined;
  }
};

const sortJson = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(sortJson).join(",")}]`;
  if (plain(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
};

/** Insert or replace our provider property, leaving every other byte of the existing file untouched. */
export function composeModelsText(snapshot: ModelsSnapshot, id: string, config: Record<string, unknown>): string | undefined {
  if (snapshot.obstacle !== undefined) return undefined;
  if (!snapshot.exists) return JSON.stringify({ providers: { [id]: config } }, null, 2) + "\n";
  const raw = snapshot.raw;
  const root = scanObject(raw, 0);
  if (root === undefined) return undefined;
  const provEntry = root.entries.find((e) => e.key === "providers");
  const compact = JSON.stringify(config);
  if (provEntry === undefined) {
    const pos = root.end - 1;
    const prefix = root.entries.length === 0 ? "" : ", ";
    return raw.slice(0, pos) + `${prefix}"providers": { ${JSON.stringify(id)}: ${compact} }` + raw.slice(pos);
  }
  const prov = scanObject(raw, provEntry.valStart);
  if (prov === undefined) return undefined;
  const ours = prov.entries.find((e) => e.key === id);
  if (ours !== undefined) {
    try {
      const existing: unknown = JSON.parse(raw.slice(ours.valStart, ours.valEnd));
      if (sortJson(existing) === sortJson(config)) return raw;
    } catch { return undefined; }
    return raw.slice(0, ours.valStart) + compact + raw.slice(ours.valEnd);
  }
  const pos = prov.end - 1;
  const prefix = prov.entries.length === 0 ? "" : ", ";
  return raw.slice(0, pos) + `${prefix}${JSON.stringify(id)}: ${compact}` + raw.slice(pos);
}

/** Remove one property of the top-level JSON object, keeping every other byte. */
export function removeTopLevelPropertyText(raw: string, key: string): string | undefined {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom === "" ? raw : raw.slice(1);
  try { const j: unknown = JSON.parse(body); if (!plain(j)) return undefined; } catch { return undefined; }
  const root = scanObject(body, 0);
  if (root === undefined) return undefined;
  if (root.entries.filter((e) => e.key === key).length > 1) return undefined;
  const idx = root.entries.findIndex((e) => e.key === key);
  if (idx < 0) return raw;
  const entries = root.entries;
  const entry = entries[idx]!;
  let next: string;
  if (entries.length === 1) next = body.slice(0, entry.start) + body.slice(entry.valEnd);
  else if (idx > 0) {
    const comma = skipWs(body, entries[idx - 1]!.valEnd);
    if (body[comma] !== ",") return undefined;
    next = body.slice(0, comma) + body.slice(entry.valEnd);
  } else next = body.slice(0, entry.start) + body.slice(entries[1]!.start);
  try { JSON.parse(next); } catch { return undefined; }
  return bom + next;
}

/** Remove our provider property, leaving every other byte of the file untouched. */
export function composeModelsRemoveText(snapshot: ModelsSnapshot, id: string): string | undefined {
  if (snapshot.obstacle !== undefined || !snapshot.exists) return undefined;
  const raw = snapshot.raw;
  const root = scanObject(raw, 0);
  if (root === undefined) return undefined;
  if (root.entries.filter((e) => e.key === "providers").length > 1) return undefined;
  const provEntry = root.entries.find((e) => e.key === "providers");
  if (provEntry === undefined) return raw;
  const prov = scanObject(raw, provEntry.valStart);
  if (prov === undefined) return undefined;
  if (prov.entries.filter((e) => e.key === id).length > 1) return undefined;
  const idx = prov.entries.findIndex((e) => e.key === id);
  if (idx < 0) return raw;
  const entry = prov.entries[idx]!;
  let next: string;
  if (prov.entries.length === 1) {
    next = raw.slice(0, entry.start) + raw.slice(entry.valEnd);
  } else if (idx > 0) {
    const comma = skipWs(raw, prov.entries[idx - 1]!.valEnd);
    if (raw[comma] !== ",") return undefined;
    next = raw.slice(0, comma) + raw.slice(entry.valEnd);
  } else {
    next = raw.slice(0, entry.start) + raw.slice(prov.entries[1]!.start);
  }
  try { JSON.parse(next); } catch { return undefined; }
  return next;
}

export interface ModelsPlan {
  snapshot: ModelsSnapshot;
  id: string;
  config: Record<string, unknown>;
  block: string;
  othersUnchanged: number;
  baseHash: string;
  obstacle?: EndpointObstacle;
  refused?: "fields";
  nextContent?: string;
  unchanged?: boolean;
}

export function planModels(o: { home: string; id: string; form: EndpointForm; savedUrl: string; uid?: number }): ModelsPlan {
  const snapshot = readModelsSnapshot(o.home, o.uid);
  const base = providerBlockOf({ label: o.form.label, model: o.form.model, contextWindow: o.form.contextWindow, savedUrl: o.savedUrl, needsKey: o.form.needsKey });
  const hasExisting = Object.hasOwn(snapshot.providers, o.id);
  const merged = hasExisting ? mergeExistingBlock(snapshot.providers[o.id], { label: o.form.label, model: o.form.model, contextWindow: o.form.contextWindow, savedUrl: o.savedUrl, needsKey: o.form.needsKey }) : base;
  const config = merged ?? base;
  const block = renderBlock(o.id, config);
  const othersUnchanged = Object.keys(snapshot.providers).filter((k) => k !== o.id).length;
  if (hasExisting && merged === undefined) return { snapshot, id: o.id, config: base, block: renderBlock(o.id, base), othersUnchanged, baseHash: snapshot.baseHash, refused: "fields" };
  if (snapshot.obstacle !== undefined) return { snapshot, id: o.id, config, block, othersUnchanged, baseHash: snapshot.baseHash, obstacle: snapshot.obstacle };
  const nextContent = composeModelsText(snapshot, o.id, config);
  if (nextContent === undefined) return { snapshot, id: o.id, config, block, othersUnchanged, baseHash: snapshot.baseHash, obstacle: "invalid" };
  return { snapshot, id: o.id, config, block, othersUnchanged, baseHash: snapshot.baseHash, nextContent, ...(snapshot.exists && nextContent === snapshot.raw ? { unchanged: true as const } : {}) };
}

export interface ModelsRemovePlan {
  snapshot: ModelsSnapshot;
  id: string;
  exists: boolean;
  baseHash: string;
  obstacle?: EndpointObstacle;
  nextContent?: string;
  unchanged?: boolean;
}

export function planModelsRemove(o: { home: string; id: string; uid?: number }): ModelsRemovePlan {
  const snapshot = readModelsSnapshot(o.home, o.uid);
  const exists = Object.hasOwn(snapshot.providers, o.id);
  if (snapshot.obstacle === "comments" && snapshot.commentsParsed === true && !exists) {
    return { snapshot, id: o.id, exists: false, baseHash: snapshot.baseHash, unchanged: true };
  }
  if (snapshot.obstacle !== undefined) return { snapshot, id: o.id, exists, baseHash: snapshot.baseHash, obstacle: snapshot.obstacle };
  if (!snapshot.exists || !exists) return { snapshot, id: o.id, exists: false, baseHash: snapshot.baseHash, unchanged: true };
  const nextContent = composeModelsRemoveText(snapshot, o.id);
  if (nextContent === undefined) return { snapshot, id: o.id, exists, baseHash: snapshot.baseHash, obstacle: "invalid" };
  return { snapshot, id: o.id, exists, baseHash: snapshot.baseHash, nextContent, ...(nextContent === snapshot.raw ? { unchanged: true as const } : {}) };
}

export interface ModelsRollback {
  home: string;
  path: string;
  oldRaw: string;
  existed: boolean;
  newHash: string;
}
export type ModelsWriteResult =
  | { ok: true; changed: boolean; rollback?: ModelsRollback }
  | { ok: false; code: "changed" | "obstacle" };

const ensureAgentDir = (home: string, uid: number | undefined): boolean => {
  for (const p of [join(home, ".pi"), join(home, ".pi", "agent")]) {
    let st;
    try { st = lstatSync(p); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false;
      try { mkdirSync(p, { mode: 0o700 }); chmodSync(p, 0o700); } catch { return false; }
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    if (uid !== undefined && st.uid !== uid) return false;
  }
  return true;
};

export type ModelsPlanInput = Pick<ModelsPlan, "snapshot" | "baseHash" | "nextContent" | "unchanged">;

export function applyModelsPlan(home: string, plan: ModelsPlanInput, uid: number | undefined = process.getuid?.()): ModelsWriteResult {
  const now = readModelsSnapshot(home, uid);
  if (now.obstacle !== undefined) return { ok: false, code: "obstacle" };
  if (now.baseHash !== plan.baseHash) return { ok: false, code: "changed" };
  if (plan.nextContent === undefined) return { ok: false, code: "obstacle" };
  if (plan.unchanged === true || (now.exists && now.raw === plan.nextContent)) return { ok: true, changed: false };
  if (plan.nextContent.length > MODELS_FILE_MAX) return { ok: false, code: "obstacle" };
  if (!ensureAgentDir(home, uid)) return { ok: false, code: "obstacle" };
  // parse the next content ourselves before replacing anything
  try { JSON.parse(plan.nextContent); } catch { return { ok: false, code: "obstacle" }; }
  try {
    writePrivateFile(dirname(plan.snapshot.path), basename(plan.snapshot.path), plan.nextContent);
  } catch {
    return { ok: false, code: "obstacle" };
  }
  return {
    ok: true,
    changed: true,
    rollback: { home, path: plan.snapshot.path, oldRaw: now.raw, existed: now.exists, newHash: sha256(plan.nextContent) },
  };
}

/** Restore the previous file only if it still holds exactly what Relay wrote. */
export function rollbackModelsWrite(rb: ModelsRollback): { restored: boolean } {
  const now = readModelsSnapshot(rb.home);
  let restored = false;
  if (now.obstacle === undefined && now.exists && sha256(now.raw) === rb.newHash) {
    try {
      if (rb.existed) writePrivateFile(dirname(rb.path), basename(rb.path), rb.oldRaw);
      else unlinkSync(rb.path);
      restored = true;
    } catch { restored = false; }
  }
  return { restored };
}

/** P2-1: kept for callers; there is no temporary backup copy to delete any more. */
export function commitModelsWrite(rb: ModelsRollback): void {
  void rb;
}
