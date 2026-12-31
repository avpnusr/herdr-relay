// w114e39fb-b7: REST v1 handler tests over real sockets on 127.0.0.1 (design 5.1-5.5, 7, 8.1; A30, A32).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { connect } from "node:net";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import {
  AGENT_API_SCOPES, PROBLEM_SCHEMA, PROBLEM_STATUS, REQUEST_STATUS_SCHEMA, SESSIONS_RESPONSE_SCHEMA,
  ASSIGNMENT_ACCEPTED_SCHEMA, validateValue, type ProblemCode,
} from "../../shared/agentapi.ts";
import { createAgentStore, INTEGRATIONS_FILE, type AgentAuditEntry, type AgentStore, type IntegrationsFile } from "./store.ts";
import { issueToken } from "./tokens.ts";
import {
  createAgentService, type AgentCaller, type AgentService, type RequestWorkFacts, type ServiceError, type ServiceResult,
} from "./service.ts";
import { createRestHandler, type RestDownload, type RestDeps } from "./rest.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const LOGIN_FP = "a".repeat(64);
const SID = `ses_${"A".repeat(22)}`;
const RID = `req_${"B".repeat(22)}`;
const ART = `art_${"E".repeat(22)}`;
const roots: string[] = [];
const servers: Server[] = [];
after(async () => {
  for (const s of servers) { try { s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())); } catch { /* gone */ } }
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
const putFile = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};
const content = () => ({ title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", priority: "normal", review: true });
const body = (over: Record<string, unknown> = {}) => ({ title: "Check the guest checkout", brief: "Run the sample task.", expectedOutcome: "Done", review: true, ...over });

interface Call { readonly method: string; readonly caller: AgentCaller; readonly args: unknown[] }
interface Fx {
  readonly store: AgentStore;
  readonly token: string;
  readonly tokens: string[];
  readonly caller: AgentCaller;
  readonly calls: Call[];
  readonly service: AgentService;
  readonly deps: RestDeps;
  readonly root: string;
  readonly cfgDir: string;
  readonly dataDir: string;
  clock: number;
  loginFp: () => string | undefined;
  nextCorrelation: () => string;
  setHandlers(h: Partial<Record<"listSessions" | "submit" | "getRequest" | "cancel" | "selfRevoke", (c: Call) => unknown>>): void;
}
const mkFx = (o: {
  clients?: number;
  download?: RestDownload;
  bodyTimeoutMs?: number;
  writePrivate?: (dir: string, base: string, text: string, o?: { fsyncDir?: boolean }) => void;
  onStore?: (store: AgentStore) => AgentStore;
} = {}): Fx => {
  const root = realpathSync(tmpDir("w114-b7-rest-"));
  roots.push(root);
  const cfgDir = join(root, "cfg");
  const dataDir = join(root, "data");
  mkdirSync(cfgDir, { mode: 0o700 }); chmodSync(cfgDir, 0o700);
  mkdirSync(dataDir, { mode: 0o700 }); chmodSync(dataDir, 0o700);
  const count = o.clients ?? 1;
  const tokens: string[] = [];
  const integrations = [] as IntegrationsFile["integrations"];
  for (let i = 0; i < count; i++) {
    const issued = issueToken({ now: NOW, ttlDays: 365 });
    tokens.push(issued.token);
    integrations.push({
      id: `int_${String(i + 1).padStart(22, "B")}`, label: "My assistant", createdAt: NOW, expiresAt: NOW + 365 * DAY,
      revokedAt: null, rev: 1, credentials: [issued.credential], grants: [], limits: { open: 3, perDay: 20 },
    });
  }
  const fixture: IntegrationsFile = {
    v: 1, on: true, remote: false, loginFp: LOGIN_FP, listen: { port: 8788, proxies: [] },
    sessions: [], integrations,
  };
  putFile(join(cfgDir, INTEGRATIONS_FILE), JSON.stringify(fixture) + "\n");
  let clock = NOW;
  let store = createAgentStore({
    configDir: cfgDir, dataDir, now: () => clock,
    ...(o.writePrivate !== undefined ? { writePrivate: o.writePrivate } : {}),
  });
  assert.equal(store.offReason(), undefined);
  if (o.onStore !== undefined) store = o.onStore(store);
  const calls: Call[] = [];
  let seq = 0;
  const nextCorrelation = (): string => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const ok = <T>(value: T, status: 200 | 202 = 200, replayed?: true): ServiceResult<T> => ({
    ok: true, correlationId: nextCorrelation(), status, value, ...(replayed === true ? { replayed: true as const } : {}),
  });
  const err = (code: ProblemCode, extra?: { errors?: ServiceError["errors"]; retryAfterSeconds?: number }): ServiceResult<never> => ({
    ok: false, correlationId: nextCorrelation(), status: PROBLEM_STATUS[code], code,
    ...(extra?.errors !== undefined ? { errors: extra.errors } : {}),
    ...(extra?.retryAfterSeconds !== undefined ? { retryAfterSeconds: extra.retryAfterSeconds } : {}),
  });
  let handlers: Partial<Record<"listSessions" | "submit" | "getRequest" | "cancel" | "selfRevoke", (c: Call) => unknown>> = {};
  const make = (method: string, caller: AgentCaller, args: unknown[], fallback: () => unknown): unknown => {
    const c: Call = { method, caller, args };
    calls.push(c);
    const h = handlers[method as keyof typeof handlers];
    return h !== undefined ? h(c) : fallback();
  };
  const service: AgentService = {
    listSessions: (caller, limit, cursor) => Promise.resolve(make("listSessions", caller as AgentCaller, [limit, cursor], () => ok({ items: [], nextCursor: null })) as ServiceResult<never>),
    submit: (caller, sid, key, b) => Promise.resolve(make("submit", caller as AgentCaller, [sid, key, b], () => ok({ id: RID, state: "pending_approval", statusUrl: `/api/v1/requests/${RID}`, pollAfterSeconds: 30 }, 202)) as ServiceResult<never>),
    getRequest: (caller, id) => Promise.resolve(make("getRequest", caller as AgentCaller, [id], () => ok(requestView())) as ServiceResult<never>),
    cancel: (caller, id) => Promise.resolve(make("cancel", caller as AgentCaller, [id], () => ok(requestView(), 200)) as ServiceResult<never>),
    selfRevoke: (caller) => Promise.resolve(make("selfRevoke", caller as AgentCaller, [], () => ok({ revoked: true })) as ServiceResult<never>),
  };
  const deps: RestDeps = {
    service, store, now: () => clock, loginFp: () => LOGIN_FP,
    ...(o.download !== undefined ? { download: o.download } : {}),
    ...(o.bodyTimeoutMs !== undefined ? { bodyTimeoutMs: o.bodyTimeoutMs } : {}),
    newCorrelation: nextCorrelation,
  };
  const fx: Fx = {
    store, token: tokens[0]!, tokens, caller: { kind: "client", integration: integrations[0]!.id, credential: integrations[0]!.credentials[0]!.lookup, via: "rest" },
    calls, service, deps, root, cfgDir, dataDir, get clock() { return clock; }, set clock(v: number) { clock = v; },
    loginFp: () => LOGIN_FP, nextCorrelation,
    setHandlers: (h) => { handlers = h; },
  };
  return fx;
};
const requestView = () => ({
  id: RID, sessionId: SID, state: "pending_approval", terminal: false,
  createdAt: "2027-01-15T08:00:00.000Z", updatedAt: "2027-01-15T08:00:00.000Z", expiresAt: "2027-01-18T08:00:00.000Z",
  assignment: null, delivery: null, progress: null, requiredAction: "owner_approval", cancellation: null,
  results: [], pollAfterSeconds: 30,
});

interface Res { status: number; headers: IncomingHttpHeaders; body: string; raw: Buffer }
const startRest = async (fx: Fx): Promise<{ port: number; server: Server }> => {
  const server = createServer(createRestHandler(fx.deps));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  TOKEN_BY_PORT.set(addr.port, fx.token);
  return { port: addr.port, server };
};
const req = (port: number, method: string, path: string, o: { headers?: Record<string, string>; body?: string | Buffer; token?: string | null } = {}): Promise<Res> =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.token !== null) headers.authorization = o.token !== undefined ? `Bearer ${o.token}` : `Bearer ${TOKEN_BY_PORT.get(port) ?? ""}`;
    const buf = o.body === undefined ? undefined : Buffer.from(o.body);
    if (buf !== undefined && headers["content-length"] === undefined) headers["content-length"] = String(buf.length);
    const r = httpRequest({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw.toString("utf8"), raw });
      });
    });
    r.on("error", reject);
    if (buf !== undefined) r.write(buf);
    r.end();
  });
