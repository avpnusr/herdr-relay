// lc98-w1b: ONE state function for an assignment (design 2.5), group state (C5),
// mission status (4.2), mission progress (4.3) and blocker (G9). Pure and browser-safe.
import type { Assign } from "./queue.ts";
import type { MissionRecord, MissionState, WorkReview, WorkRequest } from "./work.ts";
import { chainsOf, revisionsOf } from "./work.ts";

export const WORK_STATES = [
  "queued", "open", "delivered", "working", "no_result", "stopping",
  "in_review", "ready_for_review", "changes_requested", "done", "cancelled",
] as const;
export type WorkStateName = (typeof WORK_STATES)[number];
export const QUEUE_REASONS = ["busy", "previous", "hold", "draft", "offline", "budget", "no_editor"] as const;
export type QueueReason = (typeof QUEUE_REASONS)[number];
export const NO_RESULT_MS = 10 * 60_000;
export const STUCK_QUEUED_MS = 2 * 60_000;
export type AgentStatus = "idle" | "working" | "done" | "blocked" | "unknown";

export interface WorkStateResult {
  state: WorkStateName;
  owner: boolean;
  reason?: QueueReason;
}

export interface ObservedFacts {
  sent?: boolean;
  progress?: { at?: number; [k: string]: unknown } | number | boolean | null;
  progressAt?: number;
  workedAt?: number;
  status?: AgentStatus | string;
  agentStatus?: AgentStatus | string;
  idleSince?: number;
  offline?: boolean;
  now?: number;
}

export interface WorkStateInput {
  assignment: Assign;
  chain?: readonly Assign[];
  reviews?: readonly WorkReview[];
  requests?: readonly WorkRequest[];
  ownerRequestIds?: readonly string[] | ReadonlySet<string>;
  sent?: boolean;
  progress?: ObservedFacts["progress"];
  progressAt?: number;
  workedAt?: number;
  status?: AgentStatus | string;
  agentStatus?: AgentStatus | string;
  idleSince?: number;
  offline?: boolean;
  now: number;
  queueReason?: QueueReason | null;
  observed?: ObservedFacts;
  newestDigest?: string; // owner reviews count only when their digest matches the newest revision's digest
}

const isReason = (v: unknown): v is QueueReason => typeof v === "string" && (QUEUE_REASONS as readonly string[]).includes(v);

function progressTime(p: ObservedFacts["progress"], now: number): number | undefined {
  if (typeof p === "number" && Number.isFinite(p)) return p;
  if (typeof p === "object" && p !== null && typeof p.at === "number" && Number.isFinite(p.at)) return p.at;
  if (p === true) return now;
  return undefined;
}

function newestMember(chain: readonly Assign[]): Assign {
  const revised = new Set<string>();
  for (const x of chain) if (x.revises !== undefined) revised.add(x.revises);
  const leaves = chain.filter((x) => !revised.has(x.id));
  const pool = leaves.length > 0 ? leaves : chain;
  return pool.reduce((best, x) => (x.ts >= best.ts ? x : best));
}

function ownerIdsOf(input: WorkStateInput): Set<string> {
  const ids = new Set<string>();
  for (const r of input.requests ?? []) for (const id of r.planned) ids.add(id);
  if (input.ownerRequestIds !== undefined) for (const id of input.ownerRequestIds) ids.add(id);
  return ids;
}

