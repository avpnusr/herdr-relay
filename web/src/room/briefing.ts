// The briefing "Team summary" [lc67 D5]: a template over RECORDED facts (card buckets, assignment titles, done summaries), never a voice. Pure, text only.
// The headline, first match [lc85]: blockers > the lead's own open assignment > who works > who waits > newest result > available. Then at most three lines.
// What the banner holds (the question, an approval, the count of decisions) is never told here again [lc90].
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { DONE_LOOKBACK_MS, WAITING_STUCK_MS, type CardState } from "../../../src/shared/cardstate.ts";
import { ageText } from "../age.ts";
import { ageLabel } from "../lastmessage.ts";
import { mdPlain } from "../md.ts";
import { iso } from "./away.ts";
import { countText, progressOf, progressView } from "./progressview.ts";
import { nameIn } from "../members.ts";
import { roleLabel } from "./rolelabel.ts";

/** The lead the briefing messages and quotes: the TRUSTED card (the room page finds it by the feed's lead pane, from state.json) when there is one; only without it the card that calls itself "lead" (the name is the agent's own claim). */
export const briefLead = <T extends { role: string }>(cards: readonly T[], trusted: T | undefined): T | undefined => trusted ?? cards.find((c) => c.role === "lead");
export type BriefTone = "attn" | "wait" | "done" | "work" | "calm";
export interface BriefCard { role: string; label: string; cs: CardState; paneId?: string; session?: string; /** herdr's status word */ status?: string }
/** `pane`: the agent this action opens; without it the action is a link. */
export interface BriefAction { key: "message" | "blocker" | "progress" | "results" | "ideas"; label: string; pane?: string }
export interface Briefing {
  /** `title` is the whole first sentence; `titleLead` + ` · ` + `titleAge` is the same text: the age (it changes every minute) is kept out of the live region [lc67 FX4 S6] */
  tone: BriefTone; title: string; titleLead: string; titleAge?: string; lines: string[];
  quote?: { who: string; age: string; text: string };
  /** "3 in progress, 2 queued", from the recorded assignments */
  counts?: string;
  /** beside the banner there is nothing else to say: one small line */
  min?: true;
  /** a blocker: a phone shows everything, nothing folds away */
  urgent: boolean;
  actions: BriefAction[];
}
const QUOTE_MAX = 200;
/** A sentence of the summary: its text and, apart, an age that is shown after " · ". */
interface Sentence { t: string; age?: string }
const S = (t: string, age?: string): Sentence => (age === undefined ? { t } : { t, age });
const say = (s: Sentence): string => (s.age === undefined ? s.t : `${s.t} · ${s.age}`);
const norm = (r: string): string => r.trim().toLowerCase();

