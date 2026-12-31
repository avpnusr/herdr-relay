// Wire answers -> the view models of the screens [lc98-f1w]: pure. Ids and times become hrefs and words here; nothing is filled in that the record does not say.
import type {
  WorkAssignmentView, WorkDecisionView, WorkHistoryEntry, WorkMembersMsg, WorkMissionDetail, WorkResultCode, WorkServerMsg,
} from "../../../src/shared/workproto.ts";
import type { WorkStateName } from "../../../src/shared/workstate.ts";
import { answersIn } from "../../../src/shared/askanswer.ts";
import { appendDraft } from "../composer.ts";
import { roleLabel } from "../room/rolelabel.ts";
import { deliverablesHref, missionsHref } from "../route.ts";
import { fmtWhen } from "../timelinefeed.ts";
import type { ReadError, WriteState } from "./workclient.ts";
import {
  fileTypeOf, type AssignmentView, type DecisionView, type DeliverableView, type LeadChoice, type LinkChoice, type MemberChoice, type MissionCard, type MissionChoice,
  type MissionDetailView, type Person, type ReviewState,
} from "./types.ts";

type Msg<T extends WorkServerMsg["t"]> = Extract<WorkServerMsg, { t: T }>;

const decisionView = (d: WorkDecisionView, now: number): DecisionView => ({ id: d.id, text: d.text, options: d.options, when: fmtWhen(d.ts, now), ...(d.answered !== undefined ? { answered: d.answered } : {}) });

/** Where a result that waits for the owner's approval is reviewed [lc98-f8 R103]: the viewer, which also opens for a hand-in without a file. */
export function reviewHref(session: string, r: { id: string; state: WorkStateName; parts: readonly { id: string; state: WorkStateName }[]; deliverables: readonly { href: string }[] }): string | undefined {
  if (r.parts.length === 1) return waitsForOwner(r.state) ? r.deliverables[0]?.href ?? deliverablesHref(session, r.id) : undefined;
  const part = waitingPart(r.parts); // a group's state can hide it [lc98-f10 r12-5]; another part's file is not the one to review
  return part === undefined && !waitsForOwner(r.state) ? undefined : deliverablesHref(session, part?.id ?? r.id);
}
const waitsForOwner = (s: WorkStateName): boolean => s === "ready_for_review" || s === "changes_requested";
/** The part whose result the owner is asked about: a ready one first. */
export const waitingPart = <P extends { state: WorkStateName }>(parts: readonly P[]): P | undefined =>
  parts.find((p) => p.state === "ready_for_review") ?? parts.find((p) => p.state === "changes_requested");

/** What only `work.assignment` says of a row, from the answers for its parts in order [lc98-f10 r12-2]: the brief of the first, the messages of all. */
export function rowDetail(answers: readonly (Msg<"work.assignment"> | undefined)[], now: number): { text?: string; expect?: string; extra?: string; messages: AssignmentView["messages"]; briefed: boolean[]; notice?: string } {
  const first = answers[0]?.assignment;
  const messages = new Map(answers.flatMap((a) => a?.assignment.messages ?? []).map((m) => [JSON.stringify([m.ts, m.from, m.to, m.text]), m]));
  const cut = answers.find((a) => a !== undefined && (a.more === true || a.notice !== undefined));
  const notice = cut === undefined ? undefined : noticeOf(cut);
  return {
    ...(first?.text !== undefined ? { text: first.text } : {}),
    ...(first?.expect !== undefined ? { expect: first.expect } : {}),
    ...(first?.extra !== undefined ? { extra: first.extra } : {}),
    messages: [...messages.values()].sort((a, b) => a.ts - b.ts).map((m) => ({ from: m.from, to: m.to, when: fmtWhen(m.ts, now), text: m.text })),
    briefed: answers.map((a) => a !== undefined && (a.assignment.text !== undefined || a.assignment.expect !== undefined || a.assignment.extra !== undefined)),
    ...(notice !== undefined ? { notice } : {}),
  };
}