/** The single state function. Derived only; missing evidence stays absent, never invented. */
export function workState(input: WorkStateInput): WorkStateResult {
  const a = input.assignment;
  const isReview = a.kind === "review";
  const fullChain = input.chain !== undefined && input.chain.length > 0 ? input.chain : [a];
  // Finding 6: a review assignment uses only itself and never takes its own verdict.
  const taskPool = isReview ? [a] : fullChain.filter((x) => x.kind !== "review");
  const chain = taskPool.length > 0 ? taskPool : fullChain;
  const cur = newestMember(chain);
  const obs = input.observed ?? {};
  const now = obs.now ?? input.now;
  const pick = <K extends keyof ObservedFacts>(k: K): ObservedFacts[K] => {
    const v = (input as unknown as Record<string, unknown>)[k];
    return (v !== undefined ? v : obs[k]) as ObservedFacts[K];
  };
  const ids = ownerIdsOf(input);
  const owner = ids.has(cur.id) || ids.has(a.id) || (cur.entryId !== undefined && ids.has(cur.entryId))
    || (a.entryId !== undefined && ids.has(a.entryId));

  // 1. cancelled. The fold ignores a cancel that comes after done, so cancel with done means "cancel came first".
  if (cur.dropped === true || cur.cancelFinal === true || (cur.cancelTs !== undefined && cur.doneAt !== undefined)) return { state: "cancelled", owner };
  if (cur.cancelTs !== undefined) return { state: "stopping", owner };

  // 2. done and review / approval gates.
  if (cur.doneAt !== undefined) {
    if (isReview) return { state: "done", owner };
    const chains = chainsOf(chain);
    const root = chains[0]?.root ?? cur.revises ?? cur.id;
    const revs = revisionsOf(chain);
    const newestRevision = revs[revs.length - 1];
    const newestRev = newestRevision !== undefined ? newestRevision.rev : 1;
    const newestAt = newestRevision !== undefined ? newestRevision.at : cur.doneAt;
    let seq = 0;
    type V = { verdict: "approved" | "changes"; at: number; order: number };
    const ownerVerdicts: V[] = [];
    for (const r of input.reviews ?? []) {
      if (r.a !== root && r.a !== cur.id) continue;
      if (r.rev !== newestRev) continue;
      // Finding 2: numbers are not stable; a review counts only when its digest is the newest revision's digest.
      if (input.newestDigest === undefined || r.digest !== input.newestDigest) continue;
      ownerVerdicts.push({ verdict: r.verdict, at: r.ts, order: seq++ });
    }
    const agentVerdicts: V[] = [];
    for (const x of fullChain) {
      if (x.kind !== "review" || x.verdict === undefined || x.doneAt === undefined) continue;
      // Finding 1: a verdict counts only for the revision it names (created at/after newest revision's at),
      // and only from the requested reviewer when cur.review is set.
      if (x.ts < newestAt) continue;
      if (cur.review !== undefined && x.worker !== cur.review && !ids.has(x.id)) continue; // [lc98-x9 W2] a requested substitute reviewer counts
      agentVerdicts.push({ verdict: x.verdict, at: x.doneAt, order: seq++ });
    }
    const latest = (vs: V[]): V | undefined =>
      vs.reduce<V | undefined>((best, v) => (best === undefined || v.at > best.at || (v.at === best.at && v.order > best.order) ? v : best), undefined);
    const latestOwner = latest(ownerVerdicts);
    const latestAgent = latest(agentVerdicts);
    const all = [...ownerVerdicts, ...agentVerdicts];
    const newest = latest(all);
    // [lc98-x8 r12-4] the owner's approval of the newest digest beats a later agent changes verdict
    if (newest !== undefined && newest.verdict === "changes" && latestOwner?.verdict !== "approved") return { state: "changes_requested", owner };
    // [lc98-x6 r10-1/r10-3] the owner's approval of the newest digest always ends "In review" (late hand-ins too)
    if (cur.review !== undefined && latestAgent?.verdict !== "approved" && latestOwner?.verdict !== "approved") return { state: "in_review", owner };
    if (cur.approval === true && latestOwner?.verdict !== "approved") {
      return { state: latestOwner?.verdict === "changes" ? "changes_requested" : "ready_for_review", owner };
    }
    return { state: "done", owner };
  }

  // 3. queue presence / sent
  const hasEntry = cur.entryId !== undefined;
  const sentIn = pick("sent");
  const sent = sentIn !== undefined ? sentIn === true
    : (obs.sent !== undefined ? obs.sent === true : cur.sentAt !== undefined);
  if (hasEntry && !sent) {
    const reason = isReason(input.queueReason) ? input.queueReason : undefined;
    return { state: "queued", owner, ...(reason !== undefined ? { reason } : {}) };
  }

  // 3. working evidence after sent (or the assignment start when no queue entry)
  const since = sent && cur.sentAt !== undefined ? cur.sentAt : cur.ts;
  const progressAt = pick("progressAt") ?? progressTime(pick("progress"), now);
  const workedAt = pick("workedAt");
  const statusIn = pick("status") ?? pick("agentStatus");
  const status = typeof statusIn === "string" ? statusIn : undefined;
  const evidence = (progressAt !== undefined && progressAt >= since)
    || (workedAt !== undefined && workedAt >= since)
    || status === "working";
  let state: WorkStateName;
  if (sent) state = evidence ? "working" : "delivered";
  else if (hasEntry) state = "queued";
  else state = evidence ? "working" : "open";

  // 4. no_result: offline while delivered or working (a recorded assignment may have no queue entry), or at least NO_RESULT_MS idle from delivered or working
  const idleSince = pick("idleSince");
  if ((state === "delivered" || state === "working") && pick("offline") === true) {
    state = "no_result";
  } else if ((state === "delivered" || state === "working")
    && (status === "idle" || status === "done")
    && typeof idleSince === "number" && Number.isFinite(idleSince)
    && now - Math.max(idleSince, since) >= NO_RESULT_MS) {
    state = "no_result";
  }
  return { state, owner };
}

