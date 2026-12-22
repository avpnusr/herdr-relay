// One row of the live collaboration panel as plain text [lc67 E5]: who, the sentence, the chip words, the age. Pure; CollabPanel.tsx only draws it.
// Names come from the cards by the room's role rule (collabview.cardOf); a role without exactly one card is shown as its (sanitized, clamped) text.
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { ageText } from "../age.ts";
import { cardOf, stuckLabel, stuckOf } from "./collabview.ts";
import { handoffLabel, handoffSentence } from "./handoffsentence.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";
import type { IconName } from "./icons.ts";
import { personaFor, type Persona } from "./personas.ts";
import type { Card } from "./roomview.ts";

const NAME_MAX = 40;
const ICON: Readonly<Record<HandoffState, IconName>> = { assigned: "bolt", result: "check", reported: "circle", waiting: "circle", message: "chat" };

export interface RowView {
  id: string;
  /** id|state: a brief that turns into a result is ONE row (same id) with a new key for the one-shot animation. */
  key: string;
  state: HandoffState;
  sentence: string;
  label: string;
  icon: IconName;
  when: string;
  sub?: string;
  a: Persona;
  b: Persona;
  open?: Card;
  stuck: boolean;
}

export const nameOf = (c: Card | undefined, role: string): string => {
  const raw = c !== undefined && typeof c.label === "string" ? c.label : role;
  return sanitizeLabel(typeof raw === "string" ? raw : "").replace(/[<>]/g, "").trim().slice(0, NAME_MAX) || "an agent";
};

const whenOf = (at: number, now: number): string => {
  const age = ageText(Math.max(0, now - at));
  return age === "now" ? "just now" : `${age} ago`;
};

export function rowView(h: Handoff, cards: readonly Card[], now: number, stuck: boolean): RowView {
  const from = typeof h?.from === "string" ? h.from : "";
  const to = typeof h?.to === "string" ? h.to : "";
  const state = (h?.state ?? "assigned") as HandoffState;
  const id = typeof h?.id === "string" ? h.id : "";
  const ca = cardOf(cards, from);
  const cb = cardOf(cards, to);
  const toName = nameOf(cb, to);
  const at = typeof h?.at === "number" && Number.isFinite(h.at) ? h.at : now;
  return {
    id, key: `${id}|${state}`, state,
    sentence: handoffSentence(h, nameOf(ca, from), toName),
    label: stuck ? stuckLabel(h, now) : handoffLabel(h),
    icon: ICON[state] ?? "circle",
    when: stuck ? "" : whenOf(at, now),
    ...(stuck && state === "assigned" ? { sub: `${toName} is idle` } : {}),
    a: ca?.persona ?? personaFor(from), b: cb?.persona ?? personaFor(to),
    ...(cb !== undefined ? { open: cb } : {}),
    stuck,
  };
}

/** The ids that wait too long: a wait of 15 min, or an assignment of 15 min whose worker's card is herdr-idle. */
export function stuckIdsOf(hs: readonly Handoff[], cards: readonly Card[], now: number): Set<string> {
  const out = new Set<string>();
  for (const h of Array.isArray(hs) ? hs : []) {
    try { if (stuckOf(h, now, cardOf(cards, h.to)?.cs?.variant)) out.add(h.id); } catch { /* a junk row is not overdue */ }
  }
  return out;
}
