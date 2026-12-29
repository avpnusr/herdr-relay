// [lc130-c] The one launch-model resolver: which model a lead, role, specialist, member or Solo
// session gets, from the four levels (explicit choice, saved preset, Relay default, Pi default).
// Browser-safe: pure, no node: imports. The browser shows the result and sends exactly that ref;
// once a default is chosen the server never fills a gap by itself.
import { TEAM_MODEL_RE } from "./team.ts";
export type { LaunchedModel } from "./team.ts";
import { THREAD_PROVIDER_RE } from "./teamfeed.ts";
import type { ModelList } from "./models.ts";

export const MODEL_SOURCE = ["choice", "preset", "template", "relay", "pi", "builtin"] as const;
export type ModelSource = (typeof MODEL_SOURCE)[number];
export const MODEL_PROBLEMS = ["not_listed", "twin", "bad_id", "no_default", "not_checked"] as const;
export type ModelProblem = (typeof MODEL_PROBLEMS)[number];

/** The Relay default model (settings.put `modelDefault`): unset = v0.6.0 behaviour. */
export type ModelDefault = { mode: "unset" } | { mode: "pi" } | { mode: "model"; ref: string };
export const DEFAULT_MODEL_DEFAULT: ModelDefault = Object.freeze({ mode: "unset" });

/** One slot's effective model. `key`: lead | solo | role | template id.
 *  A slot with `problem` is kept (never dropped) and blocks Start.
 *  For a Solo slot with `source: "pi"`, no flag is sent: `ref` is only the expected Pi default at start. */
export interface EffectiveModel {
  key: string;
  ref?: string;
  source: ModelSource;
  problem?: ModelProblem;
}

export type LaunchSlotKind = "lead" | "role" | "specialist" | "member" | "solo";

/** One slot to resolve. `kind` selects the fallback row of the design table:
 *  lead | role: choice > preset > (unset: role table | pi: pi default | model: relay ref).
 *  specialist (an extra at start): choice > template > (unset: no model as today | pi: pi default | model: relay ref).
 *  member (added later): choice > template > (unset/pi: pi default | model: relay ref).
 *  solo: choice > (unset: no flag | pi: no flag, expected pi default | model: relay ref). */
export interface LaunchSlot {
  readonly key: string;
  readonly kind: LaunchSlotKind;
  /** Explicit choice for this start. */
  readonly choice?: string;
  /** Saved preset override (lead and table roles only). */
  readonly preset?: string;
  /** A template's own model (specialists at start, members added later). */
  readonly template?: string;
  /** The role-table model of the launcher. */
  readonly builtin?: string;
}

export interface LaunchInput {
  readonly default: ModelDefault;
  readonly slots: readonly LaunchSlot[];
  /** The model list from the probe; absent = none read. */
  readonly list?: ModelList;
  /** The list is older than 5 minutes: its refs count as not checked. */
  readonly stale?: true;
  /** Container launch (team or Solo): the role tables run as v0.6.0; Solo uses pi's default inside. */
  readonly container?: true;
}

/** Split a `provider/id` ref at the first slash (ids may contain slashes). Undefined when either side is empty. */
export function splitLaunchRef(ref: string): { provider: string; id: string } | undefined {
  if (typeof ref !== "string") return undefined;
  const i = ref.indexOf("/");
  if (i <= 0 || i === ref.length - 1) return undefined;
  return { provider: ref.slice(0, i), id: ref.slice(i + 1) };
}

/** The ref shape the launcher and the probe share (same rule as startable): provider pattern and TEAM_MODEL_RE. */
export function validLaunchRef(ref: unknown): ref is string {
  if (typeof ref !== "string" || !TEAM_MODEL_RE.test(ref)) return false;
  const s = splitLaunchRef(ref);
  return s !== undefined && THREAD_PROVIDER_RE.test(s.provider) && TEAM_MODEL_RE.test(s.id);
}

/** Strict ModelDefault: exactly one of the three modes; a model ref must have the launch shape. Frozen copy or undefined. */
export function validModelDefault(v: unknown): ModelDefault | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r);
  if (r.mode === "unset" || r.mode === "pi") return keys.length === 1 ? Object.freeze({ mode: r.mode }) : undefined;
  if (r.mode === "model") {
    if (keys.length !== 2 || !Object.hasOwn(r, "ref") || !validLaunchRef(r.ref)) return undefined;
    return Object.freeze({ mode: "model", ref: r.ref });
  }
  return undefined;
}