/** C5: a group counts once and is done only when every member is done; cancelled members are ignored unless all are cancelled. */
export function groupState(states: readonly (WorkStateResult | WorkStateName)[]): WorkStateName {
  const names: WorkStateName[] = states.map((s) => typeof s === "string" ? s : s.state);
  if (names.length === 0) return "open";
  const active: WorkStateName[] = names.filter((s) => s !== "cancelled");
  if (active.length === 0) return "cancelled";
  if (active.every((s) => s === "done")) return "done";
  const order: WorkStateName[] = [
    "changes_requested", "stopping", "no_result", "ready_for_review", "in_review",
    "working", "delivered", "queued", "open", "done",
  ];
  for (const p of order) {
    if (p === "done") continue;
    if (active.includes(p)) return p;
  }
  return "open";
}

export type MissionStatusName = "active" | "completed" | "archived" | "needs_attention";
export interface MissionStatusItem {
  assignment?: Pick<Assign, "id" | "task">;
  state: WorkStateResult | WorkStateName;
  queuedSince?: number;
}
export interface MissionStatusInput {
  mission: Pick<Partial<MissionRecord>, "state"> | { state?: MissionState };
  items: readonly MissionStatusItem[];
  asks?: Iterable<{ task?: string } | string> | ReadonlyMap<string, { task?: string } | string>;
  now: number;
}

/** 4.2: archived, completed, needs attention, active, in that order of precedence. */
export function missionStatus(input: MissionStatusInput): MissionStatusName {
  if (input.mission.state === "archived") return "archived";
  if (input.mission.state === "completed") return "completed";
  const taskOf = (i: MissionStatusItem): string | undefined => i.assignment?.task;
  for (const i of input.items) {
    const st = typeof i.state === "string" ? i.state : i.state.state;
    if (st === "ready_for_review" || st === "changes_requested" || st === "no_result") return "needs_attention";
  }
  const taskSet = new Set<string>();
  for (const i of input.items) { const t = taskOf(i); if (t !== undefined) taskSet.add(t); }
  const asks = input.asks === undefined ? [] : input.asks instanceof Map ? input.asks.values() : input.asks;
  for (const ask of asks) {
    if (typeof ask === "string") { if (taskSet.has(ask)) return "needs_attention"; }
    else if (ask.task !== undefined && taskSet.has(ask.task)) return "needs_attention";
  }
  for (const i of input.items) {
    const st = typeof i.state === "string" ? i.state : i.state.state;
    if (st !== "queued" || i.queuedSince === undefined) continue;
    if (input.now - i.queuedSince <= STUCK_QUEUED_MS) continue;
    const reason = typeof i.state === "string" ? undefined : i.state.reason;
    if (reason === "busy") continue;
    return "needs_attention";
  }
  return "active";
}

export type MissionProgressStates =
  | ReadonlyMap<string, WorkStateName>
  | Readonly<Record<string, WorkStateName>>
  | readonly { assignmentId?: string; id?: string; assignment?: Pick<Assign, "id">; state: WorkStateResult | WorkStateName }[];
export interface MissionProgressInput {
  missionId?: string;
  assigns: readonly Assign[];
  states?: MissionProgressStates;
  incomplete?: boolean;
  now?: number;
}
export interface MissionProgress { completed: number; total: number; incomplete?: true }