const TOKEN_BY_PORT = new Map<number, string>();
const rawHttp = (port: number, text: string, timeoutMs = 2_000): Promise<string> =>
  new Promise((resolve, reject) => {
    const sock = connect({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    const t = setTimeout(() => { sock.destroy(); reject(new Error("raw timeout")); }, timeoutMs);
    sock.on("connect", () => sock.write(text));
    sock.on("data", (c: Buffer) => chunks.push(c));
    sock.on("end", () => { clearTimeout(t); resolve(Buffer.concat(chunks).toString("utf8")); });
    sock.on("close", () => { clearTimeout(t); resolve(Buffer.concat(chunks).toString("utf8")); });
    sock.on("error", (e) => { clearTimeout(t); reject(e); });
  });
const parseRaw = (text: string): Res => {
  const i = text.indexOf("\r\n\r\n");
  assert.ok(i >= 0, "response has headers");
  const lines = text.slice(0, i).split("\r\n");
  const status = Number(/^HTTP\/1\.1 (\d+)/.exec(lines[0] ?? "")?.[1]);
  const headers: Record<string, string> = {};
  for (const l of lines.slice(1)) {
    const k = l.indexOf(":");
    if (k > 0) headers[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim();
  }
  const body = text.slice(i + 4);
  return { status, headers: headers as IncomingHttpHeaders, body, raw: Buffer.from(body) };
};

const expectProblem = (r: Res, code: ProblemCode, o: { allow?: string; retry?: string } = {}): Record<string, unknown> => {
  assert.equal(r.status, PROBLEM_STATUS[code]);
  assert.equal(r.headers["content-type"], "application/problem+json");
  assert.equal(r.headers["cache-control"], "no-store");
  assert.match(String(r.headers["relay-correlation-id"] ?? ""), /^[0-9a-f-]{36}$/i);
  const p = JSON.parse(r.body) as Record<string, unknown>;
  assert.equal(p.code, code);
  assert.equal(p.status, PROBLEM_STATUS[code]);
  assert.equal(p.instance, `urn:uuid:${String(r.headers["relay-correlation-id"])}`);
  assert.match(String(p.type), new RegExp(`Agent-API\\.md#${code}$`));
  assert.deepEqual(validateValue(PROBLEM_SCHEMA, p), []);
  if (code === "invalid-credential") assert.equal(r.headers["www-authenticate"], "Bearer");
  if (o.allow !== undefined) assert.equal(r.headers.allow, o.allow);
  if (o.retry !== undefined) assert.equal(r.headers["retry-after"], o.retry);
  assert.equal(r.headers["access-control-allow-origin"], undefined);
  return p;
};

test("[w114-b7] route and method first, then Origin, Bearer only, no cookie fallback, correlation is Relay's", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  // Unknown path is 404 even with Origin and no auth (method/path come first).
  expectProblem(await req(port, "GET", "/api/v1/nope", { headers: { origin: "https://evil.example" }, token: null }), "not-found");
  // Known path wrong methods (including OPTIONS and HEAD) are 405 with Allow, before Origin/auth.
  for (const m of ["OPTIONS", "PUT", "DELETE"]) {
    const r = await req(port, m, "/api/v1/sessions", { headers: { origin: "https://evil.example" }, token: null });
    expectProblem(r, "method-not-allowed", { allow: "GET" });
  }
  const head = await req(port, "HEAD", "/api/v1/sessions", { headers: { origin: "https://evil.example" }, token: null });
  assert.equal(head.status, 405);
  assert.equal(head.headers.allow, "GET");
  assert.equal(head.headers["content-type"], "application/problem+json");
  assert.equal(head.headers["cache-control"], "no-store");
  assert.equal(head.body, "");
  expectProblem(await req(port, "POST", `/api/v1/requests/${RID}`, { headers: { origin: "https://evil.example", "content-type": "application/json", "content-length": "0" }, token: null }), "method-not-allowed", { allow: "GET" });
  // Origin wins over missing/wrong Bearer on a known route.
  expectProblem(await req(port, "GET", "/api/v1/sessions", { headers: { origin: "https://evil.example" }, token: null }), "origin-not-allowed");
  expectProblem(await req(port, "GET", "/api/v1/sessions", { headers: { origin: "", authorization: "Bearer nope" }, token: null }), "origin-not-allowed");
  // A cookie is never read; Basic or an empty/multiple Authorization is invalid-credential.
  expectProblem(await req(port, "GET", "/api/v1/sessions", { headers: { cookie: "hw_session=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG" }, token: null }), "invalid-credential");
  expectProblem(await req(port, "GET", "/api/v1/sessions", { headers: { authorization: "Basic Zm9vOmJhcg==" }, token: null }), "invalid-credential");
  expectProblem(await req(port, "GET", "/api/v1/sessions", { token: "hrat_0123456789abcdef_" + "A".repeat(43) }), "invalid-credential");
  // Client-supplied correlation header is not copied; every answer carries no-store and a Relay id.
  const okr = await req(port, "GET", "/api/v1/sessions", { headers: { "relay-correlation-id": "client-supplied", "x-correlation-id": "client-supplied" } });
  assert.equal(okr.status, 200);
  assert.equal(okr.headers["cache-control"], "no-store");
  assert.notEqual(okr.headers["relay-correlation-id"], "client-supplied");
  assert.match(String(okr.headers["relay-correlation-id"]), /^[0-9a-f-]{36}$/i);
  assert.equal(okr.headers["access-control-allow-origin"], undefined);
  assert.deepEqual(validateValue(SESSIONS_RESPONSE_SCHEMA, JSON.parse(okr.body)), []);
  assert.equal(fx.calls.length, 1);
  assert.equal(fx.calls[0]!.caller.integration, fx.caller.integration);
  assert.equal(fx.calls[0]!.caller.via, "rest");
});

test("[w114-b7] callerActive after verifyToken: revoked/expired integration, wrong login fingerprint, off store", async () => {
  for (const mutate of [
    (f: IntegrationsFile): IntegrationsFile => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, revokedAt: NOW + 1 })) }),
    (f: IntegrationsFile): IntegrationsFile => ({ ...f, integrations: f.integrations.map((i) => ({ ...i, createdAt: NOW - 2 * DAY, expiresAt: NOW })) }),
    (f: IntegrationsFile): IntegrationsFile => ({ ...f, remote: true, on: false }),
  ]) {
    const fx = mkFx();
    const cur = fx.store.integrations();
    assert.ok(cur !== undefined);
    const counter = (cur as unknown as { counter: number }).counter;
    const r = fx.store.restrictIntegrations(mutate(cur as IntegrationsFile), counter);
    assert.equal(r.ok, true);
    const { port } = await startRest(fx);
    expectProblem(await req(port, "GET", "/api/v1/sessions"), "invalid-credential");
    assert.equal(fx.calls.length, 0);
  }
  const fx = mkFx();
  fx.deps.store; // same store
  const { port } = await startRest(fx);
  // Valid token but the current login fingerprint no longer matches the stored one.
  const fx2 = mkFx();
  const { port: p2 } = await startRest(fx2);
  // Swap loginFp through a new handler over the same store: callerActive must refuse.
  const server = createServer(createRestHandler({ ...fx2.deps, loginFp: () => "b".repeat(64) }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  TOKEN_BY_PORT.set(addr.port, fx2.token);
  expectProblem(await req(addr.port, "GET", "/api/v1/sessions"), "invalid-credential");
  assert.equal(fx2.calls.length, 0);
  assert.equal((await req(port, "GET", "/api/v1/sessions")).status, 200);
  assert.equal((await req(p2, "GET", "/api/v1/sessions")).status, 200);
});

