// One row of the live collaboration panel as plain text [lc67 E5]: who, the sentence, the chip words, the age. Pure; CollabPanel.tsx only draws it.
// Names come from the cards by the room's role rule (collabview.cardOf); a role without exactly one card is shown as its (sanitized, clamped) text.
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { ageText } from "../age.ts";
import { fmtWhen } from "../timelinefeed.ts";
import { iso } from "./away.ts";
import { cardOf, changesAsked, stuckLabel, stuckOf } from "./collabview.ts";
import type { Step } from "./lifecycle.ts";
import { handoffLabel, handoffSentence } from "./handoffsentence.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";
import type { IconName } from "./icons.ts";
import { nameIn, personaIn } from "../members.ts";
import type { Persona } from "./personas.ts";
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
  /** changes were requested: not a finished state [lc85 d1] */ changes?: true;
  /** one line per recorded step, only when there is more than one; `older` = the answer holds only the newest finished tasks */ history?: string[];
  older?: true;
}

export const nameOf = (c: Card | undefined, role: string, session?: string): string => {
  const raw = c !== undefined && typeof c.label === "string" ? c.label : nameIn(session, role) ?? role; // a former member keeps the name [lc94]
  return sanitizeLabel(typeof raw === "string" ? raw : "").replace(/[<>]/g, "").trim().slice(0, NAME_MAX) || "an agent";
};

const whenOf = (at: number, now: number): string => {
  const age = ageText(Math.max(0, now - at));
  return age === "now" ? "just now" : `${age} ago`;
};

const STEP: Readonly<Record<Step["kind"], (who: string) => string>> = {
  assigned: (w) => `Assigned to ${w}`, again: (w) => `Assigned again to ${w}`, queued: (w) => `Queued for ${w}`, review: (w) => `Review requested from ${w}`,
  delivered: (w) => `${w} delivered`, approved: (w) => `${w} approved`, changes: (w) => `${w} requested changes`, reviewed: (w) => `${w} completed the review`,
};

export function rowView(h: Handoff, cards: readonly Card[], now: number, stuck: boolean): RowView {
  const from = typeof h?.from === "string" ? h.from : "";
  const to = typeof h?.to === "string" ? h.to : "";
  const state = (h?.state ?? "assigned") as HandoffState;
  const id = typeof h?.id === "string" ? h.id : "";
  const ca = cardOf(cards, from);
  const cb = cardOf(cards, to);
  const session = cards?.[0]?.session;
  const toName = nameOf(cb, to, session);
  const at = typeof h?.at === "number" && Number.isFinite(h.at) ? h.at : now;
  const changes = changesAsked(h);
  const steps = h?.life?.steps ?? [];
  const history = steps.length < 2 ? undefined : steps.map((s) => `${fmtWhen(s.at, now)} · ${STEP[s.kind](iso(nameOf(cardOf(cards, s.who), s.who, session)))}`);
  return {
    id, key: `${id}|${state}`, state,
    ...(changes ? { changes: true as const } : {}),
    ...(history !== undefined ? { history, ...(h?.life?.older === true ? { older: true as const } : {}) } : {}),
    sentence: handoffSentence(h, nameOf(ca, from, session), toName),
    label: stuck ? stuckLabel(h, now) : handoffLabel(h),
    icon: changes ? "circle" : ICON[state] ?? "circle",
    when: stuck ? "" : whenOf(at, now),
    ...(stuck && state === "assigned" ? { sub: `${toName} has not started` } : {}),
    a: ca?.persona ?? personaIn(session, from), b: cb?.persona ?? personaIn(session, to),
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
