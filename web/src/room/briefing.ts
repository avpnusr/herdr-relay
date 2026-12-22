// The briefing "Team summary" [lc67 D5]: a template over RECORDED facts (card buckets, assignment titles, done summaries), never a voice. Pure, text only.
// Precedence: decisions > blockers > working/waiting (with reported progress) > results > idle: an old result is never the headline while somebody works [lc76]. The first sentence is the title, the next ones (at most two) are lines.
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { DONE_LOOKBACK_MS, WAITING_STUCK_MS, type CardState } from "../../../src/shared/cardstate.ts";
import { ageText } from "../age.ts";
import { ageLabel } from "../lastmessage.ts";
import { mdPlain } from "../md.ts";
import { progressOf, progressView } from "./progressview.ts";
import { roleLabel } from "./rolelabel.ts";

/** The lead the briefing messages and quotes: the TRUSTED card (the room page finds it by the feed's lead pane, from state.json) when there is one; only without it the card that calls itself "lead" (the name is the agent's own claim). */
export const briefLead = <T extends { role: string }>(cards: readonly T[], trusted: T | undefined): T | undefined => trusted ?? cards.find((c) => c.role === "lead");
export type BriefTone = "attn" | "wait" | "done" | "work" | "calm";
export interface BriefCard { role: string; label: string; cs: CardState }
export interface BriefAction { key: "message" | "ideas" | "progress" | "results"; label: string }
export interface Briefing {
  /** `title` is the whole first sentence; `titleLead` + ` · ` + `titleAge` is the same text: the age (it changes every minute) is kept out of the live region [lc67 FX4 S6] */
  tone: BriefTone; title: string; titleLead: string; titleAge?: string; lines: string[];
  quote?: { who: string; age: string; text: string };
  stats: { needs: number; working: number; waiting: number; finished: number; idle: number };
  actions: BriefAction[];
}
const QUOTE_MAX = 140;
/** A sentence of the summary: its text and, apart, an age that is shown after " · ". */
interface Sentence { t: string; age?: string }
const S = (t: string, age?: string): Sentence => (age === undefined ? { t } : { t, age });
const say = (s: Sentence): string => (s.age === undefined ? s.t : `${s.t} · ${s.age}`);
const norm = (r: string): string => r.trim().toLowerCase();

const clamp = (s: string, n: number): string => {
  const c = Array.from(s);
  return c.length <= n ? s : `${c.slice(0, n - 1).join("").trimEnd()}…`;
};

