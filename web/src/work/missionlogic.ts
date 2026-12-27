// The pure rules of the Missions screens [lc98-f2a]: filter, search, words for states, what each row offers, the editor's limits.
import { ASK_CLOSED_TEXT } from "../../../src/shared/askanswer.ts";
import type { BlockerKind, MissionStatusName, QueueReason, WorkStateName } from "../../../src/shared/workstate.ts";
import type { StatusTone } from "./parts.tsx";
import { safeTitle, type AssignmentView, type BlockerView, type MissionCard, type MissionDraft, type MissionValue, type PartView, type Person, type Priority, type Progress, type UsageRead } from "./types.ts";

export type MissionFilter = "all" | MissionStatusName;
export const MISSION_FILTERS: readonly { id: MissionFilter; label: string }[] = [
  { id: "all", label: "All" }, { id: "active", label: "Active" }, { id: "needs_attention", label: "Needs attention" },
  { id: "completed", label: "Completed" }, { id: "archived", label: "Archived" },
];

export function filterMissions(list: readonly MissionCard[], filter: MissionFilter, query: string): MissionCard[] {
  const q = query.trim().toLowerCase();
  return list.filter((m) => (filter === "all" || m.status === filter) && (q === "" || `${m.title}\n${m.objective}`.toLowerCase().includes(q)));
}

export const progressText = (p: Progress): string =>
  p.incomplete === true ? `at least ${p.completed} complete` : p.total > 0 ? `${p.completed} of ${p.total} complete` : "No assignments yet";
/** 0 = no bar. */
export const barTotal = (p: Progress): number => (p.incomplete === true ? 0 : p.total);

