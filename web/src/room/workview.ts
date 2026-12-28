// The work overview of the queue page [lc85 §4]: recorded assignments (and queue entries that have none) grouped by what the answer and the room's cards show. Pure.
// Titles, summaries and wait texts are agent text: passed through, shown as text nodes only.
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { ASSIGN_DONE_SHOWN } from "../../../src/shared/assignview.ts";
import { DONE_LOOKBACK_MS, relaunchStarted } from "../../../src/shared/cardstate.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { iso } from "./away.ts";
import { chipWord } from "./roomchip.ts";
import { nameIn, roleIn } from "../members.ts";
import { roleLabel } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";
import { isWaitLive } from "./waitlive.ts";

export type WorkKey = "running" | "waiting" | "idle" | "done" | "unrecorded";
export interface WorkRow { id: string; /** The queue's task id; none on a row for work without a record. */ task?: string; worker: string; name: string; title: string; pane?: string; source?: "Worker queue" | "Direct assignment"; note?: string; at?: number; verb?: "assigned" | "queued" | "finished"; mission?: string }
export interface WorkGroup { key: WorkKey; label: string; rows: WorkRow[]; more?: string }

export const LABEL: Record<WorkKey, string> = { running: "Running", waiting: "Waiting", idle: "Assigned, agent not working", done: "Recently completed", unrecorded: "Working without a recorded assignment" };
const ORDER: readonly WorkKey[] = ["running", "waiting", "idle", "done", "unrecorded"];
const verdictOf = (x: AssignmentView): string | undefined => (x.verdict === "approved" ? "Approved" : x.verdict === "changes" ? "Changes requested" : undefined);
const quoted = (s: string): string => `“${iso(s)}”`; // agent text never reads as the app's own verdict
const keyOf = (r: string): string => r.trim().toLowerCase();

export function workGroups(answer: QueueAnswer | undefined, cards: readonly Card[], now: number): WorkGroup[] {
  if (answer === undefined || (answer.state !== "ok" && answer.state !== "none") || cards.length === 0) return []; // no queue or no team read: claim nothing
  const assigns = answer.assignments ?? [];
  const cardOf = (worker: string): Card | undefined => cards.find((c) => keyOf(c.role) === keyOf(worker));
  const session = cards[0]?.session;
  const nameOf = (worker: string): string => cardOf(worker)?.label ?? nameIn(session, worker) ?? roleLabel(worker);
  const out: Record<WorkKey, WorkRow[]> = { running: [], waiting: [], idle: [], done: [], unrecorded: [] };
  const recorded = new Set<string>(); // workers with a live open record
  const base = (worker: string, task: string, title: string): WorkRow => {
    const pane = cardOf(worker)?.paneId;
    return { id: `work-row-${worker}-${task}`, task, worker, name: nameOf(worker), title, ...(pane !== undefined ? { pane } : {}) };
  };
  const needsOf = (worker: string): string | undefined => {
    const state = cardOf(worker)?.state;
    return state === "blocked" ? "Needs your approval" : state === "input" ? "Needs your answer" : undefined;
  };
  /** a declared wait is per worker, not per task */
  const waitOf = (worker: string): string | undefined => {
    const w = (answer.waits ?? []).find((x) => keyOf(x.worker) === keyOf(worker) && isWaitLive(x, now));
    return w === undefined ? undefined : `Waiting for ${nameOf(w.on)}: ${quoted(w.text)}`;
  };
  const depOf = (worker: string, dependsOn: readonly string[]): string | undefined => {
    for (const task of dependsOn) {
      const d = assigns.find((x) => x.task === task && x.state !== "done" && keyOf(x.worker) !== keyOf(worker));
      if (d !== undefined) return `Waiting for ${nameOf(d.worker)}: ${quoted(d.title)}`;
    }
    return undefined;
  };
  /** an open record: which group, and why */
  const open = (row: WorkRow, dependsOn: readonly string[], restarted: boolean): void => {
    const card = cardOf(row.worker);
    if (restarted) { out.idle.push({ ...row, note: `${row.name} was restarted after this was assigned` }); return; }
    recorded.add(keyOf(row.worker));
    const why = needsOf(row.worker) ?? waitOf(row.worker) ?? depOf(row.worker, dependsOn); // the order of cardState
    if (why !== undefined) out.waiting.push({ ...row, note: why });
    else if (card?.status === "working") out.running.push(row);
    else out.idle.push({ ...row, note: card === undefined ? "Agent not running" : chipWord(card) });
  };

  for (const x of assigns) {
    const row = { ...base(x.worker, x.task, x.title), ...(x.mission !== undefined ? { mission: x.mission } : {}) };
    const queueSource = x.state === "queued" || x.sentAt !== undefined;
    if (x.state === "done") {
      const note = [verdictOf(x), x.doneSummary ? quoted(x.doneSummary) : undefined].filter((s) => s !== undefined).join(": ");
      out.done.push({ ...row, ...(queueSource ? { source: "Worker queue" as const } : {}), ...(note !== "" ? { note } : {}), verb: "finished", ...(x.doneAt !== undefined ? { at: x.doneAt } : {}) });
      continue;
    }
    if (x.worker === "lead" && x.from === "lead" && now - x.at > DONE_LOOKBACK_MS) continue; // the card ignores it too: no restart fact for the lead
    const source = queueSource ? "Worker queue" as const : "Direct assignment" as const;
    if (x.state === "queued") {
      const why = depOf(x.worker, x.dependsOn);
      out.waiting.push({ ...row, source, ...(why !== undefined ? { note: why } : {}), verb: "queued", at: x.at });
      continue;
    }
    const started = relaunchStarted(answer.roles?.find((r) => keyOf(r.role) === keyOf(x.worker))?.started, now);
    open({ ...row, source, verb: "assigned", at: x.sentAt ?? x.at }, x.dependsOn, started !== undefined && x.at < started);
  }

  // queue entries without an assignment record (queued without a title)
  const known = (worker: string, task: string): boolean => assigns.some((x) => x.state !== "done" && keyOf(x.worker) === keyOf(worker) && x.task === task);
  for (const w of answer.workers) {
    const r = w.running;
    if (r !== undefined && r.dropped !== true && !known(w.worker, r.task)) open({ ...base(w.worker, r.task, r.task), source: "Worker queue", verb: "assigned", at: r.sentAt ?? r.addedAt }, [], w.relaunched);
    for (const e of w.queued) if (!known(w.worker, e.task)) out.waiting.push({ ...base(w.worker, e.task, e.task), source: "Worker queue", verb: "queued", at: e.addedAt });
  }

  // a live wait that no open record carries
  for (const w of answer.waits ?? []) {
    const note = recorded.has(keyOf(w.worker)) ? undefined : waitOf(w.worker);
    if (note === undefined) continue;
    recorded.add(keyOf(w.worker));
    out.waiting.push({ ...base(w.worker, "wait", roleLabel(roleIn(session, w.worker))), note: needsOf(w.worker) ?? note });
  }

  for (const c of cards) if (c.status === "working" && !recorded.has(keyOf(c.role))) out.unrecorded.push({ id: `work-row-${c.role}-unrecorded`, worker: c.role, name: c.label, title: roleLabel(c.roleName ?? c.role), pane: c.paneId });

  const ids = ORDER.flatMap((k) => out[k].map((r) => r.id));
  out.done = out.done.map((r) => (ids.indexOf(r.id) === ids.lastIndexOf(r.id) ? r : { ...r, id: `${r.id}-${r.at}` }));

  return ORDER.filter((k) => out[k].length > 0).map((k) => ({ key: k, label: LABEL[k], rows: out[k], ...(k === "done" && out.done.length >= ASSIGN_DONE_SHOWN ? { more: `newest ${ASSIGN_DONE_SHOWN}` } : {}) }));
}