/** Why a ref cannot start against `list`: shape, no/stale list, twin, missing. Undefined = startable (same rule as models.startable). */
export function launchProblem(list: ModelList | undefined, ref: string, stale?: boolean): ModelProblem | undefined {
  if (!validLaunchRef(ref)) return "bad_id";
  if (list === undefined || stale === true) return "not_checked";
  const { provider, id } = splitLaunchRef(ref)!;
  const lower = ref.toLowerCase();
  let exact = 0;
  let clash = 0;
  for (const m of list.models) {
    if (m.p === provider && m.id === id) exact++;
    if (`${m.p}/${m.id}`.toLowerCase() === lower) clash++;
  }
  if (exact > 0 && clash === 1) return undefined;
  if (clash > 1) return "twin";
  return "not_listed";
}

/** pi's listed default as an exact ref; `unknown/unknown`, an unreadable default or a bad shape count as none. */
function piDefaultRef(list: ModelList | undefined): string | undefined {
  const d = list?.default;
  if (d === undefined || d.p === "unknown" || d.id === "unknown") return undefined;
  const ref = `${d.p}/${d.id}`;
  return validLaunchRef(ref) ? ref : undefined;
}

/** A container team in `pi` or `model` mode is refused by the caller with a reason; `unset` keeps it as v0.6.0. */
export function containerTeamRefused(d: ModelDefault): boolean {
  return d.mode !== "unset";
}

/** Resolve every slot in order; a chosen or saved ref that is gone stays in its slot, marked with its problem. */
export function resolveLaunch(input: LaunchInput): EffectiveModel[] {
  return input.slots.map((s) => resolveSlot(input, s));
}

function resolveSlot(input: LaunchInput, s: LaunchSlot): EffectiveModel {
  const list = input.stale === true ? undefined : input.list;
  const checked = (ref: string, source: ModelSource): EffectiveModel => {
    const problem = launchProblem(input.list, ref, input.stale === true);
    return problem === undefined ? { key: s.key, ref, source } : { key: s.key, ref, source, problem };
  };
  const piFallback = (needsModel: boolean): EffectiveModel => {
    const ref = piDefaultRef(input.list);
    if (ref === undefined) return needsModel ? { key: s.key, source: "pi", problem: "no_default" } : { key: s.key, source: "pi" };
    if (!needsModel) {
      // Solo passes no flag anyway: the expected ref is shown only when it is startable in a fresh list
      return list === undefined || launchProblem(list, ref) !== undefined ? { key: s.key, source: "pi" } : { key: s.key, ref, source: "pi" };
    }
    if (list === undefined) return { key: s.key, ref, source: "pi", problem: "not_checked" };
    if (launchProblem(list, ref) !== undefined) return { key: s.key, source: "pi", problem: "no_default" };
    return { key: s.key, ref, source: "pi" };
  };
  const relayFallback = (): EffectiveModel => {
    const ref = input.default.mode === "model" ? input.default.ref : undefined;
    return ref === undefined ? { key: s.key, source: "relay", problem: "no_default" } : checked(ref, "relay");
  };
  const legacyFallback = (): EffectiveModel => (s.builtin !== undefined ? { key: s.key, ref: s.builtin, source: "builtin" } : { key: s.key, source: "builtin" });

  // container launches: as v0.6.0; a pi/model team is refused before resolve (containerTeamRefused),
  // and Solo inside a container always lets the container's pi decide (no host flag is ever passed).
  if (input.container === true) {
    if (s.kind === "solo") return { key: s.key, source: input.default.mode === "unset" ? "builtin" : "pi" };
    if (s.kind === "lead" || s.kind === "role") return legacyFallback();
    return legacyFallback();
  }

  if (s.kind === "solo") {
    if (s.choice !== undefined) return checked(s.choice, "choice");
    if (input.default.mode === "unset") return { key: s.key, source: "builtin" };
    if (input.default.mode === "pi") return piFallback(false);
    return relayFallback();
  }

  if (s.kind === "lead" || s.kind === "role") {
    if (s.choice !== undefined) return checked(s.choice, "choice");
    if (s.preset !== undefined) return checked(s.preset, "preset");
    if (input.default.mode === "unset") return legacyFallback();
    if (input.default.mode === "pi") return piFallback(true);
    return relayFallback();
  }

  // specialist (extra at start) and member (added later)
  if (s.choice !== undefined) return checked(s.choice, "choice");
  if (s.template !== undefined) return checked(s.template, "template");
  if (s.kind === "specialist" && input.default.mode === "unset") return { key: s.key, source: "builtin" }; // as today: no model
  if (input.default.mode === "model") return relayFallback();
  return piFallback(true); // pi mode, and unset for a member added later (pi default as today)
}
