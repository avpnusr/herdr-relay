// w114e39fb-b6b: approval, the dispatch gate, cancel and recovery (design 1.6, 3, 4, 9.1-9.3; A7-A14, A31, A34).
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { appendQueue, ensureQueueDir, queueDir, readQueue } from "../queuefile.ts";
import { paneGen } from "../hub.ts";
import { createWorkStore } from "../workstore.ts";
import { createWorkerQueue } from "../workerqueue.ts";
import { ownerBriefCheck } from "../workwrites.ts";
import { dirIdentity } from "./identity.ts";
import {
  INTEGRATIONS_FILE, createAgentStore, type AgentSession, type IntegrationsFile, type RequestContent,
  type RequestRecord, type StoredRequestRecord,
} from "./store.ts";
import { issueToken } from "./tokens.ts";
import { assignmentPayloadDigest } from "./service.ts";
import {
  APPROVAL_TTL_MS, approvalDigest, approvalRequestDigest, createApproval, type ApprovalOwner,
} from "./approval.ts";
import type { AgentCaller } from "./service.ts";
import type { PaneNode, SessionTree } from "../../shared/protocol.ts";
import type { QueueState } from "../../shared/queue.ts";
import { foldQueue } from "../../shared/queue.ts";

const UID = process.getuid?.() ?? 0;
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const LOGIN_FP = "a".repeat(64);
const SID = `ses_${"A".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const ALL_SCOPES = ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"] as const;
const roots: string[] = [];
after(() => {
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

/** Audit lines the real store refused; every test must leave this empty. */
const refusedAudits: string[] = [];
afterEach(() => { assert.deepEqual(refusedAudits.splice(0), [], "the store refused audit lines"); });

const recordFor = (name: string, dir: string) => ({
  v: 1, session: name, dir, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
  lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
  members: [{
    key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  }],
  former: [], history: [],
});
const putFile = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  writeFileSync(path, content);
  chmodSync(path, 0o600);
};
const content = (over: Partial<RequestContent> = {}): RequestContent => ({
  title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", priority: "normal", review: true,
  ...over,
});
const pane = (id: string, agentName: string | undefined, terminal: string, proj: string): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi",
  ...(agentName !== undefined ? { agentName } : {}),
  status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: proj, title: id,
});

const mkFx = () => {
  const root = realpathSync(tmpDir("w114-b6b-ap-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  const qdir = queueDir(home);
  mkdirSync(dirname(qdir), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local"), 0o700);
  chmodSync(join(home, ".local", "share"), 0o700);
  chmodSync(join(home, ".local", "share", "herdr-webui"), 0o700);
  assert.equal(ensureQueueDir(qdir), "ok");
  const teams = join(dirname(qdir), "teams");
  mkdirSync(teams, { recursive: true, mode: 0o700 });
  chmodSync(teams, 0o700);
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  chmodSync(proj, 0o700);
  chmodSync(join(proj, ".herdr-team"), 0o700);
  chmodSync(join(proj, ".herdr-team", "briefs"), 0o700);
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" } },
  }), { mode: 0o600 });
  chmodSync(join(proj, ".herdr-team", "state.json"), 0o600);
  putFile(join(teams, "shop", "record.json"), JSON.stringify(recordFor("shop", proj)));
  const herdrDir = join(root, "herdr", "shop");
  mkdirSync(herdrDir, { recursive: true, mode: 0o700 });
  chmodSync(join(root, "herdr"), 0o700);
  chmodSync(herdrDir, 0o700);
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
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  chmodSync(workDir, 0o700);
  const work = createWorkStore({ dir: workDir });
  const cfg = realpathSync(tmpDir("w114-b6b-cfg-"));
  const data = realpathSync(tmpDir("w114-b6b-data-"));
  chmodSync(cfg, 0o700);
  chmodSync(data, 0o700);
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
  const store = createAgentStore({ configDir: cfg, dataDir: data, now: () => clock });
  assert.equal(store.offReason(), undefined);
  const prompts: { session: string; pane: string; text: string }[] = [];
  const audits: { event: string; fields: Record<string, string | number | boolean> }[] = [];
  let nextAssignment = 0x0123abcd;
  let workFacts: ((session: AgentSession, assignment: string) => unknown) | undefined;
  let pausedSet: Set<string> | undefined = new Set();
  let listed: typeof host | undefined = host;
  const writeAudit: NonNullable<Parameters<typeof createApproval>[0]["audit"]> = (input) => {
    audits.push({ event: input.event, fields: { ...(input.fields as Record<string, string | number | boolean>) } });
    const w = store.appendAudit(input, input.at);
    if (!w.ok) refusedAudits.push(`${input.event}:${w.reason}:${Object.keys(input.fields ?? {}).join(",")}`);
  };
  const approval = createApproval({
    store, home, now: () => clock, loginFp: () => LOGIN_FP, uid: UID, work, workDir,
    tree: () => tree,
    prompt: async (session, pane, _instance, _gen, text) => { prompts.push({ session, pane, text }); },
    pausedSessions: () => pausedSet,
    promptLimiter: { takeLogin: () => true, takeGlobal: () => true },
    hasQueueCli: () => true,
    listed: () => listed ?? [],
    sessions: () => [{ name: "shop", state: "running" }],
    workFacts: (s, a) => workFacts?.(s, a) as never,
    audit: writeAudit,
    newAssignment: () => {
      nextAssignment += 1;
      return nextAssignment.toString(16).padStart(8, "0").slice(-8);
    },
  });
  const owner: ApprovalOwner = { kind: "owner", login: "a".repeat(8), fresh: true };
  const caller: AgentCaller = { kind: "client", integration: IID, credential: issued.credential.lookup, via: "rest" };
  const counter = (): number => (store.integrations() as unknown as { counter?: number } | undefined)?.counter ?? 0;
  const setIntegration = (mut: (f: IntegrationsFile) => IntegrationsFile): void => {
    const cur = store.integrations();
    assert.notEqual(cur, undefined);
    assert.equal(store.putIntegrations(mut(cur as IntegrationsFile), counter()).ok, true);
  };
  let seedN = 0;
  const seed = (over: Partial<RequestRecord> = {}, c: RequestContent = content()): StoredRequestRecord => {
    seedN += 1;
    const n = String(seedN).padStart(21, "0");
    const rec: RequestRecord = {
      v: 1, id: `req_R${n}`, rev: 1, integration: IID, sid: SID, createdAt: NOW, expiresAt: NOW + 72 * HOUR,
      closedAt: null, key: `${seedN.toString(16).padStart(64, "0")}`, payload: assignmentPayloadDigest(c),
      content: c, phase: "pending", outcome: null, approval: null, dispatchAt: null, delivery: null,
      cancel: null, releases: [], ...over,
    };
    assert.equal(store.createRequest(rec).ok, true);
    return rec as StoredRequestRecord;
  };
  const queue = (): QueueState => {
    const r = readQueue(qdir, "shop");
    assert.ok(r !== undefined && r.state === "ok");
    return r.q;
  };
  return {
    root, home, data, qdir, proj, workDir, work, store, approval, owner, caller, host, tree, prompts, audits, session, issued,
    get clock() { return clock; }, setClock: (t: number) => { clock = t; },
    setPaused: (v: Set<string> | undefined) => { pausedSet = v; },
    setListed: (v: typeof host | undefined) => { listed = v; },
    setWorkFacts: (fn: typeof workFacts) => { workFacts = fn; },
    setIntegration, seed, queue, counter,
    sent: (id: string) => assert.equal(appendQueue(qdir, "shop", { t: "sent", id, ts: clock }), "ok"),
    makeApproval: (over: Partial<Parameters<typeof createApproval>[0]> = {}) => createApproval({
      store, home, now: () => clock, loginFp: () => LOGIN_FP, uid: UID, work, workDir,
      tree: () => tree,
      prompt: async (s, p, _i, _g, text) => { prompts.push({ session: s, pane: p, text }); },
      pausedSessions: () => pausedSet,
      promptLimiter: { takeLogin: () => true, takeGlobal: () => true },
      hasQueueCli: () => true,
      listed: () => listed ?? [],
      sessions: () => [{ name: "shop", state: "running" }],
      workFacts: (s, a) => workFacts?.(s, a) as never,
      audit: writeAudit,
      newAssignment: () => {
        nextAssignment += 1;
        return nextAssignment.toString(16).padStart(8, "0").slice(-8);
      },
      ...over,
    }),
  };
};

const digestFor = (fx: ReturnType<typeof mkFx>, rec: StoredRequestRecord, integrationRev = 1, c = content()): string =>
  approvalRequestDigest(rec, c, integrationRev);

test("[w114e39fb-b6b] approve writes one approved record and one queue entry; two approvals of one rev: one wins", async () => {
  const fx = mkFx();
  const rec = fx.seed();
  const digest = digestFor(fx, rec);
  const opts = { review: true, reviewer: null, askBeforeClose: true };
  const [a, b] = await Promise.all([
    fx.approval.approve(fx.owner, rec.id, rec.rev, digest, opts),
    fx.approval.approve(fx.owner, rec.id, rec.rev, digest, opts),
  ]);
  const okOnes = [a, b].filter((x) => x.ok);
  assert.equal(okOnes.length, 1, JSON.stringify([a, b]));
  const winner = okOnes[0]!;
  assert.equal(winner.ok, true);
  const stored = fx.store.request(rec.id)!;
  assert.equal(stored.phase, "approved");
  assert.equal(stored.expiresAt, NOW + APPROVAL_TTL_MS);
  assert.equal(stored.approval?.assignment, winner.ok ? winner.value.assignment : "");
  assert.match(stored.approval?.digest ?? "", /^[0-9a-f]{64}$/);
  const q = fx.queue();
  const entries = q.entries.filter((e) => e.ext === rec.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.id, stored.approval?.assignment);
  assert.equal(entries[0]!.task, `w${entries[0]!.id}`);
  assert.equal(entries[0]!.owner, true);
  const loser = a.ok ? b : a;
  assert.equal(loser.ok, false);
  if (!loser.ok) assert.equal(loser.code, "changed");
  // stale rev also refused
  const again = await fx.approval.approve(fx.owner, rec.id, rec.rev, digest, opts);
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.code, "changed");
  // wrong digest refuses before any write
  const rec2 = fx.seed();
  const badDigest = await fx.approval.approve(fx.owner, rec2.id, rec2.rev, "0".repeat(64), opts);
  assert.equal(badDigest.ok, false);
  if (!badDigest.ok) assert.equal(badDigest.code, "changed");
  assert.equal(fx.store.request(rec2.id)!.phase, "pending");
  assert.equal(fx.queue().entries.filter((e) => e.ext === rec2.id).length, 0);
});

test("[w114e39fb-b6b] approve refuses near-full work log or blob folder; review mismatch; reject", async () => {
  const fx = mkFx();
  const rec = fx.seed();
  const opts = { review: true, reviewer: null, askBeforeClose: false };
  // blob folder over 75 %
  const bdir = join(fx.workDir, "shop", "blobs");
  mkdirSync(bdir, { recursive: true, mode: 0o700 });
  chmodSync(join(fx.workDir, "shop"), 0o700);
  chmodSync(bdir, 0o700);
  const sparse = join(bdir, "big");
  const fd = openSync(sparse, "w", 0o600);
  truncateSync(sparse, 400 * 1024 * 1024);
  closeSync(fd);
  const full = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), opts);
  assert.equal(full.ok, false);
  if (!full.ok) assert.equal(full.code, "full");
  assert.equal(fx.store.request(rec.id)!.phase, "pending");
  rmSync(sparse, { force: true });
  // work log near full (80 %) is refused too, before any record or queue write
  const nearWork = fx.makeApproval({
    work: {
      ...fx.work,
      read(session: string) {
        const r = fx.work.read(session);
        return r.ok ? { ...r, nearFull: true } : r;
      },
    },
  });
  const fullWork = await nearWork.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), opts);
  assert.equal(fullWork.ok, false);
  if (!fullWork.ok) assert.equal(fullWork.code, "full");
  assert.equal(fx.store.request(rec.id)!.phase, "pending");
  assert.equal(fx.queue().entries.filter((e) => e.ext === rec.id).length, 0);
  // owner choices must match the stored text (no edits in this release)
  const wrongReview = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), { ...opts, review: false });
  assert.equal(wrongReview.ok, false);
  if (!wrongReview.ok) assert.equal(wrongReview.code, "changed");
  assert.equal(fx.store.request(rec.id)!.phase, "pending");
  const rejected = await fx.approval.reject(fx.owner, rec.id, rec.rev);
  assert.equal(rejected.ok, true);
  assert.equal(fx.store.request(rec.id)!.phase, "closed");
  assert.equal(fx.store.request(rec.id)!.outcome, "rejected");
  assert.ok(fx.audits.some((a) => a.event === "request_closed" && a.fields.reason === "owner"));
});

test("[w114e39fb-b6b] gate commit checks all of 9.2; revocation before dispatch refuses and closes expired", async () => {
  const fx = mkFx();
  const rec = fx.seed();
  const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(r.ok, true);
  const assignment = r.ok ? r.value.assignment! : "";
  const entry = fx.queue().entries.find((e) => e.id === assignment)!;
  // A second approved request whose entry stays open until after revocation.
  const rec2 = fx.seed();
  const r2 = await fx.approval.approve(fx.owner, rec2.id, rec2.rev, digestFor(fx, rec2), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(r2.ok, true);
  const assignment2 = r2.ok ? r2.value.assignment! : "";
  const entry2 = fx.queue().entries.find((e) => e.id === assignment2)!;
  // not ready / no login fingerprint / paused: all refuse without a write
  const notReadyGate = fx.makeApproval({ ready: () => false }).gate;
  assert.deepEqual(notReadyGate.commit("shop", entry), { ok: false, refusal: "skip" });
  fx.setListed(undefined);
  assert.equal(fx.approval.gate.commit("shop", entry).ok, false);
  fx.setListed(fx.host);
  fx.setPaused(undefined);
  const pausedRes = fx.approval.gate.commit("shop", entry);
  assert.deepEqual(pausedRes, { ok: false, refusal: "wait" });
  fx.setPaused(new Set());
  // commit marks dispatching fsynced first
  assert.deepEqual(fx.approval.gate.commit("shop", entry), { ok: true });
  assert.equal(fx.store.request(rec.id)!.phase, "dispatching");
  // a second commit for the same entry cannot happen: record is no longer approved
  assert.deepEqual(fx.approval.gate.commit("shop", entry), { ok: false, refusal: "end" });
  // stillAllowed answers false once the integration is revoked
  assert.equal(fx.approval.gate.stillAllowed(entry), true);
  fx.setIntegration((f) => ({
    ...f,
    integrations: f.integrations.map((i) => ({ ...i, revokedAt: fx.clock })),
  }));
  assert.equal(fx.approval.gate.stillAllowed(entry), false);
  // an approved entry at the revoke: commit refuses end, then the tick's drop closes it expired
  assert.deepEqual(fx.approval.gate.commit("shop", entry2), { ok: false, refusal: "end" });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "drop", id: entry2.id, ts: fx.clock }), "ok");
  fx.approval.gate.dropped("shop", entry2, "end");
  const after = fx.store.request(rec2.id)!;
  assert.equal(after.phase, "closed");
  assert.equal(after.outcome, "expired");
  assert.ok(fx.audits.some((a) => a.event === "request_expired" && a.fields.reason === "integration_revoked"));
});

test("[w114e39fb-b6b] outcome typed and unsent; dispatched work facts; cancel queued and Stop after delivery", async () => {
  const fx = mkFx();
  const rec = fx.seed();
  const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), {
    review: true, reviewer: null, askBeforeClose: true,
  });
  assert.equal(r.ok, true);
  const assignment = r.ok ? r.value.assignment! : "";
  const entry = fx.queue().entries.find((e) => e.id === assignment)!;
  // ... unsent returns to approved (A10): commit accepted again
  assert.equal(fx.approval.gate.commit("shop", entry).ok, true);
  fx.approval.gate.outcome("shop", entry, "unsent");
  assert.equal(fx.store.request(rec.id)!.phase, "approved");
  assert.equal(fx.approval.gate.commit("shop", entry).ok, true);
  fx.approval.gate.outcome("shop", entry, "typed");
  assert.equal(fx.store.request(rec.id)!.phase, "dispatched");
  assert.equal(fx.store.request(rec.id)!.delivery, "typed");
  // cancel after delivery types the existing Stop text once and never writes a final cancel
  fx.sent(entry.id);
  const c1 = await fx.approval.cancelRunning({ caller: fx.caller, requestId: rec.id, correlationId: "c1", now: fx.clock });
  assert.deepEqual(c1, { ok: true, status: 202 });
  assert.equal(fx.prompts.length, 1);
  assert.match(fx.prompts[0]!.text, /^Stop w[0-9a-f]{8}, leave the files as they are, then run herdr-queue done w[0-9a-f]{8}$/);
  assert.equal(fx.store.request(rec.id)!.cancel?.effect, "stop_requested");
  // second cancel returns the same answer and types nothing again
  const c2 = await fx.approval.cancelRunning({ caller: fx.caller, requestId: rec.id, correlationId: "c2", now: fx.clock });
  assert.deepEqual(c2, { ok: true, status: 202 });
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.store.request(rec.id)!.cancel?.effect, "stop_requested");
});

test("[w114e39fb-b6b] cancel a queued approved request closes cancelled and drops the entry", async () => {
  const fx = mkFx();
  const rec = fx.seed();
  const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(r.ok, true);
  const assignment = r.ok ? r.value.assignment! : "";
  const entry = fx.queue().entries.find((e) => e.id === assignment)!;
  const c = await fx.approval.cancelRunning({ caller: fx.caller, requestId: rec.id, correlationId: "c1", now: fx.clock });
  assert.deepEqual(c, { ok: true, status: 200 });
  const after = fx.store.request(rec.id)!;
  assert.equal(after.phase, "closed");
  assert.equal(after.outcome, "cancelled");
  assert.equal(after.cancel?.effect, "dequeued");
  assert.equal(after.cancel?.stopped, "confirmed");
  assert.equal(fx.queue().entries.find((e) => e.id === entry.id)!.dropped, true);
});

test("[w114e39fb-b6b] Stop texts are limited to two a minute for all clients, never mode final", async () => {
  const fx = mkFx();
  const ids: { requestId: string; entryId: string }[] = [];
  for (let i = 0; i < 3; i++) {
    const rec = fx.seed();
    const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), {
      review: true, reviewer: null, askBeforeClose: false,
    });
    assert.equal(r.ok, true);
    const assignment = r.ok ? r.value.assignment! : "";
    const entry = fx.queue().entries.find((e) => e.id === assignment)!;
    assert.equal(fx.approval.gate.commit("shop", entry).ok, true);
    fx.approval.gate.outcome("shop", entry, "typed");
    fx.sent(entry.id);
    ids.push({ requestId: rec.id, entryId: entry.id });
  }
  const ans = [];
  for (const x of ids) {
    ans.push(await fx.approval.cancelRunning({ caller: fx.caller, requestId: x.requestId, correlationId: "c", now: fx.clock }));
  }
  assert.deepEqual(ans, [{ ok: true, status: 202 }, { ok: true, status: 202 }, { ok: true, status: 202 }]);
  assert.equal(fx.prompts.length, 2, "only two Stop texts typed in the minute");
  assert.equal(fx.store.request(ids[2]!.requestId)!.cancel?.effect, "stop_not_delivered");
  const lines = readFileSync(join(fx.qdir, "shop.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { t: string; final?: boolean });
  assert.equal(lines.some((l) => l.t === "cancel" && l.final === true), false);
});

test("[w114e39fb-b6b] recovery table 3.2: rows A-G, expiry, dropUnsent and settle in the tick", async () => {
  // row A approved + open entry: stays approved for the gate
  const fxa = mkFx();
  const ra = fxa.seed();
  const ap = await fxa.approval.approve(fxa.owner, ra.id, ra.rev, digestFor(fxa, ra), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(ap.ok, true);
  const rrA = fxa.approval.recover();
  assert.equal(fxa.store.request(ra.id)!.phase, "approved");
  assert.equal(rrA.settled + rrA.held + rrA.pending + rrA.closed, 0);

  // row B approved, no entry, complete history -> pending with relay_stopped audit
  const fxb = mkFx();
  const rb = fxb.seed({ phase: "approved", approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000001", closeApproval: false, reviewer: null } });
  const rrB = fxb.approval.recover();
  assert.equal(fxb.store.request(rb.id)!.phase, "pending");
  assert.equal(fxb.store.request(rb.id)!.approval, null);
  assert.equal(rrB.pending, 1);
  assert.ok(fxb.audits.some((a) => a.event === "dispatch_refused" && a.fields.reason === "relay_stopped"));

  // row B2 approved, history incomplete -> held
  const fxb2 = mkFx();
  writeFileSync(join(fxb2.qdir, "shop.jsonl"), "not a queue line\n", { mode: 0o600 });
  chmodSync(join(fxb2.qdir, "shop.jsonl"), 0o600);
  const rb2 = fxb2.seed({ phase: "approved", approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000009", closeApproval: false, reviewer: null } });
  fxb2.approval.recover();
  assert.equal(fxb2.store.request(rb2.id)!.phase, "held");

  // row C dispatching + open entry -> held (A7) and entry marked sent (A36)
  const fxc = mkFx();
  const rc = fxc.seed({ phase: "dispatching", dispatchAt: NOW, approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000002", closeApproval: false, reviewer: null } });
  // make a matching open outside entry by approving a second request then transplanting? create entry via queue add directly
  assert.equal(appendQueue(fxc.qdir, "shop", {
    t: "add", id: "aa000002", worker: "lead", brief: join(fxc.proj, ".herdr-team", "briefs", "waa000002.md"),
    task: "waa000002", dir: fxc.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: rc.id,
  } as never), "ok");
  const rrC = fxc.approval.recover();
  assert.equal(fxc.store.request(rc.id)!.phase, "held");
  assert.equal(rrC.held, 1);
  assert.equal(fxc.queue().entries.find((e) => e.id === "aa000002")!.sentAt, NOW);
  assert.notEqual(fxc.queue().entries.find((e) => e.id === "aa000002")!.dropped, true);

  // row D dispatching + sent wx -> dispatched unconfirmed, never requeued
  const fxd = mkFx();
  const rd = fxd.seed({ phase: "dispatching", dispatchAt: NOW, approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000003", closeApproval: false, reviewer: null } });
  assert.equal(appendQueue(fxd.qdir, "shop", {
    t: "add", id: "aa000003", worker: "lead", brief: join(fxd.proj, ".herdr-team", "briefs", "waa000003.md"),
    task: "waa000003", dir: fxd.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: rd.id,
  } as never), "ok");
  assert.equal(appendQueue(fxd.qdir, "shop", { t: "sent", id: "aa000003", ts: NOW }), "ok");
  fxd.approval.recover();
  assert.equal(fxd.store.request(rd.id)!.phase, "dispatched");
  assert.equal(fxd.store.request(rd.id)!.delivery, "unconfirmed");
  assert.equal(fxd.queue().entries.filter((e) => e.id === "aa000003").length, 1);

  // row E dispatching no entry -> held; row G orphan dropped and audited; row F closed open entry dropped
  const fxe = mkFx();
  const re = fxe.seed({ phase: "dispatching", dispatchAt: NOW, approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000004", closeApproval: false, reviewer: null } });
  [...Array(1)].forEach(() => void re);
  // write brief files so checkBrief/gate not needed for recover
  for (const id of ["aa000004", "aa000005", "aa000006"]) {
    putFile(join(fxe.proj, ".herdr-team", "briefs", `w${id}.md`), `# w${id}\n`);
  }
  assert.equal(appendQueue(fxe.qdir, "shop", {
    t: "add", id: "aa000005", worker: "lead", brief: join(fxe.proj, ".herdr-team", "briefs", "waa000005.md"),
    task: "waa000005", dir: fxe.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: "req_ZZZZZZZZZZZZZZZZZZZZZZ",
  } as never), "ok");
  const closed = fxe.seed({ phase: "closed", outcome: "completed", closedAt: NOW, approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000006", closeApproval: false, reviewer: null } });
  void closed;
  assert.equal(appendQueue(fxe.qdir, "shop", {
    t: "add", id: "aa000006", worker: "lead", brief: join(fxe.proj, ".herdr-team", "briefs", "waa000006.md"),
    task: "waa000006", dir: fxe.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: closed.id,
  } as never), "ok");
  fxe.approval.recover();
  assert.equal(fxe.store.request(re.id)!.phase, "held");
  assert.ok(fxe.audits.some((a) => a.event === "outside_orphan" && a.fields.assignment === "aa000005"));
  assert.equal(fxe.queue().entries.find((e) => e.id === "aa000005")!.dropped, true);
  assert.equal(fxe.queue().entries.find((e) => e.id === "aa000006")!.dropped, true);

  // expiry: pending at expiresAt and approved approval age
  const fxf = mkFx();
  const rp = fxf.seed({ expiresAt: NOW + 1 });
  fxf.setClock(NOW + 1);
  const rrF = fxf.approval.recover();
  assert.equal(fxf.store.request(rp.id)!.phase, "closed");
  assert.equal(fxf.store.request(rp.id)!.outcome, "expired");
  assert.equal(rrF.closed, 1);

  // dropUnsent: all (switch off) clears approval and returns pending; integration revoke closes expired
  const fxg = mkFx();
  const rg = fxg.seed();
  const g = await fxg.approval.approve(fxg.owner, rg.id, rg.rev, digestFor(fxg, rg), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(g.ok, true);
  const gAssign = g.ok ? g.value.assignment! : "";
  const du = fxg.approval.dropUnsent("all");
  assert.equal(du.pending, 1);
  assert.equal(fxg.store.request(rg.id)!.phase, "pending");
  assert.equal(fxg.store.request(rg.id)!.approval, null);
  assert.equal(fxg.queue().entries.find((e) => e.id === gAssign)!.dropped, true);
  const rgh = fxg.seed();
  const h = await fxg.approval.approve(fxg.owner, rgh.id, rgh.rev, digestFor(fxg, rgh), {
    review: true, reviewer: null, askBeforeClose: false,
  });
  assert.equal(h.ok, true);
  const hAssign = h.ok ? h.value.assignment! : "";
  const du2 = fxg.approval.dropUnsent({ integration: IID });
  assert.equal(du2.expired, 2);
  assert.equal(fxg.store.request(rg.id)!.outcome, "expired");
  assert.equal(fxg.store.request(rgh.id)!.outcome, "expired");
  assert.equal(fxg.queue().entries.find((e) => e.id === hAssign)!.dropped, true);

  // tick settle: completed work closes completed with request_closed (A31/A34)
  const fxt = mkFx();
  const rt = fxt.seed({
    phase: "dispatched", dispatchAt: NOW, delivery: "typed", approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000007", closeApproval: false, reviewer: null },
  });
  const t = fxt.makeApproval({
    workFacts: ((_s: AgentSession, a: string) => a === "aa000007" ? { state: "done", recorded: true } : undefined) as never,
  });
  const tr = t.tick();
  assert.equal(fxt.store.request(rt.id)!.phase, "closed");
  assert.equal(fxt.store.request(rt.id)!.outcome, "completed");
  assert.ok(fxt.audits.some((a) => a.event === "request_closed" && a.fields.request === rt.id));
  assert.ok(tr.closed >= 1);
  // A34 item10: a dispatched request of an ended session closes failed, audit reason session_ended
  const fxt2 = mkFx();
  const rt2 = fxt2.seed({
    phase: "dispatched", dispatchAt: NOW, delivery: "typed", approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000008", closeApproval: false, reviewer: null },
  });
  const ints = fxt2.store.integrations()!;
  fxt2.store.putIntegrations({
    ...ints,
    sessions: ints.sessions.map((s) => ({ ...s, endedAt: NOW })),
  }, fxt2.counter());
  const ended = fxt2.approval.tick();
  assert.deepEqual([ended.closed, ended.failed], [1, 0], "[w114e39fb-b10] closed as failed is not a failed write");
  assert.equal(fxt2.store.request(rt2.id)!.phase, "closed");
  assert.equal(fxt2.store.request(rt2.id)!.outcome, "failed");
  assert.ok(fxt2.audits.some((a) => a.event === "request_closed" && a.fields.request === rt2.id && a.fields.reason === "session_ended"));
});

test("[w114e39fb-b6b] owner buttons for held: It is running, Ask me again, Close", async () => {
  const fx = mkFx();
  const mkHeld = (assignment: string): StoredRequestRecord => fx.seed({
    phase: "held",
    approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment, closeApproval: false, reviewer: null },
  });
  const h1 = mkHeld("aa000101");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: "aa000101", worker: "lead", brief: join(fx.proj, ".herdr-team", "briefs", "waa000101.md"),
    task: "waa000101", dir: fx.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: h1.id,
  } as never), "ok");
  fx.sent("aa000101");
  const r1 = await fx.approval.resolve(fx.owner, h1.id, h1.rev, "running");
  assert.equal(r1.ok, true);
  assert.equal(fx.store.request(h1.id)!.phase, "dispatched");
  assert.equal(fx.store.request(h1.id)!.delivery, "typed");

  const h2 = mkHeld("aa000102");
  fx.setWorkFacts(() => ({})); // readable, nothing recorded
  const r2 = await fx.approval.resolve(fx.owner, h2.id, h2.rev, "again");
  assert.equal(r2.ok, true);
  assert.equal(fx.store.request(h2.id)!.phase, "pending");
  assert.equal(fx.store.request(h2.id)!.approval, null);

  const h3 = mkHeld("aa000103");
  const r3 = await fx.approval.resolve(fx.owner, h3.id, h3.rev, "close");
  assert.equal(r3.ok, true);
  assert.equal(fx.store.request(h3.id)!.phase, "closed");
  assert.equal(fx.store.request(h3.id)!.outcome, "failed");

});

