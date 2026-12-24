// [lc94-p7] Personal template model (templates.json v1) and the built-in specialist list
// entry. Browser-safe: no node: modules. Strict parsers refuse the whole object on unknown
// keys or a failed validator; role text goes through members.ts checkRoleText.
import {
  TEMPLATE_ID_RE, checkRoleText, isValidAvatarId, isValidDescription, isValidMemberKey, isValidMemberName, isValidRoleLabel,
  isValidThinking, type AvatarId, type MemberAccess,
} from "./members.ts";
import { TEAM_MODEL_RE } from "./team.ts";
import type { LinkThinking } from "./modellink.ts";

export const TEMPLATES_MAX = 40;
export const TEMPLATES_FILE_MAX_BYTES = 1024 * 1024;
export const BUILTINS_MAX = 64;
/** Fixed codes of template.save/delete/template.text results (the UI has one sentence for each). */
export const TEMPLATE_CODES = ["off", "bad", "full", "changed", "gone", "corrupt", "failed"] as const;
export type TemplateCode = (typeof TEMPLATE_CODES)[number];
/** Why the built-in specialist list is unavailable (off = no teamSetupDir, else the trust gate reason). */
export const TEMPLATE_BUILTIN_WHYS = ["off", "dir", "script", "lib", "templates", "persona", "path", "list"] as const;
export type TemplateBuiltinWhy = (typeof TEMPLATE_BUILTIN_WHYS)[number];
export type TemplatePersonalWhy = "corrupt" | "failed";

/** The editable content of one personal template (the save request's `template` object). */
export interface TemplateFields {
  readonly name: string;
  readonly avatar: AvatarId;
  readonly role: string;
  readonly description?: string;
  readonly text: string;
  readonly model: string;
  readonly thinking: LinkThinking;
  readonly access: MemberAccess;
}
export interface PersonalTemplate extends TemplateFields {
  readonly id: string;
  readonly rev: number;
}
/** A personal template for lists and pushes: everything except the role text. */
export type TemplateListEntry = Omit<PersonalTemplate, "text">;

/** A built-in specialist: metadata plus the persona text (front matter already cut). */
export interface BuiltinEntry {
  readonly id: string;
  readonly base: string;
  readonly role: string;
  readonly name: string;
  readonly avatar: AvatarId;
  readonly description: string;
  readonly access: MemberAccess;
  readonly model?: string;
  readonly thinking?: LinkThinking;
  readonly text: string;
}
/** A built-in specialist for lists and pushes: no role text. */
export type BuiltinListEntry = Omit<BuiltinEntry, "text">;

export interface TemplatesFile {
  readonly v: 1;
  readonly templates: readonly PersonalTemplate[];
}

/** server -> client templates.state: built-ins and personal entries WITHOUT any role text. */
export interface TemplatesState {
  readonly t: "templates.state";
  readonly builtins: readonly BuiltinListEntry[];
  readonly personal: readonly TemplateListEntry[];
  readonly builtinsWhy?: TemplateBuiltinWhy;
  readonly personalWhy?: TemplatePersonalWhy;
}

type Obj = Record<string, unknown>;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

const REQUIRED = ["name", "avatar", "role", "text", "model", "thinking", "access"] as const;
const OPTIONAL = ["description"] as const;
const PERSONAL_REQUIRED = ["id", ...REQUIRED, "rev"] as const;

/** Strict save-request parser: exactly the template fields, unknown keys refuse, every
 *  validator in members.ts applies, role text via checkRoleText. Fresh typed copy or undefined. */
export function parseTemplateInput(v: unknown): TemplateFields | undefined {
  if (!plain(v)) return undefined;
  for (const k of REQUIRED) if (!own(v, k)) return undefined;
  if (Object.keys(v).some((k) => !(REQUIRED as readonly string[]).includes(k) && !(OPTIONAL as readonly string[]).includes(k))) return undefined;
  if (!isValidMemberName(v.name) || !isValidAvatarId(v.avatar) || !isValidRoleLabel(v.role)) return undefined;
  if (!isValidThinking(v.thinking) || (v.access !== "write" && v.access !== "read")) return undefined;
  if (typeof v.model !== "string" || !TEAM_MODEL_RE.test(v.model)) return undefined;
  if (!checkRoleText(v.text).ok) return undefined;
  if (own(v, "description") && !isValidDescription(v.description)) return undefined;
  const text = v.text as string;
  const model = v.model;
  return {
    name: v.name, avatar: v.avatar, role: v.role,
    ...(own(v, "description") ? { description: v.description as string } : {}),
    text, model, thinking: v.thinking, access: v.access,
  };
}

/** Strict templates.json v1 parser: raw file text -> { v: 1, templates } or undefined. */
export function parseTemplatesFile(text: string): TemplatesFile | undefined {
  if (typeof text !== "string") return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!plain(raw)) return undefined;
  const topKeys = Object.keys(raw);
  if (topKeys.length !== 2 || !own(raw, "v") || !own(raw, "templates")) return undefined;
  if (raw.v !== 1 || !Array.isArray(raw.templates) || raw.templates.length > TEMPLATES_MAX) return undefined;
  const templates: PersonalTemplate[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < raw.templates.length; i++) {
    if (!own(raw.templates, String(i))) return undefined;
    const r = raw.templates[i];
    if (!plain(r)) return undefined;
    for (const k of PERSONAL_REQUIRED) if (!own(r, k)) return undefined;
    if (Object.keys(r).some((k) => !(PERSONAL_REQUIRED as readonly string[]).includes(k) && !(OPTIONAL as readonly string[]).includes(k))) return undefined;
    if (typeof r.id !== "string" || !TEMPLATE_ID_RE.test(r.id) || ids.has(r.id)) return undefined;
    if (typeof r.rev !== "number" || !Number.isSafeInteger(r.rev) || r.rev < 1) return undefined;
    const { id, rev, ...fieldsRaw } = r;
    const fields = parseTemplateInput(fieldsRaw);
    if (fields === undefined) return undefined;
    ids.add(r.id);
    templates.push({ id: r.id, ...fields, rev: r.rev });
  }
  return { v: 1, templates };
}

