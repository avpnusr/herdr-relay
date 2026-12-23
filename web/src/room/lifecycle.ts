// [lc85 d1] Collaboration lifecycles, built from the recorded assignments BEFORE the model's caps: the same (worker, task) is one piece of work, a review joins the work its dependsOn names.
// Nothing else is joined, never by titles. The newest recorded state represents the whole; the older rows are hidden and survive as history steps. Pure; hostile input never throws here (junk stays the model's).
import { ASSIGN_DONE_SHOWN } from "../../../src/shared/assignview.ts";
import { RESULT_WINDOW_MS, STALE_OPEN_MS } from "./handoffmodel.ts";
import { isNum, isStr, list, rec } from "./loose.ts";

export type StepKind = "assigned" | "again" | "queued" | "review" | "delivered" | "approved" | "changes" | "reviewed";
export interface Step { at: number; kind: StepKind; who: string }
export interface Life { steps: Step[]; title: string; afterChanges?: true; older?: true }

interface Item { r: Record<string, unknown>; i: number; worker: string; task: string; at: number; sentAt?: number; doneAt?: number; review: boolean }

const itemOf = (raw: unknown, i: number): Item | undefined => {
  const r = rec(raw);
  if (r === undefined || !isStr(r.worker) || !isStr(r.task) || !isStr(r.from) || !isNum(r.at)) return undefined;
  if (r.state !== "queued" && r.state !== "open" && r.state !== "done") return undefined;
  if (r.worker === "lead" && r.from === "lead") return undefined; // the lead's own task is not a handoff
  return { r, i, worker: r.worker, task: r.task, at: r.at, ...(r.state !== "queued" && isNum(r.sentAt) ? { sentAt: r.sentAt } : {}), ...(r.state === "done" && isNum(r.doneAt) ? { doneAt: r.doneAt } : {}), review: r.kind === "review" };
};
const eventAt = (x: Item): number => x.doneAt ?? x.sentAt ?? x.at; // `at` is when it was QUEUED
const later = (a: Item, b: Item): boolean => eventAt(a) > eventAt(b) || (eventAt(a) === eventAt(b) && a.i > b.i);
const latest = (xs: readonly Item[]): Item | undefined => xs.reduce<Item | undefined>((best, x) => (best === undefined || later(x, best) ? x : best), undefined);
/** How loudly a reviewer's newest word speaks: changes, then still reviewing, then done without a verdict, then approved. */
const urgency = (x: Item): number => (x.r.state === "open" ? 2 : x.r.verdict === "changes" ? 3 : x.r.verdict === "approved" ? 0 : 1);

/** The newest work, unless reviews are running or came after it: then each reviewer's latest, the most urgent one speaks, so two reviewers never hide each other. */
function speaker(candidates: readonly Item[]): Item | undefined {
  const work = latest(candidates.filter((x) => !x.review));
  const byReviewer = new Map<string, Item>();
  for (const x of candidates) {
    if (!x.review || (work !== undefined && x.r.state !== "open" && !later(x, work))) continue;
    const seen = byReviewer.get(x.worker);
    if (seen === undefined || later(x, seen)) byReviewer.set(x.worker, x);
  }
  let best: Item | undefined;
  for (const x of byReviewer.values()) if (best === undefined || urgency(x) > urgency(best) || (urgency(x) === urgency(best) && later(x, best))) best = x;
  const running = latest(candidates.filter((x) => x.review && x.r.state === "open")); // one reviewer may hold two
  return best !== undefined && running !== undefined && urgency(best) < 2 ? running : best ?? work;
}
/** The model's row id of an assignment. */
const rowId = (x: Item): string => `a|${x.worker}|${x.task}|${x.at}`;