// ---- w114e39fb-b6bf: review findings ----------------------------------------------------------

type Fx = ReturnType<typeof mkFx>;
const OPTS = { review: true, reviewer: null, askBeforeClose: false };

const approved = async (fx: Fx, approval = fx.approval) => {
  const rec = fx.seed();
  const r = await approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS);
  assert.equal(r.ok, true, JSON.stringify(r));
  const assignment = r.ok ? r.value.assignment! : "";
  const entry = fx.queue().entries.find((e) => e.id === assignment)!;
  return { rec, entry, id: rec.id };
};
const phase = (fx: Fx, id: string) => fx.store.request(id)!.phase;
const entryNow = (fx: Fx, id: string) => fx.queue().entries.find((e) => e.id === id)!;
/** What workState would say for the assignment, from the real queue fold. */
const factsFromQueue = (fx: Fx) => (_s: AgentSession, a: string) => {
  const x = fx.queue().assigns.find((y) => y.id === a);
  return x === undefined ? undefined : { state: x.dropped === true ? "cancelled" : x.sentAt !== undefined ? "delivered" : "queued" };
};
const switchOn = (fx: Fx, on: boolean): void => fx.setIntegration((f) => ({ ...f, on }));
const unconfirmed = async (fx: Fx) => {
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  fx.approval.gate.outcome("shop", a.entry, "unconfirmed");
  assert.equal(phase(fx, a.id), "dispatched");
  return a;
};
const press = (fx: Fx, id: string, how: "running" | "again" | "close") =>
  fx.approval.resolve(fx.owner, id, fx.store.request(id)!.rev, how);
