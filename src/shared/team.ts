// Shared team-start module (start team spec): the patterns and caps the web side shares with
// the herdr-team-setup script, the catalogue/result validators and the team-only name/path
// rule. Browser-safe: no node: imports. Every pattern mirrors the script's HT_* regexes
// (lib/herdr-team-lib.sh); team.test.ts pins them against the sibling repo.
export const TEAM_ROLE_RE = /^[a-z][a-z0-9]{0,19}$/;
export const TEAM_MAX_ROLES = 16; // [lc51] presets need up to 16 roles (Full has 9)
export const TEAM_MODELS_MAX = 17; // [lc51] 16 roles + the lead: the picker can never build a request the parser refuses
export const TEAM_NAME_MAX = 41; // HT_NAME_RE's cap is 40 chars + the first char
export const TEAM_PATH_RE = /^\/[A-Za-z0-9._/@+:=,-]*$/; // the script's HT_PATH_RE
export const TEAM_LANE_MAX = 200;
export const TEAM_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/;
export const OP_CEILING_MS = 150_000;
export const TEAM_EXTRA_MS = 180_000; // team ops run under OP_CEILING_MS + TEAM_EXTRA_MS (330 s)
// the TEAM_* timing constants (ONE place, browser-safe): team.ts and lifecycle.ts both use them
export const TEAM_MS = TEAM_EXTRA_MS; // team ops run under CEILING + TEAM_MS: the spec's one ceiling
export const TEAM_MIN_MS = 90_000; // below this the child run is refused: the caller reports timeout
export const TEAM_KILL_MS = 2_000;
export const TEAM_GRACE_MS = 5_000;
export const TEAM_REFRESH_MS = 5_000;
export const TEAM_MARGIN_MS = 5_000;
export const TEAM_CEILING = OP_CEILING_MS + TEAM_MS;
// [lc94-p13] extras added after the up step: each gets one further Add run (90 s script timeout)
export const TEAM_EXTRA_STEP_MS = 90_000;
export const TEAM_EXTRAS_MAX = 24;
export const TEAM_MEMBERS_MAX = 24; // table roles + extras, same cap as MEMBERS_MAX
export const TEAM_EXTRA_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
export function teamCeiling(extraCount: number): number {
  return TEAM_CEILING + Math.max(0, extraCount) * TEAM_EXTRA_STEP_MS;
}
/** The post-run costs every child deadline must keep: kill + grace + refresh + margin. */
export const TEAM_POST_RUN_MS = TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS;

export const TEAM_WHY = ["off", "roles", "name", "path", "coord", "state_exists", "tracked", "foreign", "git_error", "cap", "rate", "model"] as const;
export type TeamWhy = (typeof TEAM_WHY)[number];
export type TeamReason = "timeout" | "script_failed" | "stopped";

export type TeamRoleAccess = "read" | "write";
export interface TeamRole { key: string; model: string; lane: string; available: boolean; access?: TeamRoleAccess }
// [lc94-p13] extras: template ids (built-in outside the table, or a personal one), added one after the other
export interface TeamRequest { roles: string[]; models?: Record<string, string>; extras?: string[]; extraModel?: string; extraModels?: Record<string, string> } // [lc51] optional model overrides; [lc94-p20] one model for the extras; [lc130-c] extraModels: one per extra, wins over extraModel
export const TEAM_MEMBER_CODES = ["off", "container", "no_lead", "many_leads", "busy", "rate", "cap", "full", "model", "name", "text", "changed", "working", "open_work", "lead", "gone", "start_failed", "not_confirmed", "pane_busy", "pane_text", "failed"] as const;
export type TeamExtraCode = (typeof TEAM_MEMBER_CODES)[number];
export interface TeamExtraResult { id: string; ok: boolean; key?: string; code?: TeamExtraCode; confirmed?: boolean }
export type TeamExtraPhase = "start" | "done" | "failed";
export interface TeamExtraProgress { id: string; phase: TeamExtraPhase; key?: string; code?: TeamExtraCode }
// [lc130-c] one slot's launched model; kept here (not launchmodels.ts) so installed programs that copy team.ts
// need no extra file [lc130-cf]. launchmodels.ts re-exports it.
export interface LaunchedModel {
  key: string;
  want: string;
  got?: string;
  state: "same" | "different" | "not_reported";
}
export interface TeamResult { started: number; failed: string[]; reason?: TeamReason; extras?: TeamExtraResult[]; models?: LaunchedModel[] } // [lc130-c] models: the launched refs, not persisted

const LANE_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u; // controls, format (bidi, zero-width, word-joiner) and line/paragraph separators (m8)

