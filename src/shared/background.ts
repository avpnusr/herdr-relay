// Shared background choices (terminal backgrounds spec rev 2, T1): the per-session choice
// model behind the `backgrounds` settings key. Nothing here trusts client input: the validator
// reads the length caps first, every session key must be a session name, and the output map
// has a NULL prototype so `constructor`/`toString`/`valueOf` entries can never shadow anything.
// Bundled for the browser: imports only isSessionName, like settings.ts.
import { isSessionName } from "../server/ids.ts";

export const BG_DIMS = ["subtle", "medium", "strong"] as const;
export type BgDim = (typeof BG_DIMS)[number];
export const BG_PRESET_IDS = [1, 2, 3, 4] as const;
export type BgPresetId = (typeof BG_PRESET_IDS)[number];

export type BgChoice =
  | { readonly kind: "none" }
  | { readonly kind: "preset"; readonly id: BgPresetId; readonly dim: BgDim }
  | { readonly kind: "image"; readonly v: string; readonly dim: BgDim };

export interface Backgrounds {
  readonly default: BgChoice;
  readonly sessions: Readonly<Record<string, BgChoice>>;
}

export const BG_MAX_SESSIONS = 64;
export const BG_V_RE = /^[0-9a-f]{16}$/;

/** A PLAIN frozen empty map (not null-prototype) so JSON round trips deepEqual it. */
export const DEFAULT_BACKGROUNDS: Backgrounds = Object.freeze({
  default: Object.freeze({ kind: "none" }),
  sessions: Object.freeze({} as Record<string, BgChoice>),
});

const isDim = (v: unknown): v is BgDim => typeof v === "string" && (BG_DIMS as readonly string[]).includes(v);
const isPresetId = (v: unknown): v is BgPresetId => typeof v === "number" && Number.isInteger(v) && (BG_PRESET_IDS as readonly number[]).includes(v);

/**
 * One choice, exactly the keys of its kind (none: 1; preset/image: 3, dim required).
 * Returns a frozen copy, or undefined for anything else.
 */
export function validBgChoice(v: unknown): BgChoice | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (r.kind === "none") {
    if (Object.keys(r).length !== 1) return undefined;
    return Object.freeze({ kind: "none" });
  }
  if (r.kind === "preset" || r.kind === "image") {
    if (Object.keys(r).length !== 3) return undefined;
    if (!isDim(r.dim)) return undefined;
    if (r.kind === "preset") {
      if (!isPresetId(r.id)) return undefined;
      return Object.freeze({ kind: "preset", id: r.id, dim: r.dim });
    }
    if (typeof r.v !== "string" || !BG_V_RE.test(r.v)) return undefined;
    return Object.freeze({ kind: "image", v: r.v, dim: r.dim });
  }
  return undefined;
}

/**
 * The whole `backgrounds` value: exactly the keys `default` and `sessions`. The 64-entry cap
 * is checked on Object.keys(...).length BEFORE any entry value is read; every session key must
 * pass isSessionName BEFORE it is assigned into the returned null-prototype, frozen map.
 */
export function validBackgrounds(v: unknown): Backgrounds | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length !== 2 || !keys.includes("default") || !keys.includes("sessions")) return undefined;
  const sess = r.sessions;
  if (typeof sess !== "object" || sess === null || Array.isArray(sess)) return undefined;
  const names = Object.keys(sess); // the cap first: no entry value is read before this passes
  if (names.length > BG_MAX_SESSIONS) return undefined;
  const def = validBgChoice(r.default);
  if (def === undefined) return undefined;
  const out: Record<string, BgChoice> = Object.create(null);
  for (const name of names) {
    if (!isSessionName(name)) return undefined;
    const c = validBgChoice((sess as Record<string, unknown>)[name]);
    if (c === undefined) return undefined;
    out[name] = c;
  }
  return Object.freeze({ default: def, sessions: Object.freeze(out) });
}

/** The choice a session sees: its own entry (Object.hasOwn, never a prototype function), else the default. */
export function effectiveChoice(b: Backgrounds, session: string | undefined): BgChoice {
  return session !== undefined && Object.hasOwn(b.sessions, session) ? b.sessions[session] : b.default;
}

/** "/api/bg?v=<v>" only for a valid v (root-absolute), else undefined. */
export function bgImageUrl(v: unknown): string | undefined {
  return typeof v === "string" && BG_V_RE.test(v) ? `/api/bg?v=${v}` : undefined;
}

/** Every `v` referenced by the default and the sessions (the server GC input). */
export function bgReferenced(b: Backgrounds): ReadonlySet<string> {
  const out = new Set<string>();
  if (b.default.kind === "image") out.add(b.default.v);
  for (const c of Object.values(b.sessions)) if (c.kind === "image") out.add(c.v);
  return out;
}