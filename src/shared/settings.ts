// Shared settings (settings panel spec Rev 2): the palette setting, its enum and the
// settings.json file parser. One source of truth for the server, the client and the tests.
// Nothing here trusts file content: values outside the enum are dropped, warnings are fixed
// strings that never echo what was read.
import { isSessionName } from "../server/ids.ts";
import { QUICK_REPLY_MAX, STARTER_QUICK_REPLIES, validQuickReplies } from "./quickreplies.ts";
import { DEFAULT_QUIET, DEFAULT_SNOOZE, validQuietHours, validSnooze, type QuietHours, type Snooze } from "./quiet.ts";
import { DEFAULT_QUOTA_GUARD, FAILOVERS, validQuotaGuard, type Failover, type QuotaGuard } from "./quotaguard.ts";
import { DEFAULT_BACKGROUNDS, validBackgrounds, type Backgrounds } from "./background.ts";
import { DEFAULT_SESSION_ICONS, validSessionIcons, type SessionIcons } from "./sessionicons.ts";
import { DEFAULT_BUDGETS, validBudgets, type Budgets } from "./budgets.ts";
import { DEFAULT_TEAM_PRESETS, validTeamPresets, type TeamPreset } from "./teampresets.ts";
import { DEFAULT_OWNER, validOwner, type Owner } from "./owner.ts";
import { DEFAULT_MODEL_DEFAULT, validModelDefault, type ModelDefault } from "./launchmodels.ts";

export const PALETTE_IDS = ["auto", "light", "dark", "contrast"] as const;
export type PaletteId = (typeof PALETTE_IDS)[number];

/** PERMANENT: settings.json may hold teal/graphite forever; the file parser maps them to dark silently (no rewrite). */
export const LEGACY_PALETTES = { teal: "dark", graphite: "dark" } as const;
const legacyPalette = (v: string): PaletteId | undefined =>
  Object.hasOwn(LEGACY_PALETTES, v) ? LEGACY_PALETTES[v as keyof typeof LEGACY_PALETTES] : undefined;

// Alert delay (alert delay spec): how long the lead must stay finished before the phone
// buzzes. Fixed enum of minutes; "0" restores today's immediate (3 s debounce) behaviour.
export const ALERT_DELAY_IDS = ["0", "1", "2", "5", "10", "15"] as const;
export type AlertDelayId = (typeof ALERT_DELAY_IDS)[number];

// --- the settings.put validator table (settings put groundwork) --------------------------------

/** Validation context: `file` marks the file parser (lists may drop duplicates instead of refusing). */
export interface PutCtx {
  nowMs: number;
  file?: boolean;
}

export interface PutDef<T> {
  default: T;
  valid(v: unknown, c: PutCtx): T | undefined;
  equal(a: T, b: T): boolean;
  audit(v: T): Record<string, string | number>;
}

export interface DecisionAlerts { readonly ask: boolean; readonly result: boolean }
export const DEFAULT_DECISION_ALERTS: DecisionAlerts = Object.freeze({ ask: false, result: false });

/** Every key that travels over `settings.put` (later tasks add their lines here). */
export interface PutValues {
  usageAlert: { readonly on: boolean };
  decisionAlerts: DecisionAlerts; // [lc113-a2] opt-in push alerts for open questions and ready results
  quickReplies: readonly string[];
  snooze: Snooze;
  quietHours: QuietHours;
  quotaGuard: QuotaGuard;
  quotaFailover: Failover;
  backgrounds: Backgrounds;
  sessionIcons: SessionIcons; // [lc126] session name -> own picture id
  budgets: Budgets; // [lc55] monthly spend limits per herdr session
  teamPresets: readonly TeamPreset[]; // [lc85-e2] saved team presets
  owner: Owner; // [lc90-t3] owner name and avatar picture
  modelDefault: ModelDefault; // [lc130-c] the Relay default model: unset = v0.6.0 behaviour
}
export type PutKey = keyof PutValues;

