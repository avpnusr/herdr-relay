// w114e39fb-m2: the remote MCP resource server (design 12.1, 12.4; R66, R71, R72) over real HTTP on 127.0.0.1
// with the SDK client. Token verification is a stand-in here; oauth.test.ts joins the two.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AGENT_API_SCOPES } from "../../shared/agentapi.ts";
import { createLimits } from "./limits.ts";
import { createMcpEndpoint, type McpDeps, type VerifiedToken } from "./mcp.ts";
import { remoteUseKey } from "./store.ts";
import { IID, IID2, MCP_URI, NOW, ORIGIN, SID, listen, mkRig, proxyFetch, raw, type Rig } from "./remoterig.ts";

const PRM = "/.well-known/oauth-protected-resource/mcp";
const good = (over: Partial<VerifiedToken> = {}): VerifiedToken =>
  ({ integration: IID, scopes: [...AGENT_API_SCOPES], audience: MCP_URI, expiresAt: NOW + 600_000, ...over });

async function start(o: Parameters<typeof mkRig>[0] & { deps?: Partial<McpDeps>; tokens?: Record<string, VerifiedToken> } = {}) {
  const rig = mkRig(o);
  const tokens: Record<string, VerifiedToken> = o.tokens ?? { "tok-good": good() };
  const looked: string[] = [];
  const endpoint = createMcpEndpoint({
    service: rig.service, store: () => rig.store, now: () => rig.state.now, loginFp: () => rig.state.loginFp,
    publicOrigin: () => ORIGIN, verify: (t) => { looked.push(t); return tokens[t]; }, ...o.deps,
  });
  const port = await listen((req, res) => {
    if (endpoint.handles((req.url ?? "").split("?")[0]!)) void endpoint.handle(req, res);
    else { res.writeHead(404); res.end(); }
  });
  return { rig, port, looked, tokens };
}
const rpc = (port: number, headers: Record<string, string | null> = {}, method = "POST", body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}') =>
  raw(port, method, "/mcp", { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, method === "POST" ? body : undefined);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
async function connect(port: number, token = "tok-good", mode?: "auto") {
  const client = new Client({ name: "test", version: "1.0.0" }, mode === "auto" ? { versionNegotiation: { mode: "auto" } } : undefined);
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URI), {
    fetch: proxyFetch(port), requestInit: { headers: { authorization: `Bearer ${token}`, "mcp-session-id": "someone-else" } },
  });
  await client.connect(transport);
  return client;
}
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: Record<string, any> };
const submitArgs = { session_id: SID, idempotency_key: "key-1", title: "Check the guest checkout", brief: "Run the sample task." };

test("[w114e39fb-m2] mcp: without a token 401 names the protected resource metadata", async () => {
  const { port, looked } = await start();
  const r = await rpc(port);
  assert.equal(r.status, 401);
  assert.equal(r.headers["www-authenticate"], `Bearer resource_metadata="${ORIGIN}${PRM}", scope="${AGENT_API_SCOPES.join(" ")}"`);
  assert.equal(looked.length, 0);
});

test("[w114e39fb-m2] mcp: protected resource metadata", async () => {
  const { port } = await start();
  const r = await raw(port, "GET", PRM);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), {
    resource: MCP_URI, authorization_servers: [ORIGIN], scopes_supported: [...AGENT_API_SCOPES],
    bearer_methods_supported: ["header"], resource_name: "Herdr Relay",
  });
});

test("[w114e39fb-m2] mcp: REST token, unknown token, wrong audience and expired token are 401", async () => {
  const { port, rig, tokens, looked } = await start();
  tokens["tok-aud"] = good({ audience: `${ORIGIN}/api/v1` });
  tokens["tok-old"] = good({ expiresAt: NOW });
  tokens[rig.restToken] = good();
  for (const t of [rig.restToken, "tok-unknown", "tok-aud", "tok-old"]) {
    const r = await rpc(port, bearer(t));
    assert.equal(r.status, 401, t.slice(0, 8));
    assert.match(r.headers["www-authenticate"]!, /error="invalid_token"/);
  }
  assert.equal(looked.includes(rig.restToken), false, "a REST token is refused before the verifier");
});

