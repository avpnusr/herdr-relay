// lc98-w1c: the ws protocol of Team Room 3.0 (shared, browser-safe).
// Client messages, server answers, view types and strict parsers on BOTH sides.
// Every message is bounded and rejects unknown keys; ids/enums/state names come from
// work.ts / workstate.ts / queue.ts, never free text. No fs, process or clock reads.
import { isPaneId, isSessionName } from "../server/ids.ts";
import { ASK_OPTIONS_MAX, isAssignFrom, isDeliverFile, isKind, isMission, isOption, isTitle, isVerdict, parseProgressBody, type DeliverFile, type ProgressBody } from "./queueassign.ts";
import { ASKS_MAX, TIME_MAX, TASK_RE, BRIEF_MAX_BYTES, type QueueBy } from "./queue.ts";
import { parseAsk, type AskView } from "./queueview.ts";
import { isValidAvatarId, isValidMemberKey, isValidMemberName, isValidRoleLabel, MEMBERS_MAX, type AvatarId } from "./members.ts";
import { carriesToken } from "./agentui.ts";
import {
  MISSION_STATES, WORK_ASSIGN_ID_RE, WORK_CRITERIA_MAX, WORK_CRITERION_MAX, WORK_DECISION_MAX, WORK_ID_RE,
  WORK_IDEAS_MAX, WORK_LABELS_MAX, WORK_LINE_MAX, WORK_NOTE_MAX, WORK_OBJECTIVE_MAX, WORK_OP_RE, WORK_PLANNED_MAX,
  WORK_SHA_RE, WORK_TITLE_MAX, normalizeWorkText, parseWorkLine, type MissionState, type WorkEvent, type WorkReview,
} from "./work.ts";
import {
  QUEUE_REASONS, WORK_STATES, type BlockerKind, type MissionStatusName, type QueueReason, type WorkStateName,
} from "./workstate.ts";

// --- bounds and closed sets ------------------------------------------------------------------

export const WORK_TEXT_MAX = 64_000;
export const WORK_CLIENT_MAX_BYTES = 256 * 1024;
export const WORK_ANSWER_MAX_BYTES = 512 * 1024;
export const WORK_MISSIONS_MAX = 200;
export const WORK_ASSIGNMENTS_MAX = 400;
export const WORK_DELIVERABLES_MAX = 200;
export const WORK_JOURNAL_MAX = 400;
export const WORK_MEMBERS_MAX = MEMBERS_MAX;
export const WORK_ASK_TEXT_MAX = 2000;
export const WORK_OPTION_MAX = ASK_OPTIONS_MAX;
export const WORK_SEARCH_MAX = 200;
export const WORK_NOTICE_MAX = 300;
export const WORK_META_MAX = 300;
export const WORK_SENTENCE_MAX = 500;
export const WORK_HREF_MAX = 500;
export const WORK_BRIEFS_MAX = 50;
export const WORK_DECISION_RESULTS_MAX = 50;

export const WORK_RESULT_CODES = [
  "no_team", "container", "no_cli", "member", "leaving", "foreign", "joining", "full", "started",
  "changed", "open_work", "not_found", "text", "rate", "busy", "failed",
] as const;
export type WorkResultCode = (typeof WORK_RESULT_CODES)[number];

export const WORK_PRIORITIES = ["high", "normal", "low"] as const;
export type WorkPriority = (typeof WORK_PRIORITIES)[number];
export const WORK_STARTS = ["now", "free"] as const;
export type WorkStart = (typeof WORK_STARTS)[number];

export const WORK_BLOCKER_KINDS = ["wait", "hold", "cannot_start", "no_result"] as const satisfies readonly BlockerKind[];
export const WORK_REVIEW_STATES = ["working", "none", "ready", "changes", "approved"] as const;
export type WorkReviewState = (typeof WORK_REVIEW_STATES)[number];
export const WORK_FILE_TYPES = ["markdown", "text", "code", "diff", "image", "pdf", "binary"] as const;
export type WorkFileType = (typeof WORK_FILE_TYPES)[number];
export const WORK_DELIVERABLE_FILTERS = ["all", "working", "none", "ready", "in_review", "changes", "approved"] as const;
export type WorkDeliverableFilter = (typeof WORK_DELIVERABLE_FILTERS)[number];

export const JOURNAL_KINDS = [
  "assigned", "started", "handed_in", "completed", "verdict", "owner_review", "asked", "decided",
  "cancelled", "closed", "mission_created", "mission_completed",
] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];
export const JOURNAL_CATEGORIES = ["all", "results", "handoffs", "decisions"] as const;
export type JournalCategory = (typeof JOURNAL_CATEGORIES)[number];
export const WORK_HISTORY_KINDS = ["assigned", "sent", "done", "cancel", "drop", "deliver", "reassign", "progress"] as const;
export type WorkHistoryKind = (typeof WORK_HISTORY_KINDS)[number];
export const WORK_DECISIONS_STATES = ["ok", "container", "unreadable"] as const;
export type WorkDecisionsState = (typeof WORK_DECISIONS_STATES)[number];

// --- client messages (writes and reads) ------------------------------------------------------

export interface WorkMemberTarget { key: string; part?: string }
export type WorkTarget = "lead" | WorkMemberTarget[];

export type WorkClientMsg =
  | {
      t: "assign.create"; session: string; op: string;
      title: string; text: string; expect?: string; extra?: string;
      to: WorkTarget; pri: WorkPriority; start: WorkStart;
      mission?: string; newMission?: string; idea?: string; replaces?: string;
      approval: boolean; review?: string; steerLead?: true;
    }
  | {
      t: "assign.edit"; session: string; op: string; id: string;
      title?: string; text?: string; expect?: string; extra?: string;
      pri?: WorkPriority; mission?: string | null; approval?: boolean; review?: string | null;
    }
  | { t: "assign.move"; session: string; op: string; id: string; to: WorkTarget }
  | { t: "assign.cancel"; session: string; op: string; id: string; mode: "queued" | "stop" | "final" }
  | { t: "assign.done"; session: string; op: string; id: string }
  | {
      t: "mission.create"; session: string; op: string;
      title: string; objective: string; criteria?: string[];
      ideas?: string[]; labels?: string[];
    }
  | {
      t: "mission.edit"; session: string; op: string; id: string; rev: number;
      title?: string; objective?: string; criteria?: string[];
      ideas?: string[]; labels?: string[];
    }
  | { t: "mission.state"; session: string; op: string; id: string; to: MissionState; criteria?: string[] }
  | { t: "mission.link"; session: string; op: string; id: string; assignment: string; on: boolean }
  | { t: "review.approve"; session: string; op: string; a: string; rev: number; digest: string }
  | { t: "review.changes"; session: string; op: string; a: string; rev: number; digest: string; note: string; to?: string }
  | { t: "review.request"; session: string; op: string; a: string; rev?: number; digest?: string; to?: string }
  | { t: "ask.close"; session: string; op: string; ask: string }
  | { t: "work.sub" | "work.unsub"; session: string }
  | { t: "work.missions"; session: string }
  | { t: "work.mission"; session: string; id: string }
  | { t: "work.assignment"; session: string; id: string }
  | {
      t: "work.deliverables"; session: string; before?: number;
      mission?: string; assignment?: string; member?: string; state?: WorkDeliverableFilter; type?: WorkFileType; q?: string;
    }
  | {
      t: "work.journal"; session: string; from: number; to: number; before?: number;
      mission?: string; assignment?: string; member?: string; kind?: JournalKind; category?: JournalCategory; q?: string;
    }
  | { t: "work.members"; session: string }
  | { t: "work.decisions"; session: string };

export const WORK_CLIENT_TYPES = [
  "assign.create", "assign.edit", "assign.move", "assign.cancel", "assign.done",
  "mission.create", "mission.edit", "mission.state", "mission.link",
  "review.approve", "review.changes", "review.request",
  "ask.close",
  "work.sub", "work.unsub", "work.missions", "work.mission", "work.assignment",
  "work.deliverables", "work.journal", "work.members", "work.decisions",
] as const;
export const isWorkClientType = (t: string): boolean => (WORK_CLIENT_TYPES as readonly string[]).includes(t);

// --- answer view types -----------------------------------------------------------------------