/** The one table used by the file parser, the wire parser and the client. */
export const PUT_TABLE: { readonly [K in PutKey]: PutDef<PutValues[K]> } = {
  usageAlert: {
    default: Object.freeze({ on: true }),
    valid: (v): PutValues["usageAlert"] | undefined => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
      const r = v as Record<string, unknown>;
      if (Object.keys(r).length !== 1 || typeof r.on !== "boolean") return undefined; // exactly the key `on`
      return Object.freeze({ on: r.on });
    },
    equal: (a, b) => a.on === b.on,
    audit: (v) => ({ on: v.on ? 1 : 0 }),
  },
  decisionAlerts: {
    default: DEFAULT_DECISION_ALERTS,
    valid: (v): PutValues["decisionAlerts"] | undefined => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
      const r = v as Record<string, unknown>;
      if (Object.keys(r).length !== 2 || typeof r.ask !== "boolean" || typeof r.result !== "boolean") return undefined;
      return Object.freeze({ ask: r.ask, result: r.result });
    },
    equal: (a, b) => a.ask === b.ask && a.result === b.result,
    audit: (v) => ({ ask: v.ask ? 1 : 0, result: v.result ? 1 : 0 }),
  },
  quickReplies: {
    default: STARTER_QUICK_REPLIES,
    valid: (v, c) => validQuickReplies(v, c.file === true), // the file parser dedupes, the wire refuses
    equal: (a, b) => a.join("\n") === b.join("\n"), // stored texts contain no newlines
    audit: (v) => ({ count: v.length }),
  },
  snooze: {
    default: DEFAULT_SNOOZE,
    valid: (v, c) => validSnooze(v, c.nowMs), // the past and over 7 days normalise to 0, never refused
    equal: (a, b) => a.until === b.until,
    audit: (v) => ({ until: v.until }),
  },
  quietHours: {
    default: DEFAULT_QUIET,
    valid: (v) => validQuietHours(v),
    equal: (a, b) => a.on === b.on && a.from === b.from && a.to === b.to && a.tz === b.tz,
    audit: (v) => ({ on: v.on ? 1 : 0, from: v.from, to: v.to }), // never the tz
  },
  quotaGuard: {
    default: DEFAULT_QUOTA_GUARD,
    valid: (v) => validQuotaGuard(v),
    equal: (a, b) => a.on === b.on && a.percent === b.percent,
    audit: (v) => ({ on: v.on ? 1 : 0, percent: v.percent }),
  },
  quotaFailover: {
    default: "return",
    valid: (v): PutValues["quotaFailover"] | undefined => ((FAILOVERS as readonly unknown[]).includes(v) ? (v as Failover) : undefined),
    equal: (a, b) => a === b,
    audit: (v) => ({ mode: v }),
  },
  backgrounds: {
    default: DEFAULT_BACKGROUNDS,
    valid: (v) => validBackgrounds(v),
    // whole-value put: a canonical JSON with sorted session keys, so a rebuilt key order
    // (or another device's push) is still the same value
    equal: (a, b) => JSON.stringify(canonBackgrounds(a)) === JSON.stringify(canonBackgrounds(b)),
    audit: (v) => ({ count: Object.keys(v.sessions).length }),
  },
  sessionIcons: {
    default: DEFAULT_SESSION_ICONS,
    valid: (v) => validSessionIcons(v),
    // whole-value put: canonical JSON with sorted session names, so a rebuilt key order is the same value
    equal: (a, b) => JSON.stringify(canonSessionIcons(a)) === JSON.stringify(canonSessionIcons(b)),
    audit: (v) => ({ count: Object.keys(v).length }), // counts only, never names or ids
  },
  budgets: {
    default: DEFAULT_BUDGETS,
    valid: (v, c) => validBudgets(v, c.nowMs, c.file === true), // a future `until` drops only itself when read from the file
    equal: (a, b) => JSON.stringify(canonBudgets(a)) === JSON.stringify(canonBudgets(b)),
    audit: (v) => ({ count: Object.keys(v.sessions).length }), // counts only, never names or amounts
  },
  teamPresets: {
    default: DEFAULT_TEAM_PRESETS,
    valid: (v) => validTeamPresets(v), // strict for file and wire; models keys are canonicalised
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b), // order is part of the value
    audit: (v) => ({ count: v.length }), // counts only, never names, roles or models
  },
  owner: {
    default: DEFAULT_OWNER,
    valid: (v) => validOwner(v),
    equal: (a, b) => a.name === b.name && a.avatar === b.avatar,
    audit: (v) => ({ name: v.name === "" ? 0 : 1, avatar: v.avatar === "" ? 0 : 1 }), // presence only, never the name or the v
  },
  modelDefault: {
    default: DEFAULT_MODEL_DEFAULT,
    valid: (v) => validModelDefault(v),
    equal: (a, b) => a.mode === b.mode && (a.mode !== "model" || (b.mode === "model" && a.ref === b.ref)),
    audit: (v) => ({ mode: v.mode }), // the mode only, never the ref
  },
};

