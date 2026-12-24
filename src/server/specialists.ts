// [lc94-p7] Built-in specialists: <teamSetupDir>/specialists.json and
// <teamSetupDir>/personas/<persona>.md, read with the script-file trust rules of
// teamtrust.ts (regular file, own uid or root, no group/world write bits, size cap,
// O_NOFOLLOW) and bounded fd reads. This does NOT walk the ancestors of the dir: the caller runs
// checkTeamTrust on it right before (decision B7).
// A bad entry or persona drops that entry only; a bad
// file gives an empty list; nothing throws.
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants as fsConst } from "node:fs";
import { join } from "node:path";
import {
  TEMPLATE_ID_RE, checkRoleText, isValidAvatarId, isValidDescription, isValidMemberKey, isValidMemberName,
  isValidRoleLabel, isValidThinking,
} from "../shared/members.ts";
import { TEAM_MODEL_RE, TEAM_ROLE_RE } from "../shared/team.ts";
import type { LinkThinking } from "../shared/modellink.ts";
import type { BuiltinEntry } from "../shared/templates.ts";

export const SPECIALISTS_MAX = 64;
export const SPECIALISTS_MAX_BYTES = 64 * 1024;
export const PERSONA_MAX_BYTES = 128 * 1024;

const PERSONA_RE = /^[a-z][a-z0-9-]{0,40}$/;
const ENTRY_KEYS = ["id", "base", "label", "name", "avatar", "persona", "modelOf", "access", "description"] as const;

export type SpecialistModel = { readonly model: string; readonly thinking: LinkThinking };

const WRITE_BITS = 0o022;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

const ownerOk = (u: number, uid: number): boolean => u === uid || u === 0; // teamtrust entryOk: root or our uid
const modeOk = (mode: number): boolean => (mode & WRITE_BITS) === 0;

const dirTrusted = (p: string, uid: number): boolean => {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink() && ownerOk(st.uid, uid) && modeOk(st.mode);
  } catch {
    return false;
  }
};

/** O_NOFOLLOW|O_NONBLOCK one-fd read: regular, trusted owner/mode, size cap; undefined on any problem. */
const readTrusted = (file: string, maxBytes: number, uid: number): string | undefined => {
  let fd: number | undefined;
  try {
    fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || !ownerOk(st.uid, uid) || !modeOk(st.mode) || st.size > maxBytes) return undefined;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, off)); // damaged bytes throw
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
};

/** Cut the leading `---` front matter; the body is trimmed. undefined for unclosed front matter. */
export const cutFrontMatter = (text: string): string | undefined => {
  let body = text;
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end < 0) return undefined;
    const after = end + 4;
    if (after < text.length && text[after] !== "\n") return undefined;
    body = after < text.length ? text.slice(after + 1) : "";
  }
  return body.trim();
};

export interface ReadSpecialistsOptions {
  dir: string;
  uid?: number;
  models?: Readonly<Record<string, SpecialistModel>>;
}

/** The built-in specialists in file order. Never throws. */
export function readSpecialists(o: ReadSpecialistsOptions): BuiltinEntry[] {
  try {
    if (typeof o !== "object" || o === null) return [];
    const uid = typeof o.uid === "number" ? o.uid : (process.getuid?.() ?? 0);
    const models = typeof o.models === "object" && o.models !== null ? o.models : {};
    const dir = o.dir;
    if (typeof dir !== "string" || !dirTrusted(dir, uid)) return [];
    const personasDir = join(dir, "personas");
    if (!dirTrusted(personasDir, uid)) return [];
    const raw = readTrusted(join(dir, "specialists.json"), SPECIALISTS_MAX_BYTES, uid);
    if (raw === undefined) return [];
    let top: unknown;
    try {
      top = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!plain(top) || Object.keys(top).length !== 2 || !own(top, "v") || !own(top, "specialists") || top.v !== 1) return [];
    const list = top.specialists;
    if (!Array.isArray(list) || list.length > SPECIALISTS_MAX) return [];
    const out: BuiltinEntry[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      try {
        if (!own(list, String(i))) continue;
        const r = list[i];
        if (!plain(r) || Object.keys(r).length !== ENTRY_KEYS.length || !ENTRY_KEYS.every((k) => own(r, k))) continue;
        if (typeof r.id !== "string" || !TEMPLATE_ID_RE.test(r.id) || ids.has(r.id)) continue;
        if (!isValidMemberKey(r.base) || !isValidRoleLabel(r.label) || !isValidMemberName(r.name) || !isValidAvatarId(r.avatar)) continue;
        if (typeof r.persona !== "string" || !PERSONA_RE.test(r.persona)) continue;
        if (typeof r.modelOf !== "string" || !TEAM_ROLE_RE.test(r.modelOf)) continue;
        if (r.access !== "write" && r.access !== "read") continue;
        if (!isValidDescription(r.description)) continue;
        const personaText = readTrusted(join(personasDir, `${r.persona}.md`), PERSONA_MAX_BYTES, uid);
        if (personaText === undefined) continue;
        const body = cutFrontMatter(personaText);
        if (body === undefined || !checkRoleText(body).ok) continue;
        const def = own(models, r.modelOf) ? models[r.modelOf] : undefined;
        const okModel = def !== undefined && typeof def.model === "string" && TEAM_MODEL_RE.test(def.model) && isValidThinking(def.thinking);
        ids.add(r.id);
        out.push({
          id: r.id, base: r.base, role: r.label, name: r.name, avatar: r.avatar, description: r.description,
          access: r.access, ...(okModel ? { model: def.model, thinking: def.thinking } : {}), text: body,
        });
      } catch {
        continue; // one hostile entry never hides the others
      }
    }
    return out;
  } catch {
    return [];
  }
}