/** Replaces the live queue log by a directory: unreadable until restored. */
const breakQueue = (fx: Fx): (() => void) => {
  const path = join(fx.qdir, "shop.jsonl");
  renameSync(path, `${path}.bak`);
  mkdirSync(path, { mode: 0o700 });
  assert.equal(readQueue(fx.qdir, "shop"), undefined);
  return () => { rmdirSync(path); renameSync(`${path}.bak`, path); };
};
const within = async <T>(p: Promise<T>, ms = 2000): Promise<T | "hangs"> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"hangs">((r) => { timer = setTimeout(() => r("hangs"), ms); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
};

test("[w114e39fb-b6bf] P1: the three buttons work for an unconfirmed delivery", async () => {
  for (const how of ["running", "again", "close"] as const) {
    const fx = mkFx();
    fx.setWorkFacts(() => ({})); // readable, nothing recorded
    const a = await unconfirmed(fx);
    const r = await press(fx, a.id, how);
    assert.equal(r.ok, true, `${how}: ${JSON.stringify(r)}`);
    const after = fx.store.request(a.id)!;
    assert.equal(after.phase, how === "running" ? "dispatched" : how === "again" ? "pending" : "closed", how);
    if (how === "running") assert.equal(after.delivery, "typed");
    if (how === "close") assert.equal(after.outcome, "failed");
  }
  // with recorded work the state is not needs_inspection: no buttons
  const fx = mkFx();
  const a = await unconfirmed(fx);
  fx.setWorkFacts(() => ({ state: "working", recorded: true }));
  const r = await press(fx, a.id, "again");
  assert.equal(r.ok, false);
  assert.equal(phase(fx, a.id), "dispatched");
});

test("[w114e39fb-b6bf] P1: 'It is running' survives the next tick after a crash mid-dispatch (A36)", async () => {
  const fx = mkFx();
  fx.setWorkFacts(factsFromQueue(fx));
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true); // crash: no sent line, no outcome
  const restarted = fx.makeApproval();
  restarted.recover();
  assert.equal(phase(fx, a.id), "held");
  const r = await restarted.resolve(fx.owner, a.id, fx.store.request(a.id)!.rev, "running");
  assert.equal(r.ok, true, JSON.stringify(r));
  restarted.tick();
  restarted.tick();
  assert.equal(phase(fx, a.id), "dispatched", "still running after the tick");
  assert.notEqual(entryNow(fx, a.entry.id).dropped, true);
  assert.notEqual(entryNow(fx, a.entry.id).sentAt, undefined, "never delivered again");
});

