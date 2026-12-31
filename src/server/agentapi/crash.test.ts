// w114e39fb-t2: crash and concurrency tests for outside requests (design 3.1-3.3, 4.1; A7, A8, A10, A14, A27, A31, A34, A36).
// Real store, approval, service, work store, workwrites and worker queue in temp dirs; only the hub and the clock are fake.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { appendQueue, ensureQueueDir, queueDir, readQueue } from "../queuefile.ts";
import { paneGen } from "../hub.ts";
import { createWorkStore, type WorkStore } from "../workstore.ts";
import { createWorkerQueue, type OutsideGate } from "../workerqueue.ts";
import { ownerBriefCheck } from "../workwrites.ts";
import { dirIdentity, eligibleNow } from "./identity.ts";
import {
  INTEGRATIONS_FILE, createAgentStore, type AgentSession, type AgentStore, type IntegrationsFile,
  type RequestRelease, type StoredRequestRecord,
} from "./store.ts";
import { issueToken } from "./tokens.ts";
import { createAgentService, settle, type AgentCaller, type ServiceResult } from "./service.ts";
import {
  approvalRequestDigest, createApproval, type AgentApproval, type ApprovalOwner,
} from "./approval.ts";
import type { PaneNode, SessionTree } from "../../shared/protocol.ts";
import type { QueueEntry, QueueState } from "../../shared/queue.ts";

