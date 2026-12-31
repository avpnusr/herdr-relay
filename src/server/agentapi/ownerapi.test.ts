// w114e39fb-b8a: the owner's side of the API (design 8, 11; A3, A33, A34). Real store in a temp dir.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { writePrivateFile } from "../privatefile.ts";
import {
  AGENTS_CHANGE_MAX_BYTES, AGENTS_REQUESTS_MAX, AGENTS_SESSIONS_MAX, AGENTS_AUDIT_MAX, AGENTS_FILES_MAX,
  parseAgentsChangeAnswer, parseAgentsServerMsg, type AgentsChangeAnswer, type AgentsClientMsg,
  type AgentsRequestMsg, type AgentsResultMsg, type AgentsStateMsg, type AgentsListen, type AgentsProxy,
  type AgentsReleasable, type AgentsAuditFieldKey, type AgentsAction,
} from "../../shared/agentui.ts";
import { NEW_REQUESTS_DAY_ALL, OPEN_REQUESTS_ALL, REQUEST_ID_RE } from "../../shared/agentapi.ts";
import {
  INTEGRATIONS_FILE, createAgentStore, type AgentIntegration, type AgentSession, type AgentStore,
  type IntegrationsFile, type RequestContent, type RequestRecord, type StoredRequestRecord,
} from "./store.ts";
import { approvalRequestDigest, type AgentApproval, type ApprovalOwner } from "./approval.ts";
import { issueToken, verifyToken } from "./tokens.ts";
import { assignmentPayloadDigest } from "./service.ts";
import { fsStatDir, type StatDir } from "./identity.ts";
import { ensureQueueDir, queueDir } from "../queuefile.ts";
import {
  createOwnerApi, type OwnerApiDeps, type OwnerGrantableSession, type OwnerReleaser, type OwnerSwitch,
  type OwnerSwitchResult,
} from "./ownerapi.ts";

