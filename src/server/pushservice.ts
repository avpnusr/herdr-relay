// Web Push fan-out (push spec: Subscriptions). One Alert goes to every stored
// subscription, concurrency 4, TTL 1 h, urgency high for blocked. Pruning rule: HTTP
// 404/410 (gone) always removes; 400/403/413 (rejected) removes a device ONLY when
// another device of the same fan-out answered ok or gone — a server-side VAPID fault
// (e.g. Apple's 403 BadJwtToken) must never wipe every subscription (tripwire).
// Endpoints and keys never reach the audit lines.
import { buildPayload, buildUsagePayload, buildDecisionPayload, type UsageWindow, buildBudgetPayload } from "../shared/push.ts";
import type { DecisionAlert } from "./decisionalerts.ts";
import type { Alert, Budget } from "./notify.ts";
import { canonicalEndpoint } from "./pushendpoint.ts";
import type { PushSub, PushStore } from "./pushstore.ts";
import type { PushSender, SendOutcome } from "./pushsender.ts";

const TTL_SEC = 3600;
export const DECISION_TTL_SEC = 12 * 3600; // [lc113-a2] overnight phone still gets these
// 3, not 4: each send starts with a DNS lookup on libuv's 4-thread pool; a slow resolver
// must not be able to starve the whole server's fs work (security review). The bound is
// GLOBAL: one shared counter + FIFO queue for every deliver and test send combined.
const MAX_INFLIGHT = 3;
// a server-wide gate on push.test: several connections must not drain the global alert
// budget through one test each (the ws layer keeps its own per-connection 10 s on top)
const SERVER_TEST_COOLDOWN_MS = 10_000;

export interface PushService {
  available(): boolean;
  state(endpoint?: string): { available: boolean; publicKey?: string; subscribed: boolean }; // publicKey only when available
  add(s: { endpoint: string; p256dh: string; auth: string }, login?: string): "ok" | "limit" | "bad" | "failed" | "unavailable";
  remove(endpoint: string): boolean;
  removeLogin(login: string): number;
  /** [af2-edge A6-3] binds the subscription to this login; no-op if unknown or already bound to it. */
  claim(endpoint: string, login: string): boolean;
  removeAll(): number;
  /** [af2-edge A6-3] binds the login liveness check; a subscription whose login is gone is never alerted. */
  setLoginAlive(fn: (login: string) => boolean): void;
  count(): number; // stored subscriptions (for the failed-revoke audit)
  deliver(a: Alert): Promise<void>;
  deliverUsage(window: UsageWindow, pct: number, seq?: number): Promise<void>; // usage alert spec + activity seq: a fixed vocabulary payload, same fan-out and pruning as deliver
  deliverBudget(e: { kind: "warn" | "reached"; session: string; limit: number }): Promise<boolean>; // [lc55] spend limits: true ONLY when a payload really went to a sender
  deliverDecision(a: DecisionAlert): Promise<void>; // [lc113-a2] asked/result with 12 h TTL
  /** [w114e39fb-b10] an assistant's request waits for the owner (design 11.3): no content, at most one in 5 min. */
  deliverAgent(): Promise<void>;
  test(endpoint: string): Promise<"ok" | "unknown" | "limit" | "failed">;
}

const AGENT_PUSH_GAP_MS = 5 * 60_000;

