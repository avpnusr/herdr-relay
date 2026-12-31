// [lc94-p1] The team record (record.json v1), shared by server, pi extension and queue CLI.
// Browser-safe: no node: modules. Every check is strict and never throws; role text never lives
// in the record (prompts/<key>.md holds it and goes through checkRoleText).
import { TEAM_MODEL_RE, TEAM_PATH_RE, TEAM_ROLE_RE } from "./team.ts";
import { TEAM_PRESET_NAME_RE } from "./teampresets.ts";
import type { LinkThinking } from "./modellink.ts";
import { TIME_MAX } from "./queue.ts";

export const MEMBERS_MAX = 24;
export const FORMER_MAX = 100;
export const HISTORY_MAX = 200;
export const RECORD_MAX_BYTES = 256 * 1024;
export const ROLE_TEXT_MAX = 16_000;
export const DESCRIPTION_MAX = 200;
export const ROSTER_LEFT_MS = 7 * 24 * 60 * 60 * 1000;
export const ROSTER_FIRST_LINE = "Kept by Herdr Relay. If it differs from the table in team.md, this list is right.";
export const TEMPLATE_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
export const HISTORY_FIELDS = ["name", "avatar", "role", "description", "text", "model", "thinking", "access", "template"] as const;

/** The 15 robot faces under web/public/avatars/*.webp, without the owner's picture. */
export const AVATAR_IDS = ["ada", "coral", "indigo", "kit", "lime", "milo", "peach", "pearl", "pip", "rose", "ruby", "sky", "slate", "sunny", "teal"] as const;
export type AvatarId = (typeof AVATAR_IDS)[number];
/** The levels the team script starts pi with (its HT_THINK_RE): the link can report `max`, a member cannot be set to it. */
export const MEMBER_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const satisfies readonly LinkThinking[];
export type RecordSort = "manual" | "name" | "role" | "activity";
export type MemberAccess = "write" | "read";
export type MemberState = "joining" | "active" | "leaving";
export type MemberPrompt = { readonly from: "persona"; readonly persona: string } | { readonly from: "own" };

export interface Member {
  readonly key: string;
  readonly name: string;
  readonly avatar: AvatarId;
  readonly role: string;
  readonly description?: string;
  readonly access: MemberAccess;
  readonly model: string;
  /** [lc94-p4a] B12: the model was seeded from state.json ("recorded at start"); the owner has not saved it yet. */
  readonly modelRecorded?: true;
  /** [lc94-s2fix] B27: not in the trusted catalogue (unknown origin); the extension never matches it. */
  readonly foreign?: true;
  readonly thinking: LinkThinking;
  readonly prompt: MemberPrompt;
  readonly promptRev: number;
  readonly pane?: string;
  readonly tab?: string;
  readonly sessionFile?: string;
  readonly state: MemberState;
  readonly joinedAt: number;
  readonly template?: string;
}
/** The lead is not a member (never removed, its rules are lead.md). Its pane and session file bind the role extension. */
export interface LeadEntry {
  readonly name: string;
  readonly avatar: AvatarId;
  readonly pane: string;
  readonly sessionFile?: string;
  readonly rules: boolean;
}
export interface FormerMember {
  readonly key: string;
  readonly name: string;
  readonly avatar: AvatarId;
  readonly role: string;
  readonly joinedAt?: number;
  readonly leftAt: number;
  readonly sessionFile?: string;
}
export interface HistoryRow {
  readonly at: number;
  readonly kind: "joined" | "edited" | "leaving" | "left";
  readonly key: string;
  readonly fields?: readonly string[];
}
export interface TeamRecord {
  readonly v: 1;
  readonly session: string;
  readonly dir: string;
  readonly prefix: string;
  readonly rev: number;
  readonly order: readonly string[];
  readonly sort: RecordSort;
  readonly lead: LeadEntry;
  readonly members: readonly Member[];
  readonly former: readonly FormerMember[];
  readonly history: readonly HistoryRow[];
}