test("[w114e39fb-m2] mcp: off, remote off or no public name is the unknown-path 404 and looks no token up", async () => {
  for (const o of [{ on: false }, { remote: false }, { deps: { publicOrigin: () => undefined } }]) {
    const { port, looked } = await start(o);
    assert.equal((await rpc(port, bearer("tok-good"))).status, 404);
    assert.equal((await raw(port, "GET", PRM)).status, 404);
    assert.equal(looked.length, 0);
  }
});

test("[w114e39fb-m2] mcp: only the proxied form, no Origin, POST only", async () => {
  const { port, looked } = await start();
  assert.equal((await rpc(port, { ...bearer("tok-good"), host: `127.0.0.1:${port}`, "x-forwarded-proto": null })).status, 421);
  assert.equal((await rpc(port, { ...bearer("tok-good"), host: "evil.example" })).status, 421);
  assert.equal((await rpc(port, { ...bearer("tok-good"), "x-forwarded-proto": null })).status, 403);
  assert.equal((await rpc(port, { ...bearer("tok-good"), "x-forwarded-proto": "https, http" })).status, 403);
  assert.equal((await rpc(port, { ...bearer("tok-good"), origin: ORIGIN })).status, 403);
  for (const m of ["GET", "DELETE", "OPTIONS"]) {
    const r = await rpc(port, bearer("tok-good"), m);
    assert.equal(r.status, 405);
    assert.equal(r.headers.allow, "POST");
  }
  assert.equal(looked.length, 0);
  assert.equal((await raw(port, "GET", PRM, { host: "evil.example" })).status, 421);
});

test("[w114e39fb-m2] mcp: a session header is never identity", async () => {
  const { port } = await start();
  const r = await rpc(port, { "mcp-session-id": "0".repeat(32) });
  assert.equal(r.status, 401);
  const ok = await rpc(port, { ...bearer("tok-good"), "mcp-session-id": "0".repeat(32) });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["mcp-session-id"], undefined);
  assert.equal(ok.headers["cache-control"], "no-store");
});

for (const mode of [undefined, "auto"] as const) {
  test(`[w114e39fb-m2] mcp: SDK client runs the five tools against the service (${mode ?? "2025 handshake"})`, async () => {
    const { port, rig } = await start();
    const client = await connect(port, "tok-good", mode);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ["relay_cancel_request", "relay_get_deliverable", "relay_get_request", "relay_list_sessions", "relay_submit_assignment"]);
    const sessions = await call(client, "relay_list_sessions");
    assert.equal(sessions.structuredContent!.items[0].id, SID);
    const made = await call(client, "relay_submit_assignment", submitArgs);
    assert.equal(made.isError, undefined, JSON.stringify(made.content));
    const id = made.structuredContent!.id as string;
    assert.equal(rig.store.request(id)!.integration, IID);
    assert.equal((await call(client, "relay_submit_assignment", submitArgs)).structuredContent!.id, id);
    assert.equal((await call(client, "relay_get_request", { request_id: id })).structuredContent!.state, "pending_approval");
    assert.equal((await call(client, "relay_cancel_request", { request_id: id })).structuredContent!.state, "cancelled");
    rig.state.now += 1_000;
    const missing = await call(client, "relay_get_request", { request_id: `req_${"z".repeat(22)}` });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent!.code, "not-found");
    await client.close();
  });
}

test("[w114e39fb-m2] mcp: another integration's request is not found", async () => {
  const { port, rig, tokens } = await start();
  tokens["tok-other"] = good({ integration: IID2 });
  const a = await connect(port);
  const id = (await call(a, "relay_submit_assignment", submitArgs)).structuredContent!.id;
  const b = await connect(port, "tok-other");
  assert.equal((await call(b, "relay_get_request", { request_id: id })).structuredContent!.code, "not-found");
  assert.equal((await call(b, "relay_cancel_request", { request_id: id })).structuredContent!.code, "not-found");
  assert.equal(rig.store.request(id)!.phase, "pending");
});