export function createPushService(o: {
  store: PushStore;
  sender?: PushSender; // undefined = push unavailable
  publicKey?: string;
  audit(event: string, fields: Record<string, string | number>): void;
  budget: Budget;
  now?: () => number; // default Date.now: the server-wide test cooldown needs a clock
  loginAlive?: (login: string) => boolean; // [af2-edge A6-3] optional test seam; http.ts binds it
}): PushService {
  const available = (): boolean => o.sender !== undefined;
  let lastServerTestAt = -Infinity;
  let loginAlive: ((login: string) => boolean) | undefined = o.loginAlive;
  // [af2-edge A6-3] legacy subscriptions (no login) always stay; a dead login's subscriptions are pruned first
  const liveSubs = (): PushSub[] => {
    const all = o.store.list();
    // [af2-edge-r sec P2-4] until the login check is bound, only login-less subscriptions count and nothing is pruned
    if (loginAlive === undefined) return all.filter((s) => s.login === undefined);
    const live: PushSub[] = [];
    const dead: string[] = [];
    for (const s of all) {
      if (s.login === undefined || loginAlive(s.login)) live.push(s);
      else dead.push(s.endpoint);
    }
    if (dead.length > 0) {
      const removed = o.store.remove(dead);
      if (removed > 0) o.audit("push_pruned", { count: removed });
    }
    return live;
  };

  // ONE global send queue for the whole service: at most MAX_INFLIGHT sends in flight
  // across ALL concurrent deliver() and test() calls; further sends wait in FIFO order.
  // The slot transfers from the releasing send straight to the next waiter, so a late
  // arrival can never sneak past the bound while a waiter is waking up.
  let inflight = 0;
  const waiting: Array<() => void> = [];
  const acquire = async (): Promise<void> => {
    if (inflight < MAX_INFLIGHT) {
      inflight += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
    // the slot was handed over by release(): inflight already counts this send
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) inflight -= 1;
    else next();
  };
  const sendOne = async (t: PushSub, payload: string, urgency: "normal" | "high", ttl: number = TTL_SEC): Promise<SendOutcome> => {
    const sender = o.sender;
    if (sender === undefined) return "failed"; // unreachable: callers check availability
    await acquire();
    try {
      return await sender.send(t, payload, { ttl, urgency });
    } catch {
      return "failed"; // a rejecting sender never escapes deliver
    } finally {
      release();
    }
  };
  const sendAll = async (targets: PushSub[], payload: string, urgency: "normal" | "high", ttl: number = TTL_SEC): Promise<Map<string, SendOutcome>> => {
    const outcomes = new Map<string, SendOutcome>();
    await Promise.all(targets.map(async (t) => { outcomes.set(t.endpoint, await sendOne(t, payload, urgency, ttl)); }));
    return outcomes;
  };

  let lastAgentAt = -Infinity;

  // ONE shared tail for every fan-out (deliver and deliverUsage): count the outcomes, apply the tripwire/prune table, audit. Never an endpoint or a key.
  const finish = (kind: string, subs: PushSub[], outcomes: Map<string, SendOutcome>): void => {
    let ok = 0;
    let failed = 0;
    const gone: string[] = [];
    const rejected: string[] = [];
    for (const [endpoint, oc] of outcomes) {
      if (oc === "ok") ok += 1;
      else if (oc === "gone") gone.push(endpoint);
      else if (oc === "rejected") rejected.push(endpoint);
      else failed += 1;
    }
    const anyGood = ok > 0 || gone.length > 0;
    if (rejected.length > 0 && !anyGood) o.audit("push_dropped", { why: "all_rejected" });
    const doomed = rejected.length > 0 && anyGood ? [...gone, ...rejected] : gone;
    const removed = doomed.length > 0 ? o.store.remove(doomed) : 0;
    // gone = removed count; a rejected-but-kept device counts as failed
    const keptRejected = rejected.length > 0 && !anyGood ? rejected.length : 0;
    o.audit("push_sent", { kind, devices: subs.length, ok, gone: removed, failed: failed + keptRejected });
    if (removed > 0) o.audit("push_pruned", { count: removed });
  };

  return {
    available,

    state(endpoint) {
      const a = available();
      const c = endpoint === undefined ? undefined : canonicalEndpoint(endpoint);
      const st = { available: a, subscribed: c !== undefined && liveSubs().some((s) => s.endpoint === c) };
      return a && o.publicKey !== undefined ? { ...st, publicKey: o.publicKey } : st;
    },

    add(s, login) {
      if (!available()) return "unavailable";
      liveSubs(); // [af2-edge-r rev9] drop dead-login subscriptions before the cap check
      return o.store.add(s, login);
    },

    remove: (endpoint) => o.store.remove([endpoint]) > 0,

    removeLogin: (login) => o.store.removeLogin(login),

    claim: (endpoint, login) => o.store.claim(endpoint, login),

    removeAll: () => o.store.removeAll(),

    count: () => o.store.list().length,

    setLoginAlive(fn) {
      loginAlive = fn;
    },

    async deliver(a) {
      try {
        if (!available()) return;
        const subs = liveSubs();
        if (subs.length === 0) return; // no device: no payload, no traffic, no audit (anti-goal)
        const payload = buildPayload(a.kind, { session: a.session, tab: a.tab, pane: a.pane }, a.seq);
        if (payload === undefined) { o.audit("push_dropped", { why: "bad_id" }); return; }
        finish(a.kind, subs, await sendAll(subs, payload, a.kind === "blocked" ? "high" : "normal"));
      } catch {
        /* deliver never throws: an alert is ephemeral, the next one tells the same story */
      }
    },

    async deliverBudget(e) {
      try {
        if (!available()) return false;
        const subs = liveSubs();
        if (subs.length === 0) return false; // no device: no payload, no traffic, no audit (anti-goal)
        const payload = buildBudgetPayload(e.kind, e.session, Math.round(e.limit * 100));
        if (payload === undefined) { o.audit("push_dropped", { why: "bad_payload" }); return false; }
        const outcomes = await sendAll(subs, payload, "normal");
        finish("budget", subs, outcomes);
        // true ONLY when a payload really reached a sender: a failed/gone device leaves the event pending
        for (const oc of outcomes.values()) if (oc === "ok") return true;
        return false;
      } catch {
        return false; /* never throws: the next evaluation repeats the event */
      }
    },

    async deliverAgent() {
      try {
        if (!available()) return;
        const at = (o.now ?? Date.now)();
        if (at - lastAgentAt < AGENT_PUSH_GAP_MS && at >= lastAgentAt) return;
        const subs = liveSubs();
        if (subs.length === 0) return;
        lastAgentAt = at;
        finish("agent", subs, await sendAll(subs, JSON.stringify({ v: 1, kind: "agent" }), "normal"));
      } catch {
        /* never throws: the request waits in the page either way */
      }
    },

    async deliverUsage(window, pct, seq) {
      try {
        if (!available()) return;
        const subs = liveSubs();
        if (subs.length === 0) return; // no device: no payload, no traffic, no audit (anti-goal)
        const payload = buildUsagePayload(window, pct, seq);
        if (payload === undefined) { o.audit("push_dropped", { why: "bad_payload" }); return; }
        finish("usage", subs, await sendAll(subs, payload, "normal"));
      } catch {
        /* never throws: the next crossing tells the story */
      }
    },

    async deliverDecision(a) {
      try {
        if (!available()) return;
        const subs = liveSubs();
        if (subs.length === 0) return; // no device: no payload, no traffic, no audit (anti-goal)
        const payload = a.kind === "asked"
          ? buildDecisionPayload("asked", a.session)
          : buildDecisionPayload("result", a.session, a.a);
        if (payload === undefined) { o.audit("push_dropped", { why: "bad_payload" }); return; }
        finish(a.kind, subs, await sendAll(subs, payload, a.kind === "asked" ? "high" : "normal", DECISION_TTL_SEC));
      } catch {
        /* never throws: the next tick tells the story */
      }
    },

    async test(endpoint) {
      try {
        const sender = o.sender;
        if (sender === undefined) return "failed";
        const c = canonicalEndpoint(endpoint);
        const sub = c === undefined ? undefined : liveSubs().find((s) => s.endpoint === c);
        if (sub === undefined) return "unknown"; // unknown, dead login, or raced away: never touches the budget
        const now = (o.now ?? Date.now)();
        if (now - lastServerTestAt < SERVER_TEST_COOLDOWN_MS) return "limit"; // server-wide, BEFORE the budget
        lastServerTestAt = now;
        if (!o.budget.take()) return "limit";
        const payload = buildPayload("test");
        if (payload === undefined) return "failed";
        const oc = await sendOne(sub, payload, "normal");
        finish("test", [sub], new Map([[sub.endpoint, oc]])); // the one prune/audit tail (review item 12)
        return oc === "ok" ? "ok" : "failed"; // gone prunes but reports failed: nothing was delivered
      } catch {
        return "failed";
      }
    },
  };
}