const DESCRIPTION_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0\u202A-\u202E\u2066-\u2069])(?!.*  )[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,200}$/u;
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // same as server ids.ts SESSION_RE
const PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/; // the script's HT_NAME_RE
const PANE_RE = /^w[0-9A-Z]+:p[0-9A-Z]+$/;
const TAB_RE = /^w[0-9A-Z]+:t[0-9A-Z]+$/;
const PERSONA_RE = /^[a-z][a-z0-9-]{0,40}$/;
const INVISIBLE_RE = /[\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u115F\u1160\u3164\uFFA0\u2800\u{1D159}\u{13441}\u{13442}]/u;
const TAG_RE = /<\/(?:addendum|team_roster)>/i;
const HISTORY_FIELDS_SET: ReadonlySet<string> = new Set(HISTORY_FIELDS);

export const isValidMemberName = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 40 && v.trim() === v && TEAM_PRESET_NAME_RE.test(v) && /[\p{L}\p{N}]/u.test(v);
export const isValidRoleLabel = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 40 && v.trim() === v && TEAM_PRESET_NAME_RE.test(v) && /[\p{L}\p{N}]/u.test(v);
export const isValidDescription = (v: unknown): v is string =>
  typeof v === "string" && v.length <= DESCRIPTION_MAX && v.trim() === v && DESCRIPTION_RE.test(v) && /[\p{L}\p{N}]/u.test(v);
export const isValidMemberKey = (v: unknown): v is string =>
  typeof v === "string" && TEAM_ROLE_RE.test(v) && v !== "lead" && !Object.hasOwn(Object.prototype, v);
export const isValidAvatarId = (v: unknown): v is AvatarId => typeof v === "string" && (AVATAR_IDS as readonly string[]).includes(v);
export const isValidThinking = (v: unknown): v is LinkThinking => (MEMBER_THINKING as readonly unknown[]).includes(v);

export type RoleTextWhy = "type" | "empty" | "long" | "line_ends" | "control" | "invisible" | "surrogate" | "tag";
export type RoleTextCheck = { ok: true } | { ok: false; why: RoleTextWhy; line?: number };

/** The character scan shared with other server-side text checks: LF/TAB only (a CR is refused),
 *  no control, hidden/bidi/filler characters, lone surrogates or closing pi section tags; reports
 *  the line of the first violation. The caller owns type, length and emptiness limits. */
export function scanRoleText(v: string): RoleTextCheck {
  let line = 1;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c === 10) { line++; continue; }
    if (c === 13) return { ok: false, why: "line_ends", line };
    if (c === 9) continue;
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return { ok: false, why: "control", line };
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = v.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return { ok: false, why: "surrogate", line };
      const cp = (c - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000;
      if (INVISIBLE_RE.test(String.fromCodePoint(cp))) return { ok: false, why: "invisible", line };
      i++;
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return { ok: false, why: "surrogate", line };
    // the selector that makes a pictograph an emoji (warning sign, heart) is ordinary text
    if (c === 0xfe0f && /\p{Extended_Pictographic}$/u.test(v.slice(Math.max(0, i - 2), i))) continue;
    if (INVISIBLE_RE.test(v[i]!)) return { ok: false, why: "invisible", line };
  }
  const m = TAG_RE.exec(v);
  if (m !== null) {
    let tagLine = 1;
    for (let i = 0; i < m.index; i++) if (v.charCodeAt(i) === 10) tagLine++;
    return { ok: false, why: "tag", line: tagLine };
  }
  return { ok: true };
}

/** Role instructions: 1..16000 chars, LF only, no control except LF/TAB, no lone surrogates or
 *  hidden/bidi characters, no closing pi section tags; the line of the first violation is reported. */
export function checkRoleText(v: unknown): RoleTextCheck {
  if (typeof v !== "string") return { ok: false, why: "type" };
  if (v.length > ROLE_TEXT_MAX) return { ok: false, why: "long", line: 1 };
  if (v.trim() === "") return { ok: false, why: "empty", line: 1 };
  return scanRoleText(v);
}