export function assignmentView(w: WorkAssignmentView, now: number, session: string): AssignmentView {
  const review = reviewHref(session, w);
  return {
    id: w.id, title: w.title, state: w.state,
    ...(w.reason !== undefined ? { reason: w.reason } : {}),
    ...(w.openParts !== undefined ? { openParts: w.openParts } : {}),
    ...(w.ext !== undefined ? { ext: w.ext } : {}),
    parts: w.parts.map((p) => ({
      id: p.id, member: { name: p.member.name, avatar: p.member.avatar }, task: p.task, state: p.state,
      ...(p.reason !== undefined ? { reason: p.reason } : {}),
      ...(p.responsibility !== undefined ? { responsibility: p.responsibility } : {}),
      ...(p.idle === true ? { idle: true } : {}),
      ...(p.notReviewed === true ? { notReviewed: true as const } : {}),
      ...(p.review === true ? { review: true as const } : {}),
      ...(p.reviewNext === true ? { reviewNext: true as const } : {}),
    })),
    ...(w.meta !== undefined ? { meta: w.meta } : {}),
    ...(w.text !== undefined ? { text: w.text } : {}),
    ...(w.expect !== undefined ? { expect: w.expect } : {}),
    ...(w.extra !== undefined ? { extra: w.extra } : {}),
    ...(w.notReviewed === true ? { notReviewed: true as const } : {}),
    buildsOn: w.buildsOn, handoffs: w.handoffs, reviews: w.reviews,
    decisions: w.decisions.map((d) => decisionView(d, now)),
    messages: w.messages.map((m) => ({ from: m.from, to: m.to, when: fmtWhen(m.ts, now), text: m.text })),
    conversations: w.conversations, deliverables: w.deliverables,
    fileCount: w.fileCount,
    ...(review !== undefined ? { reviewHref: review } : {}),
    ...(w.historyHref !== undefined ? { historyHref: w.historyHref } : {}),
    ...(w.usage !== undefined ? { usage: w.usage } : {}),
  };
}

/** A cut answer says so. */
export const noticeOf = (m: { notice?: string; more?: true }): string | undefined =>
  m.notice ?? (m.more === true ? "Not everything is shown: there are more records than one answer holds." : undefined);

export const missionCards = (session: string, m: Msg<"work.missions">, now: number): MissionCard[] =>
  m.missions.map((c) => ({
    id: c.id, href: missionsHref(session, c.id), title: c.title, objective: c.objective, status: c.status, lead: c.lead, participants: c.participants,
    progress: c.progress, decisions: c.decisions, deliverables: c.deliverables,
    blockers: c.blockers.map((b) => ({ title: b.title, kind: b.kind, ...(b.note !== undefined ? { note: b.note } : {}) })),
    ...(c.update !== undefined ? { update: { text: c.update.text, when: fmtWhen(c.update.ts, now) } } : {}),
  }));

const NO_CLI_TEXT = "Install the herdr-queue command first: the agents hand in their work with it.";

/** `lead`: the team's lead, for a record that names none. */
export function detailView(d: WorkMissionDetail, lead: Person, now: number, session: string): MissionDetailView {
  return {
    id: d.id, title: d.title, objective: d.objective, criteria: d.criteria, status: d.status,
    ...(d.met !== undefined ? { met: d.met } : {}),
    lead: d.lead ?? lead,
    briefing: d.briefing ?? {},
    progress: d.progress,
    ...(d.wrapping === true ? { wrapping: true } : {}),
    // oldest first, what has not started last [lc98-f11, screenshot 02]
    assignments: [...d.assignments].sort((a, b) => Number(a.state === "queued") - Number(b.state === "queued") || a.ts - b.ts).map((a) => assignmentView(a, now, session)),
    asks: d.asks.map((a) => decisionView(a, now)),
    participants: (d.participants ?? []).map((p) => ({ name: p.name, avatar: p.avatar, role: p.role, ...(p.former === true ? { former: true } : {}) })),
    ...(d.usage !== undefined ? { usage: d.usage } : {}),
  };
}

/** Missions that still take work. */
export const missionChoices = (m: Msg<"work.missions">): MissionChoice[] =>
  m.missions.filter((c) => c.status === "active" || c.status === "needs_attention").map((c) => ({ id: c.id, title: c.title }));

export const linkChoices = (list: readonly WorkAssignmentView[]): LinkChoice[] =>
  list.filter((a) => a.mission === undefined).map((a) => ({ id: a.id, title: a.title, member: a.parts[0]!.member, state: a.state }));

