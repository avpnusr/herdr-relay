// The PURE delivery decision of the worker queue (part 1): no fs, no hub, no clock — the service computes the
// facts (panes, status, idleMs) and hands them in. A worker gets a delivery iff it is free: not held, acked
// everything it was sent, idle long enough, and the container/budget gates are open. Order and uniqueness follow
// the worker list (the four built-ins, or what the team record says): at most ONE delivery per worker per call.
import { QUEUE_WORKERS, goLeadText, goOutsideText, goReadOnlyText, goText, isClosed, isHeld, lastSent, openEntries, type QueueEntry, type QueueState } from "../shared/queue.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import type { QueueWaiting } from "../shared/queueview.ts";
import { editorState } from "./editorstate.ts";
import { appendQueue, checkBrief, deliveryNames, ensureQueueDir, OTHER_PROJECT_RECORD, otherProjectWhy, QUEUE_SESSIONS_MAX, readQueue, readRecord, readTeam, UNUSABLE_RECORD } from "./queuefile.ts";
import { isSessionName } from "./ids.ts";
import { paneGen } from "./hub.ts";
import { matchLead, matchWorker } from "./workermatch.ts";
import {
  dialogOpen, fitNotice, noticeKinds, NOTICE_GAP_MS, NOTICE_LEAD_IDLE_MS, NOTICE_REMIND_WAIT_MS, type NoticeFacts, type NoticeItem,
} from "./workernotice.ts";
import { createNoticeState, type NoticeState } from "./noticestate.ts";
import { lstatSync } from "node:fs";
import { ROTATE_MIN_GAIN, rotateQueue, type RotateResult } from "./queuerotate.ts";
import { OUTSIDE_GATE_WHY } from "./workwrites.ts";

export const FREE_IDLE_MS = 60_000;
/** [lc98-w3a] An immediate (now:true) entry settles after 5 s; every other condition is the same. */
export const NOW_IDLE_MS = 5_000;
/** [w114-b5] A14: an outside entry refused with Wait is left this long, then dropped. */
export const OUTSIDE_WAIT_DROP_MS = 10 * 60_000;
export const OUTSIDE_SKIP_MS = 60_000;

/** [w114-b5f] A29: the gate answers yes, end (drop now), wait (leave, drop after 10 minutes) or skip (leave and pass over). */
export type GateRefusal = "end" | "wait" | "skip";
export type GateDropRefusal = "end" | "wait";
export type GateCommitResult = { ok: true } | { ok: false; refusal: GateRefusal };
export type GateCommit = GateCommitResult;
export type GateOutcome = "typed" | "unsent" | "unconfirmed";

/** [w114-b5] The agent gate for outside entries (ext present and no owner proof); B6 implements it. */
export interface OutsideGate {
  /** [w114e39fb-b6b] Synchronous: API loaded, store ready and the listen lock ours. Not ready counts like no gate. */
  ready(): boolean;
  /** Synchronous full policy check, then the durable dispatching mark; ok true means the tick may type. */
  commit(session: string, entry: QueueEntry): GateCommit;
  /** The prompt's last-moment paused hook asks this for outside entries (A9). */
  stillAllowed(entry: QueueEntry): boolean;
  /** Called after the prompt: typed, unsent (nothing was typed) or unconfirmed (may have been typed). */
  outcome(session: string, entry: QueueEntry, outcome: GateOutcome): void;
  /** Called after the tick dropped a refused entry: End immediately, Wait after 10 minutes. */
  dropped(session: string, entry: QueueEntry, refusal: GateDropRefusal): void;
  /** [w114-b5f] A29: synchronous check before an automatic review of outside work is written; false for an ended session or a missing request. */
  reviewAllowed(session: string, requestId: string): boolean;
}

export type PaneStatus = "idle" | "done" | "working" | "blocked" | "unknown";

export interface WorkerFacts {
  panes: number; // pi panes that carry this worker's agent name, counted by the service; the recorded pane must be among them, else 0 (gen mismatch, no pane)
  status: PaneStatus | undefined; // herdr agent status of the recorded pane; undefined = not known
  idleMs: number; // computed by the service (now - (since ?? firstSeen)); decide never reads a clock
}

export interface DecideInput {
  queue: QueueState;
  roles: string[]; // the own keys of state.roles
  workers: Record<string, WorkerFacts>;
  container: boolean;
  budgetPaused: boolean; // the service passes true when the budget state is unknown
  names?: readonly string[]; // [lc94] the queueable workers in delivery order; default: the four built-ins
}

export interface Delivery { worker: string; entry: QueueEntry }

export function decide(i: DecideInput): { deliveries: Delivery[] } {
  const deliveries: Delivery[] = [];
  if (i.container || i.budgetPaused) return { deliveries };
  for (const w of i.names ?? QUEUE_WORKERS) {
    if (!i.roles.includes(w)) continue;
    const open = openEntries(i.queue, w);
    if (open.length === 0) continue;
    if (isHeld(i.queue, w)) continue;
    const f = i.workers[w];
    if (f === undefined) continue;
    if (f.panes !== 1) continue;
    if (f.status !== "idle" && f.status !== "done") continue;
    if (f.idleMs < (open[0]!.now === true ? NOW_IDLE_MS : FREE_IDLE_MS)) continue;
    // acked: no sent entry at all, or the LAST one is done. A dropped sent entry still counts (the worker may
    // have it); a stale done of an earlier task does not free a worker whose last send has no done.
    const last = lastSent(i.queue, w);
    if (last !== undefined && !isClosed(last)) continue;
    deliveries.push({ worker: w, entry: open[0]! });
  }
  return { deliveries };
}

// ---- part 2: the delivery service -------------------------------------------------
// Reads the queue logs, builds the facts for decide, rechecks everything fresh, writes `sent` BEFORE it prompts
// and delivers through the hub. The write-ahead is the safety net: once `sent` is on disk the text may have been
// typed, so it is never written twice; a definite gate refusal (`not_found`/`blocked`/`bad_request`) means nothing
// was typed and the entry is reopened (`unsent`) for the next tick.

export const TICK_MS = 5_000;

/** Structurally a subset of Hub: everything the delivery service needs, nothing more. */
export interface QueueHub {
  sessions(): { name: string; state: string }[];
  tree(name: string): SessionTree | undefined;
  prompt(name: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }): Promise<void>;
  screen(name: string, pane: string, instance: string): Promise<string>; // the pane's visible text (the lead notice's dialog gate)
}

