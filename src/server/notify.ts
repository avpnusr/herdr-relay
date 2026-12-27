import { isLeadPane, type AlertKind } from "../shared/push.ts";
import { quietOutcome, type ActivityDraft } from "../shared/activity.ts";
import type { QuietReason } from "../shared/quiet.ts";
import type { AgentStatus, SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { Hub } from "./hub.ts";

export interface Alert { kind: AlertKind; session: string; tab: string; pane: string; seq?: number }

export interface Budget { take(): boolean }

/** Global alert budget: a sliding window of take() timestamps (defaults 30 per minute). */
export function createBudget(o: { now(): number; max?: number; windowMs?: number }): Budget {
  const max = o.max ?? 30;
  const windowMs = o.windowMs ?? 60_000;
  const taken: number[] = [];
  return {
    take(): boolean {
      const now = o.now();
      while (taken.length > 0 && taken[0] <= now - windowMs) taken.shift();
      if (taken.length >= max) return false;
      taken.push(now);
      return true;
    },
  };
}

// Debounce on the alert class (blocked / finished), cooldown per (pane, class).
export const DEBOUNCE_MS = 3000;
export const COOLDOWN_MS = 30_000;
// The budget drop is noisy under churn: at most one audit line per minute.
const BUDGET_AUDIT_INTERVAL_MS = 60_000;

export interface NotifierDeps {
  hub: Pick<Hub, "sessions" | "onList" | "onTree" | "tree" | "instanceOf">;
  deliver(a: Alert): void;
  views: { fresh(session: string, tab: string): boolean };
  budget: Budget;
  audit(event: string, fields: Record<string, string | number>): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  /** The finished-alert delay (alert delay spec): 0 = the 3 s debounce, else minutes. Read when a finish is scheduled. */
  finishedDelayMs(): number;
  /** Why alerts are quiet right now (snooze spec), or undefined. Read at fire time; must never throw. */
  quietReason(): QuietReason | undefined;
  /** The activity recorder (activity feed spec). OPTIONAL: absent = today's behaviour byte for byte. */
  record?: (d: ActivityDraft) => number | undefined;
  /** [lc30-fix] Which sessions to watch for alerts. OPTIONAL: default true = everything (today's behaviour). A session with watch(name) === false is never subscribed: no state, no timers, no deliver, no record, no cooldown or budget use. */
  watch?(session: string): boolean;
}

interface PaneState { status: AgentStatus; tab: string; awaiting: boolean }
interface SessionState {
  instance: string;
  panes: Map<string, PaneState>; // paneId -> last status + tab (current instance only)
  timers: Map<string, unknown>; // "paneId|class" -> handle, at most one pending per (key, class)
  cooldown: Map<string, number>; // "paneId|class" -> expiry (ms)
  workersWorking: number; // worker panes (agent, !isLeadPane) currently in status "working"
  lastStopAt?: number; // [lc113-a2] when the lead last stopped (working/blocked -> done/idle)
}

/**
 * Watches every session tree and turns lead-pane status transitions into Alerts,
 * debounced, cooled down, budgeted and suppressed while the owner is viewing.
 */
export interface Notifier {
  close(): void;
  /** [lc113-a2] a question alert was pushed for this session; the newest asked time decides Finished suppression. */
  questionPushed(session: string, askedAt: number): void;
}

export function createNotifier(d: NotifierDeps): Notifier {
  const subs = new Map<string, () => void>();
  const states = new Map<string, SessionState>();
  const questionPushedAt = new Map<string, number>(); // session -> newest askedAt covered by a pushed question alert
  let lastBudgetAudit = -Infinity;
  // the quiet drop audit rate limit (per NotifierDeps instance), one per why per minute
  const quietDroppedAt = new Map<string, number>();
  // the record dep never breaks an alert: a throwing record is swallowed, a missing one a no-op
  const rec = (x: ActivityDraft): number | undefined => {
    try { return d.record?.(x); } catch { return undefined; }
  };

  const cancelTimers = (s: SessionState, paneId: string, cls?: AlertKind): void => {
    for (const c of cls !== undefined ? [cls] : (["blocked", "finished"] as const)) {
      const k = paneId + "|" + c;
      const h = s.timers.get(k);
      if (h !== undefined) { d.clearTimer(h); s.timers.delete(k); }
    }
  };

  const forget = (name: string): void => {
    questionPushedAt.delete(name);
    const s = states.get(name);
    if (s === undefined) return;
    for (const h of s.timers.values()) d.clearTimer(h);
    states.delete(name);
  };

  const fire = (name: string, s: SessionState, paneId: string, cls: AlertKind): void => {
    s.timers.delete(paneId + "|" + cls);
    if (d.hub.instanceOf(name) !== s.instance) return; // the session restarted: the pane id may be reused
    if (cls === "finished" && s.workersWorking > 0) return; // last-moment re-check: a worker still holds
    const st = s.panes.get(paneId);
    if (st === undefined) return;
    const inClass = cls === "blocked" ? st.status === "blocked" : st.status === "done" || st.status === "idle";
    if (!inClass) return; // the class was left again inside the wait
    if (cls === "finished") st.awaiting = false; // the alert attempt happened: no longer awaiting
    if (cls === "finished") {
      const askedAt = questionPushedAt.get(name);
      if (askedAt !== undefined && s.lastStopAt !== undefined && askedAt >= s.lastStopAt - 60_000) {
        d.audit("push_dropped", { why: "asked" }); // a pushed question alert already covers this finish
        return;
      }
    }
    if (d.views.fresh(name, st.tab)) { d.audit("push_dropped", { why: "viewing" }); return; }
    const q = d.quietReason();
    if (q !== undefined) {
      // a snooze or a quiet window drops the alert: awaiting is already cleared above, so
      // nothing stays armed, and neither cooldown nor budget is consumed. The decision is
      // logged as a held-back activity row (its own brakes live in the recorder); the push
      // path itself is untouched.
      rec({ kind: cls, session: name, tab: st.tab, pane: paneId, outcome: quietOutcome(q) });
      const nowQ = d.now();
      if (nowQ - (quietDroppedAt.get(q) ?? -Infinity) >= 60_000) {
        quietDroppedAt.set(q, nowQ);
        d.audit("push_dropped", { why: q }); // at most one line per minute per why
      }
      return;
    }
    const now = d.now();
    const cd = paneId + "|" + cls;
    if ((s.cooldown.get(cd) ?? 0) > now) { d.audit("push_dropped", { why: "cooldown" }); return; }
    if (!d.budget.take()) {
      if (now - lastBudgetAudit >= BUDGET_AUDIT_INTERVAL_MS) { lastBudgetAudit = now; d.audit("push_dropped", { why: "budget" }); }
      return;
    }
    s.cooldown.set(cd, now + COOLDOWN_MS);
    const seq = rec({ kind: cls, session: name, tab: st.tab, pane: paneId, outcome: "pushed" });
    d.deliver({ kind: cls, session: name, tab: st.tab, pane: paneId, ...(seq !== undefined ? { seq } : {}) });
  };

  const schedule = (name: string, s: SessionState, paneId: string, cls: AlertKind): void => {
    const k = paneId + "|" + cls;
    if (s.timers.has(k)) return; // one pending timer per (key, class)
    // blocked stays immediate; finished waits the chosen delay ("0" restores the debounce).
    // The delay is read HERE, at transition time: a later setting change moves only the next finish.
    const ms = cls === "blocked" ? DEBOUNCE_MS : d.finishedDelayMs() === 0 ? DEBOUNCE_MS : d.finishedDelayMs();
    s.timers.set(k, d.setTimer(() => fire(name, s, paneId, cls), ms));
  };

  // a status change to a class the pane left cancels that class's pending timer: answering the
  // lead (-> working) ends the wait, a later finish restarts the full delay
  const cancelIfLeft = (s: SessionState, paneId: string, status: AgentStatus): void => {
    if (status !== "blocked") cancelTimers(s, paneId, "blocked");
    if (status !== "done" && status !== "idle") cancelTimers(s, paneId, "finished");
  };

  const handle = (name: string, msg: SessionTree | { disconnected: true }): void => {
    if (!("panes" in msg)) { forget(name); return; } // disconnected: cancel and forget
    let s = states.get(name);
    if (s === undefined || s.instance !== msg.instance) { // first tree or instance change: re-baseline
      if (s !== undefined) for (const h of s.timers.values()) d.clearTimer(h);
      s = { instance: msg.instance, panes: new Map(), timers: new Map(), cooldown: new Map(), workersWorking: 0 };
      states.set(name, s);
    }
    // count the working workers: an agent pane that is not a lead pane in status "working".
    // Blocked or unknown workers never hold (the team is stalled / unknown is ignored).
    const lead = new Map<string, SessionTree["panes"][string]>();
    let workersWorking = 0;
    for (const p of Object.values(msg.panes)) {
      const st = p.status;
      if (st === undefined) continue;
      if (isLeadPane(p)) lead.set(p.paneId, p);
      else if (st === "working") workersWorking += 1;
    }
    s.workersWorking = workersWorking;
    for (const paneId of s.panes.keys()) { // absent, no longer lead or a plain shell: forget the pane
      if (!lead.has(paneId)) { s.panes.delete(paneId); cancelTimers(s, paneId); }
    }
    for (const [paneId, p] of lead) {
      const status = p.status;
      if (status === undefined || status === "unknown") continue; // unknown is ignored entirely: never stored, never a transition
      const prev = s.panes.get(paneId);
      if (prev === undefined) { s.panes.set(paneId, { status, tab: p.tabId, awaiting: false }); continue; } // baseline: never awaiting
      const from = prev.status;
      prev.status = status;
      prev.tab = p.tabId;
      if (from === status) continue;
      cancelIfLeft(s, paneId, status);
      if (status === "blocked") {
        prev.awaiting = false;
        schedule(name, s, paneId, "blocked"); // immediate: a blocked lead waits for an approval, workers are irrelevant
      } else if (status === "done" || status === "idle") {
        if (from === "working" || from === "blocked") {
          prev.awaiting = true; // a fresh finish starts waiting (armed below)
          s.lastStopAt = d.now(); // [lc113-a2] record when the lead stopped
        }
      } else {
        prev.awaiting = false; // answered/working again: the wait is over
        questionPushedAt.delete(name); // [lc113-a2fix] a new finish after the lead worked again must alert
      }
    }
    // team-quiet pass: while any worker works, every pending finished wait is cancelled;
    // while the team is quiet, each awaiting lead gets a fresh full delay (no-op when one runs)
    if (s.workersWorking > 0) {
      for (const paneId of s.panes.keys()) cancelTimers(s, paneId, "finished");
    } else {
      for (const [paneId, st] of s.panes) if (st.awaiting) schedule(name, s, paneId, "finished");
    }
  };

  const watch = d.watch ?? ((): boolean => true);
  const subscribe = (name: string): void => {
    if (!watch(name)) return; // [lc30-fix] an ignored session (a throwaway test session): never subscribed, never a timer
    if (subs.has(name)) return;
    subs.set(name, d.hub.onTree(name, (t) => handle(name, t)));
    const t0 = d.hub.tree(name);
    if (t0 !== undefined) handle(name, t0); // onTree does not replay: the current tree is the baseline
  };

  const unsubList = d.hub.onList((list: SessionSummary[]) => {
    const names = new Set(list.map((x) => x.name));
    for (const n of names) if (!subs.has(n) && watch(n)) subscribe(n); // the loop honours watch too
    for (const [n, unsub] of subs) if (!names.has(n)) { unsub(); subs.delete(n); forget(n); }
  });
  for (const sum of d.hub.sessions()) subscribe(sum.name);

  return {
    close(): void {
      unsubList();
      for (const unsub of subs.values()) unsub();
      subs.clear();
      for (const s of states.values()) for (const h of s.timers.values()) d.clearTimer(h);
      states.clear();
      questionPushedAt.clear();
    },
    questionPushed(session: string, askedAt: number): void {
      if (typeof session !== "string" || typeof askedAt !== "number" || !Number.isFinite(askedAt)) return;
      const prev = questionPushedAt.get(session);
      if (prev === undefined || askedAt > prev) questionPushedAt.set(session, askedAt);
    },
  };
}