function stepsOf(items: readonly Item[]): Step[] {
  const seen = new Set<string>();
  const steps: Step[] = [];
  for (const x of [...items].sort((a, b) => (a.sentAt ?? a.at) - (b.sentAt ?? b.at) || a.i - b.i)) {
    const key = `${x.worker}\u0000${x.task}`;
    const who = x.worker;
    steps.push({ at: x.sentAt ?? x.at, kind: x.r.state === "queued" ? "queued" : x.review ? "review" : seen.has(key) ? "again" : "assigned", who });
    seen.add(key);
    if (x.doneAt === undefined) continue;
    const kind: StepKind = !x.review ? "delivered" : x.r.verdict === "approved" ? "approved" : x.r.verdict === "changes" ? "changes" : "reviewed";
    steps.push({ at: x.doneAt, kind, who });
  }
  return steps.sort((a, b) => a.at - b.at);
}

/** `hide`: model row ids that another row of the same lifecycle speaks for. `of`: the lifecycle by the id of the row that does. */
export function lifecycles(assignments: unknown, now: number, started: ReadonlyMap<string, number> = new Map()): { hide: Set<string>; of: Map<string, Life> } {
  const items = list(assignments).flatMap((raw, i) => itemOf(raw, i) ?? []);
  const chains = new Map<string, Item[]>();
  for (const x of items) {
    const key = `${x.worker}\u0000${x.task}`;
    const c = chains.get(key);
    if (c === undefined) chains.set(key, [x]); else c.push(x);
  }
  const workByTask = new Map<string, string[]>();
  for (const [key, c] of chains) {
    if (c.some((x) => x.review)) continue;
    const task = c[0]!.task;
    workByTask.set(task, [...(workByTask.get(task) ?? []), key]);
  }
  const groups = new Map<string, Item[]>();
  for (const [key, c] of chains) {
    let root = key;
    if (c.some((x) => x.review)) {
      const targets = new Set(c.flatMap((x) => list(x.r.dependsOn)).flatMap((d) => (isStr(d) ? workByTask.get(d) ?? [] : [])));
      if (targets.size === 1) root = [...targets][0]!; // two candidates: which one is reviewed is not recorded
    }
    groups.set(root, [...(groups.get(root) ?? []), ...c]);
  }
  const older = list(assignments).filter((a) => rec(a)?.state === "done").length >= ASSIGN_DONE_SHOWN;
  const hide = new Set<string>();
  const of = new Map<string, Life>();
  for (const [root, group] of groups) {
    // what the model drops (too old, or open from before a relaunch) must not speak: the whole row would vanish
    let candidates = group.filter((x) => (x.r.state === "open" ? now - x.at <= STALE_OPEN_MS && !((started.get(x.worker) ?? 0) > x.at)
      : x.r.state === "done" && x.doneAt !== undefined && now - x.doneAt <= RESULT_WINDOW_MS));
    if (candidates.some((x) => !x.review && x.r.state === "open")) candidates = candidates.filter((x) => !(x.review && x.r.state === "open")); // a review cannot speak for work that is still open
    const rep = speaker(candidates);
    if (rep === undefined) continue;
    for (const x of group) if (rowId(x) !== rowId(rep)) hide.add(rowId(x));
    const work = chains.get(root)!.reduce((a, b) => (b.at >= a.at ? b : a));
    // "after changes": this reviewer asked for them, or work was delivered between someone's "changes" and this approval
    const after = rep.review && rep.r.verdict === "approved" && group.some((c) => c !== rep && c.review && c.r.verdict === "changes" && c.doneAt !== undefined && c.doneAt <= eventAt(rep)
      && (c.worker === rep.worker || group.some((w) => !w.review && w.doneAt !== undefined && w.doneAt > c.doneAt! && w.doneAt <= eventAt(rep))));
    const title = isStr(work.r.title) && work.r.title.trim() !== "" ? work.r.title : work.task;
    of.set(rowId(rep), { steps: stepsOf(group), title, ...(after ? { afterChanges: true as const } : {}), ...(older ? { older: true as const } : {}) });
  }
  return { hide, of };
}