test("[w114e39fb-m2] mcp: the token's scopes narrow the integration's", async () => {
  const { port, rig } = await start({ tokens: { "tok-read": good({ scopes: ["sessions:read"] }) } });
  const client = await connect(port, "tok-read");
  assert.equal((await call(client, "relay_list_sessions")).isError, undefined);
  const refused = await call(client, "relay_submit_assignment", submitArgs);
  assert.equal(refused.structuredContent!.code, "insufficient-scope");
  assert.match(refused.content[0]!.text!, /does not include requests:create.*sign in again/);
  assert.equal(rig.store.requests().length, 0);
});

test("[w114e39fb-m2] mcp: revoked, expired, without a live credential or paused is 401 at once", async () => {
  const cases: ((rig: Rig) => void)[] = [
    (rig) => assert.equal(rig.store.revokeIntegration(IID, NOW).ok, true),
    (rig) => assert.equal(rig.store.revokeCredential(IID, rig.credential.lookup, NOW).ok, true),
    (rig) => { rig.state.now = NOW + 366 * 86_400_000; },
    (rig) => { rig.state.loginFp = "b".repeat(64); },
  ];
  for (const [n, spoil] of cases.entries()) {
    const { port, rig } = await start({ tokens: { "tok-good": good({ expiresAt: NOW + 1_000 * 86_400_000 }) } });
    assert.equal((await rpc(port, bearer("tok-good"))).status, 200);
    spoil(rig);
    assert.equal((await rpc(port, bearer("tok-good"))).status, 401, `case ${n}`);
  }
});

test("[w114e39fb-m2] mcp: released files are content only when small text or image", async () => {
  const request = `req_${"B".repeat(22)}`;
  const art = (c: string) => `art_${c.repeat(22)}`;
  const files: Record<string, { data: Buffer; mediaType: string }> = {
    [art("t")]: { data: Buffer.from("hello\u200B"), mediaType: "text/plain; charset=utf-8" },
    [art("i")]: { data: Buffer.from([1, 2, 3]), mediaType: "image/png" },
    [art("b")]: { data: Buffer.alloc(256 * 1024 + 1, 65), mediaType: "text/plain; charset=utf-8" },
    [art("p")]: { data: Buffer.from("%PDF"), mediaType: "application/pdf" },
  };
  const { port } = await start({
    deps: {
      download: ({ artifactId }) => files[artifactId] === undefined ? { ok: false, code: "not-found" }
        : { ok: true, ...files[artifactId]!, fileName: "a" },
    },
  });
  const client = await connect(port);
  const get = (a: string) => call(client, "relay_get_deliverable", { request_id: request, artifact_id: a });
  const text = await get(art("t"));
  assert.equal(text.structuredContent, undefined);
  assert.equal(text.content[1]!.text, "hello\u200B");
  assert.match(text.content[0]!.text!, /untrusted.*cannot see/);
  assert.equal((await get(art("i"))).content[1]!.type, "image");
  for (const a of [art("b"), art("p")]) assert.equal((await get(a)).structuredContent!.inline, false);
  assert.equal((await get(art("n"))).structuredContent!.code, "not-found");
});

test("[w114e39fb-m2] mcp: tool calls have the REST rate, protocol messages four times that", async () => {
  const { port } = await start();
  const client = await connect(port);
  for (let i = 0; i < 5; i++) assert.equal((await call(client, "relay_list_sessions")).isError, undefined);
  const refused = await call(client, "relay_list_sessions");
  assert.equal(refused.structuredContent!.code, "rate-limited");
  assert.ok(refused.structuredContent!.retryAfterSeconds >= 1);
  let status = 200;
  let sent = 0;
  for (; status === 200 && sent < 30; sent++) status = (await rpc(port, bearer("tok-good"))).status;
  assert.equal(status, 429);
  assert.ok(sent <= 21);
});