export interface Mission { label: string; done: number; capped: boolean; rows: (WorkRow & { state: string })[] }

/** The recorded assignments of the overview that name a mission, grouped by the EXACT label [lc85 e1]. A count of done ones, never a percent: the total is unknown. */
export function missionsOf(groups: readonly WorkGroup[]): Mission[] {
  const out = new Map<string, Mission>();
  const capped = groups.some((g) => g.key === "done" && g.more !== undefined);
  for (const g of groups) for (const r of g.rows) {
    if (r.mission === undefined) continue;
    let m = out.get(r.mission);
    if (m === undefined) out.set(r.mission, (m = { label: r.mission, done: 0, capped, rows: [] }));
    if (g.key === "done") m.done++;
    m.rows.push({ ...r, id: `mission-${r.id}`, state: g.key === "done" ? "Done" : g.label });
  }
  return [...out.values()];
}

/** Focus Mode [lc89 §18.6]: the recorded missions that have an assigned, unfinished task. Nothing recorded, nothing shown. */
export const currentMissions = (answer: QueueAnswer | undefined, cards: readonly Card[], now: number): string[] =>
  missionsOf(workGroups(answer, cards, now)).filter((m) => m.rows.some((r) => r.state !== "Done" && r.verb === "assigned")).map((m) => m.label);

export interface ReportRow { id: string; name: string; title: string; file: string; verdict?: string; at?: number }

/** Finished assignments with a recorded report, newest first [lc85 e1]. The file NAME only: nothing serves its content. */
export function reportRows(answer: Pick<QueueAnswer, "assignments"> | undefined, cards: readonly Card[]): { rows: ReportRow[]; capped: boolean } {
  const done = (answer?.assignments ?? []).filter((x) => x.state === "done");
  const rows = done.filter((x) => x.report !== undefined).sort((x, y) => (y.doneAt ?? 0) - (x.doneAt ?? 0)).map((x): ReportRow => {
    const verdict = verdictOf(x);
    const name = cards.find((c) => keyOf(c.role) === keyOf(x.worker))?.label ?? nameIn(cards[0]?.session, x.worker) ?? roleLabel(x.worker);
    return { id: `report-row-${x.worker}-${x.task}-${x.at}`, name, title: x.title, file: x.report!, ...(verdict !== undefined ? { verdict } : {}), ...(x.doneAt !== undefined ? { at: x.doneAt } : {}) };
  });
  return { rows, capped: done.length >= ASSIGN_DONE_SHOWN };
}