export function briefingOf(i: { cards: readonly BriefCard[]; heroCount: number; assignments: readonly AssignmentView[]; quote?: { text: string; at?: number }; now: number; leadName?: string; ask?: { headline: string; at?: number }; heroBlocked?: number }): Briefing {
  const byRole = new Map<string, string>();
  for (const c of i.cards) if (!byRole.has(norm(c.role))) byRole.set(norm(c.role), c.label);
  const nameOf = (role: string): string => byRole.get(norm(role)) ?? roleLabel(role);
  const inBucket = (b: CardState["bucket"]): BriefCard[] => i.cards.filter((c) => c.cs.bucket === b);

  const asker = i.ask !== undefined && i.heroCount === 1 && i.leadName !== undefined && i.leadName !== "" ? i.leadName : undefined; // the only decision is the lead's open question: say who waits and what for
  const decisions: Sentence[] = asker !== undefined
    ? [S(`${asker} is waiting for your answer`, ageLabel(i.ask!.at, i.now)), ...(clamp(mdPlain(i.ask!.headline), QUOTE_MAX) !== "" ? [S(`“${clamp(mdPlain(i.ask!.headline), QUOTE_MAX)}”`)] : [])]
    : i.heroCount > 0 ? [S(`${i.heroCount} decision${i.heroCount === 1 ? "" : "s"} waiting for you`)] : [];
  const blockers: Sentence[] = [];
  if (i.heroCount === 0) for (const c of inBucket("needs")) blockers.push(S(`${c.label} needs your approval`)); // with decisions the hero shows them
  const stuckWaits = inBucket("waiting").filter((c) => c.cs.waitingFor !== undefined && i.now - c.cs.waitingFor.since >= WAITING_STUCK_MS);
  for (const c of stuckWaits) { blockers.push(S(`${c.label} has waited for ${nameOf(c.cs.waitingFor!.role)}`, ageText(i.now - c.cs.waitingFor!.since))); }

  const results: Sentence[] = [];
  let newest: AssignmentView | undefined;
  for (const a of i.assignments) if (a.state === "done" && a.doneAt !== undefined && i.now - a.doneAt <= DONE_LOOKBACK_MS && a.doneAt <= i.now + 60_000 && (newest === undefined || a.doneAt > newest.doneAt!)) newest = a;
  if (newest !== undefined) {
    const age = ageLabel(newest.doneAt, i.now);
    results.push(S(newest.doneSummary !== undefined ? `Last result: ${nameOf(newest.worker)} reported “${newest.doneSummary}”` : `${nameOf(newest.worker)} finished`, age));
  }

  const now_: string[] = [];
  const w = inBucket("working");
  const title = (c: BriefCard): string | undefined => (c.cs.line === "current" ? c.cs.task?.title : undefined);
  if (w.length === 1) { const t = title(w[0]!); now_.push(t !== undefined ? `${w[0]!.label} is working on “${t}”` : `${w[0]!.label} is working`); }
  else if (w.length === 2) {
    const [a, b] = [title(w[0]!), title(w[1]!)];
    const names = `${w[0]!.label} and ${w[1]!.label} are working`;
    now_.push(a !== undefined && b !== undefined ? `${names} on “${a}” and “${b}”` : names);
  } else if (w.length > 2) now_.push(`${w.length} agents are working`);
  // the lead's own report, else the only working agent's; a fresh one only
  const report = (c: BriefCard) => { const p = progressView(progressOf(i.assignments, c.role, c.cs.task?.task), i.now); return p === undefined || p.old ? undefined : { c, p }; };
  const prog = w.filter((c) => norm(c.role) === "lead").map(report).find((r) => r !== undefined) ?? (w.length === 1 ? report(w[0]!) : undefined);
  if (prog !== undefined) now_.push(`${prog.c.label}: “\u2068${prog.p.label}\u2069”, ${prog.p.done} of ${prog.p.total} · ${prog.p.reported}`);
  const rest = stuckWaits.length === 0 ? inBucket("waiting") : inBucket("waiting").filter((c) => !stuckWaits.includes(c));
  const pausedRest = rest.filter((c) => c.cs.variant === "paused"); // one word family: a provider pause is "paused", never "waiting"
  for (const [group, word] of [[rest.filter((c) => c.cs.variant !== "paused"), "waiting"], [pausedRest, "paused"]] as const) {
    if (group.length === 1) { const c = group[0]!; now_.push(c.cs.waitingFor !== undefined ? `${c.label} is waiting for ${nameOf(c.cs.waitingFor.role)}` : `${c.label} is ${word}`); }
    else if (group.length > 1) now_.push(`${group.length} agents are ${word}`);
  }

  const unfinished = i.assignments.filter((a) => a.state !== "done" && !(a.worker === "lead" && a.from === "lead")).length;
  const idleLines = [unfinished === 0 ? "Nothing is assigned right now." : `${unfinished} assignment${unfinished === 1 ? " is" : "s are"} waiting to start.`];
  const heroShowsBlocked = i.heroBlocked !== undefined && i.heroBlocked > 0 && i.heroBlocked === i.heroCount && blockers.length + results.length + now_.length > 0; // the hero already says it: no second decision line (only while there is something else to say)
  const levels: Array<{ tone: BriefTone; s: Sentence[] }> = [
    { tone: "attn", s: heroShowsBlocked ? [] : decisions }, { tone: blockers.length === stuckWaits.length ? "wait" : "attn", s: blockers },
    { tone: w.length > 0 ? "work" : "wait", s: now_.map((t) => S(t)) }, { tone: "done", s: results },
  ];
  const first = levels.find((l) => l.s.length > 0);
  const all = levels.flatMap((l) => l.s);
  const head = first === undefined ? S("The team is available") : all[0]!;
  const out = { tone: first === undefined ? "calm" as BriefTone : first.tone, title: say(head), titleLead: head.t, ...(head.age !== undefined ? { titleAge: head.age } : {}), lines: first === undefined ? idleLines : all.slice(1, 3).map(say) };

  const n = (b: CardState["bucket"]): number => inBucket(b).length;
  const b: Briefing = { ...out, stats: { needs: n("needs"), working: n("working"), waiting: n("waiting"), finished: n("finished"), idle: n("idle") }, actions: [] };
  const lead = i.leadName !== undefined && i.leadName !== "" ? i.leadName : undefined;
  if (first?.tone === "done" && i.heroCount === 0 && unfinished === 0) { // only results are left
    b.actions.push({ key: "results", label: "Review results" });
    if (lead !== undefined) b.actions.push({ key: "message", label: "Give me another task" });
  } else {
    if (lead !== undefined) b.actions.push({ key: "message", label: `Message ${lead}` });
    b.actions.push({ key: "ideas", label: "Browse ideas" }, { key: "progress", label: "View recent progress" });
  }
  const q = i.quote;
  const age = q?.at === undefined ? undefined : ageLabel(q.at, i.now);
  if (asker === undefined && q !== undefined && lead !== undefined && q.at !== undefined && age !== undefined && i.now - q.at <= DONE_LOOKBACK_MS) {
    const text = clamp(mdPlain(q.text), QUOTE_MAX);
    if (text !== "") b.quote = { who: lead, age, text };
  }
  return b;
}