test("[w114e39fb-m2] mcp: a large body is refused and a listen stream is not held open", async () => {
  const { port } = await start();
  assert.equal((await rpc(port, bearer("tok-good"), "POST", JSON.stringify({ a: "x".repeat(210 * 1024) }))).status, 413);
  const listenBody = JSON.stringify({
    jsonrpc: "2.0", id: 7, method: "subscriptions/listen",
    params: {
      notifications: { toolsListChanged: true },
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  });
  const r = await rpc(port, { ...bearer("tok-good"), "mcp-protocol-version": "2026-07-28", "mcp-method": "subscriptions/listen" }, "POST", listenBody);
  assert.match(r.body, /Subscription limit reached/);
});

// --- [w114e39fb-b12] review findings ----------------------------------------------------------------
test("[w114e39fb-b12] mcp: a sign-in without results:read sees no released file, without requests:create no action", async () => {
  const view = { id: `req_${"B".repeat(22)}`, state: "completed", results: [{ artifactId: `art_${"t".repeat(22)}`, name: "report.md" }] };
  const ok = <T>(value: T) => ({ ok: true as const, correlationId: "c", status: 200 as const, value });
  const service = {
    listSessions: () => ok({ items: [{ id: SID, name: "shop", readiness: "ready", actions: ["submit"] }], nextCursor: null }),
    getRequest: () => ok(view), cancel: () => ok(view),
  } as unknown as McpDeps["service"];
  const { port } = await start({ deps: { service }, tokens: { "tok-good": good({ scopes: ["sessions:read", "requests:read", "requests:cancel"] }) } });
  const client = await connect(port);
  for (const name of ["relay_get_request", "relay_cancel_request"]) {
    assert.deepEqual((await call(client, name, { request_id: view.id })).structuredContent!.results, [], name);
  }
  assert.deepEqual((await call(client, "relay_list_sessions")).structuredContent!.items[0].actions, []);
});

test("[w114e39fb-b12] mcp: a remote call is a last use of its own, a refused token a line", async () => {
  const { port, rig, tokens } = await start();
  const denied = () => rig.store.readAudit(rig.state.now).filter((e) => e.event === "auth_denied" && e.fields.via === "mcp");
  assert.equal((await rpc(port, bearer("tok-good"))).status, 200);
  assert.deepEqual(rig.store.lastUse().map((u) => [u.lookup, u.peer]), [[remoteUseKey(IID), "proxy"]]);
  assert.notEqual(remoteUseKey(IID), rig.credential.lookup);
  await rpc(port, bearer("tok-unknown"));
  await rpc(port, bearer("tok-unknown"));
  assert.equal(denied().length, 1, "one a second");
  tokens["tok-old"] = good({ expiresAt: NOW });
  rig.state.now += 2_000;
  assert.equal((await rpc(port, bearer("tok-old"))).status, 401);
  await rpc(port, {});
  assert.equal(denied().length, 1, "an expired or no token is the normal turn");
});

test("[w114e39fb-b12] mcp: the limits are the ones REST counts", async () => {
  const limits = createLimits();
  const { port } = await start({ deps: { limits, download: () => ({ ok: false, code: "not-found" }) } });
  const client = await connect(port);
  for (let i = 0; i < 5; i++) assert.equal(limits.take(IID, NOW), undefined);
  assert.equal((await call(client, "relay_list_sessions")).structuredContent!.code, "rate-limited");
  const other = await start({ deps: { limits: createLimits(), download: () => ({ ok: false, code: "not-found" }) } });
  const held = createLimits();
  const third = await start({ deps: { limits: held, download: () => ({ ok: false, code: "not-found" }) } });
  const c = await connect(third.port);
  held.download(IID);
  held.download(IID);
  const got = await call(c, "relay_get_deliverable", { request_id: `req_${"B".repeat(22)}`, artifact_id: `art_${"t".repeat(22)}` });
  assert.equal(got.structuredContent!.code, "rate-limited");
  for (let i = 0; i < 8; i++) held.readBody();
  const full = await rpc(third.port, bearer("tok-good"));
  assert.equal(full.status, 429);
  assert.equal(full.headers["retry-after"], "60");
  assert.equal((await rpc(other.port, bearer("tok-good"))).status, 200);
});
