// w114e39fb-m2: the embedded authorization server (design 12.5 option B; R67-R71; RFC 9700, 9728, 8707, 8414,
// 7636) over real HTTP on 127.0.0.1, with the SDK client as one client and a hand-driven browser for consent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/client";
import { AGENT_API_SCOPES } from "../../shared/agentapi.ts";
import { createMcpEndpoint } from "./mcp.ts";
import { createOAuthServer, type OAuthDeps, type OAuthServer } from "./oauth.ts";
import { createOAuthStore } from "./oauthstore.ts";
import {
  IID, IID2, LOGIN, MCP_URI, ORIGIN, REDIRECT, SID, authorizeUrl, browser, codeFor, consent, decide, listen, mcpStatus, mkRig, nonceOf, pkce,
  proxyFetch, raw, refresh, sdkSignIn, signIn, token, type Rig,
} from "./remoterig.ts";

async function start(rig: Rig = mkRig({ now: Date.now() }), over: Partial<OAuthDeps> = {}, step = 300) {
  const made = await createOAuthServer({
    configDir: rig.cfgDir, store: () => rig.store, now: () => rig.state.now, loginFp: () => rig.state.loginFp,
    origin: ORIGIN, verifyLoginToken: (t) => t === LOGIN, ...over,
  });
  assert.equal(made.ok, true);
  const oauth = (made as { server: OAuthServer }).server;
  const mcp = createMcpEndpoint({
    service: rig.service, store: () => rig.store, now: () => rig.state.now, loginFp: () => rig.state.loginFp,
    publicOrigin: () => ORIGIN, verify: oauth.verify,
  });
  const port = await listen((req, res) => {
    rig.state.now += step; // apart enough for the request rate
    const path = (req.url ?? "").split("?")[0]!;
    if (mcp.handles(path)) void mcp.handle(req, res);
    else if (oauth.handles(path)) void oauth.handle(req, res);
    else { res.writeHead(404); res.end(); }
  });
  return { rig, oauth, port };
}
type World = Awaited<ReturnType<typeof start>>;
const client = (w: World, redirectUri = REDIRECT, integration = IID): string => {
  const made = w.oauth.registerClient({ integration, label: "My laptop", redirectUri });
  assert.equal(made.ok, true, JSON.stringify(made));
  return (made as { clientId: string }).clientId;
};

const tokens = (w: World, clientId = client(w)) => signIn(w, clientId);

test("[w114e39fb-m2] oauth: the SDK client finds the server, signs in and runs a tool", async () => {
  const w = await start();
  const clientId = client(w);
  const seen: { url?: URL; verifier?: string; tokens?: any } = {};
  const provider: OAuthClientProvider = {
    get redirectUrl() { return REDIRECT; },
    get clientMetadata() { return { redirect_uris: [REDIRECT], client_name: "t", token_endpoint_auth_method: "none" }; },
    clientInformation: () => ({ client_id: clientId }),
    tokens: () => seen.tokens,
    saveTokens: (t) => { seen.tokens = t; },
    redirectToAuthorization: (u) => { seen.url = u; },
    saveCodeVerifier: (v) => { seen.verifier = v; },
    codeVerifier: () => seen.verifier!,
    state: () => "state-1",
  };
  const mk = () => new StreamableHTTPClientTransport(new URL(MCP_URI), { fetch: proxyFetch(w.port), authProvider: provider });
  const first = mk();
  const c = new Client({ name: "t", version: "1.0.0" });
  await assert.rejects(c.connect(first), UnauthorizedError);
  assert.equal(seen.url!.searchParams.get("resource"), MCP_URI);
  assert.equal(seen.url!.searchParams.get("code_challenge_method"), "S256");
  const back = await consent(w, seen.url!.href);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get("state"), "state-1");
  assert.equal(back.searchParams.get("iss"), ORIGIN);
  await first.finishAuth(back.searchParams);
  assert.equal(seen.tokens.token_type, "Bearer");
  assert.equal(seen.tokens.expires_in, 600);
  assert.ok(seen.tokens.refresh_token);
  const again = new Client({ name: "t", version: "1.0.0" });
  await again.connect(mk());
  const listed = await again.callTool({ name: "relay_list_sessions", arguments: {} }) as { structuredContent?: any };
  assert.equal(listed.structuredContent.items[0].id, SID);
  await again.close();
});