const UID = process.getuid?.() ?? 0;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const LOGIN_FP = "e".repeat(64);
const OLD_LOGIN_FP = "d".repeat(64);
const OWNER_LOGIN = "a".repeat(8);
const LOGIN_TOKEN = "login-SENTINEL-w114";
const TOKEN_TOKEN = "sk-SENTINEL-w114";
const SID = `ses_${"A".repeat(22)}`;
const SID2 = `ses_${"B".repeat(22)}`;
const SID_NEW = `ses_${"N".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const IID2 = `int_${"D".repeat(22)}`;
const RID = `req_${"R".repeat(22)}`;
const RID2 = `req_${"S".repeat(22)}`;
const ASSIGN = "0a1b2c3d";
const SHA = "9".repeat(64);

const roots: string[] = [];
after(() => {
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignored */ }
  }
});
const tmp = (prefix: string): string => {
  const dir = tmpDir(prefix);
  chmodSync(dir, 0o700);
  roots.push(dir);
  return dir;
};
const putFile = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
};
const content = (over: Partial<RequestContent> = {}): RequestContent => ({
  title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", priority: "normal", review: true,
  ...over,
});
const session = (over: Partial<AgentSession> = {}): AgentSession => ({
  sid: SID, name: "shop", dir: "/home/shop", ino: "202", birthNs: "1700000000000000000", endedAt: null,
  ...over,
});
const integration = (over: Partial<AgentIntegration> = {}): AgentIntegration => ({
  id: IID, label: "My assistant", createdAt: NOW, expiresAt: NOW + 300 * DAY, revokedAt: null, rev: 1,
  credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential],
  grants: [{ sid: SID, scopes: ["sessions:read", "requests:create"], at: NOW }],
  limits: { open: 3, perDay: 20 },
  ...over,
});
const file = (over: Partial<IntegrationsFile> = {}): IntegrationsFile => ({
  v: 1, on: true, remote: false, loginFp: LOGIN_FP,
  listen: { port: 8790, publicName: "relay.example.test", proxies: ["10.0.0.2"] },
  sessions: [session()],
  integrations: [integration()],
  ...over,
});
const requestRecord = (over: Partial<RequestRecord> = {}, c: RequestContent = content()): RequestRecord => ({
  v: 1, id: RID, rev: 1, integration: IID, sid: SID, createdAt: NOW, expiresAt: NOW + 72 * HOUR, closedAt: null,
  key: "b".repeat(64), payload: assignmentPayloadDigest(c), content: c, phase: "pending", outcome: null,
  approval: null, dispatchAt: null, delivery: null, cancel: null, releases: [],
  ...over,
});
const storedRequest = (r: RequestRecord): StoredRequestRecord => {
  const { content: _c, ...head } = r;
  return head;
};
const statDir: StatDir = () => ({ ino: 202n, birthNs: 1700000000000000000n, directory: true });

const mkFakeApproval = (store: AgentStore) => {
  const calls: { fn: string; args: unknown[]; scope?: unknown }[] = [];
  const res: {
    approve: unknown; reject: unknown; resolve: unknown; ownerStop: unknown;
    dropUnsent: { dropped: number; pending: number; expired: number; failed: number };
  } = {
    approve: { ok: true, value: { record: storedRequest(requestRecord()), assignment: null } },
    reject: { ok: true, value: { record: storedRequest(requestRecord()), assignment: null } },
    resolve: { ok: true, value: { record: storedRequest(requestRecord()), assignment: null } },
    ownerStop: { ok: true, value: { status: 202 } },
    dropUnsent: { dropped: 0, pending: 0, expired: 0, failed: 0 },
  };
  const approval: AgentApproval = {
    gate: {
      ready: () => true,
      commit: () => ({ ok: false, refusal: "end" }),
      stillAllowed: () => false,
      outcome: () => {},
      dropped: () => {},
      reviewAllowed: () => false,
    },
    cancelRunning: async () => ({ ok: true, status: 202 }),
    approve: async (...args: unknown[]) => { calls.push({ fn: "approve", args }); return res.approve as never; },
    reject: async (...args: unknown[]) => { calls.push({ fn: "reject", args }); return res.reject as never; },
    resolve: async (...args: unknown[]) => { calls.push({ fn: "resolve", args }); return res.resolve as never; },
    ownerStop: async (...args: unknown[]) => { calls.push({ fn: "ownerStop", args }); return res.ownerStop as never; },
    ownerActions: (rec: StoredRequestRecord) => {
      const acts: AgentsAction[] = [];
      if (rec.phase === "pending") {
        const content = store.requestContent(rec.id);
        const integration = store.integrations()?.integrations.find((i) => i.id === rec.integration);
        acts.push("reject");
        if (content !== undefined && assignmentPayloadDigest(content) === rec.payload
          && integration !== undefined && integration.revokedAt === null) acts.push("approve");
      } else if (rec.phase === "dispatched") acts.push("stop");
      else if (rec.phase === "held") acts.push("close");
      else if (rec.phase === "closed" && rec.outcome === "failed") acts.push("running", "again", "close");
      return acts;
    },
    dropUnsent: (scope, reason) => { calls.push({ fn: "dropUnsent", args: reason !== undefined ? [reason] : [], scope }); return res.dropUnsent; },
    recover: () => ({ settled: 0, closed: 0, held: 0, dropped: 0, pending: 0, failed: 0 }),
    tick: () => ({ settled: 0, closed: 0, held: 0, dropped: 0, pending: 0, failed: 0 }),
    reviewAllowed: () => false,
  };
  return { approval, calls, res };
};

const mkFakeSwitch = () => {
  const calls: { fn: string; arg?: unknown }[] = [];
  const res: { on: OwnerSwitchResult; off: OwnerSwitchResult; restart: OwnerSwitchResult } = {
    on: { ok: true }, off: { ok: true }, restart: { ok: true },
  };
  let paused: unknown = undefined;
  const sw: OwnerSwitch = {
    on: async (fp) => { calls.push({ fn: "on", arg: fp }); return res.on; },
    off: async () => { calls.push({ fn: "off" }); return res.off; },
    paused: () => paused as never,
    restartListener: async (listen) => { calls.push({ fn: "restartListener", arg: listen }); return res.restart; },
  };
  return { sw, calls, res, setPaused: (v: unknown) => { paused = v; } };
};

const mkFakeRelease = () => {
  const calls: { fn: string; arg?: unknown }[] = [];
  const res: { add: { ok: true } | { ok: false; code: string }; withdraw: { ok: true } | { ok: false; code: string } } = {
    add: { ok: true }, withdraw: { ok: true },
  };
  let files: readonly AgentsReleasable[] = [];
  const release: OwnerReleaser = {
    add: async (input) => { calls.push({ fn: "add", arg: input }); return res.add; },
    withdraw: async (input) => { calls.push({ fn: "withdraw", arg: input }); return res.withdraw; },
    files: () => files,
  };
  return { release, calls, res, setFiles: (f: readonly AgentsReleasable[]) => { files = f; } };
};

const mkFx = (opts: { file?: IntegrationsFile | null; writePrivate?: Parameters<typeof createAgentStore>[0]["writePrivate"] } = {}) => {
  const configDir = tmp("hw-b8a-cfg-");
  const dataDir = tmp("hw-b8a-data-");
  const initial = opts.file === undefined ? file() : opts.file;
  if (initial !== null) putFile(join(configDir, INTEGRATIONS_FILE), JSON.stringify(initial) + "\n");
  let clock = NOW;
  const store = createAgentStore({
    configDir, dataDir, now: () => clock,
    ...(opts.writePrivate !== undefined ? { writePrivate: opts.writePrivate } : {}),
  });
  const ap = mkFakeApproval(store);
  const sw = mkFakeSwitch();
  const rel = mkFakeRelease();
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const choices: OwnerGrantableSession[] = [
    { name: "shop", ready: true, projectDir: "/home/shop", herdrDir: "/home/shop/herdr" },
  ];
  let loginFp = LOGIN_FP;
  let verified = new Set<string>([LOGIN_TOKEN]);
  const verifyCalls: string[] = [];
  let proxy: AgentsProxy = { address: "127.0.0.1", usable: false, why: "loopback" };
  let workFacts: OwnerApiDeps["work"] = undefined;
  let reviewers: OwnerApiDeps["reviewers"] = undefined;
  let stat: StatDir = statDir;
  let corr = 0;
  const deps = (over: Partial<OwnerApiDeps> = {}): OwnerApiDeps => ({
    store: () => store, approval: ap.approval, now: () => clock,
    loginFp: () => loginFp,
    verifyLoginToken: (token) => { verifyCalls.push(token); return verified.has(token); },
    sessions: () => choices,
    proxy: () => proxy,
    switch: sw.sw,
    release: rel.release,
    ...(workFacts !== undefined ? { work: workFacts } : {}),
    ...(reviewers !== undefined ? { reviewers } : {}),
    stat, uid: UID,
    log: (event, fields) => { logs.push({ event, fields }); },
    newCorrelation: () => `b8a-corr-${++corr}`,
    newIntegrationId: () => `int_${randomBytes(16).toString("base64url")}`,
    ...over,
  });
  const api = (over: Partial<OwnerApiDeps> = {}) => {
    const real = createOwnerApi(deps(over));
    return {
      state: () => real.state(),
      message: (m: AgentsClientMsg, login = OWNER_LOGIN) => real.message(m, login),
      change: (b: unknown, login = OWNER_LOGIN) => real.change(b, login),
    };
  };
  const initFile = (f: IntegrationsFile): void => {
    const w = store.initializeIntegrations(f);
    assert.equal(w.ok, true, JSON.stringify(w));
  };
  const counter = (): number => (store.integrations() as unknown as { counter?: number } | undefined)?.counter ?? 0;
  const put = (mut: (f: IntegrationsFile) => IntegrationsFile): void => {
    const cur = store.integrations();
    assert.notEqual(cur, undefined);
    assert.equal(store.putIntegrations(mut(cur as IntegrationsFile), counter()).ok, true);
  };
  const addRequest = (over: Partial<RequestRecord> = {}, c: RequestContent = content()): StoredRequestRecord => {
    const rec = requestRecord(over, c);
    const w = store.createRequest(rec);
    assert.equal(w.ok, true, JSON.stringify(w));
    return storedRequest(rec);
  };
  return {
    configDir, dataDir, store, ap, sw, rel, logs, choices, verifyCalls,
    get clock() { return clock; }, setClock: (t: number) => { clock = t; },
    get loginFp() { return loginFp; }, setLoginFp: (v: string) => { loginFp = v; },
    setVerified: (v: Set<string>) => { verified = v; },
    setProxy: (v: AgentsProxy) => { proxy = v; },
    setWorkFacts: (v: OwnerApiDeps["work"]) => { workFacts = v; },
    setReviewers: (v: OwnerApiDeps["reviewers"]) => { reviewers = v; },
    setStat: (v: StatDir) => { stat = v; },
    api, deps, counter, put, initFile, addRequest,
  };
};

type Fx = ReturnType<typeof mkFx>;
const parsedState = (api: ReturnType<Fx["api"]>): AgentsStateMsg => {
  const raw = JSON.stringify(api.state());
  const p = parseAgentsServerMsg(raw);
  assert.ok(p !== undefined && p.t === "agents.state", raw.slice(0, 500));
  assert.deepEqual(p, api.state());
  return p;
};
const parsedMessage = (msg: unknown): AgentsStateMsg | AgentsRequestMsg | AgentsResultMsg => {
  const raw = JSON.stringify(msg);
  const p = parseAgentsServerMsg(raw);
  assert.ok(p !== undefined, raw.slice(0, 500));
  return p;
};
const parsedAnswer = (a: AgentsChangeAnswer): AgentsChangeAnswer => {
  const raw = JSON.stringify(a);
  const p = parseAgentsChangeAnswer(raw);
  assert.ok(p !== undefined, raw.slice(0, 500));
  return p;
};
const noSecret = (text: string, secrets: readonly string[] = [TOKEN_TOKEN, LOGIN_TOKEN]): void => {
  for (const s of secrets) assert.equal(text.includes(s), false, `secret leaked: ${s}`);
};
const changeBody = (b: { loginToken?: string; change: unknown }): string => JSON.stringify({ loginToken: LOGIN_TOKEN, ...b });
const callMsg = (api: ReturnType<Fx["api"]>, msg: AgentsClientMsg) => api.message(msg);

test("[w114e39fb-b8a] state: recorded facts only, caps, open requests first, parsed and token free", () => {
  const fx = mkFx({ file: null });
  // Build the file first, then create the store so the fixture stays a real store.
  const base = file({
    integrations: [
      integration(),
      integration({ id: IID2, label: "Other", grants: [], limits: { open: 1, perDay: 5 }, credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential] }),
    ],
  });
  fx.initFile(base);
  // 52 requests: one closed, 51 open; the parser must keep 50 open ones and set more.
  for (let i = 0; i < 52; i++) {
    const id = `req_${String(i).padStart(22, "0")}`;
    fx.addRequest(i === 0
      ? { id, phase: "closed", outcome: "completed", closedAt: NOW - 1000 }
      : { id, key: `${(i + 1).toString(16).padStart(64, "0")}` });
  }
  fx.store.recordUse(base.integrations[0]!.credentials[0]!.lookup, "loopback", NOW - 100);
  fx.sw.setPaused({ paused: "port_in_use", notice: "foreign_change" });
  // 105 audit rows, oldest to newest; the newest has a too-long reason and must be dropped by the parser, not refuse the message.
  for (let i = 0; i < 105; i++) {
    assert.equal(fx.store.appendAudit({
      at: NOW - 100_000 + i,
      event: "request_created",
      correlationId: `corr-${i}`,
      fields: { integration: IID, session: SID, request: RID, state: "pending_approval" },
    }).ok, true);
  }
  assert.equal(fx.store.appendAudit({
    at: NOW, event: "request_cancelled", correlationId: "corr-long",
    fields: { integration: IID, session: SID, request: RID, reason: "x".repeat(40) },
  }).ok, true);

  // sessions list: cap at 100 and only valid grantable sessions
  for (let i = 0; i < 105; i++) fx.choices.push({ name: `sess-${i}`, ready: i % 2 === 0, projectDir: "/p", herdrDir: "/p/h" });
  const state = parsedState(fx.api());
  assert.equal(state.t, "agents.state");
  assert.equal(state.on, true);
  assert.equal(state.paused, "port_in_use");
  assert.equal(state.notice, "foreign_change");
  assert.deepEqual(state.proxy, { address: "127.0.0.1", usable: false, why: "loopback" });
  assert.equal(state.listen?.port, 8790);
  assert.equal(state.limits.openAll, OPEN_REQUESTS_ALL);
  assert.equal(state.limits.perDayAll, NEW_REQUESTS_DAY_ALL);
  assert.equal(state.limits.openNow, 51);
  assert.equal(state.limits.dayNow, 52);
  assert.equal(state.integrations.length, 2);
  const it = state.integrations[0]!;
  assert.equal(it.id, IID);
  assert.equal(it.rev, 1);
  assert.equal(it.expiresAt, Math.min(NOW + 300 * DAY, NOW + 90 * DAY), "earlier of integration and current token end");
  assert.equal(it.openNow, 51);
  assert.equal(it.dayNow, 52);
  assert.deepEqual(it.lastUse, { at: NOW - 100, peer: "loopback" });
  assert.equal(it.grants[0]!.state, "ready");
  assert.equal(state.integrations[1]!.grants.length, 0);
  assert.equal(state.sessions.length, AGENTS_SESSIONS_MAX);
  assert.equal(state.sessions[0]!.name, "shop");
  assert.equal(state.requests.length, AGENTS_REQUESTS_MAX);
  assert.equal(state.more, true);
  assert.equal(state.requests.some((r) => r.id === `req_${String(0).padStart(22, "0")}`), false, "closed request dropped before open ones");
  assert.equal(state.requests.every((r) => r.state === "pending_approval"), true);
  assert.equal(state.audit.length, AGENTS_AUDIT_MAX);
  assert.equal(state.audit[0]!.correlationId, "corr-104", "newest first");
  assert.equal(state.audit.some((a) => a.correlationId === "corr-long"), false, "a bad audit row is dropped, not the state");
  noSecret(JSON.stringify(state));
});

test("[w114e39fb-b8a] state: missing store, corrupt store and unsaved flag", () => {
  // Before the first turn on: no listen, no paused, proxy default facts.
  const missing = mkFx({ file: null });
  const s0 = parsedState(missing.api());
  assert.equal(s0.on, false);
  assert.equal(s0.listen, undefined);
  assert.equal(s0.paused, undefined);
  assert.equal(s0.integrations.length, 0);
  assert.deepEqual(s0.proxy, { address: "127.0.0.1", usable: false, why: "loopback" });

  // Unreadable/corrupt files: paused files, still a parsed state.
  const corrupt = mkFx({ file: null });
  putFile(join(corrupt.configDir, INTEGRATIONS_FILE), "{not json");
  const c = createAgentStore({ configDir: corrupt.configDir, dataDir: corrupt.dataDir, now: () => NOW });
  const sc = parsedState(corrupt.api({ store: () => c }));
  assert.equal(sc.on, false);
  assert.equal(sc.paused, "files");
  assert.equal(sc.listen, undefined);

  // A change that holds in memory but could not be saved sets unsaved.
  let fail = true;
  const fs = mkFx({
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  const r = fs.store.revokeIntegration(IID, NOW);
  assert.equal(r.ok, false);
  const su = parsedState(fs.api());
  assert.equal(su.unsaved, true);
  assert.equal(su.integrations.find((i) => i.id === IID)?.revokedAt, NOW);
  fail = false;
});

test("[w114e39fb-b8b] release is offered only for a living, not revoked, not expired assistant", async () => {
  const one = async (integ: Partial<AgentIntegration>, delta = 0) => {
    const fx = mkFx({ file: file({ integrations: [integration(integ)] }) });
    fx.setClock(NOW + delta);
    const rec = fx.addRequest({
      phase: "closed", outcome: "completed", closedAt: NOW - 100,
      approval: { digest: "d".repeat(64), at: NOW - 200, login: OWNER_LOGIN, assignment: ASSIGN, closeApproval: false, reviewer: null },
    });
    fx.rel.setFiles([{ assignment: ASSIGN, version: 1, index: 0, hash: SHA, name: "report.md", size: 10 }]);
    const msg = parsedMessage(await fx.api().message({ t: "agents.request", id: rec.id })) as AgentsRequestMsg;
    assert.equal(msg.t, "agents.request");
    return msg;
  };
  const living = await one({});
  assert.ok(living.actions.includes("release"));
  assert.equal(living.requiredAction, "owner_release");
  const revoked = await one({ revokedAt: NOW - 50 });
  assert.equal(revoked.actions.includes("release"), false);
  const expired = await one({ expiresAt: NOW + 100 }, 200);
  assert.equal(expired.actions.includes("release"), false);
});

test("[w114e39fb-b10] files that cannot be known are not \"no files\"", async () => {
  const fx = mkFx({ file: file({ integrations: [integration({})] }) });
  const rec = fx.addRequest({
    phase: "closed", outcome: "completed", closedAt: NOW - 100,
    approval: { digest: "d".repeat(64), at: NOW - 200, login: OWNER_LOGIN, assignment: ASSIGN, closeApproval: false, reviewer: null },
  });
  fx.rel.setFiles(undefined as never);
  const msg = parsedMessage(await fx.api().message({ t: "agents.request", id: rec.id })) as AgentsRequestMsg;
  assert.deepEqual([msg.files, msg.more], [[], true]);
});

test("[w114e39fb-b8a] agents.request: full view, digest exactly with approve, files/releases/reviewers, lost text", async () => {
  const fx = mkFx();
  const rec = fx.addRequest({
    approval: null,
    releases: [
      {
        artifactId: `art_${"A".repeat(22)}`, assignment: ASSIGN, version: 1, index: 0, sha256: SHA,
        name: "rounding.md", size: 2048, mediaType: "text/plain; charset=utf-8", releasedAt: NOW - 1000,
      },
      {
        artifactId: `art_${"B".repeat(22)}`, assignment: ASSIGN, version: 1, index: 1, sha256: SHA,
        name: `hrat_0123456789abcdef_${"A".repeat(43)}`, size: 10, mediaType: "text/plain", releasedAt: NOW - 900,
      },
      {
        artifactId: `art_${"C".repeat(22)}`, assignment: ASSIGN, version: 1, index: 2, sha256: SHA,
        name: "old.txt", size: 5, mediaType: "text/plain", releasedAt: NOW - 800, withdrawnAt: NOW - 500,
      },
    ],
  });
  fx.rel.setFiles([
    { assignment: ASSIGN, version: 1, index: 0, hash: SHA, name: "old-a.md", size: 10 },
    { assignment: ASSIGN, version: 2, index: 0, hash: SHA, name: "new-b.md", size: 20 },
    { assignment: ASSIGN, version: 2, index: 1, hash: SHA, name: `badhrat_0123456789abcdef_${"A".repeat(43)}`, size: 1 },
  ]);
  fx.setReviewers(() => [
    { key: "reviewer", name: "Remy", role: "Reviewer" },
    { key: "reviewer", name: "Dup", role: "Reviewer" },
    { key: "bad", name: `xhrat_0123456789abcdef_${"A".repeat(43)}`, role: "R" },
    { key: "backend", name: "Kit", role: "Dev" },
  ]);
  const api = fx.api();
  const msg = parsedMessage(await api.message({ t: "agents.request", id: rec.id })) as AgentsRequestMsg;
  assert.equal(msg.t, "agents.request");
  assert.equal(msg.id, rec.id);
  assert.equal(msg.state, "pending_approval");
  assert.equal(msg.integration, IID);
  assert.equal(msg.label, "My assistant");
  assert.equal(msg.session, "shop");
  assert.deepEqual(msg.content, content());
  assert.equal(msg.digest, approvalRequestDigest(rec, content(), 1));
  assert.deepEqual(msg.actions, ["approve", "reject"]);
  assert.equal(msg.requiredAction, "owner_approval");
  assert.equal(msg.delivery, null);
  assert.equal(msg.expiresAt, NOW + 72 * HOUR);
  assert.equal(msg.files.length, 2, "invalid file name dropped and the parser sorts newest version first");
  assert.equal(msg.files[0]!.version, 2);
  assert.equal(msg.more, true);
  assert.equal(msg.releases.length, 2, "the unshowable release is left out");
  assert.equal(msg.releases.some((r) => r.withdrawnAt === NOW - 500), true);
  assert.deepEqual(msg.reviewers, [{ key: "reviewer", name: "Remy", role: "Reviewer" }, { key: "backend", name: "Kit", role: "Dev" }]);
  noSecret(JSON.stringify(msg));

  // Lost stored text: content null, no approve, no digest.
  writeFileSync(join(fx.dataDir, "agent-api", "requests", `${rec.id}.json`), "damaged\n", { mode: 0o600 });
  const lost = parsedMessage(await api.message({ t: "agents.request", id: rec.id })) as AgentsRequestMsg;
  assert.equal(lost.t, "agents.request");
  assert.equal(lost.content, null);
  assert.equal(lost.digest, undefined);
  assert.equal(lost.actions.includes("approve"), false);
  assert.equal(lost.actions.includes("reject"), true);
  assert.equal("digest" in lost, false);

  // Unknown request: result with the id.
  const miss = parsedMessage(await api.message({ t: "agents.request", id: `req_${"Z".repeat(22)}` })) as AgentsResultMsg;
  assert.equal(miss.t, "agents.result");
  assert.equal(miss.ok, false);
  if (!miss.ok) {
    assert.equal(miss.code, "not_found");
    assert.equal(miss.id, `req_${"Z".repeat(22)}`);
  }
});

test("[w114e39fb-b8a] message: actions call approval/release with owner and map codes", async () => {
  const fx = mkFx();
  const api = fx.api();
  const rec = fx.addRequest();
  const owner: ApprovalOwner = { kind: "owner", login: OWNER_LOGIN, fresh: false };

  const a = parsedMessage(await callMsg(api, {
    t: "agents.approve", op: "0000000000000001", id: rec.id, rev: rec.rev, digest: "4".repeat(64),
    closeApproval: true, reviewer: "reviewer",
  })) as AgentsResultMsg;
  assert.deepEqual(a, { t: "agents.result", ok: true, op: "0000000000000001" });
  const call = fx.ap.calls.find((c) => c.fn === "approve")!;
  assert.deepEqual(call.args.slice(0, 4), [owner, rec.id, rec.rev, "4".repeat(64)]);
  assert.deepEqual(call.args[4], { review: true, reviewer: "reviewer", askBeforeClose: true });

  const r = await callMsg(api, { t: "agents.reject", op: "0000000000000002", id: rec.id, rev: rec.rev });
  assert.deepEqual(parsedMessage(r), { t: "agents.result", ok: true, op: "0000000000000002" });
  assert.deepEqual(fx.ap.calls.find((c) => c.fn === "reject")!.args, [owner, rec.id, rec.rev]);

  const res = await callMsg(api, { t: "agents.resolve", op: "0000000000000003", id: rec.id, rev: rec.rev, how: "again" });
  assert.deepEqual(parsedMessage(res), { t: "agents.result", ok: true, op: "0000000000000003" });
  assert.deepEqual(fx.ap.calls.find((c) => c.fn === "resolve")!.args, [owner, rec.id, rec.rev, "again"]);

  // Error codes from approval are passed through; a released error unknown to the contract becomes failed.
  fx.ap.res.approve = { ok: false, code: "changed", reason: "digest" };
  const bad = parsedMessage(await callMsg(api, {
    t: "agents.approve", op: "0000000000000004", id: rec.id, rev: rec.rev, digest: "4".repeat(64), closeApproval: false,
  })) as AgentsResultMsg;
  assert.equal(bad.ok, false);
  if (!bad.ok) { assert.equal(bad.code, "changed"); assert.equal(bad.op, "0000000000000004"); }

  // release / unrelease: absent => failed
  const noRel = mkFx();
  const apiNoRel = noRel.api({ release: undefined });
  const recNoRel = noRel.addRequest();
  const addNone = parsedMessage(await callMsg(apiNoRel, {
    t: "agents.release", op: "0000000000000005", id: recNoRel.id, rev: recNoRel.rev,
    files: [{ assignment: ASSIGN, version: 1, index: 0, hash: SHA }],
  })) as AgentsResultMsg;
  assert.equal(addNone.ok, false);
  if (!addNone.ok) assert.equal(addNone.code, "failed");
  const wdNone = parsedMessage(await callMsg(apiNoRel, {
    t: "agents.unrelease", op: "0000000000000006", id: recNoRel.id, artifact: `art_${"A".repeat(22)}`,
  })) as AgentsResultMsg;
  assert.equal(wdNone.ok, false);
  if (!wdNone.ok) assert.equal(wdNone.code, "failed");

  // injected functions capture the request, owner, rev, files and artifact
  const add = parsedMessage(await callMsg(api, {
    t: "agents.release", op: "0000000000000007", id: rec.id, rev: 5,
    files: [{ assignment: ASSIGN, version: 1, index: 0, hash: SHA }],
  })) as AgentsResultMsg;
  assert.equal(add.ok, true);
  assert.deepEqual(fx.rel.calls.find((c) => c.fn === "add")!.arg, {
    owner, requestId: rec.id, rev: 5, files: [{ assignment: ASSIGN, version: 1, index: 0, hash: SHA }],
  });
  fx.rel.res.add = { ok: false, code: "full" };
  const addErr = parsedMessage(await callMsg(api, {
    t: "agents.release", op: "0000000000000008", id: rec.id, rev: 5,
    files: [{ assignment: ASSIGN, version: 1, index: 0, hash: SHA }],
  })) as AgentsResultMsg;
  assert.equal(addErr.ok, false);
  if (!addErr.ok) assert.equal(addErr.code, "full");
  fx.rel.res.add = { ok: false, code: "something-else" };
  const addOdd = parsedMessage(await callMsg(api, {
    t: "agents.release", op: "0000000000000009", id: rec.id, rev: 5,
    files: [{ assignment: ASSIGN, version: 1, index: 0, hash: SHA }],
  })) as AgentsResultMsg;
  assert.equal(addOdd.ok, false);
  if (!addOdd.ok) assert.equal(addOdd.code, "failed");

  const wd = parsedMessage(await callMsg(api, {
    t: "agents.unrelease", op: "000000000000000a", id: rec.id, artifact: `art_${"A".repeat(22)}`,
  })) as AgentsResultMsg;
  assert.equal(wd.ok, true);
  assert.deepEqual(fx.rel.calls.find((c) => c.fn === "withdraw")!.arg, {
    owner, requestId: rec.id, artifactId: `art_${"A".repeat(22)}`,
  });

  // stop: approval.ownerStop with a fixed correlation and current clock
  const st = parsedMessage(await callMsg(api, { t: "agents.stop", op: "000000000000000b", id: rec.id })) as AgentsResultMsg;
  assert.deepEqual(st, { t: "agents.result", ok: true, op: "000000000000000b" });
  const stopCall = fx.ap.calls.find((c) => c.fn === "ownerStop")!;
  assert.deepEqual(stopCall.args[0], owner);
  assert.equal(stopCall.args[1], rec.id);
  const stopOpts = stopCall.args[2] as { correlationId: string; now: number };
  assert.match(stopOpts.correlationId, /^b8a-corr-/);
  assert.equal(stopOpts.now, NOW);
  fx.ap.res.ownerStop = { ok: false, code: "not_ready", reason: "session" };
  const stopBad = parsedMessage(await callMsg(api, { t: "agents.stop", op: "000000000000000c", id: rec.id })) as AgentsResultMsg;
  assert.equal(stopBad.ok, false);
  if (!stopBad.ok) assert.equal(stopBad.code, "not_ready");

  // sub answers the state
  const sub = parsedMessage(await callMsg(api, { t: "agents.sub" })) as AgentsStateMsg;
  assert.equal(sub.t, "agents.state");
  noSecret(JSON.stringify([a, r, res, add, wd, st, sub]));
});


const act = async (api: ReturnType<Fx["api"]>, msg: AgentsClientMsg): Promise<AgentsResultMsg> => {
  const m = parsedMessage(await callMsg(api, msg)) as AgentsResultMsg;
  return m;
};

test("[w114e39fb-b8a] narrow: refuses every growth, reduces and bumps rev, double tap ok before rev, ends dropped", async () => {
  const fx = mkFx({
    file: file({
      sessions: [session(), session({ sid: SID2, name: "docs", dir: "/home/docs" })],
      integrations: [integration({
        grants: [
          { sid: SID, scopes: ["sessions:read", "requests:create"], at: NOW },
          { sid: SID2, scopes: ["requests:create"], at: NOW },
        ],
      })],
    }),
  });
  const api = fx.api();
  const base: IntegrationsFile = fx.store.integrations() as IntegrationsFile;
  const audits0 = fx.store.readAudit(NOW).length;
  const growth = [
    // new sid
    { grants: [{ sid: SID, scopes: ["sessions:read"] }, { sid: SID_NEW, scopes: ["requests:create"] }] },
    // extra scope on an existing grant
    { grants: [{ sid: SID, scopes: ["sessions:read", "requests:create", "results:read"] }] },
    // higher limits
    { limits: { open: 4, perDay: 20 } },
    // later expiry than the earlier shown end (token end 90 days, integration 300)
    { expiresAt: NOW + 120 * DAY },
  ];
  for (let i = 0; i < growth.length; i++) {
    const m = await act(api, { t: "agents.narrow", op: `000000000000001${i}`, integration: IID, rev: 1, ...growth[i] } as AgentsClientMsg);
    assert.equal(m.ok, false, `growth ${i}: ${JSON.stringify(m)}`);
    if (!m.ok) assert.equal(m.code, "changed", `growth ${i}`);
  }
  assert.deepEqual(fx.store.integrations(), base, "nothing written by refused growths");
  assert.equal(fx.store.readAudit(NOW).length, audits0, "no audit for refused growths");

  // a real reduction: one grant removed, one scope removed, limits lower, earlier end
  const narrow: AgentsClientMsg = {
    t: "agents.narrow", op: "0000000000000020", integration: IID, rev: 1,
    grants: [{ sid: SID, scopes: ["sessions:read"] }], limits: { open: 2, perDay: 10 }, expiresAt: NOW + 30 * DAY,
  };
  assert.deepEqual(await act(api, narrow), { t: "agents.result", ok: true, op: "0000000000000020" });
  const after = fx.store.integrations()!;
  const it = after.integrations[0]!;
  assert.equal(it.rev, 2, "any narrow that changes something raises rev");
  assert.deepEqual(it.grants, [{ sid: SID, scopes: ["sessions:read"], at: NOW }]);
  assert.deepEqual(it.limits, { open: 2, perDay: 10 });
  assert.equal(it.expiresAt, NOW + 30 * DAY);
  const state = parsedState(api);
  assert.equal(state.integrations[0]!.rev, 2);
  assert.equal(state.integrations[0]!.expiresAt, NOW + 30 * DAY);
  const audits = fx.store.readAudit(NOW);
  assert.ok(audits.length > audits0);
  assert.ok(audits.some((a) => a.event === "grant_removed" && a.fields.session === SID2));
  assert.ok(audits.some((a) => a.event === "integration_changed" && a.fields.action === "narrowIntegration"));
  assert.ok(!fx.ap.calls.some((c) => c.fn === "dropUnsent"), "narrow bumps rev so the gate re-checks; it does not expire pending requests itself");

  // double tap with the old rev and the same values: ok before comparing rev, no write, no audit
  const auditCount = audits.length;
  const op2 = { ...narrow, op: "0000000000000021" } as AgentsClientMsg;
  assert.deepEqual(await act(api, op2), { t: "agents.result", ok: true, op: "0000000000000021" });
  assert.deepEqual(fx.store.integrations(), after);
  assert.equal(fx.store.readAudit(NOW).length, auditCount);
  // old rev with a further reduction: changed
  const stale = await act(api, { ...narrow, op: "0000000000000022", limits: { open: 1, perDay: 10 } } as AgentsClientMsg);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.code, "changed");

  // limits alone through narrow also raise rev (binding f1-rev1-2)
  const fx2 = mkFx();
  const api2 = fx2.api();
  const r = await act(api2, { t: "agents.narrow", op: "0000000000000023", integration: IID, rev: 1, limits: { open: 2, perDay: 20 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fx2.store.integrations()!.integrations[0]!.rev, 2);
  assert.deepEqual(fx2.store.integrations()!.integrations[0]!.limits, { open: 2, perDay: 20 });
});

test("[w114e39fb-b8a] revoke, delete and off act once; double taps answer ok before rev", async () => {
  const fx = mkFx();
  const api = fx.api();
  const missing = await act(api, { t: "agents.revoke", op: "0000000000000030", integration: IID2 });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, "not_found");

  const rev = await act(api, { t: "agents.revoke", op: "0000000000000031", integration: IID });
  assert.deepEqual(rev, { t: "agents.result", ok: true, op: "0000000000000031" });
  const it = fx.store.integrations()!.integrations[0]!;
  assert.equal(it.revokedAt, NOW);
  assert.equal(it.rev, 2);
  assert.deepEqual(fx.ap.calls.filter((c) => c.fn === "dropUnsent").map((c) => c.scope), [{ integration: IID }]);
  assert.ok(fx.store.readAudit(NOW).some((a) => a.event === "integration_revoked" && a.fields.integration === IID));
  const auditCount = fx.store.readAudit(NOW).length;
  const rev2 = await act(api, { t: "agents.revoke", op: "0000000000000032", integration: IID });
  assert.deepEqual(rev2, { t: "agents.result", ok: true, op: "0000000000000032" });
  assert.equal(fx.ap.calls.filter((c) => c.fn === "dropUnsent").length, 2, "second revoke retries the clean-up");
  assert.equal(fx.store.readAudit(NOW).length, auditCount, "second revoke writes no audit");

  // delete: active is refused, revoked is deleted, second is not_found
  const delActive = await act(api, { t: "agents.delete", op: "0000000000000033", integration: IID2 });
  assert.equal(delActive.ok, false);
  const del = await act(api, { t: "agents.delete", op: "0000000000000034", integration: IID });
  assert.deepEqual(del, { t: "agents.result", ok: true, op: "0000000000000034" });
  assert.equal(fx.store.integrations()!.integrations.length, 0);
  assert.ok(fx.store.readAudit(NOW).some((a) => a.event === "integration_deleted" && a.fields.integration === IID));
  const del2 = await act(api, { t: "agents.delete", op: "0000000000000035", integration: IID });
  assert.equal(del2.ok, false);
  if (!del2.ok) assert.equal(del2.code, "not_found");

  // expired integration can be deleted too
  const ex = mkFx({
    file: file({
      integrations: [integration({
        createdAt: NOW - 10 * DAY, expiresAt: NOW,
        credentials: [{ ...integration().credentials[0]!, createdAt: NOW - 10 * DAY, expiresAt: NOW + 20 * DAY }],
      })],
    }),
  });
  const apiEx = ex.api();
  assert.equal(parsedState(apiEx).integrations[0]!.expiresAt, NOW);
  const delExp = await act(apiEx, { t: "agents.delete", op: "0000000000000036", integration: IID });
  assert.equal(delExp.ok, true, JSON.stringify(delExp));

  // a write that fails keeps the revoke in memory and flags unsaved
  let fail = true;
  const wf = mkFx({
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  const wfApi = wf.api();
  const revUn = await act(wfApi, { t: "agents.revoke", op: "0000000000000037", integration: IID });
  assert.equal(revUn.ok, true, JSON.stringify(revUn));
  assert.equal(wf.store.unsaved(), true);
  assert.equal(wf.store.integrations()!.integrations[0]!.revokedAt, NOW);
  const st = parsedState(wfApi);
  assert.equal(st.unsaved, true);
  fail = false;

  // off: calls switch once, second tap ok with no call
  let offCalls = 0;
  const offSw: OwnerSwitch = {
    ...fx.sw.sw,
    off: async () => { offCalls++; fx.put((f) => ({ ...f, on: false })); return { ok: true }; },
  };
  const offApi = fx.api({ switch: offSw });
  const off1 = await act(offApi, { t: "agents.off", op: "0000000000000038" });
  assert.deepEqual(off1, { t: "agents.result", ok: true, op: "0000000000000038" });
  assert.equal(offCalls, 1);
  const offState = parsedState(offApi);
  assert.equal(offState.on, false);
  assert.equal(offState.paused, undefined);
  const offAudits = fx.store.readAudit(NOW).filter((a) => a.event === "switch_changed").length;
  const off2 = await act(offApi, { t: "agents.off", op: "0000000000000039" });
  assert.equal(off2.ok, true);
  assert.equal(offCalls, 1, "nothing left to turn off");
  assert.equal(fx.store.readAudit(NOW).filter((a) => a.event === "switch_changed").length, offAudits);
});

test("[w114e39fb-b8a] change: body limit, parser, login limiter 5 per 10 min, never logs the body", async () => {
  const fx = mkFx();
  const api = fx.api();
  // over 8 KiB: bad_request without looking at the token or logging the body
  const huge = JSON.stringify({ loginToken: LOGIN_TOKEN, change: { kind: "on" } }) + " ".repeat(AGENTS_CHANGE_MAX_BYTES);
  const tooBig = parsedAnswer(await api.change(huge));
  assert.deepEqual(tooBig, { ok: false, reason: "bad_request" });
  assert.equal(fx.verifyCalls.length, 0);
  noSecret(JSON.stringify(fx.logs));
  // extra field in the change: parser refusal before the token check
  const badShape = parsedAnswer(await api.change(changeBody({ change: { kind: "on", extra: true } })));
  assert.deepEqual(badShape, { ok: false, reason: "bad_request" });
  assert.equal(fx.verifyCalls.length, 0);
  // 5 wrong tries then rate limited, even for the right token on the 6th
  fx.setVerified(new Set());
  const wrong = "wrong-login-SENTINEL";
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(parsedAnswer(await api.change(changeBody({ loginToken: wrong, change: { kind: "on" } }))), { ok: false, reason: "bad_token" });
  }
  fx.setVerified(new Set([LOGIN_TOKEN]));
  assert.deepEqual(parsedAnswer(await api.change(changeBody({ change: { kind: "on" } }))), { ok: false, reason: "rate_limited" });
  assert.equal(fx.verifyCalls.length, 5);
  noSecret(JSON.stringify([fx.logs, fx.store.readAudit(NOW)]), [wrong, LOGIN_TOKEN, TOKEN_TOKEN]);
  // another browser has its own 5 tries (the limiter key is the browser login)
  assert.deepEqual(parsedAnswer(await api.change(changeBody({ change: { kind: "on" } }), "b".repeat(8))), { ok: true });
});

test("[w114e39fb-b8a] change: on, continue after a login change, and listen settings", async () => {
  // on: switch.on gets the current login-token fingerprint
  const m = mkFx({ file: file({ on: false, sessions: [], integrations: [] }) });
  const ma = m.api();
  assert.deepEqual(parsedAnswer(await ma.change(changeBody({ change: { kind: "on" } }))), { ok: true });
  assert.deepEqual(m.sw.calls, [{ fn: "on", arg: LOGIN_FP }]);
  assert.ok(m.store.readAudit(NOW).some((a) => a.event === "switch_changed" && a.fields.action === "switchOn" && a.fields.state === "on"));
  noSecret(JSON.stringify([m.logs, m.store.readAudit(NOW), ma.state()]));

  // switch failure maps the reason and writes no success audit
  const m2 = mkFx({ file: null });
  m2.sw.res.on = { ok: false, reason: "port_in_use" };
  assert.deepEqual(parsedAnswer(await m2.api().change(changeBody({ change: { kind: "on" } }))), { ok: false, reason: "port_in_use" });
  assert.equal(m2.store.readAudit(NOW).some((a) => a.event === "switch_changed"), false);

  // continue: login token changed -> paused until the fresh login token updates loginFp and the listener restarts
  const c = mkFx({ file: file({ loginFp: OLD_LOGIN_FP }) });
  c.sw.setPaused({ paused: "login_changed" });
  const ca = c.api();
  assert.equal(parsedState(ca).paused, "login_changed");
  // create refuses while paused
  assert.deepEqual(parsedAnswer(await ca.change(changeBody({
    change: { kind: "create", label: "A", days: 30, grants: [] },
  }))), { ok: false, reason: "paused" });
  assert.deepEqual(parsedAnswer(await ca.change(changeBody({ change: { kind: "continue" } }))), { ok: true });
  assert.equal(c.store.integrations()!.loginFp, LOGIN_FP);
  assert.deepEqual(c.sw.calls.map((x) => x.fn), ["restartListener"]);
  assert.deepEqual(c.sw.calls[0]!.arg, c.store.integrations()!.listen);
  c.sw.setPaused(undefined);
  assert.equal(parsedState(ca).paused, undefined);
  noSecret(JSON.stringify([c.logs, c.store.readAudit(NOW), ca.state()]));

  // listen: existing store -> restartListener gets the parsed listen; bad proxy facts refuse to save
  const l = mkFx();
  l.setProxy({ address: "127.0.0.1", usable: false, why: "loopback" });
  const la = l.api();
  const listen: AgentsListen = { port: 8791, publicName: "relay.example.test", proxies: ["10.0.0.2"] };
  assert.deepEqual(parsedAnswer(await la.change(changeBody({ change: { kind: "listen", ...listen } }))), { ok: false, reason: "proxy_refused" });
  assert.equal(l.sw.calls.length, 0);
  l.setProxy({ address: "10.0.0.2", usable: true });
  assert.deepEqual(parsedAnswer(await la.change(changeBody({ change: { kind: "listen", ...listen } }))), { ok: true });
  assert.deepEqual(l.sw.calls, [{ fn: "restartListener", arg: listen }]);
  assert.ok(l.store.readAudit(NOW).some((a) => a.event === "switch_changed" && a.fields.action === "listenSettings"));

  // listen before the first turn on creates the file with on:false and an empty integration list
  const n = mkFx({ file: null });
  n.setProxy({ address: "10.0.0.2", usable: true });
  const na = n.api();
  assert.deepEqual(parsedAnswer(await na.change(changeBody({ change: { kind: "listen", ...listen } }))), { ok: true });
  assert.equal(n.store.offReason(), undefined);
  assert.deepEqual(n.store.integrations()!.listen, listen);
  assert.equal(n.store.integrations()!.on, false);
  assert.equal(n.store.integrations()!.loginFp, LOGIN_FP);
  assert.deepEqual(n.store.integrations()!.sessions, []);
  assert.deepEqual(n.store.integrations()!.integrations, []);
  assert.equal(parsedState(na).listen?.port, 8791);
  assert.equal(n.sw.calls.length, 0, "off: no listener to restart");
  noSecret(JSON.stringify([n.logs, n.store.readAudit(NOW), na.state()]));
});

test("[w114e39fb-b8a] change create: new integration, new session identity, token once, audits, limits", async () => {
  const fx = mkFx({
    file: file({ sessions: [], integrations: [], listen: { port: 8790, proxies: [] } }),
  });
  fx.choices.splice(0, fx.choices.length,
    { name: "shop", ready: true, projectDir: "/home/shop", herdrDir: "/home/shop/herdr" },
    { name: "docs", ready: false, projectDir: "/home/docs", herdrDir: "/home/docs/herdr" });
  const api = fx.api();
  const ans = parsedAnswer(await api.change(changeBody({
    change: { kind: "create", label: "My assistant", days: 30, grants: [{ session: "shop", scopes: ["sessions:read", "requests:create"] }], limits: { open: 2, perDay: 5 } },
  })));
  assert.equal(ans.ok, true, JSON.stringify(ans));
  if (!ans.ok) return;
  assert.match(ans.integration ?? "", /^int_[A-Za-z0-9_-]{22}$/);
  const token = ans.clientToken!;
  assert.match(token, /^hrat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
  assert.equal(ans.expiresAt, NOW + 30 * DAY);
  const ints = fx.store.integrations()!;
  assert.equal(ints.integrations.length, 1);
  const it = ints.integrations[0]!;
  assert.equal(it.id, ans.integration);
  assert.equal(it.label, "My assistant");
  assert.equal(it.rev, 1);
  assert.equal(it.expiresAt, NOW + 30 * DAY);
  assert.equal(it.credentials.length, 1);
  assert.equal(it.credentials[0]!.lookup, token.slice(5, 21));
  assert.equal(verifyToken(token, it.credentials[0]!, NOW), true);
  assert.equal(JSON.stringify(ints).includes(token), false, "only the lookup and hash are stored");
  assert.deepEqual(it.limits, { open: 2, perDay: 5 });
  assert.equal(it.grants.length, 1);
  const stored = ints.sessions[0]!;
  assert.equal(stored.name, "shop");
  assert.equal(stored.dir, "/home/shop");
  assert.equal(stored.ino, "202");
  assert.equal(stored.birthNs, "1700000000000000000");
  assert.equal(stored.endedAt, null);
  assert.equal(it.grants[0]!.sid, stored.sid);
  const audits = fx.store.readAudit(NOW);
  assert.ok(audits.some((a) => a.event === "integration_created" && a.fields.integration === it.id));
  assert.ok(audits.some((a) => a.event === "credential_issued" && a.fields.credential === it.credentials[0]!.lookup));
  assert.ok(audits.some((a) => a.event === "grant_added" && a.fields.session === stored.sid));
  const before = JSON.stringify(ans);
  assert.equal(before.includes(token), true, "the token is in this answer");
  noSecret(JSON.stringify([fx.logs, audits, api.state()]), [token, LOGIN_TOKEN, TOKEN_TOKEN]);
  assert.equal(JSON.stringify(api.state()).includes(token), false);
  const state = parsedState(api);
  assert.equal(state.integrations[0]!.id, it.id);
  assert.equal(state.listen?.port, 8790);

  // 11th integration: limit, no write, no token
  const ten = Array.from({ length: 10 }, (_, i) => integration({
    id: `int_${randomBytes(16).toString("base64url")}`, label: `Assist ${i}`, grants: [],
    credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential],
  }));
  const full = mkFx({ file: file({ integrations: ten, sessions: [] }) });
  const fullApi = full.api();
  const auditsBefore = full.store.readAudit(NOW).length;
  assert.deepEqual(parsedAnswer(await fullApi.change(changeBody({
    change: { kind: "create", label: "One more", days: 30, grants: [] },
  }))), { ok: false, reason: "limit" });
  assert.equal(full.store.readAudit(NOW).length, auditsBefore);

  // new session identity unreadable (no birth time): not_ready, nothing written
  const noBirth = mkFx({ file: file({ integrations: [], sessions: [] }) });
  noBirth.setStat(() => ({ ino: 1n, birthNs: 0n, directory: true }));
  assert.deepEqual(parsedAnswer(await noBirth.api().change(changeBody({
    change: { kind: "create", label: "A", days: 30, grants: [{ session: "shop", scopes: ["sessions:read"] }] },
  }))), { ok: false, reason: "not_ready" });
  assert.equal(noBirth.store.integrations()!.integrations.length, 0);

  // missing store: off
  const missing = mkFx({ file: null });
  assert.deepEqual(parsedAnswer(await missing.api().change(changeBody({
    change: { kind: "create", label: "A", days: 30, grants: [] },
  }))), { ok: false, reason: "off" });
});

test("[w114e39fb-b8a] change widen: active id reused, ended grants dropped everywhere, cap 5, rev bumps", async () => {
  const oldDocs: AgentSession = session({ sid: SID2, name: "docs", dir: "/home/docs", ino: "102", birthNs: "1700000000000000001", endedAt: NOW - 1000 });
  const fx = mkFx({
    file: file({
      sessions: [session(), oldDocs],
      integrations: [
        integration({
          grants: [
            { sid: SID, scopes: ["sessions:read"], at: NOW },
            { sid: SID2, scopes: ["requests:create"], at: NOW },
          ],
        }),
        integration({
          id: IID2, label: "Other", rev: 3, grants: [{ sid: SID2, scopes: ["sessions:read"], at: NOW }],
          credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential],
        }),
      ],
    }),
  });
  fx.choices.push({ name: "docs", ready: false, projectDir: "/home/docs", herdrDir: "/home/docs/herdr" });
  const api = fx.api();
  const ans = parsedAnswer(await api.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "docs", scopes: ["requests:create"] }] },
  })));
  assert.equal(ans.ok, true, JSON.stringify(ans));
  const ints = fx.store.integrations()!;
  assert.equal(ints.sessions.length, 3, "a new session id is made for the new docs session");
  const docsNew = ints.sessions.find((s) => s.sid !== SID && s.sid !== SID2)!;
  assert.notEqual(docsNew.sid, SID2);
  assert.equal(docsNew.name, "docs");
  assert.equal(docsNew.dir, "/home/docs");
  const it = ints.integrations.find((i) => i.id === IID)!;
  assert.equal(it.rev, 2);
  assert.equal(it.grants.some((g) => g.sid === SID2), false, "ended id grant dropped");
  assert.deepEqual(it.grants.find((g) => g.sid === docsNew.sid)?.scopes, ["requests:create"]);
  const other = ints.integrations.find((i) => i.id === IID2)!;
  assert.equal(other.grants.length, 1, "the other assistant keeps its grant");
  assert.equal(other.grants[0]!.sid, SID2);
  assert.equal(other.rev, 3, "adding access does not raise another assistant's rev");
  const audits = fx.store.readAudit(NOW);
  assert.equal(audits.some((a) => a.event === "grant_removed" && a.fields.integration === IID2), false);
  assert.ok(audits.some((a) => a.event === "grant_removed" && a.fields.integration === IID && a.fields.session === SID2));
  assert.ok(audits.some((a) => a.event === "grant_added" && a.fields.integration === IID && a.fields.session === docsNew.sid));
  const state = parsedState(api);
  assert.equal(state.integrations.find((i) => i.id === IID)!.rev, 2);
  assert.equal(state.integrations.find((i) => i.id === IID)!.grants.find((g) => g.sid === docsNew.sid)!.state, "not_ready");

  // active session id reused and scopes unioned
  const fx2 = mkFx();
  const api2 = fx2.api();
  const w = parsedAnswer(await api2.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "shop", scopes: ["requests:read"] }] },
  })));
  assert.equal(w.ok, true, JSON.stringify(w));
  const ints2 = fx2.store.integrations()!;
  assert.equal(ints2.sessions.length, 1, "no new session id for an active one");
  assert.equal(ints2.integrations[0]!.rev, 2);
  assert.deepEqual(ints2.integrations[0]!.grants[0]!.scopes, ["sessions:read", "requests:create", "requests:read"]);
  // stale rev now -> changed
  const stale = await api2.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "shop", scopes: ["results:read"] }] },
  }));
  assert.deepEqual(parsedAnswer(stale), { ok: false, reason: "changed" });
  assert.equal(parsedAnswer(await api2.change(changeBody({
    change: { kind: "widen", integration: IID2, rev: 1, grants: [{ session: "shop", scopes: ["results:read"] }] },
  }))).ok, false);

  // sixth grant -> limit
  const sids = [SID, ...Array.from({ length: 4 }, (_, i) => `ses_${String.fromCharCode(66 + i).repeat(22)}`)];
  const sessions = sids.map((sid, i) => session({ sid, name: i === 0 ? "shop" : `s-${i}`, dir: `/p/${i}` }));
  const capFx = mkFx({
    file: file({
      sessions,
      integrations: [integration({ grants: sids.slice(0, 5).map((sid) => ({ sid, scopes: ["sessions:read"] as const, at: NOW })) })],
    }),
  });
  capFx.choices.splice(0, capFx.choices.length, { name: "s-0", ready: true, projectDir: "/p/0", herdrDir: "/p/0/h" });
  // add six real choices, the sixth is new
  for (let i = 0; i < 5; i++) capFx.choices.push({ name: `s-${i}`, ready: true, projectDir: `/p/${i}`, herdrDir: `/p/${i}/h` });
  const extra = `ses_${"Z".repeat(22)}`;
  capFx.put((f) => ({
    ...f,
    sessions: [...f.sessions, session({ sid: extra, name: "s-extra", dir: "/p/z" })],
  }));
  capFx.choices.push({ name: "s-extra", ready: true, projectDir: "/p/z", herdrDir: "/p/z/h" });
  const capApi = capFx.api();
  const over = parsedAnswer(await capApi.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "s-extra", scopes: ["sessions:read"] }] },
  })));
  assert.deepEqual(over, { ok: false, reason: "limit" });
  assert.equal(capFx.store.integrations()!.integrations[0]!.rev, 1);
});

test("[w114e39fb-b8a] change extend: move both, cap at token creation + 365 d, refuse shorten, limit else rotate", async () => {
  const fx = mkFx({
    file: file({
      integrations: [integration({
        createdAt: NOW, expiresAt: NOW + 300 * DAY,
        credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential],
      })],
    }),
  });
  const api = fx.api();
  const state0 = parsedState(api);
  assert.equal(state0.integrations[0]!.expiresAt, NOW + 90 * DAY);
  // 120 days from now is above the shown end but below the integration end: only the token moves
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "extend", integration: IID, rev: 1, days: 120 },
  }))), { ok: true });
  assert.equal(fx.store.integrations()!.integrations[0]!.expiresAt, NOW + 300 * DAY);
  assert.equal(fx.store.integrations()!.integrations[0]!.credentials[0]!.expiresAt, NOW + 120 * DAY);
  // capped at the token's createdAt + 365 days, both ends move
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "extend", integration: IID, rev: 2, days: 365 },
  }))), { ok: true });
  const it = fx.store.integrations()!.integrations[0]!;
  assert.equal(it.expiresAt, NOW + 365 * DAY);
  assert.equal(it.credentials[0]!.expiresAt, NOW + 365 * DAY);
  assert.equal(it.rev, 3, "an expiry change changes the approval rev (A34)");
  assert.equal(parsedState(api).integrations[0]!.expiresAt, NOW + 365 * DAY);
  assert.ok(fx.store.readAudit(NOW).some((a) => a.event === "integration_changed" && a.fields.action === "extendIntegration"));

  // cap move when integration ends sooner than the token cap
  const capped = mkFx({
    file: file({
      integrations: [integration({
        createdAt: NOW, expiresAt: NOW + 30 * DAY,
        credentials: [{ ...issueToken({ now: NOW, ttlDays: 90 }).credential, createdAt: NOW - 300 * DAY, expiresAt: NOW + 65 * DAY }],
      })],
    }),
  });
  const ca = capped.api();
  assert.equal(parsedState(ca).integrations[0]!.expiresAt, NOW + 30 * DAY);
  assert.deepEqual(parsedAnswer(await ca.change(changeBody({
    change: { kind: "extend", integration: IID, rev: 1, days: 200 },
  }))), { ok: true });
  assert.equal(capped.store.integrations()!.integrations[0]!.expiresAt, NOW + 65 * DAY);
  assert.equal(capped.store.integrations()!.integrations[0]!.credentials[0]!.expiresAt, NOW + 65 * DAY);

  // token cap below the integration end: cannot move both without shortening -> limit
  const lim = mkFx({
    file: file({
      integrations: [integration({
        createdAt: NOW, expiresAt: NOW + 300 * DAY,
        credentials: [{ ...issueToken({ now: NOW, ttlDays: 90 }).credential, createdAt: NOW - 300 * DAY, expiresAt: NOW + 65 * DAY }],
      })],
    }),
  });
  const la = lim.api();
  assert.deepEqual(parsedAnswer(await la.change(changeBody({
    change: { kind: "extend", integration: IID, rev: 1, days: 365 },
  }))), { ok: false, reason: "limit" });
  assert.equal(lim.store.integrations()!.integrations[0]!.expiresAt, NOW + 300 * DAY);

  // stale rev / revoked
  const stale = await ca.change(changeBody({ change: { kind: "extend", integration: IID, rev: 1, days: 10 } }));
  assert.deepEqual(parsedAnswer(stale), { ok: false, reason: "changed" });
  const rev = mkFx({ file: file({ integrations: [integration({ revokedAt: NOW - 1, rev: 2 })] }) });
  assert.deepEqual(parsedAnswer(await rev.api().change(changeBody({
    change: { kind: "extend", integration: IID, rev: 2, days: 30 },
  }))), { ok: false, reason: "changed" });
});

test("[w114e39fb-b8a] change rotate: overlap, rev stays for approvals, double submit refused, cleanup", async () => {
  const old = issueToken({ now: NOW, ttlDays: 90 });
  const fx = mkFx({
    file: file({
      integrations: [integration({ expiresAt: NOW + 300 * DAY, credentials: [old.credential] })],
    }),
  });
  const api = fx.api();
  const ans = parsedAnswer(await api.change(changeBody({
    change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 1, days: 90 },
  })));
  assert.equal(ans.ok, true, JSON.stringify(ans));
  if (!ans.ok) return;
  assert.equal(ans.integration, IID);
  assert.equal(ans.expiresAt, NOW + 90 * DAY);
  const token = ans.clientToken!;
  let ints = fx.store.integrations()!;
  let it = ints.integrations[0]!;
  assert.equal(it.rev, 1, "A34: revoke/rotate do not change the rev an approval binds");
  assert.equal(it.credentials.length, 2);
  const oldNow = it.credentials[0]!;
  const fresh = it.credentials[1]!;
  assert.equal(oldNow.revokedAt, null);
  assert.equal(oldNow.expiresAt, NOW + 1 * HOUR, "old token ends after the chosen overlap");
  assert.equal(verifyToken(old.token, oldNow, NOW + 30 * 60_000), true);
  assert.equal(verifyToken(old.token, oldNow, NOW + 2 * HOUR), false);
  assert.equal(fresh.lookup, token.slice(5, 21));
  assert.equal(verifyToken(token, fresh, NOW), true);
  assert.equal(JSON.stringify(ints).includes(token), false);
  const state = parsedState(api);
  assert.equal(state.integrations[0]!.rev, 2, "displayed rev moved so a second submit is caught");
  assert.equal(state.integrations[0]!.expiresAt, NOW + 90 * DAY);
  assert.equal(state.integrations[0]!.previousTokenEndsAt, NOW + 1 * HOUR);
  assert.ok(fx.store.readAudit(NOW).some((a) => a.event === "integration_rotated" && a.fields.credential === fresh.lookup));
  noSecret(JSON.stringify([fx.logs, fx.store.readAudit(NOW), state]), [token, old.token, LOGIN_TOKEN, TOKEN_TOKEN]);

  // same old rev again: refused, first new token not lost
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 1, days: 90 },
  }))), { ok: false, reason: "changed" });
  ints = fx.store.integrations()!;
  it = ints.integrations[0]!;
  assert.equal(it.credentials.length, 2);
  assert.equal(it.credentials[1]!.lookup, fresh.lookup);

  // refresh state rev 2, rotate with no overlap: old ends at once, displayed rev 3
  const ans2 = parsedAnswer(await api.change(changeBody({
    change: { kind: "rotate", integration: IID, rev: 2, overlapHours: 0, days: 30 },
  })));
  assert.equal(ans2.ok, true, JSON.stringify(ans2));
  it = fx.store.integrations()!.integrations[0]!;
  assert.equal(it.rev, 1);
  assert.equal(it.credentials[1]!.revokedAt, NOW);
  const st2 = parsedState(api);
  assert.equal(st2.integrations[0]!.rev, 3);
  assert.equal(st2.integrations[0]!.previousTokenEndsAt, undefined);
  assert.equal(st2.integrations[0]!.expiresAt, NOW + 30 * DAY);

  // repeated rotations keep credentials bounded and the state parsed
  const clean = mkFx();
  const capi = clean.api();
  for (let i = 0; i < 5; i++) {
    const rev = parsedState(capi).integrations[0]!.rev;
    const r = parsedAnswer(await capi.change(changeBody({
      change: { kind: "rotate", integration: IID, rev, overlapHours: 0, days: 90 },
    })));
    assert.equal(r.ok, true, `rotate ${i}: ${JSON.stringify(r)}`);
    assert.ok(clean.store.integrations()!.integrations[0]!.credentials.length <= 4);
  }
  parsedState(capi);
});

test("[w114e39fb-b8a] change limits: raise keeps the approval rev; stale is changed", async () => {
  const fx = mkFx();
  const api = fx.api();
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "limits", integration: IID, rev: 1, open: 5, perDay: 40 },
  }))), { ok: true });
  const it = fx.store.integrations()!.integrations[0]!;
  assert.deepEqual(it.limits, { open: 5, perDay: 40 });
  assert.equal(it.rev, 1, "raising limits does not invalidate approvals (A34)");
  assert.ok(fx.store.readAudit(NOW).some((a) => a.event === "integration_changed" && a.fields.action === "raiseLimits"));
  assert.equal(parsedState(api).integrations[0]!.limits.open, 5);
  // stale rev from after rotate/narrow (simulate by bumping rev on disk and using old display rev)
  fx.put((f) => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, rev: 2 })) }));
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "limits", integration: IID, rev: 1, open: 4, perDay: 30 },
  }))), { ok: false, reason: "changed" });
  assert.deepEqual(fx.store.integrations()!.integrations[0]!.limits, { open: 5, perDay: 40 });
  assert.deepEqual(parsedAnswer(await api.change(changeBody({
    change: { kind: "limits", integration: IID2, rev: 1, open: 4, perDay: 30 },
  }))), { ok: false, reason: "not_found" });
});

test("[w114e39fb-b8af] Continue drops unsent work before storing the new fingerprint", async () => {
  const c = mkFx({ file: file({ loginFp: OLD_LOGIN_FP }) });
  c.ap.res.dropUnsent = { dropped: 1, pending: 1, expired: 0, failed: 0 };
  const ca = c.api();
  assert.deepEqual(parsedAnswer(await ca.change(changeBody({ change: { kind: "continue" } }))), { ok: true });
  const dropCall = c.ap.calls.find((x) => x.fn === "dropUnsent" && x.scope === "all");
  assert.ok(dropCall !== undefined);
  assert.deepEqual(dropCall.args, ["login_changed"], "Continue names the login token change as the note reason");
  assert.equal(c.store.integrations()!.loginFp, LOGIN_FP);
  // failed drop: nothing stored
  const c2 = mkFx({ file: file({ loginFp: OLD_LOGIN_FP }) });
  c2.ap.res.dropUnsent = { dropped: 0, pending: 0, expired: 0, failed: 1 };
  const ca2 = c2.api();
  assert.deepEqual(parsedAnswer(await ca2.change(changeBody({ change: { kind: "continue" } }))), { ok: false, reason: "write_failed" });
  assert.equal(c2.store.integrations()!.loginFp, OLD_LOGIN_FP);
  assert.deepEqual(c2.sw.calls, []);
});

test("[w114e39fb-b8af] rotate shows the earlier end and refuses an expired assistant; formRev survives restart", async () => {
  const fx = mkFx({ file: file({ integrations: [integration({ expiresAt: NOW + 30 * DAY, credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential] })] }) });
  const api = fx.api();
  const ans = parsedAnswer(await api.change(changeBody({ change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 0, days: 90 } })));
  assert.equal(ans.ok, true, JSON.stringify(ans));
  if (ans.ok) assert.equal(ans.expiresAt, NOW + 30 * DAY, "earlier of assistant end and token end");
  // rotated state rev stays across a fresh ownerapi object (formRev stored)
  const state2 = parsedState(fx.api());
  assert.equal(state2.integrations[0]!.rev, 2);
  assert.equal(fx.store.integrations()!.integrations[0]!.formRev, 1);
  // expired assistant: limit, no token
  const expired = mkFx({ file: file({ integrations: [integration({
    createdAt: NOW - 100 * DAY, expiresAt: NOW - 1,
    credentials: [{ ...issueToken({ now: NOW - 100 * DAY, ttlDays: 90 }).credential }],
  })] }) });
  const eapi = expired.api();
  const audits = expired.store.readAudit(NOW).length;
  assert.deepEqual(parsedAnswer(await eapi.change(changeBody({ change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 0 } }))), { ok: false, reason: "limit" });
  assert.equal(expired.store.readAudit(NOW).length, audits);
});

test("[w114e39fb-b8af] extend with a shorter token raises only the token end (target end unchanged)", async () => {
  const fx = mkFx({ file: file({ integrations: [integration({ createdAt: NOW, expiresAt: NOW + 300 * DAY, credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential] })] }) });
  const api = fx.api();
  assert.deepEqual(parsedAnswer(await api.change(changeBody({ change: { kind: "extend", integration: IID, rev: 1, days: 120 } }))), { ok: true });
  const it = fx.store.integrations()!.integrations[0]!;
  assert.equal(it.expiresAt, NOW + 300 * DAY);
  assert.equal(it.credentials[0]!.expiresAt, NOW + 120 * DAY);
  assert.equal(parsedState(api).integrations[0]!.expiresAt, NOW + 120 * DAY);
});

test("[w114e39fb-b8af] unreadable work: row carries workUnread and request answers busy with id", async () => {
  const fx = mkFx();
  const rec = fx.addRequest({
    approval: { digest: "d".repeat(64), at: NOW, login: OWNER_LOGIN, assignment: ASSIGN, closeApproval: false, reviewer: null },
    phase: "dispatched", delivery: "typed", dispatchAt: NOW,
  });
  fx.setWorkFacts(() => undefined);
  const st = parsedState(fx.api());
  const row = st.requests.find((r) => r.id === rec.id)!;
  assert.equal(row.workUnread, true);
  assert.notEqual(row.state, "running");
  const msg = parsedMessage(await fx.api().message({ t: "agents.request", id: rec.id })) as AgentsResultMsg;
  assert.equal(msg.t, "agents.result");
  if (msg.t === "agents.result") {
    assert.equal(msg.ok, false);
    if (!msg.ok) { assert.equal(msg.code, "busy"); assert.equal(msg.id, rec.id); }
  }
});

test("[w114e39fb-b8af] unshowable assistant label is shown as Unnamed assistant; grants of a revoked assistant stay ready", async () => {
  const fx = mkFx({
    file: file({
      sessions: [session(), session({ sid: SID2, name: "docs", dir: "/home/docs", ino: "202" })],
      integrations: [
        integration({ label: `my hrat_0123456789abcdef_${"A".repeat(43)} assistant` }),
        integration({ id: IID2, label: "Revoked", revokedAt: NOW - 1, rev: 2, grants: [{ sid: SID, scopes: ["sessions:read"], at: NOW }], credentials: [issueToken({ now: NOW, ttlDays: 90 }).credential] }),
      ],
    }),
  });
  const st = parsedState(fx.api());
  assert.equal(st.integrations.length, 2);
  assert.equal(st.integrations[0]!.label, "Unnamed assistant");
  assert.equal(st.integrations[1]!.grants[0]!.state === "ended", false, "revoked card says revoked; grant not marked session ended");
});

test("[w114e39fb-b8af] note comes only from request note events; a later denial does not erase it", async () => {
  const fx = mkFx();
  const rec = fx.addRequest({ phase: "closed", outcome: "expired", closedAt: NOW + 2, expiresAt: NOW + 1 });
  assert.equal(fx.store.appendAudit({ at: NOW - 10, event: "request_expired", correlationId: "c1", fields: { integration: IID, session: SID, request: rec.id, state: "expired", reason: "not_started" } }).ok, true);
  assert.equal(fx.store.appendAudit({ at: NOW - 5, event: "denial", correlationId: "c2", fields: { integration: IID, session: SID, request: rec.id, action: "getRequest", reason: "scope", via: "rest", peer: "loopback" } }).ok, true);
  const st = parsedState(fx.api());
  assert.equal(st.requests.find((r) => r.id === rec.id)!.note, "not_started");
});

test("[w114e39fb-b8af] failed create/listen do not show unsaved; memory ahead does", async () => {
  let fail = true;
  const fx = mkFx({
    file: file({ sessions: [], integrations: [integration({ grants: [] })], listen: { port: 8790, proxies: [] } }),
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  fx.choices.splice(0, fx.choices.length, { name: "shop", ready: true, projectDir: "/home/shop", herdrDir: "/home/shop/herdr" });
  // read the store before the failing change; store.ahead is false after failed create
  const api = fx.api();
  assert.deepEqual(parsedAnswer(await api.change(changeBody({ change: { kind: "create", label: "A", days: 30, grants: [] } }))), { ok: false, reason: "write_failed" });
  assert.equal(fx.store.ahead(), false);
  assert.equal(parsedState(api).unsaved, undefined, "memory unchanged: nothing holds");
  // memory ahead via revoke (memory first, disk write fails): state says unsaved
  assert.deepEqual(fx.store.revokeIntegration(IID, NOW), { ok: false, reason: "write_failed" });
  assert.equal(fx.store.ahead(), true);
  assert.equal(parsedState(api).unsaved, true, "memory ahead of disk shows unsaved");
  fail = false;
});

test("[w114e39fb-b8af] hard-off store with readable switch shows on+paused and off still writes on:false", async () => {
  const fx = mkFx({ file: file({ on: true }) });
  putFile(join(fx.dataDir, "agent-api", "requests", `${RID}.json`), "{broken");
  const s = createAgentStore({ configDir: fx.configDir, dataDir: fx.dataDir, now: () => NOW });
  assert.notEqual(s.offReason(), undefined);
  // store has readable switch block
  const api = fx.api({ store: () => s });
  const st = parsedState(api);
  assert.equal(st.on, true);
  assert.equal(st.paused, "files");
  const offSw: OwnerSwitch = { ...fx.sw.sw, off: async () => ({ ok: true }) };
  const res = parsedMessage(await fx.api({ store: () => s, switch: offSw }).message({ t: "agents.off", op: "00000000000000f1" })) as AgentsResultMsg;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(s.switchState()?.on, false);
});

test("[w114e39fb-b8af] listen refuses a publicName that contains the login token", async () => {
  const fx = mkFx();
  const api = fx.api();
  const ans = parsedAnswer(await api.change(changeBody({
    change: { kind: "listen", port: 8791, publicName: "login-sentinel-w114.example.test", proxies: [] },
  })));
  assert.deepEqual(ans, { ok: false, reason: "bad_request" });
  assert.equal(fx.store.integrations()!.listen.port, 8790);
});

test("[w114e39fb-b8af] listen restarts before saving and rolls back on a failed write", async () => {
  // restart fails: nothing saved, no success audit
  const fx = mkFx();
  fx.sw.res.restart = { ok: false, reason: "port_in_use" };
  const api = fx.api();
  const bad = parsedAnswer(await api.change(changeBody({
    change: { kind: "listen", port: 8791, publicName: "relay.example.test", proxies: [] },
  })));
  assert.deepEqual(bad, { ok: false, reason: "port_in_use" });
  assert.equal(fx.store.integrations()!.listen.port, 8790);
  assert.equal(fx.store.readAudit(NOW).some((a) => a.fields.action === "listenSettings"), false);
  // write fails after the restart worked: old values are started again
  let fail = false;
  const fx2 = mkFx({
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  fail = true;
  const api2 = fx2.api();
  const wf = parsedAnswer(await api2.change(changeBody({
    change: { kind: "listen", port: 8792, publicName: "relay.example.test", proxies: [] },
  })));
  assert.deepEqual(wf, { ok: false, reason: "write_failed" });
  assert.equal(fx2.store.integrations()!.listen.port, 8790);
  const restarts = fx2.sw.calls.filter((c) => c.fn === "restartListener").map((c) => (c.arg as AgentsListen).port);
  assert.deepEqual(restarts, [8792, 8790], "new listen started, then old listen restored");
  assert.equal(fx2.store.ahead(), false);
});

test("[w114e39fb-b8af] failed write on create, widen and rotate returns no token and changes nothing", async () => {
  let fail = false;
  const fx = mkFx({
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  const api = fx.api();
  const before = JSON.stringify(fx.store.integrations());
  fail = true;
  const created = parsedAnswer(await api.change(changeBody({
    change: { kind: "create", label: "A", days: 30, grants: [{ session: "shop", scopes: ["sessions:read"] }] },
  })));
  assert.deepEqual(created, { ok: false, reason: "write_failed" });
  assert.equal("clientToken" in created, false);
  const widened = parsedAnswer(await api.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "shop", scopes: ["requests:read"] }] },
  })));
  assert.deepEqual(widened, { ok: false, reason: "write_failed" });
  const rotated = parsedAnswer(await api.change(changeBody({
    change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 0, days: 30 },
  })));
  assert.deepEqual(rotated, { ok: false, reason: "write_failed" });
  assert.equal("clientToken" in rotated, false);
  assert.equal(JSON.stringify(fx.store.integrations()), before);
  assert.equal(fx.store.ahead(), false);
});

test("[w114e39fb-b8af] clean-up failures answer write_failed; repeated revoke retries and off flushes", async () => {
  const fx = mkFx();
  fx.ap.res.dropUnsent = { dropped: 0, pending: 1, expired: 0, failed: 1 };
  const api = fx.api();
  const rev = await act(api, { t: "agents.revoke", op: "00000000000000a1", integration: IID });
  assert.equal(rev.ok, false);
  if (!rev.ok) assert.equal(rev.code, "write_failed");
  assert.equal(fx.store.integrations()!.integrations[0]!.revokedAt, NOW);
  fx.ap.res.dropUnsent = { dropped: 0, pending: 0, expired: 0, failed: 0 };
  const revAgain = await act(api, { t: "agents.revoke", op: "00000000000000a2", integration: IID });
  assert.deepEqual(revAgain, { t: "agents.result", ok: true, op: "00000000000000a2" });
  assert.equal(fx.ap.calls.filter((c) => c.fn === "dropUnsent").length, 2);
  // delete with a failed clean-up answers write_failed and keeps the assistant so the tap can be retried
  fx.ap.res.dropUnsent = { dropped: 0, pending: 1, expired: 0, failed: 1 };
  const del = await act(api, { t: "agents.delete", op: "00000000000000a3", integration: IID });
  assert.equal(del.ok, false);
  if (!del.ok) assert.equal(del.code, "write_failed");
  assert.equal(fx.store.integrations()!.integrations.length, 1);
  fx.ap.res.dropUnsent = { dropped: 0, pending: 1, expired: 0, failed: 0 };
  const del2 = await act(api, { t: "agents.delete", op: "00000000000000a4", integration: IID });
  assert.equal(del2.ok, true);
  assert.equal(fx.store.integrations()!.integrations.length, 0);
  // off with a failed drop answers write_failed; the next tap flushes and answers ok
  const offFx = mkFx();
  offFx.ap.res.dropUnsent = { dropped: 0, pending: 1, expired: 0, failed: 1 };
  const offApi = offFx.api({
    switch: {
      ...offFx.sw.sw,
      off: async () => { offFx.put((f) => ({ ...f, on: false })); return { ok: true }; },
    },
  });
  const off1 = await act(offApi, { t: "agents.off", op: "00000000000000a4" });
  assert.equal(off1.ok, false);
  if (!off1.ok) assert.equal(off1.code, "write_failed");
  offFx.ap.res.dropUnsent = { dropped: 0, pending: 0, expired: 0, failed: 0 };
  const off2 = await act(offApi, { t: "agents.off", op: "00000000000000a5" });
  assert.equal(off2.ok, true);
});

test("[w114e39fb-b8af] bad login token writes an auth_denied row; every audit row parses in state", async () => {
  const fx = mkFx();
  fx.setVerified(new Set());
  const api = fx.api();
  await api.change(changeBody({ loginToken: "wrong-SENTINEL-w114", change: { kind: "on" } }));
  const denied = fx.store.readAudit(NOW).find((a) => a.event === "auth_denied");
  assert.ok(denied !== undefined);
  assert.equal(denied.fields.action, "changeLogin");
  assert.equal(denied.fields.reason, "bad_token");
  assert.equal(denied.fields.via, "browser");
  noSecret(JSON.stringify([fx.logs, fx.store.readAudit(NOW), parsedState(api)]), ["wrong-SENTINEL-w114"]);

  // run the actions that write audit rows, then every stored row must appear in state().audit
  const af = mkFx();
  const a = af.api();
  af.setVerified(new Set([LOGIN_TOKEN]));
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "limits", integration: IID, rev: 1, open: 4, perDay: 20 } }))).ok, true);
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "limits", integration: IID, rev: 2, open: 2, perDay: 10 } }))).ok, true);
  assert.ok(af.store.readAudit(NOW).some((x) => x.fields.action === "lowerLimits"));
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "extend", integration: IID, rev: 3, days: 120 } }))).ok, true);
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "rotate", integration: IID, rev: 4, overlapHours: 0, days: 60 } }))).ok, true);
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "widen", integration: IID, rev: 5, grants: [{ session: "shop", scopes: ["requests:read"] }] } }))).ok, true);
  assert.equal((await act(a, { t: "agents.narrow", op: "00000000000000b0", integration: IID, rev: 6, grants: [{ sid: SID, scopes: ["sessions:read"] }] })).ok, true);
  assert.equal(parsedAnswer(await a.change(changeBody({ change: { kind: "create", label: "Second", days: 30, grants: [] } }))).ok, true);
  assert.equal((await act(a, { t: "agents.narrow", op: "00000000000000b1", integration: IID, rev: 7, limits: { open: 1, perDay: 5 } })).ok, true);
  assert.equal((await act(a, { t: "agents.revoke", op: "00000000000000b2", integration: IID })).ok, true);
  assert.equal((await act(a, { t: "agents.delete", op: "00000000000000b3", integration: IID })).ok, true);
  assert.equal((await act(a, { t: "agents.off", op: "00000000000000b4" })).ok, true);
  const stored = af.store.readAudit(NOW);
  const st = parsedState(a);
  assert.ok(stored.length > 5);
  const seen = new Set(st.audit.map((r) => `${r.at}:${r.event}:${r.correlationId}`));
  for (const r of stored) {
    assert.ok(seen.has(`${r.at}:${r.event}:${r.correlationId}`), `audit row missing in state: ${r.event} ${r.correlationId}`);
  }
});

test("[w114e39fb-b8af] turn on and off run one after the other; End it sooner second tap is ok", async () => {
  const fx = mkFx({ file: file({ on: false, sessions: [session()], integrations: [integration()] }) });
  let entered!: () => void;
  const enteredP = new Promise<void>((r) => { entered = r; });
  let finish!: () => void;
  const hold = new Promise<void>((r) => { finish = r; });
  let offCalled = false;
  const sw: OwnerSwitch = {
    ...fx.sw.sw,
    on: async () => { entered(); await hold; fx.put((f) => ({ ...f, on: true })); return { ok: true }; },
    off: async () => { offCalled = true; fx.put((f) => ({ ...f, on: false })); return { ok: true }; },
  };
  const api = fx.api({ switch: sw });
  const onP = api.change(changeBody({ change: { kind: "on" } }));
  await enteredP;
  const offP = api.message({ t: "agents.off", op: "00000000000000c1" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(offCalled, false, "off waits for the turn on to finish");
  finish();
  const [onAns, offAns] = await Promise.all([onP, offP]);
  assert.equal(parsedAnswer(onAns).ok, true);
  const offMsg = parsedMessage(offAns);
  assert.ok(offMsg.t === "agents.result" && offMsg.ok === true);
  assert.equal(parsedState(api).on, false);

  // End it sooner: a second tap computes a slightly later end with the old displayed rev
  const nf = mkFx({ file: file({ integrations: [integration({ expiresAt: NOW + 300 * DAY })] }) });
  const na = nf.api();
  const first = await act(na, { t: "agents.narrow", op: "00000000000000c2", integration: IID, rev: 1, expiresAt: NOW + 50 * DAY });
  assert.equal(first.ok, true);
  const second = await act(na, { t: "agents.narrow", op: "00000000000000c3", integration: IID, rev: 1, expiresAt: NOW + 50 * DAY + 123 });
  assert.deepEqual(second, { t: "agents.result", ok: true, op: "00000000000000c3" });
  assert.equal(nf.store.integrations()!.integrations[0]!.expiresAt, NOW + 50 * DAY);
});

test("[w114e39fb-b8af] Continue retries a paused listener when the fingerprint already matches", async () => {
  const fx = mkFx();
  fx.sw.setPaused("port_in_use");
  const api = fx.api();
  assert.deepEqual(parsedAnswer(await api.change(changeBody({ change: { kind: "continue" } }))), { ok: true });
  assert.deepEqual(fx.sw.calls.map((c) => c.fn), ["restartListener"]);
  assert.ok(fx.store.readAudit(NOW).some((a) => a.fields.action === "continueAfterLogin" && a.fields.state === "on"));
});

test("[w114e39fb-b8af] off follows memory and audits when the switch reports an error after turning off", async () => {
  const fx = mkFx({ file: file({ on: true, sessions: [session()], integrations: [] }) });
  const sw: OwnerSwitch = {
    ...fx.sw.sw,
    off: async () => { fx.put((f) => ({ ...f, on: false })); return { ok: false, reason: "write_failed" }; },
  };
  const api = fx.api({ switch: sw });
  const r = await act(api, { t: "agents.off", op: "00000000000000d1" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fx.store.integrations()!.on, false);
  const line = fx.store.readAudit(NOW).find((a) => a.event === "switch_changed" && a.fields.action === "switchOff");
  assert.ok(line !== undefined);
  assert.equal(line.fields.reason, "unsaved");
});


// --- w114e39fb-b8b addition: round 2 owner-side findings --------------------------------

test("[w114e39fb-b8b] extend renews an expired assistant; rotate renews a living assistant with an expired token", async () => {
  // assistant and token both expired (default 90 days on an old assistant)
  const expired = mkFx({ file: file({ integrations: [integration({
    createdAt: NOW - 200 * DAY, expiresAt: NOW - 10 * DAY,
    credentials: [{ ...issueToken({ now: NOW - 200 * DAY, ttlDays: 90 }).credential }],
  })] }) });
  const ea = expired.api();
  const ex = parsedAnswer(await ea.change(changeBody({ change: { kind: "extend", integration: IID, rev: 1, days: 30 } })));
  assert.equal(ex.ok, true, JSON.stringify(ex));
  const it = expired.store.integrations()!.integrations[0]!;
  assert.equal(it.expiresAt, NOW + 30 * DAY);
  assert.ok(it.credentials[0]!.expiresAt >= NOW + 30 * DAY);

  // living assistant, expired token: New token works
  const living = mkFx({ file: file({ integrations: [integration({
    createdAt: NOW - 200 * DAY, expiresAt: NOW + 200 * DAY,
    credentials: [{ ...issueToken({ now: NOW - 100 * DAY, ttlDays: 90 }).credential }],
  })] }) });
  const la = living.api();
  const rot = parsedAnswer(await la.change(changeBody({ change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 0, days: 90 } })));
  assert.equal(rot.ok, true, JSON.stringify(rot));
  if (rot.ok) assert.equal(typeof rot.clientToken, "string");

  // expired assistant: rotate still refuses (Extend first)
  const dead = mkFx({ file: file({ integrations: [integration({
    createdAt: NOW - 200 * DAY, expiresAt: NOW - 1,
    credentials: [{ ...issueToken({ now: NOW - 200 * DAY, ttlDays: 90 }).credential }],
  })] }) });
  const no = parsedAnswer(await dead.api().change(changeBody({ change: { kind: "rotate", integration: IID, rev: 1, overlapHours: 0, days: 90 } })));
  assert.deepEqual(no, { ok: false, reason: "limit" });
});

const mkContWorld = () => {
  const root = realpathSync(tmp("hw-b8b-cont-"));
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  assert.equal(ensureQueueDir(queueDir(home)), "ok");
  const teams = join(dirname(queueDir(home)), "teams");
  mkdirSync(teams, { recursive: true, mode: 0o700 });
  chmodSync(teams, 0o700);
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  chmodSync(proj, 0o700);
  chmodSync(join(proj, ".herdr-team"), 0o700);
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p2", terminal: "term_backend" } },
  }), { mode: 0o600 });
  chmodSync(join(proj, ".herdr-team", "state.json"), 0o600);
  const recDir = join(teams, "shop");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  chmodSync(recDir, 0o700);
  writeFileSync(join(recDir, "record.json"), JSON.stringify({
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
    members: [{ key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1 }],
    former: [], history: [],
  }), { mode: 0o600 });
  chmodSync(join(recDir, "record.json"), 0o600);
  const herdr1 = join(root, "herdr", "shop");
  const herdr2 = join(root, "herdr2", "shop");
  mkdirSync(herdr1, { recursive: true, mode: 0o700 });
  mkdirSync(herdr2, { recursive: true, mode: 0o700 });
  chmodSync(join(root, "herdr"), 0o700);
  chmodSync(join(root, "herdr2"), 0o700);
  chmodSync(herdr1, 0o700);
  chmodSync(herdr2, 0o700);
  const id1 = fsStatDir(herdr1);
  const listedFor = (dir: string) => () => [{ name: "shop", running: true, directory: dir, socket: "sock", default: false }];
  return { root, home, proj, herdr1, herdr2, id1, listedFor };
};

test("[w114e39fb-b8b] continuity with home and listed: same folder reuses the id; changed folder ends it and grants a new one; unreadable refuses", async () => {
  const w = mkContWorld();
  // same folder: id reused
  const same = mkFx({ file: file({
    sessions: [session({ sid: SID, name: "shop", dir: w.proj, ino: String(w.id1.ino), birthNs: String(w.id1.birthNs) })],
    integrations: [],
  }) });
  same.choices.splice(0, same.choices.length, { name: "shop", ready: true, projectDir: w.proj, herdrDir: w.herdr1 });
  const sa = same.api({ home: w.home, listed: w.listedFor(w.herdr1), stat: fsStatDir, uid: UID });
  const sAns = parsedAnswer(await sa.change(changeBody({
    change: { kind: "create", label: "Cont", days: 30, grants: [{ session: "shop", scopes: ["sessions:read"] }] },
  })));
  assert.equal(sAns.ok, true, JSON.stringify(sAns));
  assert.equal(same.store.integrations()!.sessions.length, 1, "same folder kept the stored session");
  assert.equal(same.store.integrations()!.integrations[0]!.grants[0]!.sid, SID);

  // changed folder: old id ended, new id gets the grant, old grant dropped from this assistant
  const changed = mkFx({ file: file({
    sessions: [session({ sid: SID, name: "shop", dir: w.proj, ino: String(w.id1.ino), birthNs: String(w.id1.birthNs) })],
    integrations: [integration({ grants: [{ sid: SID, scopes: ["sessions:read"], at: NOW }] })],
  }) });
  changed.choices.splice(0, changed.choices.length, { name: "shop", ready: true, projectDir: w.proj, herdrDir: w.herdr2 });
  const ca = changed.api({ home: w.home, listed: w.listedFor(w.herdr2), stat: fsStatDir, uid: UID });
  const cAns = parsedAnswer(await ca.change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "shop", scopes: ["requests:create"] }] },
  })));
  assert.equal(cAns.ok, true, JSON.stringify(cAns));
  const ints = changed.store.integrations()!;
  const old = ints.sessions.find((s) => s.sid === SID)!;
  assert.notEqual(old.endedAt, null, "the old id was ended");
  const fresh = ints.sessions.find((s) => s.name === "shop" && s.sid !== SID)!;
  assert.ok(fresh !== undefined, "a new session id was created");
  assert.equal(ints.integrations[0]!.grants.some((g) => g.sid === SID), false, "old grant gone on the changed assistant");
  assert.equal(ints.integrations[0]!.grants.some((g) => g.sid === fresh.sid), true);

  // unreadable folder: not_ready, nothing written
  const bad = mkFx({ file: file({
    sessions: [session({ sid: SID, name: "shop", dir: w.proj, ino: String(w.id1.ino), birthNs: String(w.id1.birthNs) })],
    integrations: [],
  }) });
  bad.choices.splice(0, bad.choices.length, { name: "shop", ready: true, projectDir: w.proj, herdrDir: join(w.root, "missing") });
  const ba = bad.api({ home: w.home, listed: w.listedFor(join(w.root, "missing")), stat: fsStatDir, uid: UID });
  const bAns = parsedAnswer(await ba.change(changeBody({
    change: { kind: "create", label: "Cont", days: 30, grants: [{ session: "shop", scopes: ["sessions:read"] }] },
  })));
  assert.deepEqual(bAns, { ok: false, reason: "not_ready" });
  assert.equal(bad.store.integrations()!.integrations.length, 0);
  assert.equal(bad.store.integrations()!.sessions.find((s) => s.sid === SID)!.endedAt, null);
});

test("[w114e39fb-b8b] turn on refuses while memory is ahead of the disk (a revoke not saved yet)", async () => {
  let fail = true;
  const fx = mkFx({
    file: file({ on: false, integrations: [integration()] }),
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  assert.deepEqual(fx.store.revokeIntegration(IID, NOW), { ok: false, reason: "write_failed" });
  assert.equal(fx.store.ahead(), true);
  assert.equal(fx.store.integrations()!.integrations[0]!.revokedAt, NOW, "memory holds the revoke");
  const ans = parsedAnswer(await fx.api().change(changeBody({ change: { kind: "on" } })));
  assert.deepEqual(ans, { ok: false, reason: "write_failed" });
  assert.equal(fx.sw.calls.some((c) => c.fn === "on"), false, "the switch was not turned on");
  assert.equal(fx.store.integrations()!.integrations[0]!.revokedAt, NOW, "still revoked in memory");
  fail = false;
});

test("[w114e39fb-b8b] held request with unreadable work is shown and can be closed", async () => {
  const fx = mkFx({ file: file({ integrations: [integration()] }) });
  const rec = fx.addRequest({
    approval: { digest: "d".repeat(64), at: NOW, login: OWNER_LOGIN, assignment: ASSIGN, closeApproval: false, reviewer: null },
    phase: "held", dispatchAt: NOW,
  });
  fx.setWorkFacts(() => undefined);
  const msg = parsedMessage(await fx.api().message({ t: "agents.request", id: rec.id })) as AgentsRequestMsg;
  assert.equal(msg.t, "agents.request");
  if (msg.t === "agents.request") {
    assert.equal(msg.state, "needs_inspection");
    assert.equal(msg.actions.includes("close"), true);
    assert.equal("progress" in msg, false);
  }
});

test("[w114e39fb-b8b] add access drops ended grants of every session of the changed assistant, not of others", async () => {
  const endedSid = `ses_${"E".repeat(22)}`;
  const otherSid = `ses_${"O".repeat(22)}`;
  const fx = mkFx({ file: file({
    sessions: [
      session(),
      session({ sid: endedSid, name: "old", dir: "/home/old", endedAt: NOW - 100 }),
      session({ sid: otherSid, name: "other", dir: "/home/other" }),
    ],
    integrations: [
      integration({ grants: [
        { sid: SID, scopes: ["sessions:read"], at: NOW },
        { sid: endedSid, scopes: ["sessions:read"], at: NOW },
      ] }),
      integration({ id: IID2, label: "Other", grants: [{ sid: endedSid, scopes: ["sessions:read"], at: NOW }] }),
    ],
  }) });
  fx.choices.splice(0, fx.choices.length, { name: "shop", ready: true, projectDir: "/home/shop", herdrDir: "/home/shop/herdr" });
  const ans = parsedAnswer(await fx.api().change(changeBody({
    change: { kind: "widen", integration: IID, rev: 1, grants: [{ session: "shop", scopes: ["requests:read"] }] },
  })));
  assert.equal(ans.ok, true, JSON.stringify(ans));
  const ints = fx.store.integrations()!;
  assert.deepEqual(ints.integrations[0]!.grants.map((g) => g.sid), [SID]);
  assert.equal(ints.integrations[1]!.grants.some((g) => g.sid === endedSid), true, "other assistant untouched");
});

test("[w114e39fb-b8b] delete after a failed clean-up can be retried: unsent is dropped first", async () => {
  const fx = mkFx({ file: file({ integrations: [integration({ revokedAt: NOW - 100 })] }) });
  fx.ap.res.dropUnsent = { dropped: 0, pending: 0, expired: 0, failed: 1 };
  const api = fx.api();
  const first = parsedMessage(await api.message({ t: "agents.delete", op: "00000000000000a1", integration: IID })) as AgentsResultMsg;
  assert.equal(first.ok, false);
  if (!first.ok) assert.equal(first.code, "write_failed");
  assert.equal(fx.store.integrations()!.integrations.length, 1, "not deleted while clean-up failed");
  fx.ap.res.dropUnsent = { dropped: 1, pending: 0, expired: 0, failed: 0 };
  const second = parsedMessage(await api.message({ t: "agents.delete", op: "00000000000000a2", integration: IID })) as AgentsResultMsg;
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(fx.store.integrations()!.integrations.length, 0);
});

test("[w114e39fb-b8b] failed off on a hard-off store retries the write on the next tap", async () => {
  let fail = true;
  const fx = mkFx({
    file: file({ on: true, integrations: [] }),
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  putFile(join(fx.dataDir, "agent-api", "requests", `${RID}.json`), "{broken");
  const s = createAgentStore({
    configDir: fx.configDir, dataDir: fx.dataDir, now: () => NOW,
    writePrivate: (dir, base, text, o) => {
      if (base === INTEGRATIONS_FILE && fail) throw new Error("disk full");
      return writePrivateFile(dir, base, text, o);
    },
  });
  const offSw: OwnerSwitch = { ...fx.sw.sw, off: async () => ({ ok: true }) };
  const api = fx.api({ store: () => s, switch: offSw });
  const first = parsedMessage(await api.message({ t: "agents.off", op: "00000000000000b1" })) as AgentsResultMsg;
  assert.equal(first.ok, false);
  if (!first.ok) assert.equal(first.code, "write_failed");
  fail = false;
  const second = parsedMessage(await api.message({ t: "agents.off", op: "00000000000000b2" })) as AgentsResultMsg;
  assert.equal(second.ok, true, JSON.stringify(second));
  const disk = JSON.parse(readFileSync(join(fx.configDir, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(disk.on, false);
});


test("[w114e39fb-b8b] request note login_changed is shown on a pending request", async () => {
  const fx = mkFx();
  const rec = fx.addRequest();
  assert.equal(fx.store.appendAudit({ at: NOW, event: "dispatch_refused", correlationId: "c1", fields: { integration: IID, session: SID, request: rec.id, assignment: ASSIGN, state: "pending_approval", reason: "login_changed" } }).ok, true);
  const st = parsedState(fx.api());
  assert.equal(st.requests.find((r) => r.id === rec.id)!.note, "login_changed");
});

test("[w114e39fb-b11] a state that cannot be built says so, instead of an empty list that reads as nothing", () => {
  const fx = mkFx({ file: file({ integrations: [integration({})] }) });
  const broken = (patch: Record<string, unknown>) => () => new Proxy(fx.store, {
    get: (t, k) => k === "integrations" ? () => ({ ...t.integrations()!, ...patch }) : Reflect.get(t, k).bind(t),
  });
  // building throws
  assert.equal(parsedState(fx.api({ store: broken({ integrations: [null] }) })).paused, "files");
  // nothing of what was built is accepted: the last fallback
  assert.equal(fx.api({ store: broken({ listen: { port: 0, proxies: [] } }) }).state().paused, "files");
});