test("[w114e39fb-b6bf] P1: 'It is running' is refused when there is no assignment (A36)", async () => {
  const fx = mkFx();
  const rec = fx.seed({
    phase: "dispatching", dispatchAt: NOW,
    approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000201", closeApproval: false, reviewer: null },
  });
  fx.approval.recover();
  assert.equal(phase(fx, rec.id), "held");
  const r = await press(fx, rec.id, "running");
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(phase(fx, rec.id), "held");
});

test("[w114e39fb-b6bf] A36: the gate marks a left-over dispatching entry sent instead of having it dropped", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  const restarted = fx.makeApproval();
  assert.deepEqual(restarted.gate.commit("shop", a.entry), { ok: false, refusal: "skip" });
  assert.equal(phase(fx, a.id), "held");
  assert.notEqual(entryNow(fx, a.entry.id).sentAt, undefined);
});

test("[w114e39fb-b6bf] P1: switched off first, dropUnsent still drops; nothing unsent survives switching on", async () => {
  for (const by of ["dropUnsent", "tick"] as const) {
    const fx = mkFx();
    const a = await approved(fx);
    switchOn(fx, false);
    if (by === "dropUnsent") assert.equal(fx.approval.dropUnsent("all").pending, 1);
    else assert.equal(fx.approval.tick("shop").pending, 1);
    assert.equal(phase(fx, a.id), "pending", by);
    assert.equal(fx.store.request(a.id)!.approval, null);
    assert.equal(entryNow(fx, a.entry.id).dropped, true);
    switchOn(fx, true);
    assert.equal(fx.approval.gate.commit("shop", a.entry).ok, false);
    assert.equal(phase(fx, a.id), "pending");
  }
});

test("[w114e39fb-b6bf] P1: a prompt in flight at switch-off does not return to approved", async () => {
  // switched off, then the prompt hook refuses; and off + dropUnsent + on again before the outcome arrives
  for (const back of [false, true]) {
    const fx = mkFx();
    const a = await approved(fx);
    assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
    fx.sent(a.entry.id);
    switchOn(fx, false);
    fx.approval.dropUnsent("all");
    assert.equal(phase(fx, a.id), "dispatching", "the outcome is still open");
    if (back) switchOn(fx, true);
    assert.equal(appendQueue(fx.qdir, "shop", { t: "unsent", id: a.entry.id }), "ok");
    fx.approval.gate.outcome("shop", a.entry, "unsent");
    assert.equal(phase(fx, a.id), "pending", `back on: ${back}`);
    assert.equal(fx.store.request(a.id)!.approval, null);
    assert.equal(entryNow(fx, a.entry.id).dropped, true);
  }
  // revoked during the prompt: expired
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  fx.approval.dropUnsent({ integration: IID });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "unsent", id: a.entry.id }), "ok");
  fx.approval.gate.outcome("shop", a.entry, "unsent");
  assert.equal(fx.store.request(a.id)!.outcome, "expired");
  assert.equal(entryNow(fx, a.entry.id).dropped, true);
});