export function dialogMembers(m: WorkMembersMsg): { members: MemberChoice[]; lead: LeadChoice; why?: string } {
  return {
    members: m.members.map((x) => ({ ...x })),
    lead: m.lead ?? { name: "the lead", avatar: "milo", working: false },
    ...(m.why !== undefined ? { why: m.why === "no_cli" ? NO_CLI_TEXT : m.why } : {}), // one code among the server's sentences
  };
}

/** The role keys of a row's people ("Assign again"): the wire names people, not keys. */
export function memberKeys(row: AssignmentView, m: WorkMembersMsg): string[] {
  const names = new Set(row.parts.map((p) => p.member.name));
  return m.members.filter((x) => names.has(x.name)).map((x) => x.key);
}

/** Set only when `worker` is known to be unable to take the work back; then who can. */
export function recipientsOf(worker: string, m: WorkMembersMsg | undefined): { key: string; name: string }[] | undefined {
  if (m === undefined || worker === "lead" || m.members.some((x) => x.key === worker && x.disabled === undefined)) return undefined;
  return [{ key: "lead", name: m.lead?.name ?? "the lead" }, ...m.members.filter((x) => x.disabled === undefined).map((x) => ({ key: x.key, name: x.name }))];
}

export interface Shown {
  view: DeliverableView;
  /** Of the shown revision: what approve and request-changes name. */
  digest: string;
  /** Who made it: "lead" or a role key, "" when the record names nobody. */
  worker: string;
  /** File indices the server says it no longer has. */
  gone: number[];
}

/** One revision of a `work.assignment` answer; `rev` undefined or unknown = the newest. Undefined: nothing was handed in. */
export function deliverableOf(m: Msg<"work.assignment">, rev: number | undefined, ctx: { members?: WorkMembersMsg; missionTitle?: string; now: number }): Shown | undefined {
  if (m.revisions.length === 0) return undefined;
  const newest = m.revisions.reduce((a, b) => (b.rev > a.rev ? b : a));
  const shown = m.revisions.find((r) => r.rev === rev) ?? newest;
  const a = m.assignment;
  const worker = m.chain.find((c) => c.id === shown.assignmentId)?.worker ?? a.worker ?? "";
  const member = worker === "lead" ? ctx.members?.lead : ctx.members?.members.find((x) => x.key === worker);
  const part = a.parts[0]!.member;
  const own = m.reviews.filter((r) => r.rev === shown.rev && r.digest === shown.digest).sort((x, y) => x.ts - y.ts).at(-1);
  const running = !["ready_for_review", "in_review", "changes_requested", "done", "cancelled"].includes(a.state);
  const state: ReviewState = own !== undefined ? (own.verdict === "approved" ? "approved" : "changes")
    : shown.rev < newest.rev ? "none"
      : a.state === "ready_for_review" ? "ready"
        : a.state === "in_review" ? "in_review"
        : a.state === "changes_requested" ? "changes"
          : running && shown.doneAt === undefined ? "working" : "none";
  const when = fmtWhen(shown.doneAt ?? shown.at, ctx.now);
  const unreviewed = a.parts.length === 1 ? a.notReviewed : a.parts.find((p) => m.chain.some((c) => c.id === p.id))?.notReviewed;
  return {
    view: {
      id: m.root, title: a.title,
      creator: {
        name: member?.name ?? part.name,
        role: worker === "lead" ? "Team lead" : ctx.members?.members.find((x) => x.key === worker)?.role ?? roleLabel(worker),
        avatar: member?.avatar ?? part.avatar,
      },
      context: ctx.missionTitle === undefined ? when : `${ctx.missionTitle} · ${when}`,
      state, rev: shown.rev, newest: newest.rev,
      ...(unreviewed === true && shown.rev === newest.rev ? { notReviewed: true as const } : {}),
      files: shown.files.map((f) => ({ name: f.name, type: f.type ?? fileTypeOf(f.name), size: f.size, ...(f.late !== undefined ? { copied: copiedText(f.late, ctx.now) } : {}) })),
      history: [...m.reviews].sort((x, y) => x.ts - y.ts).map((r) => ({ rev: r.rev, verdict: r.verdict, by: "You", owner: true, when: fmtWhen(r.ts, ctx.now), ...(r.note !== undefined ? { note: r.note } : {}) })),
    },
    digest: shown.digest,
    worker,
    gone: shown.files.flatMap((f, i) => (f.available === false ? [i] : [])),
  };
}