export interface WorkPerson { name: string; avatar: AvatarId }
export interface WorkParticipant extends WorkPerson { role: string; former?: true }
export interface WorkProgress { completed: number; total: number; incomplete?: true }
export interface WorkDecisionView { id: string; text: string; options: string[]; ts: number; answered?: string | null }
export interface WorkBlockerView { id: string; title: string; kind: BlockerKind; note?: string }
export interface WorkMessageView { from: string; to: string; ts: number; text: string }
export interface WorkConversationLink { name: string; href: string }
export interface WorkDeliverableLink { title: string; href: string }
export interface WorkUsageView { atLeast: number; from?: number; of?: number }
export interface WorkPartView {
  id: string; task: string; member: WorkPerson; state: WorkStateName;
  reason?: QueueReason; responsibility?: string; idle?: true; notReviewed?: true; review?: true; reviewNext?: true;
}
export interface WorkAssignmentView {
  id: string; root: string; title: string; state: WorkStateName; reason?: QueueReason; openParts?: number;
  /** [w114e39fb-b8b] origin of outside work (design 11.2): the request id and the assistant's label. */
  ext?: { request: string; label: string };
  parts: WorkPartView[]; meta?: string; text?: string; expect?: string;
  buildsOn: string[]; buildsOnIds?: string[]; handoffs: string[]; reviews: string[];
  decisions: WorkDecisionView[]; messages: WorkMessageView[];
  conversations: WorkConversationLink[]; deliverables: WorkDeliverableLink[];
  historyHref?: string; fileCount: number; mission?: string; worker?: string; ts: number;
  usage?: WorkUsageView | null; extra?: string; notReviewed?: true;
}
export interface WorkMissionCard {
  id: string; title: string; objective: string; status: MissionStatusName;
  lead: WorkPerson; participants: WorkPerson[]; progress: WorkProgress;
  decisions: number; blockers: WorkBlockerView[]; deliverables: number;
  update?: { text: string; ts: number };
}
export interface WorkFileInfo extends DeliverFile { type?: WorkFileType; available?: boolean; late?: number }
export interface WorkReviewEntry {
  rev: number; verdict: "approved" | "changes"; by: string; owner?: true; ts: number; note?: string; digest?: string;
}
export interface WorkDeliverableSummary {
  id: string; title: string; mission?: string;
  worker: string; workerName: string; workerRole: string; workerAvatar: AvatarId;
  ts: number; rev: number; newest: number; state: WorkStateName; reason?: QueueReason;
  files: WorkFileInfo[]; history: WorkReviewEntry[]; digest?: string; fileCount: number;
  notReviewed?: true;
}
export interface WorkRevisionView {
  root: string; rev: number; assignmentId: string; files: WorkFileInfo[];
  doneSummary: string; at: number; doneAt?: number; digest: string;
}
export interface WorkChainItem {
  id: string; task: string; worker: string; from: string; by: QueueBy; kind: "task" | "review";
  title: string; ts: number; entryId?: string; sentAt?: number; doneAt?: number; doneSummary?: string;
  cancelTs?: number; cancelFinal?: true; dropped?: true; revises?: string; replaces?: string;
  parent?: string; mission?: string; verdict?: "approved" | "changes"; brief?: string;
}
export interface WorkHistoryEntry {
  kind: WorkHistoryKind; ts: number; id: string;
  worker?: string; from?: string; title?: string; summary?: string; files?: WorkFileInfo[];
  replaces?: string; revises?: string; final?: true; verdict?: "approved" | "changes"; late?: true;
  progress?: ProgressBody;
}
export interface WorkBriefVersion { sha: string; ts: number; text: string }
export interface WorkJournalEvent {
  ts: number; kind: JournalKind; actor: string; to?: string; assignment?: string; mission?: string; missionLabel?: string;
  replaces?: string; sentAt?: number; title?: string; text?: string;
}
export interface WorkDecisionResult { id: string; title: string; member: WorkPerson; at?: number; changes?: true }
export interface WorkDecisionsOk {
  t: "work.decisions"; session: string; state: "ok";
  asks: AskView[]; results: WorkDecisionResult[];
  lead?: WorkPerson; leadPane?: string; unpaired?: number; more?: true; notice?: string;
}
export interface WorkDecisionsEmpty {
  t: "work.decisions"; session: string; state: "container" | "unreadable"; notice?: string;
}
export type WorkDecisionsMsg = WorkDecisionsOk | WorkDecisionsEmpty;
export interface WorkMembersMsg {
  t: "work.members"; session: string;
  members: { key: string; name: string; role: string; avatar: AvatarId; availability: string; disabled?: string; note?: string }[];
  lead?: { name: string; avatar: AvatarId; working: boolean };
  why?: string;
}
export interface WorkMissionDetail {
  id: string; title: string; objective: string; criteria: string[]; met?: string[];
  state: MissionState; rev: number; ideas: string[]; labels: string[];
  createdAt: number; updatedAt: number; status: MissionStatusName;
  lead?: WorkPerson; participants?: WorkParticipant[];
  briefing?: { lead?: string; records?: string }; progress: WorkProgress; wrapping?: true;
  assignments: WorkAssignmentView[]; asks: WorkDecisionView[];
  deliverables: WorkDeliverableSummary[]; events: WorkEvent[];
  usage?: WorkUsageView | null;
}
export interface WorkResultMsg {
  t: "work.result"; op: string; ok: boolean; code?: WorkResultCode;
  ids?: string[];
  perMember?: { key: string; ok: boolean; id?: string; task?: string; code?: WorkResultCode; notice?: string }[];
}
export type WorkServerMsg =
  | { t: "work.head"; session: string; rev: number }
  | {
      t: "work.missions"; session: string; missions: WorkMissionCard[]; assignments: WorkAssignmentView[];
      more?: true; notice?: string;
    }
  | { t: "work.mission"; session: string; mission: WorkMissionDetail; more?: true; notice?: string }
  | {
      t: "work.assignment"; session: string; id: string; root: string; assignment: WorkAssignmentView;
      brief?: string; briefs?: WorkBriefVersion[]; chain: WorkChainItem[]; revisions: WorkRevisionView[]; reviews: WorkReview[];
      history: WorkHistoryEntry[]; more?: true; notice?: string;
    }
  | { t: "work.deliverables"; session: string; items: WorkDeliverableSummary[]; more?: true; notice?: string }
  | { t: "work.journal"; session: string; events: WorkJournalEvent[]; more?: true }
  | WorkMembersMsg
  | WorkDecisionsMsg
  | WorkResultMsg;

// --- strict parser helpers (shared by client and server parsers) -----------------------------

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;
const isStr = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isIntIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const isTs = (v: unknown): v is number => isIntIn(v, 0, TIME_MAX);
const isRev = (v: unknown): v is number => isIntIn(v, 1, 1_000_000);
const isAssignId = (v: unknown): v is string => isStr(v) && WORK_ASSIGN_ID_RE.test(v);
const isMissionId = (v: unknown): v is string => isStr(v) && WORK_ID_RE.test(v);
const isOp = (v: unknown): v is string => isStr(v) && WORK_OP_RE.test(v);
const isSha = (v: unknown): v is string => isStr(v) && WORK_SHA_RE.test(v);
const isTask = (v: unknown): v is string => isStr(v) && TASK_RE.test(v);
const isLeadOrKey = (v: unknown): v is string => v === "lead" || isValidMemberKey(v);
const isState = (v: unknown): v is WorkStateName => isStr(v) && (WORK_STATES as readonly string[]).includes(v);
const isReason = (v: unknown): v is QueueReason => isStr(v) && (QUEUE_REASONS as readonly string[]).includes(v);
const isMissionState = (v: unknown): v is MissionState => isStr(v) && (MISSION_STATES as readonly string[]).includes(v);
const isResultCode = (v: unknown): v is WorkResultCode => isStr(v) && (WORK_RESULT_CODES as readonly string[]).includes(v);
const isPriority = (v: unknown): v is WorkPriority => isStr(v) && (WORK_PRIORITIES as readonly string[]).includes(v);
const isStart = (v: unknown): v is WorkStart => isStr(v) && (WORK_STARTS as readonly string[]).includes(v);
const isBlockerKind = (v: unknown): v is BlockerKind => isStr(v) && (WORK_BLOCKER_KINDS as readonly string[]).includes(v);
const isJournalKind = (v: unknown): v is JournalKind => isStr(v) && (JOURNAL_KINDS as readonly string[]).includes(v);
const isJournalCategory = (v: unknown): v is JournalCategory => isStr(v) && (JOURNAL_CATEGORIES as readonly string[]).includes(v);
const isDeliverableFilter = (v: unknown): v is WorkDeliverableFilter => isStr(v) && (WORK_DELIVERABLE_FILTERS as readonly string[]).includes(v);
const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const hasOnly = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const wellFormed = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
};

/** Free text from either side: bound in UTF-16 units, well-formed, no NUL/C0/C1 except LF/CR/TAB. */
const wireBody = (v: unknown, max: number, allowEmpty = false): string | undefined => {
  if (!isStr(v) || !wellFormed(v) || v.length > max) return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(v)) return undefined;
  if (!allowEmpty && v.trim().length === 0) return undefined;
  return v;
};

/** A single-line server view string: already normalised (same normaliser as work.ts), exact. */
const exactText = (v: unknown, max: number, min = 1): string | undefined => {
  if (!isStr(v)) return undefined;
  const n = normalizeWorkText(v, max);
  return n !== undefined && n === v && n.length >= min ? n : undefined;
};
/** A mission/free text field from a client: normalised to the work-log rules. */
const normText = (v: unknown, max: number): string | undefined => normalizeWorkText(v, max);

const isAssignTitle = (v: unknown, allowEmpty: boolean): v is string =>
  isStr(v) && ((allowEmpty && v === "") || isTitle(v));
const isHref = (v: unknown): v is string => {
  if (!isStr(v) || v.length < 2 || v.length > WORK_HREF_MAX || /[\s\u0000-\u001f\u007f-\u009f]/.test(v)) return false;
  if (v.startsWith("#/")) return true;
  return v.startsWith("/") && !v.startsWith("//");
};