test("[w114e39fb-b6bf] P1: dropUnsent turns a left-over dispatching entry into held; an unreadable store is a failure", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  switchOn(fx, false);
  fx.makeApproval().dropUnsent("all");
  assert.equal(phase(fx, a.id), "held");
  assert.notEqual(entryNow(fx, a.entry.id).sentAt, undefined);
  const off = fx.makeApproval({ store: { ...fx.store, offReason: () => "corrupt" } });
  assert.equal(off.dropUnsent("all").failed, 1);
});

test("[w114e39fb-b6bf] P1: a damaged work log never drops queued entries", async () => {
  const fx = mkFx();
  const rec = fx.seed({
    phase: "closed", outcome: "completed", closedAt: NOW,
    approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000301", closeApproval: false, reviewer: null },
  });
  // the owner's rework of it: new id, the request's ext; its proof is in the work log
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: "aa000302", worker: "lead", brief: join(fx.proj, ".herdr-team", "briefs", "waa000302.md"),
    task: "waa000302", dir: fx.proj, by: "lead", ts: NOW, title: "T", owner: true, ext: rec.id,
  } as never), "ok");
  mkdirSync(join(fx.workDir, "shop", "log.jsonl"), { recursive: true, mode: 0o700 });
  assert.equal(fx.work.text("shop"), undefined);
  fx.approval.recover();
  fx.approval.tick("shop");
  assert.notEqual(entryNow(fx, "aa000302").dropped, true);
});

test("[w114e39fb-b6bf] P1: an ended session of the same name does not hide the live one", async () => {
  const fx = mkFx();
  fx.setIntegration((f) => ({
    ...f,
    sessions: [{ ...fx.session, sid: `ses_${"B".repeat(22)}`, dir: join(fx.root, "old"), endedAt: NOW }, ...f.sessions],
  }));
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
});

test("[w114e39fb-b6bf] one failed read never holds work (rev 6); at start an approved one is still held (B2)", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  const d = await unconfirmed(fx);
  fx.approval.gate.outcome("shop", d.entry, "typed");
  const restore = breakQueue(fx);
  fx.approval.tick("shop");
  assert.equal(phase(fx, a.id), "approved");
  assert.equal(phase(fx, d.id), "dispatched");
  fx.approval.recover();
  assert.equal(phase(fx, a.id), "held");
  assert.equal(phase(fx, d.id), "dispatched", "a failed read says nothing about dispatched work");
  restore();
});

test("[w114e39fb-b6bg] a damaged queue line never leaves dispatched work stuck: held (row E)", () => {
  for (const how of ["tick", "recover"] as const) {
    const fx = mkFx();
    writeFileSync(join(fx.qdir, "shop.jsonl"), "not a queue line\n", { mode: 0o600 });
    const rec = fx.seed({
      phase: "dispatched", dispatchAt: NOW, delivery: "typed",
      approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000401", closeApproval: false, reviewer: null },
    });
    fx.approval[how]("shop");
    assert.equal(phase(fx, rec.id), "held", how);
  }
});

/** The record file is damaged: the head stays in memory, the text is gone (A27). */
const loseText = (fx: Fx, id: string): void => {
  const path = join(fx.data, "agent-api", "requests", `${id}.json`);
  readFileSync(path); // must exist
  writeFileSync(path, "damaged\n");
  assert.equal(fx.store.requestContent(id), undefined);
};

test("[w114e39fb-b6bg] approved work whose text is lost is held, not stuck approved", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  loseText(fx, a.id);
  switchOn(fx, false);
  const u = fx.approval.dropUnsent("all");
  assert.deepEqual([u.failed, u.dropped, u.pending], [0, 1, 0]);
  assert.equal(phase(fx, a.id), "held");
  assert.equal(entryNow(fx, a.entry.id).dropped, true);

  // row B: approved and surely not queued
  const fx2 = mkFx();
  const rec = fx2.seed({
    phase: "approved",
    approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "aa000501", closeApproval: false, reviewer: null },
  });
  loseText(fx2, rec.id);
  const r = fx2.approval.recover();
  assert.deepEqual([r.held, r.pending, r.failed], [1, 0, 0]);
  assert.equal(phase(fx2, rec.id), "held");
});

test("[w114e39fb-b6bg] 'Ask me again' is busy while the work is unreadable; Close still works", async () => {
  const unreadable: (((s: AgentSession, a: string) => unknown))[] = [
    () => undefined, () => null, () => { throw new Error("unreadable"); },
  ];
  for (const facts of unreadable) {
    // unconfirmed delivery
    const fx = mkFx();
    const a = await unconfirmed(fx);
    fx.setWorkFacts(facts);
    const again = await press(fx, a.id, "again");
    assert.deepEqual(again, { ok: false, code: "busy", reason: "work" });
    assert.equal(phase(fx, a.id), "dispatched");
    assert.equal((await press(fx, a.id, "close")).ok, true);
    // held
    const fx2 = mkFx();
    const b = await approved(fx2);
    assert.equal(fx2.approval.gate.commit("shop", b.entry).ok, true);
    const restarted = fx2.makeApproval();
    restarted.recover();
    assert.equal(phase(fx2, b.id), "held");
    fx2.setWorkFacts(facts);
    const held = await restarted.resolve(fx2.owner, b.id, fx2.store.request(b.id)!.rev, "again");
    assert.deepEqual(held, { ok: false, code: "busy", reason: "work" });
    assert.equal((await restarted.resolve(fx2.owner, b.id, fx2.store.request(b.id)!.rev, "close")).ok, true);
  }
});

test("[w114e39fb-b6bg] a process that is not ready changes nothing while on; clean-up while off still runs", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true); // another process' prompt
  const second = fx.makeApproval({ ready: () => false });
  const rev = fx.store.request(a.id)!.rev;
  second.tick();
  second.recover();
  assert.equal(phase(fx, a.id), "dispatching");
  assert.equal(fx.store.request(a.id)!.rev, rev);
  assert.equal(entryNow(fx, a.entry.id).sentAt, undefined);

  const fx2 = mkFx();
  const b = await approved(fx2);
  switchOn(fx2, false);
  assert.equal(fx2.makeApproval({ ready: () => false }).tick().pending, 1);
  assert.equal(phase(fx2, b.id), "pending");
});

test("[w114e39fb-b6bf] recover leaves a prompt in flight alone (rev 7)", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  fx.approval.recover();
  assert.equal(phase(fx, a.id), "dispatching");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "unsent", id: a.entry.id }), "ok");
  fx.approval.gate.outcome("shop", a.entry, "unsent");
  fx.approval.recover();
  assert.equal(phase(fx, a.id), "approved");
});

const cancel = async (fx: Fx, id: string, approval = fx.approval) =>
  approval.cancelRunning({ caller: fx.caller, requestId: id, correlationId: "c1", now: fx.clock });

test("[w114e39fb-b6bf] cancel during a prompt: typed, then one Stop, also for two cancels; unsent, then dequeued", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  const c1 = cancel(fx, a.id);
  const c2 = cancel(fx, a.id);
  assert.equal(fx.approval.gate.stillAllowed(a.entry), false, "the mark refuses the hook");
  fx.approval.gate.outcome("shop", a.entry, "typed");
  assert.deepEqual(await within(c1), { ok: true, status: 202 });
  assert.deepEqual(await within(c2), { ok: true, status: 202 });
  assert.equal(fx.prompts.length, 1, "one Stop");
  assert.equal(fx.store.request(a.id)!.cancel?.effect, "stop_requested");

  const fx2 = mkFx();
  const b = await approved(fx2);
  assert.equal(fx2.approval.gate.commit("shop", b.entry).ok, true);
  fx2.sent(b.entry.id);
  const c = cancel(fx2, b.id);
  assert.equal(appendQueue(fx2.qdir, "shop", { t: "unsent", id: b.entry.id }), "ok");
  fx2.approval.gate.outcome("shop", b.entry, "unsent");
  assert.deepEqual(await within(c), { ok: true, status: 200 });
  assert.equal(fx2.store.request(b.id)!.cancel?.effect, "dequeued");
  assert.equal(entryNow(fx2, b.entry.id).dropped, true);
  assert.equal(fx2.prompts.length, 0);
});