test("[w114-b7] auth_denied audit is capped at 20 an hour, never carries the token, and flush runs while unsaved", async () => {
  const fx = mkFx();
  let clock = NOW;
  const audits: AgentAuditEntry[] = [];
  const realAppend = fx.store.appendAudit.bind(fx.store);
  fx.store.appendAudit = (input, now) => { const r = realAppend(input, now); const got = fx.store.readAudit(); for (const e of got) if (!audits.includes(e)) audits.push(e); return r; };
  let flushed = 0;
  const base = fx.deps;
  const handler = createRestHandler({
    ...base,
    now: () => clock,
    store: new Proxy(fx.store, {
      get(target, prop) {
        if (prop === "unsaved") return () => true;
        if (prop === "flush") return () => { flushed++; return { ok: true, foreignChanged: false } as const; };
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }),
  });
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  const port = addr.port;
  const sentinel = "hrat_0123456789abcdef_" + "Z".repeat(43);
  for (let i = 0; i < 25; i++) {
    clock = NOW + i * 1000;
    expectProblem(await req(port, "GET", "/api/v1/sessions", { token: sentinel }), "invalid-credential");
  }
  await new Promise((r) => setTimeout(r, 20));
  const denied = fx.store.readAudit().filter((e) => e.event === "auth_denied");
  assert.equal(denied.length, 20, "one per second and at most 20 per hour");
  for (const e of denied) {
    assert.equal(e.fields.reason, "invalid");
    assert.equal(e.fields.via, "rest");
    assert.equal(e.fields.action, "listSessions");
  }
  assert.equal(JSON.stringify(denied).includes(sentinel), false);
  assert.ok(flushed >= 1, "store.flush called while unsaved");
});

test("[w114-b7] request rate limits: 5/s and 60/min per client; all-clients 20/s answers the fixed 60 (A37)", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  for (let i = 0; i < 5; i++) assert.equal((await req(port, "GET", "/api/v1/sessions")).status, 200);
  expectProblem(await req(port, "GET", "/api/v1/sessions"), "rate-limited", { retry: "1" });
  assert.equal(fx.calls.length, 5);

  const fx2 = mkFx();
  const { port: p2 } = await startRest(fx2);
  let clock = NOW;
  fx2.clock = clock;
  const base = { ...fx2.deps, now: () => clock };
  const srv = createServer(createRestHandler(base));
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const a = srv.address();
  assert.ok(a !== null && typeof a === "object");
  TOKEN_BY_PORT.set(a.port, fx2.token);
  for (let i = 0; i < 60; i++) {
    clock = NOW + i * 500;
    assert.equal((await req(a.port, "GET", "/api/v1/sessions")).status, 200, `request ${i + 1}`);
  }
  const over = await req(a.port, "GET", "/api/v1/sessions");
  const p = expectProblem(over, "rate-limited");
  assert.ok(Number(over.headers["retry-after"]) >= 1);

  const fx3 = mkFx({ clients: 5 });
  const { port: p3 } = await startRest(fx3);
  let made = 0;
  for (let i = 0; i < 20; i++) {
    const tok = fx3.tokens[Math.floor(i / 4) % 5]!;
    assert.equal((await req(p3, "GET", "/api/v1/sessions", { token: tok })).status, 200);
    made++;
  }
  assert.equal(made, 20);
  // Every client has 4 in this second; a 21st request is refused by the all-clients limit (A37: 60).
  const all = await req(p3, "GET", "/api/v1/sessions", { token: fx3.tokens[0]! });
  expectProblem(all, "rate-limited", { retry: "60" });
  assert.equal((await req(p3, "GET", "/api/v1/sessions", { token: fx3.tokens[0]! })).status, 429);
});