const parseArray = <T>(v: unknown, max: number, parse: (x: unknown) => T | undefined, dense = true): T[] | undefined => {
  if (!Array.isArray(v) || v.length > max) return undefined;
  if (dense && Object.keys(v).length !== v.length) return undefined;
  const out: T[] = [];
  for (let i = 0; i < v.length; i++) {
    if (!has(v, String(i))) return undefined;
    const x = parse(v[i]);
    if (x === undefined) return undefined;
    out.push(x);
  }
  return out;
};

const parseCriteria = (v: unknown): string[] | undefined =>
  parseArray(v, WORK_CRITERIA_MAX, (x) => normText(x, WORK_CRITERION_MAX));

const parseIdeas = (v: unknown): string[] | undefined => parseArray(v, WORK_IDEAS_MAX, (x) => isAssignId(x) ? x : undefined);
const parseLabels = (v: unknown): string[] | undefined => parseArray(v, WORK_LABELS_MAX, (x) => isMission(x) ? x : undefined);

const parseTargets = (v: unknown): WorkTarget | undefined => {
  if (v === "lead") return "lead";
  const list = parseArray(v, WORK_MEMBERS_MAX, (x) => {
    if (!isPlain(x) || !hasOnly(x, ["key", "part"])) return undefined;
    if (!isValidMemberKey(x.key)) return undefined;
    if (has(x, "part")) {
      const part = wireBody(x.part, WORK_TEXT_MAX);
      if (part === undefined) return undefined;
      return { key: x.key, part };
    }
    return { key: x.key };
  });
  if (list === undefined || list.length < 1) return undefined;
  const seen = new Set<string>();
  for (const t of list) { if (seen.has(t.key)) return undefined; seen.add(t.key); }
  return list;
};

const textTotal = (parts: (string | undefined)[]): boolean => {
  let n = 0;
  for (const p of parts) if (p !== undefined) n += p.length;
  return n <= WORK_TEXT_MAX;
};