type Obj = Record<string, unknown>;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const rec = (v: unknown, req: readonly string[], opt: readonly string[] = []): Obj | undefined => {
  if (!plain(v) || !req.every((k) => own(v, k))) return undefined;
  const keys = Object.keys(v);
  return keys.every((k) => req.includes(k) || opt.includes(k)) ? v : undefined;
};
const arr = (v: unknown, max: number): readonly unknown[] | undefined => {
  if (!Array.isArray(v) || Object.keys(v).length !== v.length || v.length > max) return undefined;
  for (let i = 0; i < v.length; i++) if (!own(v, String(i))) return undefined;
  return v;
};
const tstamp = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= TIME_MAX;
const isSafePath = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 1024 && TEAM_PATH_RE.test(v) && !v.split("/").includes("..");

const parsePrompt = (v: unknown): MemberPrompt | undefined => {
  if (!plain(v)) return undefined;
  const keys = Object.keys(v);
  if (v.from === "own") return keys.length === 1 ? { from: "own" } : undefined;
  if (v.from === "persona" && keys.length === 2 && typeof v.persona === "string" && PERSONA_RE.test(v.persona)) {
    return { from: "persona", persona: v.persona };
  }
  return undefined;
};

const parseMember = (v: unknown): Member | undefined => {
  const r = rec(v, ["key", "name", "avatar", "role", "access", "model", "thinking", "prompt", "promptRev", "state", "joinedAt"], ["description", "modelRecorded", "foreign", "pane", "tab", "sessionFile", "template"]);
  if (r === undefined) return undefined;
  if (!isValidMemberKey(r.key) || !isValidMemberName(r.name) || !isValidRoleLabel(r.role) || !isValidAvatarId(r.avatar)) return undefined;
  if (r.access !== "write" && r.access !== "read") return undefined;
  if (typeof r.model !== "string" || !TEAM_MODEL_RE.test(r.model) || !isValidThinking(r.thinking)) return undefined;
  if (own(r, "modelRecorded") && r.modelRecorded !== true) return undefined;
  if (own(r, "foreign") && r.foreign !== true) return undefined;
  const prompt = parsePrompt(r.prompt);
  if (prompt === undefined || typeof r.promptRev !== "number" || !Number.isSafeInteger(r.promptRev) || r.promptRev < 0) return undefined;
  if (r.state !== "joining" && r.state !== "active" && r.state !== "leaving") return undefined;
  if (!tstamp(r.joinedAt)) return undefined;
  if (own(r, "description") && !isValidDescription(r.description)) return undefined;
  if (own(r, "pane") && (typeof r.pane !== "string" || !PANE_RE.test(r.pane))) return undefined;
  if (own(r, "tab") && (typeof r.tab !== "string" || !TAB_RE.test(r.tab))) return undefined;
  if (own(r, "sessionFile") && !isSafePath(r.sessionFile)) return undefined;
  if (own(r, "template") && (typeof r.template !== "string" || !TEMPLATE_ID_RE.test(r.template))) return undefined;
  return {
    key: r.key, name: r.name, avatar: r.avatar, role: r.role,
    ...(own(r, "description") ? { description: r.description as string } : {}),
    access: r.access, model: r.model, ...(own(r, "modelRecorded") ? { modelRecorded: true as const } : {}), thinking: r.thinking, prompt, promptRev: r.promptRev,
    ...(own(r, "foreign") ? { foreign: true as const } : {}),
    ...(own(r, "pane") ? { pane: r.pane as string } : {}),
    ...(own(r, "tab") ? { tab: r.tab as string } : {}),
    ...(own(r, "sessionFile") ? { sessionFile: r.sessionFile as string } : {}),
    state: r.state, joinedAt: r.joinedAt,
    ...(own(r, "template") ? { template: r.template as string } : {}),
  };
};

