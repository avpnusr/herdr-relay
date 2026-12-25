// lc98-t8: shared setup of the split work e2e files (originally tests/e2e/work.test.ts).
import { after, afterEach } from "node:test";
import type { BrowserContext } from "playwright-core";
import { rawClient, waitUntil } from "./harness.ts";
import type { WorkRig } from "./workrig.ts";

export interface EntryView { id: string; task: string; by: string; addedAt: number; sentAt?: number; doneAt?: number }
export interface QueueWorkerView { worker: string; running?: EntryView; queued: EntryView[]; queuedCount: number; doneCount: number; done: EntryView[] }
export interface AssignmentView { task: string; worker: string; from: string; by: string; kind: string; title: string; state: string; report?: string; sentAt?: number; doneAt?: number; doneSummary?: string }
export interface Answer { state: string; workers: QueueWorkerView[]; assignments?: AssignmentView[] }

export interface WorkAssignmentRow { id: string; root: string; title: string; state: string; reason?: string; meta?: string; text?: string; notReviewed?: boolean; parts: { id: string; task: string; member: { name: string }; state: string; idle?: boolean }[]; handoffs: string[]; deliverables: { title: string; href: string }[]; fileCount: number }
export interface WorkMissionAnswer { id: string; title: string; status: string; met?: string[]; assignments: WorkAssignmentRow[]; deliverables: { id: string; title: string; files: { name: string }[]; rev: number }[]; progress: { completed: number; total: number; incomplete?: boolean } }
export interface WorkAssignmentAnswer {
  id: string; root: string; assignment: WorkAssignmentRow;
  chain: { id: string; task: string; worker: string; kind: string; title: string; doneSummary?: string }[];
  revisions: { rev: number; doneSummary: string; files: { name: string; type?: string; available?: boolean }[] }[];
  reviews: { rev: number; verdict: string; note?: string }[];
  history: { kind: string; ts: number }[];
}
export interface WorkMissionCard { id: string; title: string; status: string; update?: { text: string } }
export interface MissionsAnswer { missions: WorkMissionCard[]; assignments: WorkAssignmentRow[]; notice?: string }
export interface WorkMembersAnswer { members: { key: string; name: string; role?: string; availability: string; disabled?: string; note?: string }[]; lead?: { name: string; working: boolean }; why?: string }
export interface QueueLogEvent { t: string; id?: string; a?: string; worker?: string; title?: string; files?: { name: string; sha: string; size: number }[]; task?: string }

export const workAsk = <T>(r: WorkRig, msg: Record<string, unknown>, type: string) =>
  r.ask<T>(msg, (m) => m.t === type && m.session === r.s.name);

export async function waitMission(r: WorkRig, id: string, ok: (m: WorkMissionAnswer) => boolean, name: string, timeout = 40_000): Promise<WorkMissionAnswer> {
  let last: WorkMissionAnswer | undefined;
  await waitUntil(name, async () => {
    const a = await workAsk<{ t: string; mission: WorkMissionAnswer }>(r, { t: "work.mission", session: r.s.name, id }, "work.mission");
    if (a.t === "work.mission") last = a.mission;
    return last !== undefined && ok(last);
  }, timeout);
  return last!;
}

export async function waitAssignment(r: WorkRig, id: string, ok: (a: WorkAssignmentAnswer) => boolean, name: string, timeout = 40_000): Promise<WorkAssignmentAnswer> {
  let last: WorkAssignmentAnswer | undefined;
  await waitUntil(name, async () => {
    const a = await workAsk<WorkAssignmentAnswer & { t: string }>(r, { t: "work.assignment", session: r.s.name, id }, "work.assignment");
    if (a.t === "work.assignment") last = a;
    return last !== undefined && ok(last);
  }, timeout);
  return last!;
}

export interface JournalEvent { ts: number; kind: string; actor: string; to?: string; assignment?: string; mission?: string; sentAt?: number; title?: string; text?: string }
export interface JournalAnswer { t: string; events: JournalEvent[]; more?: boolean }

/** One owner write on a fresh raw connection; waits for its own work.result. */
export async function rawWrite(r: WorkRig, msg: Record<string, unknown> & { op: string }): Promise<{ ok?: boolean; ids?: string[]; code?: string }> {
  const c = await rawClient(r.h);
  try {
    c.send(msg);
    await waitUntil(`the answer to ${String(msg.t)}`, () => c.msgs.some((m) => m.t === "work.result" && m.op === msg.op), 15_000);
    return c.msgs.find((m) => m.t === "work.result" && m.op === msg.op) as { ok?: boolean; ids?: string[]; code?: string };
  } finally {
    c.close();
  }
}

/** Register the per-test cleanup of one work e2e file (close pages, stop the rig). */
export function registerWorkHooks(contexts: BrowserContext[], getRig: () => WorkRig | undefined, clearRig: () => void): void {
  afterEach(async () => {
    while (contexts.length) await contexts.pop()!.close().catch(() => {});
    await getRig()?.stop().catch(() => {});
    clearRig();
  });
  after(async () => { await getRig()?.stop().catch(() => {}); });
}
