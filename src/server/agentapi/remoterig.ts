// w114e39fb-m2: test rig for the remote parts (not part of the server). A real store and service over temp
// folders, and a `fetch` that stands for the TLS proxy in front of Relay: https://relay.example -> 127.0.0.1.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/client";
import { AGENT_API_SCOPES, type AgentScope } from "../../shared/agentapi.ts";
import type { CliSession } from "../herdr/cli.ts";
import { queueDir } from "../queuefile.ts";
import { tmpDir } from "../testtmp.ts";
import { dirIdentity } from "./identity.ts";
import { createAgentService } from "./service.ts";
import { INTEGRATIONS_FILE, createAgentStore, type IntegrationsFile } from "./store.ts";
import { issueToken } from "./tokens.ts";

export const PUBLIC_HOST = "relay.example";
export const ORIGIN = `https://${PUBLIC_HOST}`;
export const MCP_URI = `${ORIGIN}/mcp`;
export const NOW = 1_800_000_000_000;
export const LOGIN_FP = "a".repeat(64);
export const IID = `int_${"C".repeat(22)}`;
export const IID2 = `int_${"D".repeat(22)}`;
export const SID = `ses_shop${"A".repeat(18)}`;

const servers: Server[] = [];
after(async () => {
  for (const s of servers) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }
});

const putFile = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  writeFileSync(path, content);
  chmodSync(path, 0o600);
};
const dir = (path: string): string => { mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700); return path; };

/** `now`: the authorization library reads the real clock, so its tests start there. */
export function mkRig(o: { port?: number; remote?: boolean; on?: boolean; scopes?: readonly AgentScope[]; now?: number } = {}) {
  const at = o.now ?? NOW;
  const root = realpathSync(tmpDir("w114-m2-"));
  const home = dir(join(root, "home"));
  const proj = dir(join(root, "proj"));
  dir(join(proj, ".herdr-team"));
  const cfgDir = dir(join(root, "cfg"));
  const dataDir = dir(join(root, "data"));
  const teams = join(dirname(queueDir(home)), "teams");
  dir(teams);
  chmodSync(dirname(queueDir(home)), 0o700);
  putFile(join(teams, "shop", "record.json"), JSON.stringify({
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
    members: [{
      key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
      prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
    }],
    former: [], history: [],
  }));
  const herdrDir = dir(join(root, "herdr", "shop"));
  const id = dirIdentity(herdrDir);
  assert.equal(id.ok, true);
  if (!id.ok) throw new Error("identity");
  const host: CliSession[] = [{ name: "shop", running: true, directory: herdrDir, socket: "sock", default: false }];
  const issued = issueToken({ now: at, ttlDays: 365 });
  const second = issueToken({ now: at, ttlDays: 365 });
  const grant = { sid: SID, scopes: [...(o.scopes ?? AGENT_API_SCOPES)], at };
  const integration = (iid: string, label: string, credential: typeof issued.credential) => ({
    id: iid, label, createdAt: at, expiresAt: at + 365 * 86_400_000, revokedAt: null, rev: 1,
    credentials: [credential], grants: [grant], limits: { open: 3, perDay: 20 },
  });
  const file: IntegrationsFile = {
    v: 1, on: o.on ?? true, remote: o.remote ?? true, loginFp: LOGIN_FP,
    listen: { port: o.port ?? 8788, publicName: PUBLIC_HOST, proxies: [] },
    sessions: [{ sid: SID, name: "shop", dir: proj, ino: id.value.ino, birthNs: id.value.birthNs, endedAt: null }],
    integrations: [integration(IID, "My assistant", issued.credential), integration(IID2, "Other assistant", second.credential)],
  };
  putFile(join(cfgDir, INTEGRATIONS_FILE), JSON.stringify(file) + "\n");
  const state = { now: at, loginFp: LOGIN_FP as string | undefined };
  const store = createAgentStore({ configDir: cfgDir, dataDir, now: () => state.now });
  assert.equal(store.offReason(), undefined);
  const service = createAgentService({
    store, now: () => state.now, loginFp: () => state.loginFp, home, sessions: () => host,
    eligible: () => "ready", work: () => undefined,
  });
  const change = (fn: (f: IntegrationsFile) => IntegrationsFile): void => {
    const { counter, ...value } = store.integrations()!;
    assert.equal(store.restrictIntegrations(fn(value), counter).ok, true);
  };
  return { root, home, cfgDir, dataDir, host, store, service, state, change, restToken: issued.token, credential: issued.credential };
}
export type Rig = ReturnType<typeof mkRig>;

