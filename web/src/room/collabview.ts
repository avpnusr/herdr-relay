// Live collaboration, the pure half [lc67 E3]: which handoffs wait too long, which rows the panel shows and in what order, what the panel offers to do about a waiting row. No DOM, no clock but `now`.
// The words: a row that waits too long says exactly "Waiting for <age>" (a fact, never a verdict about the agent).
import { ageText } from "../age.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";
import { compareHandoffs } from "./handoffmodel.ts";
import type { Card } from "./roomview.ts";

export const STUCK_MS = 15 * 60_000;
const OPEN: ReadonlySet<HandoffState> = new Set<HandoffState>(["assigned", "waiting", "reported"]);
const TASK: ReadonlySet<HandoffState> = new Set<HandoffState>(["assigned", "waiting", "reported", "result"]);
const STATES: ReadonlySet<string> = new Set(["assigned", "waiting", "reported", "result", "message"]);

/** A review that asked for changes and has not been answered by a newer step: unresolved, so it stays on top [lc85 d1]. */
export const changesAsked = (h: Handoff): boolean => h?.state === "result" && h.ref?.t === "assign" && h.ref.verdict === "changes";

const okRow = (h: unknown): h is Handoff => {
  const x = h as Partial<Handoff> | null | undefined;
  return x !== null && typeof x === "object" && typeof x.id === "string" && typeof x.state === "string" && STATES.has(x.state) && typeof x.at === "number" && Number.isFinite(x.at);
};

/** Waiting (any worker state) or assigned (ONLY while the worker is herdr-idle) for 15 minutes or more. Reported, result and message rows never are. */
export function stuckOf(h: Handoff, now: number, workerVariant?: string): boolean {
  if (!okRow(h) || typeof now !== "number" || !Number.isFinite(now)) return false;
  if (h.state !== "waiting" && h.state !== "assigned") return false;
  if (h.state === "assigned" && workerVariant !== "idle") return false;
  return now - h.at >= STUCK_MS;
}

export const stuckLabel = (h: Handoff, now: number): string => `Waiting for ${ageText(now - h.at)}`;

const rank = (h: Handoff): number => (h.state === "waiting" || changesAsked(h) ? 0 : h.state === "assigned" && !(h.ref?.t === "assign" && h.ref.review === true) ? 1 : 2);
const byRule = (stuck: ReadonlySet<string>) => (x: Handoff, y: Handoff): number =>
  (Number(stuck.has(y.id)) - Number(stuck.has(x.id))) || (rank(x) - rank(y)) || compareHandoffs(x, y);

/** The panel's rows: open ones first (overdue, then waits and requested changes, open assignments, what awaits a review; newest first in each), then closed ones (result, message) newest first; message rows only when there is no task row at all; cut to `cap`.
 *  Footer: no rows = "No handoffs seen"; no open row = "Nothing open right now"; else "" (rows cut: the panel's "View all activity" link). */
export function liveRows(hs: readonly Handoff[], now: number, stuckIds: ReadonlySet<string>, cap: number): { rows: Handoff[]; footer: string; hasStuck: boolean; hasOpen: boolean; total: number } {
  const seen = new Set<string>();
  const valid = (Array.isArray(hs) ? hs : []).filter((h) => okRow(h) && !seen.has(h.id) && !!seen.add(h.id));
  const stuck: ReadonlySet<string> = stuckIds instanceof Set ? stuckIds : new Set();
  const all = valid.some((h) => TASK.has(h.state)) ? valid.filter((h) => h.state !== "message") : valid;
  const isOpen = (h: Handoff): boolean => OPEN.has(h.state) || changesAsked(h);
  const open = all.filter(isOpen).sort(byRule(stuck));
  const closed = all.filter((h) => !isOpen(h)).sort(compareHandoffs);
  const n = typeof cap === "number" && Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
  const rows = [...open, ...closed].slice(0, n);
  const footer = all.length === 0 ? "No handoffs seen" : open.length === 0 ? "Nothing open right now" : "";
  return { rows, footer, hasStuck: rows.some((h) => OPEN.has(h.state) && stuck.has(h.id)), hasOpen: open.length > 0, total: all.length };
}

/** The room's role lookup (roomview.ts roleKey): roles meet by lower-case, trimmed text. More than one card with the role = ambiguous = none (never the wrong agent). */
const roleKey = (r: unknown): string => (typeof r === "string" ? r.trim().toLowerCase() : "");
export const cardOf = (cards: readonly Card[], role: string): Card | undefined => {
  const key = roleKey(role);
  if (key === "") return undefined;
  const hit = (Array.isArray(cards) ? cards : []).filter((c) => c !== null && typeof c === "object" && roleKey(c.role) === key);
  return hit.length === 1 ? hit[0] : undefined;
};
const allowed = (c: Card | undefined, can: (c: Card) => boolean): Card | undefined => {
  if (c === undefined) return undefined;
  try { return can(c) ? c : undefined; } catch { return undefined; }
};

/** What the panel offers for a waiting row: "View conversation" always; "Message <the responsible agent>" (waiting: the agent waited on = from; assigned: the worker = to); "Ask <the lead>" unless that is the same agent. A card that is missing or may not be messaged gives no entry. */
export function actionsFor(h: Handoff, cards: readonly Card[], leadCard: Card | undefined, canMessage: (c: Card) => boolean): { view: boolean; message?: Card; ask?: Card } {
  const who = !okRow(h) ? undefined : h.state === "waiting" ? h.from : h.state === "assigned" ? h.to : undefined;
  const message = who === undefined ? undefined : allowed(cardOf(cards, who), canMessage);
  const lead = allowed(leadCard, canMessage);
  const ask = lead !== undefined && lead.paneId !== message?.paneId ? lead : undefined;
  return { view: true, ...(message !== undefined ? { message } : {}), ...(ask !== undefined ? { ask } : {}) };
}