const stateLookup = (states: MissionProgressStates | undefined): ((id: string) => WorkStateName | undefined) => {
  if (states === undefined) return () => undefined;
  if (states instanceof Map) return (id) => states.get(id);
  if (Array.isArray(states)) {
    const map = new Map<string, WorkStateName>();
    for (const x of states) {
      const item = x as { assignmentId?: string; id?: string; assignment?: Pick<Assign, "id">; state: WorkStateResult | WorkStateName };
      const key = item.assignmentId ?? item.assignment?.id ?? item.id;
      if (key !== undefined) map.set(key, typeof item.state === "string" ? item.state : item.state.state);
    }
    return (id) => map.get(id);
  }
  const obj = states as Record<string, WorkStateName>;
  return (id) => (Object.prototype.hasOwnProperty.call(obj, id) ? obj[id] : undefined);
};

/** Objective group task id: w<8 hex> or w<8 hex>-suffix. */
export function objectiveGroupOf(task: string): string | undefined {
  const m = /^(w[0-9a-f]{8})(?:-|$)/.exec(task);
  return m !== null ? m[1] : undefined;
}

/** 4.3: completed/total task-chain units; cancelled dropped, review and objective containers not counted, groups once. */
export function missionProgress(input: MissionProgressInput): MissionProgress {
  const get = stateLookup(input.states);
  const list = input.missionId !== undefined ? input.assigns.filter((a) => a.mission === input.missionId) : input.assigns.slice();
  const chains = chainsOf(list).map((c) => ({ root: c.root, assignments: c.assignments }));
  type Unit = { state: WorkStateName; group?: string };
  const units: Unit[] = [];
  const groups = new Map<string, WorkStateName[]>();
  for (const c of chains) {
    const cur = newestMember(c.assignments);
    if (cur.kind !== "task") continue;
    // Finding 5: without a state entry derive with workState (approval/review gates included), never doneAt alone.
    const derived = workState({ assignment: cur, chain: c.assignments, now: input.now ?? cur.doneAt ?? cur.ts });
    const state = get(cur.id) ?? get(c.root) ?? derived.state;
    if (state === "cancelled") continue;
    // an objective container for Milo: a lead task that other mission assignments name as parent
    const hasParts = list.some((x) => x.parent !== undefined && x.parent === cur.task && x.id !== cur.id);
    if (cur.worker === "lead" && hasParts) continue;
    const group = objectiveGroupOf(cur.task);
    if (group === undefined) { units.push({ state }); continue; }
    const g = groups.get(group);
    if (g === undefined) groups.set(group, [state]); else g.push(state);
  }
  for (const [, g] of groups) {
    units.push({ state: g.every((s) => s === "done") ? "done" : groupState(g), group: g[0] !== "done" ? "g" : undefined });
  }
  const total = units.length;
  const completed = units.filter((u) => u.state === "done").length;
  return { completed, total, ...(input.incomplete === true ? { incomplete: true as const } : {}) };
}

export type BlockerKind = "wait" | "hold" | "cannot_start" | "no_result";
export interface BlockerInput {
  state: WorkStateResult | WorkStateName;
  reason?: QueueReason | null;
  queueReason?: QueueReason | null;
  wait?: unknown;
  waiting?: unknown;
  held?: boolean;
  hold?: boolean;
}

/** G9: why an assignment cannot move now. An unnamed wait is never given a kind. */
export function blockerOf(input: BlockerInput): BlockerKind | undefined {
  const st = typeof input.state === "string" ? input.state : input.state.state;
  if (st === "no_result") return "no_result";
  if (st !== "queued") return undefined;
  if (input.wait !== undefined && input.wait !== null && input.wait !== false
    || input.waiting !== undefined && input.waiting !== null && input.waiting !== false) return "wait";
  const reason = input.reason ?? input.queueReason ?? (typeof input.state === "string" ? undefined : input.state.reason);
  if (input.held === true || input.hold === true || reason === "hold") return "hold";
  if (reason === "busy") return undefined; // lead decision: busy is not a blocker
  return "cannot_start";
}

export const blocker = blockerOf;
