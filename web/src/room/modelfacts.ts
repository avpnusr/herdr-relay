// The model facts of one agent [lc76 MODEL RULES]: ONE source for tile, active card, list and drawer header. The current model is what the agent's pi reports, else the recorded one;
// it is Confirmed only when a reply came from it, else "Set". The logo comes from its access provider only, never from a model name; a configured or a last used model is only ever text.
// The strings are agent-writable (secrules 20): display only. Pure.
import type { PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { PaneModel, ThreadSwitch } from "../../../src/shared/teamfeed.ts";
import { providerKey, type MarkKey } from "../ui/providermark.ts";
import { modelChip } from "./modelview.ts";
import { clock } from "./threadview.ts";

export interface ModelFacts {
  /** closed result of providerKey(): the only thing a logo, class or colour may come from (secrules 19) */
  mark: MarkKey;
  /** the current access provider id, "" when no model is known */
  provider: string;
  /** the current model: confirmed, or only set */
  model?: { id: string; short: string };
  /** the agent is set to the model, no reply from it yet */
  set?: true;
  /** the last reply's model, when it is not the current one */
  lastReply?: string;
  /** the configured id: shown while no model is known, or when the current model really differs */
  configured?: string;
  /** what the timeline saw last; only while no model is known */
  lastUsed?: string;
  /** "Fallback, normally …": a switch away from `home` */
  fallback?: string;
  /** a requested switch, in words [lc90-t9]; never shown as the model */
  pending?: string;
  /** the reserved model line of a card */
  line: { text: string; confirmed: boolean };
}

const shortOf = (id: string): string => modelChip(id.slice(id.indexOf("/") + 1)).short;
const norm = (s: string): string => s.trim().toLowerCase();

/** What the feed or the open thread recorded, plus what the agent's own pi says it is set to (the tree). */
export type ShownModel = PaneModel & { reported?: PaneNode["reported"] };
export const shownModel = (pane: string, record: Omit<PaneModel, "pane"> | undefined, tree: SessionTree | undefined): ShownModel => {
  const reported = tree?.panes[pane]?.reported;
  return { ...record, pane, ...(reported !== undefined ? { reported } : {}) };
};

export const SET_NOTE = "The agent is set to this model. No reply from it yet.";

/** A provider is named by its real id everywhere (it matters for billing) [lc90-t18]; the logo comes from the same id. */
export function modelFacts(pane: ShownModel | undefined, configured: string | undefined, lastUsed?: string): ModelFacts {
  const used = pane?.used;
  const current = pane?.reported ?? used;
  const differsFrom = (r: { provider: string; model: string }): boolean => r.provider !== current?.provider || r.model !== current.model;
  const next = pane?.pending;
  const pending = next !== undefined && differsFrom(next) ? `Changes to ${modelChip(next.model).short} after this task` : undefined;
  if (current === undefined) {
    return {
      ...(pending !== undefined ? { pending } : {}),
      mark: "letter", provider: "",
      ...(configured !== undefined ? { configured } : {}), ...(lastUsed !== undefined ? { lastUsed } : {}),
      line: { text: configured !== undefined ? `Configured: ${shortOf(configured)}` : "Not confirmed", confirmed: false },
    };
  }
  const reply = used?.set === true ? undefined : used; // a `set` record is no reply
  const set = reply === undefined || differsFrom(reply);
  const lastReply = set && reply !== undefined ? `${modelChip(reply.model).short}${reply.provider !== current.provider ? ` (${reply.provider})` : ""}` : undefined;
  const home = pane?.home;
  const fallback = home !== undefined && differsFrom(home) ? `Fallback, normally ${modelChip(home.model).short} (${home.provider})` : undefined;
  const differs = configured !== undefined && fallback === undefined && norm(configured) !== norm(current.model) && norm(configured) !== norm(`${current.provider}/${current.model}`);
  const short = modelChip(current.model).short;
  return {
    mark: providerKey(current.provider), provider: current.provider, model: { id: current.model, short },
    ...(set ? { set: true as const } : {}), ...(lastReply !== undefined ? { lastReply } : {}),
    ...(differs ? { configured } : {}), ...(fallback !== undefined ? { fallback } : {}), ...(pending !== undefined ? { pending } : {}),
    line: { text: set ? `Set to ${short}` : short, confirmed: !set },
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

/** [lc94-p10b] The running model against the configured one; undefined when they agree or either is not known. */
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