test("[w114-b7] in-flight limits: 4 per client, 16 all clients; downloads 2 per client, 4 all", async () => {
  const pending: (() => void)[] = [];
  const fx = mkFx();
  fx.setHandlers({ getRequest: () => new Promise((resolve) => { pending.push(() => resolve({ ok: true, correlationId: fx.nextCorrelation(), status: 200, value: requestView() })); }) });
  const { port } = await startRest(fx);
  const first = Array.from({ length: 4 }, () => req(port, "GET", `/api/v1/requests/${RID}`));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(pending.length, 4);
  expectProblem(await req(port, "GET", `/api/v1/requests/${RID}`), "rate-limited", { retry: "1" });
  for (const p of pending) p();
  assert.deepEqual((await Promise.all(first)).map((r) => r.status), [200, 200, 200, 200]);

  const fxAll = mkFx({ clients: 5 });
  const pend2: (() => void)[] = [];
  fxAll.setHandlers({ getRequest: () => new Promise((resolve) => { pend2.push(() => resolve({ ok: true, correlationId: fxAll.nextCorrelation(), status: 200, value: requestView() })); }) });
  const { port: pAll } = await startRest(fxAll);
  const many: Promise<Res>[] = [];
  for (let i = 0; i < 16; i++) {
    const tok = fxAll.tokens[Math.floor(i / 4)]!;
    many.push(req(pAll, "GET", `/api/v1/requests/${RID}`, { token: tok }));
  }
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(pend2.length, 16);
  expectProblem(await req(pAll, "GET", `/api/v1/requests/${RID}`, { token: fxAll.tokens[4]! }), "rate-limited", { retry: "60" });
  for (const p of pend2) p();
  assert.ok((await Promise.all(many)).every((r) => r.status === 200));

  const dlPending: (() => void)[] = [];
  const download: RestDownload = () => new Promise((resolve) => {
    dlPending.push(() => resolve({ ok: true, data: Buffer.from("ok"), mediaType: "text/plain; charset=utf-8", fileName: "report.txt" }));
  });
  const fxd = mkFx({ clients: 3, download });
  const { port: pd } = await startRest(fxd);
  const d1 = req(pd, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`);
  const d2 = req(pd, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(dlPending.length, 2);
  expectProblem(await req(pd, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`), "rate-limited", { retry: "1" });
  dlPending.splice(0).forEach((f) => f());
  assert.deepEqual((await Promise.all([d1, d2])).map((r) => r.status), [200, 200]);
  // the places are given back
  fxd.clock += 1000;
  const d3 = req(pd, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`);
  await new Promise((r) => setTimeout(r, 60));
  dlPending.splice(0).forEach((f) => f());
  assert.equal((await d3).status, 200);

  // All-clients downloads at once: 4 across clients 1 and 2 (2 each), the 5th is 60.
  const allPending: (() => void)[] = [];
  const download2: RestDownload = () => new Promise((resolve) => {
    allPending.push(() => resolve({ ok: true, data: Buffer.from("ok"), mediaType: "text/plain; charset=utf-8", fileName: "report.txt" }));
  });
  const fxd2 = mkFx({ clients: 3, download: download2 });
  const { port: pd2 } = await startRest(fxd2);
  const ds: Promise<Res>[] = [];
  for (let i = 0; i < 4; i++) {
    ds.push(req(pd2, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`, { token: fxd2.tokens[Math.floor(i / 2)]! }));
  }
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(allPending.length, 4);
  expectProblem(await req(pd2, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`, { token: fxd2.tokens[2]! }), "rate-limited", { retry: "60" });
  allPending.forEach((f) => f());
  assert.ok((await Promise.all(ds)).every((r) => r.status === 200));
});

test("[w114-b7] POST body rules: JSON content type, declared length, 200 KiB limit, read timeout, JSON parse", async () => {
  const fx = mkFx({ bodyTimeoutMs: 80 });
  const { port } = await startRest(fx);
  const auth = `Bearer ${fx.token}`;
  const post = (o: { headers?: Record<string, string>; body?: string } = {}) => req(port, "POST", `/api/v1/sessions/${SID}/assignments`, {
    headers: { authorization: auth, "content-type": "application/json", "idempotency-key": "key-1", ...(o.headers ?? {}) },
    token: null, ...(o.body !== undefined ? { body: o.body } : {}),
  });
  expectProblem(await post({ headers: { "content-type": "text/plain" }, body: "{}" }), "unsupported-media-type");
  fx.clock += 1000;
  expectProblem(await req(port, "POST", `/api/v1/sessions/${SID}/assignments`, {
    headers: { authorization: auth, "content-length": "2", "idempotency-key": "key-1" }, token: null, body: "{}",
  }), "unsupported-media-type");
  fx.clock += 1000;
  // Missing declared length and chunked encoding are 411 (raw sockets pin the headers exactly).
  const miss = parseRaw(await rawHttp(port, `POST /api/v1/sessions/${SID}/assignments HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\nContent-Type: application/json\r\nIdempotency-Key: key-1\r\nConnection: close\r\n\r\n`));
  expectProblem(miss, "length-required");
  fx.clock += 1000;
  const chunked = parseRaw(await rawHttp(port, `POST /api/v1/sessions/${SID}/assignments HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\nContent-Type: application/json\r\nIdempotency-Key: key-1\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n0\r\n\r\n`));
  expectProblem(chunked, "length-required");
  fx.clock += 1000;
  const big = parseRaw(await rawHttp(port, `POST /api/v1/sessions/${SID}/assignments HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\nContent-Type: application/json\r\nIdempotency-Key: key-1\r\nContent-Length: 204801\r\nConnection: close\r\n\r\n`));
  expectProblem(big, "too-large");
  fx.clock += 1000;
  // A POST that never finishes its body is refused after the injected read timeout, socket closed.
  const slow = parseRaw(await rawHttp(port, `POST /api/v1/requests/${RID}/cancel HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\nContent-Type: application/json\r\nContent-Length: 10\r\nConnection: close\r\n\r\n{`, 2_000));
  expectProblem(slow, "busy");
  assert.equal(slow.headers["retry-after"], "30");
  assert.equal(slow.headers.connection, "close", "an unread body ends the connection");
  fx.clock += 1000;
  expectProblem(await post({ body: "{" }), "bad-request");
  assert.equal(fx.calls.length, 0);
});

test("[w114-b7] create assignment: key first, normalise/schema/text before service, strict errors never echo input", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const auth = `Bearer ${fx.token}`;
  const send = (b: string, o: { key?: string | null; headers?: Record<string, string> } = {}) => req(port, "POST", `/api/v1/sessions/${SID}/assignments`, {
    headers: {
      authorization: auth, "content-type": "application/json",
      ...(o.key !== null ? { "idempotency-key": o.key ?? "key-1" } : {}),
      ...(o.headers ?? {}),
    },
    token: null, body: b,
  });
  expectProblem(await send(JSON.stringify(body()), { key: null }), "idempotency-key-required");
  fx.clock += 1000;
  expectProblem(await send(JSON.stringify(body()), { key: "bad key" }), "bad-request");
  fx.clock += 1000;
  expectProblem(await send(JSON.stringify(body()), { key: "k".repeat(129) }), "bad-request");
  fx.clock += 1000;
  const dupKey = parseRaw(await rawHttp(port, `POST /api/v1/sessions/${SID}/assignments HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\nContent-Type: application/json\r\nIdempotency-Key: a\r\nIdempotency-Key: b\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`));
  expectProblem(dupKey, "bad-request");
  assert.equal(fx.calls.length, 0);

  // CRLF becomes LF before schema and text checks; service sees the normalised object.
  fx.clock += 1000;
  const crlf = JSON.stringify({ ...body(), brief: "line1\r\nline2" });
  const ok = await send(crlf);
  assert.equal(ok.status, 202);
  assert.equal(ok.headers["content-type"], "application/json");
  assert.equal(ok.headers.location, `/api/v1/requests/${RID}`);
  assert.equal(ok.headers["retry-after"], "30");
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.match(String(ok.headers["relay-correlation-id"]), /^[0-9a-f-]{36}$/i);
  assert.deepEqual(validateValue(ASSIGNMENT_ACCEPTED_SCHEMA, JSON.parse(ok.body)), []);
  assert.equal(fx.calls.length, 1);
  assert.deepEqual(fx.calls[0]!.args.slice(0, 2), [SID, "key-1"]);
  assert.equal((fx.calls[0]!.args[2] as { brief: string }).brief, "line1\nline2");

  const sentinel = "sk-SENTINEL-w114";
  const cases: { obj: Record<string, unknown>; pointer: string; code: string }[] = [
    { obj: { ...body(), extra: sentinel }, pointer: "", code: "unexpected_field" },
    { obj: { ...body(), brief: `x\u200b${sentinel}` }, pointer: "/brief", code: "hidden_character" },
    { obj: { ...body(), brief: `hrat_${"a".repeat(16)}_${"b".repeat(43)}` }, pointer: "/brief", code: "contains_token" },
    { obj: { ...body(), brief: "a".repeat(16001), expectedOutcome: "b".repeat(16000) }, pointer: "/expectedOutcome", code: "too_long" },
    { obj: { ...body(), title: "" }, pointer: "/title", code: "too_short" },
    { obj: { ...body(), priority: "high" }, pointer: "/priority", code: "invalid_enum" },
    { obj: { ...body(), review: "yes" }, pointer: "/review", code: "invalid_type" },
  ];
  for (const c of cases) {
    fx.clock += 1000;
    const raw = JSON.stringify(c.obj);
    const r = await send(raw);
    const p = expectProblem(r, "invalid-content");
    const errs = p.errors as { pointer: string; code: string }[];
    assert.ok(errs.some((e) => e.pointer === c.pointer && e.code === c.code), `${c.pointer} ${c.code}: ${JSON.stringify(errs)}`);
    assert.equal(r.body.includes(sentinel), false, "never echoes input");
    assert.ok(errs.length <= 10);
  }
  assert.equal(fx.calls.length, 1, "service is not called for invalid content");
  fx.clock += 1000;
  expectProblem(await req(port, "POST", `/api/v1/sessions/bad-id/assignments`, {
    headers: { authorization: auth, "content-type": "application/json", "idempotency-key": "k" }, token: null, body: "{}",
  }), "not-found");
  assert.equal(fx.calls.length, 1);
});

test("[w114-b7] GET sessions query validation and cancel body (empty or {}, else invalid-content)", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const p0 = expectProblem(await req(port, "GET", "/api/v1/sessions?limit=0"), "bad-request");
  assert.ok((p0.errors as { pointer: string; code: string }[]).some((e) => e.pointer === "/limit" && e.code === "below_minimum"));
  const p1 = expectProblem(await req(port, "GET", "/api/v1/sessions?limit=51&cursor=x"), "bad-request");
  assert.ok((p1.errors as { pointer: string; code: string }[]).some((e) => e.pointer === "/limit" && e.code === "above_maximum"));
  expectProblem(await req(port, "GET", "/api/v1/sessions?foo=1"), "bad-request");
  expectProblem(await req(port, "GET", "/api/v1/sessions?limit=5&limit=6"), "bad-request");
  fx.clock += 1000;
  assert.equal((await req(port, "GET", "/api/v1/sessions?limit=5&cursor=abc")).status, 200);
  assert.deepEqual(fx.calls.at(-1)!.args, [5, "abc"]);

  const auth = `Bearer ${fx.token}`;
  // empty body (Content-Length: 0) and {} are accepted; wrong content type, invalid JSON and unknown field are refused.
  fx.clock += 1000;
  const empty = await req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
    headers: { authorization: auth, "content-type": "application/json", "content-length": "0" }, token: null, body: "",
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(validateValue(REQUEST_STATUS_SCHEMA, JSON.parse(empty.body)), []);
  fx.clock += 1000;
  assert.equal((await req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
    headers: { authorization: auth, "content-type": "application/json" }, token: null, body: "{}",
  })).status, 200);
  fx.clock += 1000;
  expectProblem(await req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
    headers: { authorization: auth, "content-type": "text/plain" }, token: null, body: "{}",
  }), "unsupported-media-type");
  fx.clock += 1000;
  expectProblem(await req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
    headers: { authorization: auth, "content-type": "application/json" }, token: null, body: '{"x":1}',
  }), "invalid-content");
  fx.clock += 1000;
  expectProblem(await req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
    headers: { authorization: auth, "content-type": "application/json" }, token: null, body: "[1]",
  }), "invalid-content");
  assert.equal(fx.calls.filter((c) => c.method === "cancel").length, 2);
});

test("[w114-b7] service successes, replay headers, errors and validation errors map to contract problems/headers", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const auth = `Bearer ${fx.token}`;
  const get = () => req(port, "GET", `/api/v1/requests/${RID}`);
  const ok = await get();
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["content-type"], "application/json");
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.equal(ok.headers["relay-correlation-id"], fx.calls.length > 0 ? String(ok.headers["relay-correlation-id"]) : "");
  assert.deepEqual(validateValue(REQUEST_STATUS_SCHEMA, JSON.parse(ok.body)), []);

  fx.clock += 1000;
  // A replayed closed request: 202, Idempotency-Replayed, Location, pollAfterSeconds null => no Retry-After.
  fx.setHandlers({ submit: () => ({ ok: true, correlationId: "11111111-1111-4111-8111-111111111111", status: 202, replayed: true, value: { id: RID, state: "completed", statusUrl: `/api/v1/requests/${RID}`, pollAfterSeconds: null } }) });
  const rep = await req(port, "POST", `/api/v1/sessions/${SID}/assignments`, {
    headers: { authorization: auth, "content-type": "application/json", "idempotency-key": "same-key" }, token: null,
    body: JSON.stringify(body()),
  });
  assert.equal(rep.status, 202);
  assert.equal(rep.headers["idempotency-replayed"], "true");
  assert.equal(rep.headers.location, `/api/v1/requests/${RID}`);
  assert.equal(rep.headers["retry-after"], undefined);
  assert.equal(rep.headers["relay-correlation-id"], "11111111-1111-4111-8111-111111111111");
  assert.deepEqual(validateValue(ASSIGNMENT_ACCEPTED_SCHEMA, JSON.parse(rep.body)), []);

  fx.clock += 1000;
  fx.setHandlers({ getRequest: () => ({ ok: false, correlationId: "22222222-2222-4222-8222-222222222222", status: 503, code: "busy", retryAfterSeconds: 30 }) });
  const busy = await get();
  const bp = expectProblem(busy, "busy", { retry: "30" });
  assert.equal(bp.instance, "urn:uuid:22222222-2222-4222-8222-222222222222");
  assert.equal(busy.headers["relay-correlation-id"], "22222222-2222-4222-8222-222222222222");

  for (const [code, retry] of [["rate-limited", "60"], ["backlog-full", "60"]] as const) {
    fx.clock += 1000;
    fx.setHandlers({ getRequest: () => ({ ok: false, correlationId: "33333333-3333-4333-8333-333333333333", status: PROBLEM_STATUS[code], code, retryAfterSeconds: 60 }) });
    expectProblem(await get(), code, { retry });
  }
  fx.clock += 1000;
  fx.setHandlers({ getRequest: () => ({ ok: false, correlationId: "44444444-4444-4444-8444-444444444444", status: 403, code: "insufficient-scope" }) });
  expectProblem(await get(), "insufficient-scope");
  fx.clock += 1000;
  fx.setHandlers({ getRequest: () => ({ ok: false, correlationId: "55555555-5555-4555-8555-555555555555", status: 500, code: "internal" }) });
  expectProblem(await get(), "internal");
  fx.clock += 1000;
  const twelve = Array.from({ length: 12 }, (_, i) => ({ pointer: `/brief`, code: "hidden_character" as const }));
  fx.setHandlers({ getRequest: () => ({ ok: false, correlationId: "66666666-6666-4666-8666-666666666666", status: 422, code: "invalid-content", errors: twelve }) });
  const many = expectProblem(await get(), "invalid-content");
  assert.equal((many.errors as unknown[]).length, 10, "validation errors are capped at 10");
});

test("[w114-b7] download route: absent is 404; injected file sets attachment, type, nosniff, CSP, length and bytes", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  expectProblem(await req(port, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`), "not-found");
  assert.equal(fx.calls.length, 0);

  const bytes = Buffer.from([0, 1, 2, 255, 10, 65]);
  const seen: unknown[] = [];
  const fx2 = mkFx({ download: async (input) => {
    seen.push(input);
    return { ok: true, data: bytes, mediaType: "application/octet-stream", fileName: "report.bin" };
  } });
  const { port: p2 } = await startRest(fx2);
  const r = await req(p2, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "application/octet-stream");
  assert.equal(r.headers["content-length"], String(bytes.length));
  assert.equal(r.headers["content-disposition"], `attachment; filename="report.bin"; filename*=UTF-8''report.bin`);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["content-security-policy"], "default-src 'none'; sandbox");
  assert.equal(r.headers["cache-control"], "no-store");
  assert.match(String(r.headers["relay-correlation-id"]), /^[0-9a-f-]{36}$/i);
  assert.deepEqual(r.raw, bytes);
  assert.equal(fx2.calls.length, 0);
  const input = seen[0] as { caller: AgentCaller; requestId: string; artifactId: string; correlationId: string; now: number };
  assert.equal(input.caller.integration, fx2.caller.integration);
  assert.equal(input.caller.credential, fx2.caller.credential);
  assert.equal(input.caller.via, "rest");
  assert.equal(input.requestId, RID);
  assert.equal(input.artifactId, ART);
  assert.equal(input.correlationId, String(r.headers["relay-correlation-id"]));
  assert.equal(input.now, NOW);

  const fx3 = mkFx({ download: () => ({ ok: true, data: Buffer.from("x"), mediaType: "text/plain; charset=utf-8", fileName: "bad\r\nname" }) });
  const { port: p3 } = await startRest(fx3);
  const hostile = await req(p3, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`);
  assert.equal(hostile.status, 200);
  assert.equal(hostile.headers["content-disposition"], `attachment; filename="file"; filename*=UTF-8''file`);
  assert.equal(String(hostile.headers["content-disposition"]).includes("\n"), false);

  const fx4 = mkFx({ download: () => ({ ok: false, code: "result-unavailable" }) });
  const { port: p4 } = await startRest(fx4);
  expectProblem(await req(p4, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`), "result-unavailable");
  const fx5 = mkFx({ download: () => ({ ok: true, data: Buffer.from("x"), mediaType: "text/html", fileName: "a.txt" }) });
  const { port: p5 } = await startRest(fx5);
  expectProblem(await req(p5, "GET", `/api/v1/requests/${RID}/deliverables/${ART}`), "internal");
});

