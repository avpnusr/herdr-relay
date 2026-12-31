// w114e39fb-b6a: request service, the client's side (design 1.1-1.3, 3.3, 4.1-4.3, 5.2-5.5; A17, A30).
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { writePrivateFile } from "../privatefile.ts";
import { queueDir } from "../queuefile.ts";
import type { CliSession } from "../herdr/cli.ts";
import {
  AGENT_API_SCOPES, ASSIGNMENT_ACCEPTED_SCHEMA, IDEMPOTENCY_KEY_RE, PROBLEM_SCHEMA, PROBLEM_STATUS,
  REQUEST_STATUS_SCHEMA, SESSIONS_RESPONSE_SCHEMA, SESSION_ID_RE, REQUEST_ID_RE, validateValue,
  type AgentScope, type ProblemCode,
} from "../../shared/agentapi.ts";
import { dirIdentity } from "./identity.ts";
import {
  INTEGRATIONS_FILE, createAgentStore, type AgentAuditInput, type AgentSession, type IntegrationsFile,
  type RequestContent, type RequestRecord, type StoredRequestRecord,
} from "./store.ts";
import { issueToken } from "./tokens.ts";
import {
  createAgentService, settle, type AgentCaller, type CancelRunning, type CancelRunningAnswer, type CancelRunningInput,
  type RequestWorkFacts, type ServiceError, type ServiceResult,
} from "./service.ts";

/** Audit lines the real store refused; every test must leave this empty. */
const refusedAudits: string[] = [];
afterEach(() => { assert.deepEqual(refusedAudits.splice(0), [], "the store refused audit lines"); });