/** The whole text if it fits, else up to the last sentence end within `n` characters; never a sentence cut in the middle. */
const sentences = (s: string, n: number): string => {
  const c = Array.from(s);
  if (c.length <= n) return s;
  const m = /^[\s\S]*(?:[.!?]["'”’)\]]*(?=\s)|[。！？])/u.exec(c.slice(0, n + 1).join(""))?.[0] ?? "";
  if (Array.from(m).length > n || m === "") return "";
  return s.slice(m.length).trim() === "" ? m : `${m} …`; // dropped text is said
};
/** A title that is only the task id is no title: raw ids are never shown. */
const named = (title: string, task: string): string | undefined => (title.trim() === "" || title === task ? undefined : title);
const cardTitle = (c: BriefCard): string | undefined => (c.cs.line === "current" && c.cs.task !== undefined ? named(c.cs.task.title, c.cs.task.task) : undefined);
function workingText(w: readonly BriefCard[]): string | undefined {
  if (w.length === 0) return undefined;
  if (w.length > 2) return `${w.length} agents are working`;
  if (w.length === 1) { const t = cardTitle(w[0]!); return t !== undefined ? `${w[0]!.label} is working on “${iso(t)}”` : `${w[0]!.label} is working`; }
  const [a, b] = [cardTitle(w[0]!), cardTitle(w[1]!)];
  const names = `${w[0]!.label} and ${w[1]!.label} are working`;
  return a !== undefined && b !== undefined ? `${names} on “${iso(a)}” and “${iso(b)}”` : names;
}

export function briefingOf(i: { cards: readonly BriefCard[]; /** open asks + blocked agents: the one "needs you" number */ heroCount: number; assignments: readonly AssignmentView[]; quote?: { text: string; at?: number }; now: number; leadName?: string; /** the lead is found by this pane, never by name (names can be chosen) */ leadPane?: string; /** this session's queue was read: only then "nothing needs your input" may be said */ asksKnown?: boolean; /** the banner is shown */ banner?: boolean; /** it holds an item of the lead's pane: the lead's last message is there */ heroLead?: boolean; /** results the banner holds that wait for the owner [lc98-f8] */ results?: number; /** the records that hold such results were not read yet [lc98-f10] */ resultsUnread?: boolean }): Briefing {
  const byRole = new Map<string, string>();
  for (const c of i.cards) if (!byRole.has(norm(c.role))) byRole.set(norm(c.role), c.label);
  const nameOf = (role: string): string => byRole.get(norm(role)) ?? nameIn(i.cards[0]?.session, role) ?? roleLabel(role);
  const inBucket = (b: CardState["bucket"]): BriefCard[] => i.cards.filter((c) => c.cs.bucket === b);
  const lead = i.leadName !== undefined && i.leadName !== "" ? i.leadName : undefined;
  const leadCard = i.leadPane !== undefined ? i.cards.find((c) => c.paneId === i.leadPane) : i.cards.find((c) => c.role === "lead"); // briefLead's own fallback

  const blockers: Array<{ s: Sentence; c: BriefCard }> = [];
  if (i.heroCount === 0) for (const c of inBucket("needs").filter((c) => c.cs.variant === "needs")) blockers.push({ s: S(`${c.label} needs your approval`), c }); // with decisions the banner shows them; an asking lead shares the bucket, not the approval
  const stuckWaits = inBucket("waiting").filter((c) => c.cs.waitingFor !== undefined && i.now - c.cs.waitingFor.since >= WAITING_STUCK_MS);
  for (const c of stuckWaits) blockers.push({ s: S(`${c.label} has waited for ${nameOf(c.cs.waitingFor!.role)}`, ageText(i.now - c.cs.waitingFor!.since)), c });

  let newest: AssignmentView | undefined;
  for (const a of i.assignments) if (a.state === "done" && a.doneAt !== undefined && i.now - a.doneAt <= DONE_LOOKBACK_MS && a.doneAt <= i.now + 60_000 && (newest === undefined || a.doneAt > newest.doneAt!)) newest = a;
  const result = newest === undefined ? undefined : S(newest.doneSummary !== undefined ? `Last result: ${nameOf(newest.worker)} reported “${iso(newest.doneSummary)}”` : `${nameOf(newest.worker)} finished`, ageLabel(newest.doneAt, i.now));
  const verdictLine = (a: AssignmentView): Sentence => {
    const t = named(a.title, a.task);
    const q = t === undefined ? "" : ` “${iso(t)}”`;
    const did = a.verdict === "approved" ? `approved${q === "" ? " a review" : q}` : a.verdict === "changes" ? `asked for changes${q === "" ? "" : ` on${q}`}` : `finished${q}`;
    return S(`${nameOf(a.worker)} ${did}`, ageLabel(a.doneAt, i.now));
  };

  // the lead's own open assignment names what the team is doing (`herdr-queue assign lead`)
  let own: { at: number; title: string } | undefined;
  for (const a of i.assignments) {
    const t = a.state === "open" && a.worker === "lead" && a.from === "lead" && i.now - a.at <= DONE_LOOKBACK_MS ? named(a.title, a.task) : undefined;
    if (t !== undefined && (own === undefined || a.at > own.at)) own = { at: a.at, title: t };
  }
  const w = inBucket("working");
  // only while somebody works, and only a working lead is said to work on it; a blocked or paused lead has its own line
  const ownText = own === undefined || lead === undefined || w.length === 0 || leadCard?.cs.bucket === "needs" || leadCard?.cs.variant === "paused" ? undefined
    : leadCard?.cs.bucket === "working" ? `${lead} is working on “${iso(own.title)}”` : `${lead}’s open task: “${iso(own.title)}”`;

  // the best fresh report: the lead's, else the newest of the working agents'
  const reports = w.flatMap((c) => {
    const raw = progressOf(i.assignments, c.role, c.cs.task?.task);
    const p = progressView(raw, i.now);
    return p === undefined || p.old ? [] : [{ c, p, at: raw!.at }];
  }).sort((a, b) => Number(norm(b.c.role) === "lead") - Number(norm(a.c.role) === "lead") || b.at - a.at);
  const prog = reports[0];

  const waits: Sentence[] = [];
  const rest = inBucket("waiting").filter((c) => !stuckWaits.includes(c));
  const pausedRest = rest.filter((c) => c.cs.variant === "paused"); // one word family: a provider pause is "paused", never "waiting"
  for (const [group, word] of [[rest.filter((c) => c.cs.variant !== "paused"), "waiting"], [pausedRest, "paused"]] as const) {
    if (group.length === 1) { const c = group[0]!; waits.push(S(c.cs.waitingFor !== undefined ? `${c.label} is waiting for ${nameOf(c.cs.waitingFor.role)}` : `${c.label} is ${word}`)); }
    else if (group.length > 1) waits.push(S(`${group.length} agents are ${word}`));
  }

  const working = workingText(w);
  const levels: Array<{ tone: BriefTone; urgent?: true; s: Sentence[] }> = [
    { tone: blockers.length === stuckWaits.length ? "wait" : "attn", urgent: true, s: blockers.map((b) => b.s) },
    { tone: "work", s: ownText === undefined ? [] : [S(ownText)] },
    { tone: "work", s: working === undefined ? [] : [S(working)] },
    { tone: "wait", s: waits },
    { tone: "done", s: result === undefined ? [] : [result] },
  ];
  const first = levels.find((l) => l.s.length > 0);
  const unsure = i.cards.filter((c) => c.cs.variant === "unknown"); // an unknown state is not "available" and not "nobody is working"
  const head = first?.s[0] ?? S(unsure.length === 0 ? "The team is available" : unsure.length === 1 ? `${unsure[0]!.label}’s state is unknown` : `${unsure.length} agents’ state is unknown`);

  // the lead's own task is the objective, not a job in the queue
  const jobs = i.assignments.filter((a) => !(a.worker === "lead" && a.from === "lead"));
  const unfinished = jobs.filter((a) => a.state !== "done").length;
  const counts = ([["open", "in progress"], ["queued", "queued"]] as const).flatMap(([state, word]) => { const n = jobs.filter((a) => a.state === state).length; return n === 0 ? [] : [`${n} ${word}`]; }).join(", ");
  let next: { at: number; s: Sentence } | undefined;
  for (const a of jobs) {
    const t = a.state === "queued" ? named(a.title, a.task) : undefined;
    if (t !== undefined && (next === undefined || a.at < next.at)) next = { at: a.at, s: S(`Next for ${nameOf(a.worker)}: “${iso(t)}”`) };
  }

  // up to three lines: reported progress, what waits on whom, the newest result, what comes next
  const more: Sentence[] = [];
  if (prog !== undefined) more.push(S(`${[`${prog.c.label}: “\u2068${prog.p.label}\u2069”`, countText(prog.p)].filter((s) => s !== undefined).join(", ")} · ${prog.p.reported}${prog.p.by === "lead" ? ` (reported by ${lead ?? "the lead"})` : ""}`));
  else if (first !== undefined && head.t === ownText) { const t = workingText(w.filter((c) => c !== leadCard)); if (t !== undefined) more.push(S(t)); }
  more.push(...[...blockers.map((b) => b.s), ...waits].filter((s) => s !== head));
  if (newest !== undefined && head !== result) more.push(verdictLine(newest));
  if (next !== undefined) more.push(next.s);
  if (first === undefined && next === undefined && (unfinished > 0 || own === undefined)) more.push(S(unfinished === 0 ? "Nothing is assigned right now." : `${unfinished} assignment${unfinished === 1 ? " is" : "s are"} waiting to start.`));
  const leadRead = (leadCard?.status !== "idle" && leadCard?.status !== "done") || i.quote !== undefined; // a calm lead may be asking: only its read last message rules that out
  if (i.asksKnown === true && leadRead && i.heroCount === 0 && i.resultsUnread !== true && (i.results ?? 0) === 0 && inBucket("needs").length === 0) more.push(S("Nothing needs your input."));

  const actions: BriefAction[] = [];
  if (lead !== undefined) actions.push({ key: "message", label: `Message ${lead}` });
  const blocker = blockers[0]?.c;
  const toReview = i.resultsUnread !== true && (i.results ?? 0) > 0; // a result waits for the owner [lc114-b1]
  actions.push(blocker?.paneId !== undefined ? { key: "blocker", label: `View ${blocker.label}`, pane: blocker.paneId }
    : prog?.c.paneId !== undefined ? { key: "progress", label: "View progress", pane: prog.c.paneId }
    : newest !== undefined || toReview ? { key: "results", label: toReview ? "Review results" : "See completed work" }
    : unfinished === 0 && ownText === undefined && w.length === 0 ? { key: "ideas", label: "Browse ideas" }
    : { key: "progress", label: "Recent activity" });

  const b: Briefing = { tone: first?.tone ?? "calm", title: say(head), titleLead: head.t, ...(head.age !== undefined ? { titleAge: head.age } : {}), lines: more.slice(0, 3).map(say), urgent: first?.urgent === true, actions, ...(counts !== "" ? { counts } : {}) };
  const q = i.quote;
  const age = q?.at === undefined ? undefined : ageLabel(q.at, i.now);
  if (i.heroLead !== true && q !== undefined && lead !== undefined && q.at !== undefined && age !== undefined && i.now - q.at <= DONE_LOOKBACK_MS) {
    const text = sentences(mdPlain(q.text), QUOTE_MAX);
    if (text !== "") b.quote = { who: lead, age, text };
  }
  if ((i.banner === true || (i.results ?? 0) > 0) && first === undefined && newest === undefined && next === undefined && b.quote === undefined && unfinished === 0 && unsure.length === 0) return { tone: "calm", title: "Nobody is working right now.", titleLead: "Nobody is working right now.", lines: [], urgent: false, actions: [], min: true };
  return b;
}