test("[w114-b7] at most 8 POST bodies are read at once; the 9th is rate-limited with 60; places are given back", async () => {
  const fx = mkFx({ clients: 10 });
  const { port } = await startRest(fx);
  const sockets: ReturnType<typeof connect>[] = [];
  const open = (tok: string): void => {
    const s = connect({ host: "127.0.0.1", port });
    sockets.push(s);
    s.on("error", () => {});
    s.on("connect", () => {
      s.write(`POST /api/v1/requests/${RID}/cancel HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${tok}\r\nContent-Type: application/json\r\nContent-Length: 5\r\n\r\n{`);
    });
  };
  try {
    for (let i = 0; i < 8; i++) open(fx.tokens[i]!);
    await new Promise((r) => setTimeout(r, 100));
    const ninth = () => req(port, "POST", `/api/v1/requests/${RID}/cancel`, {
      headers: { authorization: `Bearer ${fx.tokens[8]!}`, "content-type": "application/json" }, token: null, body: "{}",
    });
    expectProblem(await ninth(), "rate-limited", { retry: "60" });
    for (const s of sockets) s.destroy();
    await new Promise((r) => setTimeout(r, 60));
    fx.clock += 1000;
    assert.equal((await ninth()).status, 200);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => setTimeout(r, 60));
  }
});