/** Parse one work.* / assign.* / mission.* / review.* client message. undefined = refuse. */
export function parseWorkClientMsg(raw: string): WorkClientMsg | undefined {
  if (byteLen(raw) > WORK_CLIENT_MAX_BYTES) return undefined;
  let m: unknown;
  try { m = JSON.parse(raw); } catch { return undefined; }
  if (!isPlain(m) || !isStr(m.t)) return undefined;
  // shape dispatch by type, each with its own closed key list
  if (m.t === "assign.create") {
    if (!hasOnly(m, ["t", "session", "op", "title", "text", "expect", "extra", "to", "pri", "start", "mission", "newMission", "idea", "replaces", "approval", "review", "steerLead"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op)) return undefined;
    if (!has(m, "title") || !isAssignTitle(m.title, true)) return undefined;
    if (!has(m, "text")) return undefined;
    const text = wireBody(m.text, WORK_TEXT_MAX); if (text === undefined) return undefined;
    if (has(m, "expect") && wireBody(m.expect, WORK_TEXT_MAX) === undefined) return undefined;
    if (has(m, "extra") && wireBody(m.extra, WORK_TEXT_MAX) === undefined) return undefined;
    const expect = has(m, "expect") ? m.expect as string : undefined;
    const extra = has(m, "extra") ? m.extra as string : undefined;
    if (!has(m, "to")) return undefined;
    const to = parseTargets(m.to); if (to === undefined) return undefined;
    const partsText = Array.isArray(to) ? to.map((x) => x.part) : [];
    if (!textTotal([text, expect, extra, ...partsText])) return undefined;
    if (!isPriority(m.pri) || !isStart(m.start)) return undefined;
    if (has(m, "mission") && !isMissionId(m.mission)) return undefined;
    if (has(m, "newMission")) {
      if (has(m, "mission")) return undefined;
      if (normText(m.newMission, WORK_TITLE_MAX) === undefined) return undefined;
    }
    if (has(m, "idea") && !isAssignId(m.idea)) return undefined;
    if (has(m, "replaces") && !isAssignId(m.replaces)) return undefined;
    if (!has(m, "approval") || !isBool(m.approval)) return undefined;
    if (has(m, "review") && !isLeadOrKey(m.review)) return undefined;
    if (has(m, "steerLead") && m.steerLead !== true) return undefined;
    const out: Extract<WorkClientMsg, { t: "assign.create" }> = {
      t: "assign.create", session: m.session, op: m.op, title: m.title as string, text, to,
      pri: m.pri, start: m.start, approval: m.approval,
    };
    if (expect !== undefined) out.expect = expect;
    if (extra !== undefined) out.extra = extra;
    if (has(m, "mission")) out.mission = m.mission as string;
    if (has(m, "newMission")) out.newMission = normText(m.newMission, WORK_TITLE_MAX)!;
    if (has(m, "idea")) out.idea = m.idea as string;
    if (has(m, "replaces")) out.replaces = m.replaces as string;
    if (has(m, "review")) out.review = m.review as string;
    if (has(m, "steerLead")) out.steerLead = true;
    return out;
  }
  if (m.t === "assign.edit") {
    if (!hasOnly(m, ["t", "session", "op", "id", "title", "text", "expect", "extra", "pri", "mission", "approval", "review"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.id)) return undefined;
    const out: Extract<WorkClientMsg, { t: "assign.edit" }> = { t: "assign.edit", session: m.session, op: m.op, id: m.id };
    let changed = 0;
    if (has(m, "title")) { if (!isAssignTitle(m.title, true)) return undefined; out.title = m.title as string; changed++; }
    if (has(m, "text")) { const x = wireBody(m.text, WORK_TEXT_MAX); if (x === undefined) return undefined; out.text = x; changed++; }
    if (has(m, "expect")) { const x = wireBody(m.expect, WORK_TEXT_MAX, true); if (x === undefined) return undefined; out.expect = x; changed++; }
    if (has(m, "extra")) { const x = wireBody(m.extra, WORK_TEXT_MAX, true); if (x === undefined) return undefined; out.extra = x; changed++; }
    if (!textTotal([out.text, out.expect, out.extra])) return undefined;
    if (has(m, "pri")) { if (!isPriority(m.pri)) return undefined; out.pri = m.pri; changed++; }
    if (has(m, "mission")) {
      if (m.mission === null || m.mission === "") out.mission = m.mission === null ? null : "";
      else if (isMissionId(m.mission)) out.mission = m.mission;
      else return undefined;
      changed++;
    }
    if (has(m, "approval")) { if (!isBool(m.approval)) return undefined; out.approval = m.approval; changed++; }
    if (has(m, "review")) {
      if (m.review === null || m.review === "") out.review = m.review === null ? null : "";
      else if (isLeadOrKey(m.review)) out.review = m.review;
      else return undefined;
      changed++;
    }
    if (changed === 0) return undefined;
    return out;
  }
  if (m.t === "assign.move") {
    if (!hasOnly(m, ["t", "session", "op", "id", "to"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.id) || !has(m, "to")) return undefined;
    const to = parseTargets(m.to); if (to === undefined) return undefined;
    return { t: "assign.move", session: m.session, op: m.op, id: m.id, to };
  }
  if (m.t === "assign.cancel") {
    if (!hasOnly(m, ["t", "session", "op", "id", "mode"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.id)) return undefined;
    if (m.mode !== "queued" && m.mode !== "stop" && m.mode !== "final") return undefined;
    return { t: "assign.cancel", session: m.session, op: m.op, id: m.id, mode: m.mode };
  }
  if (m.t === "assign.done") {
    if (!hasOnly(m, ["t", "session", "op", "id"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.id)) return undefined;
    return { t: "assign.done", session: m.session, op: m.op, id: m.id };
  }
  if (m.t === "mission.create") {
    if (!hasOnly(m, ["t", "session", "op", "title", "objective", "criteria", "ideas", "labels"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op)) return undefined;
    const title = normText(m.title, WORK_TITLE_MAX), objective = normText(m.objective, WORK_OBJECTIVE_MAX);
    if (title === undefined || objective === undefined) return undefined;
    const out: Extract<WorkClientMsg, { t: "mission.create" }> = { t: "mission.create", session: m.session, op: m.op, title, objective };
    if (has(m, "criteria")) { const c = parseCriteria(m.criteria); if (c === undefined) return undefined; out.criteria = c; }
    if (has(m, "ideas")) { const i = parseIdeas(m.ideas); if (i === undefined) return undefined; out.ideas = i; }
    if (has(m, "labels")) { const l = parseLabels(m.labels); if (l === undefined) return undefined; out.labels = l; }
    return out;
  }
  if (m.t === "mission.edit") {
    if (!hasOnly(m, ["t", "session", "op", "id", "rev", "title", "objective", "criteria", "ideas", "labels"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isMissionId(m.id) || !isRev(m.rev)) return undefined;
    const out: Extract<WorkClientMsg, { t: "mission.edit" }> = { t: "mission.edit", session: m.session, op: m.op, id: m.id, rev: m.rev };
    let changed = 0;
    if (has(m, "title")) { const x = normText(m.title, WORK_TITLE_MAX); if (x === undefined) return undefined; out.title = x; changed++; }
    if (has(m, "objective")) { const x = normText(m.objective, WORK_OBJECTIVE_MAX); if (x === undefined) return undefined; out.objective = x; changed++; }
    if (has(m, "criteria")) { const x = parseCriteria(m.criteria); if (x === undefined) return undefined; out.criteria = x; changed++; }
    if (has(m, "ideas")) { const x = parseIdeas(m.ideas); if (x === undefined) return undefined; out.ideas = x; changed++; }
    if (has(m, "labels")) { const x = parseLabels(m.labels); if (x === undefined) return undefined; out.labels = x; changed++; }
    if (changed === 0) return undefined;
    return out;
  }
  if (m.t === "mission.state") {
    if (!hasOnly(m, ["t", "session", "op", "id", "to", "criteria"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isMissionId(m.id) || !isMissionState(m.to)) return undefined;
    const out: Extract<WorkClientMsg, { t: "mission.state" }> = { t: "mission.state", session: m.session, op: m.op, id: m.id, to: m.to };
    if (has(m, "criteria")) { const c = parseCriteria(m.criteria); if (c === undefined) return undefined; out.criteria = c; }
    return out;
  }
  if (m.t === "mission.link") {
    if (!hasOnly(m, ["t", "session", "op", "id", "assignment", "on"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isMissionId(m.id) || !isAssignId(m.assignment) || !isBool(m.on)) return undefined;
    return { t: "mission.link", session: m.session, op: m.op, id: m.id, assignment: m.assignment, on: m.on };
  }
  if (m.t === "review.approve") {
    if (!hasOnly(m, ["t", "session", "op", "a", "rev", "digest"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.a) || !isRev(m.rev) || !isSha(m.digest)) return undefined;
    return { t: "review.approve", session: m.session, op: m.op, a: m.a, rev: m.rev, digest: m.digest };
  }
  if (m.t === "review.changes") {
    if (!hasOnly(m, ["t", "session", "op", "a", "rev", "digest", "note", "to"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.a) || !isRev(m.rev) || !isSha(m.digest)) return undefined;
    const note = normText(m.note, WORK_NOTE_MAX); if (note === undefined) return undefined;
    const out: Extract<WorkClientMsg, { t: "review.changes" }> = { t: "review.changes", session: m.session, op: m.op, a: m.a, rev: m.rev, digest: m.digest, note };
    if (has(m, "to")) { if (!isLeadOrKey(m.to)) return undefined; out.to = m.to; }
    return out;
  }
  if (m.t === "review.request") {
    if (!hasOnly(m, ["t", "session", "op", "a", "rev", "digest", "to"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.a)) return undefined;
    const out: Extract<WorkClientMsg, { t: "review.request" }> = { t: "review.request", session: m.session, op: m.op, a: m.a };
    if (has(m, "rev")) { if (!isRev(m.rev)) return undefined; out.rev = m.rev; }
    if (has(m, "digest")) { if (!isSha(m.digest)) return undefined; out.digest = m.digest; }
    if (has(m, "to")) { if (!isLeadOrKey(m.to)) return undefined; out.to = m.to; }
    return out;
  }
  if (m.t === "ask.close") {
    if (!hasOnly(m, ["t", "session", "op", "ask"])) return undefined;
    if (!isSessionName(m.session) || !isOp(m.op) || !isAssignId(m.ask)) return undefined;
    return { t: "ask.close", session: m.session, op: m.op, ask: m.ask };
  }
  // --- reads ---
  if (m.t === "work.sub" || m.t === "work.unsub") {
    if (!hasOnly(m, ["t", "session"]) || !isSessionName(m.session)) return undefined;
    return { t: m.t, session: m.session };
  }
  if (m.t === "work.missions" || m.t === "work.members" || m.t === "work.decisions") {
    if (!hasOnly(m, ["t", "session"]) || !isSessionName(m.session)) return undefined;
    return { t: m.t, session: m.session };
  }
  if (m.t === "work.mission") {
    if (!hasOnly(m, ["t", "session", "id"]) || !isSessionName(m.session) || !isMissionId(m.id)) return undefined;
    return { t: "work.mission", session: m.session, id: m.id };
  }
  if (m.t === "work.assignment") {
    if (!hasOnly(m, ["t", "session", "id"]) || !isSessionName(m.session) || !isAssignId(m.id)) return undefined;
    return { t: "work.assignment", session: m.session, id: m.id };
  }
  if (m.t === "work.deliverables") {
    if (!hasOnly(m, ["t", "session", "before", "mission", "assignment", "member", "state", "type", "q"])) return undefined;
    if (!isSessionName(m.session)) return undefined;
    const out: Extract<WorkClientMsg, { t: "work.deliverables" }> = { t: "work.deliverables", session: m.session };
    if (has(m, "before")) { if (!isTs(m.before)) return undefined; out.before = m.before; }
    if (has(m, "mission")) { if (!isMissionId(m.mission)) return undefined; out.mission = m.mission; }
    if (has(m, "assignment")) { if (!isAssignId(m.assignment)) return undefined; out.assignment = m.assignment; }
    if (has(m, "member")) { if (!isLeadOrKey(m.member)) return undefined; out.member = m.member; }
    if (has(m, "state")) { if (!isDeliverableFilter(m.state)) return undefined; out.state = m.state; }
    if (has(m, "type")) { if (!isStr(m.type) || !(WORK_FILE_TYPES as readonly string[]).includes(m.type)) return undefined; out.type = m.type as WorkFileType; }
    if (has(m, "q")) { const q = normText(m.q, WORK_SEARCH_MAX); if (q === undefined) return undefined; out.q = q; }
    return out;
  }
  if (m.t === "work.journal") {
    if (!hasOnly(m, ["t", "session", "from", "to", "before", "mission", "assignment", "member", "kind", "category", "q"])) return undefined;
    if (!isSessionName(m.session) || !isTs(m.from) || !isTs(m.to) || m.from > m.to) return undefined;
    const out: Extract<WorkClientMsg, { t: "work.journal" }> = { t: "work.journal", session: m.session, from: m.from, to: m.to };
    if (has(m, "before")) { if (!isTs(m.before)) return undefined; out.before = m.before; }
    if (has(m, "mission")) { if (!isMissionId(m.mission)) return undefined; out.mission = m.mission; }
    if (has(m, "assignment")) { if (!isAssignId(m.assignment)) return undefined; out.assignment = m.assignment; }
    if (has(m, "member")) { if (!isLeadOrKey(m.member)) return undefined; out.member = m.member; }
    if (has(m, "kind")) { if (!isJournalKind(m.kind)) return undefined; out.kind = m.kind; }
    if (has(m, "category")) { if (!isJournalCategory(m.category)) return undefined; out.category = m.category; }
    if (has(m, "q")) { const q = normText(m.q, WORK_SEARCH_MAX); if (q === undefined) return undefined; out.q = q; }
    return out;
  }
  return undefined;
}

// --- server answer parsers (strict, browser-safe) --------------------------------------------

const rec = (v: unknown, keys: readonly string[]): Record<string, unknown> | undefined =>
  isPlain(v) && hasOnly(v, keys) ? v : undefined;
const exactOpt = (o: Record<string, unknown>, k: string, max: number, min = 1): string | undefined | null => {
  if (!has(o, k)) return undefined;
  return exactText(o[k], max, min) ?? null;
};
const bodyOpt = (o: Record<string, unknown>, k: string, max: number, allowEmpty = false): string | undefined | null => {
  if (!has(o, k)) return undefined;
  return wireBody(o[k], max, allowEmpty) ?? null;
};
const intOpt = (o: Record<string, unknown>, k: string, min: number, max: number): number | undefined | null => {
  if (!has(o, k)) return undefined;
  return isIntIn(o[k], min, max) ? o[k] : null;
};

const parseFileInfo = (v: unknown): WorkFileInfo | undefined => {
  const o = rec(v, ["name", "sha", "size", "type", "available", "late"]); if (o === undefined) return undefined;
  if (!isDeliverFile({ name: o.name, sha: o.sha, size: o.size })) return undefined;
  const out: WorkFileInfo = { name: o.name as string, sha: o.sha as string, size: o.size as number };
  if (has(o, "type")) {
    if (!isStr(o.type) || !(WORK_FILE_TYPES as readonly string[]).includes(o.type)) return undefined;
    out.type = o.type as WorkFileType;
  }
  if (has(o, "available")) { if (!isBool(o.available)) return undefined; out.available = o.available; }
  if (has(o, "late")) { if (!isTs(o.late)) return undefined; out.late = o.late; }
  return out;
};
const parseFiles = (v: unknown, max = 100): WorkFileInfo[] | undefined => parseArray(v, max, parseFileInfo);

const parsePerson = (v: unknown): WorkPerson | undefined => {
  const o = rec(v, ["name", "avatar"]); if (o === undefined) return undefined;
  const name = exactText(o.name, 64); if (name === undefined || !isValidAvatarId(o.avatar)) return undefined;
  return { name, avatar: o.avatar };
};
const parseParticipant = (v: unknown): WorkParticipant | undefined => {
  const o = rec(v, ["name", "avatar", "role", "former"]); if (o === undefined) return undefined;
  const name = exactText(o.name, 64), role = exactText(o.role, 60);
  if (name === undefined || role === undefined || !isValidAvatarId(o.avatar)) return undefined;
  const out: WorkParticipant = { name, avatar: o.avatar, role };
  if (has(o, "former")) { if (o.former !== true) return undefined; out.former = true; }
  return out;
};

const parseProgress = (v: unknown): WorkProgress | undefined => {
  const o = rec(v, ["completed", "total", "incomplete"]); if (o === undefined) return undefined;
  if (!isIntIn(o.completed, 0, 1_000_000) || !isIntIn(o.total, 0, 1_000_000) || o.completed > o.total) return undefined;
  const out: WorkProgress = { completed: o.completed, total: o.total };
  if (has(o, "incomplete")) { if (o.incomplete !== true) return undefined; out.incomplete = true; }
  return out;
};

const parseDecision = (v: unknown): WorkDecisionView | undefined => {
  const o = rec(v, ["id", "text", "options", "ts", "answered"]); if (o === undefined) return undefined;
  if (!isAssignId(o.id) || !isTs(o.ts)) return undefined;
  const text = exactText(o.text, WORK_ASK_TEXT_MAX); if (text === undefined) return undefined;
  const options = parseArray(o.options, WORK_OPTION_MAX, (x) => isOption(x) ? x : undefined); if (options === undefined) return undefined;
  const out: WorkDecisionView = { id: o.id, text, options, ts: o.ts };
  if (has(o, "answered")) {
    if (o.answered === null) out.answered = null;
    else { const a = exactText(o.answered, WORK_DECISION_MAX); if (a === undefined) return undefined; out.answered = a; }
  }
  return out;
};

const parseBlocker = (v: unknown): WorkBlockerView | undefined => {
  const o = rec(v, ["id", "title", "kind", "note"]); if (o === undefined) return undefined;
  const title = exactText(o.title, 120); if (!isAssignId(o.id) || title === undefined || !isBlockerKind(o.kind)) return undefined;
  const out: WorkBlockerView = { id: o.id, title, kind: o.kind };
  if (has(o, "note")) { const n = exactText(o.note, WORK_META_MAX); if (n === undefined) return undefined; out.note = n; }
  return out;
};

const parseMessageView = (v: unknown): WorkMessageView | undefined => {
  const o = rec(v, ["from", "to", "ts", "text"]); if (o === undefined) return undefined;
  const from = exactText(o.from, 64), to = exactText(o.to, 64), text = wireBody(o.text, 4000);
  if (from === undefined || to === undefined || text === undefined || !isTs(o.ts)) return undefined;
  return { from, to, ts: o.ts, text };
};
const parseConversationLink = (v: unknown): WorkConversationLink | undefined => {
  const o = rec(v, ["name", "href"]); if (o === undefined) return undefined;
  const name = exactText(o.name, 80); if (name === undefined || !isHref(o.href)) return undefined;
  return { name, href: o.href };
};
const parseDeliverableLink = (v: unknown): WorkDeliverableLink | undefined => {
  const o = rec(v, ["title", "href"]); if (o === undefined) return undefined;
  const title = exactText(o.title, 120); if (title === undefined || !isHref(o.href)) return undefined;
  return { title, href: o.href };
};

const parseUsage = (v: unknown, allowNull: boolean): WorkUsageView | null | undefined => {
  if (v === null) return allowNull ? null : undefined;
  const o = rec(v, ["atLeast", "from", "of"]); if (o === undefined) return undefined;
  if (typeof o.atLeast !== "number" || !Number.isFinite(o.atLeast) || o.atLeast < 0 || o.atLeast > 1e9) return undefined;
  const out: WorkUsageView = { atLeast: o.atLeast };
  const from = intOpt(o, "from", 0, 1_000_000), of = intOpt(o, "of", 0, 1_000_000);
  if (from === null || of === null) return undefined;
  if (from !== undefined) out.from = from;
  if (of !== undefined) out.of = of;
  if (out.from !== undefined && out.of !== undefined && out.from > out.of) return undefined;
  return out;
};

const parsePart = (v: unknown): WorkPartView | undefined => {
  const o = rec(v, ["id", "task", "member", "state", "reason", "responsibility", "idle", "notReviewed", "review", "reviewNext"]); if (o === undefined) return undefined;
  if (!isAssignId(o.id) || !isTask(o.task) || !isState(o.state)) return undefined;
  const member = parsePerson(o.member); if (member === undefined) return undefined;
  const out: WorkPartView = { id: o.id, task: o.task, member, state: o.state };
  const reason = exactOpt(o, "reason", 40);
  if (reason === null) return undefined; if (reason !== undefined) { if (!isReason(reason)) return undefined; out.reason = reason; }
  const resp = bodyOpt(o, "responsibility", 4000);
  if (resp === null) return undefined; if (resp !== undefined) out.responsibility = resp;
  if (has(o, "idle")) { if (o.idle !== true) return undefined; out.idle = true; }
  if (has(o, "notReviewed")) { if (o.notReviewed !== true) return undefined; out.notReviewed = true; }
  if (has(o, "review")) { if (o.review !== true) return undefined; out.review = true; }
  if (has(o, "reviewNext")) { if (o.reviewNext !== true) return undefined; out.reviewNext = true; }
  return out;
};

const parseTextList = (v: unknown, maxItems: number, maxText: number): string[] | undefined =>
  parseArray(v, maxItems, (x) => exactText(x, maxText));

const parseAssignmentView = (v: unknown): WorkAssignmentView | undefined => {
  const keys = ["id", "root", "title", "state", "reason", "openParts", "ext", "parts", "meta", "text", "expect", "extra", "notReviewed", "buildsOn", "buildsOnIds", "handoffs", "reviews", "decisions", "messages", "conversations", "deliverables", "historyHref", "fileCount", "mission", "worker", "ts", "usage"];
  const o = rec(v, keys); if (o === undefined) return undefined;
  if (!isAssignId(o.id) || !isAssignId(o.root) || !isStr(o.title) || !isTitle(o.title) || !isState(o.state)) return undefined;
  if (!isTs(o.ts) || !isIntIn(o.fileCount, 0, 1_000_000)) return undefined;
  const parts = parseArray(o.parts, 50, parsePart); if (parts === undefined || parts.length < 1) return undefined;
  const buildsOn = parseTextList(o.buildsOn, 50, WORK_TITLE_MAX); if (buildsOn === undefined) return undefined;
  const buildsOnIds = has(o, "buildsOnIds") ? parseArray(o.buildsOnIds, 50, (x) => isAssignId(x) ? x : undefined) : undefined;
  if (has(o, "buildsOnIds") && buildsOnIds === undefined) return undefined;
  const handoffs = parseTextList(o.handoffs, 50, WORK_SENTENCE_MAX); if (handoffs === undefined) return undefined;
  const reviews = parseTextList(o.reviews, 50, WORK_SENTENCE_MAX); if (reviews === undefined) return undefined;
  const decisions = parseArray(o.decisions, 50, parseDecision); if (decisions === undefined) return undefined;
  const messages = parseArray(o.messages, 100, parseMessageView); if (messages === undefined) return undefined;
  const conversations = parseArray(o.conversations, 50, parseConversationLink); if (conversations === undefined) return undefined;
  const deliverables = parseArray(o.deliverables, 50, parseDeliverableLink); if (deliverables === undefined) return undefined;
  const out: WorkAssignmentView = {
    id: o.id, root: o.root, title: o.title, state: o.state, parts, buildsOn, handoffs, reviews,
    decisions, messages, conversations, deliverables, fileCount: o.fileCount, ts: o.ts,
    ...(buildsOnIds !== undefined ? { buildsOnIds } : {}),
  };
  const reason = exactOpt(o, "reason", 40);
  if (reason === null) return undefined; if (reason !== undefined) { if (!isReason(reason)) return undefined; out.reason = reason; }
  const openParts = intOpt(o, "openParts", 0, 1_000_000);
  if (openParts === null) return undefined; if (openParts !== undefined) out.openParts = openParts;
  const meta = exactOpt(o, "meta", WORK_META_MAX);
  if (meta === null) return undefined; if (meta !== undefined) out.meta = meta;
  const text = bodyOpt(o, "text", WORK_TEXT_MAX, true), expect = bodyOpt(o, "expect", WORK_TEXT_MAX, true), extra = bodyOpt(o, "extra", WORK_TEXT_MAX, true);
  if (text === null || expect === null || extra === null) return undefined;
  if (text !== undefined) out.text = text; if (expect !== undefined) out.expect = expect; if (extra !== undefined) out.extra = extra;
  if (has(o, "notReviewed")) { if (o.notReviewed !== true) return undefined; out.notReviewed = true; }
  const historyHref = exactOpt(o, "historyHref", WORK_HREF_MAX);
  if (historyHref === null) return undefined; if (historyHref !== undefined) { if (!isHref(historyHref)) return undefined; out.historyHref = historyHref; }
  const mission = exactOpt(o, "mission", 60);
  if (mission === null) return undefined; if (mission !== undefined) { if (!isMissionId(mission)) return undefined; out.mission = mission; }
  const worker = exactOpt(o, "worker", 60);
  if (worker === null) return undefined; if (worker !== undefined) { if (!isLeadOrKey(worker)) return undefined; out.worker = worker; }
  if (has(o, "usage")) { const u = parseUsage(o.usage, true); if (u === undefined) return undefined; out.usage = u; }
  if (has(o, "ext")) {
    const e = rec(o.ext, ["request", "label"]); if (e === undefined) return undefined;
    if (!isStr(e.request) || !/^req_[A-Za-z0-9_-]{22}$/.test(e.request)) return undefined;
    const label = exactText(e.label, 80); if (label === undefined || carriesToken(label)) return undefined;
    out.ext = { request: e.request, label };
  }
  return out;
};

const parseMissionCard = (v: unknown): WorkMissionCard | undefined => {
  const o = rec(v, ["id", "title", "objective", "status", "lead", "participants", "progress", "decisions", "blockers", "deliverables", "update"]); if (o === undefined) return undefined;
  if (!isMissionId(o.id)) return undefined;
  const title = exactText(o.title, WORK_TITLE_MAX), objective = exactText(o.objective, WORK_OBJECTIVE_MAX);
  if (title === undefined || objective === undefined) return undefined;
  if (!isStr(o.status) || !["active", "completed", "archived", "needs_attention"].includes(o.status)) return undefined;
  const lead = parsePerson(o.lead); if (lead === undefined) return undefined;
  const participants = parseArray(o.participants, 100, parsePerson); if (participants === undefined) return undefined;
  const progress = parseProgress(o.progress); if (progress === undefined) return undefined;
  if (!isIntIn(o.decisions, 0, 1000) || !isIntIn(o.deliverables, 0, 1_000_000)) return undefined;
  const blockers = parseArray(o.blockers, 50, parseBlocker); if (blockers === undefined) return undefined;
  const out: WorkMissionCard = {
    id: o.id, title, objective, status: o.status as MissionStatusName, lead, participants, progress,
    decisions: o.decisions, blockers, deliverables: o.deliverables,
  };
  if (has(o, "update")) {
    const u = rec(o.update, ["text", "ts"]); if (u === undefined) return undefined;
    const text = wireBody(u.text, 1000); if (text === undefined || !isTs(u.ts)) return undefined;
    out.update = { text, ts: u.ts };
  }
  return out;
};

const parseReviewEntry = (v: unknown): WorkReviewEntry | undefined => {
  const o = rec(v, ["rev", "verdict", "by", "owner", "ts", "note", "digest"]); if (o === undefined) return undefined;
  if (!isRev(o.rev) || !isVerdict(o.verdict) || !isTs(o.ts)) return undefined;
  const by = exactText(o.by, 64); if (by === undefined) return undefined;
  const out: WorkReviewEntry = { rev: o.rev, verdict: o.verdict, by, ts: o.ts };
  if (has(o, "owner")) { if (o.owner !== true) return undefined; out.owner = true; }
  const note = bodyOpt(o, "note", WORK_NOTE_MAX);
  if (note === null) return undefined; if (note !== undefined) out.note = note;
  const digest = exactOpt(o, "digest", 64);
  if (digest === null) return undefined; if (digest !== undefined) { if (!isSha(digest)) return undefined; out.digest = digest; }
  return out;
};

const parseDeliverableSummary = (v: unknown): WorkDeliverableSummary | undefined => {
  const keys = ["id", "title", "mission", "worker", "workerName", "workerRole", "workerAvatar", "ts", "rev", "newest", "state", "reason", "files", "history", "digest", "fileCount", "notReviewed"];
  const o = rec(v, keys); if (o === undefined) return undefined;
  if (!isAssignId(o.id) || !isRev(o.rev) || !isRev(o.newest) || o.rev > o.newest || !isTs(o.ts) || !isState(o.state)) return undefined;
  if (!isLeadOrKey(o.worker) || !isValidAvatarId(o.workerAvatar)) return undefined;
  const title = exactText(o.title, 120), workerName = exactText(o.workerName, 64), workerRole = exactText(o.workerRole, 60);
  if (title === undefined || workerName === undefined || workerRole === undefined) return undefined;
  const files = parseFiles(o.files, 100), history = parseArray(o.history, 200, parseReviewEntry);
  if (files === undefined || history === undefined || !isIntIn(o.fileCount, 0, 1_000_000)) return undefined;
  const out: WorkDeliverableSummary = {
    id: o.id, title, worker: o.worker, workerName, workerRole, workerAvatar: o.workerAvatar,
    ts: o.ts, rev: o.rev, newest: o.newest, state: o.state, files, history, fileCount: o.fileCount,
  };
  const mission = exactOpt(o, "mission", 60);
  if (mission === null) return undefined; if (mission !== undefined) { if (!isMissionId(mission)) return undefined; out.mission = mission; }
  const reason = exactOpt(o, "reason", 40);
  if (reason === null) return undefined; if (reason !== undefined) { if (!isReason(reason)) return undefined; out.reason = reason; }
  const digest = exactOpt(o, "digest", 64);
  if (digest === null) return undefined; if (digest !== undefined) { if (!isSha(digest)) return undefined; out.digest = digest; }
  if (has(o, "notReviewed")) { if (o.notReviewed !== true) return undefined; out.notReviewed = true; }
  return out;
};

const parseRevisionView = (v: unknown): WorkRevisionView | undefined => {
  const o = rec(v, ["root", "rev", "assignmentId", "files", "doneSummary", "at", "doneAt", "digest"]); if (o === undefined) return undefined;
  if (!isAssignId(o.root) || !isRev(o.rev) || !isAssignId(o.assignmentId) || !isTs(o.at) || !isSha(o.digest)) return undefined;
  const files = parseFiles(o.files, 100); if (files === undefined) return undefined;
  const doneSummary = wireBody(o.doneSummary, 200, true); if (doneSummary === undefined) return undefined;
  const out: WorkRevisionView = { root: o.root, rev: o.rev, assignmentId: o.assignmentId, files, doneSummary, at: o.at, digest: o.digest };
  if (has(o, "doneAt")) { if (!isTs(o.doneAt)) return undefined; out.doneAt = o.doneAt; }
  return out;
};

const parseChainItem = (v: unknown): WorkChainItem | undefined => {
  const keys = ["id", "task", "worker", "from", "by", "kind", "title", "ts", "entryId", "sentAt", "doneAt", "doneSummary", "cancelTs", "cancelFinal", "dropped", "revises", "replaces", "parent", "mission", "verdict", "brief"];
  const o = rec(v, keys); if (o === undefined) return undefined;
  if (!isAssignId(o.id) || !isTask(o.task) || !isAssignFrom(o.worker) || !isAssignFrom(o.from) || !isKind(o.kind) || !isTs(o.ts)) return undefined;
  if (o.by !== "lead" && o.by !== "worker") return undefined;
  if (!isStr(o.title) || !isTitle(o.title)) return undefined;
  const out: WorkChainItem = { id: o.id, task: o.task, worker: o.worker, from: o.from, by: o.by, kind: o.kind, title: o.title, ts: o.ts };
  if (has(o, "entryId")) { if (!isAssignId(o.entryId)) return undefined; out.entryId = o.entryId; }
  for (const k of ["sentAt", "doneAt", "cancelTs"] as const) {
    if (has(o, k)) { if (!isTs(o[k])) return undefined; out[k] = o[k] as number; }
  }
  const ds = bodyOpt(o, "doneSummary", 200, true);
  if (ds === null) return undefined; if (ds !== undefined) out.doneSummary = ds;
  if (has(o, "cancelFinal")) { if (o.cancelFinal !== true) return undefined; out.cancelFinal = true; }
  if (has(o, "dropped")) { if (o.dropped !== true) return undefined; out.dropped = true; }
  if (has(o, "revises")) { if (!isAssignId(o.revises)) return undefined; out.revises = o.revises; }
  if (has(o, "replaces")) { if (!isAssignId(o.replaces)) return undefined; out.replaces = o.replaces; }
  if (has(o, "parent")) { if (!isTask(o.parent)) return undefined; out.parent = o.parent; }
  if (has(o, "mission")) { if (!isMissionId(o.mission) && !isMission(o.mission)) return undefined; out.mission = o.mission as string; }
  if (has(o, "verdict")) { if (!isVerdict(o.verdict)) return undefined; out.verdict = o.verdict; }
  const brief = bodyOpt(o, "brief", BRIEF_MAX_BYTES, true);
  if (brief === null) return undefined; if (brief !== undefined) out.brief = brief;
  return out;
};

const parseHistoryEntry = (v: unknown): WorkHistoryEntry | undefined => {
  const keys = ["kind", "ts", "id", "worker", "from", "title", "summary", "files", "replaces", "revises", "final", "verdict", "late", "progress"];
  const o = rec(v, keys); if (o === undefined) return undefined;
  if (!isStr(o.kind) || !(WORK_HISTORY_KINDS as readonly string[]).includes(o.kind) || !isTs(o.ts) || !isAssignId(o.id)) return undefined;
  const out: WorkHistoryEntry = { kind: o.kind as WorkHistoryKind, ts: o.ts, id: o.id };
  if (has(o, "worker")) { if (!isAssignFrom(o.worker)) return undefined; out.worker = o.worker; }
  if (has(o, "from")) { if (!isAssignFrom(o.from)) return undefined; out.from = o.from; }
  if (has(o, "title")) { if (!isStr(o.title) || !isTitle(o.title)) return undefined; out.title = o.title; }
  const summary = bodyOpt(o, "summary", 400, true);
  if (summary === null) return undefined; if (summary !== undefined) out.summary = summary;
  if (has(o, "files")) { const files = parseFiles(o.files, 100); if (files === undefined) return undefined; out.files = files; }
  if (has(o, "replaces")) { if (!isAssignId(o.replaces)) return undefined; out.replaces = o.replaces; }
  if (has(o, "revises")) { if (!isAssignId(o.revises)) return undefined; out.revises = o.revises; }
  if (has(o, "final")) { if (o.final !== true) return undefined; out.final = true; }
  if (has(o, "verdict")) { if (!isVerdict(o.verdict)) return undefined; out.verdict = o.verdict; }
  if (has(o, "late")) { if (o.late !== true) return undefined; out.late = true; }
  if (has(o, "progress")) {
    const w = typeof o.worker === "string" ? o.worker : "";
    const p = parseProgressBody(o.progress, w);
    if (p === undefined || o.kind !== "progress") return undefined;
    out.progress = p;
  }
  if (o.kind === "progress" && out.progress === undefined) return undefined;
  return out;
};

const parseBriefVersion = (v: unknown): WorkBriefVersion | undefined => {
  const o = rec(v, ["sha", "ts", "text"]); if (o === undefined) return undefined;
  if (!isSha(o.sha) || !isTs(o.ts)) return undefined;
  const text = bodyOpt(o, "text", BRIEF_MAX_BYTES, true);
  if (text === null || text === undefined) return undefined;
  return { sha: o.sha, ts: o.ts, text };
};

const parseJournalEvent = (v: unknown): WorkJournalEvent | undefined => {
  const o = rec(v, ["ts", "kind", "actor", "to", "assignment", "mission", "missionLabel", "replaces", "sentAt", "title", "text"]); if (o === undefined) return undefined;
  if (!isTs(o.ts) || !isJournalKind(o.kind)) return undefined;
  const actor = exactText(o.actor, 64); if (actor === undefined) return undefined;
  const out: WorkJournalEvent = { ts: o.ts, kind: o.kind, actor };
  if (has(o, "to")) { const to = exactText(o.to, 64); if (to === undefined) return undefined; out.to = to; }
  if (has(o, "assignment")) { if (!isAssignId(o.assignment)) return undefined; out.assignment = o.assignment; }
  if (has(o, "mission")) { if (!isMissionId(o.mission)) return undefined; out.mission = o.mission; }
  if (has(o, "missionLabel")) { if (!isStr(o.missionLabel) || !isMission(o.missionLabel)) return undefined; out.missionLabel = o.missionLabel; }
  if (has(o, "replaces")) { if (!isAssignId(o.replaces)) return undefined; out.replaces = o.replaces; }
  if (has(o, "sentAt")) { if (!isTs(o.sentAt)) return undefined; out.sentAt = o.sentAt; }
  if (has(o, "title")) { const title = exactText(o.title, WORK_TITLE_MAX); if (title === undefined) return undefined; out.title = title; }
  const text = bodyOpt(o, "text", 4000);
  if (text === null) return undefined; if (text !== undefined) out.text = text;
  return out;
};

const parseWorkEventObj = (v: unknown): WorkEvent | undefined => {
  if (!isPlain(v)) return undefined;
  let line: string;
  try { line = JSON.stringify(v); } catch { return undefined; }
  return parseWorkLine(line);
};
const parseWorkReviewObj = (v: unknown): WorkReview | undefined => {
  const o = rec(v, ["ts", "op", "a", "rev", "digest", "verdict", "note"]); if (o === undefined) return undefined;
  let line: string;
  try { line = JSON.stringify({ t: "review", ...o }); } catch { return undefined; }
  const ev = parseWorkLine(line);
  if (ev === undefined || ev.t !== "review") return undefined;
  return { ts: ev.ts, op: ev.op, a: ev.a, rev: ev.rev, digest: ev.digest, verdict: ev.verdict, ...(ev.note !== undefined ? { note: ev.note } : {}) };
};

const MISSION_STATUSES: readonly string[] = ["active", "completed", "archived", "needs_attention"];
const parseMissionDetail = (v: unknown): WorkMissionDetail | undefined => {
  const keys = ["id", "title", "objective", "criteria", "met", "state", "rev", "ideas", "labels", "createdAt", "updatedAt", "status", "lead", "participants", "briefing", "progress", "wrapping", "assignments", "asks", "deliverables", "events", "usage"];
  const o = rec(v, keys); if (o === undefined) return undefined;
  if (!isMissionId(o.id) || !isMissionState(o.state) || !isRev(o.rev) || !isTs(o.createdAt) || !isTs(o.updatedAt)) return undefined;
  if (!isStr(o.status) || !MISSION_STATUSES.includes(o.status)) return undefined;
  const title = exactText(o.title, WORK_TITLE_MAX), objective = exactText(o.objective, WORK_OBJECTIVE_MAX);
  if (title === undefined || objective === undefined) return undefined;
  const criteria = parseArray(o.criteria, WORK_CRITERIA_MAX, (x) => exactText(x, WORK_CRITERION_MAX));
  const ideas = parseIdeas(o.ideas), labels = parseLabels(o.labels);
  const progress = parseProgress(o.progress);
  const assignments = parseArray(o.assignments, WORK_ASSIGNMENTS_MAX, parseAssignmentView);
  const asks = parseArray(o.asks, 50, parseDecision);
  const deliverables = parseArray(o.deliverables, WORK_DELIVERABLES_MAX, parseDeliverableSummary);
  const events = parseArray(o.events, 500, parseWorkEventObj);
  if (criteria === undefined || ideas === undefined || labels === undefined || progress === undefined
    || assignments === undefined || asks === undefined || deliverables === undefined || events === undefined) return undefined;
  const out: WorkMissionDetail = {
    id: o.id, title, objective, criteria, state: o.state, rev: o.rev, ideas, labels,
    createdAt: o.createdAt, updatedAt: o.updatedAt, status: o.status as MissionStatusName,
    progress, assignments, asks, deliverables, events,
  };
  if (has(o, "met")) {
    const met = parseArray(o.met, WORK_CRITERIA_MAX, (x) => exactText(x, WORK_CRITERION_MAX));
    if (met === undefined) return undefined;
    out.met = met;
  }
  if (has(o, "lead")) { const lead = parsePerson(o.lead); if (lead === undefined) return undefined; out.lead = lead; }
  if (has(o, "participants")) { const ps = parseArray(o.participants, 100, parseParticipant); if (ps === undefined) return undefined; out.participants = ps; }
  if (has(o, "briefing")) {
    const b = rec(o.briefing, ["lead", "records"]); if (b === undefined) return undefined;
    const outB: { lead?: string; records?: string } = {};
    if (has(b, "lead")) { const x = exactText(b.lead, 2000); if (x === undefined) return undefined; outB.lead = x; }
    if (has(b, "records")) { const x = exactText(b.records, 2000); if (x === undefined) return undefined; outB.records = x; }
    out.briefing = outB;
  }
  if (has(o, "wrapping")) { if (o.wrapping !== true) return undefined; out.wrapping = true; }
  if (has(o, "usage")) { const u = parseUsage(o.usage, true); if (u === undefined) return undefined; out.usage = u; }
  return out;
};

const parseMemberChoice = (v: unknown): WorkMembersMsg["members"][number] | undefined => {
  const o = rec(v, ["key", "name", "role", "avatar", "availability", "disabled", "note"]); if (o === undefined) return undefined;
  if (!isValidMemberKey(o.key) || !isValidAvatarId(o.avatar) || !isValidMemberName(o.name) || !isValidRoleLabel(o.role)) return undefined;
  const availability = exactText(o.availability, 200);
  if (availability === undefined) return undefined;
  const out: WorkMembersMsg["members"][number] = { key: o.key, name: o.name, role: o.role, avatar: o.avatar, availability };
  if (has(o, "disabled")) { const x = exactText(o.disabled, WORK_NOTICE_MAX); if (x === undefined) return undefined; out.disabled = x; }
  if (has(o, "note")) { const x = exactText(o.note, WORK_NOTICE_MAX); if (x === undefined) return undefined; out.note = x; }
  return out;
};
const parseMembersAnswer = (o: Record<string, unknown>): WorkMembersMsg | undefined => {
  if (!isSessionName(o.session)) return undefined;
  const members = parseArray(o.members, WORK_MEMBERS_MAX, parseMemberChoice); if (members === undefined) return undefined;
  const seen = new Set<string>();
  for (const m of members) { if (seen.has(m.key)) return undefined; seen.add(m.key); }
  const out: WorkMembersMsg = { t: "work.members", session: o.session, members };
  if (has(o, "lead")) {
    const l = rec(o.lead, ["name", "avatar", "working"]); if (l === undefined) return undefined;
    const name = exactText(l.name, 64); if (name === undefined || !isValidAvatarId(l.avatar) || !isBool(l.working)) return undefined;
    out.lead = { name, avatar: l.avatar, working: l.working };
  }
  if (has(o, "why")) { const why = exactText(o.why, WORK_NOTICE_MAX); if (why === undefined) return undefined; out.why = why; }
  return out;
};

const isDecisionsState = (v: unknown): v is WorkDecisionsState => isStr(v) && (WORK_DECISIONS_STATES as readonly string[]).includes(v);
const parseDecisionResult = (v: unknown): WorkDecisionResult | undefined => {
  const o = rec(v, ["id", "title", "member", "at", "changes"]); if (o === undefined) return undefined;
  if (!isAssignId(o.id)) return undefined;
  const title = exactText(o.title, 120); if (title === undefined) return undefined;
  const member = parsePerson(o.member); if (member === undefined) return undefined;
  const out: WorkDecisionResult = { id: o.id, title, member };
  if (has(o, "at")) { if (!isTs(o.at)) return undefined; out.at = o.at; }
  if (has(o, "changes")) { if (o.changes !== true) return undefined; out.changes = true; }
  return out;
};
const parseDecisionsAnswer = (o: Record<string, unknown>): WorkDecisionsMsg | undefined => {
  if (!isSessionName(o.session) || !isDecisionsState(o.state)) return undefined;
  if (o.state !== "ok") {
    for (const k of ["asks", "results", "lead", "leadPane", "unpaired", "more"]) if (has(o, k)) return undefined;
    const out: WorkDecisionsEmpty = { t: "work.decisions", session: o.session, state: o.state };
    if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
    return out;
  }
  const asks = parseArray(o.asks, ASKS_MAX, parseAsk); if (asks === undefined) return undefined;
  const askIds = new Set<string>();
  for (const a of asks) { if (askIds.has(a.id)) return undefined; askIds.add(a.id); }
  const results = parseArray(o.results, WORK_DECISION_RESULTS_MAX, parseDecisionResult); if (results === undefined) return undefined;
  const out: WorkDecisionsOk = { t: "work.decisions", session: o.session, state: "ok", asks, results };
  if (has(o, "lead")) { const lead = parsePerson(o.lead); if (lead === undefined) return undefined; out.lead = lead; }
  if (has(o, "leadPane")) { if (!isPaneId(o.leadPane)) return undefined; out.leadPane = o.leadPane; }
  if (has(o, "unpaired")) { if (!isIntIn(o.unpaired, 0, 1_000_000)) return undefined; out.unpaired = o.unpaired; }
  if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
  if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
  return out;
};

const parseResultMsg = (o: Record<string, unknown>): WorkResultMsg | undefined => {
  if (!isOp(o.op) || !isBool(o.ok)) return undefined;
  const out: WorkResultMsg = { t: "work.result", op: o.op, ok: o.ok };
  if (has(o, "code")) { if (!isResultCode(o.code)) return undefined; out.code = o.code; }
  if (has(o, "ids")) { const ids = parseArray(o.ids, WORK_PLANNED_MAX, (x) => isAssignId(x) ? x : undefined); if (ids === undefined) return undefined; out.ids = ids; }
  if (has(o, "perMember")) {
    const pm = parseArray(o.perMember, WORK_MEMBERS_MAX, (x) => {
      const p = rec(x, ["key", "ok", "id", "task", "code", "notice"]); if (p === undefined) return undefined;
      if (!isLeadOrKey(p.key) || !isBool(p.ok)) return undefined;
      const item: NonNullable<WorkResultMsg["perMember"]>[number] = { key: p.key, ok: p.ok };
      if (has(p, "id")) { if (!isAssignId(p.id)) return undefined; item.id = p.id; }
      if (has(p, "task")) { if (!isTask(p.task)) return undefined; item.task = p.task; }
      if (has(p, "code")) { if (!isResultCode(p.code)) return undefined; item.code = p.code; }
      if (has(p, "notice")) { const n = exactText(p.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; item.notice = n; }
      return item;
    });
    if (pm === undefined) return undefined;
    out.perMember = pm;
  }
  return out;
};

/** Strict parser for every work server answer and push. raw must be <= 512 KiB. undefined = refuse. */
export function parseWorkServerMsg(raw: string): WorkServerMsg | undefined {
  if (byteLen(raw) > WORK_ANSWER_MAX_BYTES) return undefined;
  let m: unknown;
  try { m = JSON.parse(raw); } catch { return undefined; }
  if (!isPlain(m) || !isStr(m.t)) return undefined;
  if (m.t === "work.head") {
    const o = rec(m, ["t", "session", "rev"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session) || !isIntIn(o.rev, 0, Number.MAX_SAFE_INTEGER)) return undefined;
    return { t: "work.head", session: o.session, rev: o.rev };
  }
  if (m.t === "work.result") {
    const o = rec(m, ["t", "op", "ok", "code", "ids", "perMember"]); if (o === undefined) return undefined;
    return parseResultMsg(o);
  }
  if (m.t === "work.members") {
    const o = rec(m, ["t", "session", "members", "lead", "why"]); if (o === undefined) return undefined;
    return parseMembersAnswer(o);
  }
  if (m.t === "work.decisions") {
    const o = rec(m, ["t", "session", "state", "asks", "results", "lead", "leadPane", "unpaired", "more", "notice"]); if (o === undefined) return undefined;
    return parseDecisionsAnswer(o);
  }
  if (m.t === "work.missions") {
    const o = rec(m, ["t", "session", "missions", "assignments", "more", "notice"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session)) return undefined;
    const missions = parseArray(o.missions, WORK_MISSIONS_MAX, parseMissionCard);
    const assignments = parseArray(o.assignments, WORK_ASSIGNMENTS_MAX, parseAssignmentView);
    if (missions === undefined || assignments === undefined) return undefined;
    const out: Extract<WorkServerMsg, { t: "work.missions" }> = { t: "work.missions", session: o.session, missions, assignments };
    if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
    if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
    return out;
  }
  if (m.t === "work.mission") {
    const o = rec(m, ["t", "session", "mission", "more", "notice"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session)) return undefined;
    const mission = parseMissionDetail(o.mission); if (mission === undefined) return undefined;
    const out: Extract<WorkServerMsg, { t: "work.mission" }> = { t: "work.mission", session: o.session, mission };
    if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
    if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
    return out;
  }
  if (m.t === "work.assignment") {
    const o = rec(m, ["t", "session", "id", "root", "assignment", "brief", "briefs", "chain", "revisions", "reviews", "history", "more", "notice"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session) || !isAssignId(o.id) || !isAssignId(o.root)) return undefined;
    const assignment = parseAssignmentView(o.assignment); if (assignment === undefined) return undefined;
    const chain = parseArray(o.chain, 100, parseChainItem); if (chain === undefined) return undefined;
    const revisions = parseArray(o.revisions, 100, parseRevisionView); if (revisions === undefined) return undefined;
    const reviews = parseArray(o.reviews, WORK_DELIVERABLES_MAX, parseWorkReviewObj); if (reviews === undefined) return undefined;
    const history = parseArray(o.history, WORK_ASSIGNMENTS_MAX, parseHistoryEntry); if (history === undefined) return undefined;
    const out: Extract<WorkServerMsg, { t: "work.assignment" }> = { t: "work.assignment", session: o.session, id: o.id, root: o.root, assignment, chain, revisions, reviews, history };
    const brief = bodyOpt(o, "brief", BRIEF_MAX_BYTES, true);
    if (brief === null) return undefined; if (brief !== undefined) out.brief = brief;
    if (has(o, "briefs")) {
      const briefs = parseArray(o.briefs, WORK_BRIEFS_MAX, parseBriefVersion);
      if (briefs === undefined || briefs.length === 0) return undefined;
      out.briefs = briefs;
    }
    if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
    if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
    return out;
  }
  if (m.t === "work.deliverables") {
    const o = rec(m, ["t", "session", "items", "more", "notice"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session)) return undefined;
    const items = parseArray(o.items, WORK_DELIVERABLES_MAX, parseDeliverableSummary); if (items === undefined) return undefined;
    const out: Extract<WorkServerMsg, { t: "work.deliverables" }> = { t: "work.deliverables", session: o.session, items };
    if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
    if (has(o, "notice")) { const n = exactText(o.notice, WORK_NOTICE_MAX); if (n === undefined) return undefined; out.notice = n; }
    return out;
  }
  if (m.t === "work.journal") {
    const o = rec(m, ["t", "session", "events", "more"]); if (o === undefined) return undefined;
    if (!isSessionName(o.session)) return undefined;
    const events = parseArray(o.events, WORK_JOURNAL_MAX, parseJournalEvent); if (events === undefined) return undefined;
    const out: Extract<WorkServerMsg, { t: "work.journal" }> = { t: "work.journal", session: o.session, events };
    if (has(o, "more")) { if (o.more !== true) return undefined; out.more = true; }
    return out;
  }
  return undefined;
}