type Tag = { label: string; tone: StatusTone };
export const STATE_TAGS: Record<WorkStateName, Tag> = {
  queued: { label: "Queued", tone: "pending" },
  open: { label: "Open", tone: "neutral" },
  delivered: { label: "Delivered", tone: "pending" },
  working: { label: "Working", tone: "pending" },
  no_result: { label: "No result yet", tone: "attention" },
  stopping: { label: "Stopping", tone: "attention" },
  in_review: { label: "In review", tone: "pending" },
  ready_for_review: { label: "Ready for your review", tone: "attention" },
  changes_requested: { label: "Changes requested", tone: "attention" },
  done: { label: "Done", tone: "done" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};
export const STATUS_TAGS: Record<MissionStatusName, Tag> = {
  active: { label: "Active", tone: "pending" },
  needs_attention: { label: "Needs attention", tone: "attention" },
  completed: { label: "Completed", tone: "done" },
  archived: { label: "Archived", tone: "neutral" },
};
export const REASON_TEXT: Record<QueueReason, string> = {
  busy: "the agent is busy",
  previous: "the previous brief is not closed",
  hold: "on hold",
  draft: "unsent text in the terminal",
  offline: "the agent is offline",
  budget: "paused by the budget",
  no_editor: "the agent's input box is not visible",
};
const BLOCKER_TEXT: Record<BlockerKind, string> = { wait: "Waiting", hold: "On hold", cannot_start: "Cannot start", no_result: "No result yet" };
export const blockerLine = (b: BlockerView): string => `${BLOCKER_TEXT[b.kind]}: ${b.title}${b.note === undefined ? "" : ` (${b.note})`}`;

export type RowAction = "edit" | "reassign" | "cancel" | "stop" | "close" | "done" | "again";
export const ACTION_LABELS: Record<RowAction, string> = {
  edit: "Edit", reassign: "Reassign", cancel: "Cancel", stop: "Stop", close: "Close without a result", done: "Mark as done", again: "Assign again",
};
/** `openParts`: with open parts the server always refuses "done", so it is not offered. */
export function rowActions(p: PartView, openParts = 0): RowAction[] {
  switch (p.state) {
    case "queued": return ["edit", "reassign", "cancel"];
    case "open": case "delivered": case "working": case "no_result": return [...(p.idle === true ? ["stop", "close"] as const : ["stop"] as const), ...(openParts > 0 ? [] : ["done"] as const)];
    case "stopping": return p.idle === true ? ["close"] : [];
    case "cancelled": return ["again"];
    default: return [];
  }
}
export type ConfirmAction = "cancel" | "stop" | "close" | "done";
/** `openParts`: of the lead's objective, what a Stop passes on to the specialists. `review`: the record is a review. */
export function confirmText(action: ConfirmAction, title: string, p: PartView, openParts = 0, review = false): string {
  const what = `"${title}" (${p.task})`;
  const who = p.member.name;
  if (action === "cancel") return `Cancel ${who}'s queued assignment ${what}?`;
  if (action === "stop") return `Stop ${who}'s work on ${what}? The files stay as they are.${openParts > 0 ? ` ${who} is asked to stop its ${openParts} open ${openParts === 1 ? "part" : "parts"}.` : ""}`;
  if (action === "done") {
    // "working" without idle: the agent is at it now. Closing a record does not touch it, and its own later `done` changes nothing.
    const busy = p.state === "working" && p.idle !== true ? ` ${who} is working: the agent is not stopped. A summary or report it sends with done later is not stored.` : "";
    return `Mark ${what} as done for ${who}?${busy}${review ? " The review closes without a verdict." : ""}${p.reviewNext ? " The chosen reviewer starts now." : ""}`;
  }
  return `Close ${what} without a result from ${who}?`;
}

/** The completion gate as the rows show it; the server decides. */
export const openWorkOf = (rows: readonly AssignmentView[]): string[] =>
  rows.flatMap((r) => r.parts.filter((p) => p.state !== "done" && p.state !== "cancelled").map((p) => `${r.title} (${p.member.name}): ${STATE_TAGS[p.state].label}`));
/** The line under an answered question; "Already answered" records a fixed text the owner never wrote, so it is not quoted as theirs [lc113-a4]. */
export const answeredText = (a: string | null): string => (a === null ? "Answer not recorded" : a === ASK_CLOSED_TEXT ? a : `You answered: ${a}`);
export const firstDecision = (rows: readonly AssignmentView[]): string | undefined => rows.find((r) => r.decisions.some((d) => d.answered === undefined))?.id;
export const reviewHrefOf = (rows: readonly AssignmentView[]): string | undefined => rows.find((r) => r.reviewHref !== undefined)?.reviewHref;

export function ownersOf(r: AssignmentView): { member: Person; more: number } {
  return { member: r.parts[0]!.member, more: new Set(r.parts.map((p) => p.member.name)).size - 1 };
}
export const showsMeta = (r: AssignmentView): boolean => r.meta !== undefined && r.state !== "done" && r.state !== "cancelled";

export function costText(u: UsageRead | undefined): string {
  if (u === undefined) return "Reading…";
  if (u === "unread") return "Could not be read";
  if (u === null || !Number.isFinite(u.atLeast)) return "Not attributable";
  const from = u.from !== undefined && u.of !== undefined ? `, from ${u.from} of ${u.of} assignments` : "";
  // floored: "at least" must stay true
  const cents = Math.floor(u.atLeast * 100 + 1e-9);
  return cents < 1 ? `Under $0.01 recorded${from} (pi's estimate)` : `At least $${(cents / 100).toFixed(2)}${from} (pi's estimate)`;
}

// --- the editor ------------------------------------------------------------------------

export const TITLE_MAX = 80, OBJECTIVE_MAX = 2000, CRITERIA_MAX = 10, CRITERION_MAX = 200; // work.ts, the server's limits (missionlogic.test.ts)
export interface EditorForm { title: string; objective: string; /** One per line. */ criteria: string }
export const editorForm = (v?: MissionValue): EditorForm => ({ title: v?.title ?? "", objective: v?.objective ?? "", criteria: v?.criteria.join("\n") ?? "" });

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim(); // the server stores every text as one line
const values = (f: EditorForm) => ({ title: oneLine(f.title), objective: oneLine(f.objective), criteria: f.criteria.split("\n").map(oneLine).filter((c) => c !== "") });

/** What to send. With `opened` (the value the editor was opened with) only what the owner changed; `rev` = the newest known revision. */
export function editorDraft(f: EditorForm, opened?: MissionValue, rev: number | undefined = opened?.rev): MissionDraft {
  const v = values(f);
  if (opened === undefined) return v;
  const was = values(editorForm(opened));
  return {
    ...(v.title !== was.title ? { title: v.title } : {}),
    ...(v.objective !== was.objective ? { objective: v.objective } : {}),
    ...(v.criteria.join("\n") !== was.criteria.join("\n") ? { criteria: v.criteria } : {}),
    ...(rev !== undefined ? { rev } : {}),
  };
}
export function editorDirty(f: EditorForm, opened?: MissionValue): boolean {
  const a = values(f), b = values(editorForm(opened));
  return a.title !== b.title || a.objective !== b.objective || a.criteria.join("\n") !== b.criteria.join("\n");
}
export function editorProblem(f: EditorForm, opened?: MissionValue): string | undefined {
  const v = values(f);
  if (v.title === "") return "Add a title.";
  if (v.title.length > TITLE_MAX) return `The title is longer than ${TITLE_MAX} characters.`;
  if (v.objective === "") return "Add an objective.";
  if (v.objective.length > OBJECTIVE_MAX) return `The objective is longer than ${OBJECTIVE_MAX} characters.`;
  if (v.criteria.length > CRITERIA_MAX) return `At most ${CRITERIA_MAX} success criteria.`;
  const long = v.criteria.findIndex((c) => c.length > CRITERION_MAX);
  if (long >= 0) return `Criterion ${long + 1} is longer than ${CRITERION_MAX} characters.`;
  return opened !== undefined && !editorDirty(f, opened) ? "Nothing is changed yet." : undefined;
}

export interface EditForm { title: string; text: string; expect: string; extra?: string; pri: "" | Priority }
/** One of the owner's sections of a brief the server wrote (workbrief.ts quotes every line of it, so nothing inside is taken for a heading). "" = not there. */
export function briefSection(brief: string, heading: string): string {
  const lines = brief.split("\n");
  let i = lines.indexOf(`## ${heading}`);
  if (i < 0) return "";
  const out: string[] = [];
  for (i++; lines[i] === ""; i++);
  for (; lines[i]?.startsWith(">") === true; i++) out.push(lines[i]!.slice(lines[i]![1] === " " ? 2 : 1));
  return out.join("\n").trim();
}

/** The changed fields of `assign.edit`. An emptied title or description is left as it is; an emptied expected outcome or instruction goes out as "" and clears it. */
export function assignPatch(row: { title: string; text?: string; expect?: string; extra?: string }, f: EditForm): { title?: string; text?: string; expect?: string; extra?: string; pri?: Priority } {
  const title = safeTitle(f.title), text = f.text.trim(), expect = f.expect.trim(), extra = f.extra?.trim();
  return {
    ...(title !== "" && title !== row.title ? { title } : {}),
    ...(text !== "" && text !== (row.text ?? "").trim() ? { text } : {}),
    ...(expect !== (row.expect ?? "").trim() ? { expect } : {}),
    ...(extra !== undefined && extra !== (row.extra ?? "").trim() ? { extra } : {}),
    ...(f.pri !== "" ? { pri: f.pri } : {}),
  };
}
