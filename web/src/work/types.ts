// The view models of the New assignment dialog and the deliverable viewer [lc98-f1a]. The components take these and nothing else: no ws, no store. Every string may be herdr or agent text.
import type { BlockerKind, MissionStatusName, QueueReason, WorkStateName } from "../../../src/shared/workstate.ts";
import { langOf } from "./codehl.ts";

/** A teammate as the assignment form shows it. `key` is the role key; the lead is not in this list. */
export interface MemberChoice {
  key: string; name: string; role: string; avatar: string;
  /** What the server observed, as a sentence: "Free", "Busy: starts when Kit is free", "Offline: waits until Kit is back". */
  availability: string;
  /** Set = cannot be assigned; the reason is shown on the card. */
  disabled?: string;
  /** E.g. "Milo records the result" for a member without a shell. */
  note?: string;
}
export interface LeadChoice { name: string; avatar: string; working: boolean }
export interface MissionChoice { id: string; title: string }
/** What the dialog is opened with: an agent, an idea or a mission it was opened from. */
export interface AssignmentInitial { text?: string; title?: string; expect?: string; extra?: string; members?: string[]; mission?: string; idea?: string; replaces?: string; /** [lc130-u3b] offer the sample task while the text is empty */ sample?: true }
export type Priority = "high" | "normal" | "low";
export type Start = "now" | "free";
/** The fields of `assign.create` (design 6.1); `session` and `op` are the sender's. */
export interface AssignmentDraft {
  title: string; text: string; expect?: string; extra?: string;
  to: "lead" | { key: string; part?: string }[];
  pri: Priority; start: Start;
  mission?: string; newMission?: string; idea?: string; replaces?: string;
  approval: boolean; review?: string; steerLead?: true;
}

export type FileType = "markdown" | "text" | "code" | "diff" | "image" | "pdf" | "binary";
export interface FileView { name: string; type: FileType; size: number; copied?: string }
/** The content of the selected file. Images and PDFs are shown from their URL: `ready` without `text`. */
export type FileContent = { state: "loading" } | { state: "missing" } | { state: "error" } | { state: "ready"; text?: string; shortened?: boolean };
/** `ready` waits for the owner, `in_review` for another agent. */
export type ReviewState = "working" | "none" | "ready" | "in_review" | "changes" | "approved";
export interface ReviewEntry { rev: number; verdict: "approved" | "changes"; by: string; owner?: boolean; when: string; note?: string }
export interface DeliverableView {
  id: string; title: string;
  creator: { name: string; role: string; avatar: string };
  /** E.g. "Desktop checkout · 10:34". */
  context: string;
  state: ReviewState;
  /** The revision shown, and the newest one that exists. */
  rev: number; newest: number;
  notReviewed?: true;
  /** The files of `rev`, in the server's order: `fileUrl` and `onFile` use these indices. */
  files: FileView[];
  history: ReviewEntry[];
}

const IMAGE = ["png", "jpg", "jpeg", "gif", "webp"];
const PLAIN = ["txt", "log", "csv"];
/** A label for a file by its name. The server decides what the bytes really are. */
export function fileTypeOf(name: string): FileType {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "diff" || ext === "patch") return "diff";
  if (ext === "pdf") return "pdf";
  if (IMAGE.includes(ext)) return "image";
  if (PLAIN.includes(ext)) return "text";
  return ext === "svg" || langOf(name) !== undefined ? "code" : "binary"; // SVG and HTML are only ever text (design 3.6)
}