const parseFormer = (v: unknown): FormerMember | undefined => {
  const r = rec(v, ["key", "name", "avatar", "role", "leftAt"], ["joinedAt", "sessionFile"]);
  if (r === undefined) return undefined;
  if (!isValidMemberKey(r.key) || !isValidMemberName(r.name) || !isValidAvatarId(r.avatar) || !isValidRoleLabel(r.role)) return undefined;
  if (!tstamp(r.leftAt)) return undefined;
  if (own(r, "joinedAt") && !tstamp(r.joinedAt)) return undefined;
  if (own(r, "sessionFile") && !isSafePath(r.sessionFile)) return undefined;
  return {
    key: r.key, name: r.name, avatar: r.avatar, role: r.role,
    ...(own(r, "joinedAt") ? { joinedAt: r.joinedAt as number } : {}),
    leftAt: r.leftAt,
    ...(own(r, "sessionFile") ? { sessionFile: r.sessionFile as string } : {}),
  };
};

const parseLead = (v: unknown): LeadEntry | undefined => {
  const r = rec(v, ["name", "avatar", "pane", "rules"], ["sessionFile"]);
  if (r === undefined || !isValidMemberName(r.name) || !isValidAvatarId(r.avatar)) return undefined;
  if (typeof r.pane !== "string" || !PANE_RE.test(r.pane) || typeof r.rules !== "boolean") return undefined;
  if (own(r, "sessionFile") && !isSafePath(r.sessionFile)) return undefined;
  return { name: r.name, avatar: r.avatar, pane: r.pane, ...(own(r, "sessionFile") ? { sessionFile: r.sessionFile as string } : {}), rules: r.rules };
};

const parseHistory = (v: unknown): HistoryRow | undefined => {
  const r = rec(v, ["at", "kind", "key"], ["fields"]);
  if (r === undefined) return undefined;
  if (!tstamp(r.at) || !isValidMemberKey(r.key)) return undefined;
  if (r.kind !== "joined" && r.kind !== "edited" && r.kind !== "leaving" && r.kind !== "left") return undefined;
  if (!own(r, "fields")) return { at: r.at, kind: r.kind, key: r.key };
  const a = arr(r.fields, HISTORY_FIELDS.length);
  if (a === undefined) return undefined;
  const fields: string[] = [];
  for (const f of a) {
    if (typeof f !== "string" || !HISTORY_FIELDS_SET.has(f) || fields.includes(f)) return undefined;
    fields.push(f);
  }
  return { at: r.at, kind: r.kind, key: r.key, fields };
};

/** Strict record parser: unknown keys refuse, every limit of part 2 is enforced, null on any
 *  problem and never a throw. Returns a fresh copy without extra fields. */
export function parseRecord(v: unknown): TeamRecord | null {
  try {
    const r = rec(v, ["v", "session", "dir", "prefix", "rev", "order", "sort", "lead", "members", "former", "history"]);
    if (r === undefined || r.v !== 1) return null;
    if (typeof r.session !== "string" || !SESSION_RE.test(r.session) || r.session.includes("..")) return null;
    if (!isSafePath(r.dir)) return null;
    if (typeof r.prefix !== "string" || !PREFIX_RE.test(r.prefix)) return null;
    if (typeof r.rev !== "number" || !Number.isSafeInteger(r.rev) || r.rev < 0) return null;
    if (r.sort !== "manual" && r.sort !== "name" && r.sort !== "role" && r.sort !== "activity") return null;
    const lead = parseLead(r.lead);
    if (lead === undefined) return null;
    const mA = arr(r.members, MEMBERS_MAX), fA = arr(r.former, FORMER_MAX), hA = arr(r.history, HISTORY_MAX), oA = arr(r.order, MEMBERS_MAX);
    if (mA === undefined || fA === undefined || hA === undefined || oA === undefined) return null;
    const members: Member[] = [], former: FormerMember[] = [], history: HistoryRow[] = [], order: string[] = [];
    const keys = new Set<string>();
    for (const raw of mA) {
      const m = parseMember(raw);
      if (m === undefined || keys.has(m.key)) return null;
      keys.add(m.key);
      members.push(m);
    }
    const memberKeys = new Set(members.map((m) => m.key));
    for (const raw of fA) {
      const f = parseFormer(raw);
      if (f === undefined || keys.has(f.key)) return null;
      keys.add(f.key);
      former.push(f);
    }
    for (const raw of hA) {
      const h = parseHistory(raw);
      if (h === undefined) return null;
      history.push(h);
    }
    const orderSeen = new Set<string>();
    for (const raw of oA) {
      if (typeof raw !== "string" || !memberKeys.has(raw) || orderSeen.has(raw)) return null;
      orderSeen.add(raw);
      order.push(raw);
    }
    return { v: 1, session: r.session, dir: r.dir, prefix: r.prefix, rev: r.rev, order, sort: r.sort, lead, members, former, history };
  } catch {
    return null;
  }
}