export async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
}

export interface Raw { status: number; headers: Record<string, string>; setCookie: string[]; body: string }
/** One request as the proxy sends it. `headers` override the proxy's own; `null` removes one. */
export function raw(port: number, method: string, path: string, headers: Record<string, string | null> = {}, body?: string): Promise<Raw> {
  const all: Record<string, string> = {};
  const merged = { host: PUBLIC_HOST, "x-forwarded-proto": "https", ...headers };
  for (const [k, v] of Object.entries(merged)) if (v !== null) all[k.toLowerCase()] = v;
  if (body !== undefined) all["content-length"] = String(Buffer.byteLength(body));
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: all, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) out[k] = Array.isArray(v) ? v.join(", ") : String(v);
        resolve({ status: res.statusCode ?? 0, headers: out, setCookie: res.headers["set-cookie"] ?? [], body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** `fetch` for the SDK client. Only the public origin is reachable; anything else fails the test. */
export const proxyFetch = (port: number) => async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
  const url = new URL(input);
  assert.equal(url.origin, ORIGIN, "the client must only talk to the public origin");
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
  const body = init.body === undefined || init.body === null ? undefined : String(init.body);
  if (body !== undefined && headers["content-type"] === undefined) headers["content-type"] = "application/x-www-form-urlencoded";
  const res = await raw(port, init.method ?? "GET", url.pathname + url.search, headers, body);
  const empty = res.status === 204 || res.status === 304 || res.body === "";
  return new Response(empty ? null : res.body, { status: res.status, headers: res.headers });
};

// --- a browser and a client against the sign-in server --------------------------------------------
export const REDIRECT = "http://127.0.0.1:8765/callback";
export const LOGIN = "owner-login-token";
type Wired = { readonly port: number };
/** Cookies by path, as a browser keeps them. */
export function browser(w: Wired) {
  const jar = new Map<string, { name: string; value: string; path: string }>();
  return async (method: "GET" | "POST", url: string, headers: Record<string, string | null> = {}, body?: string): Promise<Raw> => {
    const u = new URL(url, ORIGIN);
    const cookie = [...jar.values()].filter((c) => u.pathname === c.path || u.pathname.startsWith(c.path.replace(/\/?$/, "/")))
      .map((c) => `${c.name}=${c.value}`).join("; ");
    const r = await raw(w.port, method, u.pathname + u.search, { ...(cookie === "" ? {} : { cookie }), ...headers }, body);
    for (const line of r.setCookie) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const at = pair!.indexOf("=");
      const name = pair!.slice(0, at);
      const value = pair!.slice(at + 1);
      const path = attrs.find((a) => a.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
      if (value === "") jar.delete(`${name} ${path}`); else jar.set(`${name} ${path}`, { name, value, path });
    }
    return r;
  };
}
export const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
export const authorizeUrl = (clientId: string, challenge: string, over: Record<string, string | undefined> = {}): string => {
  const q = new URLSearchParams();
  const all: Record<string, string | undefined> = {
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
    code_challenge_method: "S256", resource: MCP_URI, scope: AGENT_API_SCOPES.join(" "), state: "st-1", ...over,
  };
  for (const [k, v] of Object.entries(all)) if (v !== undefined) q.set(k, v);
  return `${ORIGIN}/oauth/authorize?${q}`;
};
export const nonceOf = (html: string): string => /data-nonce="([A-Za-z0-9_-]+)"/.exec(html)![1]!;
export const decide = (go: ReturnType<typeof browser>, page: string, fields: Record<string, unknown>, headers: Record<string, string | null> = {}) =>
  go("POST", page, { origin: ORIGIN, "content-type": "application/json", ...headers }, JSON.stringify(fields));

/** From the authorization URL to the address the client is sent back to. */
export async function consent(w: Wired, url: string, go = browser(w)): Promise<URL> {
  const first = await go("GET", url);
  assert.equal(first.status, 303, first.body);
  const page = first.headers.location!;
  assert.match(page, /^\/oauth\/consent\//);
  const shown = await go("GET", page);
  assert.equal(shown.status, 200, shown.body);
  let answered = await decide(go, page, { decision: "approve", nonce: nonceOf(shown.body), token: LOGIN });
  assert.equal(answered.status, 200, answered.body);
  // the token first shows what the sign-in is for; a second press allows it
  const next = JSON.parse(answered.body);
  if (next.location === undefined) answered = await decide(go, page, { decision: "approve", nonce: next.nonce, token: "" });
  assert.equal(answered.status, 200, answered.body);
  const resumed = await go("GET", JSON.parse(answered.body).location);
  assert.equal(resumed.status, 303, resumed.body);
  return new URL(resumed.headers.location!);
}
export const token = async (w: Wired, fields: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) q.set(k, v);
  const r = await raw(w.port, "POST", "/oauth/token", { "content-type": "application/x-www-form-urlencoded" }, q.toString());
  return { status: r.status, body: JSON.parse(r.body) as Record<string, any> };
};
export async function codeFor(w: Wired, clientId: string, over: Record<string, string | undefined> = {}) {
  const p = pkce();
  const back = await consent(w, authorizeUrl(clientId, p.challenge, over));
  assert.equal(back.searchParams.get("error"), null, back.href);
  const exchange = { grant_type: "authorization_code", client_id: clientId, redirect_uri: REDIRECT, code: back.searchParams.get("code")!, code_verifier: p.verifier, resource: MCP_URI };
  return { back, exchange };
}
export async function signIn(w: Wired, clientId: string) {
  const { exchange } = await codeFor(w, clientId);
  const r = await token(w, exchange);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { clientId, access: r.body.access_token as string, refresh: r.body.refresh_token as string, body: r.body, exchange };
}
export const refresh = (w: Wired, clientId: string, value: string, over: Record<string, string | undefined> = {}) =>
  token(w, { grant_type: "refresh_token", client_id: clientId, refresh_token: value, resource: MCP_URI, ...over });
export const mcpStatus = async (w: Wired, access: string): Promise<number> => (await raw(w.port, "POST", "/mcp", {
  authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json, text/event-stream",
}, '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}')).status;

/** The SDK client with a sign-in of its own, as a host would run it. */
export async function sdkSignIn(w: Wired, clientId: string) {
  let redirects = 0;
  let url: URL | undefined;
  let verifier = "";
  let kept: any;
  const provider: OAuthClientProvider = {
    get redirectUrl() { return REDIRECT; },
    get clientMetadata() { return { redirect_uris: [REDIRECT], client_name: "t", token_endpoint_auth_method: "none" }; },
    clientInformation: () => ({ client_id: clientId }),
    tokens: () => kept,
    saveTokens: (t) => { kept = t; },
    redirectToAuthorization: (u) => { redirects++; url = u; },
    saveCodeVerifier: (v) => { verifier = v; },
    codeVerifier: () => verifier,
    state: () => "s",
  };
  const transport = () => new StreamableHTTPClientTransport(new URL(MCP_URI), { fetch: proxyFetch(w.port), authProvider: provider });
  const first = transport();
  await assert.rejects(new Client({ name: "t", version: "1.0.0" }).connect(first), UnauthorizedError);
  await first.finishAuth((await consent(w, url!.href)).searchParams);
  const client = new Client({ name: "t", version: "1.0.0" });
  await client.connect(transport());
  return {
    client,
    redirects: () => redirects,
    /** What the client sees when its access token has run out. */
    spoilAccess: () => { kept = { ...kept, access_token: "ran-out" }; },
  };
}