test("[w114e39fb-m2] oauth: the metadata offers only code with S256, and no registration", async () => {
  const w = await start();
  const r = await raw(w.port, "GET", "/.well-known/oauth-authorization-server");
  assert.equal(r.status, 200);
  const m = JSON.parse(r.body);
  assert.equal(m.issuer, ORIGIN);
  assert.equal(m.authorization_endpoint, `${ORIGIN}/oauth/authorize`);
  assert.equal(m.token_endpoint, `${ORIGIN}/oauth/token`);
  assert.deepEqual(m.response_types_supported, ["code"]);
  assert.deepEqual(m.grant_types_supported.sort(), ["authorization_code", "refresh_token"]);
  assert.deepEqual(m.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(m.token_endpoint_auth_methods_supported, ["none"]);
  assert.equal(m.authorization_response_iss_parameter_supported, true);
  for (const k of ["registration_endpoint", "userinfo_endpoint", "introspection_endpoint", "revocation_endpoint", "pushed_authorization_request_endpoint", "end_session_endpoint"]) {
    assert.equal(m[k], undefined, k);
  }
  assert.equal(m.client_id_metadata_document_supported, undefined);
  for (const path of ["/oauth/reg", "/.well-known/openid-configuration", "/oauth/me", "/oauth/x"]) {
    assert.notEqual((await raw(w.port, "GET", path)).status, 200, path);
  }
});

test("[w114e39fb-m2] oauth: URLs never come from the request, and only the proxied form is served", async () => {
  const w = await start();
  const r = await raw(w.port, "GET", "/.well-known/oauth-authorization-server", { "x-forwarded-host": "evil.example" });
  assert.equal(JSON.parse(r.body).token_endpoint, `${ORIGIN}/oauth/token`);
  assert.equal((await raw(w.port, "GET", "/.well-known/oauth-authorization-server", { host: "evil.example" })).status, 421);
  assert.equal((await raw(w.port, "GET", "/.well-known/oauth-authorization-server", { "x-forwarded-proto": null })).status, 403);
});

test("[w114e39fb-m2] oauth: missing or plain PKCE challenge and a wrong or missing resource are refused", async () => {
  const w = await start();
  const clientId = client(w);
  const cases: [Record<string, string | undefined>, string][] = [
    [{ code_challenge: undefined, code_challenge_method: undefined }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge_method: undefined }, "invalid_request"],
    [{ resource: `${ORIGIN}/api/v1` }, "invalid_target"],
    [{ resource: `${MCP_URI}/` }, "invalid_target"],
    [{ resource: undefined }, "invalid_target"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ prompt: "none" }, "login_required"],
  ];
  for (const [over, error] of cases) {
    const r = await browser(w)("GET", authorizeUrl(clientId, pkce().challenge, over));
    assert.equal(r.status, 303, JSON.stringify(over) + r.body);
    const back = new URL(r.headers.location!);
    assert.equal(back.origin + back.pathname, REDIRECT, JSON.stringify(over));
    // the implicit flow answers in the fragment
    const answer = over.response_type === undefined ? back.searchParams : new URLSearchParams(back.hash.slice(1));
    assert.equal(answer.get("error"), error, JSON.stringify(over));
    assert.equal(answer.get("code"), null);
  }
});

