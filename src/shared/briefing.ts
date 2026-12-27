// lc98-w6: the briefing of a mission page and of the Activity page (design 4.4 + G8).
// Fixed sentences over recorded facts, no model call; pure, browser-safe. Every input string is data.
import { normalizeWorkText } from "./work.ts";

export const NOTHING_RECORDED = "Nothing has been recorded yet";
const SENTENCES_MAX = 3;

export interface BriefingInput {
  /** The lead's own done summary or progress text on the objective: shown apart, as the lead's words. */
  lead?: string;
  results: readonly { who: string; title: string; summary?: string; ts: number }[]; // completed work (owner closes are not in it)
  objectives: readonly { title: string }[]; // completed objectives
  ready: number; // results waiting for the owner's review
  questions: number; // open questions to the owner
  blockers: number;
  running: number;
  queued?: number;
  open?: number;
}
/** Both fields fit `briefing` of a work.mission answer; `lead` is the lead's words, `records` the team's records. */
export interface Briefing { lead?: string; records?: string }

/** One line, at most `max` UTF-16 units, never half a character; "" when nothing readable is left. */
function clean(raw: string | undefined, max: number): string {
  const s = raw === undefined ? "" : normalizeWorkText(raw, Number.MAX_SAFE_INTEGER) ?? "";
  return s.length <= max ? s : s.slice(0, max).replace(/[\ud800-\udbff]$/, "").trimEnd();
}
const stop = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);
const n = (count: number): number => (Number.isSafeInteger(count) && count > 0 ? count : 0);
const many = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`;

export function briefing(input: BriefingInput): Briefing {
  const sentences: string[] = [];

  const newest = input.results.reduce<BriefingInput["results"][number] | undefined>((b, r) => (b === undefined || r.ts > b.ts ? r : b), undefined);
  if (newest !== undefined) {
    const who = clean(newest.who, 64), title = clean(newest.title, 120), summary = clean(newest.summary, 300);
    if (who && title) sentences.push(stop(`${who} completed ${title}${summary ? `: ${summary}` : ""}`));
  }

  // what needs the owner goes before what is only good news, so three sentences never hide it
  const waiting = [
    ...(n(input.ready) ? [`${many(input.ready, "result is", "results are")} ready for your review`] : []),
    ...(n(input.questions) ? [`${many(input.questions, "question waits", "questions wait")} for your answer`] : []),
  ];
  if (waiting.length > 0) sentences.push(`${waiting.join(" and ")}.`);
  if (n(input.blockers)) sentences.push(`${many(input.blockers, "assignment is", "assignments are")} blocked.`);

  const titles = input.objectives.map((o) => clean(o.title, 120)).filter((t) => t !== "");
  if (titles.length === 1) sentences.push(stop(`Objective completed: ${titles[0]}`));
  else if (titles.length > 1) sentences.push(`${titles.length} objectives are completed.`);
  const active = [
    ...(n(input.running) ? [`${many(n(input.running), "assignment is", "assignments are")} in progress`] : []),
    ...(n(input.queued ?? 0) ? [`${many(n(input.queued ?? 0), "assignment is", "assignments are")} queued`] : []),
    ...(n(input.open ?? 0) ? [`${many(n(input.open ?? 0), "assignment is", "assignments are")} open`] : []),
  ];
  if (active.length > 0) sentences.push(`${active.join(" and ")}.`);

  const lead = clean(input.lead, 2000);
  const records = sentences.slice(0, SENTENCES_MAX).join(" ");
  if (lead === "") return { records: records || NOTHING_RECORDED };
  return { ...(records ? { records } : {}), lead };
}