/** The owner's role selection: 1..16 keys ('lead' reserved), checked before any element is touched, pattern, no duplicates. */
export function validRoleKeys(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length < 1 || v.length > TEAM_MAX_ROLES) return undefined;
  const out: string[] = [];
  for (const key of v) {
    if (typeof key !== "string" || !TEAM_ROLE_RE.test(key)) return undefined;
    if (key === "lead") return undefined; // [lc51 t4b] "lead" is the model-override key: never a role
    if (out.includes(key)) return undefined;
    out.push(key);
  }
  return out;
}

/** The script's catalogue answer: at most 16 entries checked first, each exactly {key, model, lane, available}, unique clean keys. */
export function validCatalogRoles(v: unknown): TeamRole[] | undefined {
  if (!Array.isArray(v) || v.length > TEAM_MAX_ROLES) return undefined; // [lc51 t4b] the catalogue cap stays 16 = TEAM_MAX_ROLES (presets fit the same cap)
  const out: TeamRole[] = [];
  for (const e of v) {
    if (typeof e !== "object" || e === null || Array.isArray(e)) return undefined;
    const r = e as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.length !== 4 && keys.length !== 5) return undefined; // four fields, or the four plus access (B3)
    if (typeof r.key !== "string" || !TEAM_ROLE_RE.test(r.key) || r.key === "") return undefined;
    if (r.key === "lead") return undefined; // [lc51 t4b] the override key is never a catalogue role
    if (typeof r.model !== "string" || r.model.length === 0 || !TEAM_MODEL_RE.test(r.model)) return undefined;
    if (typeof r.lane !== "string" || r.lane.length === 0 || r.lane.length > TEAM_LANE_MAX || LANE_BAD.test(r.lane)) return undefined;
    if (typeof r.available !== "boolean") return undefined;
    let access: TeamRoleAccess | undefined;
    if (keys.length === 5) {
      if (r.access !== "read" && r.access !== "write") return undefined; // optional access (B3), own field only
      access = r.access;
    }
    if (out.some((x) => x.key === r.key)) return undefined; // unique keys
    out.push(access === undefined ? { key: r.key, model: r.model, lane: r.lane, available: r.available } : { key: r.key, model: r.model, lane: r.lane, available: r.available, access });
  }
  return out;
}

/** [lc94-p13] The owner's chosen extras: 1..24 template ids (own safe key shape), no duplicates. */
export function validTeamExtras(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length < 1 || v.length > TEAM_EXTRAS_MAX) return undefined;
  const out: string[] = [];
  for (const id of v) {
    if (typeof id !== "string" || !TEAM_EXTRA_ID_RE.test(id)) return undefined;
    if (id === "lead") return undefined;
    if (out.includes(id)) return undefined;
    out.push(id);
  }
  return out;
}

/** [lc94-p20] One model for every extra: same id shape as team.models values, only with a non-empty extras list. */
export function validTeamExtraModel(v: unknown, extras: readonly string[] | undefined): string | undefined {
  if (extras === undefined || extras.length === 0) return undefined;
  return typeof v === "string" && TEAM_MODEL_RE.test(v) ? v : undefined;
}

/** [lc130-c] One model per extra at start: keys must be the chosen extras, values TEAM_MODEL_RE. */
export function validTeamExtraModels(v: unknown, extras: readonly string[] | undefined): Record<string, string> | undefined {
  if (extras === undefined || extras.length === 0) return undefined;
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return undefined;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length < 1 || keys.length > TEAM_EXTRAS_MAX) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (!extras.includes(k)) return undefined;
    const val = r[k];
    if (typeof val !== "string" || !TEAM_MODEL_RE.test(val)) return undefined;
    out[k] = val;
  }
  return out;
}

/** [lc130-c] Launched models of a team start or a Solo start: key, want, optional got, consistent state. */
export const TEAM_LAUNCH_MODELS_MAX = TEAM_MEMBERS_MAX + 1; // lead + 24 members
export function validLaunchModels(v: unknown): LaunchedModel[] | undefined {
  if (!Array.isArray(v) || v.length > TEAM_LAUNCH_MODELS_MAX) return undefined;
  const out: LaunchedModel[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!Object.hasOwn(v, String(i))) return undefined;
    const raw: unknown = v[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const m = raw as Record<string, unknown>;
    const keys = Object.keys(m);
    if (keys.some((k) => k !== "key" && k !== "want" && k !== "got" && k !== "state")) return undefined;
    if (typeof m.key !== "string" || !TEAM_EXTRA_ID_RE.test(m.key) || seen.has(m.key)) return undefined;
    if (typeof m.want !== "string" || !TEAM_MODEL_RE.test(m.want)) return undefined;
    if (m.state !== "same" && m.state !== "different" && m.state !== "not_reported") return undefined;
    const hasGot = Object.hasOwn(m, "got");
    if (m.state === "not_reported") {
      if (hasGot) return undefined;
    } else {
      if (!hasGot || typeof m.got !== "string" || !TEAM_MODEL_RE.test(m.got)) return undefined;
      if ((m.got === m.want) !== (m.state === "same")) return undefined;
    }
    seen.add(m.key);
    const row: LaunchedModel = { key: m.key, want: m.want, state: m.state };
    if (hasGot) row.got = m.got as string;
    out.push(row);
  }
  return out;
}