test("[w114e39fb-b6bf] cancel during a prompt ends: no outcome, and a left-over with an unreadable queue", async () => {
  const fx = mkFx();
  const quick = fx.makeApproval({ cancelWaitMs: 30 });
  const a = await approved(fx, quick);
  assert.equal(quick.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  const r = await within(cancel(fx, a.id, quick));
  assert.notEqual(r, "hangs");
  assert.equal((r as { ok: boolean }).ok, false);
  assert.equal(fx.store.request(a.id)!.cancel?.effect, "stop_not_delivered", "the mark is saved");
  // the same record after a restart, queue unreadable: nothing is known, so nothing is closed
  const restarted = fx.makeApproval();
  const restore = breakQueue(fx);
  const u = await within(cancel(fx, a.id, restarted));
  restore();
  assert.notEqual(u, "hangs");
  assert.equal(phase(fx, a.id), "dispatching");
});

test("[w114e39fb-b6bf] a record write that fails in outcome does not leave a cancel waiting", async () => {
  const fx = mkFx();
  let broken = false;
  const flaky = fx.makeApproval({
    store: { ...fx.store, updateRequest: (h) => broken ? { ok: false, reason: "write_failed" } : fx.store.updateRequest(h) },
  });
  const a = await approved(fx, flaky);
  assert.equal(flaky.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  broken = true;
  flaky.gate.outcome("shop", a.entry, "typed");
  broken = false;
  assert.equal(phase(fx, a.id), "dispatching");
  assert.deepEqual(await within(cancel(fx, a.id, flaky)), { ok: true, status: 202 });
  assert.equal(fx.prompts.length, 1, "maybe typed: Stop");
});

test("[w114e39fb-b6bf] a client cancel on a held request leaves it held; 'Ask me again' is then refused (A36)", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  const restarted = fx.makeApproval();
  restarted.recover();
  assert.deepEqual(await cancel(fx, a.id, restarted), { ok: true, status: 202 });
  const held = fx.store.request(a.id)!;
  assert.equal(held.phase, "held");
  assert.deepEqual([held.cancel?.effect, held.cancel?.stopped], ["stop_not_delivered", "no"]);
  assert.deepEqual(await cancel(fx, a.id, restarted), { ok: true, status: 202 });
  assert.equal(fx.store.request(a.id)!.rev, held.rev, "the second cancel writes nothing");
  const again = await restarted.resolve(fx.owner, a.id, held.rev, "again");
  assert.equal(again.ok, false);
  const close = await restarted.resolve(fx.owner, a.id, held.rev, "close");
  assert.equal(close.ok, true);
  assert.equal(fx.store.request(a.id)!.cancel?.effect, "stop_not_delivered");
  assert.equal(fx.prompts.length, 0);
});

test("[w114e39fb-b6bf] open requests of an ended session expire and their entry is dropped (rev 8)", async () => {
  const fx = mkFx();
  const pending = fx.seed();
  const a = await approved(fx);
  fx.setIntegration((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s, endedAt: NOW })) }));
  fx.approval.tick("shop");
  for (const id of [pending.id, a.id]) assert.equal(fx.store.request(id)!.outcome, "expired");
  assert.equal(entryNow(fx, a.entry.id).dropped, true);
  assert.ok(fx.audits.some((x) => x.event === "request_expired" && x.fields.reason === "session_ended"));
});

test("[w114e39fb-b6bf] the audit lines of an expiry of approved work and of a rejection are stored (rev 9)", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  fx.setClock(NOW + APPROVAL_TTL_MS);
  fx.approval.tick("shop");
  assert.equal(fx.store.request(a.id)!.outcome, "expired");
  assert.equal(entryNow(fx, a.entry.id).dropped, true);
  const rec = fx.seed({ expiresAt: NOW + 2 * APPROVAL_TTL_MS });
  assert.equal((await fx.approval.reject(fx.owner, rec.id, rec.rev)).ok, true);
  const stored = fx.store.readAudit(fx.clock);
  assert.ok(stored.some((x) => x.event === "request_expired" && x.fields.request === a.id), "request_expired");
  assert.ok(stored.some((x) => x.event === "owner_denied" && x.fields.request === rec.id), "owner_denied");
});

test("[w114e39fb-b6bf] Approve says no to what the gate would refuse: grant, login change, no CLI (rev 10)", async () => {
  const cases: [string, (fx: Fx) => Partial<Parameters<typeof createApproval>[0]>][] = [
    ["grant removed", (fx) => {
      fx.setIntegration((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
      return {};
    }],
    ["paused after a login change", () => ({ loginFp: () => "b".repeat(64) })],
    ["not ready", () => ({ ready: () => false })],
    ["no queue CLI", () => ({ hasQueueCli: () => false })],
  ];
  for (const [name, set] of cases) {
    const fx = mkFx();
    const rec = fx.seed();
    const approval = fx.makeApproval(set(fx));
    const r = await approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS);
    assert.equal(r.ok, false, name);
    assert.equal(phase(fx, rec.id), "pending", name);
    assert.equal(readQueue(fx.qdir, "shop")?.state === "ok" && fx.queue().entries.length, 0, name);
  }
});

test("[w114e39fb-b6bf] at most five approved and unsent per session (rev 11)", async () => {
  const fx = mkFx();
  for (let i = 0; i < 5; i++) await approved(fx);
  const rec = fx.seed();
  const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS);
  assert.equal(r.ok, false, JSON.stringify(r));
  if (!r.ok) assert.equal(r.code, "full");
  assert.equal(phase(fx, rec.id), "pending");
});

test("[w114e39fb-b6bf] an entry in another session's queue is refused and never touches the approval (sec P2-5)", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.deepEqual(fx.approval.gate.commit("docs", a.entry), { ok: false, refusal: "end" });
  fx.approval.gate.dropped("docs", a.entry, "end");
  assert.equal(phase(fx, a.id), "approved");
  assert.deepEqual(fx.approval.gate.commit("shop", a.entry), { ok: true });
});

// ---- rev 14: the gate's rules one by one, and the paths that had no test ----------------------

test("[w114e39fb-b6bf] gate commit refuses each broken condition and writes no mark", async () => {
  const cases: [string, "end" | "wait" | "skip", (fx: Fx, a: Awaited<ReturnType<typeof approved>>) => {
    approval?: ReturnType<Fx["makeApproval"]>; entry?: typeof a.entry;
  }][] = [
    ["integration rev", "end", (fx) => {
      fx.setIntegration((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, rev: i.rev + 1 })) }));
      return {};
    }],
    ["brief changed", "end", (_fx, a) => { writeFileSync(a.entry.brief, "other text\n"); return {}; }],
    ["approval age", "end", (fx) => { fx.setClock(NOW + APPROVAL_TTL_MS); return {}; }],
    ["login fingerprint", "skip", (fx) => ({ approval: fx.makeApproval({ loginFp: () => "b".repeat(64) }) })],
    ["owner proof", "end", (fx) => ({ approval: fx.makeApproval({ work: { ...fx.work, isOwnerEntry: () => true } }) })],
    ["another id", "end", (_fx, a) => ({ entry: { ...a.entry, id: "0badc0de" } })],
    ["another task", "end", (_fx, a) => ({ entry: { ...a.entry, task: "w0badc0de" } })],
    ["not the lead", "wait", (fx) => ({
      approval: fx.makeApproval({ tree: () => ({ ...fx.tree, panes: {} }) }),
    })],
    ["no CLI", "wait", (fx) => ({ approval: fx.makeApproval({ hasQueueCli: () => false }) })],
  ];
  for (const [name, refusal, set] of cases) {
    const fx = mkFx();
    const a = await approved(fx);
    const over = set(fx, a);
    assert.deepEqual((over.approval ?? fx.approval).gate.commit("shop", over.entry ?? a.entry), { ok: false, refusal }, name);
    assert.equal(phase(fx, a.id), "approved", name);
  }
});

test("[w114e39fb-b6bf] a revoke or a removed grant while Approve awaits wins", async () => {
  for (const change of [{ revokedAt: NOW }, { grants: [] }]) {
    const fx = mkFx();
    const rec = fx.seed();
    const p = fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS);
    fx.setIntegration((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, ...change })) }));
    const r = await p;
    assert.equal(r.ok, false, JSON.stringify(change));
    assert.equal(phase(fx, rec.id), "pending");
    assert.equal(fx.queue().entries.length, 0);
  }
});

test("[w114e39fb-b6bf] dropped: wait and a changed brief go back to pending, expired closes", async () => {
  const run = async (set: (fx: Fx, a: Awaited<ReturnType<typeof approved>>) => void, refusal: "wait" | "end") => {
    const fx = mkFx();
    const a = await approved(fx);
    set(fx, a);
    assert.equal(fx.approval.gate.commit("shop", a.entry).ok, false);
    assert.equal(appendQueue(fx.qdir, "shop", { t: "drop", id: a.entry.id, ts: fx.clock }), "ok");
    fx.approval.gate.dropped("shop", a.entry, refusal);
    return fx.store.request(a.id)!;
  };
  assert.equal((await run((fx) => fx.setPaused(undefined), "wait")).phase, "pending");
  assert.equal((await run((_fx, a) => writeFileSync(a.entry.brief, "other\n"), "end")).phase, "pending");
  assert.equal((await run((fx) => fx.setClock(NOW + APPROVAL_TTL_MS), "end")).outcome, "expired");
});

test("[w114e39fb-b6bf] a create that fails after the commit goes back to pending", async () => {
  const fx = mkFx();
  for (let i = 0; i < 20; i++) {
    assert.equal(appendQueue(fx.qdir, "shop", {
      t: "add", id: (0xbb000000 + i).toString(16), worker: "lead",
      brief: join(fx.proj, ".herdr-team", "briefs", `w${i}.md`), task: `w${i}`, dir: fx.proj, by: "lead", ts: NOW,
      title: "Own", owner: true,
    } as never), "ok");
  }
  const rec = fx.seed();
  const r = await fx.approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS);
  assert.equal(r.ok, false, JSON.stringify(r));
  if (!r.ok) assert.equal(r.code, "full");
  assert.equal(phase(fx, rec.id), "pending");
  assert.equal(fx.store.request(rec.id)!.approval, null);
});

