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
// [lc51] the built-in allowlist (Global Constraints): pattern alone is not enough, a model id must be on this list
// before it reaches an argv (the catalogue's own defaults are always allowed too)
export const TEAM_ALLOWED_MODELS: readonly string[] = [
  "claude-bridge/claude-sonnet-5-6", "claude-bridge/claude-opus-5-6", "claude-bridge/claude-sonnet-5-5", "claude-bridge/claude-opus-5-5",
  "ollama-cloud/glm-5.3-flash", "ollama-cloud/glm-5.3",
  "ollama-cloud/minimax-m3.1-flash", "ollama-cloud/deepseek-v4.1-flash", "ollama-cloud/deepseek-v4.1-flash:1214",
  "ollama-cloud/kimi-k3.1-pro",
  "radius/glm-5.3-flash", "radius/glm-5.3", "radius/deepseek-v4.1-flash", "radius/kimi-k3.1-pro",
];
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
/** The post-run costs every child deadline must keep: kill + grace + refresh + margin. */
export const TEAM_POST_RUN_MS = TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS;

export const TEAM_WHY = ["off", "roles", "name", "path", "coord", "state_exists", "tracked", "foreign", "git_error", "cap", "rate", "model"] as const;
export type TeamWhy = (typeof TEAM_WHY)[number];
export type TeamReason = "timeout" | "script_failed" | "stopped";

export interface TeamRole { key: string; model: string; lane: string; available: boolean }
export interface TeamRequest { roles: string[]; models?: Record<string, string> } // [lc51] optional model overrides
export interface TeamResult { started: number; failed: string[]; reason?: TeamReason }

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
    if (Object.keys(r).length !== 4) return undefined; // exactly the four fields
    if (typeof r.key !== "string" || !TEAM_ROLE_RE.test(r.key) || r.key === "") return undefined;
    if (r.key === "lead") return undefined; // [lc51 t4b] the override key is never a catalogue role
    if (typeof r.model !== "string" || r.model.length === 0 || !TEAM_MODEL_RE.test(r.model)) return undefined;
    if (typeof r.lane !== "string" || r.lane.length === 0 || r.lane.length > TEAM_LANE_MAX || LANE_BAD.test(r.lane)) return undefined;
    if (typeof r.available !== "boolean") return undefined;
    if (out.some((x) => x.key === r.key)) return undefined; // unique keys
    out.push({ key: r.key, model: r.model, lane: r.lane, available: r.available });
  }
  return out;
}

const REASONS = new Set<TeamReason>(["timeout", "script_failed", "stopped"]);

/** The team step's result: started 0..TEAM_MAX_ROLES, at most TEAM_MAX_ROLES unique role keys failed, reason in the enum or absent, no extras. */
export function validTeamResult(v: unknown): TeamResult | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const allowed = ["started", "failed", "reason"];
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
  return reason === undefined ? { started: r.started as number, failed: [...r.failed as string[]] } : { started: r.started as number, failed: [...r.failed as string[]], reason };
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