/** Suggest a free key from a base: base, base2, base3...; `taken` includes former keys.
 *  The result always passes isValidMemberKey (and is never `lead`). */
export function suggestKey(base: string, taken: Iterable<string>): string {
  let b = typeof base === "string" ? base.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 20) : "";
  if (b === "" || b === "lead" || !TEAM_ROLE_RE.test(b)) b = "member";
  const used = new Set(taken);
  if (isValidMemberKey(b) && !used.has(b)) return b;
  for (let n = 2; ; n++) {
    const suffix = String(n);
    const cand = b.slice(0, 20 - suffix.length) + suffix;
    if (isValidMemberKey(cand) && !used.has(cand)) return cand;
  }
}

export interface AddendumParts {
  readonly lead?: boolean;
  readonly roleText?: string;
  readonly teamMd?: string;
  readonly leadMd?: string;
  readonly projectMd?: string;
}

/** The addendum section text: worker = role, team, project; lead = team, lead, project. pi reads each
 *  --append-system-prompt file raw and joins them with a blank line; anything else (trimming too) would
 *  write a patch entry into every resumed conversation. Pass undefined for a file that is not there. */
export function composeAddendum(p: AddendumParts): string {
  const parts = p.lead ? [p.teamMd, p.leadMd, p.projectMd] : [p.roleText, p.teamMd, p.projectMd];
  return parts.filter((s): s is string => typeof s === "string").join("\n\n");
}

const rosterAddress = (prefix: string, key: string): string => `${prefix}.${key}`;
const rosterMemberLine = (prefix: string, m: Member): string =>
  `${rosterAddress(prefix, m.key)}: ${m.name} — ${m.role}`
  + (m.description !== undefined ? ` — ${m.description}` : "")
  + (m.access === "read" ? " — read-only" : "")
  + (m.state === "leaving" ? " — leaving: assign nothing new" : "");

/** The team_roster section text: fixed first line, one line per member (in record order), then
 *  former members who left within the last 7 days. No status and no times in the text. */
export function composeRoster(record: TeamRecord, now: number): string {
  const lines = [ROSTER_FIRST_LINE, `${rosterAddress(record.prefix, "lead")}: ${record.lead.name} — team lead`];
  const byKey = new Map(record.members.map((m) => [m.key, m] as const));
  const seen = new Set<string>();
  for (const k of record.order) {
    const m = byKey.get(k);
    if (m !== undefined && !seen.has(k)) {
      seen.add(k);
      lines.push(rosterMemberLine(record.prefix, m));
    }
  }
  for (const m of record.members) {
    if (!seen.has(m.key)) {
      seen.add(m.key);
      lines.push(rosterMemberLine(record.prefix, m));
    }
  }
  if (typeof now === "number") {
    for (const f of record.former) {
      if (f.leftAt <= now && now - f.leftAt <= ROSTER_LEFT_MS) {
        lines.push(`${rosterAddress(record.prefix, f.key)}: ${f.name} — ${f.role} — left: assign nothing`);
      }
    }
  }
  return lines.join("\n");
}