export interface ReviewEvidence { name: string; verdict?: "approved" | "changes"; summary?: string; /** when it was answered */ at?: number; open?: true }
/** What is recorded about one version, shown beside Approve [lc114-b1]. */
export interface Evidence { request?: string; /** the owner's last change request before this version */ asked?: string; summary?: string; files: number; /** files arrived after the work was finished */ late?: true; reviews: ReviewEvidence[]; /** the server cut or could not read records: nothing missing may be claimed */ incomplete?: true }

export function evidenceOf(m: Msg<"work.assignment">, rev: number, members: WorkMembersMsg | undefined): Evidence | undefined {
  const shown = m.revisions.find((r) => r.rev === rev);
  if (shown === undefined) return undefined;
  // File times count only for the copy revision itself, which the server dates back to its task's done time; a finished
  // version is dated by its done time and a normal hand-in by `at`, also when they carry an earlier copy.
  const handedIn = (r: (typeof m.revisions)[number]): number => r.doneAt
    ?? (m.chain.some((c) => c.id === r.assignmentId && c.doneAt === r.at) ? Math.max(r.at, ...r.files.map((f) => f.late ?? 0)) : r.at);
  // the smallest of all later ones: a copy can arrive after the rework was finished
  const from = handedIn(shown), until = Math.min(...m.revisions.filter((r) => r.rev > rev).map(handedIn)); // Infinity: none
  const nameOf = (key: string): string => (key === "lead" ? members?.lead?.name : members?.members.find((x) => x.key === key)?.name) ?? roleLabel(key);
  const reviews = m.chain
    .filter((c) => c.kind === "review" && c.ts >= from && c.ts < until)
    .flatMap((c): ReviewEvidence[] => {
      if (c.doneAt === undefined) return c.cancelTs !== undefined || c.dropped === true ? [] : [{ name: nameOf(c.worker), open: true }];
      return [{ name: nameOf(c.worker), ...(c.verdict !== undefined ? { verdict: c.verdict } : {}), ...(c.doneSummary !== undefined && c.doneSummary !== "" ? { summary: c.doneSummary } : {}), at: c.doneAt }];
    });
  const request = m.assignment.expect ?? m.assignment.text;
  const asked = m.reviews.filter((r) => r.verdict === "changes" && r.rev < rev).sort((a, b) => a.ts - b.ts).at(-1)?.note;
  const late = shown.doneAt === undefined && m.chain.some((c) => c.id === shown.assignmentId && c.doneAt !== undefined);
  return {
    ...(request !== undefined ? { request } : {}),
    ...(asked !== undefined ? { asked } : {}),
    ...(shown.doneSummary !== "" ? { summary: shown.doneSummary } : {}),
    files: shown.files.length,
    ...(late ? { late: true as const } : {}),
    reviews,
    ...(m.more === true || m.notice !== undefined ? { incomplete: true as const } : {}),
  };
}

/** One record of an assignment's history, as the queue log has it. */
export function historyLine(h: WorkHistoryEntry, nameOf: (key: string) => string | undefined, now: number): string {
  const who = h.worker ?? h.from;
  return [
    fmtWhen(h.ts, now), h.kind, who === undefined ? undefined : nameOf(who) ?? who, h.title, h.summary,
    h.files?.map((f) => (f.late === undefined ? f.name : `${f.name} (${copiedText(f.late, now)})`)).join(", "), h.verdict,
    ...progressWords(h.progress),
  ].filter((x) => x !== undefined && x !== "").join(" · ");
}

const STAGE_WORD = { ok: "done", fail: "failed", now: "now", todo: "to do" } as const;
function progressWords(p: WorkHistoryEntry["progress"]): (string | undefined)[] {
  if (p === undefined) return [];
  return [
    p.label,
    p.done === undefined || p.total === undefined ? undefined : `${p.done} of ${p.total}`,
    p.failed === undefined ? undefined : `${p.failed} failed`,
    p.stages?.map((s) => `${s.name} ${STAGE_WORD[s.state]}`).join(", "),
    p.next === undefined ? undefined : `next: ${p.next}`,
    p.by === "lead" ? "reported by the lead" : undefined,
  ];
}

/** The versions before the newest one, newest first (the answer has them oldest first). */
export const earlierBriefs = (briefs: Msg<"work.assignment">["briefs"]) => (briefs ?? []).slice(0, -1).reverse();