/** The queue's title set (TITLE_RE): quotes and long dashes are mapped, everything else outside it is dropped. Empty when nothing is left. */
export function safeTitle(raw: string, max = 80): string {
  const s = raw.slice(0, 2000).normalize("NFC") // cut first: NFC over a long run of combining marks grows with its square
    .replace(/[«»‘-‟‹›"`´]/g, "'")
    .replace(/[‒-―−]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N} .,:;'()\/+_&!?%#@-]|[ᅟᅠㅤﾠ]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  return [...s].slice(0, max).join("").trim();
}

// --- Missions [lc98-f2a] ---------------------------------------------------------------

/** Someone of the team, or a former member: the name from the record and an art file. */
export interface Person { name: string; avatar: string }
export interface Progress { completed: number; total: number; incomplete?: true }
export interface BlockerView { title: string; kind: BlockerKind; note?: string }
export interface MissionCard {
  id: string; href: string; title: string; objective: string;
  status: MissionStatusName; lead: Person; participants: Person[];
  progress: Progress; decisions: number; blockers: BlockerView[]; deliverables: number;
  /** The last meaningful thing recorded. Absent = nothing recorded. */
  update?: { text: string; when: string };
}
/** `answered`: absent = the owner is asked now; a string = what was answered; null = not recorded. */
export interface DecisionView { id: string; text: string; options: string[]; when: string; answered?: string | null }
export interface PartView {
  /** The assignment id: what `onAction` names. */
  id: string; member: Person; task: string;
  state: WorkStateName; reason?: QueueReason;
  /** This member's responsibility, of a group. */
  responsibility?: string;
  /** Observed idle or offline: "Close without a result" is offered. */
  idle?: boolean;
  /** An independent review is set, and the newest revision has none [lc98-f9 R37]. */
  notReviewed?: true;
  /** The record is a review: closing it gives no verdict [lc109]. */
  review?: true;
  /** A chosen reviewer starts when this part is done [lc109]. */
  reviewNext?: true;
}
/** A lower bound in US dollars; `from`/`of` say over how many assignments (the mission total). */
export interface UsageView { atLeast: number; from?: number; of?: number }
/** null: not attributable. "unread": a read failed, so nothing is claimed about the cost. */
export type UsageRead = UsageView | "unread" | null;
/** One row: one assignment chain, or one objective group (C5). */
export interface AssignmentView {
  id: string; title: string;
  state: WorkStateName; reason?: QueueReason;
  /** Of the lead's objective: the parts it handed out that are still open. */
  openParts?: number;
  /** [w114e39fb-f9] Outside work: the request it came from and the assistant's label (hostile text). */
  ext?: { request: string; label: string };
  /** Never empty. */
  parts: PartView[];
  /** E.g. "Pip, Ada · Normal priority · Immediately · Approval required". */
  meta?: string;
  text?: string; expect?: string; extra?: string;
  notReviewed?: true;
  /** Titles of the assignments this one depends on. */
  buildsOn: string[];
  /** Proven handoffs and review assignments, as sentences (design 5.3). */
  handoffs: string[]; reviews: string[];
  decisions: DecisionView[];
  /** Agent messages of the last 24 h; `conversations` are the links for anything older. */
  messages: { from: string; to: string; when: string; text: string }[];
  conversations: { name: string; href: string }[];
  deliverables: { title: string; href: string }[];
  /** Set while the result waits for the owner's approval. */
  reviewHref?: string;
  /** Files handed in for this assignment (G13). */
  fileCount?: number;
  historyHref?: string;
  /** Asked for with `onUsage`: absent = no answer yet, null = not attributable. */
  usage?: UsageRead;
}
export interface MissionDetailView {
  id: string; title: string; objective: string; criteria: string[];
  /** Of a completed mission: the criteria the owner ticked. */
  met?: string[];
  status: MissionStatusName;
  lead: Person;
  /** `lead` = Milo's own words; `records` = the fixed sentences of the records. */
  briefing: { lead?: string; records?: string };
  progress: Progress;
  /** All parts are done and Milo's own objective is still open. */
  wrapping?: boolean;
  assignments: AssignmentView[];
  /** The mission's questions; the pending ones are shown above the rows. */
  asks?: DecisionView[];
  participants: (Person & { role: string; former?: boolean })[];
  usage?: UsageRead;
}
/** An assignment that can be linked to a mission (`mission.link`). */
export interface LinkChoice { id: string; title: string; member: Person; state: WorkStateName }
export interface MissionValue { title: string; objective: string; criteria: string[]; rev: number }
/** `mission.create` (all fields) or `mission.edit` (the changed ones and `rev`). */
export interface MissionDraft { title?: string; objective?: string; criteria?: string[]; rev?: number }
