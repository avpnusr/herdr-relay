// The work list of the queue page once the records answer [lc98-f6, G1]: pure. The record (`work.*`) says what state an assignment is in and so which group it is in;
// the queue's own answer only adds what it alone knows (a declared wait, the age, the pane) and the rows no record row stands for.
import { ASSIGN_DONE_SHOWN } from "../../../src/shared/assignview.ts";
import type { WorkStateName } from "../../../src/shared/workstate.ts";
import { LABEL, type WorkGroup, type WorkKey, type WorkRow } from "../room/workview.ts";
import type { AssignmentView } from "./types.ts";

export type QueueItem =
  | { kind: "record"; testid: string; row: AssignmentView; legacy?: WorkRow }
  | { kind: "queue"; testid: string; legacy: WorkRow };
export interface QueueGroup { key: WorkKey; label: string; items: QueueItem[]; more?: string }

const GROUP: Record<WorkStateName, WorkKey> = {
  delivered: "running", working: "running", stopping: "running", in_review: "running",
  queued: "waiting", ready_for_review: "waiting", changes_requested: "waiting",
  open: "idle", no_result: "idle",
  done: "done", cancelled: "done",
};
const ORDER: readonly WorkKey[] = ["running", "waiting", "idle", "done", "unrecorded"];

/** The queue's row id adds the time when one task was finished twice: `work-row-<worker>-<task>-<at>`. */
const sameTask = (rowId: string, id: string): boolean => rowId === id || (rowId.startsWith(`${id}-`) && /^\d+$/.test(rowId.slice(id.length + 1)));

export const names = (row: AssignmentView, id: string | undefined): boolean => id !== undefined && (row.id === id || row.parts.some((p) => p.id === id));

/** `open`: the assignment the address names, listed however old it is. `keyOf` gives a record row without a queue row its testid;
 *  `nameOf` names a queue row's worker as the server names it, so the two are matched even when its agent is gone. */
export function queueGroups(legacy: readonly WorkGroup[], rows: readonly AssignmentView[], keyOf: (name: string) => string, open?: string, nameOf: (key: string) => string = (k) => k): QueueGroup[] {
  const known = legacy.flatMap((g) => g.rows.map((r) => ({ group: g.key, r })));
  const of = (r: WorkRow, name: string, task: string): boolean => sameTask(r.id, `work-row-${r.worker}-${task}`) && (nameOf(r.worker) === name || r.name === name || keyOf(name) === r.worker);
  const taken = new Set<WorkRow>();
  const out: Record<WorkKey, QueueItem[]> = { running: [], waiting: [], idle: [], done: [], unrecorded: [] };
  const redone: { name: string; task: string }[] = []; // the tasks a rework replaced
  for (const row of rows) {
    let found: WorkRow | undefined;
    for (const p of row.parts) {
      redone.push({ name: p.member.name, task: p.task.replace(/-r\d+$/, "") });
      for (const { r } of known) {
        if (!of(r, p.member.name, p.task)) continue;
        taken.add(r);
        if (found === undefined || (r.at ?? 0) > (found.at ?? 0)) found = r;
      }
    }
    const group = GROUP[row.state];
    const p = row.parts[0]!;
    out[group].push({ kind: "record", testid: `work-row-${found?.worker ?? keyOf(p.member.name)}-${p.task}`, row, ...(found !== undefined ? { legacy: found } : {}) });
  }
  for (const { group, r } of known) {
    if (taken.has(r) || (group === "done" && redone.some((x) => of(r, x.name, x.task)))) continue;
    out[group].push({ kind: "queue", testid: r.id, legacy: r });
  }
  // the records come newest created first; finished ones are listed, and cut, by when they finished
  out.done.sort((a, b) => (b.legacy?.at ?? 0) - (a.legacy?.at ?? 0));
  let records = 0, cut = false;
  out.done = out.done.filter((i) => {
    if (i.kind !== "record" || ++records <= ASSIGN_DONE_SHOWN || names(i.row, open)) return true;
    cut = true;
    return false;
  });
  return ORDER.filter((k) => out[k].length > 0).map((k) => ({ key: k, label: LABEL[k], items: out[k], ...(k === "done" && cut ? { more: `newest ${ASSIGN_DONE_SHOWN}` } : {}) }));
}

/** The drawer's split of one agent's rows. The records come newest created first; finished ones are ordered by when they finished. */
export function drawerRows<T extends Pick<AssignmentView, "state">>(rows: readonly T[], finishedAt: (row: T) => number | undefined, max: number): { open: T[]; done: T[]; cancelled: T[] } {
  return {
    open: rows.filter((r) => r.state !== "done" && r.state !== "cancelled"),
    done: rows.filter((r) => r.state === "done").sort((a, b) => (finishedAt(b) ?? 0) - (finishedAt(a) ?? 0)).slice(0, max),
    cancelled: rows.filter((r) => r.state === "cancelled").slice(0, max),
  };
}