/** Who can review the work of `author` [lc98-f9 R37]: the lead and every teammate who can take work, never the author. */
export function reviewerChoices(m: WorkMembersMsg, author: string): { key: string; name: string }[] {
  const lead = m.lead === undefined ? [] : [{ key: "lead", name: m.lead.name }];
  return [...lead, ...m.members.filter((x) => x.disabled === undefined)].filter((x) => x.name !== author).map((x) => ({ key: x.key, name: x.name }));
}

/**
 * The lead's draft with a line that names the question; `ask` is its `askRef` or bare id. One line per id in either form: the server reads only the first, so a second, filled one would be lost.
 * A line that is there moves to the end with the text under it [lc113-a3fix], so that what the owner types next is not read as another question's answer; `keep` leaves it where it is.
 */
export function answerDraft(have: string, ask: string, keep = false): string {
  const id = ask.endsWith(")") ? ask.slice(-9, -1) : ask;
  const lines = have.split("\n");
  const idOf = (l: string): string | undefined => answersIn(`${l} x`)[0]?.id; // the server's own parser; the `x` stands for an answer
  const at = lines.findIndex((l) => idOf(l) === id);
  if (at < 0) return appendDraft(have, `Answer to ${ask}: `);
  let end = at + 1;
  while (end < lines.length && idOf(lines[end]!) === undefined) end++;
  if (keep || end === lines.length) return have;
  return appendDraft([...lines.slice(0, at), ...lines.slice(end)].join("\n"), lines.slice(at, end).join("\n"));
}

// --- fixed texts ---------------------------------------------------------------------------------

/** A report the server copied later (design 3.1), not the file as it was handed in. */
export const copiedText = (late: number, now: number): string => `Copied on ${fmtWhen(late, now)}, may differ from what was reported`;

const RESULT_TEXT: Record<WorkResultCode, string> = {
  no_team: "This session has no team folder, so nothing can be assigned.",
  no_cli: NO_CLI_TEXT,
  container: "Assignments are not available in a container session.",
  member: "That teammate is no longer in the team. Choose again.",
  leaving: "That teammate is leaving the team.",
  foreign: "That agent is not managed by the team script.",
  joining: "That teammate is still joining. Try again in a moment.",
  full: "The queue is full. Wait for work to finish.",
  started: "The work has already started, so it cannot be changed.",
  changed: "Something changed in the meantime. Check what is shown and try again.",
  open_work: "Open work must be approved, closed or cancelled first.",
  not_found: "It no longer exists.",
  text: "The text could not be used. Shorten it or remove unusual characters.",
  rate: "Too many changes at once. Try again in a minute.",
  busy: "The team is busy with another change. Try again in a moment.",
  failed: "It could not be saved. Try again.",
};

export function resultText(code: WorkResultCode, type: string): string {
  if (type === "review.request" && code === "member") return "Choose who reviews: nobody is set for this work, or that teammate cannot review it.";
  if (type === "review.request" && code === "changed") return "Something changed: a review may already be asked for, or a newer version exists.";
  if (code === "open_work" && type === "assign.done") return "It still has open parts. Those must be finished, closed or cancelled first.";
  if (code === "busy" && type === "assign.cancel") return "Stop not delivered yet. Try again in a moment.";
  if (code === "changed" && type.startsWith("review.")) return "A newer version exists. Review that one.";
  return RESULT_TEXT[code];
}

/** What to say under the form or button; undefined while sending and after success. */
export function writeText(w: WriteState | undefined): string | undefined {
  if (w === undefined || w.phase === "sending" || w.phase === "ok") return undefined;
  if (w.phase === "noanswer") return "No answer yet, try again.";
  if (w.phase === "offline") return "Not connected. Nothing was sent.";
  const failed = (w.perMember ?? []).filter((p) => !p.ok);
  if (failed.length > 0) return failed.map((p) => `${p.key}: ${resultText(p.code ?? "failed", w.type)}`).join(" ");
  return resultText(w.code ?? "failed", w.type);
}

const READ_TEXT: Record<ReadError, string> = {
  unavailable: "Not available: this server does not answer for missions and assignments.",
  noanswer: "No answer from the server yet.",
  refused: "The server refused this request.",
  unreadable: "The server's answer could not be read. Reload the page.",
  not_found: "It is not there any more.",
};
export const readText = (e: ReadError): string => READ_TEXT[e];