export interface WorkerQueueDeps {
  dir: string; // the absolute queue dir
  hub: QueueHub;
  now: () => number;
  isContainer: (session: string) => boolean;
  pausedSessions: () => Set<string> | undefined; // undefined = not known yet = treated as PAUSED
  audit: (event: string, fields: Record<string, string | number>) => void;
  uid?: number; gid?: number; // test seams, passed to checkBrief/readTeam/ensureQueueDir
  everyMs?: number; // default TICK_MS
  inputLog?: { at(session: string, pane: string): number }; // when the owner last typed into a pane; undefined = NO notice is ever sent
  noticeState?: NoticeState; // test seam: the lead-notice bookkeeping (clocks, listed keys, attempts)
  /** [lc94-p5c] true while a member removal runs on this pane: no delivery and no notice. */
  paused?: (session: string, pane: string) => boolean;
  /** [lc94-p5c] finish when_free removals on the existing queue tick. */
  settleLeaving?: (session: string) => Promise<void>;
  /** [lc98-w3a] Asked BEFORE delivering an OWNER entry (entry.owner === true): a why means do not send
   *  and show that reason like other recheck hold reasons. Absent = owner entries are NOT delivered. */
  briefCheck?: (session: string, entry: QueueEntry) => string | undefined;
  /** [lc98-w4e] Called once per tick with the live sessions (after the queue dir check, before the gates).
   *  A throwing callback never breaks the tick. */
  onTick?: (sessions: readonly string[]) => void;
  /** [lc98-x5] Rotation seam: default is rotateQueue, called from the existing tick. */
  rotate?: (dir: string, session: string) => RotateResult;
  /** [w114-b5f] Agent gate for outside entries without owner proof; absent = such entries are skipped over. Wire it when the queue is created. */
  gate?: OutsideGate;
}

/** prompt rejections that mean "nothing was typed": reopen the entry. Everything else keeps `sent`. */
const UNSENT_CODES = new Set(["not_found", "blocked", "bad_request", "draft", "busy"]); // [lc94-r10fix N2]