test("[w114e39fb-m2] oauth: a wrong redirect or client gets an error page and no redirect", async () => {
  const w = await start();
  const clientId = client(w);
  for (const over of [
    { redirect_uri: "http://127.0.0.1:8765/other" }, { redirect_uri: `${REDIRECT}/` }, { redirect_uri: "http://user@127.0.0.1:8765/callback" },
    { redirect_uri: "https://127.0.0.1:8765/callback" }, { redirect_uri: "http://evil.example/callback" }, { redirect_uri: undefined },
    { client_id: "nobody" }, { client_id: "<script>x</script>" },
  ]) {
    const r = await browser(w)("GET", authorizeUrl(clientId, pkce().challenge, over));
    assert.equal(r.status >= 400 && r.status < 500, true, JSON.stringify(over) + r.status);
    assert.equal(r.headers.location, undefined, JSON.stringify(over));
    assert.equal(r.body.includes("<script>x"), false);
    assert.match(r.headers["content-security-policy"]!, /default-src 'none'.*frame-ancestors 'none'/);
  }
  // a native client may use any loopback port (RFC 8252 7.3), nothing else differs
  const port = await browser(w)("GET", authorizeUrl(clientId, pkce().challenge, { redirect_uri: "http://127.0.0.1:50123/callback" }));
  assert.match(port.headers.location!, /^\/oauth\/consent\//);
});

test("[w114e39fb-m2] oauth: registration takes only https or loopback redirects for a known integration", async () => {
  const w = await start();
  for (const redirectUri of [
    "http://relay.example/cb", "https://a.example/cb#x", "https://u:p@a.example/cb", "ftp://a.example/cb", "cursor://x/cb", "not a url",
    "http://127.0.0.2/cb", "http://127.0.0.1.evil.example/cb", "https://a.example/*",
  ]) {
    assert.deepEqual(w.oauth.registerClient({ integration: IID, label: "x", redirectUri }), { ok: false, reason: "bad_redirect" }, redirectUri);
  }
  assert.deepEqual(w.oauth.registerClient({ integration: `int_${"z".repeat(22)}`, label: "x", redirectUri: REDIRECT }), { ok: false, reason: "unknown_integration" });
  assert.deepEqual(w.oauth.registerClient({ integration: IID, label: "a\nb", redirectUri: REDIRECT }), { ok: false, reason: "bad_label" });
  for (const redirectUri of [REDIRECT, "http://localhost:1/cb", "http://[::1]:1/cb", "https://a.example/cb"]) client(w, redirectUri);
  assert.equal(w.oauth.clients().length, 4);
});

test("[w114e39fb-m2] oauth: a code works once, only with its verifier, redirect and resource; reuse revokes", async () => {
  const w = await start();
  const clientId = client(w);
  for (const [over, error] of [
    [{ code_verifier: pkce().verifier }, "invalid_grant"],
    [{ code_verifier: undefined }, "invalid_grant"],
    [{ redirect_uri: "http://127.0.0.1:9/callback" }, "invalid_grant"],
    [{ resource: `${ORIGIN}/api/v1` }, "invalid_target"],
    [{ resource: undefined }, "invalid_target"],
  ] as const) {
    const { exchange } = await codeFor(w, clientId);
    w.rig.state.now += 1_000;
    const r = await token(w, { ...exchange, ...over });
    assert.equal(r.body.error, error, JSON.stringify(over));
  }
  const { access, refresh: refreshToken, exchange } = await tokens(w, clientId);
  assert.equal(await mcpStatus(w, access), 200);
  const reused = await token(w, exchange);
  assert.equal(reused.body.error, "invalid_grant");
  assert.equal(await mcpStatus(w, access), 401, "reuse revokes what the code made");
  assert.equal((await refresh(w, clientId, refreshToken)).body.error, "invalid_grant");
});

test("[w114e39fb-m2] oauth: refresh tokens rotate, and replaying one ends the family", async () => {
  const w = await start();
  const { clientId, refresh: first, access } = await tokens(w);
  const second = await refresh(w, clientId, first);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.notEqual(second.body.refresh_token, first);
  assert.equal((await refresh(w, clientId, second.body.refresh_token, { resource: undefined })).body.error, "invalid_target");
  const third = await refresh(w, clientId, second.body.refresh_token);
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.equal(await mcpStatus(w, third.body.access_token), 200);
  assert.equal((await refresh(w, clientId, first)).body.error, "invalid_grant", "replay");
  assert.equal((await refresh(w, clientId, third.body.refresh_token)).body.error, "invalid_grant", "family is dead");
  for (const t of [access, second.body.access_token, third.body.access_token]) assert.equal(await mcpStatus(w, t), 401);
});

test("[w114e39fb-m2] oauth: a refresh token is bound to its client", async () => {
  const w = await start();
  const { refresh: value } = await tokens(w);
  const other = client(w);
  assert.equal((await refresh(w, other, value)).body.error, "invalid_grant");
});

test("[w114e39fb-m2] oauth: revoking the integration, removing the client or switching off kills the tokens at once", async () => {
  const kills: [string, (w: World, clientId: string) => void][] = [
    ["integration revoked in the store", (w) => assert.equal(w.rig.store.revokeIntegration(IID, w.rig.state.now).ok, true)],
    ["revokeIntegration", (w) => w.oauth.revokeIntegration(IID)],
    ["removeClient", (w, clientId) => assert.equal(w.oauth.removeClient(clientId), true)],
    ["revokeAll", (w) => w.oauth.revokeAll()],
    ["switch off", (w) => w.rig.change((f) => ({ ...f, on: false }))],
    ["remote off", (w) => w.rig.change((f) => ({ ...f, remote: false }))],
    ["paused", (w) => { w.rig.state.loginFp = "b".repeat(64); }],
  ];
  for (const [name, kill] of kills) {
    const w = await start();
    const { clientId, access, refresh: value } = await tokens(w);
    assert.notEqual(await w.oauth.verify(access), undefined);
    kill(w, clientId);
    assert.equal(await w.oauth.verify(access), undefined, name);
    assert.notEqual(await mcpStatus(w, access), 200, name);
    const r = await raw(w.port, "POST", "/oauth/token", { "content-type": "application/x-www-form-urlencoded" },
      new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: value, resource: MCP_URI }).toString());
    assert.notEqual(r.status, 200, name);
  }
});