/** Session keys sorted: the canonical form of a `budgets` value for equality. */
const canonBudgets = (v: Budgets): unknown => Object.keys(v.sessions).sort().map((k) => [k, v.sessions[k].limit, v.sessions[k].until ?? ""]);

/** Session keys sorted: the canonical form of a `sessionIcons` value for equality. */
const canonSessionIcons = (v: SessionIcons): Record<string, string> =>
  Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));

/** Session keys sorted: the canonical form of a `backgrounds` value for equality. */
const canonBackgrounds = (v: Backgrounds): unknown => ({
  default: v.default,
  sessions: Object.fromEntries(Object.keys(v.sessions).sort().map((k) => [k, v.sessions[k]])),
});

/** Own-property lookup only: `__proto__`, `constructor` and `toString` never reach the table. */
export function isPutKey(k: unknown): k is PutKey {
  return typeof k === "string" && Object.hasOwn(PUT_TABLE, k);
}

/** Validate one put; the result carries the narrowed, frozen value. */
export function validPut(key: unknown, value: unknown, c: PutCtx): { key: PutKey; value: PutValues[PutKey] } | undefined {
  if (!isPutKey(key)) return undefined;
  const v = PUT_TABLE[key].valid(value, c);
  return v === undefined ? undefined : { key, value: v };
}

const tableDefaults = (): PutValues => {
  const out = {} as Record<PutKey, unknown>;
  for (const k of Object.keys(PUT_TABLE) as PutKey[]) out[k] = PUT_TABLE[k].default;
  return out as PutValues;
};

/** The table's equal through the union index (TS cannot correlate the key on its own). */
export function putEqual(key: PutKey, a: PutValues[PutKey], b: PutValues[PutKey]): boolean {
  return (PUT_TABLE[key] as PutDef<PutValues[PutKey]>).equal(a, b);
}

/** Audit one stored put value; the correlated entry lookup TS cannot do through the union index. */
export function auditPut(key: PutKey, v: PutValues[PutKey]): Record<string, string | number> {
  return (PUT_TABLE[key] as PutDef<PutValues[PutKey]>).audit(v);
}


export interface Settings extends PutValues {
  palette: PaletteId;
  alertDelay: AlertDelayId;
  sessionOrder: readonly string[]; // session order spec: the owner's sidebar order, [] = automatic
}

// the table defaults are picked up dynamically: a later task adds one PutValues line and one
// PUT_TABLE entry, and DEFAULT_SETTINGS gains the key without touching this line
export const DEFAULT_SETTINGS: Settings = Object.freeze({ palette: "auto", alertDelay: "2", sessionOrder: Object.freeze([]), ...tableDefaults() });

// The session order cap (session order spec): at most 200 names, ~13 KB worst case, far under the 64 KiB file cap.
export const SESSION_ORDER_MAX = 200;

/**
 * Validate a session order (session order spec). Array-ness and length are checked BEFORE
 * any element is touched; every element must be a session name. Duplicates refuse the value
 * unless `dedupe` (the file parser keeps the first). Returns a frozen copy, or undefined.
 */
export function validSessionOrder(v: unknown, dedupe?: boolean): readonly string[] | undefined {
  if (!Array.isArray(v) || v.length > SESSION_ORDER_MAX) return undefined;
  const out: string[] = [];
  for (const name of v) {
    if (!isSessionName(name)) return undefined;
    if (out.includes(name)) {
      if (dedupe) continue; // the first stays
      return undefined;
    }
    out.push(name);
  }
  return Object.freeze(out);
}

/** The finished-alert delay in ms: "0" -> 0 (the notifier's 3 s debounce), else minutes. */
export function alertDelayMs(s: Pick<Settings, "alertDelay">): number {
  return s.alertDelay === "0" ? 0 : Number(s.alertDelay) * 60_000;
}

// label: shown in the panel and the radio card; note: one line under it;
// statusBar: the palette's --bg, for the <meta name="theme-color"> (css tests assert they match).
const STATUS_LIGHT = "#fffcfa";
const STATUS_DARK = "#101114";
export const PALETTES: Record<PaletteId, { label: string; note: string; statusBar: string; statusBarDark?: string }> = Object.freeze({
  auto: Object.freeze({
    label: "Auto (follow the device)",
    note: "Follows your device's light or dark look.",
    statusBar: STATUS_LIGHT, // auto = the LIGHT value
    statusBarDark: STATUS_DARK,
  }),
  light: Object.freeze({
    label: "Light",
    note: "Warm light background with dark text.",
    statusBar: STATUS_LIGHT,
  }),
  dark: Object.freeze({
    label: "Dark",
    note: "The familiar dark look.",
    statusBar: STATUS_DARK,
  }),
  contrast: Object.freeze({
    label: "High contrast",
    note: "Black and white with strong accent colors.",
    statusBar: "#000000",
  }),
});

