// What a team card says [lc67 D4]: pure (no DOM, no signals, no clock of its own), one row of the shared truth table (`cs.line`) per sentence. Every string that comes from an agent
// (task title, summary, wait text, names) is passed through untouched: the component shows it as a text node with dir="auto". Never "In progress", never "stuck", never a percentage.
import type { FeedState } from "../feedstore.ts";
import type { CardState as Truth, CardVariant } from "../../../src/shared/cardstate.ts";
import { ageText } from "../age.ts";
import { ageLabel } from "../lastmessage.ts";
import { roleIn } from "../members.ts";
import { roleLabel } from "./rolelabel.ts";

export type LineTone = "work" | "done" | "wait" | "attn" | "pause" | "quiet";
export interface CardLineView { label: string; tone: LineTone; title?: string; sub?: string; note?: string; pause?: string; more?: string }
export interface LineCtx {
  /** the lead's name on the card ("the lead" when unknown) */
  leadName?: string;
  /** a lead message exists for this agent (the lc66 brief): shown as a small note when the agent has no recorded assignment */
  brief?: boolean;
  /** the lead's last confirmed message to this agent, as a short line: the card quotes it when there is no recorded assignment [lc85] */
  quote?: string;
  /** the lead waits for the owner's answer (card state `input`, fx9): that is the whole line, never "Available for assignments" */
  asks?: boolean;
  /** this card is the team lead's [lc76 L3] */
  isLead?: boolean;
}

const TONE: Readonly<Record<CardVariant, LineTone>> = { working: "work", finished: "done", waiting: "wait", needs: "attn", paused: "pause", idle: "quiet", unknown: "quiet" };
const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const join = (...p: Array<string | undefined>): string | undefined => { const s = p.filter((x): x is string => x !== undefined).join(" · "); return s === "" ? undefined : s; };

export function cardLine(card: { cs: Truth; label: string; session?: string }, now: number, ctx: LineCtx = {}): CardLineView {
  const cs = card.cs;
  const roleName = (r: string): string => roleLabel(roleIn(card.session, r));
  if (cs === null || typeof cs !== "object") return { label: "", tone: "quiet" };
  if (ctx.asks === true) return { label: "Needs your answer", tone: "attn" };
  const lead = ctx.leadName ?? "the lead";
  const t = cs.task;
  const out: CardLineView = { label: "", tone: TONE[cs.variant] ?? "quiet" };
  const who = t === undefined || t.leadSelf === true ? undefined : t.workerMade ? `Assigned by ${roleName(t.assignedBy)}` : t.recordedFor ? `Recorded by ${lead} for ${roleName(t.assignedBy)}` : `Assigned by ${lead}`;
  const assigned = t === undefined ? undefined : join(who, ageLabel(t.since, now));
  switch (cs.line) {
    case "current":
      if (t === undefined) return { ...out, ...unavailable(cs, ctx, lead) };
      Object.assign(out, { label: `${cs.variant === "finished" && t.leadSelf !== true ? "Last" : "Current"} ${t.kind === "review" ? "review" : "task"}`, title: t.title, ...(assigned !== undefined ? { sub: assigned } : {}) });
      break;
    case "last": {
      if (t === undefined) return { ...out, ...unavailable(cs, ctx, lead) };
      const when = t.doneAt === undefined ? undefined : ageLabel(t.doneAt, now);
      Object.assign(out, { label: "Last completed", title: t.doneSummary ?? t.title, ...(t.doneAt !== undefined ? { sub: join("Result delivered", when) } : {}) });
      break;
    }
    case "next":
      if (t === undefined) return { ...out, ...unavailable(cs, ctx, lead) };
      Object.assign(out, { label: "Next task", title: t.title, sub: join(assigned, "waiting to start") });
      break;
    case "waiting": {
      const w = cs.waitingFor;
      if (w === undefined) return { ...out, ...unavailable(cs, ctx, lead) };
      const d = ageText(now - w.since);
      Object.assign(out, { label: `Waiting for ${roleName(w.role)}`, ...(w.text !== undefined ? { title: w.text } : {}), sub: d === "now" ? "Just started waiting" : `Waiting for ${d}` });
      break;
    }
    case "needs":
      Object.assign(out, { label: "Needs your approval", ...(t !== undefined ? { title: t.title } : {}) });
      break;
    case "available": out.label = cs.variant === "paused" ? "Blocked" : cs.variant === "unknown" ? "" : "Available for assignments"; break; // a paused agent cannot take work: the pause line below is the whole message
    default: Object.assign(out, unavailable(cs, ctx, lead));
  }
  if (t !== undefined && t.more > 0 && cs.line !== "needs") out.more = `+${t.more} open`;
  if (cs.reportedDone === true && !(cs.line === "last" && t?.doneAt !== undefined)) out.note = "Reported done (not recorded)";
  const p = cs.paused;
  if (p !== undefined) {
    const d = ageText(p.until - now);
    out.pause = p.kind === "waiting" ? `Waiting for quota reset in ${d === "now" ? "under 1 min" : d}` : `Provider paused until ${hhmm(p.until)}`;
  }
  return out;
}

/** "Completed <title> · 2 h ago" under an agent whose word is Available [lc94]: only from a queue record (cardState sets it, 7 days). */
export function completedLine(card: { state: string; cs: Truth }, now: number): { title: string; age: string } | undefined {
  const c = card.cs.completed;
  const age = card.state === "idle" && c !== undefined ? ageLabel(c.at, now) : undefined;
  return age === undefined ? undefined : { title: c!.title, age };
}

/** No recorded assignment: a working agent says only that (the lead: that it leads), anybody else nothing [lc76 L3]; a lead message (the lc66 brief) is only a quote or a small note, never a task. */
function unavailable(cs: Truth, ctx: LineCtx, lead: string): Pick<CardLineView, "label" | "note"> {
  return { label: cs.variant !== "working" ? "" : ctx.isLead === true ? "Leading the team" : "Working", ...(ctx.quote !== undefined ? { note: `Last message from ${lead}: “\u2068${ctx.quote}\u2069”` } : ctx.brief === true ? { note: `Brief from ${lead} (not a recorded assignment)` } : {}) };
}

/** The one footer line of a roster tile: a pause replaces the activity; a time is never made up (`activity` is the feed's item, `at` 24 h only) [lc76]. */
export function tileFooter(cs: Truth, activity: { at?: number } | undefined, now: number): string {
  const p = cs?.paused;
  if (p !== undefined) {
    const d = ageText(p.until - now);
    return p.kind === "waiting" ? `Resets in ${d === "now" ? "under 1 min" : d}` : `Paused until ${hhmm(p.until)}`;
  }
  if (activity === undefined) return ""; // unknown (container, no answer yet, no session file) is not "no activity"
  const age = ageLabel(activity.at, now);
  return age === undefined ? "No recent activity" : `Active ${age}`;
}

/** When the newest CONFIRMED message to this agent arrived (Milo's antenna pulse). */
export const pingAt = (feed: Pick<FeedState, "entries"> | undefined, pane: string): number | undefined =>
  feed?.entries.reduce<number | undefined>((at, x) => (x.state === "confirmed" && x.toPane === pane && (at === undefined || x.at > at) ? x.at : at), undefined);

/** The count beside the roster heading [lc76]. */
export const rosterCount = (shown: number, total: number, active: number): string => `${shown} of ${total}${active > 0 ? `, ${active} active above` : ""}`;