const EXTRA_CODES = new Set<string>(TEAM_MEMBER_CODES);
function validExtraResult(v: unknown, seen: Set<string>): TeamExtraResult | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).some((k) => !["id", "ok", "key", "code", "confirmed"].includes(k))) return undefined;
  if (typeof r.id !== "string" || !TEAM_EXTRA_ID_RE.test(r.id) || r.id === "lead" || seen.has(r.id)) return undefined;
  if (typeof r.ok !== "boolean") return undefined;
  let key: string | undefined;
  if (r.key !== undefined) {
    if (typeof r.key !== "string" || !TEAM_ROLE_RE.test(r.key) || r.key === "lead") return undefined;
    key = r.key;
  }
  let code: TeamExtraCode | undefined;
  if (r.code !== undefined) {
    if (typeof r.code !== "string" || !EXTRA_CODES.has(r.code)) return undefined;
    code = r.code as TeamExtraCode;
  }
  if (r.ok ? code !== undefined : code === undefined) return undefined;
  if (r.confirmed !== undefined && (typeof r.confirmed !== "boolean" || !r.ok)) return undefined;
  seen.add(r.id);
  const out: TeamExtraResult = { id: r.id, ok: r.ok };
  if (key !== undefined) out.key = key;
  if (code !== undefined) out.code = code;
  if (r.confirmed !== undefined) out.confirmed = r.confirmed as boolean;
  return out;
}

const REASONS = new Set<TeamReason>(["timeout", "script_failed", "stopped"]);

/** The team step's result: started 0..TEAM_MAX_ROLES, at most TEAM_MAX_ROLES unique role keys failed, reason in the enum or absent, no extras. */
export function validTeamResult(v: unknown): TeamResult | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const allowed = ["started", "failed", "reason", "extras", "models"];
  if (Object.keys(r).some((k) => !allowed.includes(k))) return undefined;
  if (!Number.isSafeInteger(r.started) || (r.started as number) < 0 || (r.started as number) > TEAM_MAX_ROLES) return undefined;
  if (!Array.isArray(r.failed) || r.failed.length > TEAM_MAX_ROLES) return undefined;
  const seen = new Set<string>();
  for (const key of r.failed) {
    if (typeof key !== "string" || !TEAM_ROLE_RE.test(key) || seen.has(key)) return undefined;
    seen.add(key);
  }
  let reason: TeamReason | undefined;
  if (r.reason !== undefined) {
    if (typeof r.reason !== "string" || !REASONS.has(r.reason as TeamReason)) return undefined;
    reason = r.reason as TeamReason;
  }
  let extras: TeamExtraResult[] | undefined;
  if (r.extras !== undefined) {
    if (!Array.isArray(r.extras) || r.extras.length < 1 || r.extras.length > TEAM_EXTRAS_MAX) return undefined;
    const seenIds = new Set<string>();
    extras = [];
    for (const e of r.extras) {
      const x = validExtraResult(e, seenIds);
      if (x === undefined) return undefined;
      extras.push(x);
    }
  }
  let models: LaunchedModel[] | undefined;
  if (r.models !== undefined) {
    models = validLaunchModels(r.models);
    if (models === undefined) return undefined;
  }
  const out: TeamResult = { started: r.started as number, failed: [...r.failed as string[]] };
  if (reason !== undefined) out.reason = reason;
  if (extras !== undefined) out.extras = extras;
  if (models !== undefined) out.models = models;
  return out;
}

/** [lc51] The model overrides: shape only (the allowlist itself is checked at spawn time, T3).
 * A plain object, 1..TEAM_MODELS_MAX entries; each key "lead" or one of roles (own property);
 * each value a string matching TEAM_MODEL_RE. undefined = refuse the whole request. */
export function validTeamModels(v: unknown, roles: readonly string[]): Record<string, string> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length < 1 || keys.length > TEAM_MODELS_MAX) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (k !== "lead" && !roles.includes(k)) return undefined; // hasOwn by construction: Object.keys is own-only
    const val = r[k];
    if (typeof val !== "string" || !TEAM_MODEL_RE.test(val)) return undefined;
    out[k] = val;
  }
  return out;
}

/** The team-only request rule: a name over 41 chars or a path outside TEAM_PATH_RE refuses the whole start (never silently Solo). */
export function teamRequestProblem(name: string, cwd: string): "name" | "path" | undefined {
  if (name.length > TEAM_NAME_MAX) return "name";
  if (!TEAM_PATH_RE.test(cwd)) return "path";
  return undefined;
}