/** A list entry: the template without its role text. */
export function templateListEntry(t: PersonalTemplate): TemplateListEntry {
  const { text: _text, ...rest } = t;
  return { ...rest };
}

/** A built-in list entry: the specialist without its role text. */
export function builtinListEntry(e: BuiltinEntry): BuiltinListEntry {
  const { text: _text, ...rest } = e;
  return { ...rest };
}

const BUILTIN_REQUIRED = ["id", "base", "role", "name", "avatar", "description", "access"] as const;
const BUILTIN_OPTIONAL = ["model", "thinking"] as const;
const PERSONAL_VIEW_REQUIRED = ["id", "name", "avatar", "role", "model", "thinking", "access", "rev"] as const;
const PERSONAL_VIEW_OPTIONAL = ["description"] as const;
const inList = (list: readonly string[], v: unknown): boolean => typeof v === "string" && list.includes(v);

/** Strict parser for the templates.state server message (browser side): no texts, closed whys. */
export function parseTemplatesState(v: unknown): TemplatesState | null {
  try {
    if (!plain(v)) return null;
    if (v.t !== "templates.state" || !own(v, "builtins") || !own(v, "personal")) return null;
    const keys = Object.keys(v);
    if (keys.some((k) => k !== "t" && k !== "builtins" && k !== "personal" && k !== "builtinsWhy" && k !== "personalWhy")) return null;
    if (own(v, "builtinsWhy") && !inList(TEMPLATE_BUILTIN_WHYS, v.builtinsWhy)) return null;
    if (own(v, "personalWhy") && v.personalWhy !== "corrupt" && v.personalWhy !== "failed") return null;
    if (!Array.isArray(v.builtins) || v.builtins.length > BUILTINS_MAX || Object.keys(v.builtins).length !== v.builtins.length) return null;
    const builtins: BuiltinListEntry[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < v.builtins.length; i++) {
      if (!own(v.builtins, String(i))) return null;
      const r = v.builtins[i];
      if (!plain(r) || !BUILTIN_REQUIRED.every((k) => own(r, k))) return null;
      if (Object.keys(r).some((k) => !(BUILTIN_REQUIRED as readonly string[]).includes(k) && !(BUILTIN_OPTIONAL as readonly string[]).includes(k))) return null;
      if (typeof r.id !== "string" || !TEMPLATE_ID_RE.test(r.id) || ids.has(r.id)) return null;
      if (!isValidMemberKey(r.base) || !isValidRoleLabel(r.role) || !isValidMemberName(r.name) || !isValidAvatarId(r.avatar)) return null;
      if (!isValidDescription(r.description) || (r.access !== "write" && r.access !== "read")) return null;
      const hasModel = own(r, "model");
      const hasThinking = own(r, "thinking");
      if (hasModel !== hasThinking) return null;
      if (hasModel && (typeof r.model !== "string" || !TEAM_MODEL_RE.test(r.model) || !isValidThinking(r.thinking))) return null;
      ids.add(r.id);
      builtins.push({
        id: r.id, base: r.base, role: r.role, name: r.name, avatar: r.avatar, description: r.description, access: r.access,
        ...(hasModel ? { model: r.model as string, thinking: r.thinking as LinkThinking } : {}),
      });
    }
    if (!Array.isArray(v.personal) || v.personal.length > TEMPLATES_MAX || Object.keys(v.personal).length !== v.personal.length) return null;
    const personal: TemplateListEntry[] = [];
    const pids = new Set<string>();
    for (let i = 0; i < v.personal.length; i++) {
      if (!own(v.personal, String(i))) return null;
      const r = v.personal[i];
      if (!plain(r) || !PERSONAL_VIEW_REQUIRED.every((k) => own(r, k))) return null;
      if (Object.keys(r).some((k) => !(PERSONAL_VIEW_REQUIRED as readonly string[]).includes(k) && !(PERSONAL_VIEW_OPTIONAL as readonly string[]).includes(k))) return null;
      if (typeof r.id !== "string" || !TEMPLATE_ID_RE.test(r.id) || pids.has(r.id)) return null;
      if (typeof r.rev !== "number" || !Number.isSafeInteger(r.rev) || r.rev < 1) return null;
      // validate every field with the save parser; the list entry never carries text
      const fieldsRaw: Obj = { text: "x" };
      for (const k of [...REQUIRED, ...OPTIONAL]) if (k !== "text" && own(r, k)) fieldsRaw[k] = r[k];
      const fields = parseTemplateInput(fieldsRaw);
      if (fields === undefined) return null;
      const { text: _text, ...fieldsNoText } = fields;
      pids.add(r.id);
      personal.push({ id: r.id, ...fieldsNoText, rev: r.rev });
    }
    return {
      t: "templates.state", builtins, personal,
      ...(own(v, "builtinsWhy") ? { builtinsWhy: v.builtinsWhy as TemplateBuiltinWhy } : {}),
      ...(own(v, "personalWhy") ? { personalWhy: v.personalWhy as TemplatePersonalWhy } : {}),
    };
  } catch {
    return null;
  }
}