export function createWorkerQueue(d: WorkerQueueDeps): {
  tick(): Promise<void>; start(): () => void; close(): void;
  waitingOf(session: string, worker: string): QueueWaiting | undefined;
} {
  // `${name}|${pane}|${gen}|${status}` -> the tick the pane was first seen in this state: the idle clock of a pane
  // without `since` (a restart). Pruned to the keys seen each tick: a status change restarts it, gone panes drop out.
  const firstSeen = new Map<string, number>();
  // session|entry-id of heads whose recheck failure was already audited: dedupes queue_skipped, pruned to the
  // current heads each tick so it cannot grow
  const skippedSeen = new Set<string>();
  // [w114-b5] session|entry-id -> first Wait refusal time; an entry waiting 10 minutes is dropped (A14)
  const waitSince = new Map<string, number>();
  // [w114-b5f] session|entry-id of outside entries passed over (no gate, or the gate answered skip)
  // key -> until when the entry is passed over; then the gate is asked again (a "skip" may be temporary)
  const skippedOutside = new Map<string, number>();
  const passOver = (k: string): void => void skippedOutside.set(k, d.now() + OUTSIDE_SKIP_MS);
  const passedOver = (k: string): boolean => (skippedOutside.get(k) ?? 0) > d.now();
  // [lc98-x5] rotation backoff: after no_gain or a failure, try again once the live log has grown by ROTATE_MIN_GAIN
  const rotHold = new Map<string, { size: number }>();
  const liveStat = (session: string): { size: number; sig: string } | undefined => {
    try {
      const st = lstatSync(`${d.dir}/${session}.jsonl`);
      if (!st.isFile()) return undefined;
      return { size: st.size, sig: `${st.ino}:${st.size}:${st.mtimeMs}` };
    } catch { return undefined; }
  };
  const maybeRotate = (session: string): void => {
    const hold = rotHold.get(session);
    const st = liveStat(session);
    if (hold !== undefined) {
      if (st === undefined || st.size < hold.size + ROTATE_MIN_GAIN) return;
      rotHold.delete(session);
    }
    let res: RotateResult;
    try {
      res = (d.rotate ?? rotateQueue)(d.dir, session);
    } catch {
      rotHold.set(session, { size: liveStat(session)?.size ?? 0 });
      try { d.audit("queue_rotate", { session, result: "failed", why: "throw" }); } catch { /* never breaks the tick */ }
      return;
    }
    if (res.result === "failed") {
      rotHold.set(session, { size: liveStat(session)?.size ?? 0 });
      try { d.audit("queue_rotate", { session, result: "failed", why: res.why }); } catch { /* never breaks the tick */ }
    } else if (res.result === "no_gain") {
      rotHold.set(session, { size: liveStat(session)?.size ?? 0 });
    } else {
      rotHold.delete(session);
    }
  };
  const ns = d.noticeState ?? createNoticeState();
  // [lc94-b29a] session|worker -> the head entry that is waiting for an empty editor and why
  const waiting = new Map<string, { entryId: string; why: QueueWaiting }>();
  const waitingKey = (session: string, worker: string): string => `${session}|${worker}`;
  let closed = false;
  let running = false; // a tick is executing
  let prev: Promise<void> = Promise.resolve();
  let next: Promise<void> | undefined; // the ONE tick queued behind the running one

  // The notice facts of one session for every queueable role, the clocks and the listed bookkeeping. Returns
  // undefined when the team state is unreadable (the tick was not evaluated: no forget, no seed) or nothing is queued.
  const noticeFacts = (
    name: string, tree: SessionTree, q: QueueState, blockedNow: Set<string>, seenKeys: Set<string>, names: readonly string[],
    stateNames: boolean,
  ): { leadPane: string; leadTerminal: string; items: NoticeItem[]; names: readonly string[] } | undefined => {
    if (q.entries.length === 0 && q.assigns.length === 0) {
      ns.seed(name, []);
      return undefined;
    }
    // [lc109 r2 e] an unusable or other-project record queues nothing and adds no state.json role names, as before
    if (!stateNames && names.length === 0) {
      ns.seed(name, []);
      return undefined;
    }
    // [lc109] the newest dir of entries AND assigns (assign-only logs have no entries)
    let dir: string | undefined;
    let latestTs = -1;
    for (const e of q.entries) if (e.ts >= latestTs) { latestTs = e.ts; dir = e.dir; }
    for (const a of q.assigns) if (a.ts >= latestTs) { latestTs = a.ts; dir = a.dir; }
    if (dir === undefined) {
      ns.seed(name, []);
      return undefined;
    }
    const team = readTeam(dir, name, { uid: d.uid });
    if (!team.ok) return undefined;
    // [lc109] names = deliveryNames + the keys of team.roles (hand-added roles, a session without a record)
    const allNames = [...names];
    if (stateNames) for (const k of Object.keys(team.roles)) if (!allNames.includes(k)) allNames.push(k);
    // [lc109] open work: open assigns of the team dir (assign-only or sent) + a lastSent entry with no assign
    const openWorkOf = (w: string): { id: string; task: string; ts: number; dependsOn: string[] }[] => {
      const out: { id: string; task: string; ts: number; dependsOn: string[] }[] = [];
      for (const a of q.assigns) {
        if (a.worker !== w || a.dir !== dir || a.dropped || isClosed(a)) continue;
        if (a.entryId !== undefined && a.sentAt === undefined) continue; // queued, not open work yet
        out.push({ id: a.id, task: a.task, ts: Math.max(a.ts, a.sentAt ?? a.ts), dependsOn: a.dependsOn });
      }
      const ls0 = lastSent(q, w);
      if (ls0 !== undefined && !isClosed(ls0) && !ls0.dropped && ls0.dir === dir) {
        if (!q.assigns.some((a) => a.entryId === ls0.id || a.id === ls0.id)) {
          out.push({ id: ls0.id, task: ls0.task, ts: Math.max(ls0.ts, ls0.sentAt ?? ls0.ts), dependsOn: [] });
        }
      }
      return out;
    };
    // [lc109] a task whose dependency is still open (any non-closed assign of the team dir, queued included)
    const allOpenTasks = new Set<string>();
    for (const a of q.assigns) if (a.dir === dir && !a.dropped && !isClosed(a)) allOpenTasks.add(a.task);
    for (const e of q.entries) {
      if (e.dir !== dir || e.dropped || isClosed(e)) continue;
      if (!q.assigns.some((a) => a.entryId === e.id || a.id === e.id)) allOpenTasks.add(e.task);
    }
    const workBy = new Map<string, { id: string; task: string; ts: number; dependsOn: string[] }[]>();
    for (const w of allNames) workBy.set(w, openWorkOf(w));
    const used = allNames.filter((w) =>
      openEntries(q, w).length > 0 || lastSent(q, w) !== undefined
      || (workBy.get(w)?.length ?? 0) > 0
      || q.assigns.some((a) => a.worker === w && a.dir === dir && !a.dropped && !isClosed(a) && a.entryId === undefined));
    if (used.length === 0) {
      ns.seed(name, []);
      return undefined;
    }
    // every pane clock goes into the SHARED firstSeen (and seenKeys, or the end-of-tick prune restarts it)
    const clock = (pane: string): { p: PaneNode | undefined; key: string | undefined } => {
      const p: PaneNode | undefined = Object.hasOwn(tree.panes, pane) ? tree.panes[pane] : undefined;
      if (p === undefined) return { p, key: undefined };
      const key = `${name}|${pane}|${p.gen ?? ""}|${p.status ?? ""}`;
      if (!firstSeen.has(key)) firstSeen.set(key, d.now());
      seenKeys.add(key);
      return { p, key };
    };
    const lead = clock(team.leadPane); // N3b needs the lead's idle clock
    // when the lead's last working period began: input typed since then may be a draft (pi accepts typing mid-turn)
    if (lead.p !== undefined) ns.leadActive(name, team.leadPane, lead.p.gen ?? "", lead.p.status !== "idle" && lead.p.status !== "done", d.now());
    const items: NoticeItem[] = [];
    const relevant = new Set<string>();
    const seedKeys: string[] = [];
    const reviewIds = new Set<string>();
    for (const a of q.assigns) {
      if (a.kind !== "review") continue;
      reviewIds.add(a.id);
      if (a.entryId !== undefined) reviewIds.add(a.entryId);
    }
    for (const w of allNames) {
      const ls = lastSent(q, w);
      if (ls !== undefined) relevant.add(`${w}|sent:${ls.id}`); // kept even for a role missing from state.json
      const openWorkAll = workBy.get(w) ?? [];
      const reminderKey = (() => {
        if (w === "lead" || openWorkAll.length === 0) return undefined;
        const work = openWorkAll.filter((it) => !it.dependsOn.some((t) => t !== it.task && allOpenTasks.has(t)));
        if (work.length === 0) return undefined;
        let newest = work[0]!;
        for (const it of work) if (it.ts >= newest.ts) newest = it;
        return { key: `${w}|open:${newest.id}`, work, newest };
      })();
      // [lc109 r2 a] every open row's key stays relevant: closing a newer task must not restart an old row
      if (w !== "lead") for (const it of openWorkAll) relevant.add(`${w}|open:${it.id}`);
      if (!Object.hasOwn(team.roles, w)) continue;
      const rec = team.roles[w]!;
      const { p, key } = clock(rec.pane);
      // deliberately the SAME matcher as the delivery loop's `workers[w]`: one idle clock for both
      const { matches, panes } = matchWorker(tree, rec, w);
      const status = matches && p !== undefined ? p.status : undefined;
      const idleMs = d.now() - (p?.since ?? (key !== undefined ? firstSeen.get(key) : undefined) ?? d.now());
      const open = openEntries(q, w);
      const openCount = open.length + openWorkAll.length;
      const unacked = ls !== undefined && !isClosed(ls);
      const headId = open[0]?.id;
      const absentNow = (openCount > 0 || unacked) && panes !== 1;
      // [lc98-x4 r7-6] automatic reviews carry owner:true but are not an owner assignment notice
      const ownerAll = q.entries.filter((e) => e.worker === w && e.owner === true && !reviewIds.has(e.id));
      const ownerOpen = ownerAll.filter((e) => !e.dropped && !isClosed(e));
      // [lc98-w4e R12] the key is the newest owner entry of that worker, open or not: a finished newest
      // entry must not fall back to an older still-open one and notify the lead again
      const ownerNewest = ownerAll[ownerAll.length - 1];
      const ownerKey = ownerNewest?.id;
      const wait = q.waits.get(w);
      const waitFresh = wait !== undefined && wait.dir === dir && d.now() - wait.ts < NOTICE_REMIND_WAIT_MS;
      const facts: NoticeFacts = {
        // [lc109 r2 b] free/seed use the open entries only; openTotal is the wider count used only by down
        worker: w, panes, status, idleMs, open: open.length, openTotal: openCount, held: isHeld(q, w),
        absentMs: ns.absent(name, w, absentNow, d.now()),
        blockedMs: ns.blocked(name, w, headId, blockedNow.has(w), d.now()),
        ...(ls !== undefined ? { lastSent: { id: ls.id, task: ls.task, done: isClosed(ls) } } : {}),
        ...(headId !== undefined ? { headId } : {}),
        ...(ownerOpen.length > 0 && ownerKey !== undefined ? { owner: ownerOpen.length, ownerKey } : {}),
        ...(w !== "lead" && !waitFresh && reminderKey !== undefined ? {
          remind: {
            count: reminderKey.work.length,
            tasks: reminderKey.work.slice(0, 2).map((it) => it.task),
            newestId: reminderKey.newest.id,
            newestAgeMs: d.now() - reminderKey.newest.ts,
          },
        } : {}),
      };
      const found = noticeKinds(facts);
      items.push(...found);
      for (const it of found) if (it.kind === "owner") relevant.add(it.key);
      if (ls !== undefined && !unacked && open.length === 0) seedKeys.push(`${w}|sent:${ls.id}`); // ignores status and idle on purpose
      // [lc98-x4 r7-6] an owner entry already sent before a restart must not be announced again
      if (ownerNewest !== undefined && ownerNewest.sentAt !== undefined) seedKeys.push(`${w}|owner:${ownerNewest.id}`);
      if (absentNow) relevant.add(`${w}|down`);
      if (blockedNow.has(w) && headId !== undefined) relevant.add(`${w}|blocked:${headId}`);
    }
    ns.seed(name, seedKeys); // before forget: the first successful tick only
    ns.forget(name, relevant);
    return { leadPane: team.leadPane, leadTerminal: team.leadTerminal, items, names: allNames };
  };

  // Lead notice part B: one line to the lead pane, only when every gate is open (see the spec, D3). Never throws.
  const sendNotice = async (name: string, ctx: { leadPane: string; leadTerminal: string; items: NoticeItem[]; names: readonly string[] }): Promise<void> => {
    const il = d.inputLog;
    if (il === undefined) return; // fail-safe: without the input signal an abandoned draft could be submitted
    const due = ctx.items.filter((i) => i.kind === "remind" ? ns.remindDue(name, i.key, d.now()) : !ns.isListed(name, i.key));
    if (due.length === 0) return;
    // [lc109] a role that never got its first reminder goes before a due repeat
    const freshRemind = due.some((i) => i.kind === "remind" && ns.remindCount(name, i.key) === 0);
    const reasons = freshRemind ? due.filter((i) => i.kind !== "remind" || ns.remindCount(name, i.key) === 0) : due;
    // all gates, read FRESH from synchronous data; undefined = closed
    const gates = (): { t2: SessionTree; lp: PaneNode } | undefined => {
      const t2 = d.hub.tree(name);
      const lp = t2 !== undefined && Object.hasOwn(t2.panes, ctx.leadPane) ? t2.panes[ctx.leadPane] : undefined;
      if (t2 === undefined || lp === undefined) return undefined;
      if (lp.agent !== "pi" || lp.gen === undefined || lp.gen !== paneGen(ctx.leadTerminal)) return undefined;
      if (lp.status !== "idle" && lp.status !== "done") return undefined;
      // the lead's idle clock, same `since ?? firstSeen` as WorkerFacts; a missing key = idle 0 = closed
      const start = lp.since ?? firstSeen.get(`${name}|${ctx.leadPane}|${lp.gen}|${lp.status}`);
      if (start === undefined || d.now() - start < NOTICE_LEAD_IDLE_MS) return undefined;
      const paused = d.pausedSessions();
      if (paused === undefined || paused.has(name) || d.isContainer(name)) return undefined;
      // owner input counts as harmless only when a working turn of the lead was observed AFTER it (a draft typed
      // before or during a turn would be submitted with the line); no input at all is open
      const at = il.at(name, ctx.leadPane);
      const af = ns.activeFrom(name, ctx.leadPane, lp.gen);
      if (!(at === -Infinity || (af !== undefined && at < af))) return undefined;
      if (d.now() - (ns.lastAttempt(name) ?? -Infinity) < NOTICE_GAP_MS) return undefined;
      return { t2, lp };
    };
    if (d.paused?.(name, ctx.leadPane)) return; // [lc94-p5c] removal paused this pane
    const g1 = gates();
    if (g1 === undefined) return;
    let screen: string;
    try {
      const sc: unknown = await d.hub.screen(name, ctx.leadPane, g1.t2.instance); // the ONLY await before the prompt
      if (typeof sc !== "string") return;
      screen = sc;
    } catch {
      return; // unreadable screen = gate closed: not an attempt, retried next tick
    }
    const g2 = gates(); // the await may have changed anything
    if (closed || g2 === undefined || g2.t2.instance !== g1.t2.instance || g2.lp.gen !== g1.lp.gen) return;
    // [lc94-b29a] a machine send requires positive evidence of an empty editor; an `empty` verdict
    // wins over a dialog hint (the hint regex can match transcript text above a normal editor)
    if (editorState(screen) !== "empty") return;
    // from here to the prompt: NO await
    const kindsOf = (items: NoticeItem[]): string => [...new Set(items.map((i) => i.kind))].sort().join(",");
    let text: string;
    let used: NoticeItem[];
    try {
      ({ text, used } = fitNotice(reasons, ctx.names)); // built BEFORE anything is written
    } catch {
      ns.setAttempt(name, d.now()); // the gap bounds this failure to one audit line per 10 minutes
      try { d.audit("queue_notice", { session: name, kinds: kindsOf(reasons), result: "failed" }); } catch { /* never breaks the tick */ }
      return;
    }
    const keys = used.map((i) => i.key);
    const remindKeys = used.filter((i) => i.kind === "remind").map((i) => i.key);
    ns.setAttempt(name, d.now()); // every attempt sets the gap, BEFORE the prompt
    ns.list(name, keys);
    let outcome: "ok" | "unconfirmed" | "failed" | "refused" = "ok";
    try {
      await d.hub.prompt(name, ctx.leadPane, g2.t2.instance, g2.lp.gen!, text, {
        requireEmpty: true,
        ...(d.paused !== undefined ? { paused: () => d.paused!(name, ctx.leadPane) === true } : {}),
      });
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      if (UNSENT_CODES.has(code)) {
        ns.unlist(name, keys); // nothing was typed: retried after the gap
        outcome = "refused";
      } else {
        outcome = code === "unconfirmed" ? "unconfirmed" : "failed"; // may have been typed: stays listed
      }
    }
    if (outcome !== "refused") for (const k of remindKeys) ns.remindSent(name, k, d.now());
    try {
      d.audit("queue_notice", { session: name, kinds: kindsOf(used), result: outcome });
    } catch {
      /* an audit failure never breaks the tick */
    }
  };

  const dropOutside = (session: string, entry: QueueEntry): boolean => {
    try { return appendQueue(d.dir, session, { t: "drop", id: entry.id, ts: d.now() }) === "ok"; } catch { return false; }
  };
  const gateReady = (g: OutsideGate | undefined): g is OutsideGate => {
    if (g === undefined) return false;
    try { return g.ready() === true; } catch { return false; }
  };
  const notifyDropped = (gate: OutsideGate | undefined, session: string, entry: QueueEntry, refusal: GateDropRefusal): void => {
    if (gate === undefined) return;
    try { gate.dropped(session, entry, refusal); } catch { /* a gate callback never breaks the tick */ }
  };
  const tellOutcome = (gate: OutsideGate, session: string, entry: QueueEntry, outcome: GateOutcome): void => {
    try { gate.outcome(session, entry, outcome); } catch { /* a gate callback never breaks the tick */ }
  };
  const stillAllowedSafe = (gate: OutsideGate, entry: QueueEntry): boolean => {
    try { return gate.stillAllowed(entry) === true; } catch { return false; }
  };
  // [w114-b5f] P2-2: one audit line for every successful drop, outside skip()'s dedupe
  const auditDrop = (session: string, worker: string, task: string, refusal: GateDropRefusal): void => {
    try {
      d.audit("queue_skipped", { session, worker, task, reason: refusal === "end" ? "outside gate refused" : "outside gate waited" });
    } catch { /* an audit failure never breaks the tick */ }
  };
  const dropAndNotify = (session: string, worker: string, task: string, entry: QueueEntry, gate: OutsideGate | undefined, refusal: GateDropRefusal): boolean => {
    if (!dropOutside(session, entry)) return false;
    waitSince.delete(`${session}|${entry.id}`);
    auditDrop(session, worker, task, refusal);
    if (gateReady(gate)) notifyDropped(gate, session, entry, refusal);
    return true;
  };

  const tickOnce = async (): Promise<void> => {
    if (ensureQueueDir(d.dir, d.uid) !== "ok") return; // a symlinked or wrongly owned queue dir: nothing delivered
    // only LIVE sessions are read: the hub's running sessions, valid names, sorted, capped (a session without a
    // log file costs one empty read and delivers nothing)
    const live = d.hub.sessions()
      .filter((s) => s.state === "running")
      .map((s) => s.name)
      .filter((n) => isSessionName(n))
      .sort()
      .slice(0, QUEUE_SESSIONS_MAX);
    // [lc98-x5] rotation first, before the read and before the paused check: every running session whose team record
    // is missing or usable (without one the log grows just the same). The probe uses "" because a valid record (whose
    // dir is a real absolute path) answers OTHER_PROJECT.
    if (!closed) {
      for (const name of live) {
        try {
          const record = readRecord(d.dir, name, "");
          if (record === null || record === OTHER_PROJECT_RECORD) maybeRotate(name);
        } catch { /* rotation never stops delivery */ }
      }
      for (const k of [...rotHold.keys()]) if (!live.includes(k)) rotHold.delete(k);
    }
    // [lc98-w4e] the work service's tick rides this tick: change detection, late copies, automatic reviews.
    // It runs before the gates so queued reasons still update while the budget state is unknown/paused.
    try { d.onTick?.(live); } catch { /* a tick hook failure never breaks delivery */ }
    const paused = d.pausedSessions();
    if (paused === undefined) return; // unknown budget state = nothing delivered
    const seenKeys = new Set<string>();
    const heads = new Set<string>(); // the current head-entry ids, for the queue_skipped dedupe prune
    for (const name of live) {
      try {
        if (closed || d.isContainer(name) || paused.has(name)) continue;
        const tree = d.hub.tree(name);
        if (tree === undefined) continue;
        const r = readQueue(d.dir, name);
        if (r === undefined || r.state !== "ok") continue;
        // [w114-b5f] forget skip marks and Wait marks only when the queue shows the entry is no longer open
        for (const k of [...skippedOutside.keys()]) {
          if (!k.startsWith(`${name}|`)) continue;
          const id = k.slice(name.length + 1);
          const e = r.q.entries.find((x) => x.id === id);
          if (e === undefined || e.dropped === true || isClosed(e)) skippedOutside.delete(k);
        }
        for (const k of [...waitSince.keys()]) {
          if (!k.startsWith(`${name}|`)) continue;
          const id = k.slice(name.length + 1);
          const e = r.q.entries.find((x) => x.id === id);
          if (e === undefined || e.dropped === true || isClosed(e)) waitSince.delete(k);
        }
        // one queue_skipped audit per head entry until the head changes or is gone
        const blockedNow = new Set<string>(); // workers whose head failed the recheck this tick (the notice's `blocked`)
        const skip = (entryId: string, worker: string, task: string, reason: string): void => {
          blockedNow.add(worker);
          const k = `${name}|${entryId}`;
          if (skippedSeen.has(k)) return;
          skippedSeen.add(k);
          try {
            d.audit("queue_skipped", { session: name, worker, task, reason });
          } catch {
            /* an audit failure never breaks the tick */
          }
        };
        // [w114-b5f] A29: an outside entry failing team check or gate Wait counts time while it is open
        const outsideWait = (entry: QueueEntry, w: string, reason: string): void => {
          skip(entry.id, w, entry.task, reason);
          const k = `${name}|${entry.id}`;
          const start = waitSince.get(k) ?? d.now();
          if (!waitSince.has(k)) waitSince.set(k, start);
          if (d.now() - start >= OUTSIDE_WAIT_DROP_MS) dropAndNotify(name, w, entry.task, entry, d.gate, "wait");
        };
        // [w114-b5f] the head skips over entries passed over (no gate or a gate skip); owner proof needs the briefCheck
        const pickHead = (w: string): { entry?: QueueEntry; ownerWhy?: string; ownerChecked?: boolean } => {
          for (const cand of openEntries(r.q, w)) {
            const key = `${name}|${cand.id}`;
            if (passedOver(key)) { heads.add(key); continue; }
            if (cand.ext === undefined) return { entry: cand };
            if (gateReady(d.gate)) return { entry: cand };
            if (cand.owner !== true) {
              passOver(key);
              heads.add(key);
              skip(cand.id, w, cand.task, OUTSIDE_GATE_WHY);
              continue;
            }
            if (d.briefCheck === undefined) return { entry: cand };
            let why: string | undefined;
            try { why = d.briefCheck(name, cand); } catch { why = "brief check failed"; }
            if (why === OUTSIDE_GATE_WHY) {
              passOver(key);
              heads.add(key);
              skip(cand.id, w, cand.task, OUTSIDE_GATE_WHY);
              continue;
            }
            return { entry: cand, ownerWhy: why, ownerChecked: true };
          }
          return {};
        };
        const roles: string[] = []; // the workers that passed the recheck
        const workers: Record<string, WorkerFacts> = {};
        const prepped = new Map<string, { text: string; pane: string; gen: string; task: string; id: string; entry: QueueEntry; lead: boolean }>();
        const dir = r.q.entries[r.q.entries.length - 1]?.dir; // the latest add names the project
        const record = dir === undefined ? null : readRecord(d.dir, name, dir, d.uid);
        if (record === UNUSABLE_RECORD || record === OTHER_PROJECT_RECORD) { // nothing is delivered; say so once, until it is usable again
          const reason = record === OTHER_PROJECT_RECORD ? otherProjectWhy(d.dir, name) : "record";
          const k = `${name}|record|${reason}`;
          heads.add(k);
          if (!skippedSeen.has(k)) {
            skippedSeen.add(k);
            try { d.audit("queue_skipped", { session: name, reason }); } catch { /* never breaks the tick */ }
          }
        }
        const names = deliveryNames(record);
        const readOnlyOf = (w: string): boolean =>
          record !== null && record !== UNUSABLE_RECORD && record !== OTHER_PROJECT_RECORD
          && record.members.some((m) => m.key === w && m.access === "read" && m.foreign !== true);
        for (const w of names) {
          const head = pickHead(w);
          const wk = waitingKey(name, w);
          if (head.entry === undefined) { waiting.delete(wk); continue; }
          const entry = head.entry;
          heads.add(`${name}|${entry.id}`);
          let outsideNeedsGate = false;
          // [lc98-w3a]+[w114-b5f] the first briefCheck stays before the awaited screen read, so a refusal reaches
          // the blocked notice; only the gate sentinel with ext goes on to the gate instead of skipping here.
          if (entry.owner === true) {
            if (!head.ownerChecked && d.briefCheck === undefined) { skip(entry.id, w, entry.task, "brief check unavailable"); continue; }
            let why: string | undefined;
            if (head.ownerChecked) why = head.ownerWhy;
            else {
              try { why = d.briefCheck!(name, entry); } catch { why = "brief check failed"; }
            }
            if (entry.ext !== undefined && why === OUTSIDE_GATE_WHY) outsideNeedsGate = true;
            else if (why !== undefined) {
              skip(entry.id, w, entry.task, typeof why === "string" && why !== "" ? why : "brief check failed");
              continue;
            }
          } else if (entry.ext !== undefined) {
            outsideNeedsGate = true;
          }
          if (outsideNeedsGate && !gateReady(d.gate)) {
            passOver(`${name}|${entry.id}`);
            heads.add(`${name}|${entry.id}`);
            skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY);
            waiting.delete(wk);
            continue;
          }
          // the delivery recheck, all FRESH (any failure = one queue_skipped audit, silently skipped, nothing written)
          const b = checkBrief(entry.brief, { uid: d.uid, gid: d.gid });
          if (!b.ok || b.dir !== entry.dir || b.task !== entry.task) {
            if (outsideNeedsGate) {
              if (gateReady(d.gate)) {
                skip(entry.id, w, entry.task, "brief");
                dropAndNotify(name, w, entry.task, entry, d.gate, "end");
              } else {
                passOver(`${name}|${entry.id}`);
                heads.add(`${name}|${entry.id}`);
                skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY);
              }
              continue;
            }
            skip(entry.id, w, entry.task, "brief");
            continue;
          }
          const team = readTeam(b.dir, name, { uid: d.uid }); // never cached: state.json may have changed
          if (!team.ok) {
            if (outsideNeedsGate) {
              if (gateReady(d.gate)) outsideWait(entry, w, "team");
              else { passOver(`${name}|${entry.id}`); heads.add(`${name}|${entry.id}`); skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY); }
              continue;
            }
            skip(entry.id, w, entry.task, "team");
            continue;
          }
          if (w === "lead") {
            const lm = matchLead(tree, { pane: team.leadPane, terminal: team.leadTerminal });
            if (!lm.matches) {
              if (outsideNeedsGate) {
                if (gateReady(d.gate)) outsideWait(entry, w, "team");
                else { passOver(`${name}|${entry.id}`); heads.add(`${name}|${entry.id}`); skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY); }
                continue;
              }
              skip(entry.id, w, entry.task, "team");
              continue;
            }
            if (d.paused?.(name, team.leadPane)) continue; // [lc94-p5c] removal pauses delivery to that pane
            let text: string;
            try { text = entry.ext !== undefined ? goOutsideText({ task: b.task, brief: entry.brief }) : goLeadText({ task: b.task, brief: entry.brief }); }
            catch {
              if (outsideNeedsGate) {
                if (gateReady(d.gate)) {
                  skip(entry.id, w, entry.task, "text");
                  dropAndNotify(name, w, entry.task, entry, d.gate, "end");
                } else {
                  passOver(`${name}|${entry.id}`);
                  heads.add(`${name}|${entry.id}`);
                  skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY);
                }
                continue;
              }
              skip(entry.id, w, entry.task, "text");
              continue;
            }
            // [lc98-w4e R4] the lead gets the same idle clock as a worker for its GO (idle/done required below)
            const lkey = `${name}|${team.leadPane}|${lm.p!.gen ?? ""}|${lm.p!.status ?? ""}`;
            if (!firstSeen.has(lkey)) firstSeen.set(lkey, d.now());
            seenKeys.add(lkey);
            prepped.set(w, { text, pane: team.leadPane, gen: lm.p!.gen!, task: b.task, id: entry.id, entry, lead: true });
            continue;
          }
          if (!Object.hasOwn(team.roles, w)) {
            if (outsideNeedsGate) {
              if (gateReady(d.gate)) outsideWait(entry, w, "team");
              else { passOver(`${name}|${entry.id}`); heads.add(`${name}|${entry.id}`); skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY); }
              continue;
            }
            skip(entry.id, w, entry.task, "team");
            continue;
          }
          const rec = team.roles[w]!;
          if (d.paused?.(name, rec.pane)) continue; // [lc94-p5c] removal pauses delivery to that pane
          let text: string;
          try {
            text = readOnlyOf(w)
              ? goReadOnlyText({ task: b.task, brief: entry.brief, prefix: team.prefix })
              : goText({ task: b.task, brief: entry.brief, prefix: team.prefix }); // built BEFORE anything is written
          } catch {
            if (outsideNeedsGate) {
              if (gateReady(d.gate)) {
                skip(entry.id, w, entry.task, "text");
                dropAndNotify(name, w, entry.task, entry, d.gate, "end");
              } else {
                passOver(`${name}|${entry.id}`);
                heads.add(`${name}|${entry.id}`);
                skip(entry.id, w, entry.task, OUTSIDE_GATE_WHY);
              }
              continue;
            }
            skip(entry.id, w, entry.task, "text");
            continue;
          }
          const { p, matches, panes } = matchWorker(tree, rec, w);
          let key: string | undefined;
          if (p !== undefined) {
            key = `${name}|${rec.pane}|${p.gen ?? ""}|${p.status ?? ""}`;
            if (!firstSeen.has(key)) firstSeen.set(key, d.now());
            seenKeys.add(key);
          }
          roles.push(w);
          workers[w] = {
            panes,
            status: matches && p !== undefined ? p.status : undefined,
            idleMs: d.now() - (p?.since ?? (key !== undefined ? firstSeen.get(key) : undefined) ?? d.now()),
          };
          prepped.set(w, { text, pane: rec.pane, gen: matches ? p!.gen! : "", task: b.task, id: entry.id, entry, lead: false });
        }
        // prune waiting entries whose head entry is gone or changed
        const nextOpen = (qq: QueueState, ww: string): QueueEntry | undefined =>
          openEntries(qq, ww).find((e) => !passedOver(`${name}|${e.id}`));
        for (const [k, v] of [...waiting]) {
          if (!k.startsWith(`${name}|`)) continue;
          const w = k.slice(name.length + 1);
          const head = nextOpen(r.q, w);
          if (head === undefined || head.id !== v.entryId) waiting.delete(k);
        }
        const result = decide({ queue: r.q, roles, workers, container: false, budgetPaused: false, names });
        // [lc98-w3a] the lead branch: matched lead, open editor, budget open, sent first, no previous-closed condition
        // [lc98-w4e R4] R4: the lead must also be idle/done and have settled (5 s with now, 60 s otherwise).
        // A working lead is only reached by steerLead in workwrites, never by this tick.
        const leadPrep = prepped.get("lead");
        if (leadPrep !== undefined && leadPrep.lead && !isHeld(r.q, "lead")) {
          const lp = Object.hasOwn(tree.panes, leadPrep.pane) ? tree.panes[leadPrep.pane] : undefined;
          if (lp !== undefined && (lp.status === "idle" || lp.status === "done")) {
            const lkey = `${name}|${leadPrep.pane}|${lp.gen ?? ""}|${lp.status ?? ""}`;
            const start = lp.since ?? firstSeen.get(lkey) ?? d.now();
            const idleMs = d.now() - start;
            if (idleMs >= (leadPrep.entry.now === true ? NOW_IDLE_MS : FREE_IDLE_MS)) {
              result.deliveries.push({ worker: "lead", entry: leadPrep.entry });
            }
          }
        }
        // [lc94-r5fix P2] waiting belongs only to workers that are delivery candidates this tick: a busy/held
        // worker drops its stale waiting entry and cannot feed a false blocked notice; only a matching waiting
        // head that is still a delivery candidate feeds blockedNow before noticeFacts.
        const delivering = new Set(result.deliveries.map((x) => x.worker));
        for (const [k, v] of [...waiting]) {
          if (!k.startsWith(`${name}|`)) continue;
          const w = k.slice(name.length + 1);
          const head = nextOpen(r.q, w);
          if (head === undefined || head.id !== v.entryId || !delivering.has(w)) { waiting.delete(k); continue; }
          blockedNow.add(w); // gives the lead notice after 2 min while it is still a candidate
        }
        // lead notice part A (facts): synchronous, before the delivery awaits, and its own failure never touches a
        // delivery. Part B (`sendNotice`) sends after the delivery loop.
        let noticeCtx: { leadPane: string; leadTerminal: string; items: NoticeItem[]; names: readonly string[] } | undefined;
        try {
          noticeCtx = noticeFacts(name, tree, r.q, blockedNow, seenKeys, names, record !== UNUSABLE_RECORD && record !== OTHER_PROJECT_RECORD);
        } catch {
          /* a notice failure never touches deliveries */
        }
        // [lc94-b29a] whether a prompt was ATTEMPTED this tick: a waiting brief does not silence the lead notice
        let attempted = false;
        for (const del of result.deliveries) {
          const prep = prepped.get(del.worker)!;
          const wk = waitingKey(name, del.worker);
          // [lc94-b29a] read the screen BEFORE the write-ahead; waiting writes nothing and audits nothing
          let why: QueueWaiting | undefined;
          try {
            const sc: unknown = await d.hub.screen(name, prep.pane, tree.instance);
            if (typeof sc === "string") {
              const st = editorState(sc);
              if (st === "draft" || (st === "none" && dialogOpen(sc))) why = "draft";
              else if (st === "none") why = "no_editor";
              // "empty" -> why stays undefined (empty wins over a dialog hint)
            } else {
              why = "no_editor";
            }
          } catch {
            why = "no_editor"; // read error, timeout or scrolled pane
          }
          if (closed) break;
          if (why !== undefined) {
            waiting.set(wk, { entryId: prep.id, why });
            continue;
          }
          waiting.delete(wk);
          // fresh read right before the write, NO await between the checks and the append: earlier prompts of this
          // tick may have written a hold/drop, the pause may have changed, the service may have been closed
          const pausedNow = d.pausedSessions();
          if (pausedNow === undefined || pausedNow.has(name)) continue;
          const f = readQueue(d.dir, name);
          if (f === undefined || f.state !== "ok") continue;
          // [w114-b5f] both head choices pass over skipped outside entries
          const o = nextOpen(f.q, del.worker);
          const ls = lastSent(f.q, del.worker);
          if (o?.id !== prep.id || isHeld(f.q, del.worker)) continue;
          if (!prep.lead && ls !== undefined && !isClosed(ls)) continue;
          // [lc98-x4 T4] the lead may have started working while this tick ran: re-read its pane right before sent
          if (prep.lead) {
            const lt = d.hub.tree(name);
            const lp = lt !== undefined && Object.hasOwn(lt.panes, prep.pane) ? lt.panes[prep.pane] : undefined;
            if (lp === undefined || lp.gen === undefined || lp.gen !== prep.gen || (lp.status !== "idle" && lp.status !== "done")) continue;
          }
          // [w114-b5] 1.6: repeat briefCheck right before typing, after all awaits of this delivery. For outside work
          // without owner proof ownerBriefCheck returns the sentinel and the gate decides instead.
          let outsideGate = false;
          if (o.owner === true) {
            if (d.briefCheck === undefined) { skip(o.id, del.worker, o.task, "brief check unavailable"); continue; }
            let briefWhy: string | undefined;
            try { briefWhy = d.briefCheck(name, o); } catch { briefWhy = "brief check failed"; }
            if (o.ext !== undefined && briefWhy === OUTSIDE_GATE_WHY) outsideGate = true;
            else if (briefWhy !== undefined) {
              skip(o.id, del.worker, o.task, typeof briefWhy === "string" && briefWhy !== "" ? briefWhy : "brief check failed");
              continue;
            }
          } else if (o.ext !== undefined) {
            outsideGate = true;
          }
          let gateForEntry: OutsideGate | undefined;
          if (outsideGate) {
            const g = d.gate;
            if (!gateReady(g)) {
              passOver(`${name}|${o.id}`);
              heads.add(`${name}|${o.id}`);
              skip(o.id, del.worker, o.task, OUTSIDE_GATE_WHY);
              continue;
            }
            let res: unknown;
            try { res = g.commit(name, o); } catch { res = undefined; }
            const obj = typeof res === "object" && res !== null ? res as { ok?: unknown; refusal?: unknown } : undefined;
            const committed = obj !== undefined && obj.ok === true;
            if (!committed) {
              const refusal = obj !== undefined && obj.ok === false ? obj.refusal : undefined;
              if (refusal === "end") {
                if (!dropAndNotify(name, del.worker, o.task, o, g, "end")) {
                  skip(o.id, del.worker, o.task, "outside gate refused");
                }
                continue;
              }
              if (refusal === "skip") {
                passOver(`${name}|${o.id}`);
                skip(o.id, del.worker, o.task, "outside gate skipped");
                continue;
              }
              // explicit Wait, a throw or any other answer: Wait (A29)
              const waitKey = `${name}|${o.id}`;
              const start = waitSince.get(waitKey) ?? d.now();
              if (!waitSince.has(waitKey)) waitSince.set(waitKey, start);
              if (d.now() - start >= OUTSIDE_WAIT_DROP_MS) {
                dropAndNotify(name, del.worker, o.task, o, g, "wait");
              } else {
                skip(o.id, del.worker, o.task, "outside gate waiting");
              }
              continue;
            }
            waitSince.delete(`${name}|${o.id}`);
            gateForEntry = g;
          }
          // the write-ahead: no prompt without the `sent` line on disk
          if (appendQueue(d.dir, name, { t: "sent", id: prep.id, ts: d.now() }) !== "ok") {
            if (gateForEntry !== undefined) tellOutcome(gateForEntry, name, o, "unsent");
            continue;
          }
          attempted = true; // a prompt is attempted from here
          let outcome: "ok" | "unconfirmed" | "failed" = "ok";
          let unsent = false;
          let gateOutcome: GateOutcome | undefined;
          try {
            await d.hub.prompt(name, prep.pane, tree.instance, prep.gen, prep.text, {
              requireEmpty: true,
              ...(d.paused !== undefined || gateForEntry !== undefined ? {
                paused: () => (d.paused !== undefined && d.paused!(name, prep.pane) === true)
                  || (gateForEntry !== undefined && !stillAllowedSafe(gateForEntry, o)),
              } : {}),
            });
            gateOutcome = "typed";
          } catch (e) {
            const code = e instanceof Error ? e.message : "";
            if (UNSENT_CODES.has(code)) {
              const reopened = appendQueue(d.dir, name, { t: "unsent", id: prep.id }); // nothing was typed: open again
              unsent = true;
              gateOutcome = reopened === "ok" ? "unsent" : "unconfirmed";
            } else {
              // unconfirmed, failed or a non-Error: the text may have been typed, never resend
              outcome = code === "unconfirmed" ? "unconfirmed" : "failed";
              gateOutcome = "unconfirmed";
            }
          }
          if (gateForEntry !== undefined && gateOutcome !== undefined) tellOutcome(gateForEntry, name, o, gateOutcome);
          // the audit runs AFTER the try (its own throw must never trigger an unsent) and never breaks the tick
          try {
            if (unsent) d.audit("queue_unsent", { session: name, worker: del.worker, task: prep.task });
            else d.audit("queue_sent", { session: name, worker: del.worker, task: prep.task, result: outcome });
          } catch {
            /* an audit failure is not a delivery failure */
          }
        }
        // [lc94-b29a] one prompt per tick and session: a delivery tick gives the lead the GO, the next tick may
        // notice; a brief waiting on its screen did not try a prompt, so the notice still goes out.
        if (noticeCtx !== undefined && !attempted && !closed) {
          try {
            await sendNotice(name, noticeCtx);
          } catch {
            /* a notice failure never reaches the tick */
          }
        }
        if (!closed && d.settleLeaving !== undefined) {
          // [lc94-r10fix P2-7] never await a removal inside the tick: one stuck script must not block every session
          try { void d.settleLeaving(name).catch(() => {}); } catch { /* a removal failure retries on a later tick */ }
        }
      } catch {
        // a failing session never stops the others
      }
    }
    // prune ONCE after ALL sessions: an inner prune would reset the later sessions' clocks (their keys are not seen
    // yet); the skipped-dedupe shrinks to the ids that are still heads
    for (const k of [...firstSeen.keys()]) if (!seenKeys.has(k)) firstSeen.delete(k);
    for (const k of [...skippedSeen.keys()]) if (!heads.has(k)) skippedSeen.delete(k);
    ns.prune(new Set(d.hub.sessions().map((s) => s.name)), d.now()); // any state: a not-running blip forgets nothing
  };

  const run = async (): Promise<void> => {
    next = undefined; // a queued tick is now the running one
    running = true;
    try {
      await tickOnce();
    } catch {
      // never throws
    } finally {
      running = false;
    }
  };

  const tick = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (running || next !== undefined) {
      // a call while a tick runs OR while a queued tick is pending joins ONE queued next; `prev` moves to the
      // queued tick so a later call waits for IT, never for an already-settled promise (that would run concurrent)
      if (next === undefined) {
        next = prev.then(run, run);
        prev = next;
      }
      return next;
    }
    prev = run();
    return prev;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopFn: (() => void) | undefined;
  const start = (): (() => void) => {
    if (stopFn !== undefined) return stopFn; // already started: the SAME loop, never a second one
    let stopped = false;
    const loop = async (): Promise<void> => {
      await tick();
      if (stopped || closed) return;
      timer = setTimeout(() => { void loop(); }, d.everyMs ?? TICK_MS);
      timer.unref(); // never holds the process open
    };
    void loop();
    stopFn = () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
    return stopFn;
  };

  return {
    tick,
    start,
    close: () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
    },
    waitingOf: (session: string, worker: string): QueueWaiting | undefined => waiting.get(waitingKey(session, worker))?.why,
  };
}