export const MAX_SETTING_VALUE_CHARS = 32;
const PALETTE_SET = new Set<string>(PALETTE_IDS);
const ALERT_DELAY_SET = new Set<string>(ALERT_DELAY_IDS);

const isStr = (v: unknown): v is string => typeof v === "string";

/**
 * Validate one setting from an untrusted client message or the settings file.
 * Returns the narrowed setting, or undefined when the key is unknown or the value is not
 * a string of at most 32 chars in the key's enum.
 */
export function validateSetting(
  key: unknown,
  value: unknown,
): { key: "palette"; value: PaletteId } | { key: "alertDelay"; value: AlertDelayId } | undefined {
  if (typeof key !== "string" || !isStr(value)) return undefined;
  if (value.length === 0 || value.length > MAX_SETTING_VALUE_CHARS) return undefined;
  if (key === "palette") {
    if (PALETTE_SET.has(value)) return { key: "palette", value: value as PaletteId };
    // legacy accepted for one release (old open tabs); remove with the release after T6
    const legacy = legacyPalette(value);
    if (legacy !== undefined) return { key: "palette", value: legacy };
  }
  if (key === "alertDelay" && ALERT_DELAY_SET.has(value)) return { key: "alertDelay", value: value as AlertDelayId };
  return undefined;
}

const CORRUPT_WARNING = "settings.json is missing, corrupt, unreadable or holds an unknown value; using defaults";

/** The file parser's palette reader: new ids plus the PERMANENT legacy map, silently. */
const filePalette = (v: unknown): PaletteId | undefined => {
  if (typeof v !== "string") return undefined;
  if (PALETTE_SET.has(v)) return v as PaletteId;
  return legacyPalette(v); // PERMANENT: the file may hold teal/graphite forever, no warning
};

/**
 * Parse the settings file's text. Always returns fresh settings (defaults when anything is
 * off) plus one fixed-reason warning when the file could not be honored. Unknown keys are
 * dropped; an object with NO known key is well-formed and silently gives defaults.
 * Each known key is read independently: an unknown value of one key falls back to that
 * key's default and warns, but does not reset the other key. The PUT_TABLE keys are looped
 * after the fixed ones: a missing key keeps its default silently, an invalid one resets only
 * that key and sets the one fixed warning; the file parser passes `file: true` (lists drop
 * duplicates instead of refusing).
 * The warning never contains the file's content.
 */
export function parseSettingsFile(text: string, nowMs: number = Date.now()): { settings: Settings; warning?: string } {
  const defaults = (): Settings => ({ ...DEFAULT_SETTINGS });
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return { settings: defaults(), warning: CORRUPT_WARNING };
  }
  if (typeof m !== "object" || m === null || Array.isArray(m)) {
    return { settings: defaults(), warning: CORRUPT_WARNING };
  }
  const rec = m as Record<string, unknown>;
  const tableKeys = Object.keys(PUT_TABLE) as PutKey[];
  if (rec.palette === undefined && rec.alertDelay === undefined && rec.sessionOrder === undefined && !tableKeys.some((k) => rec[k] !== undefined)) return { settings: defaults() }; // no known key: defaults, no warning
  const out = defaults();
  let warned = false;
  const p = rec.palette !== undefined ? filePalette(rec.palette) : undefined;
  if (p !== undefined) out.palette = p;
  else if (rec.palette !== undefined) warned = true;
  const d = rec.alertDelay !== undefined ? validateSetting("alertDelay", rec.alertDelay) : undefined;
  if (d !== undefined && d.key === "alertDelay") out.alertDelay = d.value;
  else if (rec.alertDelay !== undefined) warned = true;
  // the file parser dedupes an order (a stale duplicate is not corruption), the wire never does
  const o = rec.sessionOrder !== undefined ? validSessionOrder(rec.sessionOrder, true) : undefined;
  if (o !== undefined) out.sessionOrder = o;
  else if (rec.sessionOrder !== undefined) warned = true;
  for (const k of tableKeys) {
    if (rec[k] === undefined) continue; // missing: the default stays, silently
    const v = PUT_TABLE[k].valid(rec[k], { nowMs, file: true });
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
    else warned = true; // invalid: only this key resets, with the one fixed warning
  }
  return warned ? { settings: out, warning: CORRUPT_WARNING } : { settings: out }; // unknown keys are simply not copied
}