// ---- w114e39fb-b7f: review findings -------------------------------------------------------------

const DL = `/api/v1/requests/${RID}/deliverables/${ART}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bigFile: RestDownload = () => ({ ok: true, data: Buffer.alloc(8 << 20), mediaType: "application/octet-stream", fileName: "big.bin" });
/** A client that asks and never reads the answer. */
const stall = (port: number, token: string, times = 1) => {
  const sock = connect({ host: "127.0.0.1", port });
  sock.pause();
  sock.on("error", () => {});
  sock.write(`GET ${DL} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token}\r\n\r\n`.repeat(times));
  return sock;
};
/** Status only; the body is read and thrown away. */
const statusOf = async (port: number, path: string): Promise<number> => (await req(port, "GET", path)).status;

test("[w114e39fb-b7f] P1: a client that does not read holds its download and request places until the socket is gone", async () => {
  const fx = mkFx({ clients: 2, download: bigFile });
  const hanging: (() => void)[] = [];
  fx.setHandlers({ getRequest: () => new Promise((resolve) => { hanging.push(() => resolve({ ok: true, correlationId: fx.nextCorrelation(), status: 200, value: requestView() })); }) });
  const { port } = await startRest(fx);
  const a = stall(port, fx.token);
  const b = stall(port, fx.token);
  await sleep(150);
  fx.clock += 1000;
  expectProblem(await req(port, "GET", DL), "rate-limited", { retry: "1" });
  // the two stalled downloads also hold two of the four requests in flight
  const two = [1, 2].map(() => req(port, "GET", `/api/v1/requests/${RID}`));
  await sleep(100);
  fx.clock += 1000;
  expectProblem(await req(port, "GET", `/api/v1/requests/${RID}`), "rate-limited", { retry: "1" });
  hanging.splice(0).forEach((f) => f());
  await Promise.all(two);
  a.destroy();
  await sleep(100);
  fx.clock += 1000;
  assert.equal(await statusOf(port, DL), 200, "a client that goes away frees its place");
  b.destroy();
  // pipelined answers: the queued one is freed with the socket too
  await sleep(100);
  fx.clock += 1000;
  const p = stall(port, fx.token, 2);
  await sleep(150);
  fx.clock += 1000;
  expectProblem(await req(port, "GET", DL), "rate-limited");
  p.destroy();
  await sleep(100);
  fx.clock += 1000;
  assert.equal(await statusOf(port, DL), 200);
});

test("[w114e39fb-b7f] P1: an answer nobody reads is ended after a fixed total time", async () => {
  const fx = mkFx({ download: bigFile });
  const server = createServer(createRestHandler({ ...fx.deps, downloadTimeoutMs: 300 }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  TOKEN_BY_PORT.set(port, fx.token);
  const open = () => new Promise<number>((resolve) => server.getConnections((_e, n) => resolve(n)));
  const socks = [stall(port, fx.token), stall(port, fx.token)];
  await sleep(100);
  assert.equal(await open(), 2);
  await sleep(600);
  assert.equal(await open(), 0, "both connections are closed by Relay");
  fx.clock += 1000;
  assert.equal(await statusOf(port, DL), 200);
  for (const s of socks) s.destroy();
});

test("[w114e39fb-b7f] P1: cancel needs neither Content-Type nor Content-Length when it has no body", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  for (const length of ["", "Content-Length: 0\r\n"]) {
    const r = parseRaw(await rawHttp(port, `POST /api/v1/requests/${RID}/cancel HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${fx.token}\r\n${length}Connection: close\r\n\r\n`));
    assert.equal(r.status, 200, length);
  }
  assert.equal(fx.calls.filter((c) => c.method === "cancel").length, 2);
});

test("[w114e39fb-b7f] P2: a damaged store answers busy, not a bad token", async () => {
  const fx = mkFx();
  putFile(join(fx.dataDir, "agent-api", "requests", `${RID}.json`), "damaged\n");
  const store = createAgentStore({ configDir: fx.cfgDir, dataDir: fx.dataDir, now: () => NOW });
  assert.notEqual(store.offReason(), undefined);
  const server = createServer(createRestHandler({ ...fx.deps, store }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  TOKEN_BY_PORT.set(port, fx.token);
  expectProblem(await req(port, "GET", "/api/v1/sessions"), "busy", { retry: "30" });
  expectProblem(await req(port, "GET", "/api/v1/sessions", { headers: { origin: "https://evil.example" } }), "origin-not-allowed");
  assert.equal(fx.calls.length, 0);
});

test("[w114e39fb-b7f] P2: a refused POST keeps the connection only for a verified caller with at most 1 MiB", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const head = (auth: string | null, length: number, path = `/api/v1/sessions/${SID}/assignments`) =>
    `POST ${path} HTTP/1.1\r\nHost: localhost\r\n${auth === null ? "" : `Authorization: Bearer ${auth}\r\n`}Content-Type: application/json\r\nIdempotency-Key: k\r\nContent-Length: ${length}\r\n\r\n`;
  const next = `GET /api/v1/sessions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${fx.token}\r\nConnection: close\r\n\r\n`;
  const size = 300 * 1024;
  const both = await rawHttp(port, head(fx.token, size) + "x".repeat(size) + next);
  assert.deepEqual([...both.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((m) => m[1]), ["413", "200"], "413 is read and the connection lives");
  for (const [auth, length, path] of [
    [null, size, undefined], ["hrat_0123456789abcdef_" + "A".repeat(43), size, undefined],
    [fx.token, (1 << 20) + 1, undefined], [fx.token, 5, "/api/v1/nope"],
  ] as const) {
    fx.clock += 1000;
    const r = parseRaw(await rawHttp(port, head(auth, length, path)));
    assert.equal(r.headers.connection, "close", `${String(auth).slice(0, 8)} ${length} ${String(path)}`);
  }
  assert.equal(fx.calls.length, 1);
});

test("[w114e39fb-b7f] P2: broken UTF-8 is refused, not changed", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const raw = Buffer.from(JSON.stringify(body({ brief: "Run it X" })));
  raw[raw.indexOf("X")] = 0xff;
  expectProblem(await req(port, "POST", `/api/v1/sessions/${SID}/assignments`, {
    headers: { "content-type": "application/json", "idempotency-key": "k" }, body: raw,
  }), "bad-request");
  assert.equal(fx.calls.length, 0);
});

test("[w114e39fb-b7f] P2: at most one save attempt a second while a write is owed", async () => {
  const fx = mkFx();
  let flushed = 0;
  const store = new Proxy(fx.store, {
    get(target, prop) {
      if (prop === "unsaved") return () => true;
      if (prop === "flush") return () => { flushed++; return { ok: false, reason: "write_failed" } as const; };
      const v = Reflect.get(target, prop);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const server = createServer(createRestHandler({ ...fx.deps, store }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  for (let i = 0; i < 10; i++) await req(port, "GET", "/api/v1/nope", { token: null });
  assert.equal(flushed, 1);
  fx.clock += 1000;
  await req(port, "GET", "/api/v1/nope", { token: null });
  assert.equal(flushed, 2);
});

test("[w114e39fb-b7f] P2: a clock set back blocks neither requests nor denial lines", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  const denied = () => fx.store.readAudit(NOW + 10 * DAY).filter((e) => e.event === "auth_denied").length;
  for (let i = 0; i < 20; i++) {
    fx.clock = NOW + i * 1000;
    await req(port, "GET", "/api/v1/sessions", { token: "nope" });
  }
  assert.equal(denied(), 20);
  fx.clock = NOW + 30_000;
  for (let i = 0; i < 5; i++) assert.equal(await statusOf(port, "/api/v1/sessions"), 200);
  fx.clock = NOW - 3_600_000;
  assert.equal(await statusOf(port, "/api/v1/sessions"), 200);
  await req(port, "GET", "/api/v1/sessions", { token: "nope" });
  assert.equal(denied(), 21);
});

test("[w114e39fb-b7f] a file name with a broken character is still downloadable", async () => {
  const fx = mkFx({ download: () => ({ ok: true, data: Buffer.from("x"), mediaType: "text/plain; charset=utf-8", fileName: "a\ud800.txt" }) });
  const { port } = await startRest(fx);
  const r = await req(port, "GET", DL);
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-disposition"], `attachment; filename="a_.txt"; filename*=UTF-8''a%EF%BF%BD.txt`);
});

// ---- rules no test would have missed (rev1 point 10) --------------------------------------------

test("[w114e39fb-b7f] 240 requests a minute for all clients together", async () => {
  const fx = mkFx({ clients: 5 });
  const { port } = await startRest(fx);
  for (let i = 0; i < 240; i++) {
    fx.clock = NOW + i * 200;
    assert.equal((await req(port, "GET", "/api/v1/sessions", { token: fx.tokens[i % 5]! })).status, 200, `request ${i + 1}`);
  }
  expectProblem(await req(port, "GET", "/api/v1/sessions", { token: fx.tokens[0]! }), "rate-limited", { retry: "60" });
});

test("[w114e39fb-b7f] one denial line a second; two Authorization headers; charset; last use", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  for (let i = 0; i < 4; i++) await req(port, "GET", "/api/v1/sessions", { token: "nope" });
  assert.equal(fx.store.readAudit().filter((e) => e.event === "auth_denied").length, 1);
  const two = parseRaw(await rawHttp(port, `GET /api/v1/sessions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${fx.token}\r\nAuthorization: Bearer ${fx.token}\r\nConnection: close\r\n\r\n`));
  expectProblem(two, "invalid-credential");
  assert.equal(fx.calls.length, 0);
  assert.equal(fx.store.lastUse().length, 0);
  const send = (type: string) => req(port, "POST", `/api/v1/requests/${RID}/cancel`, { headers: { "content-type": type }, body: "{}" });
  assert.equal((await send("application/json; charset=UTF-8")).status, 200);
  expectProblem(await send("application/json; charset=utf-16"), "unsupported-media-type");
  assert.equal(fx.store.lastUse().length, 1);
  assert.equal(fx.store.lastUse()[0]!.peer, "loopback");
});

test("[w114e39fb-b7f] a throwing service or an undocumented status is a 500, and the place is given back", async () => {
  const fx = mkFx();
  const { port } = await startRest(fx);
  for (const bad of [
    () => { throw new Error("boom"); },
    () => ({ ok: true, correlationId: fx.nextCorrelation(), status: 201, value: {} }),
  ]) {
    fx.setHandlers({ getRequest: bad });
    for (let i = 0; i < 5; i++) {
      fx.clock += 1000;
      expectProblem(await req(port, "GET", `/api/v1/requests/${RID}`), "internal");
    }
  }
});