const UID = process.getuid?.() ?? 0;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const LOGIN_FP = "a".repeat(64);
const SID = `ses_${"A".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const IID2 = `int_${"D".repeat(22)}`;
const RID = `req_${"B".repeat(22)}`;
const ART = `art_${"E".repeat(22)}`;
const ALL_SCOPES: readonly AgentScope[] = AGENT_API_SCOPES;

const roots: string[] = [];
after(() => {
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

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
const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", review: true, ...over,
});
const approvalOf = (assignment = "0123abcd") => ({
  digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment, closeApproval: true, reviewer: null,
});

const mkWorld = (opts: {
  sessions?: string[];
  scopes?: readonly AgentScope[];
  limits?: { open: number; perDay: number };
  maxRequests?: number;
  writePrivate?: (dir: string, base: string, text: string, o?: { fsyncDir?: boolean }) => void;
  writeAudit?: boolean;
} = {}) => {
  const root = realpathSync(tmpDir("w114-b6a-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  chmodSync(proj, 0o700);
  chmodSync(join(proj, ".herdr-team"), 0o700);
  const qdir = queueDir(home);
  const teams = join(dirname(qdir), "teams");
  mkdirSync(teams, { recursive: true, mode: 0o700 });
  chmodSync(dirname(qdir), 0o700);
  chmodSync(teams, 0o700);

  const names = opts.sessions ?? ["shop"];
  const sessions: AgentSession[] = [];
  const host: CliSession[] = [];
  for (const name of names) {
    putFile(join(teams, name, "record.json"), JSON.stringify(recordFor(name, proj)));
    const herdrDir = join(root, "herdr", name);
    mkdirSync(herdrDir, { recursive: true, mode: 0o700 });
    chmodSync(join(root, "herdr"), 0o700);
    chmodSync(herdrDir, 0o700);
    const id = dirIdentity(herdrDir);
    assert.equal(id.ok, true);
    const sid = `ses_${name.padEnd(22, "A").slice(0, 22)}`;
    assert.equal(SESSION_ID_RE.test(sid), true);
    sessions.push({ sid, name, dir: proj, ino: id.value.ino, birthNs: id.value.birthNs, endedAt: null });
    host.push({ name, running: true, directory: herdrDir, socket: "sock", default: false });
  }
  const cfg = realpathSync(tmpDir("w114-b6a-cfg-"));
  const data = realpathSync(tmpDir("w114-b6a-data-"));
  chmodSync(cfg, 0o700);
  chmodSync(data, 0o700);
  const issued = issueToken({ now: NOW, ttlDays: 365 });
  const scopes = opts.scopes ?? ALL_SCOPES;
  const fixture: IntegrationsFile = {
    v: 1, on: true, remote: false, loginFp: LOGIN_FP, listen: { port: 8788, proxies: [] },
    sessions,
    integrations: [{
      id: IID, label: "My assistant", createdAt: NOW, expiresAt: NOW + 365 * DAY, revokedAt: null, rev: 1,
      credentials: [issued.credential],
      grants: sessions.map((s) => ({ sid: s.sid, scopes: [...scopes], at: NOW })),
      limits: opts.limits ?? { open: 3, perDay: 20 },
    }],
  };
  putFile(join(cfg, INTEGRATIONS_FILE), JSON.stringify(fixture) + "\n");

  let clock = NOW;
  const store = createAgentStore({
    configDir: cfg, dataDir: data, now: () => clock,
    ...(opts.maxRequests !== undefined ? { maxRequests: opts.maxRequests } : {}),
    ...(opts.writePrivate !== undefined ? { writePrivate: opts.writePrivate } : {}),
  });
  assert.equal(store.offReason(), undefined);
  let hostList: CliSession[] = host.slice();
  let eligibleValue: "ready" | "not_ready" = "ready";
  let work: RequestWorkFacts = {};
  let workFn: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined = () => work;
  let onSessions: (() => void) | undefined;
  let onCancel: CancelRunning | undefined;
  const calls: CancelRunningInput[] = [];
  const audits: AgentAuditInput[] = [];
  let corr = 0;
  const service = createAgentService({
    store,
    now: () => clock,
    loginFp: () => LOGIN_FP,
    home,
    uid: UID,
    sessions: () => { onSessions?.(); return hostList; },
    eligible: () => eligibleValue,
    work: (session, assignment) => workFn(session, assignment),
    cancelRunning: async (input) => {
      calls.push(input);
      if (onCancel === undefined) return { ok: false, code: "busy", retryAfterSeconds: 1 };
      return onCancel(input);
    },
    audit: (input) => {
      audits.push(input);
      if (opts.writeAudit !== false) {
        const w = store.appendAudit(input);
        if (!w.ok) refusedAudits.push(`${input.event}:${w.reason}:${Object.keys(input.fields ?? {}).join(",")}`);
      }
    },
    newCorrelation: () => `00000000-0000-4000-8000-${String(++corr).padStart(12, "0")}`,
  });
  const caller: AgentCaller = { kind: "client", integration: IID, credential: issued.credential.lookup, via: "rest" };
  const sid = sessions[0]!.sid;
  const counter = (): number => (store.integrations() as unknown as { counter?: number } | undefined)?.counter ?? 0;
  const putIntegrations = (mut: (f: IntegrationsFile) => IntegrationsFile): void => {
    const cur = store.integrations();
    assert.notEqual(cur, undefined);
    const r = store.putIntegrations(mut(cur as IntegrationsFile), counter());
    assert.equal(r.ok, true);
  };
  const addClient = (
    id: string,
    limits: { open: number; perDay: number } = { open: 10, perDay: 50 },
    scopes2: readonly AgentScope[] = ALL_SCOPES,
  ): { caller: AgentCaller; token: string } => {
    const tok = issueToken({ now: NOW, ttlDays: 365 });
    putIntegrations((f) => ({
      ...f, integrations: [...f.integrations, {
        id, label: "Other assistant", createdAt: NOW, expiresAt: NOW + 365 * DAY, revokedAt: null, rev: 1,
        credentials: [tok.credential],
        grants: sessions.map((s) => ({ sid: s.sid, scopes: [...scopes2], at: NOW })),
        limits,
      }],
    }));
    return {
      caller: { kind: "client", integration: id, credential: tok.credential.lookup, via: "rest" },
      token: tok.token,
    };
  };
  let seedN = 0;
  const seed = (over: Partial<RequestRecord> = {}): RequestRecord => {
    seedN += 1;
    const n = String(seedN).padStart(21, "0");
    const rec: RequestRecord = {
      v: 1, id: `req_R${n}`, rev: 1, integration: IID, sid, createdAt: NOW, expiresAt: NOW + 72 * HOUR, closedAt: null,
      key: `${seedN.toString(16).padStart(64, "0")}`, payload: "c".repeat(64), content: content(), phase: "pending",
      outcome: null, approval: null, dispatchAt: null, delivery: null, cancel: null, releases: [], ...over,
    };
    assert.equal(store.createRequest(rec).ok, true);
    return rec;
  };
  return {
    root, home, proj, cfg, data, store, service, issued, caller, sid, sessions, host, audits, calls,
    get clock() { return clock; }, setClock: (t: number) => { clock = t; },
    setHost: (list: CliSession[]) => { hostList = list; },
    setEligible: (v: "ready" | "not_ready") => { eligibleValue = v; },
    setWork: (w: RequestWorkFacts) => { work = w; workFn = () => work; },
    setWorkFn: (fn: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined) => { workFn = fn; },
    setOnSessions: (fn: (() => void) | undefined) => { onSessions = fn; },
    setCancel: (fn: CancelRunning | undefined) => { onCancel = fn; },
    putIntegrations, seed, counter, addClient,
    resetAudits: () => { audits.length = 0; },
  };
};

const isOk = <T>(r: ServiceResult<T>): T => {
  assert.equal(r.ok, true, r.ok ? "" : `unexpected error ${r.code}`);
  assert.equal(typeof r.correlationId, "string");
  return (r as Extract<ServiceResult<T>, { ok: true }>).value;
};
const isErr = (r: ServiceResult<unknown>, code: ProblemCode): ServiceError => {
  assert.equal(r.ok, false);
  const e = r as ServiceError;
  assert.equal(e.code, code);
  assert.equal(e.status, PROBLEM_STATUS[code]);
  assert.equal(typeof e.correlationId, "string");
  if (e.errors !== undefined) {
    const problem = {
      type: "http://example.test/doc#error", title: "Error", status: e.status, detail: "Fixed text.",
      instance: "urn:uuid:00000000-0000-4000-8000-000000000000", code: e.code, errors: e.errors,
    };
    assert.deepEqual(validateValue(PROBLEM_SCHEMA, problem), []);
  }
  return e;
};
const valid = (schema: Parameters<typeof validateValue>[0], value: unknown): void => {
  assert.deepEqual(validateValue(schema, value as never), []);
};
const noSecret = (lists: unknown[], secret: string): void => {
  for (const item of lists) {
    const text = JSON.stringify(item);
    assert.equal(text.includes(secret), false, "the token leaked");
    assert.equal(text.includes("hrat_"), false, "a token-shaped value leaked");
  }
};

test("[w114e39fb-b6a] listSessions: granted, continuity first, readiness, actions, cursor and bad query", async () => {
  const w = mkWorld({ sessions: ["shop", "docs", "ops"] });
  const r = await w.service.listSessions(w.caller, 2, undefined);
  const page = isOk(r);
  valid(SESSIONS_RESPONSE_SCHEMA, page);
  assert.equal(page.items.length, 2);
  assert.notEqual(page.nextCursor, null);
  assert.ok(page.items.every((i) => i.name !== undefined && i.id.startsWith("ses_")));
  const page2 = isOk(await w.service.listSessions(w.caller, 2, page.nextCursor ?? undefined));
  valid(SESSIONS_RESPONSE_SCHEMA, page2);
  assert.equal(page2.items.length, 1);
  assert.equal(page2.nextCursor, null);
  assert.ok(page.items.every((i) => i.readiness === "ready" && i.actions.length === 1 && i.actions[0] === "submit"));

  w.setEligible("not_ready");
  const notReady = isOk(await w.service.listSessions(w.caller, 10, undefined));
  valid(SESSIONS_RESPONSE_SCHEMA, notReady);
  assert.ok(notReady.items.every((i) => i.readiness === "not_ready"));
  w.setEligible("ready");

  // continuity not_ready still lists, readiness not_ready, no submit action
  w.setHost([]);
  const listed = isOk(await w.service.listSessions(w.caller, 10, undefined));
  valid(SESSIONS_RESPONSE_SCHEMA, listed);
  assert.equal(listed.items.length, 3);
  assert.ok(listed.items.every((i) => i.readiness === "not_ready" && i.actions.length === 0));
  w.setHost(w.host);
  w.setEligible("ready");

  isErr(await w.service.listSessions(w.caller, 0, undefined), "bad-request");
  isErr(await w.service.listSessions(w.caller, 51, undefined), "bad-request");
  isErr(await w.service.listSessions(w.caller, 2.5, undefined), "bad-request");
  isErr(await w.service.listSessions(w.caller, 5, "not a cursor!"), "bad-request");
  noSecret([page, page2, notReady, listed, w.audits], w.issued.token);
});

test("[w114e39fb-b6a] listSessions: sessions:read scope is required; without a visible grant the list is empty", async () => {
  const w = mkWorld({ scopes: ["requests:create"], sessions: ["shop"] });
  isErr(await w.service.listSessions(w.caller, 10, undefined), "insufficient-scope");
  w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
  const empty = isOk(await w.service.listSessions(w.caller, 10, undefined));
  valid(SESSIONS_RESPONSE_SCHEMA, empty);
  assert.deepEqual(empty.items, []);
});

test("[w114e39fb-b6a] submit: normalise, schema, text check, defaults, store text and audit", async () => {
  const w = mkWorld();
  const r = await w.service.submit(w.caller, w.sid, "key-1", {
    title: "Check the guest checkout", brief: "Line one\r\nLine two", review: true,
  });
  const accepted = isOk(r);
  valid(ASSIGNMENT_ACCEPTED_SCHEMA, accepted);
  assert.equal(accepted.state, "pending_approval");
  assert.equal(accepted.pollAfterSeconds, 30);
  assert.equal(accepted.statusUrl, `/api/v1/requests/${accepted.id}`);
  assert.equal(r.ok && r.status, 202);
  assert.equal(REQUEST_ID_RE.test(accepted.id), true);
  assert.deepEqual(w.store.requestContent(accepted.id), {
    title: "Check the guest checkout", brief: "Line one\nLine two", expectedOutcome: "", priority: "normal", review: true,
  });
  const stored = w.store.request(accepted.id)!;
  assert.equal(stored.createdAt, NOW);
  assert.equal(stored.expiresAt, NOW + 72 * HOUR);
  assert.equal(stored.integration, IID);
  assert.equal(stored.sid, w.sid);
  assert.equal(stored.phase, "pending");
  assert.equal(JSON.stringify(stored).includes("Line one"), false, "the record head has no text");
  assert.equal(w.audits.some((a) => a.event === "request_created" && a.fields?.request === accepted.id), true);
  assert.equal(w.store.readAudit().some((a) => a.event === "request_created" && a.fields.request === accepted.id), true);
  noSecret([accepted, w.audits, w.store.readAudit()], w.issued.token);

  // validation errors carry pointer and fixed code, never the value
  const noKey = isErr(await w.service.submit(w.caller, w.sid, "", body()), "idempotency-key-required");
  assert.equal(noKey.errors, undefined);
  isErr(await w.service.submit(w.caller, w.sid, "k".repeat(129), body()), "bad-request");
  isErr(await w.service.submit(w.caller, w.sid, "bad key with spaces", body()), "bad-request");
  const raw = "sk-SENTINEL-w114";
  const bad = isErr(await w.service.submit(w.caller, w.sid, "key-2", body({ brief: `hello\u200b${raw}` })), "invalid-content");
  assert.ok((bad.errors ?? []).some((e) => e.pointer === "/brief" && e.code === "hidden_character"));
  assert.equal(JSON.stringify(bad).includes(raw), false, "the value leaked in an error");
  const badTitle = isErr(await w.service.submit(w.caller, w.sid, "key-3", body({ title: "a<b" })), "invalid-content");
  assert.ok((badTitle.errors ?? []).some((e) => e.pointer === "/title"));
  const extra = isErr(await w.service.submit(w.caller, w.sid, "key-4", body({ extra: 1 })), "invalid-content");
  assert.ok((extra.errors ?? []).some((e) => e.code === "unexpected_field"));
  const long = isErr(await w.service.submit(w.caller, w.sid, "key-5", body({ brief: "x".repeat(32_001) })), "invalid-content");
  assert.ok((long.errors ?? []).some((e) => e.code === "too_long"));
  assert.equal(IDEMPOTENCY_KEY_RE.test("key-1"), true);
});

test("[w114e39fb-b6a] submit: idempotency replay, conflict, tombstone and 20 parallel retries", async () => {
  const w = mkWorld();
  const r1 = await w.service.submit(w.caller, w.sid, "same-key", body());
  const id = isOk(r1).id;
  assert.equal(w.store.requests().length, 1);

  // CRLF and LF normalise to the same digest
  const replay = await w.service.submit(w.caller, w.sid, "same-key", body({ brief: "Run the sample task.\r\nMore" }) );
  // this first replay has a different brief, so it conflicts
  isErr(replay, "idempotency-conflict");
  const r2 = await w.service.submit(w.caller, w.sid, "same-key", body());
  const again = isOk(r2);
  valid(ASSIGNMENT_ACCEPTED_SCHEMA, again);
  assert.equal(again.id, id);
  assert.equal(r2.ok && r2.replayed, true);
  assert.equal(r2.ok && r2.status, 202);
  assert.equal(w.store.requests().length, 1);

  const crlf = await w.service.submit(w.caller, w.sid, "crlf-key", body({ brief: "a\r\nb" }));
  const crlfId = isOk(crlf).id;
  const lf = await w.service.submit(w.caller, w.sid, "crlf-key", body({ brief: "a\nb" }));
  assert.equal(isOk(lf).id, crlfId);
  assert.equal(lf.ok && lf.replayed, true);

  // replay returns the current state
  const closed: StoredRequestRecord = { ...w.store.request(id)!, rev: 2, phase: "closed", outcome: "cancelled", closedAt: NOW + 1000 };
  w.setClock(NOW + 1000);
  assert.equal(w.store.updateRequest(closed).ok, true);
  const replayClosed = isOk(await w.service.submit(w.caller, w.sid, "same-key", body()));
  assert.equal(replayClosed.state, "cancelled");
  assert.equal(replayClosed.pollAfterSeconds, null);
  w.setClock(NOW);

  // 20 parallel submits with one key give one record; all get the same id
  const w2 = mkWorld();
  const results = await Promise.all(Array.from({ length: 20 }, () => w2.service.submit(w2.caller, w2.sid, "parallel-key", body())));
  assert.equal(w2.store.requests().length, 1);
  const ids = new Set(results.map((x) => isOk(x).id));
  assert.equal(ids.size, 1);
  assert.equal(results.filter((x) => x.ok && x.replayed === true).length, 19);
});

test("[w114e39fb-b6a] submit: tombstoned key 410 and an old tombstone does not block a later new key", async () => {
  const w = mkWorld();
  const sameBody = body();
  const accepted = isOk(await w.service.submit(w.caller, w.sid, "tomb", sameBody));
  const live = w.store.request(accepted.id)!;
  assert.equal(w.store.updateRequest({ ...live, rev: live.rev + 1, phase: "closed", outcome: "completed", closedAt: NOW }).ok, true);
  assert.equal(w.store.tombstoneRequest(accepted.id, NOW).ok, true);
  isErr(await w.service.submit(w.caller, w.sid, "tomb", sameBody), "idempotency-key-expired");
  isErr(await w.service.submit(w.caller, w.sid, "tomb", body({ brief: "different" })), "idempotency-conflict");

  // after 90 days the old tombstone is pruned and the same key creates a new request (store would answer exists first)
  w.setClock(NOW + 91 * DAY);
  const got = isOk(await w.service.submit(w.caller, w.sid, "tomb", sameBody));
  assert.notEqual(got.id, accepted.id);
  assert.equal(w.store.requests().length, 1);
});

test("[w114e39fb-b6a] submit: request limits, backlog-full, write failures and all-client limits", async () => {
  const w = mkWorld({ limits: { open: 1, perDay: 20 } });
  isOk(await w.service.submit(w.caller, w.sid, "k-open-1", body()));
  const overOpen = isErr(await w.service.submit(w.caller, w.sid, "k-open-2", body()), "rate-limited");
  assert.ok((overOpen.retryAfterSeconds ?? 0) >= 1);

  const d = mkWorld({ limits: { open: 5, perDay: 1 } });
  isOk(await d.service.submit(d.caller, d.sid, "k-day-1", body()));
  const overDay = isErr(await d.service.submit(d.caller, d.sid, "k-day-2", body()), "rate-limited");
  assert.ok((overDay.retryAfterSeconds ?? 0) >= 1);

  const all = mkWorld({ limits: { open: 10, perDay: 50 } });
  for (let i = 0; i < 100; i++) all.seed({ integration: IID2, phase: "closed", outcome: "completed", closedAt: NOW - HOUR, createdAt: NOW - HOUR });
  const overAllDay = isErr(await all.service.submit(all.caller, all.sid, "k-all-day", body()), "rate-limited");
  assert.equal(overAllDay.retryAfterSeconds, 3600);

  const allOpen = mkWorld({ limits: { open: 10, perDay: 50 } });
  for (let i = 0; i < 20; i++) allOpen.seed({ integration: IID2, phase: "pending" });
  const overAllOpen = isErr(await allOpen.service.submit(allOpen.caller, allOpen.sid, "k-all-open", body()), "rate-limited");
  assert.equal(overAllOpen.retryAfterSeconds, 3600);

  // a full store with no closed record refuses with backlog-full
  const full = mkWorld({ maxRequests: 1 });
  full.seed({ phase: "pending" });
  const bf = isErr(await full.service.submit(full.caller, full.sid, "k-full", body()), "backlog-full");
  assert.ok((bf.retryAfterSeconds ?? 0) >= 1);

  // full disk: store write fails and nothing is recorded
  const fail = mkWorld({
    writePrivate: (dir, base, text, o) => {
      if (base.startsWith("req_")) throw new Error("disk full");
      writePrivateFile(dir, base, text, o);
    },
  });
  isErr(await fail.service.submit(fail.caller, fail.sid, "k-disk", body()), "internal");
  assert.equal(fail.store.requests().length, 0);
});

test("[w114e39fb-b6a] foreign, ungranted and missing sessions all answer the same not-found", async () => {
  const w = mkWorld({ sessions: ["shop"] });
  const missing = `ses_${"Z".repeat(22)}`;
  for (const sid of [missing, `ses_${"Y".repeat(22)}`]) {
    const r = await w.service.submit(w.caller, sid, `k-${sid.slice(-4)}`, body());
    const e = isErr(r, "not-found");
    assert.equal(e.errors, undefined);
  }
  const ungranted = mkWorld({ sessions: ["shop"] });
  ungranted.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
  const u = isErr(await ungranted.service.submit(ungranted.caller, ungranted.sid, "k-u", body()), "not-found");
  const m = isErr(await w.service.submit(w.caller, missing, "k-m", body()), "not-found");
  assert.deepEqual({ code: u.code, status: u.status, errors: u.errors }, { code: m.code, status: m.status, errors: m.errors });
});

test("[w114e39fb-b6a] getRequest: public state, requiredAction, progress, results scope and no agent text", async () => {
  const w = mkWorld();
  const accepted = isOk(await w.service.submit(w.caller, w.sid, "status-key", body()));
  let view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "pending_approval");
  assert.equal(view.terminal, false);
  assert.equal(view.requiredAction, "owner_approval");
  assert.equal(view.assignment, null);
  assert.equal(view.delivery, null);
  assert.equal(view.progress, null);
  assert.equal(view.cancellation, null);
  assert.deepEqual(view.results, []);
  assert.equal(view.pollAfterSeconds, 30);
  assert.equal(typeof view.expiresAt, "string");

  const rec = w.store.request(accepted.id)!;
  const approved: StoredRequestRecord = {
    ...rec, rev: rec.rev + 1, phase: "dispatched", delivery: "typed", dispatchAt: NOW,
    approval: { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "0123abcd", closeApproval: true, reviewer: null },
  };
  assert.equal(w.store.updateRequest(approved).ok, true);
  w.setWork({ state: "working", recorded: true, progress: { partsDone: 1, partsTotal: 3 }, openQuestion: false });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "running");
  assert.equal(view.terminal, false);
  assert.deepEqual(view.assignment, { id: "w0123abcd" });
  assert.equal(view.delivery, "typed");
  assert.deepEqual(view.progress, { partsDone: 1, partsTotal: 3 });
  assert.equal(view.requiredAction, null);
  assert.equal(view.pollAfterSeconds, 30);

  w.setWork({ state: "working", recorded: true, progress: { partsDone: 1, partsTotal: 3 }, openQuestion: true });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  assert.equal(view.requiredAction, "owner_decision");

  w.setWork({ state: "no_result", recorded: true, progress: null });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "running");
  assert.equal(view.requiredAction, "owner_attention");

  w.setWork({ state: "in_review", recorded: true, progress: { partsDone: 2, partsTotal: 3 } });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "in_review");
  assert.equal(view.requiredAction, null, "an agent is still reviewing; the owner has nothing to do");
  w.setWork({ state: "ready_for_review", recorded: true });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  assert.equal(view.requiredAction, "owner_review");
  w.setWork({ state: "changes_requested", recorded: true });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  assert.equal(view.requiredAction, "owner_review");

  w.setWork({ state: "done", recorded: true, progress: { partsDone: 3, partsTotal: 3 } });
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "completed");
  assert.equal(view.terminal, true);
  assert.equal(view.requiredAction, "owner_release");
  assert.equal(view.pollAfterSeconds, 300);

  // release: only with results:read, and never the brief or un-released file names
  const release = {
    artifactId: ART, assignment: "0123abcd", version: 1, index: 0, sha256: "f".repeat(64), name: "report.md",
    size: 12, mediaType: "text/plain; charset=utf-8", releasedAt: NOW,
  };
  const cur = w.store.request(accepted.id)!;
  assert.equal(w.store.updateRequest({ ...cur, rev: cur.rev + 1, releases: [release] }).ok, true);
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.results.length, 1);
  assert.deepEqual(view.results[0], {
    artifactId: ART, name: "report.md", size: 12, mediaType: "text/plain; charset=utf-8", version: 1, releasedAt: new Date(NOW).toISOString(),
  });
  assert.equal(view.requiredAction, null);
  assert.equal(view.pollAfterSeconds, null);
  assert.equal(JSON.stringify(view).includes("Check the guest checkout"), false);
  assert.equal(JSON.stringify(view).includes("Run the sample task"), false);

  // a writable scope without results:read hides the result list
  w.putIntegrations((f) => ({
    ...f, integrations: f.integrations.map((i) => ({
      ...i, grants: i.grants.map((g) => ({ ...g, scopes: ["sessions:read", "requests:read"] as AgentScope[] })),
    })),
  }));
  view = isOk(await w.service.getRequest(w.caller, accepted.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.deepEqual(view.results, []);
  assert.equal(view.state, "completed");

  // unconfirmed with no recorded facts is needs_inspection; a recorded fact makes it running
  const w2 = mkWorld();
  const u = w2.seed({ phase: "dispatched", delivery: "unconfirmed", approval: approvalOf("beef0001") });
  w2.setWork({ state: "working", recorded: false });
  view = isOk(await w2.service.getRequest(w2.caller, u.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "needs_inspection");
  assert.equal(view.requiredAction, "owner_attention");
  assert.equal(view.delivery, "unconfirmed");
  w2.setWork({ state: "working", recorded: true });
  view = isOk(await w2.service.getRequest(w2.caller, u.id));
  assert.equal(view.state, "running");

  // held and closed outcomes
  const heldRec = w2.store.request(u.id)!;
  assert.equal(w2.store.updateRequest({ ...heldRec, rev: heldRec.rev + 1, phase: "held", delivery: "unconfirmed" }).ok, true);
  w2.setWork({});
  view = isOk(await w2.service.getRequest(w2.caller, u.id));
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "needs_inspection");
  assert.equal(view.requiredAction, "owner_attention");
  noSecret([view, w.audits, w.store.readAudit()], w.issued.token);
});

test("[w114e39fb-b6a] getRequest/cancel: foreign, ungranted, ended and missing are not-found; A30 own request not_ready is busy", async () => {
  const w = mkWorld({ sessions: ["shop"] });
  const foreign = w.seed({ integration: IID2 });
  const missing = `req_${"Z".repeat(22)}`;
  const before = w.store.requests().length;
  isErr(await w.service.getRequest(w.caller, foreign.id), "not-found");
  isErr(await w.service.getRequest(w.caller, missing), "not-found");
  isErr(await w.service.cancel(w.caller, foreign.id), "not-found");
  isErr(await w.service.cancel(w.caller, missing), "not-found");
  assert.equal(w.store.requests().length, before);

  // ungranted: own request but grant removed
  const own = w.seed({});
  w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
  isErr(await w.service.getRequest(w.caller, own.id), "not-found");
  isErr(await w.service.cancel(w.caller, own.id), "not-found");
  // restore grant
  w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [{ sid: w.sid, scopes: [...ALL_SCOPES], at: NOW }] })) }));

  // ended session: own request but stored session ended -> not-found (separate world: an ended id never reopens)
  const ended = mkWorld();
  const endedRec = ended.seed({});
  ended.putIntegrations((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s, endedAt: NOW })) }));
  isErr(await ended.service.getRequest(ended.caller, endedRec.id), "not-found");
  isErr(await ended.service.cancel(ended.caller, endedRec.id), "not-found");

  // A30: own request in a granted, not ended session, continuity not_ready -> 503 busy with Retry-After
  w.setHost([]);
  const b = isErr(await w.service.getRequest(w.caller, own.id), "busy");
  assert.ok((b.retryAfterSeconds ?? 0) >= 1);
  const c = isErr(await w.service.cancel(w.caller, own.id), "busy");
  assert.ok((c.retryAfterSeconds ?? 0) >= 1);
  // foreign request stays not-found even when continuity is not_ready
  isErr(await w.service.getRequest(w.caller, foreign.id), "not-found");
  // missing sid and a new key in a granted session remain not-found when continuity is not_ready
  isErr(await w.service.submit(w.caller, `ses_${"Y".repeat(22)}`, "k-new", body()), "not-found");
  isErr(await w.service.submit(w.caller, w.sid, "k-new-granted", body()), "not-found");

  // continuity same but eligibleNow not_ready is 409 session-not-ready, not 404
  w.setHost(w.host);
  w.setEligible("not_ready");
  isErr(await w.service.submit(w.caller, w.sid, "k-not-ready", body()), "session-not-ready");
  w.setEligible("ready");
});

test("[w114e39fb-b6a] store off is refused with busy, never a write", async () => {
  const root = realpathSync(tmpDir("w114-b6a-off-"));
  roots.push(root);
  const cfg = join(root, "cfg");
  const data = join(root, "data");
  mkdirSync(cfg, { mode: 0o700 });
  mkdirSync(data, { mode: 0o700 });
  chmodSync(cfg, 0o700);
  chmodSync(data, 0o700);
  const store = createAgentStore({ configDir: cfg, dataDir: data, now: () => NOW });
  assert.equal(store.offReason(), "missing");
  const service = createAgentService({
    store, now: () => NOW, loginFp: () => LOGIN_FP, home: root, sessions: () => [], eligible: () => "not_ready",
    work: () => ({}),
  });
  const caller: AgentCaller = { kind: "client", integration: IID, credential: "a".repeat(16), via: "rest" };
  const b = isErr(await service.submit(caller, SID, "k-off", body()), "busy");
  assert.ok((b.retryAfterSeconds ?? 0) >= 1);
  assert.equal(store.requests().length, 0);
});

test("[w114e39fb-b6a] cancel: pending withdrawn, terminal answers, already-finished and injected cancelRunning", async () => {
  const w = mkWorld();
  const a = isOk(await w.service.submit(w.caller, w.sid, "cancel-1", body()));
  const c = await w.service.cancel(w.caller, a.id);
  assert.equal(c.ok && c.status, 200);
  const view = isOk(c);
  valid(REQUEST_STATUS_SCHEMA, view);
  assert.equal(view.state, "cancelled");
  assert.equal(view.terminal, true);
  assert.deepEqual(view.cancellation, { effect: "withdrawn", stopped: "confirmed" });
  assert.equal(view.pollAfterSeconds, null);
  const stored = w.store.request(a.id)!;
  assert.equal(stored.phase, "closed");
  assert.equal(stored.outcome, "cancelled");
  assert.equal(stored.closedAt, NOW);
  assert.equal(w.audits.some((x) => x.event === "request_cancelled" && x.fields?.request === a.id && x.fields?.via === "rest"), true);
  assert.equal(w.audits.filter((x) => x.event === "request_closed" && x.fields?.request === a.id && x.fields?.reason === "withdrawn").length, 1);
  // repeat returns the same answer
  const again = await w.service.cancel(w.caller, a.id);
  assert.equal(again.ok && again.status, 200);
  assert.deepEqual(isOk(again).cancellation, view.cancellation);

  // other terminal state is already-finished
  const rej = w.seed({ phase: "closed", outcome: "rejected", closedAt: NOW });
  isErr(await w.service.cancel(w.caller, rej.id), "already-finished");
  const comp = w.seed({ phase: "closed", outcome: "completed", closedAt: NOW });
  isErr(await w.service.cancel(w.caller, comp.id), "already-finished");

  // later phase delegates to cancelRunning and returns what it says
  const running = w.seed({ phase: "dispatched", delivery: "typed" });
  w.setCancel(async (): Promise<CancelRunningAnswer> => ({ ok: true, status: 202 }));
  const delegated = await w.service.cancel(w.caller, running.id);
  assert.equal(delegated.ok && delegated.status, 202);
  assert.equal(isOk(delegated).state, "running");
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0]!.caller.integration, IID);
  assert.equal(w.calls[0]!.requestId, running.id);
  assert.equal((w.calls[0]!.correlationId ?? "").length > 0, true);
  w.setCancel(async (): Promise<CancelRunningAnswer> => ({ ok: false, code: "busy", retryAfterSeconds: 7 }));
  const refused = isErr(await w.service.cancel(w.caller, running.id), "busy");
  assert.equal(refused.retryAfterSeconds, 7);
});

test("[w114e39fb-b6a] A30 replay key and cancels: own not_ready busy; foreign/grant/ended/missing stay not-found", async () => {
  const w = mkWorld();
  const a = isOk(await w.service.submit(w.caller, w.sid, "replay-key", body()));
  const b = isOk(await w.service.submit(w.caller, w.sid, "replay-key-2", body()));
  w.setHost([]); // continuity not_ready
  const busy = isErr(await w.service.submit(w.caller, w.sid, "replay-key", body()), "busy");
  assert.ok((busy.retryAfterSeconds ?? 0) >= 1);
  assert.equal(w.store.requests().length, 2);
  // own live request still not_ready -> busy
  isErr(await w.service.getRequest(w.caller, a.id), "busy");
  // ungranted while not_ready -> not-found
  w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
  isErr(await w.service.submit(w.caller, w.sid, "replay-key", body()), "not-found");
  isErr(await w.service.getRequest(w.caller, a.id), "not-found");
  w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [{ sid: w.sid, scopes: [...ALL_SCOPES], at: NOW }] })) }));
  w.setHost(w.host);
  // ended -> not-found
  w.putIntegrations((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s, endedAt: NOW })) }));
  isErr(await w.service.getRequest(w.caller, a.id), "not-found");
  isErr(await w.service.submit(w.caller, w.sid, "replay-key", body()), "not-found");
  void b;
});

test("[w114e39fb-b6a] selfRevoke and revoked callers", async () => {
  const w = mkWorld();
  const r = await w.service.selfRevoke(w.caller);
  assert.equal(r.ok, true);
  assert.deepEqual(isOk(r), { revoked: true });
  assert.equal(r.ok && r.status, 200);
  assert.equal(w.audits.some((x) => x.event === "credential_revoked" && x.fields?.integration === IID), true);
  noSecret([r, w.audits, w.store.readAudit()], w.issued.token);
  const ref = isErr(await w.service.selfRevoke(w.caller), "invalid-credential");
  assert.equal(ref.status, 401);
  isErr(await w.service.listSessions(w.caller, 10, undefined), "invalid-credential");
  isErr(await w.service.submit(w.caller, w.sid, "after-revoke", body()), "invalid-credential");

  // revoked between two calls
  const w2 = mkWorld();
  isOk(await w2.service.listSessions(w2.caller, 10, undefined));
  assert.equal(w2.store.revokeIntegration(IID, NOW).ok, true);
  const rv = isErr(await w2.service.getRequest(w2.caller, `req_${"Q".repeat(22)}`), "invalid-credential");
  assert.equal(rv.status, 401);
});

test("[w114e39fb-b6a] denial audit lines are rate limited per reason and second", async () => {
  const w = mkWorld();
  w.setClock(NOW);
  isErr(await w.service.getRequest(w.caller, `req_${"Z".repeat(22)}`), "not-found");
  isErr(await w.service.getRequest(w.caller, `req_${"Y".repeat(22)}`), "not-found");
  const denials = (): number => w.audits.filter((a) => a.event === "denial" && a.fields?.action === "getRequest").length;
  assert.equal(denials(), 1);
  w.setClock(NOW + 1000);
  isErr(await w.service.getRequest(w.caller, `req_${"X".repeat(22)}`), "not-found");
  assert.equal(denials(), 2);

  // auth_denied is limited too
  const w2 = mkWorld();
  assert.equal(w2.store.revokeIntegration(IID, NOW).ok, true);
  isErr(await w2.service.listSessions(w2.caller, 10, undefined), "invalid-credential");
  isErr(await w2.service.listSessions(w2.caller, 10, undefined), "invalid-credential");
  assert.equal(w2.audits.filter((a) => a.event === "auth_denied").length, 1);
  w2.setClock(NOW + 1000);
  isErr(await w2.service.listSessions(w2.caller, 10, undefined), "invalid-credential");
  assert.equal(w2.audits.filter((a) => a.event === "auth_denied").length, 2);
});

test("[w114e39fb-b6af] A31: done or cancelled work closes the record; done wins; finished cancel is 409", async () => {
  const w = mkWorld({ limits: { open: 3, perDay: 20 } });
  const assignments = ["aaa00001", "aaa00002", "aaa00003"];
  const recs = assignments.map((a) => w.seed({
    phase: "dispatched", delivery: "typed", dispatchAt: NOW, approval: approvalOf(a),
  }));
  const doneSet = new Set(assignments);
  w.setWorkFn((_s, a) => (doneSet.has(a) ? { state: "done", recorded: true } : {}));
  const accepted = isOk(await w.service.submit(w.caller, w.sid, "after-done", body()));
  assert.equal(w.store.request(accepted.id)!.phase, "pending", "three finished requests no longer use the open limit");
  for (const r of recs) {
    const cur = w.store.request(r.id)!;
    assert.equal(cur.phase, "closed");
    assert.equal(cur.outcome, "completed");
    assert.equal(cur.closedAt, NOW);
  }
  // done, then working again, stays completed
  doneSet.delete("aaa00001");
  const view = isOk(await w.service.getRequest(w.caller, recs[0]!.id));
  assert.equal(view.state, "completed");
  assert.equal(view.terminal, true);
  assert.equal(w.store.request(recs[0]!.id)!.phase, "closed");
  // cancelling finished work is already-finished and never calls cancelRunning
  isErr(await w.service.cancel(w.caller, recs[1]!.id), "already-finished");
  assert.equal(w.calls.length, 0);
  // A11 stop marks when settling a cancelled record
  const base = w.store.request(recs[2]!.id)!;
  const open = { ...base, phase: "dispatched" as const, outcome: null, closedAt: null };
  const mark = (effect: "stop_not_delivered" | "stop_requested" | "withdrawn", stopped: "no") => ({ at: NOW, by: "client" as const, effect, stopped });
  assert.equal(settle({ ...open, cancel: mark("stop_not_delivered", "no") }, { state: "cancelled" }, NOW + 5)?.cancel?.stopped, "no");
  assert.equal(settle({ ...open, cancel: mark("stop_requested", "no") }, { state: "cancelled" }, NOW + 5)?.cancel?.stopped, "no");
  assert.equal(settle({ ...open, cancel: mark("stop_requested", "no") }, { state: "cancelled", stopReported: true }, NOW + 5)?.cancel?.stopped, "reported");
  assert.equal(settle({ ...open, cancel: mark("withdrawn", "no") }, { state: "cancelled" }, NOW + 5)?.cancel?.stopped, "confirmed");
  const ownerClosed = settle(open, { state: "cancelled" }, NOW + 5);
  assert.equal(ownerClosed?.phase, "closed");
  assert.equal(ownerClosed?.outcome, "cancelled");
  assert.equal(ownerClosed?.cancel, null);
  assert.equal(settle({ ...open, phase: "approved", approval: approvalOf("aaa00010") }, { state: "cancelled" }, NOW + 5), undefined, "A34: approved dropped is not cancelled");
  assert.equal(settle({ ...open, phase: "dispatching", approval: approvalOf("aaa00011") }, { state: "cancelled" }, NOW + 5), undefined, "A34: dispatching dropped is not cancelled");
  assert.equal(settle({ ...open, phase: "approved", approval: approvalOf("aaa00012"), cancel: mark("stop_requested", "no") }, { state: "cancelled" }, NOW + 5)?.outcome, "cancelled", "A34: a recorded cancel closes it");
  assert.equal(settle(base, { state: "done" }, NOW + 5), undefined, "a closed record is left alone");

  // a replay also settles finished work before building its answer
  const wr = mkWorld();
  const replayKey = "replay-settled";
  const created = isOk(await wr.service.submit(wr.caller, wr.sid, replayKey, body()));
  const live = wr.store.request(created.id)!;
  assert.equal(wr.store.updateRequest({
    ...live, rev: live.rev + 1, phase: "dispatched", delivery: "typed", dispatchAt: NOW, approval: approvalOf("aaa00009"),
  }).ok, true);
  wr.setWork({ state: "done", recorded: true });
  const replay = isOk(await wr.service.submit(wr.caller, wr.sid, replayKey, body()));
  assert.equal(replay.state, "completed");
  const closed = wr.store.request(created.id)!;
  assert.equal(closed.phase, "closed");
  assert.equal(closed.outcome, "completed");
});

test("[w114e39fb-b6af] work takes AgentSession; undefined or throw is 503 busy for dispatched work and never settles", async () => {
  const w = mkWorld();
  const rec = w.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ccc00001") });
  let seenSession: AgentSession | undefined;
  let seenAssignment: string | undefined;
  w.setWorkFn((session, assignment) => {
    seenSession = session;
    seenAssignment = assignment;
    return { state: "working", recorded: true };
  });
  const view = isOk(await w.service.getRequest(w.caller, rec.id));
  assert.equal(view.state, "running");
  assert.deepEqual(seenSession, w.sessions[0]);
  assert.equal(seenAssignment, "ccc00001");

  w.setWorkFn(() => undefined);
  const b = isErr(await w.service.getRequest(w.caller, rec.id), "busy");
  assert.ok((b.retryAfterSeconds ?? 0) >= 1);
  assert.equal(w.store.request(rec.id)!.phase, "dispatched", "never settled from unreadable work");
  isErr(await w.service.cancel(w.caller, rec.id), "busy");
  assert.equal(w.calls.length, 0);
  w.setWorkFn(() => { throw new Error("boom"); });
  isErr(await w.service.getRequest(w.caller, rec.id), "busy");

  // A31/A34: one unreadable request counts as open and never blocks another client; it does not fail its own limit check as busy
  const before = w.store.requests().length;
  const other = w.addClient(IID2, { open: 3, perDay: 20 });
  const acceptedByOther = isOk(await w.service.submit(other.caller, w.sid, "work-unreadable-other", body()));
  assert.equal(acceptedByOther.state, "pending_approval");
  assert.equal(w.store.requests().length, before + 1);
  const tight = mkWorld({ limits: { open: 1, perDay: 20 } });
  tight.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ccc00009") });
  tight.setWorkFn(() => undefined);
  const tightOther = tight.addClient(IID2, { open: 3, perDay: 20 });
  const tightErr = isErr(await tight.service.submit(tight.caller, tight.sid, "over-open", body()), "rate-limited");
  assert.ok((tightErr.retryAfterSeconds ?? 0) >= 1);
  const tightOk = isOk(await tight.service.submit(tightOther.caller, tight.sid, "other-client", body()));
  assert.equal(tightOk.state, "pending_approval");
  // dispatched work facts without a state are unreadable too
  const w4 = mkWorld();
  const recNoState = w4.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ccc00010") });
  w4.setWorkFn(() => ({}));
  isErr(await w4.service.getRequest(w4.caller, recNoState.id), "busy");
  w4.setWorkFn(() => ({ state: "bogus" as never }));
  isErr(await w4.service.getRequest(w4.caller, recNoState.id), "busy");

  // replay of a dispatched request is busy too
  const w2 = mkWorld();
  const accepted = isOk(await w2.service.submit(w2.caller, w2.sid, "replay-work", body()));
  const live = w2.store.request(accepted.id)!;
  assert.equal(w2.store.updateRequest({
    ...live, rev: live.rev + 1, phase: "dispatched", delivery: "typed", dispatchAt: NOW, approval: approvalOf("ccc00002"),
  }).ok, true);
  w2.setWorkFn(() => undefined);
  isErr(await w2.service.submit(w2.caller, w2.sid, "replay-work", body()), "busy");

  // a queued record is readable without work facts: no busy, no settlement
  const w3 = mkWorld();
  const approved = w3.seed({ phase: "approved", approval: approvalOf("ccc00003") });
  w3.setWorkFn(() => undefined);
  const av = isOk(await w3.service.getRequest(w3.caller, approved.id));
  assert.equal(av.state, "queued");
  assert.equal(w3.store.request(approved.id)!.phase, "approved");
});

test("[w114e39fb-b6af] cancelRunning reauthorizes, reads fresh and builds the view itself", async () => {
  const w = mkWorld();
  const rec = w.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ddd00001") });
  w.setWork({ state: "working", recorded: true });
  w.setCancel(async () => {
    const cur = w.store.request(rec.id)!;
    assert.equal(w.store.updateRequest({
      ...cur, rev: cur.rev + 1, cancel: { at: NOW, by: "client", effect: "stop_not_delivered", stopped: "no" },
    }).ok, true);
    return { ok: true, status: 202 };
  });
  const r = await w.service.cancel(w.caller, rec.id);
  assert.equal(r.ok && r.status, 202);
  const view = isOk(r);
  assert.equal(view.state, "cancel_requested");
  assert.deepEqual(view.cancellation, { effect: "stop_not_delivered", stopped: "no" });

  // results are hidden by the service when the caller lacks results:read
  const w2 = mkWorld({ scopes: ["sessions:read", "requests:read", "requests:cancel"] });
  const rec2 = w2.seed({
    phase: "dispatched", delivery: "typed", approval: approvalOf("ddd00002"),
    releases: [{
      artifactId: ART, assignment: "ddd00002", version: 1, index: 0, sha256: "f".repeat(64), name: "report.md",
      size: 12, mediaType: "text/plain; charset=utf-8", releasedAt: NOW,
    }],
  });
  w2.setWork({ state: "working", recorded: true });
  w2.setCancel(async () => ({ ok: true, status: 200 }));
  const v2 = isOk(await w2.service.cancel(w2.caller, rec2.id));
  assert.deepEqual(v2.results, []);

  // revoked during cancelRunning -> 401, not the view
  const w3 = mkWorld();
  const rec3 = w3.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ddd00003") });
  w3.setWork({ state: "working", recorded: true });
  w3.setCancel(async () => { w3.store.revokeIntegration(IID, NOW); return { ok: true, status: 202 }; });
  isErr(await w3.service.cancel(w3.caller, rec3.id), "invalid-credential");

  // grant removed during cancelRunning -> 404
  const w4 = mkWorld();
  const rec4 = w4.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("ddd00004") });
  w4.setWork({ state: "working", recorded: true });
  w4.setCancel(async () => {
    w4.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
    return { ok: true, status: 202 };
  });
  isErr(await w4.service.cancel(w4.caller, rec4.id), "not-found");
});

test("[w114e39fb-b6af] A32: listSessions per-grant scope, cursor bound to the integration, denial cap per integration", async () => {
  const w = mkWorld({ sessions: ["shop", "docs"] });
  const docsSid = w.sessions.find((s) => s.name === "docs")!.sid;
  w.putIntegrations((f) => ({
    ...f, integrations: f.integrations.map((i) => ({
      ...i, grants: i.grants.map((g) => (g.sid === docsSid ? { ...g, scopes: ["requests:read"] as AgentScope[] } : g)),
    })),
  }));
  const listed = isOk(await w.service.listSessions(w.caller, 10, undefined));
  assert.deepEqual(listed.items.map((i) => i.name), ["shop"], "a grant without sessions:read is left out");
  w.putIntegrations((f) => ({
    ...f, integrations: f.integrations.map((i) => ({
      ...i, grants: i.grants.map((g) => ({ ...g, scopes: ["requests:read"] as AgentScope[] })),
    })),
  }));
  isErr(await w.service.listSessions(w.caller, 10, undefined), "insufficient-scope");

  const wc = mkWorld({ sessions: ["shop", "docs"] });
  const b = wc.addClient(IID2);
  const p1 = isOk(await wc.service.listSessions(wc.caller, 1, undefined));
  assert.notEqual(p1.nextCursor, null);
  isErr(await wc.service.listSessions(b.caller, 1, p1.nextCursor ?? undefined), "bad-request");
  const bp = isOk(await wc.service.listSessions(b.caller, 1, undefined));
  assert.equal(bp.items.length, 1);
  const forged = Buffer.from(JSON.stringify({ v: 1, i: IID2, n: "shop", s: wc.sid }), "utf8").toString("base64url");
  isErr(await wc.service.listSessions(wc.caller, 1, forged), "bad-request");
  const oldCur = Buffer.from(JSON.stringify({ v: 1, n: "shop", s: wc.sid }), "utf8").toString("base64url");
  isErr(await wc.service.listSessions(wc.caller, 1, oldCur), "bad-request");

  const wd = mkWorld();
  const created = isOk(await wd.service.submit(wd.caller, wd.sid, "keep-line", body()));
  const second = wd.addClient(IID2);
  const missing = `req_${"Z".repeat(22)}`;
  wd.setClock(NOW + 1);
  isErr(await wd.service.getRequest(wd.caller, missing), "not-found");
  isErr(await wd.service.getRequest(second.caller, missing), "not-found");
  const denials = (integration: string): number =>
    wd.audits.filter((a) => a.event === "denial" && a.fields?.action === "getRequest" && a.fields?.integration === integration).length;
  assert.equal(denials(IID), 1);
  assert.equal(denials(IID2), 1, "one client's denial does not hide another's");
  for (let i = 0; i < 720; i++) {
    wd.setClock(NOW + 10_000 + i * 10_000);
    await wd.service.getRequest(wd.caller, missing);
  }
  assert.equal(denials(IID) <= 41, true, `capped at 20 an hour, got ${denials(IID)}`);
  assert.equal(denials(IID) >= 40, true, `cap still writes the allowed lines, got ${denials(IID)}`);
  assert.equal(
    wd.store.readAudit().some((a) => a.event === "request_created" && a.fields.request === created.id),
    true,
    "earlier audit lines survive two hours of denials",
  );
  const beforeB = denials(IID2);
  wd.setClock(NOW + 20_000);
  isErr(await wd.service.getRequest(second.caller, missing), "not-found");
  assert.equal(denials(IID2), beforeB + 1);
});

test("[w114e39fb-b6af] changes during the sessions wait are refused for submit, get and cancel; decide runs before the await", async () => {
  const raceSubmit = async (mode: "revoke" | "grant" | "ended", code: "invalid-credential" | "not-found"): Promise<void> => {
    const w = mkWorld();
    let once = false;
    w.setOnSessions(() => {
      if (once) return;
      once = true;
      if (mode === "revoke") w.store.revokeIntegration(IID, NOW);
      else if (mode === "grant") w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
      else w.putIntegrations((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s, endedAt: NOW })) }));
    });
    isErr(await w.service.submit(w.caller, w.sid, "k-race", body()), code);
    assert.equal(w.store.requests().length, 0);
  };
  await raceSubmit("revoke", "invalid-credential");
  await raceSubmit("grant", "not-found");
  await raceSubmit("ended", "not-found");

  // no grant: decide refuses before any host session list
  const w0 = mkWorld();
  w0.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
  let calls = 0;
  w0.setOnSessions(() => { calls += 1; });
  isErr(await w0.service.submit(w0.caller, w0.sid, "k-no-grant", body()), "not-found");
  assert.equal(calls, 0);

  for (const mode of ["revoke", "grant", "ended"] as const) {
    for (const act of ["get", "cancel"] as const) {
      const w = mkWorld();
      const rec = w.seed({});
      let once = false;
      w.setOnSessions(() => {
        if (once) return;
        once = true;
        if (mode === "revoke") w.store.revokeIntegration(IID, NOW);
        else if (mode === "grant") w.putIntegrations((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, grants: [] })) }));
        else w.putIntegrations((f) => ({ ...f, sessions: f.sessions.map((s) => ({ ...s, endedAt: NOW })) }));
      });
      const r = act === "get" ? await w.service.getRequest(w.caller, rec.id) : await w.service.cancel(w.caller, rec.id);
      isErr(r, mode === "revoke" ? "invalid-credential" : "not-found");
      assert.equal(w.calls.length, 0);
    }
  }

  // missing scope gives 403 for submit, get and cancel
  const wm = mkWorld({ scopes: ["sessions:read"] });
  const rm = wm.seed({});
  isErr(await wm.service.submit(wm.caller, wm.sid, "k-scope", body()), "insufficient-scope");
  isErr(await wm.service.getRequest(wm.caller, rm.id), "insufficient-scope");
  isErr(await wm.service.cancel(wm.caller, rm.id), "insufficient-scope");
});

test("[w114e39fb-b6af] tombstone beats readiness; a self-revoke audit line is written when the save fails", async () => {
  const w = mkWorld();
  const accepted = isOk(await w.service.submit(w.caller, w.sid, "tomb-ready", body()));
  const live = w.store.request(accepted.id)!;
  assert.equal(w.store.updateRequest({ ...live, rev: live.rev + 1, phase: "closed", outcome: "completed", closedAt: NOW }).ok, true);
  assert.equal(w.store.tombstoneRequest(accepted.id, NOW).ok, true);
  w.setEligible("not_ready");
  isErr(await w.service.submit(w.caller, w.sid, "tomb-ready", body()), "idempotency-key-expired");
  isErr(await w.service.submit(w.caller, w.sid, "tomb-ready", body({ brief: "different" })), "idempotency-conflict");

  const f = mkWorld({
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE) throw new Error("disk full");
      writePrivateFile(dir, base, text, o);
    },
  });
  isErr(await f.service.selfRevoke(f.caller), "internal");
  const line = f.audits.find((a) => a.event === "credential_revoked");
  assert.ok(line !== undefined, "audit written although the disk save failed");
  assert.equal(line!.fields?.reason, "self_unsaved");
  assert.equal(f.store.unsaved(), true);
  isErr(await f.service.selfRevoke(f.caller), "invalid-credential");
});

test("[w114e39fb-b6af] 20 parallel submits with different keys and open 3 keep exactly 3 records", async () => {
  const w = mkWorld({ limits: { open: 3, perDay: 20 } });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => w.service.submit(w.caller, w.sid, `par-${i}`, body())));
  assert.equal(w.store.requests().length, 3);
  assert.equal(results.filter((r) => r.ok).length, 3);
  assert.equal(results.filter((r) => !r.ok && r.code === "rate-limited").length, 17);
});

test("[w114e39fb-b6af] two parallel cancels of one pending request answer the same recorded cancellation", async () => {
  const w = mkWorld();
  const a = isOk(await w.service.submit(w.caller, w.sid, "double-cancel", body()));
  const [r1, r2] = await Promise.all([w.service.cancel(w.caller, a.id), w.service.cancel(w.caller, a.id)]);
  assert.equal(r1.ok && r1.status, 200);
  assert.equal(r2.ok && r2.status, 200);
  assert.deepEqual(isOk(r1).cancellation, { effect: "withdrawn", stopped: "confirmed" });
  assert.deepEqual(isOk(r2).cancellation, { effect: "withdrawn", stopped: "confirmed" });
  const rec = w.store.request(a.id)!;
  assert.equal(rec.phase, "closed");
  assert.equal(rec.outcome, "cancelled");
  assert.equal(w.audits.filter((x) => x.event === "request_cancelled" && x.fields?.request === a.id).length, 1);
});

test("[w114e39fb-b6af] cancelled work settles the record and later reads stay cancelled", async () => {
  const w = mkWorld();
  const rec = w.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("fff00001") });
  w.setWork({ state: "cancelled", recorded: true });
  const view = isOk(await w.service.getRequest(w.caller, rec.id));
  assert.equal(view.state, "cancelled");
  assert.equal(view.terminal, true);
  const closed = w.store.request(rec.id)!;
  assert.equal(closed.phase, "closed");
  assert.equal(closed.outcome, "cancelled");
  assert.equal(closed.closedAt, NOW);
  const closedAudit = w.audits.filter((x) => x.event === "request_closed" && x.fields?.request === rec.id);
  assert.equal(closedAudit.length, 1);
  assert.equal(closedAudit[0]!.fields?.state, "cancelled");
  assert.equal(closedAudit[0]!.fields?.assignment, "fff00001");
  w.setWork({ state: "working", recorded: true });
  const again = await w.service.cancel(w.caller, rec.id);
  assert.equal(again.ok && again.status, 200);
  assert.equal(isOk(again).state, "cancelled");
  assert.equal(w.calls.length, 0);
  assert.equal(w.audits.filter((x) => x.event === "request_closed" && x.fields?.request === rec.id).length, 1, "closing writes one request_closed line");
});

test("[w114e39fb-b6af2] A34: closing clears the progress and writes one request_closed line", async () => {
  const w = mkWorld();
  const rec = w.seed({ phase: "dispatched", delivery: "typed", approval: approvalOf("eee00001") });
  w.setWork({ state: "done", recorded: true, progress: { partsDone: 3, partsTotal: 3 } });
  const view = isOk(await w.service.getRequest(w.caller, rec.id));
  assert.equal(view.state, "completed");
  assert.equal(view.progress, null, "a closed request shows no progress");
  const closed = w.store.request(rec.id)!;
  assert.equal(closed.phase, "closed");
  assert.equal(closed.outcome, "completed");
  const lines = w.audits.filter((x) => x.event === "request_closed" && x.fields?.request === rec.id);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.fields?.state, "completed");
  assert.equal(lines[0]!.fields?.integration, IID);
  assert.equal(lines[0]!.fields?.session, w.sid);
  assert.equal(lines[0]!.fields?.assignment, "eee00001");
  isOk(await w.service.getRequest(w.caller, rec.id));
  assert.equal(w.audits.filter((x) => x.event === "request_closed" && x.fields?.request === rec.id).length, 1);
});