const UID = process.getuid?.() ?? 0;
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const LOGIN_FP = "a".repeat(64);
const SID = `ses_${"A".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const ALL_SCOPES = ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"] as const;
const OPTS = { review: true, reviewer: null, askBeforeClose: false } as const;
const GO_KEY = "key-crash";

const roots: string[] = [];
after(() => {
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const recordFor = (name: string, dir: string) => ({
  v: 1, session: name, dir, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
  lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
  members: [{
    key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  }],
  former: [], history: [],
});
const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", review: true, ...over,
});
const pane = (id: string, agentName: string, terminal: string, proj: string): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: proj, title: id,
});
const deferred = <T = void>() => {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const mkFx = () => {
  const root = realpathSync(tmpDir("w114-crash-"));
  roots.push(root);
  const mkPriv = (p: string): void => {
    mkdirSync(p, { recursive: true, mode: 0o700 });
    let cur = p;
    while (cur.startsWith(root)) {
      chmodSync(cur, 0o700);
      if (cur === root) break;
      cur = dirname(cur);
    }
  };
  const putFile = (path: string, text: string, mode = 0o600): void => {
    mkPriv(dirname(path));
    writeFileSync(path, text);
    chmodSync(path, mode);
  };

  const home = join(root, "home");
  mkPriv(home);
  const qdir = queueDir(home);
  mkPriv(dirname(qdir));
  assert.equal(ensureQueueDir(qdir), "ok");
  chmodSync(qdir, 0o700);
  const teams = join(dirname(qdir), "teams");
  mkPriv(teams);

  // A real executable at ~/.local/bin/herdr-queue: queueCliInstalled() and eligibleNow() are real.
  const cli = join(home, ".local", "bin", "herdr-queue");
  putFile(cli, "#!/bin/sh\nexit 0\n", 0o755);

  const proj = join(root, "proj");
  mkPriv(join(proj, ".herdr-team", "briefs"));
  putFile(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" } },
  }));
  putFile(join(teams, "shop", "record.json"), JSON.stringify(recordFor("shop", proj)));

  const herdrDir = join(root, "herdr", "shop");
  mkPriv(join(root, "herdr"));
  mkPriv(herdrDir);
  const id = dirIdentity(herdrDir);
  assert.equal(id.ok, true);
  const session: AgentSession = { sid: SID, name: "shop", dir: proj, ino: id.value.ino, birthNs: id.value.birthNs, endedAt: null };
  const host = [{ name: "shop", running: true, directory: herdrDir, socket: "sock", default: false }];
  const tree: SessionTree = {
    name: "shop", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead", proj),
      "w1:p5": pane("w1:p5", "backend", "term_b", proj),
    },
  };

  const workDir = join(root, "work");
  mkPriv(workDir);
  const cfg = join(root, "cfg");
  const data = join(root, "data");
  mkPriv(cfg);
  mkPriv(data);

  const issued = issueToken({ now: NOW, ttlDays: 365 });
  const fixture: IntegrationsFile = {
    v: 1, on: true, remote: false, loginFp: LOGIN_FP, listen: { port: 8788, proxies: [] },
    sessions: [session],
    integrations: [{
      id: IID, label: "My assistant", createdAt: NOW, expiresAt: NOW + 365 * 24 * HOUR, revokedAt: null, rev: 1,
      credentials: [issued.credential],
      grants: [{ sid: SID, scopes: [...ALL_SCOPES], at: NOW }],
      limits: { open: 3, perDay: 20 },
    }],
  };
  putFile(join(cfg, INTEGRATIONS_FILE), JSON.stringify(fixture) + "\n");

  let clock = NOW;
  const typed: { session: string; pane: string; text: string }[] = [];
  const promptCalls: { session: string; pane: string; text: string }[] = [];
  type PromptCall = { session: string; pane: string; text: string; opts?: { requireEmpty?: boolean; paused?: () => boolean } };
  type PromptHandler = (call: PromptCall) => Promise<void>;
  let promptHandler: PromptHandler | undefined;
  const hub = {
    sessions: () => [{ name: "shop", state: "running" }],
    tree: () => tree,
    screen: async () => "──────────\n\n──────────",
    prompt: async (session: string, paneId: string, _instance: string, _gen: string, text: string,
      opts?: { requireEmpty?: boolean; paused?: () => boolean }) => {
      promptCalls.push({ session, pane: paneId, text });
      if (promptHandler !== undefined) {
        await promptHandler({ session, pane: paneId, text, ...(opts !== undefined ? { opts } : {}) });
        return;
      }
      typed.push({ session, pane: paneId, text });
    },
  };

  let nextAssignment = 0x01000000;
  let corr = 0;
  const makeApproval = (store: AgentStore, work: WorkStore): AgentApproval => createApproval({
    store, home, now: () => clock, loginFp: () => LOGIN_FP, uid: UID, work, workDir,
    tree: () => tree,
    prompt: (s, p, i, g, text, opts) => hub.prompt(s, p, i, g, text, opts),
    pausedSessions: () => new Set<string>(),
    promptLimiter: { takeLogin: () => true, takeGlobal: () => true },
    listed: () => host,
    sessions: () => [{ name: "shop", state: "running" }],
    newAssignment: () => {
      nextAssignment += 1;
      return nextAssignment.toString(16).padStart(8, "0").slice(-8);
    },
    newCorrelation: () => `00000000-0000-4000-8000-${String(++corr).padStart(12, "0")}`,
  });
  const makeService = (store: AgentStore, approval: AgentApproval) => createAgentService({
    store, now: () => clock, loginFp: () => LOGIN_FP, home, uid: UID,
    sessions: () => host,
    eligible: (sess) => eligibleNow({
      name: sess.name, running: true, container: false, projectDir: sess.dir, tree, home, hideSessions: [], uid: UID,
    }),
    work: () => ({}),
    cancelRunning: (input) => approval.cancelRunning(input),
    newCorrelation: () => `00000000-0000-4000-8000-${String(++corr).padStart(12, "0")}`,
  });
  const makeQueue = (approval: AgentApproval, work: WorkStore, gate: OutsideGate = approval.gate) => createWorkerQueue({
    dir: qdir, now: () => clock, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: () => {}, uid: UID, briefCheck: ownerBriefCheck(work, UID), gate, hub,
  });
  const restart = (over: { store?: AgentStore; work?: WorkStore; gate?: OutsideGate } = {}) => {
    const store = over.store ?? createAgentStore({ configDir: cfg, dataDir: data, now: () => clock });
    const work = over.work ?? createWorkStore({ dir: workDir });
    const approval = makeApproval(store, work);
    const service = makeService(store, approval);
    const queue = makeQueue(approval, work, over.gate);
    return { store, work, approval, service, queue };
  };
  const boot = restart();
  const owner: ApprovalOwner = { kind: "owner", login: "a".repeat(8), fresh: true };
  const caller: AgentCaller = { kind: "client", integration: IID, credential: issued.credential.lookup, via: "rest" };

  const counter = (): number => (boot.store.integrations() as unknown as { counter?: number } | undefined)?.counter ?? 0;
  const readQueueOk = (): QueueState => {
    const r = readQueue(qdir, "shop");
    assert.ok(r !== undefined && r.state === "ok", "queue must be readable");
    return r.q;
  };
  const queueEntries = (): QueueEntry[] => readQueueOk().entries;
  const entryOf = (assignment: string): QueueEntry => {
    const e = queueEntries().find((x) => x.id === assignment);
    assert.ok(e !== undefined, `entry ${assignment} missing`);
    return e;
  };
  const requestEntries = (assignment: string): QueueEntry[] => queueEntries().filter((e) => e.id === assignment);
  const goTyped = (): number => typed.filter((p) => !p.text.startsWith("Stop ")).length;
  const stopTyped = (): number => typed.filter((p) => p.text.startsWith("Stop ")).length;
  const switchOff = (store: AgentStore = boot.store): void => {
    const cur = store.integrations();
    assert.ok(cur !== undefined);
    const r = store.restrictIntegrations({ ...cur, on: false }, cur.counter);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const switchOn = (store: AgentStore = boot.store): void => {
    const cur = store.integrations();
    assert.ok(cur !== undefined);
    const r = store.putIntegrations({ ...cur, on: true }, cur.counter);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const revoke = (store: AgentStore = boot.store): void => {
    const r = store.revokeIntegration(IID, clock);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const resetPrompt = (): void => { promptHandler = undefined; };
  return {
    root, home, qdir, proj, herdrDir, workDir, cfg, data, session, host, tree, issued,
    store: boot.store, work: boot.work, approval: boot.approval, service: boot.service, queue: boot.queue,
    owner, caller, typed, promptCalls,
    get clock() { return clock; },
    setClock: (t: number) => { clock = t; },
    setPromptHandler: (fn: PromptHandler | undefined) => { promptHandler = fn; },
    resetPrompt,
    restart, counter, queueEntries, entryOf, requestEntries, readQueueOk, goTyped, stopTyped,
    switchOff, switchOn, revoke,
  };
};

type Fx = ReturnType<typeof mkFx>;
type Obj = { store: AgentStore; work: WorkStore; approval: AgentApproval; service: Fx["service"]; queue: Fx["queue"] };

const submitOn = async (fx: Fx, obj: Obj, key = GO_KEY, b: Record<string, unknown> = body()) => {
  const r = await obj.service.submit(fx.caller, SID, key, b);
  if (!r.ok) throw new Error(`submit failed: ${JSON.stringify(r)}`);
  return r;
};
const digestOf = (fx: Fx, obj: Obj, id: string): string => {
  const rec = obj.store.request(id);
  const c = obj.store.requestContent(id);
  const int = obj.store.integrations()?.integrations.find((i) => i.id === IID);
  assert.ok(rec !== undefined && c !== undefined && int !== undefined);
  return approvalRequestDigest(rec, c, int.rev);
};
const approveOn = async (fx: Fx, obj: Obj, id: string) => {
  const rec = obj.store.request(id);
  assert.ok(rec !== undefined);
  const r = await obj.approval.approve(fx.owner, id, rec.rev, digestOf(fx, obj, id), OPTS);
  if (!r.ok) throw new Error(`approve failed: ${JSON.stringify(r)}`);
  assert.ok(r.value.assignment !== null);
  return r.value;
};
const approvedOn = async (fx: Fx, obj: Obj, key = GO_KEY) => {
  const accepted = await submitOn(fx, obj, key);
  const res = await approveOn(fx, obj, accepted.value.id);
  return { id: accepted.value.id, assignment: res.assignment!, entry: fx.entryOf(res.assignment!) };
};
const auditHas = (store: AgentStore, event: string, fields: Record<string, string | number | boolean>): boolean =>
  store.readAudit(NOW).some((e) => e.event === event && Object.entries(fields).every(([k, v]) => e.fields[k] === v));
const freshRecoverAndTick = async (obj: Obj) => {
  const r = obj.approval.recover();
  obj.approval.tick();
  try { await obj.queue.tick(); } finally { obj.queue.close(); }
  obj.approval.tick();
  return r;
};
const releaseOf = (assignment: string): RequestRelease => ({
  artifactId: `art_${"E".repeat(22)}`, assignment, version: 1, index: 0,
  sha256: "b".repeat(64), name: "report.md", size: 12, mediaType: "text/plain", releasedAt: NOW,
});

// ---------------------------------------------------------------------------------------------------------------
// 3.1 write boundaries 1-10
// ---------------------------------------------------------------------------------------------------------------

test("[w114e39fb-t2] 3.1 boundary 1 (request record): fresh retry with the same key returns the same id, one record, no entry", async () => {
  const fx = mkFx();
  const first = await submitOn(fx, fx, "key-boundary-1");
  assert.equal(first.replayed, undefined);
  assert.equal(first.value.state, "pending_approval");
  assert.equal(fx.store.requests().length, 1);
  assert.equal(fx.queueEntries().length, 0);

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  assert.equal(rr.closed + rr.held + rr.pending, 0);
  assert.equal(f2.store.request(first.value.id)!.phase, "pending");
  assert.equal(f2.store.requests().length, 1);
  assert.equal(fx.queueEntries().length, 0);
  assert.equal(fx.goTyped(), 0);

  const again = await submitOn(fx, f2, "key-boundary-1");
  assert.equal(again.value.id, first.value.id, "same key returns the original request id");
  assert.equal(again.replayed, true);
  assert.equal(again.value.state, "pending_approval");
  assert.equal(f2.store.requests().length, 1, "still one record");
});

test("[w114e39fb-t2] 3.1 boundary 2 (record approved) and 3.2 row B: crash after the approved write leaves pending with relay_stopped", async () => {
  const fx = mkFx();
  let stopped = false;
  const real = fx.restart();
  const wrapped: AgentStore = {
    ...real.store,
    updateRequest(head) {
      const r = real.store.updateRequest(head);
      if (r.ok && head.phase === "approved" && !stopped) {
        stopped = true;
        throw new Error("crash after approved record write");
      }
      return r;
    },
  };
  const obj = fx.restart({ store: wrapped });
  const accepted = await submitOn(fx, obj, "key-boundary-2");
  const rec = obj.store.request(accepted.value.id)!;
  const r = await obj.approval.approve(fx.owner, accepted.value.id, rec.rev, digestOf(fx, obj, accepted.value.id), OPTS);
  assert.equal(r.ok, false, "the simulated crash aborts approval");
  assert.equal(stopped, true);
  assert.equal(real.store.request(accepted.value.id)!.phase, "approved", "the approved record is on disk");
  assert.equal(fx.queueEntries().length, 0, "nothing was queued before the crash");
  const planned = real.store.request(accepted.value.id)!.approval!.assignment;
  assert.equal(existsSync(join(fx.proj, ".herdr-team", "briefs", `w${planned}.md`)), false,
    "the brief of the planned assignment was not written before the crash");

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  const after = f2.store.request(accepted.value.id)!;
  assert.equal(after.phase, "pending");
  assert.equal(after.approval, null);
  assert.equal(rr.pending, 1);
  assert.equal(fx.queueEntries().length, 0);
  assert.equal(fx.goTyped(), 0);
  assert.equal(auditHas(f2.store, "dispatch_refused", { request: accepted.value.id, reason: "relay_stopped" }), true);
});

test("[w114e39fb-t2] 3.1 boundary 3 (brief blob, file, brief event): crash after the brief event leaves pending on recovery, no queue entry", async () => {
  const fx = mkFx();
  const real = fx.restart();
  let tripped = false;
  const work: WorkStore = {
    ...real.work,
    append(session, event) {
      const r = real.work.append(session, event);
      if (r === "ok" && event.t === "brief" && !tripped) {
        tripped = true;
        throw new Error("crash after brief event");
      }
      return r;
    },
  };
  const store: AgentStore = {
    ...real.store,
    updateRequest(head) {
      if (tripped && head.phase === "pending") throw new Error("crash before pending write");
      return real.store.updateRequest(head);
    },
  };
  const obj = fx.restart({ store, work });
  const accepted = await submitOn(fx, obj, "key-boundary-3");
  const rec = obj.store.request(accepted.value.id)!;
  const r = await obj.approval.approve(fx.owner, accepted.value.id, rec.rev, digestOf(fx, obj, accepted.value.id), OPTS);
  assert.equal(r.ok, false, "the simulated crash stops approval after the brief event");
  assert.equal(tripped, true);
  const stored = real.store.request(accepted.value.id)!;
  assert.equal(stored.phase, "approved");
  const assignment = stored.approval!.assignment;
  const briefPath = join(fx.proj, ".herdr-team", "briefs", `w${assignment}.md`);
  assert.equal(existsSync(briefPath), true, "brief file was written before the crash");
  const sha = real.work.briefSha("shop", assignment);
  assert.notEqual(sha, undefined, "brief event was written");
  assert.equal(existsSync(join(fx.workDir, "shop", "blobs", sha!)), true, "brief blob was written before the crash");
  assert.equal(fx.queueEntries().length, 0, "queue add never happened");

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(accepted.value.id)!.phase, "pending");
  assert.equal(rr.pending, 1);
  assert.equal(fx.queueEntries().length, 0);
  assert.equal(fx.goTyped(), 0);
});

test("[w114e39fb-t2] 3.1 boundary 4 (queue add) and 3.2 row A: one entry, delivered once after recovery; gate rechecks and refuses a revoked grant", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-4");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.entryOf(a.assignment).sentAt, undefined);

  const f2 = fx.restart();
  const rr = f2.approval.recover();
  assert.equal(rr.closed + rr.held + rr.pending + rr.dropped, 0);
  assert.equal(f2.store.request(a.id)!.phase, "approved", "row A: go on");
  f2.approval.tick();
  await f2.queue.tick();
  await f2.queue.tick();
  f2.queue.close();
  assert.equal(f2.store.request(a.id)!.phase, "dispatched");
  assert.equal(f2.store.request(a.id)!.delivery, "typed");
  assert.equal(fx.goTyped(), 1, "gate passed and the lead was typed exactly once");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.notEqual(fx.entryOf(a.assignment).sentAt, undefined);

  // Row A's gate checks everything again: a revoked integration is refused before a prompt.
  const fx2 = mkFx();
  const b = await approvedOn(fx2, fx2, "key-boundary-4-revoked");
  fx2.revoke();
  const g2 = fx2.restart();
  g2.approval.recover();
  g2.approval.tick();
  await g2.queue.tick();
  g2.queue.close();
  const after = g2.store.request(b.id)!;
  assert.equal(after.phase, "closed");
  assert.equal(after.outcome, "expired");
  assert.equal(fx2.entryOf(b.assignment).dropped, true);
  assert.equal(fx2.goTyped(), 0, "the gate rechecked the revoked grant before typing");
  assert.equal(fx2.requestEntries(b.assignment).length, 1);
});

test("[w114e39fb-t2] 3.1 boundary 5 (record dispatching) and 3.2 row C2: held, entry marked sent, never typed", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-5");
  const committed = fx.approval.gate.commit("shop", a.entry);
  assert.deepEqual(committed, { ok: true });
  assert.equal(fx.store.request(a.id)!.phase, "dispatching");
  assert.equal(fx.entryOf(a.assignment).sentAt, undefined);

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  const after = f2.store.request(a.id)!;
  assert.equal(after.phase, "held", "A7/A36: dispatching with an open entry is held");
  assert.equal(rr.held, 1);
  const entry = fx.entryOf(a.assignment);
  assert.notEqual(entry.sentAt, undefined, "A36: the entry is marked sent, not dropped");
  assert.notEqual(entry.dropped, true);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0);
});

test("[w114e39fb-t2] 3.1 boundary 6 (queue sent) and 3.2 row D: dispatched unconfirmed, never resent", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-6");
  assert.deepEqual(fx.approval.gate.commit("shop", a.entry), { ok: true });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: a.assignment, ts: fx.clock }), "ok");

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  const after = f2.store.request(a.id)!;
  assert.equal(after.phase, "dispatched");
  assert.equal(after.delivery, "unconfirmed");
  assert.equal(rr.held + rr.dropped + rr.closed, 0);
  assert.notEqual(fx.entryOf(a.assignment).sentAt, undefined);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0, "row D: never resent");
});

test("[w114e39fb-t2] 3.1 boundary 7 (prompt) and 3.2 row D: typed once before the crash, never typed again after recovery", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-7");
  const crashGate: OutsideGate = {
    ...fx.approval.gate,
    outcome() { throw new Error("crash after prompt, before outcome record write"); },
  };
  // Same real approval (already holding dispatching/inFlight), with the gate outcome suppressed to simulate the crash.
  const queue = createWorkerQueue({
    dir: fx.qdir, now: () => fx.clock, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: () => {}, uid: UID, briefCheck: ownerBriefCheck(fx.work, UID), gate: crashGate, hub: {
      sessions: () => [{ name: "shop", state: "running" }],
      tree: () => fx.tree,
      screen: async () => "──────────\n\n──────────",
      prompt: async (session, paneId, _i, _g, text, opts) => {
        fx.promptCalls.push({ session, pane: paneId, text });
        if (opts?.paused?.() === true) throw new Error("busy");
        fx.typed.push({ session, pane: paneId, text });
      },
    },
  });
  await queue.tick();
  queue.close();
  assert.equal(fx.goTyped(), 1, "the prompt typed once before the crash");
  assert.equal(fx.store.request(a.id)!.phase, "dispatching", "the crash prevented the outcome record write");
  assert.notEqual(fx.entryOf(a.assignment).sentAt, undefined);

  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  const after = f2.store.request(a.id)!;
  assert.equal(after.phase, "dispatched");
  assert.equal(after.delivery, "unconfirmed");
  assert.equal(fx.goTyped(), 1, "row D: the lead was not typed to a second time");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
});

test("[w114e39fb-t2] 3.1 boundary 8a (record dispatched): typed once, fresh recover and tick keep it typed, no second prompt", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-8a");
  await fx.queue.tick();
  fx.queue.close();
  assert.equal(fx.store.request(a.id)!.phase, "dispatched");
  assert.equal(fx.store.request(a.id)!.delivery, "typed");
  assert.equal(fx.goTyped(), 1);

  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.phase, "dispatched");
  assert.equal(f2.store.request(a.id)!.delivery, "typed");
  assert.equal(fx.goTyped(), 1, "never typed twice");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
});

test("[w114e39fb-t2] 3.1 boundary 8b (queue unsent + record approved): fresh tick retries once and delivers once", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-8b");
  let calls = 0;
  fx.setPromptHandler(async (call) => {
    if (call.text.startsWith("Stop ")) { fx.typed.push({ session: call.session, pane: call.pane, text: call.text }); return; }
    calls += 1;
    if (calls === 1) throw new Error("busy"); // UNSENT_CODES: nothing typed
    fx.typed.push({ session: call.session, pane: call.pane, text: call.text });
  });
  await fx.queue.tick();
  fx.queue.close();
  assert.equal(calls, 1);
  assert.equal(fx.store.request(a.id)!.phase, "approved", "unsent returned the record to approved");
  assert.equal(fx.entryOf(a.assignment).sentAt, undefined, "the entry is open again");
  assert.equal(fx.goTyped(), 0);

  // First call in the fresh queue is the real prompt and types.
  fx.resetPrompt();
  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.phase, "dispatched");
  assert.equal(f2.store.request(a.id)!.delivery, "typed");
  assert.equal(fx.goTyped(), 1, "delivered once, not twice");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.notEqual(fx.entryOf(a.assignment).sentAt, undefined);
});

test("[w114e39fb-t2] 3.1 boundary 8c (unsent line before the record write; old row C): fresh recovery holds it and marks the entry sent, nothing typed", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-8c");
  const crashGate: OutsideGate = {
    ...fx.approval.gate,
    outcome() { throw new Error("crash after the queue unsent line, before the record write"); },
  };
  const queue = createWorkerQueue({
    dir: fx.qdir, now: () => fx.clock, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: () => {}, uid: UID, briefCheck: ownerBriefCheck(fx.work, UID), gate: crashGate, hub: {
      sessions: () => [{ name: "shop", state: "running" }],
      tree: () => fx.tree,
      screen: async () => "──────────\n\n──────────",
      prompt: async (session, paneId, _i, _g, text) => {
        fx.promptCalls.push({ session, pane: paneId, text });
        throw new Error("busy"); // nothing was typed: the queue gets a real unsent line
      },
    },
  });
  await queue.tick();
  queue.close();
  assert.equal(fx.promptCalls.length, 1);
  assert.equal(fx.store.request(a.id)!.phase, "dispatching", "the crash prevented the unsent outcome record write");
  assert.equal(fx.entryOf(a.assignment).sentAt, undefined, "the queue entry is open again after the real unsent line");
  assert.equal(fx.entryOf(a.assignment).dropped, undefined);
  assert.equal(fx.goTyped(), 0, "nothing was typed");

  const f2 = fx.restart();
  const rr = await freshRecoverAndTick(f2);
  const after = f2.store.request(a.id)!;
  assert.equal(after.phase, "held", "A7/A36: dispatching with an open entry is always held, old row C is gone");
  assert.equal(rr.held, 1);
  assert.equal(rr.dropped, 0);
  const entry = fx.entryOf(a.assignment);
  assert.notEqual(entry.sentAt, undefined, "A36: the entry is marked sent, not dropped");
  assert.equal(entry.dropped, undefined);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0, "recovery did not type either");
});

test("[w114e39fb-t2] 3.1 boundary 9 (release in the record): release is absent or present atomically, one record file", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-boundary-9");
  await fx.queue.tick();
  fx.queue.close();
  const delivered = fx.store.request(a.id)!;
  const closed = settle(delivered, { state: "done", recorded: true }, fx.clock);
  assert.ok(closed !== undefined);
  assert.equal(fx.store.updateRequest(closed).ok, true);
  assert.equal(fx.store.request(a.id)!.outcome, "completed");
  assert.deepEqual(fx.store.request(a.id)!.releases, []);

  // Crash before the release write: fresh objects see no release and recover/tick do not invent one.
  const f0 = fx.restart();
  await freshRecoverAndTick(f0);
  assert.deepEqual(f0.store.request(a.id)!.releases, []);
  assert.equal(f0.store.request(a.id)!.outcome, "completed");
  assert.equal(fx.goTyped(), 1);

  // Stop right after the release write: fresh objects see the whole release and keep it through recover/tick.
  const release = releaseOf(a.assignment);
  const withRelease: StoredRequestRecord = { ...f0.store.request(a.id)!, rev: f0.store.request(a.id)!.rev + 1, releases: [release] };
  assert.equal(f0.store.updateRequest(withRelease).ok, true);
  const f1 = fx.restart();
  await freshRecoverAndTick(f1);
  const after = f1.store.request(a.id)!;
  assert.deepEqual(after.releases, [release]);
  assert.equal(after.outcome, "completed");
  const requestFiles = readdirSync(join(fx.data, "agent-api", "requests")).filter((n) => n.endsWith(".json"));
  assert.deepEqual(requestFiles, [`${a.id}.json`], "one record file");
  assert.deepEqual(fx.entryOf(a.assignment).sentAt !== undefined, true);
  assert.equal(fx.goTyped(), 1);
});

test("[w114e39fb-t2] 3.1 boundary 10 (tombstone, unlink): with both on disk the record wins, recover and tick leave it intact", async () => {
  const fx = mkFx();
  const key = "key-boundary-10";
  const accepted = await submitOn(fx, fx, key);
  const rec = fx.store.request(accepted.value.id)!;
  const rejected = await fx.approval.reject(fx.owner, accepted.value.id, rec.rev);
  assert.equal(rejected.ok, true);
  assert.equal(fx.store.request(accepted.value.id)!.phase, "closed");

  const requestsDir = join(fx.data, "agent-api", "requests");
  const requestFile = join(requestsDir, `${accepted.value.id}.json`);
  const tombFile = join(fx.data, "agent-api", "tombs", `${IID}.jsonl`);
  assert.equal(existsSync(requestFile), true);
  chmodSync(requestsDir, 0o500); // unlink fails after the tombstone line has been fsynced
  let tombResult;
  try {
    tombResult = fx.store.tombstoneRequest(accepted.value.id, fx.clock);
  } finally {
    chmodSync(requestsDir, 0o700);
  }
  assert.deepEqual(tombResult, { ok: false, reason: "write_failed" }, "the unlink failed after the tombstone write");
  assert.equal(existsSync(tombFile), true, "the tombstone line is on disk");
  assert.equal(existsSync(requestFile), true, "the record file is still on disk too");

  const f2 = fx.restart();
  assert.equal(f2.store.offReason(), undefined);
  assert.equal(f2.store.request(accepted.value.id)?.phase, "closed", "record wins on load");
  const keyHash = sha256(key);
  assert.equal(f2.store.tombstone(IID, SID, keyHash, fx.clock), undefined, "record wins over the tombstone lookup");
  const rr = await freshRecoverAndTick(f2);
  assert.equal(rr.held + rr.closed + rr.pending, 0);
  assert.equal(f2.store.request(accepted.value.id)?.phase, "closed");
  assert.equal(f2.store.tombstone(IID, SID, keyHash, fx.clock), undefined, "still the record after recover and tick");
  assert.equal(fx.queueEntries().length, 0);
  assert.equal(fx.goTyped(), 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Every row of 3.2 with A7/A36 (C removed; C2 marks held entry sent)
// ---------------------------------------------------------------------------------------------------------------

test("[w114e39fb-t2] 3.2 row B2: approved with incomplete or unreadable history is held; once readable the held request drops the open entry", async () => {
  for (const damage of ["damaged", "unreadable"] as const) {
    const fx = mkFx();
    const a = await approvedOn(fx, fx, `key-row-b2-${damage}`);
    const qpath = join(fx.qdir, "shop.jsonl");
    assert.equal(existsSync(qpath), true);
    if (damage === "damaged") writeFileSync(qpath, "not a queue line\n");
    else chmodSync(qpath, 0o000);
    try {
      const f2 = fx.restart();
      const rr = f2.approval.recover();
      f2.approval.tick();
      await f2.queue.tick();
      f2.queue.close();
      const after = f2.store.request(a.id)!;
      assert.equal(after.phase, "held", damage);
      assert.equal(rr.held, 1, damage);
      assert.equal(auditHas(f2.store, "request_held", { request: a.id, reason: "history_unreadable" }), true, damage);
      assert.equal(fx.goTyped(), 0, damage);
    } finally {
      if (damage === "unreadable") chmodSync(qpath, 0o600);
    }
    if (damage === "unreadable") {
      const f3 = fx.restart();
      const rr3 = await freshRecoverAndTick(f3);
      assert.equal(f3.store.request(a.id)!.phase, "held", "still held once the queue is readable again");
      assert.equal(rr3.dropped, 1, "the open entry is dropped");
      assert.equal(fx.entryOf(a.assignment).dropped, true);
      assert.equal(fx.requestEntries(a.assignment).length, 1);
      assert.equal(fx.goTyped(), 0, "nothing typed after the queue is readable again");
    }
  }
});

test("[w114e39fb-t2] 3.2 row E: dispatching or dispatched with no entry is held (no_entry)", async () => {
  // dispatching with no open entry: the entry was dropped before the crash
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-row-e-dispatching");
  assert.deepEqual(fx.approval.gate.commit("shop", a.entry), { ok: true });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "drop", id: a.assignment, ts: fx.clock }), "ok");
  const f2 = fx.restart();
  const r2 = await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.phase, "held");
  assert.equal(r2.held, 1);
  assert.equal(auditHas(f2.store, "request_held", { request: a.id, reason: "no_entry" }), true);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0);

  // dispatched with no queue entry at all: the live log is gone
  const fx3 = mkFx();
  const b = await approvedOn(fx3, fx3, "key-row-e-dispatched");
  await fx3.queue.tick();
  fx3.queue.close();
  assert.equal(fx3.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx3.goTyped(), 1);
  unlinkSync(join(fx3.qdir, "shop.jsonl"));
  const f4 = fx3.restart();
  const r4 = await freshRecoverAndTick(f4);
  assert.equal(f4.store.request(b.id)!.phase, "held");
  assert.equal(r4.held, 1);
  assert.equal(auditHas(f4.store, "request_held", { request: b.id, reason: "no_entry" }), true);
  assert.equal(fx3.queueEntries().length, 0);
  assert.equal(fx3.goTyped(), 1, "no new prompt after the entry disappeared");
});

test("[w114e39fb-t2] 3.2 row F: closed or pending with an open entry drops the entry", async () => {
  for (const target of ["closed", "pending"] as const) {
    const fx = mkFx();
    const a = await approvedOn(fx, fx, `key-row-f-${target}`);
    const rec = fx.store.request(a.id)!;
    const head: StoredRequestRecord = target === "closed"
      ? {
        ...rec, rev: rec.rev + 1, phase: "closed", outcome: "cancelled", closedAt: fx.clock,
        cancel: { at: fx.clock, by: "client", effect: "dequeued", stopped: "confirmed" },
      }
      : {
        ...rec, rev: rec.rev + 1, phase: "pending", outcome: null, closedAt: null, approval: null,
        dispatchAt: null, delivery: null, cancel: null, expiresAt: fx.clock + 72 * HOUR,
      };
    assert.equal(fx.store.updateRequest(head).ok, true, target);
    assert.equal(fx.entryOf(a.assignment).dropped, undefined, target);

    const f2 = fx.restart();
    const rr = await freshRecoverAndTick(f2);
    assert.equal(rr.dropped, 1, target);
    assert.equal(fx.entryOf(a.assignment).dropped, true, `${target}: open entry dropped`);
    assert.equal(fx.requestEntries(a.assignment).length, 1, target);
    assert.equal(fx.goTyped(), 0, target);
  }
});

test("[w114e39fb-t2] 3.2 row G: open outside entry with no record is dropped and audited as outside_orphan", async () => {
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-row-g");
  const requestFile = join(fx.data, "agent-api", "requests", `${a.id}.json`);
  assert.equal(existsSync(requestFile), true);
  unlinkSync(requestFile); // the record is gone, the outside entry remains

  const f2 = fx.restart();
  assert.equal(f2.store.request(a.id), undefined);
  const rr = await freshRecoverAndTick(f2);
  assert.equal(rr.dropped, 1);
  assert.equal(fx.entryOf(a.assignment).dropped, true);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(auditHas(f2.store, "outside_orphan", { assignment: a.assignment, request: a.id, reason: "no_record" }), true);
  assert.equal(fx.goTyped(), 0);
});

// ---------------------------------------------------------------------------------------------------------------
// 3.3 concurrency
// ---------------------------------------------------------------------------------------------------------------

test("[w114e39fb-t2] 3.3: 20 parallel submissions with one key give one record and one id", async () => {
  const fx = mkFx();
  const key = "key-parallel-submit";
  const results: ServiceResult<{ id: string; state: string }>[] = [];
  const rs = await Promise.all(Array.from({ length: 20 }, () => fx.service.submit(fx.caller, SID, key, body())));
  for (const r of rs) {
    if (!r.ok) throw new Error(`parallel submit failed: ${JSON.stringify(r)}`);
    results.push(r);
  }
  const ids = new Set(results.map((r) => (r.ok ? r.value.id : "")));
  assert.equal(ids.size, 1, "all 20 answers name the same request id");
  const [id] = [...ids];
  assert.equal(fx.store.requests().length, 1, "one request record");
  assert.equal(fx.store.request(id!)?.phase, "pending");
  assert.equal(fx.queueEntries().length, 0);
  assert.equal(fx.goTyped(), 0);
  const replayed = results.filter((r) => r.ok && r.replayed === true).length;
  assert.equal(replayed, 19, "the first creates, the other 19 are idempotent replays");
});

test("[w114e39fb-t2] 3.3: 20 parallel approvals give one approved record and one queue entry", async () => {
  const fx = mkFx();
  const accepted = await submitOn(fx, fx, "key-parallel-approve");
  const rec = fx.store.request(accepted.value.id)!;
  const digest = digestOf(fx, fx, accepted.value.id);
  const rs = await Promise.all(Array.from({ length: 20 }, () =>
    fx.approval.approve(fx.owner, accepted.value.id, rec.rev, digest, OPTS)));
  const okOnes = rs.filter((r) => r.ok);
  assert.equal(okOnes.length, 1, `exactly one approval wins: ${JSON.stringify(rs.filter((r) => r.ok))}`);
  const winner = okOnes[0]!;
  assert.ok(winner.ok);
  assert.ok(winner.value.assignment !== null);
  const assignment = winner.value.assignment!;
  assert.equal(fx.store.requests().length, 1);
  assert.equal(fx.store.request(accepted.value.id)!.phase, "approved");
  assert.equal(fx.store.request(accepted.value.id)!.approval?.assignment, assignment);
  assert.equal(fx.requestEntries(assignment).length, 1, "one queue entry");
  assert.equal(fx.queueEntries().length, 1, "the queue holds one entry");
  const work = fx.work.read("shop");
  assert.equal(work.ok, true);
  if (work.ok) assert.equal(work.fold.briefs.filter((b) => b.a === assignment).length, 1, "one brief event");
  assert.equal(fx.goTyped(), 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Actions during a delivery in progress, with the fake prompt held open
// ---------------------------------------------------------------------------------------------------------------

type Held = ReturnType<typeof deferred<void>>;
const heldGo = (fx: Fx, opts: { outcome: "typed" | "unsent"; start?: () => void } = { outcome: "unsent" }) => {
  const held: Held = deferred<void>();
  let releaseReady!: () => void;
  const atPrompt = new Promise<void>((res) => { releaseReady = res; });
  let heldCall: { text: string; opts?: { requireEmpty?: boolean; paused?: () => boolean } } | undefined;
  fx.setPromptHandler(async (call) => {
    if (call.text.startsWith("Stop ")) {
      fx.typed.push({ session: call.session, pane: call.pane, text: call.text });
      return;
    }
    heldCall = call;
    releaseReady();
    await held.promise;
    if (opts.outcome === "unsent" && call.opts?.paused?.() === true) throw new Error("busy");
    fx.typed.push({ session: call.session, pane: call.pane, text: call.text });
  });
  return {
    held,
    atPrompt,
    call: () => heldCall,
    release: () => held.resolve(),
    reset: () => fx.resetPrompt(),
  };
};

test("[w114e39fb-t2] revoke during a delivery in progress: a held prompt that cannot type ends expired; a typed prompt is never resent", async () => {
  // Unsent outcome (paused hook sees the revoked integration): voided, dropped, expired.
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-inflight-revoke-unsent");
  const h = heldGo(fx, { outcome: "unsent" });
  const running = fx.queue.tick();
  await h.atPrompt;
  assert.equal(fx.store.request(a.id)!.phase, "dispatching");
  fx.revoke(fx.store);
  const du = fx.approval.dropUnsent({ integration: IID });
  assert.deepEqual(du, { dropped: 0, pending: 0, expired: 0, failed: 0 }, "in-flight work is voided, the prompt outcome decides");
  assert.equal(fx.store.request(a.id)!.phase, "dispatching");
  assert.equal(h.call()?.opts?.paused?.(), true, "the paused hook refuses after revoke");
  h.release();
  await running;
  fx.queue.close();
  assert.equal(fx.store.request(a.id)!.phase, "closed");
  assert.equal(fx.store.request(a.id)!.outcome, "expired");
  assert.equal(fx.entryOf(a.assignment).dropped, true);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0, "nothing was typed");
  assert.equal(auditHas(fx.store, "request_closed", { request: a.id, state: "expired", reason: "integration_revoked" }), true);
  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.outcome, "expired");
  assert.equal(fx.goTyped(), 0);

  // Typed outcome (the text was already leaving when revoke arrived): dispatched typed, never resent.
  const fx2 = mkFx();
  const b = await approvedOn(fx2, fx2, "key-inflight-revoke-typed");
  const h2 = heldGo(fx2, { outcome: "typed" });
  const running2 = fx2.queue.tick();
  await h2.atPrompt;
  fx2.revoke(fx2.store);
  assert.deepEqual(fx2.approval.dropUnsent({ integration: IID }), { dropped: 0, pending: 0, expired: 0, failed: 0 });
  h2.release();
  await running2;
  fx2.queue.close();
  assert.equal(fx2.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx2.store.request(b.id)!.delivery, "typed");
  assert.equal(fx2.entryOf(b.assignment).dropped, undefined);
  assert.equal(fx2.requestEntries(b.assignment).length, 1);
  assert.equal(fx2.goTyped(), 1);
  const g2 = fx2.restart();
  await freshRecoverAndTick(g2);
  assert.equal(g2.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx2.goTyped(), 1, "never typed twice");
  assert.equal(fx2.requestEntries(b.assignment).length, 1);
});

test("[w114e39fb-t2] switch off during a delivery in progress: a held prompt that cannot type returns pending; a typed prompt is never resent", async () => {
  // Unsent outcome: voided, dropped, back to pending, and switching on again does not deliver it.
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-inflight-off-unsent");
  const h = heldGo(fx, { outcome: "unsent" });
  const running = fx.queue.tick();
  await h.atPrompt;
  assert.equal(fx.store.request(a.id)!.phase, "dispatching");
  fx.switchOff(fx.store);
  assert.deepEqual(fx.approval.dropUnsent("all"), { dropped: 0, pending: 0, expired: 0, failed: 0 });
  assert.equal(fx.store.request(a.id)!.phase, "dispatching");
  assert.equal(h.call()?.opts?.paused?.(), true, "the paused hook refuses while Integrations is off");
  h.release();
  await running;
  fx.queue.close();
  const after = fx.store.request(a.id)!;
  assert.equal(after.phase, "pending");
  assert.equal(after.approval, null);
  assert.equal(fx.entryOf(a.assignment).dropped, true);
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  assert.equal(fx.goTyped(), 0, "nothing was typed");
  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.phase, "pending");
  assert.equal(f2.store.request(a.id)!.approval, null);
  fx.switchOn(fx.store);
  const f3 = fx.restart();
  await freshRecoverAndTick(f3);
  assert.equal(f3.store.request(a.id)!.phase, "pending", "nothing unsent survives switching it on");
  assert.equal(fx.goTyped(), 0);

  // Typed outcome: the text already left before the switch-off was noticed; dispatched typed, never resent.
  const fx2 = mkFx();
  const b = await approvedOn(fx2, fx2, "key-inflight-off-typed");
  const h2 = heldGo(fx2, { outcome: "typed" });
  const running2 = fx2.queue.tick();
  await h2.atPrompt;
  fx2.switchOff(fx2.store);
  assert.deepEqual(fx2.approval.dropUnsent("all"), { dropped: 0, pending: 0, expired: 0, failed: 0 });
  h2.release();
  await running2;
  fx2.queue.close();
  assert.equal(fx2.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx2.store.request(b.id)!.delivery, "typed");
  assert.equal(fx2.entryOf(b.assignment).dropped, undefined);
  assert.equal(fx2.goTyped(), 1);
  const g2 = fx2.restart();
  await freshRecoverAndTick(g2);
  assert.equal(g2.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx2.goTyped(), 1);
  fx2.switchOn(fx2.store);
  const g3 = fx2.restart();
  await freshRecoverAndTick(g3);
  assert.equal(g3.store.request(b.id)!.phase, "dispatched");
  assert.equal(fx2.goTyped(), 1, "never typed twice");
});

test("[w114e39fb-t2] cancel during a delivery in progress: typed -> one Stop; unsent -> dequeued, both with a held prompt", async () => {
  // Typed outcome: the mark is saved first, the prompt types, then one Stop is typed; a second cancel adds nothing.
  const fx = mkFx();
  const a = await approvedOn(fx, fx, "key-inflight-cancel-typed");
  const h = heldGo(fx, { outcome: "typed" });
  const running = fx.queue.tick();
  await h.atPrompt;
  const cancel1 = fx.approval.cancelRunning({ caller: fx.caller, requestId: a.id, correlationId: "cid-cancel-1", now: fx.clock });
  const marked = fx.store.request(a.id)!;
  assert.equal(marked.cancel?.effect, "stop_not_delivered");
  assert.equal(marked.cancel?.stopped, "no");
  assert.equal(fx.approval.gate.stillAllowed(a.entry), false, "the cancel mark refuses the hook");
  const cancel2 = fx.approval.cancelRunning({ caller: fx.caller, requestId: a.id, correlationId: "cid-cancel-2", now: fx.clock });
  h.release();
  assert.deepEqual(await cancel2, { ok: true, status: 202 });
  assert.deepEqual(await cancel1, { ok: true, status: 202 });
  await running;
  fx.queue.close();
  const after = fx.store.request(a.id)!;
  assert.equal(after.phase, "dispatched");
  assert.equal(after.delivery, "typed");
  assert.equal(after.cancel?.effect, "stop_requested");
  assert.equal(after.cancel?.stopped, "no");
  assert.equal(fx.goTyped(), 1, "the GO was typed once");
  assert.equal(fx.stopTyped(), 1, "the Stop was typed at most once");
  assert.equal(fx.requestEntries(a.assignment).length, 1);
  const f2 = fx.restart();
  await freshRecoverAndTick(f2);
  assert.equal(f2.store.request(a.id)!.phase, "dispatched");
  assert.equal(fx.goTyped(), 1, "no second GO after recovery");
  assert.equal(fx.stopTyped(), 1, "no second Stop after recovery");

  // Unsent outcome: the prompt refused (paused), the cancel closes it as cancelled dequeued and drops the entry.
  const fx2 = mkFx();
  const b = await approvedOn(fx2, fx2, "key-inflight-cancel-unsent");
  const h2 = heldGo(fx2, { outcome: "unsent" });
  const running2 = fx2.queue.tick();
  await h2.atPrompt;
  const c = fx2.approval.cancelRunning({ caller: fx2.caller, requestId: b.id, correlationId: "cid-cancel-u", now: fx2.clock });
  assert.equal(fx2.store.request(b.id)!.cancel?.effect, "stop_not_delivered");
  h2.release();
  assert.deepEqual(await c, { ok: true, status: 200 });
  await running2;
  fx2.queue.close();
  const after2 = fx2.store.request(b.id)!;
  assert.equal(after2.phase, "closed");
  assert.equal(after2.outcome, "cancelled");
  assert.equal(after2.cancel?.effect, "dequeued");
  assert.equal(after2.cancel?.stopped, "confirmed");
  assert.equal(fx2.entryOf(b.assignment).dropped, true);
  assert.equal(fx2.requestEntries(b.assignment).length, 1);
  assert.equal(fx2.goTyped(), 0);
  assert.equal(fx2.stopTyped(), 0, "nothing was handed over, so no Stop");
  const g2 = fx2.restart();
  await freshRecoverAndTick(g2);
  assert.equal(g2.store.request(b.id)!.outcome, "cancelled");
  assert.equal(fx2.goTyped(), 0);
});
