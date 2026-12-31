// w114e39fb-m2: the embedded authorization server (design 12.5 option B; R67-R71) over oidc-provider, which is
// loaded here and only when a server is made. Code with S256 only, refresh with rotation, one resource (the exact
// /mcp address), clients registered by the owner only, no registration or client metadata URL, nothing fetched
// for a client. A token names an integration; sessions, limits and approval stay in Relay's grants.
import type { IncomingMessage, ServerResponse } from "node:http";
import { generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import { AGENT_API_SCOPES, INTEGRATION_ID_RE } from "../../shared/agentapi.ts";
import { MCP_PATH, createRateLimit, mcpCaller, publicRefusal, readBody, type TokenVerifier } from "./mcp.ts";
import { createLimits, type Limits } from "./limits.ts";
import { CONSENT_CSS, CONSENT_JS, PAGE_POLICY, consentPage, errorPage } from "./oauthpage.ts";
import { LABEL_RE, OAUTH_CLIENTS_MAX, createOAuthStore, redirectAllowed, type OAuthClient, type OAuthStore, type OAuthStoreOptions } from "./oauthstore.ts";
import { isJsonContentType, rawHeaderValues, safeCorrelation, writeProblem } from "./resthttp.ts";
import type { AgentStore } from "./store.ts";

export type { OAuthClient } from "./oauthstore.ts";

const METADATA_PATH = "/.well-known/oauth-authorization-server";
const ACCESS_TTL_S = 10 * 60;
const CODE_TTL_S = 60;
const INTERACTION_TTL_S = 10 * 60;
/** Unused this long, a refresh token is dead; every use makes a new one. */
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const GRANT_TTL_S = 365 * 24 * 60 * 60;
const CONSENT_TRIES = 5;
const CONSENT_WINDOW_MS = 10 * 60 * 1000;
const COOKIES = { session: "relay_oauth_session", interaction: "relay_oauth_interaction", resume: "relay_oauth_resume" };
const ALL_SCOPES = AGENT_API_SCOPES.join(" ");
const EXPIRED = "This sign-in has expired. Start again from your assistant.";
const ENDED = "This assistant has no access any more.";
const PAUSED = "Relay is paused. Try again later.";
const PAUSED_RETRY_SECONDS = 60;

export interface OAuthDeps extends Omit<OAuthStoreOptions, "log"> {
  /** The process's one sign-in store; absent = this server reads its own. */
  readonly signIns?: OAuthStore;
  /** Shared with REST and `/mcp`: the cap on denial lines. */
  readonly limits?: Limits;
  readonly store: () => AgentStore;
  /** Current login fingerprint (64 hex); undefined while paused. */
  readonly loginFp: () => string | undefined;
  /** `https://<public name>` from the settings, never from a request. A new name needs a new server. */
  readonly origin: string;
  /** Checks the login token against the hash kept in memory; must not share the normal login's limiter. */
  readonly verifyLoginToken: (token: string) => boolean | Promise<boolean>;
  readonly log?: (event: string) => void;
}
export type RegisterAnswer =
  | { readonly ok: true; readonly clientId: string }
  | { readonly ok: false; readonly reason: "bad_label" | "bad_redirect" | "unknown_integration" | "limit" | "write_failed" };
export interface OAuthServer {
  handles(path: string): boolean;
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  readonly verify: TokenVerifier;
  clients(): OAuthClient[];
  registerClient(input: { integration: string; label: string; redirectUri: string }): RegisterAnswer;
  /** Ends the client and everything it was given. False, here and below: the file could not be written. */
  removeClient(clientId: string): boolean;
  /** For a revoked or deleted integration. */
  revokeIntegration(integration: string): boolean;
  /** For switching Integrations or remote access off. */
  revokeAll(): boolean;
}
export type OAuthStart = { readonly ok: true; readonly server: OAuthServer } | { readonly ok: false; readonly reason: "bad_origin" | "store" };

export async function createOAuthServer(d: OAuthDeps): Promise<OAuthStart> {
  const url = URL.parse(d.origin);
  if (url === null || url.protocol !== "https:" || url.origin !== d.origin) return { ok: false, reason: "bad_origin" };
  const host = url.host;
  const resource = `${d.origin}${MCP_PATH}`;
  const store = d.signIns ?? createOAuthStore(d);
  if (store === undefined) return { ok: false, reason: "store" };
  const { default: Provider, errors } = await import("oidc-provider");
  // [b12] 503 with a name the client takes for "later": `server_error` or `invalid_grant` would make it sign in anew
  const notNow = (): never => {
    throw Object.assign(new errors.OIDCProviderError(503, "temporarily_unavailable"), { expose: true, error_description: "Try again in a moment." });
  };
  if (!store.bind(resource, notNow)) return { ok: false, reason: "store" };
  const limits = d.limits ?? createLimits();
  const audit = (event: string, fields: Record<string, string>): void => {
    try {
      const now = d.now();
      d.store().appendAudit({ at: now, event, correlationId: safeCorrelation(), fields }, now);
    } catch { /* audit never breaks an answer */ }
  };

  const active = (integration: string): boolean => mcpCaller(d.store(), integration, d.loginFp(), d.now()) !== undefined;
  /** Off, remote off or another public name: these paths do not exist and no token is worth anything. */
  const usable = (): boolean => {
    const ints = d.store().integrations();
    return ints?.on === true && ints.remote === true && ints.listen.publicName?.toLowerCase() === host;
  };

  const invalidTarget = (): never => { throw new errors.InvalidTarget(); };
  const signing = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  const provider = new Provider(d.origin, {
    adapter: store.Adapter,
    // no ID token is ever issued (no openid scope); without a key of its own the library uses a published one
    jwks: { keys: [{ ...signing, use: "sig", alg: "ES256" }] },
    cookies: {
      keys: [randomBytes(32).toString("base64url")], names: COOKIES,
      long: { httpOnly: true, sameSite: "lax", path: "/oauth" }, short: { httpOnly: true, sameSite: "lax" },
    },
    clientDefaults: { id_token_signed_response_alg: "ES256" },
    enabledJWA: { idTokenSigningAlgValues: ["ES256"] },
    clientAuthMethods: ["none"],
    responseTypes: ["code"],
    scopes: ["offline_access"],
    claims: {},
    pkce: { required: () => true },
    allowOmittingSingleRegisteredRedirectUri: false,
    features: {
      devInteractions: { enabled: false },
      dPoP: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      // RFC 8707: the resource is named at authorization and at every token request, and only /mcp exists
      resourceIndicators: {
        enabled: true,
        defaultResource: invalidTarget,
        useGrantedResource: invalidTarget,
        getResourceServerInfo: (_ctx: unknown, indicator: string) => indicator !== resource ? invalidTarget()
          : { scope: ALL_SCOPES, audience: resource, accessTokenTTL: ACCESS_TTL_S, accessTokenFormat: "opaque" },
      },
    },
    routes: { authorization: "/oauth/authorize", token: "/oauth/token", jwks: "/oauth/jwks" },
    interactions: { url: (_ctx: unknown, interaction: { uid: string }) => `/oauth/consent/${interaction.uid}` },
    findAccount: (_ctx: unknown, sub: string) => active(sub) ? { accountId: sub, claims: () => ({ sub }) } : undefined,
    // nothing an earlier consent gave is taken over
    loadExistingGrant: (ctx: any) => {
      const id = ctx.oidc.result?.consent?.grantId;
      return id === undefined ? undefined : ctx.oidc.provider.Grant.find(id);
    },
    issueRefreshToken: () => true,
    rotateRefreshToken: true,
    expiresWithSession: () => false,
    renderError: (ctx: any, out: { error?: unknown }) => {
      ctx.type = "html";
      ctx.body = errorPage(`The request from your assistant was refused (${String(out.error)}).`);
    },
    ttl: {
      AccessToken: ACCESS_TTL_S, AuthorizationCode: CODE_TTL_S, Grant: GRANT_TTL_S, IdToken: ACCESS_TTL_S,
      Interaction: INTERACTION_TTL_S, RefreshToken: REFRESH_TTL_S, Session: INTERACTION_TTL_S,
    },
  });
  // behind the TLS proxy; the request's host and protocol are replaced by the configured ones before this
  provider.proxy = true;
  provider.on("server_error", () => d.log?.("oauth_server_error"));
  // the library ends a sign-in when a code or a used refresh token comes back
  provider.on("grant.revoked", (ctx: any) => {
    const integration = store.client(String(ctx.oidc.client?.clientId))?.integration;
    audit("remote_changed", { action: "sign_in", state: "ended", reason: "replayed", via: "mcp", ...(integration !== undefined ? { integration } : {}) });
  });
  const library = provider.callback();

  const rate = createRateLimit(d.now, 4);
  // its own count: nothing a stranger sends can use up the room of the browser that has a sign-in open
  const consentRate = createRateLimit(d.now, 4);
  const nonces = new Map<string, { nonce: string; exp: number; tokenSeen: boolean }>();
  let tries: number[] = [];

  /** `tokenSeen`: the login token came with the step before, so this nonce may allow the sign-in. */
  const newNonce = (uid: string, tokenSeen = false): string => {
    const nonce = randomBytes(32).toString("base64url");
    nonces.delete(uid);
    while (nonces.size >= 200) nonces.delete(nonces.keys().next().value!);
    nonces.set(uid, { nonce, exp: d.now() + CONSENT_WINDOW_MS, tokenSeen });
    return nonce;
  };
  const send = (res: ServerResponse, status: number, type: string, body: string): void => {
    res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  };
  const html = (res: ServerResponse, status: number, body: string): void => send(res, status, "text/html; charset=utf-8", body);
  const json = (res: ServerResponse, status: number, value: unknown): void => send(res, status, "application/json", JSON.stringify(value));

  /** The pending interaction of this browser (its cookie), if it is the one in the path. */
  async function pending(req: IncomingMessage, res: ServerResponse, uid: string) {
    try {
      const details = await provider.interactionDetails(req, res);
      return details.uid === uid ? details : undefined;
    } catch { return undefined; }
  }

  /** Who a client acts as and what that may do; nothing when it has no access now. */
  function actsAs(client: OAuthClient) {
    const ints = d.store().integrations();
    const integration = ints?.integrations.find((i) => i.id === client.integration);
    if (integration === undefined || !active(client.integration)) return undefined;
    const sessions = integration.grants.flatMap((g) => {
      const s = ints!.sessions.find((x) => x.sid === g.sid && x.endedAt === null);
      return s === undefined ? [] : [{ name: s.name, scopes: g.scopes }];
    });
    return { integration: integration.label, sessions };
  }
  type Pending = NonNullable<Awaited<ReturnType<typeof pending>>>;

  function showConsent(res: ServerResponse, uid: string, details: Pending): void {
    const client = store!.client(String(details.params.client_id));
    const mine = client === undefined ? undefined : actsAs(client);
    if (client === undefined || mine === undefined) return html(res, 403, errorPage(ENDED));
    const asked = String(details.params.scope ?? "").split(" ");
    // names of yours only after the login token: a client id is no secret
    html(res, 200, consentPage({
      label: client.label, redirectHost: new URL(String(details.params.redirect_uri)).host, sessionCount: mine.sessions.length,
      scopes: AGENT_API_SCOPES.filter((s) => asked.includes(s)), nonce: newNonce(uid),
    }));
  }

  async function decideConsent(req: IncomingMessage, res: ServerResponse, uid: string, details: Pending): Promise<void> {
    const origin = rawHeaderValues(req, "origin");
    if (origin.length !== 1 || origin[0] !== d.origin) return json(res, 403, { message: "This page was not opened on this Relay." });
    const type = rawHeaderValues(req, "content-type");
    if (type.length !== 1 || !isJsonContentType(type[0]!)) return json(res, 415, { message: EXPIRED });
    const body = await readBody(req, 4096, 10_000);
    let fields: Record<string, unknown> = {};
    if (typeof body !== "string") {
      try { fields = Object(JSON.parse(body.toString("utf8"))); } catch { /* refused below */ }
    }
    const { decision, nonce, token } = fields;
    if (Object.keys(fields).length !== 3 || (decision !== "approve" && decision !== "deny")
      || typeof nonce !== "string" || typeof token !== "string" || token.length > 512) return json(res, 400, { message: EXPIRED });
    const kept = nonces.get(uid);
    if (kept === undefined || kept.exp <= d.now() || kept.nonce.length !== nonce.length
      || !timingSafeEqual(Buffer.from(kept.nonce), Buffer.from(nonce))) return json(res, 403, { message: EXPIRED });
    nonces.delete(uid);

    let result: Record<string, unknown> = { error: "access_denied", error_description: "The owner refused." };
    if (decision === "approve") {
      const client = store!.client(String(details.params.client_id));
      const mine = client === undefined || !usable() ? undefined : actsAs(client);
      if (client === undefined || mine === undefined) return json(res, 403, { message: ENDED });
      if (!kept.tokenSeen) {
        const now = d.now();
        tries = tries.filter((t) => now - t < CONSENT_WINDOW_MS && t <= now);
        if (tries.length >= CONSENT_TRIES) return json(res, 429, { message: "Too many wrong tries. Wait ten minutes.", nonce: newNonce(uid) });
        // counted before the slow check, so parallel tries cannot pass the limit
        tries.push(now);
        let right = false;
        try { right = await d.verifyLoginToken(token) === true; } catch { right = false; }
        if (!right) {
          if (limits.mayDeny(client.integration, now)) {
            audit("auth_denied", { integration: client.integration, action: "consent", reason: "invalid", via: "browser", peer: "proxy" });
          }
          return json(res, 403, { message: "That is not the login token.", nonce: newNonce(uid) });
        }
        tries.splice(tries.indexOf(now), 1);
        return json(res, 200, { ...mine, nonce: newNonce(uid, true) });
      }
      const asked = String(details.params.scope ?? "").split(" ");
      const grant = new provider.Grant({ accountId: client.integration, clientId: client.id });
      grant.addResourceScope(resource, AGENT_API_SCOPES.filter((s) => asked.includes(s)).join(" "));
      const grantId = await grant.save();
      audit("remote_changed", { action: "sign_in", state: "granted", integration: client.integration, via: "browser" });
      result = { login: { accountId: client.integration, remember: false }, consent: { grantId } };
    }
    const location = await provider.interactionResult(req, res, result, { mergeWithLastSubmission: false });
    json(res, 200, { location });
  }

  /** What the library may see of a request: the configured address, and of the cookies only the two that tie a
   *  browser to the sign-in it has open. Without a session cookie every authorization asks the owner again. */
  function prepare(req: IncomingMessage): void {
    req.headers.host = host;
    req.headers["x-forwarded-proto"] = "https";
    delete req.headers["x-forwarded-host"];
    delete req.headers["x-forwarded-for"];
    const cookie = (req.headers.cookie ?? "").split(";").map((c) => c.trim())
      .filter((c) => c.startsWith(`${COOKIES.interaction}=`) || c.startsWith(`${COOKIES.interaction}.sig=`)
        || c.startsWith(`${COOKIES.resume}=`) || c.startsWith(`${COOKIES.resume}.sig=`));
    if (cookie.length > 0) req.headers.cookie = cookie.join("; ");
    else delete req.headers.cookie;
  }

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const problem = (code: Parameters<typeof writeProblem>[1], o: Parameters<typeof writeProblem>[3] = {}): void => {
      if (req.method === "POST") res.setHeader("Connection", "close");
      writeProblem(res, code, safeCorrelation(), o);
    };
    if (!usable()) return problem("not-found");
    const refusal = publicRefusal(req, d.origin);
    if (refusal !== undefined) return problem(refusal);
    const [path, query] = (req.url ?? "").split(/\?(.*)/s) as [string, string | undefined];
    res.setHeader("Content-Security-Policy", PAGE_POLICY);
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");

    const get = req.method === "GET";
    if (get && path === "/oauth/consent.js") return send(res, 200, "text/javascript; charset=utf-8", CONSENT_JS);
    if (get && path === "/oauth/consent.css") return send(res, 200, "text/css; charset=utf-8", CONSENT_CSS);
    const uid = /^\/oauth\/consent\/([A-Za-z0-9_-]{1,64})$/.exec(path)?.[1];
    const resumed = /^\/oauth\/authorize\/([A-Za-z0-9_-]{1,64})$/.exec(path)?.[1];
    // fixed answers, uncounted: a client that gets 429 here goes looking for the server at the wrong addresses
    const fixed = get && (path === METADATA_PATH || path === "/oauth/jwks");
    const forLibrary = get ? fixed || resumed !== undefined || path === "/oauth/authorize"
      : req.method === "POST" && path === "/oauth/token";
    // unknown paths cost nothing and count nowhere
    if (uid === undefined && !forLibrary) return problem("not-found");
    // Paused (login token changed, or a failed write): a passing fault to the client, so it keeps its tokens.
    if (d.loginFp() !== d.store().integrations()?.loginFp) {
      if (path !== "/oauth/token") return problem("busy");
      res.setHeader("Connection", "close");
      res.setHeader("Retry-After", PAUSED_RETRY_SECONDS);
      return json(res, 503, { error: "temporarily_unavailable", error_description: PAUSED });
    }
    const limited = (retryAfterSeconds: number | undefined): boolean => {
      if (retryAfterSeconds !== undefined) problem("rate-limited", { retryAfterSeconds });
      return retryAfterSeconds !== undefined;
    };
    const known = (): boolean => store!.client(new URLSearchParams(query).get("client_id") ?? "") !== undefined;
    if (uid === undefined && !fixed) {
      // separate counts, so requests that name no registered client or open sign-in leave the owner's alone
      const bucket = path === "/oauth/token" ? "token"
        : resumed !== undefined && await provider.Interaction.find(resumed) !== undefined ? "resume"
        : path === "/oauth/authorize" && known() ? "authorize" : "other";
      if (limited(rate(bucket))) return;
    }
    prepare(req);
    if (uid !== undefined) {
      if (!get && req.method !== "POST") return problem("method-not-allowed", { allow: "GET, POST" });
      const details = await pending(req, res, uid);
      if (limited(details === undefined ? rate("other") : consentRate("consent"))) return;
      if (details === undefined) return get ? html(res, 400, errorPage(EXPIRED)) : json(res, 400, { message: EXPIRED });
      return get ? showConsent(res, uid, details) : decideConsent(req, res, uid, details);
    }
    // only the scopes that exist here: anything else (openid) would want an ID token or ask for consent forever.
    // A client that asks for none gets what the owner then sees and allows, not a token that can do nothing.
    if (path === "/oauth/authorize") {
      const q = new URLSearchParams(query);
      const asked = (q.get("scope") ?? "").split(" ").filter((s) => s === "offline_access" || (AGENT_API_SCOPES as readonly string[]).includes(s));
      q.set("scope", asked.some((s) => s !== "offline_access") ? asked.join(" ") : [...asked, ALL_SCOPES].join(" "));
      req.url = `${path}?${q}`;
    }
    await library(req, res);
  }

  return {
    ok: true,
    server: {
      handles: (path) => path === METADATA_PATH || path === "/oauth" || path.startsWith("/oauth/"),
      handle: (req, res) => serve(req, res).catch(() => {
        d.log?.("oauth_error");
        if (!res.headersSent) writeProblem(res, "internal", safeCorrelation());
        else res.destroy();
      }),
      verify: async (token) => {
        if (!usable()) return undefined;
        // one that ran out is still named, so that it is not taken for a stranger's; the caller checks the time
        const at = await provider.AccessToken.find(token, { ignoreExpiration: true });
        if (at === undefined || !store.hasGrant(at.grantId)) return undefined;
        const client = store.client(at.clientId);
        if (client === undefined || client.integration !== at.accountId || !active(at.accountId)) return undefined;
        return { integration: at.accountId, scopes: [...at.scopes], audience: String(at.aud), expiresAt: at.exp * 1000 };
      },
      clients: () => store.clients(),
      registerClient: ({ integration, label, redirectUri }) => {
        if (typeof label !== "string" || !LABEL_RE.test(label) || label.trim() === "") return { ok: false, reason: "bad_label" };
        if (!redirectAllowed(redirectUri)) return { ok: false, reason: "bad_redirect" };
        const known = INTEGRATION_ID_RE.test(integration)
          && d.store().integrations()?.integrations.some((i) => i.id === integration && i.revokedAt === null && i.expiresAt > d.now()) === true;
        if (!known) return { ok: false, reason: "unknown_integration" };
        if (store.clients().length >= OAUTH_CLIENTS_MAX) return { ok: false, reason: "limit" };
        const id = `cli_${randomBytes(16).toString("base64url")}`;
        return store.addClient({ id, integration, label, redirect: redirectUri, createdAt: d.now() })
          ? { ok: true, clientId: id } : { ok: false, reason: "write_failed" };
      },
      removeClient: (id) => store.removeClient(id),
      revokeIntegration: (integration) => store.revokeIntegration(integration),
      revokeAll: () => store.revokeAll(),
    },
  };
}