test("[w114e39fb-m2] oauth: the consent page shows who and what, under a strict policy, and sets no Relay cookie", async () => {
  const w = await start();
  const made = w.oauth.registerClient({ integration: IID, label: "<b>evil</b>", redirectUri: "https://app.example/cb" });
  const clientId = (made as { clientId: string }).clientId;
  const go = browser(w);
  const first = await go("GET", authorizeUrl(clientId, pkce().challenge, { redirect_uri: "https://app.example/cb" }));
  const page = await go("GET", first.headers.location!);
  assert.equal(page.status, 200);
  for (const text of ["&lt;b&gt;evil&lt;/b&gt;", "app.example", "requests:create", "started it yourself"]) assert.ok(page.body.includes(text), text);
  assert.equal(page.body.includes("<b>evil"), false);
  assert.equal(page.headers["content-security-policy"],
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  assert.equal(page.headers["x-frame-options"], "DENY");
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal(page.headers["cache-control"], "no-store");
  assert.doesNotMatch(page.body, /<script(?![^>]*\ssrc=)|\sstyle=|\son[a-z]+=/);
  for (const [path, type] of [["/oauth/consent.js", "text/javascript"], ["/oauth/consent.css", "text/css"]] as const) {
    const file = await raw(w.port, "GET", path);
    assert.equal(file.status, 200);
    assert.ok(file.headers["content-type"]!.startsWith(type));
  }
  for (const line of [...first.setCookie, ...page.setCookie]) assert.match(line, /^relay_oauth_/);
  for (const line of first.setCookie) assert.match(line, /path=\/oauth.*secure.*httponly/i);
});

test("[w114e39fb-m2] oauth: consent needs this origin, a fresh nonce and the login token, five wrong tries only", async () => {
  const w = await start();
  const clientId = client(w);
  const go = browser(w);
  const first = await go("GET", authorizeUrl(clientId, pkce().challenge));
  const page = first.headers.location!;
  const nonce = () => go("GET", page).then((r) => nonceOf(r.body));
  let n = await nonce();
  const forged: Record<string, string | null>[] = [{ origin: null }, { origin: "https://evil.example" }, { "content-type": "application/x-www-form-urlencoded" }];
  for (const headers of forged) {
    assert.equal((await decide(go, page, { decision: "approve", nonce: n, token: LOGIN }, headers)).status >= 400, true, JSON.stringify(headers));
  }
  assert.equal((await decide(go, page, { decision: "approve", nonce: "stale", token: LOGIN })).status, 403);
  assert.equal((await decide(go, page, { decision: "approve", nonce: n, token: LOGIN, extra: 1 })).status, 400);
  // without the browser's cookie there is nothing to decide
  assert.equal((await raw(w.port, "POST", page, { origin: ORIGIN, "content-type": "application/json" }, JSON.stringify({ decision: "approve", nonce: n, token: LOGIN }))).status, 400);
  for (let i = 0; i < 5; i++) {
    n = await nonce();
    const r = await decide(go, page, { decision: "approve", nonce: n, token: "wrong" });
    assert.equal(r.status, 403, `try ${i}: ${r.body}`);
    assert.equal(r.body.includes("wrong\""), false);
    w.rig.state.now += 1_000;
  }
  n = await nonce();
  assert.equal((await decide(go, page, { decision: "approve", nonce: n, token: LOGIN })).status, 429);
  // ten minutes later the lock is over, and so is this sign-in: the assistant starts again
  w.rig.state.now += 10 * 60_000;
  assert.equal((await go("GET", page)).status, 400);
  assert.ok((await consent(w, authorizeUrl(clientId, pkce().challenge), go)).searchParams.get("code"));
});

test("[w114e39fb-m2] oauth: deny goes back with access_denied, and consent is asked every time", async () => {
  const w = await start();
  const clientId = client(w);
  const go = browser(w);
  const back = await consent(w, authorizeUrl(clientId, pkce().challenge), go);
  assert.ok(back.searchParams.get("code"));
  // the same browser, the same client: nothing is granted by the earlier consent
  const first = await go("GET", authorizeUrl(clientId, pkce().challenge));
  assert.match(first.headers.location!, /^\/oauth\/consent\//);
  const page = first.headers.location!;
  const shown = await go("GET", page);
  const answered = await decide(go, page, { decision: "deny", nonce: nonceOf(shown.body), token: "" });
  assert.equal(answered.status, 200, answered.body);
  const resumed = await go("GET", JSON.parse(answered.body).location);
  const denied = new URL(resumed.headers.location!);
  assert.equal(denied.searchParams.get("error"), "access_denied");
  assert.equal(denied.searchParams.get("code"), null);
  // a second integration's client in the same browser is its own account, not a sign-out question
  const other = await consent(w, authorizeUrl(client(w, REDIRECT, IID2), pkce().challenge), go);
  assert.ok(other.searchParams.get("code"), other.href);
});

test("[w114e39fb-m2] oauth: the file holds hashes only, survives a restart, and access tokens do not", async () => {
  const w = await start();
  const { clientId, access, refresh: value, exchange } = await tokens(w);
  const file = join(w.rig.cfgDir, "agent-oauth.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, "utf8");
  for (const secret of [access, value, exchange.code, exchange.code_verifier, LOGIN]) assert.equal(text.includes(secret), false);
  const next = await start(w.rig);
  assert.equal(await mcpStatus(next, access), 401);
  const r = await refresh(next, clientId, value);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await mcpStatus(next, r.body.access_token), 200);
  // the used token is still known after another restart
  const third = await start(w.rig);
  assert.equal((await refresh(third, clientId, value)).body.error, "invalid_grant");
  assert.equal((await refresh(third, clientId, r.body.refresh_token)).body.error, "invalid_grant");
});

test("[w114e39fb-m2] oauth: a damaged, loose or unwritable file means no server or no token, never an empty start", async () => {
  const w = await start();
  await tokens(w);
  const file = join(w.rig.cfgDir, "agent-oauth.json");
  const good = readFileSync(file, "utf8");
  const make = () => createOAuthServer({
    configDir: w.rig.cfgDir, store: () => w.rig.store, now: () => w.rig.state.now, loginFp: () => w.rig.state.loginFp,
    origin: ORIGIN, verifyLoginToken: () => false,
  });
  for (const bad of ["{", "[]", good.replace('"v":1', '"v":2'), good.replace('"clients"', '"x":1,"clients"')]) {
    writeFileSync(file, bad);
    assert.equal((await make()).ok, false, bad.slice(0, 30));
  }
  writeFileSync(file, good + " ".repeat(256 * 1024));
  assert.equal((await make()).ok, false, "over the size bound");
  writeFileSync(file, good);
  chmodSync(file, 0o644);
  assert.equal((await make()).ok, false, "loose mode");
  chmodSync(file, 0o600);
  assert.equal((await make()).ok, true);
  let fail = false;
  const broken = await start(mkRig({ now: Date.now() }), { writePrivate: (dir, base, text) => { if (fail) throw new Error("full"); writeFileSync(join(dir, base), text, { mode: 0o600 }); } });
  const clientId = client(broken);
  const { exchange } = await codeFor(broken, clientId);
  fail = true;
  const r = await token(broken, exchange);
  assert.equal(r.status >= 400, true);
  assert.equal(r.body.refresh_token, undefined);
  assert.deepEqual(broken.oauth.registerClient({ integration: IID, label: "x", redirectUri: REDIRECT }), { ok: false, reason: "write_failed" });
});

test("[w114e39fb-m2] oauth: a sign-in ends rather than forget a used refresh token", async () => {
  const w = await start();
  const { clientId, refresh: value } = await tokens(w);
  const file = join(w.rig.cfgDir, "agent-oauth.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.grants[0].used = Array.from({ length: 5_000 }, (_, i) => String(i).padStart(22, "0"));
  writeFileSync(file, JSON.stringify(kept));
  const next = await start(w.rig);
  assert.notEqual((await refresh(next, clientId, value)).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).grants, []);
  assert.equal((await refresh(next, clientId, value)).body.error, "invalid_grant");
});

test("[w114e39fb-m2] oauth: at the file's bound the longest sign-in ends, the others stay", async () => {
  const w = await start();
  const long = await tokens(w);
  const short = await tokens(w, client(w));
  const file = join(w.rig.cfgDir, "agent-oauth.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const marks = (n: number, from: number) => Array.from({ length: n }, (_, i) => String(from + i).padStart(22, "0"));
  const of = (clientId: string) => kept.grants.find((g: { client: string }) => g.client === clientId);
  of(long.clientId).used = marks(4_999, 0);
  of(short.clientId).used = marks(2_001, 10_000);
  writeFileSync(file, JSON.stringify(kept));
  const next = await start(w.rig);
  assert.equal((await refresh(next, short.clientId, short.refresh)).status, 200);
  assert.equal((await refresh(next, long.clientId, long.refresh)).body.error, "invalid_grant");
  assert.ok(statSync(file).size < 256 * 1024);
});

test("[w114e39fb-m2] oauth: a client keeps five sign-ins, the sixth ends the oldest", async () => {
  const w = await start();
  const clientId = client(w);
  const all = [];
  for (let i = 0; i < 6; i++) {
    w.rig.state.now += 2_000;
    all.push(await tokens(w, clientId));
  }
  assert.equal((await refresh(w, clientId, all[0]!.refresh)).body.error, "invalid_grant");
  assert.equal((await refresh(w, clientId, all[1]!.refresh)).status, 200);
});

test("[w114e39fb-m2] oauth: thirty unused days end the sign-in", async () => {
  const w = await start();
  const { clientId, refresh: value } = await tokens(w);
  w.rig.state.now += 30 * 86_400_000 + 1_000;
  assert.equal((await refresh(w, clientId, value)).body.error, "invalid_grant");
});

test("[w114e39fb-m2] oauth: asking for offline_access, and localhost or [::1] redirects, sign in the same way", async () => {
  const w = await start();
  const clientId = client(w);
  const asked = await codeFor(w, clientId, { scope: "sessions:read offline_access openid", prompt: "consent" });
  const r = await token(w, asked.exchange);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.refresh_token);
  assert.equal(r.body.id_token, undefined);
  for (const redirectUri of ["http://localhost:8765/callback", "http://[::1]:8765/callback"]) {
    const other = client(w, redirectUri);
    const got = await browser(w)("GET", authorizeUrl(other, pkce().challenge, { redirect_uri: redirectUri }));
    assert.match(got.headers.location!, /^\/oauth\/consent\//, redirectUri + got.body);
  }
});

test("[w114e39fb-m2] oauth: the library is loaded only when a server is made", () => {
  for (const name of ["oauth.ts", "mcp.ts"]) {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    assert.doesNotMatch(source, /^import[^\n]*["']oidc-provider["']/m, name);
  }
});

// --- [w114e39fb-b12] review findings ----------------------------------------------------------------
const oauthFile = (w: World): string => join(w.rig.cfgDir, "agent-oauth.json");
const stored = (w: World) => JSON.parse(readFileSync(oauthFile(w), "utf8"));
const audit = (w: World) => w.rig.store.readAudit(w.rig.state.now).map((e) => ({ event: e.event, ...e.fields }) as Record<string, unknown>);

test("[w114e39fb-b12] oauth: two refreshes at once keep the sign-in; a later reuse ends it", async () => {
  const w = await start();
  const { clientId, refresh: first } = await tokens(w);
  const both = await Promise.all([refresh(w, clientId, first), refresh(w, clientId, first)]);
  const won = both.find((r) => r.status === 200)!;
  const lost = both.find((r) => r !== won)!;
  assert.equal(lost.status, 503, JSON.stringify(lost.body));
  assert.equal(lost.body.error, "temporarily_unavailable");
  assert.equal(lost.body.refresh_token, undefined);
  assert.equal(await mcpStatus(w, won.body.access_token), 200);
  assert.equal((await refresh(w, clientId, first)).status, 503);
  const next = await refresh(w, clientId, won.body.refresh_token);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  w.rig.state.now += 11_000;
  assert.equal((await refresh(w, clientId, won.body.refresh_token)).body.error, "invalid_grant");
  assert.equal((await refresh(w, clientId, next.body.refresh_token)).body.error, "invalid_grant");
  assert.ok(audit(w).some((a) => a.event === "remote_changed" && a.action === "sign_in" && a.state === "ended" && a.integration === IID));
});

test("[w114e39fb-b12] oauth: two tool calls with an expired access token keep the sign-in", async () => {
  const w = await start();
  const host = await sdkSignIn(w, client(w));
  const call = () => host.client.callTool({ name: "relay_list_sessions", arguments: {} });
  host.spoilAccess(); // a 401, then one refresh per call
  const both = await Promise.allSettled([call(), call()]);
  assert.ok(both.some((r) => r.status === "fulfilled"), JSON.stringify(both));
  await call();
  assert.equal(host.redirects(), 1, "no new sign-in was asked for");
  await host.client.close();
});

test("[w114e39fb-b12] oauth: sign-ins are for the address in the file", async () => {
  const w = await start();
  const { clientId, refresh: value } = await tokens(w);
  const file = stored(w);
  assert.equal(file.resource, MCP_URI);
  writeFileSync(oauthFile(w), JSON.stringify({ ...file, resource: "https://other.example/mcp" }));
  const next = await start(w.rig);
  assert.equal((await refresh(next, clientId, value)).body.error, "invalid_grant");
  assert.equal(next.oauth.clients().length, 1);
  assert.deepEqual(stored(w).grants, []);
});

test("[w114e39fb-b12] oauth: a removal that cannot be saved is not done, stays listed, and asking again saves it", async () => {
  let fail = false;
  const w = await start(mkRig({ now: Date.now() }), {
    writePrivate: (dir, base, text) => { if (fail) throw new Error("full"); writeFileSync(join(dir, base), text, { mode: 0o600 }); },
  });
  const clientId = client(w);
  const { access, refresh: value } = await tokens(w, clientId);
  fail = true;
  assert.equal(w.oauth.removeClient(clientId), false);
  assert.equal(w.oauth.clients().length, 1);
  assert.equal(await mcpStatus(w, access), 401);
  assert.notEqual((await refresh(w, clientId, value)).status, 200);
  fail = false;
  assert.equal(w.oauth.removeClient(clientId), true);
  assert.equal(w.oauth.clients().length, 0);
  assert.equal((await start(w.rig)).oauth.clients().length, 0);
});

test("[w114e39fb-b12] oauth: consents never finished give way before a working sign-in", async () => {
  const w = await start();
  const clientId = client(w);
  const working = await tokens(w, clientId);
  for (let i = 0; i < 5; i++) { w.rig.state.now += 2_000; await codeFor(w, clientId); }
  assert.equal((await refresh(w, clientId, working.refresh)).status, 200);
});

test("[w114e39fb-b12] oauth: paused is busy, so the client keeps its sign-in", async () => {
  const w = await start();
  const { clientId, refresh: value } = await tokens(w);
  w.rig.state.loginFp = "b".repeat(64);
  const r = await refresh(w, clientId, value);
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.error, "temporarily_unavailable");
  assert.equal((await raw(w.port, "GET", "/.well-known/oauth-authorization-server")).status, 503);
  w.rig.state.loginFp = "a".repeat(64);
  assert.equal((await refresh(w, clientId, value)).status, 200);
});

test("[w114e39fb-b12] oauth: the consent page names nothing of yours before the login token", async () => {
  const w = await start();
  const clientId = client(w);
  const go = browser(w);
  const first = await go("GET", authorizeUrl(clientId, pkce().challenge));
  const page = first.headers.location!;
  const shown = await go("GET", page);
  for (const text of ["shop", "My assistant"]) assert.equal(shown.body.includes(text), false, text);
  // an unchecked nonce allows nothing without the token
  assert.equal((await decide(go, page, { decision: "approve", nonce: nonceOf(shown.body), token: "" })).status, 403);
  const again = await go("GET", page);
  const wrong = await decide(go, page, { decision: "approve", nonce: nonceOf(again.body), token: "wrong" });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.includes("shop"), false);
  assert.ok(audit(w).some((a) => a.event === "auth_denied" && a.action === "consent" && a.integration === IID));
  const right = await decide(go, page, { decision: "approve", nonce: JSON.parse(wrong.body).nonce, token: LOGIN });
  const named = JSON.parse(right.body);
  assert.equal(named.location, undefined);
  assert.equal(named.integration, "My assistant");
  assert.equal(named.sessions[0].name, "shop");
  assert.equal(audit(w).some((a) => a.action === "sign_in"), false);
  const allowed = await decide(go, page, { decision: "approve", nonce: named.nonce, token: "" });
  assert.ok(JSON.parse(allowed.body).location);
  assert.ok(audit(w).some((a) => a.action === "sign_in" && a.state === "granted" && a.integration === IID));
});

test("[w114e39fb-b12] oauth: a stranger cannot close the sign-in page", async () => {
  const w = await start(mkRig({ now: Date.now() }), {}, 0); // the clock stands still: every request is in one second
  const clientId = client(w);
  for (let i = 0; i < 30; i++) {
    await raw(w.port, "GET", "/oauth/nonsense");
    await raw(w.port, "GET", "/oauth/consent/abc");
    await raw(w.port, "GET", "/oauth/authorize?client_id=nobody");
    await raw(w.port, "GET", "/oauth/authorize/abc");
    await raw(w.port, "GET", "/oauth/authorize/abc", { cookie: "relay_oauth_resume=x" }); // anybody can send a cookie
  }
  // [w114e39fb-b14] a client that finds no metadata goes looking at the wrong addresses
  assert.equal((await raw(w.port, "GET", "/.well-known/oauth-authorization-server")).status, 200);
  assert.equal((await raw(w.port, "GET", "/oauth/jwks")).status, 200);
  assert.ok((await consent(w, authorizeUrl(clientId, pkce().challenge))).searchParams.get("code"));
});

test("[w114e39fb-b12] oauth: a redirect address is ASCII only", async () => {
  const w = await start();
  for (const redirectUri of ["https://аpple.example/cb", "https://a.example/café", "http://localhost/ｃb"]) {
    assert.deepEqual(w.oauth.registerClient({ integration: IID, label: "x", redirectUri }), { ok: false, reason: "bad_redirect" }, redirectUri);
  }
});

test("[w114e39fb-b14] oauth store: a write that stays owed is logged once", () => {
  const rig = mkRig();
  let fail = false;
  const logs: string[] = [];
  const store = createOAuthStore({
    configDir: rig.cfgDir, now: () => Date.now(), log: (event) => logs.push(event),
    writePrivate: () => { if (fail) throw new Error("full"); },
  })!;
  const add = (id: string) => store.addClient({ id: `cli_${id.repeat(22)}`, integration: IID, label: "x", redirect: REDIRECT, createdAt: 1 });
  assert.equal(add("a"), true);
  fail = true;
  assert.equal(store.removeClient(`cli_${"a".repeat(22)}`), false);
  for (let i = 0; i < 5; i++) assert.equal(store.flush(), false);
  assert.deepEqual(logs, ["oauth_write_failed"]);
  fail = false;
  assert.equal(store.flush(), true);
  fail = true;
  add("b");
  assert.equal(logs.length, 2);
});