test("[w114e39fb-b6bf] dropUnsent for one session; reviewAllowed", async () => {
  const fx = mkFx();
  const pending = fx.seed();
  const a = await approved(fx);
  assert.equal(fx.approval.dropUnsent({ session: "docs" }).expired, 0);
  assert.equal(fx.approval.dropUnsent({ session: SID }).expired, 2);
  for (const id of [pending.id, a.id]) assert.equal(fx.store.request(id)!.outcome, "expired");
  assert.equal(entryNow(fx, a.entry.id).dropped, true);

  const fx2 = mkFx();
  const rec = fx2.seed();
  const r = await fx2.approval.approve(fx2.owner, rec.id, rec.rev, digestFor(fx2, rec), { ...OPTS, reviewer: "backend" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fx2.approval.reviewAllowed("shop", rec.id), true);
  assert.equal(fx2.approval.reviewAllowed("docs", rec.id), false);
  assert.equal(fx2.approval.reviewAllowed("shop", fx2.seed().id), false, "no reviewer named");
});

test("[w114e39fb-b6bf] the real gate inside the real queue service: typed, revoke, cancel during a prompt", async () => {
  const run = async (hook: (fx: Fx, a: Awaited<ReturnType<typeof approved>>) => { screen?: () => void; prompt?: () => void }) => {
    const fx = mkFx();
    const a = await approved(fx);
    const h = hook(fx, a);
    const typed: string[] = [];
    const q = createWorkerQueue({
      dir: fx.qdir, now: () => fx.clock, isContainer: () => false, pausedSessions: () => new Set<string>(),
      audit: () => {}, briefCheck: ownerBriefCheck(fx.work, UID), gate: fx.approval.gate,
      hub: {
        sessions: () => [{ name: "shop", state: "running" }],
        tree: () => fx.tree,
        screen: async () => { h.screen?.(); return "──────────\n\n──────────"; },
        prompt: async (_n, _p, _i, _g, text, opts) => {
          h.prompt?.();
          if (opts?.paused?.() === true) throw new Error("busy");
          typed.push(text);
        },
      },
    });
    await q.tick();
    q.close();
    return { fx, a, typed };
  };

  const ok = await run(() => ({}));
  assert.equal(ok.typed.length, 1);
  assert.equal(phase(ok.fx, ok.a.id), "dispatched");
  assert.equal(ok.fx.store.request(ok.a.id)!.delivery, "typed");

  const revoke = (fx: Fx) => fx.setIntegration((f) => ({
    ...f, integrations: f.integrations.map((i) => ({ ...i, revokedAt: NOW })),
  }));
  const early = await run((fx) => ({ screen: () => revoke(fx) }));
  assert.equal(early.typed.length, 0);
  assert.equal(early.fx.store.request(early.a.id)!.outcome, "expired");

  const late = await run((fx) => ({ prompt: () => revoke(fx) }));
  assert.equal(late.typed.length, 0, "the hook refused");
  late.fx.approval.tick("shop");
  assert.equal(phase(late.fx, late.a.id), "approved", "recovery row A leaves it to the gate");

  let answer: Promise<unknown> | undefined;
  const cancelled = await run((fx, a) => ({ prompt: () => { answer = cancel(fx, a.id); } }));
  assert.equal(cancelled.typed.length, 0, "the cancel mark refused the hook");
  assert.deepEqual(await within(answer!), { ok: true, status: 200 });
  assert.equal(cancelled.fx.store.request(cancelled.a.id)!.cancel?.effect, "dequeued");
});

// ---- w114e39fb-b8a: the owner's Stop (design 8.1, 4.3; lead answer) -----------------------------

const dispatched = async (fx: Fx, approval = fx.approval) => {
  const a = await approved(fx, approval);
  assert.equal(approval.gate.commit("shop", a.entry).ok, true);
  fx.sent(a.entry.id);
  approval.gate.outcome("shop", a.entry, "typed");
  assert.equal(phase(fx, a.id), "dispatched");
  return a;
};
const ownerStop = (fx: Fx, id: string, approval = fx.approval, owner = fx.owner) =>
  approval.ownerStop(owner, id, { correlationId: "b8a-owner-stop", now: fx.clock });

test("[w114e39fb-b8a] ownerStop saves an owner cancel mark fsynced before the Stop and uses the owner login", async () => {
  const fx = mkFx();
  const a = await dispatched(fx);
  const seen: { during?: StoredRequestRecord; unsaved?: boolean; disk?: Record<string, unknown> } = {};
  const workLogs: { event: string; code: string; login?: string }[] = [];
  const ap = fx.makeApproval({
    workAudit: (event, fields) => { workLogs.push({ event, code: String(fields.code), login: typeof fields.login === "string" ? fields.login : undefined }); },
    prompt: async (s, _p, _i, _g, text) => {
      fx.prompts.push({ session: s, pane: _p, text });
      seen.during = fx.store.request(a.id);
      seen.unsaved = fx.store.unsaved();
      seen.disk = JSON.parse(readFileSync(join(fx.data, "agent-api", "requests", `${a.id}.json`), "utf8")) as Record<string, unknown>;
    },
  });
  const owner = { kind: "owner" as const, login: "b".repeat(8), fresh: false };
  const r = await ap.ownerStop(owner, a.id, { correlationId: "cid-owner-stop", now: fx.clock });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (r.ok) assert.equal(r.value.status, 202);
  assert.equal(fx.prompts.length, 1, "one Stop typed");
  assert.equal(seen.during?.cancel?.by, "owner", "mark saved before typing");
  assert.equal(seen.during?.cancel?.effect, "stop_not_delivered");
  assert.equal(seen.unsaved, false, "the mark write was fsynced before the prompt");
  const diskCancel = (seen.disk as { cancel?: { by?: string; effect?: string } }).cancel;
  assert.equal(diskCancel?.by, "owner", "the saved file has the owner's mark");
  assert.ok(workLogs.some((l) => l.event === "work_write" && l.code === "ok" && l.login === owner.login), JSON.stringify(workLogs));
  assert.ok(!workLogs.some((l) => l.login === "client"));
  const after = fx.store.request(a.id)!;
  assert.equal(after.cancel?.by, "owner");
  assert.equal(after.cancel?.effect, "stop_requested");
  assert.equal(after.cancel?.stopped, "no");
  assert.equal(after.cancel?.stopAt, fx.clock);
  assert.ok(fx.audits.some((x) => x.event === "request_cancelled" && x.fields.reason === "stop_requested"));
  // the same assignment's Stop again: no second prompt
  const again = await ap.ownerStop(owner, a.id, { correlationId: "cid-owner-stop-2", now: fx.clock });
  assert.equal(again.ok, true);
  assert.equal(fx.prompts.length, 1);
});

test("[w114e39fb-b8a] ownerStop is not blocked by a client mark (stop_not_delivered) and does not count against the client's limiter", async () => {
  // existing client mark stop_not_delivered: the client's cancel could not type the Stop; the owner's can
  const fx2 = mkFx();
  const b = await dispatched(fx2);
  const rec = fx2.store.request(b.id)!;
  assert.equal(rec.cancel, null);
  const r1 = fx2.store.updateRequest({ ...rec, rev: rec.rev + 1, cancel: { at: NOW - 1000, by: "client", effect: "stop_not_delivered", stopped: "no" } });
  assert.equal(r1.ok, true);
  const before = fx2.prompts.length;
  const r = await ownerStop(fx2, b.id, fx2.approval, { kind: "owner", login: "c".repeat(8), fresh: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fx2.prompts.length, before + 1, "the owner Stop typed even though a client mark existed");
  const after = fx2.store.request(b.id)!;
  assert.equal(after.cancel?.by, "owner");
  assert.equal(after.cancel?.effect, "stop_requested");

  // client's global limiter exhausted (two Stop prompts in the same minute); owner's third still types
  const fx3 = mkFx();
  const logs: string[] = [];
  const ap = fx3.makeApproval({
    workAudit: (event, fields) => { if (event === "work_write" && fields.event === "assign.cancel") logs.push(String(fields.login ?? "")); },
  });
  const one = await dispatched(fx3, ap);
  const two = await dispatched(fx3, ap);
  const three = await dispatched(fx3, ap);
  for (const x of [one, two]) {
    const res = await ap.cancelRunning({ caller: fx3.caller, requestId: x.id, correlationId: "c", now: fx3.clock });
    assert.equal(res.ok, true, JSON.stringify(res));
  }
  const promptsBefore = fx3.prompts.length;
  const o = { kind: "owner" as const, login: "d".repeat(8), fresh: false };
  const res = await ap.ownerStop(o, three.id, { correlationId: "c3", now: fx3.clock });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(fx3.prompts.length, promptsBefore + 1, "owner Stop typed although the client limiter allowed only two");
  assert.equal(fx3.store.request(three.id)!.cancel?.effect, "stop_requested");
  assert.ok(logs.every((l) => l === "client" || l === o.login), JSON.stringify(logs));
  assert.ok(logs.includes(o.login));
});

test("[w114e39fb-b8a] ownerStop on work never sent drops the entry and types nothing; never mode final", async () => {
  const fx = mkFx();
  const a = await approved(fx); // phase approved, entry open and sentAt undefined
  assert.equal(entryNow(fx, a.entry.id).sentAt, undefined);
  const before = fx.prompts.length;
  const r = await ownerStop(fx, a.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fx.prompts.length, before, "nothing typed");
  assert.equal(entryNow(fx, a.entry.id).dropped, true, "entry dropped instead");
  const rec = fx.store.request(a.id)!;
  assert.equal(rec.phase, "closed");
  assert.equal(rec.outcome, "cancelled");
  assert.equal(rec.cancel?.by, "owner");
  assert.equal(rec.cancel?.effect, "dequeued");
  assert.equal(rec.cancel?.stopped, "confirmed");

  // never mode final: pane unavailable + hub says stopped: mode stop is busy and types nothing; mode final would cancel
  const fx2 = mkFx();
  const b = await approved(fx2);
  assert.equal(fx2.approval.gate.commit("shop", b.entry).ok, true);
  fx2.sent(b.entry.id);
  fx2.approval.gate.outcome("shop", b.entry, "typed");
  const offline = fx2.makeApproval({
    tree: () => undefined,
    sessions: () => [{ name: "shop", state: "stopped" }],
    prompt: async () => { throw new Error("unexpected prompt"); },
  });
  const res = await ownerStop(fx2, b.id, offline);
  assert.equal(res.ok, false, JSON.stringify(res));
  if (!res.ok) assert.equal(res.code, "busy", "nothing typed is not Done");
  const after = fx2.queue().assigns.find((x) => x.id === b.entry.id)!;
  assert.equal(after.cancelFinal, undefined, "never mode final");
  assert.equal(after.cancelTs, undefined, "no cancel recorded without typing");
  assert.equal(fx2.store.request(b.id)!.cancel?.by, "owner");
  assert.equal(fx2.store.request(b.id)!.cancel?.effect, "stop_not_delivered");
});

test("[w114e39fb-b8af] two owner Stop calls in flight type one prompt; the second answers busy", async () => {
  const fx = mkFx();
  const a = await dispatched(fx);
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => { markStarted = r; });
  const ap = fx.makeApproval({
    prompt: async (s, p, _i, _g, text) => {
      fx.prompts.push({ session: s, pane: p, text });
      markStarted();
      await new Promise<void>((r) => { release = r; });
    },
  });
  const owner = { kind: "owner" as const, login: "e".repeat(8), fresh: false };
  const first = ap.ownerStop(owner, a.id, { correlationId: "b8af-stop-1", now: fx.clock });
  await started;
  const second = await ap.ownerStop(owner, a.id, { correlationId: "b8af-stop-2", now: fx.clock });
  assert.equal(second.ok, false, JSON.stringify(second));
  if (!second.ok) assert.equal(second.code, "busy");
  release();
  const r1 = await first;
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(fx.prompts.filter((p) => p.text.includes("cancel") || p.text.length > 0).length >= 1, true);
  const cancels = fx.prompts.filter((p) => p.text.startsWith("Stop "));
  assert.equal(cancels.length, 1, JSON.stringify(fx.prompts.map((p) => p.text)));
});

test("[w114e39fb-b8af] ownerStop never drops left-over dispatching or held-with-dispatchAt work; left-over answers busy", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  const rec0 = fx.store.request(a.id)!;
  assert.equal(fx.store.updateRequest({ ...rec0, rev: rec0.rev + 1, phase: "dispatching", dispatchAt: fx.clock }).ok, true);
  const r = await ownerStop(fx, a.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  if (!r.ok) assert.equal(r.code, "busy");
  const rec = fx.store.request(a.id)!;
  assert.equal(rec.phase, "held");
  assert.notEqual(rec.cancel?.effect, "dequeued");
  const e = entryNow(fx, a.entry.id);
  assert.equal(e.dropped, undefined, "entry not dropped");
  assert.notEqual(e.sentAt, undefined, "entry marked sent (maybe typed)");

  const fx2 = mkFx();
  const b = await approved(fx2);
  const rec2 = fx2.store.request(b.id)!;
  assert.equal(fx2.store.updateRequest({ ...rec2, rev: rec2.rev + 1, phase: "held", dispatchAt: NOW }).ok, true);
  const r2 = await ownerStop(fx2, b.id);
  assert.equal(r2.ok, false, JSON.stringify(r2));
  assert.equal(entryNow(fx2, b.entry.id).dropped, undefined, "held work with dispatchAt is never dropped as unsent");
  assert.equal(fx2.store.request(b.id)!.phase, "held");
});

test("[w114e39fb-b8af] ownerActions table with the real createApproval: offered actions are accepted, all others refused", async () => {
  type A = "approve" | "reject" | "running" | "again" | "close" | "stop";
  const ALL: A[] = ["approve", "reject", "running", "again", "close", "stop"];
  const cases: { name: string; make: () => Promise<{ fx: Fx; rec: StoredRequestRecord; approval: ReturnType<Fx["makeApproval"]> }> }[] = [
    { name: "pending active", make: async () => { const fx = mkFx(); return { fx, rec: fx.seed(), approval: fx.approval }; } },
    { name: "pending off", make: async () => { const fx = mkFx(); const rec = fx.seed(); switchOn(fx, false); return { fx, rec, approval: fx.approval }; } },
    { name: "pending login mismatch", make: async () => { const fx = mkFx(); const rec = fx.seed(); return { fx, rec, approval: fx.makeApproval({ loginFp: () => "b".repeat(64) }) }; } },
    { name: "pending revoked", make: async () => { const fx = mkFx(); const rec = fx.seed(); fx.setIntegration((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, revokedAt: NOW })) })); return { fx, rec, approval: fx.approval }; } },
    { name: "approved unsent", make: async () => { const fx = mkFx(); const a = await approved(fx); return { fx, rec: fx.store.request(a.id)!, approval: fx.approval }; } },
    { name: "dispatched running", make: async () => { const fx = mkFx(); const a = await dispatched(fx); return { fx, rec: fx.store.request(a.id)!, approval: fx.approval }; } },
    { name: "held no assignment", make: async () => { const fx = mkFx(); const r = fx.seed(); fx.store.updateRequest({ ...r, rev: r.rev + 1, phase: "held" }); return { fx, rec: fx.store.request(r.id)!, approval: fx.approval }; } },
    { name: "held maybe typed", make: async () => {
      const fx = mkFx(); const a = await approved(fx);
      assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true); fx.sent(a.entry.id);
      const rec = fx.store.request(a.id)!;
      assert.equal(fx.store.updateRequest({ ...rec, rev: rec.rev + 1, phase: "held", dispatchAt: NOW }).ok, true);
      return { fx, rec: fx.store.request(a.id)!, approval: fx.approval };
    } },
    { name: "closed", make: async () => { const fx = mkFx(); const rec = fx.seed(); fx.store.updateRequest({ ...rec, rev: rec.rev + 1, phase: "closed", outcome: "completed", closedAt: NOW }); return { fx, rec: fx.store.request(rec.id)!, approval: fx.approval }; } },
  ];
  const attempt = async (action: A, fx: ReturnType<typeof mkFx>, rec: StoredRequestRecord, approval: ReturnType<Fx["makeApproval"]>): Promise<boolean> => {
    try {
      if (action === "approve") {
        return (await approval.approve(fx.owner, rec.id, rec.rev, digestFor(fx, rec), OPTS)).ok;
      }
      if (action === "reject") return (await approval.reject(fx.owner, rec.id, rec.rev)).ok;
      if (action === "stop") return (await approval.ownerStop(fx.owner, rec.id, { correlationId: "table-stop", now: fx.clock })).ok;
      return (await approval.resolve(fx.owner, rec.id, rec.rev, action)).ok;
    } catch { return false; }
  };
  for (const c of cases) {
    const probe = await c.make();
    const offered = approvalActions(probe.approval.ownerActions(probe.rec, probe.fx.clock));
    for (const action of ALL) {
      const made = await c.make();
      const ok = await attempt(action, made.fx, made.rec, made.approval);
      const want = offered.includes(action);
      assert.equal(ok, want, `${c.name} ${action}: offered=${JSON.stringify(offered)} accepted=${String(ok)}`);
    }
  }
});
function approvalActions(xs: readonly string[]): A2[] { return xs as A2[]; }
type A2 = "approve" | "reject" | "running" | "again" | "close" | "stop";

test("[w114e39fb-b8b] stillAllowed refuses after off, dropUnsent and on during one prompt", async () => {
  const fx = mkFx();
  const a = await approved(fx);
  assert.equal(fx.approval.gate.commit("shop", a.entry).ok, true);
  switchOn(fx, false);
  assert.equal(fx.approval.dropUnsent("all").failed, 0);
  switchOn(fx, true);
  assert.equal(fx.approval.gate.stillAllowed(a.entry), false, "the voided prompt never types");
});

test("[w114e39fb-b8b] dropUnsent counts a thrown read as a failure", () => {
  const fx = mkFx();
  const broken = fx.makeApproval({
    store: { ...fx.store, requests: () => { throw new Error("boom"); } },
  });
  assert.equal(broken.dropUnsent("all").failed, 1);
});
