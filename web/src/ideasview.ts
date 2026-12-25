// Pure helpers of the Ideas UI (no DOM, no signals): grouping, provenance, the chip text and the draft counter.
import type { AssignmentView } from "../../src/shared/assignview.ts";
import { IDEA_TEXT_MAX, IDEA_TITLE_MAX, normalizeIdeaText, type Idea, type IdeaBy, type IdeaPriority } from "../../src/shared/ideas.ts";
import { queueItemHref } from "./route.ts";

export interface Groups { doing: Idea[]; planned: Idea[]; open: Idea[]; done: Idea[]; archived: Idea[]; doneTotal: number }

/** Each group keeps the list order; `done` is what the server sent (the newest 30), `doneTotal` how many exist. */
export function groupIdeas(items: readonly Idea[], doneTotal: number): Groups {
  const by = (s: Idea["status"]): Idea[] => items.filter((i) => i.status === s && i.archived !== true);
  return { doing: by("doing"), planned: by("planned"), open: by("open"), done: by("done"), archived: items.filter((i) => i.archived === true), doneTotal };
}

/** `by` is the LAST writer, not the author: `web` is the owner, `cli` an agent through the command. */
export const provenance = (by: IdeaBy): "you" | "agent" => (by === "web" ? "you" : "agent");

/** The count part of the chip: `7`, `7 ▶2`; `undefined` (no push yet) and nothing open have none. */
export function chipCount(counts: { open: number; doing: number } | undefined): string | undefined {
  if (counts === undefined || counts.open === 0) return undefined;
  return `${counts.open}${counts.doing > 0 ? ` ▶${counts.doing}` : ""}`;
}

/** `Ideas`, `Ideas · 7`, `Ideas · 7 ▶2` (the chip draws the same text as three spans; a phone drops the dot). */
export function chipText(counts: { open: number; doing: number } | undefined): string {
  const c = chipCount(counts);
  return c === undefined ? "Ideas" : `Ideas · ${c}`;
}

/** The counter of a draft: the length of the NORMALISED text (what would be saved) and whether it can be saved (1..500). */
export function draftState(raw: string): { n: number; ok: boolean } {
  const s = normalizeIdeaText(raw, Number.MAX_SAFE_INTEGER);
  const n = s?.length ?? 0;
  return { n, ok: n >= 1 && n <= IDEA_TEXT_MAX };
}

/** An add is confirmed by a push that holds a NEW id (not present at send) whose text is the normalised draft: a foreign push (another writer, the 2 s poll, a re-sub) never confirms it. */
export function addConfirmed(before: ReadonlySet<string>, items: readonly Idea[], draft: string): boolean {
  const t = normalizeIdeaText(draft);
  return t !== undefined && items.some((i) => !before.has(i.id) && i.text === t);
}

export type EditField = "text" | "title" | "task";
/** An edit is confirmed by a push in which that item shows the saved value; an emptied title or task shows as absent. */
export function editConfirmed(items: readonly Idea[], id: string, draft: string, field: EditField = "text"): boolean {
  if (field !== "text" && draft.trim() === "") return items.some((i) => i.id === id && i[field] === undefined);
  const t = field === "task" ? draft.trim() : normalizeIdeaText(draft, field === "title" ? IDEA_TITLE_MAX : IDEA_TEXT_MAX);
  return t !== undefined && items.some((i) => i.id === id && i[field] === t);
}

/** What a send (add or edit) does next: `close` on the confirming push, `keep` (text stays, the error shows) on an error, `wait` otherwise (a foreign push changes nothing). */
export type Outcome = "close" | "keep" | "wait";
export const addOutcome = (before: ReadonlySet<string>, items: readonly Idea[], draft: string, st: { kind: string } | undefined): Outcome =>
  addConfirmed(before, items, draft) ? "close" : st?.kind === "error" ? "keep" : "wait";
export const editOutcome = (items: readonly Idea[], id: string, draft: string, st: { kind: string } | undefined, field: EditField = "text"): Outcome =>
  editConfirmed(items, id, draft, field) ? "close" : st?.kind === "error" ? "keep" : "wait";

export interface IdeaFilter { query: string; priority: IdeaPriority | ""; from: "you" | "agent" | "" }
export function filterIdeas(items: readonly Idea[], f: IdeaFilter): Idea[] {
  const q = f.query.trim().toLowerCase();
  return items.filter((i) => (f.priority === "" || i.priority === f.priority) && (f.from === "" || provenance(i.by) === f.from)
    && (q === "" || [i.title, i.text, i.note, i.task].some((s) => s?.toLowerCase().includes(q))));
}

// an assignment made from an idea: `w<8 hex>` is the lead's task, `w<8 hex>-<role>` a teammate's
const RECORD_TASK_RE = /^w([0-9a-f]{8})(?:-|$)/;
/** The record a linked task id belongs to, on the queue page [lc98-f8 R22]. */
export function taskHref(session: string, task: string | undefined): string | undefined {
  const id = task === undefined ? undefined : RECORD_TASK_RE.exec(task)?.[1];
  return id === undefined ? undefined : queueItemHref(session, id);
}

const TASK_STATE: Record<AssignmentView["state"], string> = { queued: "queued", open: "assigned", done: "done" };
/** What the queue RECORDS about a linked task id, the newest round per worker and kind; an open assignment is "assigned", never "running". */
export function taskFacts(task: string | undefined, assignments: readonly AssignmentView[] | undefined): string[] {
  const latest = new Map<string, AssignmentView>();
  for (const a of assignments ?? []) {
    const key = `${a.worker} ${a.kind}`;
    if ((a.task === task || (task !== undefined && RECORD_TASK_RE.test(task) && a.task.startsWith(`${task}-`))) && a.at >= (latest.get(key)?.at ?? 0)) latest.set(key, a);
  }
  return [...latest.values()].map((a) =>
    `${a.worker}${a.kind === "review" ? " (review)" : ""}: ${TASK_STATE[a.state]}${a.verdict === "approved" ? ", approved" : a.verdict === "changes" ? ", changes requested" : ""}${a.report !== undefined ? `, report ${a.report}` : ""}`);
}

/** The draft put into the lead's composer; the owner reads and sends it. */
export const discussDraft = (i: Idea): string => `Let's discuss idea ${i.id}: ${i.title ?? i.text}`;
