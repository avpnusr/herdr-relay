// The model facts of one agent [lc76 MODEL RULES]: ONE source for tile, active card, list and drawer header. The logo comes from the CONFIRMED access provider only, never from a model name;
// a configured or a last used model is only ever text. The strings are agent-writable (secrules 20): display only. Pure.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { PaneModel, ThreadSwitch } from "../../../src/shared/teamfeed.ts";
import { providerKey, type MarkKey } from "../ui/providermark.ts";
import { modelChip } from "./modelview.ts";
import { clock } from "./threadview.ts";

export interface ModelFacts {
  /** closed result of providerKey(): the only thing a logo, class or colour may come from (secrules 19) */
  mark: MarkKey;
  /** the confirmed access provider id, "" when nothing is confirmed */
  provider: string;
  /** the confirmed model */
  model?: { id: string; short: string };
  /** the configured id: shown while nothing is confirmed, or when the confirmed model really differs */
  configured?: string;
  /** what the timeline saw last; only while nothing is confirmed */
  lastUsed?: string;
  /** "Fallback, normally …": a confirmed switch away from `home` */
  fallback?: string;
  /** a requested switch, in words [lc90-t9]; never shown as the model */
  pending?: string;
  /** the reserved model line of a card */
  line: { text: string; confirmed: boolean };
}

const shortOf = (id: string): string => modelChip(id.slice(id.indexOf("/") + 1)).short;
const norm = (s: string): string => s.trim().toLowerCase();

/** A provider is named by its real id everywhere (it matters for billing) [lc90-t18]; the logo comes from the same id. */
export function modelFacts(pane: PaneModel | undefined, configured: string | undefined, lastUsed?: string): ModelFacts {
  const used = pane?.used;
  const next = pane?.pending;
  const pending = next !== undefined && (next.provider !== used?.provider || next.model !== used.model) ? `Changes to ${modelChip(next.model).short} after this task` : undefined;
  if (used === undefined) {
    return {
      ...(pending !== undefined ? { pending } : {}),
      mark: "letter", provider: "",
      ...(configured !== undefined ? { configured } : {}), ...(lastUsed !== undefined ? { lastUsed } : {}),
      line: { text: configured !== undefined ? `Configured: ${shortOf(configured)}` : "Not confirmed", confirmed: false },
    };
  }
  const home = pane?.home;
  const fallback = home !== undefined && (home.provider !== used.provider || home.model !== used.model) ? `Fallback, normally ${modelChip(home.model).short} (${home.provider})` : undefined;
  const differs = configured !== undefined && fallback === undefined && norm(configured) !== norm(used.model) && norm(configured) !== norm(`${used.provider}/${used.model}`);
  const short = modelChip(used.model).short;
  return {
    mark: providerKey(used.provider), provider: used.provider, model: { id: used.model, short },
    ...(differs ? { configured } : {}), ...(fallback !== undefined ? { fallback } : {}), ...(pending !== undefined ? { pending } : {}),
    line: { text: short, confirmed: true },
  };
}

/** The configured model of a role in `.herdr-team/state.json`, as the queue answer carries it. */
export function configuredModelOf(queue: QueueAnswer | undefined, role: string): string | undefined {
  if (queue?.state !== "ok") return undefined;
  return queue.roles?.find((r) => norm(r.role) === norm(role))?.model;
}

/** The recorded model switches of one agent [lc89], newest first. The provider by its real id, as the rest of the drawer [lc90-t14]. A direction is worded only when the record has one. */
export function switchRows(switches: readonly ThreadSwitch[], now: number): { when: string; text: string; direction: "fallback" | "back home" | "changed through Relay" | undefined }[] {
  return [...switches].reverse().map((s) => ({ when: clock(s.at, now), text: `${s.provider} · ${s.model}`, direction: s.direction === "home" ? "back home" : s.direction === "owner" ? "changed through Relay" : s.direction }));
}

export interface Mismatch {
  running: { provider: string; model: string };
  configured: { provider?: string; model: string };
  /** the configured string as recorded */
  ref: string;
  /** only from a switch record of the running model */
  reason?: string;
}

/** [lc94-p10b] The confirmed running model against the configured one; undefined when they agree or either is not known. */
export function mismatchOf(used: { provider: string; model: string } | undefined, configured: string | undefined, switches: readonly ThreadSwitch[] | undefined, now: number): Mismatch | undefined {
  if (used === undefined || configured === undefined || norm(configured) === norm(used.model) || norm(configured) === norm(`${used.provider}/${used.model}`)) return undefined;
  const cut = configured.indexOf("/");
  const last = (switches ?? []).filter((s) => s.provider === used.provider && s.model === used.model).sort((a, b) => a.at - b.at).at(-1);
  const reason = last === undefined || last.direction === "home" ? undefined
    : last.direction === "owner" ? `You switched it here at ${clock(last.at, now)}.`
      : last.direction === "fallback" ? `Fell back after an error at ${clock(last.at, now)}.` : "Changed outside Herdr Relay.";
  return {
    running: { provider: used.provider, model: used.model },
    configured: cut > 0 ? { provider: configured.slice(0, cut), model: configured.slice(cut + 1) } : { model: configured },
    ref: configured,
    ...(reason !== undefined ? { reason } : {}),
  };
}
