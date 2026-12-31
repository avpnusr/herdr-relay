// The only network surface of the app: login, cookie sessions, the WebSocket
// upgrade and the static client. Adapted from pi-command-center's http.ts with
// the design's changes: cookie __Host-hw_session (30 day TTL), CSP with
// style-src 'unsafe-inline' ONLY (xterm injects styles; script-src stays 'self'),
// Origin required for every method except GET/HEAD, /api/me returns the browser
// count (no roots), POST /api/logout-all, all login/logout/refusal events go
// through the audit log, and ws connections die with their cookie session
// (stillValid timer) so stream children never outlive it.
import { createServer as createHttpServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { LoginLimiter, loadTokenHash, SessionStore, tokenHashFingerprint, verifyToken } from "./auth.ts";
import { BodyTooLarge, HTTP_SERVER_OPTIONS, MAX_LOGIN_BODY, SECURITY_HEADERS, checkRequest, isOriginAllowed, readBody } from "./httpcommon.ts";
import { serveStatic } from "./static.ts";
import { AGENTS_CHANGE_MAX_BYTES } from "../shared/agentui.ts";
import type { AgentRuntime } from "./agentapi/runtime.ts";
import { renderIndex } from "./indexpage.ts";
import { DEFAULT_LIMITS, runConnection, type Connection, type Limits } from "./ws-handler.ts";
import type { Diag } from "../shared/diag.ts";
import type { DayUsage } from "../shared/usageday.ts";
import type { TimelineAnswer, TimelineRange } from "../shared/timeline.ts";
import type { BudgetAnswer } from "../shared/budgets.ts";
import type { QueueAnswer } from "../shared/queueview.ts";
import type { Hub } from "./hub.ts";
import { createCodeAuditLimiter, type Lifecycle } from "./lifecycle.ts";
import type { StreamManager } from "./streams.ts";
import type { Audit } from "./audit.ts";
import type { SettingsStore } from "./settingsstore.ts";
import type { UsageService } from "./usage.ts"; // SPIKE usage meters
import type { PushService } from "./pushservice.ts";
import type { ViewRegistry } from "./views.ts";
import type { TeamService } from "./team.ts";
import type { ModelProbeService } from "./modelprobe.ts";
import type { ModelLinkService } from "./modellink.ts";
import type { MemberOps } from "./memberops.ts";
import type { TemplatesService } from "./templateservice.ts";
import { createSettingsLimiter, type SettingsLimiter } from "./settingslimits.ts";
import type { IdeasStore } from "./ideasstore.ts";
import type { BackgroundStore } from "./backgroundstore.ts";
import type { ActivityStore } from "./activitystore.ts";
import { BG_V_RE } from "../shared/background.ts";
import { JPEG_MAX_BYTES, stripJpeg } from "./jpegstrip.ts";
import { stripPng } from "./pngstrip.ts";
import { UPLOAD_MAX_BYTES, type UploadStore } from "./uploadstore.ts";
import { createArtifactHandler, type ArtifactDeps } from "./artifacthttp.ts";
import type { WorkService } from "./workservice.ts";
import { createPromptLimiter, type PromptLimiter } from "./promptlimits.ts";
import { WORK_WRITES_PER_SEC, WORK_WRITES_PER_MIN } from "./workwrites.ts";
import type { ServerMsg } from "../shared/protocol.ts";
import { PROVIDER_KEY_BODY_MAX, PROVIDER_KEY_PROVIDERS, PROVIDERS_PROVIDER_ID_RE } from "../shared/providers.ts";
import type { KeyLoginService } from "./providers/keylogin.ts";

export type { Limits } from "./ws-handler.ts";

export interface ServerDeps {
  hub: Hub;
  lifecycle: Lifecycle;
  streams: StreamManager;
  audit: Audit;
  settings: SettingsStore;
  usage: UsageService; // SPIKE usage meters
  push: PushService; // push notifications (push spec): logout-all is the revoke
  views: ViewRegistry; // what the owner is looking at (per connection, cleared in kill)
  team: TeamService; // the team start feature (start team spec)
  /** [w99197bf0-b4] the setup wizard's service: OPTIONAL; absent = every setup.* answers failed. */
  setup?: import("./setupservice.ts").SetupService;
  /** [w114e39fb-b8b] the agent API composition: OPTIONAL; absent = /api/agents/change is 404 and agents.* fail. */
  agents?: AgentRuntime;
  /** [lc130-p2a] the endpoint/providers service: OPTIONAL; absent = every providers.* answers failed. */
  providers?: import("./providers/service.ts").ProvidersService;
  /** [lc130-p3] browser API-key entry: OPTIONAL; absent = /api/provider-key is not a route. */
  providerKey?: KeyLoginService;
  /** [lc90-t2] the server-wide model probe; absent = models.list answers nothing. */
  models?: Pick<ModelProbeService, "get">;
  /** [lc90-t5b] the server-wide model-switch link; absent = every model.* answers not_loaded. */
  modelLink?: ModelLinkService;
  /** [lc94-p5a] team membership operations; absent = members.get answers manageable off. */
  members?: MemberOps;
  /** [lc94-p7w] template library surface; absent = templates.* answer off. */
  templates?: TemplatesService;
  ideas: IdeasStore; // the ideas store (ideas view spec): one per server
  backgrounds: BackgroundStore; // the background picture store (terminal backgrounds spec): one per server
  uploads: UploadStore; // the reply-picture store (attach picture spec): one per server
  activity: ActivityStore; // the activity log store (activity feed spec): one per server
  /** [lc35 T17] the container feature: OPTIONAL (the host-only app passes nothing).
   *  T18 USES it (the containers.* ws surface); here it is only carried. */
  containers?: import("./containers.ts").Containers;
  /** [lc44 P2d] the Conversation view: OPTIONAL; passed to every ws connection. */
  conversation?: { reader: import("./conversation.ts").ConversationReader; root: string; thread?: import("./threadservice.ts").ThreadService; feed?: import("./feedservice.ts").FeedService; activity?: import("./activityservice.ts").ActivityService };
  /** [lc49 T4] the diagnostics collector: OPTIONAL; absent = every diag.get answers nothing. */
  diag?: () => Diag;
  /** [lc50 T4] today's usage collector: OPTIONAL; absent = every usage.today answers nothing. */
  usageToday?: () => Promise<DayUsage>;
  /** [lc54 B6] the work timeline: OPTIONAL; absent = every timeline.get answers nothing. */
  timeline?: (range: TimelineRange) => Promise<TimelineAnswer>;
  /** [lc55 T4] the spend limits: OPTIONAL; absent = every budget.get answers nothing. */
  budget?: () => Promise<BudgetAnswer>;
  /** [lc98-w5] handed-in files: OPTIONAL; absent = /api/artifact is not a route. */
  artifacts?: ArtifactDeps;
  /** [lc98-w4e] the work screens' server surface: OPTIONAL; absent = work.* answers failed. */
  works?: WorkService;
  /** [lc98-w4e] optional shared prompt limiter (workwrites Stop/steer use the same budget as pane.prompt). */
  promptLimiter?: PromptLimiter;
  /** [lc59] the queue page view: OPTIONAL; absent = every queue.get answers nothing. */
  queue?: (session: string) => QueueAnswer;
  /** Session-name prefixes the browser's session list leaves out (cfg.hideSessions). */
  hideSessions?: readonly string[];
  /** [lc58 N1] the owner's input log: OPTIONAL; passed to every ws connection. */
  inputLog?: { touch(session: string, pane: string): void };
  authDir: string;
  allowedHosts: string[];
  allowedOrigins: string[];
  staticDir: string;
  cookieSecure?: boolean; // default true; false only for plain-http development
  limits?: Partial<Limits>;
  now?: () => number;
}

const COOKIE_VALUE = /^[A-Za-z0-9_-]{43}$/;

/** [lc130-p3] M3: key entry only when the TCP peer is loopback and Origin is https or loopback. */
export function providerKeyTransportAllowed(origin: string | undefined, remote: string | undefined): boolean {
  const peer = (remote ?? "").replace(/^::ffff:/, "");
  const loop = peer === "::1" || /^127\.\d+\.\d+\.\d+$/.test(peer);
  if (!loop || typeof origin !== "string" || origin === "") return false;
  let u: URL;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol === "https:") return true;
  if (u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase();
  return h === "localhost" || h === "::1" || h === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(h);
}
function providerKeyPeerLoopback(remote: string | undefined): boolean {
  const peer = (remote ?? "").replace(/^::ffff:/, "");
  return peer === "::1" || /^127\.\d+\.\d+\.\d+$/.test(peer);
}

function sessionIdOf(req: IncomingMessage, cookieName: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === cookieName) {
      const v = part.slice(i + 1).trim();
      return COOKIE_VALUE.test(v) ? v : undefined;
    }
  }
  return undefined;
}

/** Throws (a plain message) when the token hash is missing, loose or corrupt: the service must not start with a login nobody can use or anybody could replace. `existing`: the setup gate's already-listening server (S1: one socket from start to end). */
/** How long "log out all browsers" waits for Integrations to turn off before it answers "not done". */
const AGENTS_OFF_WAIT_MS = 3000;

export function createServer(deps: ServerDeps, existing?: Server): Server & { closeWebSockets(): void; uploadsInFlight(): number } {
  const tokenHash = loadTokenHash(deps.authDir); // read once: swapping the file on disk later changes nothing until a restart
  const limits: Limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;
  const audit = deps.audit;
  const hosts = new Set(deps.allowedHosts.map((h) => h.toLowerCase()));
  const stopFailAudit = createCodeAuditLimiter(audit, now); // 1/s per (event, code): no journal flood
  const wsRefusedAudit = createCodeAuditLimiter(audit, now); // [af2-edge A1-4] one line per second for refused upgrades
  const loginRateAudit = createCodeAuditLimiter(audit, now); // [af2-edge A1-4] one line per second for limited logins
  const prompts: PromptLimiter = deps.promptLimiter ?? createPromptLimiter({ now, perMin: limits.promptPerMin, gapMs: limits.promptGapMs, globalPerMin: limits.promptGlobalPerMin }); // ONE per server
  const settingsLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: limits.settingsPerSec, perMin: limits.settingsPerMin }); // ONE per server, shared by settings.order and settings.put
  const ideasLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: limits.ideasPerSec, perMin: limits.ideasPerMin }); // the SECOND instance: idea writes have their own budget
  const backgroundLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: limits.backgroundPerSec, perMin: limits.backgroundPerMin }); // the THIRD instance: picture uploads have their own budget
  const bgRefusedAudit = createCodeAuditLimiter(audit, now); // background refusals: one line per second per code, so a thief's probing shows up without flooding the journal
  const uploadRefusedAudit = createCodeAuditLimiter(audit, now); // upload refusals: the same shape
  const uploadLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: limits.uploadPerSec, perMin: limits.uploadPerMin }); // the FOURTH instance: reply-picture uploads have their own budget
  const templatesLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: limits.templatesPerSec, perMin: limits.templatesPerMin }); // [lc94-p5b A] template.save/delete per login
  const providerKeyLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: 2, perMin: 10 }); // [lc130-p3] its own budget, shared by GET and POST
  const providerKeyRefusedAudit = createCodeAuditLimiter(audit, now); // [lc130-s4b] refusals: one line per reason per second
  let providerKeyInFlight = 0; // [lc130-p3] one helper at a time
  const workWritesLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: WORK_WRITES_PER_SEC, perMin: WORK_WRITES_PER_MIN }); // [lc98-w4e] work writes per login
  const agentsLimiter: SettingsLimiter = createSettingsLimiter({ now, perSec: 4, perMin: 120 }); // [w114e39fb-b8b] Integrations owner messages per login
  let uploadsInFlight = 0; // the server-wide memory bound: at most limits.uploadInflight bodies in flight
  const tabRenames: PromptLimiter = createPromptLimiter({ now, perMin: limits.tabRenamePerMin, gapMs: limits.tabRenameGapMs, globalPerMin: limits.tabRenameGlobalPerMin }); // ONE per server
  const indexWarnAudit = createCodeAuditLimiter(audit, now); // a build without the render anchors: one line per second
  const origins = new Set(deps.allowedOrigins);
  const store = new SessionStore({
    ttlMs: limits.sessionTtlMs, max: limits.sessionMax, now, dir: deps.authDir, fp: tokenHashFingerprint(tokenHash),
    log: (event, fields) => audit.log(event, fields),
    // [af2-edge A6-3] a login ending ends the push subscriptions that login stored (never the legacy ones)
    onEnd: (key) => {
      const count = deps.push.removeLogin(key);
      if (count > 0) audit.log("push_remove", { count }, key.slice(0, 8));
    },
  });
  deps.push.setLoginAlive((key) => store.isLoginAlive(key));
  const ipLimiter = new LoginLimiter(limits.loginMax, limits.loginWindowMs, now);
  const globalLimiter = new LoginLimiter(limits.globalLoginMax, limits.loginWindowMs, now);
  // __Host- (Secure, Path=/, no Domain) cannot be planted or overwritten from a sibling subdomain or over plain http
  const COOKIE = deps.cookieSecure === false ? "hw_session" : "__Host-hw_session";
  const cookieFlags = `HttpOnly;${deps.cookieSecure === false ? "" : " Secure;"} SameSite=Strict; Path=/`;
  const connections = new Map<string, Set<Connection>>(); // cookie session id -> its sockets
  let open = 0;

  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.wsMaxPayloadBytes, perMessageDeflate: false });
  // [T17-fix4 G2] the containers status PUSH: after every mode change (a session added,
  // removed, adopted or reconciled) every OPEN AUTHENTICATED connection gets the SAME
  // {t:"containers", status} (the ask keeps its own 4/s budget; the push has NO
  // per-connection limiter). Bursts COALESCE to at most one push per second (trailing).
  const pushSenders = new Set<(m: ServerMsg) => void>();
  let lastPushAt = 0;
  let pushArmed = false;
  if (deps.containers !== undefined) {
    const firePush = (): void => {
      pushArmed = false;
      lastPushAt = Date.now();
      void deps.containers!.status().then(
        (status) => { for (const s of [...pushSenders]) s({ t: "containers", status }); },
        () => { /* a status error: the next change retries; the ask stays the source */ },
      );
    };
    deps.containers.onChange(() => {
      if (pushArmed) return; // a burst coalesces into the armed push
      const since = Date.now() - lastPushAt;
      pushArmed = true;
      if (since >= 1000) firePush();
      else setTimeout(firePush, 1000 - since);
    });
  }
  wss.on("headers", (headers) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.push(`${k}: ${v}`);
  });

  const ipOf = (req: IncomingMessage) => (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, ""); // never X-Forwarded-For: the client controls it
  const keyOf = (id: string) => createHash("sha256").update(id).digest("hex"); // session key (hash only, never the cookie itself)
  const fpOf = (id: string) => keyOf(id).slice(0, 8); // spec M5: 8 hex of sha256

  function json(res: ServerResponse, status: number, body: object | string, extra: Record<string, string | number | string[]> = {}): void {
    const text = typeof body === "string" ? JSON.stringify({ error: body }) : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), ...extra });
    res.end(text);
  }

  const preflight = (req: IncomingMessage): { status: number; code: string } | { path: string } => checkRequest(req, hosts, limits.maxUrlLength);

  const originAllowed = (req: IncomingMessage) => isOriginAllowed(req, origins);
  // the saved palette goes into every navigation response (settings panel spec); the file is rendered per request
  const renderPalette = (html: string): string | undefined => {
    const out = renderIndex(html, deps.settings.get().palette);
    if (out === undefined) indexWarnAudit("index_render_skipped", { code: "anchor" }); // served unchanged below
    return out;
  };

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!/^application\/json\s*(;.*)?$/i.test(req.headers["content-type"] ?? "")) return json(res, 415, "unsupported_media_type");
    const ip = ipOf(req);
    if (!ipLimiter.allow(ip) || !globalLimiter.allow("*")) {
      loginRateAudit("login_rate_limited", { ip, code: "rate" });
      return json(res, 429, "too_many_requests", { "Retry-After": Math.ceil(limits.loginWindowMs / 1000) });
    }
    if (Number(req.headers["content-length"]) > MAX_LOGIN_BODY) return json(res, 413, "payload_too_large", { Connection: "close" });
    let token: unknown;
    try {
      const body: unknown = JSON.parse((await readBody(req, MAX_LOGIN_BODY)).toString("utf8"));
      token = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>).token : undefined;
    } catch (err) {
      if (err instanceof BodyTooLarge) return json(res, 413, "payload_too_large", { Connection: "close" });
      if (err instanceof Error && err.message === "closed") return; // the client aborted mid-body: a non-event
      return json(res, 400, "bad_request");
    }
    if (typeof token !== "string") return json(res, 400, "bad_request");
    if (!verifyToken(tokenHash, token)) {
      audit.log("login_failed", { ip });
      return json(res, 401, "unauthorized");
    }
    const id = store.create();
    audit.log("login_ok", { ip }, fpOf(id));
    json(res, 200, { ok: true }, { "Set-Cookie": `${COOKIE}=${id}; ${cookieFlags}; Max-Age=${Math.floor(limits.sessionTtlMs / 1000)}` });
  }

  function logout(req: IncomingMessage, res: ServerResponse): void {
    const id = sessionIdOf(req, COOKIE);
    let held = true;
    if (id) {
      audit.log("logout", {}, fpOf(id));
      held = store.destroy(id);
      for (const c of connections.get(id) ?? []) c.kill(1008, "logged out");
      connections.delete(id);
    }
    const clear = { "Set-Cookie": `${COOKIE}=; ${cookieFlags}; Max-Age=0` };
    if (!held) return json(res, 500, "internal", clear); // a restart would resurrect the login
    json(res, 200, { ok: true }, clear);
  }

  async function logoutAll(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    if (!store.valid(id)) return json(res, 401, "unauthorized"); // a destructive endpoint needs a logged-in caller
    // [w114e39fb-b8b] optional {agentsOff:true} turns Integrations off in the same step (design 8.3 / R18)
    let agentsOff = false;
    const declared = req.headers["content-length"];
    let body: Buffer = Buffer.alloc(0);
    if (declared !== undefined && declared !== "0") {
      if (typeof declared !== "string" || !/^\d{1,8}$/.test(declared)) return json(res, 400, "bad_request");
      if (Number(declared) > 2048) return json(res, 413, "payload_too_large", { Connection: "close" });
    }
    try {
      body = await readBody(req, 2048);
    } catch (err) {
      if (err instanceof BodyTooLarge) return json(res, 413, "payload_too_large", { Connection: "close" });
      if (err instanceof Error && (err.message === "closed" || req.destroyed)) return;
      return json(res, 400, "bad_request");
    }
    if (body.length > 0) {
      let parsed: unknown;
      try { parsed = JSON.parse(body.toString("utf8")); } catch { return json(res, 400, "bad_request"); }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.getPrototypeOf(parsed) !== Object.prototype) {
        return json(res, 400, "bad_request");
      }
      const keys = Object.keys(parsed as Record<string, unknown>);
      if (!keys.every((k) => k === "agentsOff")) return json(res, 400, "bad_request");
      const v = (parsed as Record<string, unknown>).agentsOff;
      if (typeof v !== "boolean") return json(res, 400, "bad_request");
      agentsOff = v;
    }
    audit.log("logout_all", {}, fpOf(id!));
    void deps.lifecycle.cancelTeams(); // a running team start dies with the logout (B5c)
    const held = store.destroyAll();
    // logout-all also clears a STANDING snooze: a device that logged out everywhere must
    // not keep the owner's alerts silenced; quiet hours stay (a configuration, not a state).
    // No standing snooze: nothing to clear, no write, no audit line (review item 6)
    if (deps.settings.get().snooze.until > 0) {
      const snooze = deps.settings.force("snooze", { until: 0 });
      if (snooze === "ok") audit.log("settings_change", { key: "snooze", until: 0 }, fpOf(id!));
      else if (snooze === "failed") audit.log("snooze_clear_failed", {}, fpOf(id!)); // the in-memory clear stands: fail closed
    }
    const before = deps.push.count();
    const count = deps.push.removeAll(); // logout-all is the revoke: every stored subscription goes
    if (count > 0) audit.log("push_remove", { count, all: 1 }, fpOf(id!));
    else if (before > 0) audit.log("push_remove_failed", { count: before }, fpOf(id!)); // the write failed, memory rolled back
    for (const set of connections.values()) for (const c of set) c.kill(1008, "logged out");
    connections.clear();
    const clear = { "Set-Cookie": `${COOKIE}=; ${cookieFlags}; Max-Age=0` };
    let offOk = true;
    if (agentsOff && deps.agents !== undefined) {
      let configured = true;
      try { configured = deps.agents.configured(); } catch { configured = true; }
      if (configured) {
        // the logins are gone already: an off() that waits behind a slow listener must not hold this answer
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), AGENTS_OFF_WAIT_MS); });
        try { offOk = await Promise.race([deps.agents.off(fpOf(id!)).then((r) => r.ok === true), late]); }
        catch { offOk = false; }
        finally { clearTimeout(timer); }
      }
    }
    if (!held) return json(res, 500, "internal", clear); // a restart would resurrect the logins
    if (agentsOff) return json(res, 200, { ok: true, agentsOff: offOk }, clear);
    json(res, 200, { ok: true }, clear);
  }

  const me = (req: IncomingMessage, res: ServerResponse) =>
    store.valid(sessionIdOf(req, COOKIE)) ? json(res, 200, { ok: true, browsers: store.size() }) : json(res, 401, "unauthorized");

  const BG_LENGTH_RE = /^\d{1,6}$/; // digits only: Node's parser already refuses anything else at the socket (HPE_INVALID_CONTENT_LENGTH -> 400)

  /** PUT /api/background. The check order is pinned by the tests (background-http.test.ts):
   *  preflight -> Origin (generic, non-GET) -> cookie (401) -> type (415) -> length (411) ->
   *  size (413) -> limiter (429) -> body -> strip (400) -> store (409 full / 500 failed) -> 200.
   *  Every refusal BEFORE the body is read closes the connection, and none of 401/415/411/413
   *  ever touches the limiter, so anonymous or cross-site probing can never lock the owner out. */
  async function backgroundUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    const authed = store.valid(id);
    const refuse = (status: number, code: string, auditCode: string, extra: Record<string, string | number> = {}): void => {
      // a well-formed but unknown cookie must never be hashed into the journal: the attribution
      // is the caller's fp only for a VALID session, else the fixed word
      bgRefusedAudit("background_refused", { code: auditCode }, authed ? fpOf(id!) : "anonymous");
      json(res, status, code, { Connection: "close", ...extra });
    };
    if (!authed) return refuse(401, "unauthorized", "unauthorized");
    if (!/^image\/jpeg\s*(;.*)?$/i.test(String(req.headers["content-type"] ?? ""))) return refuse(415, "unsupported_media_type", "type");
    const declared = req.headers["content-length"];
    if (typeof declared !== "string" || !BG_LENGTH_RE.test(declared)) return refuse(411, "length_required", "length"); // chunked without a length is 411 too
    if (Number(declared) > JPEG_MAX_BYTES) return refuse(413, "payload_too_large", "too_large");
    const fp = fpOf(id!);
    if (!backgroundLimiter.take(fp)) return refuse(429, "too_many_requests", "rate", { "Retry-After": 60 });
    let body: Buffer;
    try {
      body = await readBody(req, JPEG_MAX_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLarge) return refuse(413, "payload_too_large", "too_large");
      if (err instanceof Error && (err.message === "closed" || req.destroyed)) return; // the client aborted or the socket died mid-body: a non-event, never a refusal audit
      return refuse(400, "bad_request", "invalid");
    }
    const stripped = stripJpeg(body);
    if (!stripped.ok) return refuse(400, "bad_request", "invalid");
    const stored = deps.backgrounds.put(stripped.bytes, stripped.v);
    if (stored === "full") return refuse(409, "full", "full");
    if (stored !== "ok") return refuse(500, "internal", "failed");
    audit.log("background_upload", { size: stripped.bytes.length, v: stripped.v }, fp); // size is a number; the audit never carries client bytes
    json(res, 200, { v: stripped.v });
  }

  /** GET /api/bg?v=<16 hex>: login required, the exact header set from the spec, no ranges. */
  function backgroundGet(req: IncomingMessage, res: ServerResponse): void {
    const id = sessionIdOf(req, COOKIE);
    if (!store.valid(id)) return json(res, 401, "unauthorized");
    const url = req.url ?? "";
    const q = url.indexOf("?");
    const v = q >= 0 ? new URLSearchParams(url.slice(q + 1)).get("v") : null;
    if (v === null || !BG_V_RE.test(v)) return json(res, 404, "not_found"); // only a validated hex v reaches a path
    const data = deps.backgrounds.read(v);
    if (data === undefined) return json(res, 404, "not_found");
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": data.length,
      // content-addressed and login-only, so immutable is exactly right; these override the
      // security-header loop's no-store/CSP defaults for this response only (/api/me keeps no-store)
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, max-age=31536000, immutable",
    });
    res.end(data); // a Range header is ignored: always the full file
  }

  /** POST /api/upload (attach picture spec): a SIBLING of backgroundUpload (not refactored; a parity
   *  matrix runs the same refusal battery against both routes). Check order, pinned by the tests:
   *  preflight -> Origin (generic, non-GET: 403) -> cookie (401) -> Content-Type png|jpeg (415) ->
   *  Content-Length /^\d{1,8}$/ (411; chunked without a length is 411) -> <= UPLOAD_MAX_BYTES (413) ->
   *  the limiter (429, Retry-After 60) -> the server-wide in-flight cap (503, Retry-After 5) -> try {
   *  the body as a Buffer; the stripper OF THE DECLARED TYPE - no sniff step: stripPng refuses a
   *  non-PNG, stripJpeg a non-JPEG - (400); the store (full -> 429 Retry-After 900, failed -> 500);
   *  the audit; 200 { path } } finally { the slot is released on EVERY path, abort included }.
   *  Every pre-body refusal closes the connection; an aborted body is a silent non-event. */
  async function uploadFile(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    const authed = store.valid(id);
    const refuse = (status: number, code: string, auditCode: string, extra: Record<string, string | number> = {}): void => {
      uploadRefusedAudit("upload_refused", { code: auditCode }, authed ? fpOf(id!) : "anonymous"); // fixed words, never a path or a name
      json(res, status, code, { Connection: "close", ...extra });
    };
    if (!authed) return refuse(401, "unauthorized", "unauthorized");
    const contentType = String(req.headers["content-type"] ?? "");
    const typeMatch = /^image\/(png|jpeg)\s*(;.*)?$/i.exec(contentType);
    if (typeMatch === null) return refuse(415, "unsupported_media_type", "type");
    const type = typeMatch[1]!.toLowerCase() === "png" ? "png" : "jpg"; // the MATCHED token, never a parameter: image/jpeg; x=png is a JPEG
    const declared = req.headers["content-length"];
    if (typeof declared !== "string" || !/^\d{1,8}$/.test(declared)) return refuse(411, "length_required", "length");
    if (Number(declared) > UPLOAD_MAX_BYTES) return refuse(413, "payload_too_large", "too_large");
    const fp = fpOf(id!);
    if (!uploadLimiter.take(fp)) return refuse(429, "too_many_requests", "rate", { "Retry-After": 60 });
    if (uploadsInFlight >= limits.uploadInflight) return refuse(503, "unavailable", "busy", { "Retry-After": 5 });
    uploadsInFlight++;
    try {
      let body: Buffer;
      try {
        body = await readBody(req, UPLOAD_MAX_BYTES);
      } catch (err) {
        if (err instanceof BodyTooLarge) return refuse(413, "payload_too_large", "too_large");
        if (err instanceof Error && (err.message === "closed" || req.destroyed)) return; // the client aborted mid-body: a non-event, never a refusal audit
        return refuse(400, "bad_request", "invalid");
      }
      const stripped = type === "png" ? stripPng(body, { maxBytes: UPLOAD_MAX_BYTES }) : stripJpeg(body, { maxBytes: UPLOAD_MAX_BYTES });
      if (!stripped.ok) return refuse(400, "bad_request", "invalid");
      let stored: ReturnType<UploadStore["put"]>;
      try {
        stored = deps.uploads.put(stripped.bytes, stripped.v, type);
      } catch {
        return refuse(500, "internal", "failed"); // a throwing store never escapes the handler
      }
      if (!stored.ok) {
        if (stored.why === "full") return refuse(429, "too_many_requests", "full", { "Retry-After": 900 }); // the store holds only young files: the keep window
        return refuse(500, "internal", "failed");
      }
      audit.log("upload_stored", { size: stripped.bytes.length, w: stripped.width, h: stripped.height }, fp);
      json(res, 200, { path: stored.path });
    } finally {
      uploadsInFlight--; // released on every path: abort, refusal, throw, success
    }
  }

  const artifact = deps.artifacts === undefined ? undefined : createArtifactHandler({ ...deps.artifacts, now, audit: createCodeAuditLimiter(audit, now) });
  /** GET /api/artifact: preflight -> cookie (401) -> parameters (404) -> limiter (429) -> records (404) -> blob (410). */
  function artifactGet(req: IncomingMessage, res: ServerResponse): void {
    const id = sessionIdOf(req, COOKIE);
    artifact!(req, res, store.valid(id) ? fpOf(id!) : undefined);
  }

  const peerLoopback = (remote: string | undefined): boolean => providerKeyPeerLoopback(remote);
  /** GET /api/provider-key[?provider=<id>]: login only; peer loopback; answer is fixed words only. */
  async function providerKeyGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    if (!store.valid(id)) return json(res, 401, "unauthorized");
    if (deps.providerKey === undefined) return json(res, 404, "not_found");
    if (!peerLoopback(req.socket.remoteAddress)) return json(res, 200, { available: false, reason: "transport" });
    let provider: string | undefined;
    const raw = req.url ?? "";
    const q = raw.indexOf("?");
    if (q >= 0) {
      const sp = new URLSearchParams(raw.slice(q + 1));
      if ([...sp.keys()].some((k) => k !== "provider") || sp.getAll("provider").length > 1) return json(res, 400, "bad_request");
      provider = sp.get("provider") ?? undefined;
    }
    if (provider !== undefined && (!PROVIDERS_PROVIDER_ID_RE.test(provider) || provider.length > 64)) return json(res, 200, { available: false, reason: "unknown_provider" });
    if (!providerKeyLimiter.take(fpOf(id!))) return json(res, 429, "too_many_requests", { "Retry-After": 60 });
    try { return json(res, 200, await deps.providerKey.state(provider)); }
    catch { return json(res, 200, { available: false, reason: "failed" }); }
  }
  /** POST /api/provider-key: preflight -> Origin (generic) -> cookie (401) -> transport (403) -> type (415) ->
   *  length (411) -> size (413) -> limiter (429) -> one at a time (503) -> body -> 200 {ok} | {ok:false,reason}. */
  async function providerKeySave(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    const authed = store.valid(id);
    const refuse = (status: number, code: string, result: string, extra: Record<string, string | number> = {}, provider?: string, address = "unknown"): void => {
      providerKeyRefusedAudit("provider_key_refused", { code: result, ...(provider !== undefined ? { provider } : {}), ...(provider !== undefined ? { address } : {}) }, authed ? fpOf(id!) : "anonymous");
      json(res, status, code, { Connection: "close", ...extra });
    };
    if (!authed) return refuse(401, "unauthorized", "unauthorized");
    if (deps.providerKey === undefined) return json(res, 404, "not_found");
    if (!providerKeyTransportAllowed(req.headers.origin, req.socket.remoteAddress)) return refuse(403, "forbidden", "transport");
    if (!/^application\/json\s*(;.*)?$/i.test(String(req.headers["content-type"] ?? ""))) return refuse(415, "unsupported_media_type", "type");
    const declared = req.headers["content-length"];
    if (typeof declared !== "string" || !/^\d{1,8}$/.test(declared)) return refuse(411, "length_required", "length");
    if (Number(declared) > PROVIDER_KEY_BODY_MAX) return refuse(413, "payload_too_large", "too_large");
    const fp = fpOf(id!);
    if (!providerKeyLimiter.take(fp)) return refuse(429, "too_many_requests", "rate", { "Retry-After": 60 });
    if (providerKeyInFlight >= 1) return refuse(503, "unavailable", "busy", { "Retry-After": 5 });
    providerKeyInFlight++;
    try {
      let body: Buffer;
      try {
        body = await readBody(req, PROVIDER_KEY_BODY_MAX);
      } catch (err) {
        if (err instanceof BodyTooLarge) return refuse(413, "payload_too_large", "too_large");
        if (err instanceof Error && (err.message === "closed" || req.destroyed)) return;
        return refuse(400, "bad_request", "invalid");
      }
      let parsed: Record<string, unknown>;
      try {
        const j: unknown = JSON.parse(body.toString("utf8"));
        if (typeof j !== "object" || j === null || Array.isArray(j) || Object.getPrototypeOf(j) !== Object.prototype) return refuse(400, "bad_request", "invalid");
        parsed = j as Record<string, unknown>;
      } catch { return refuse(400, "bad_request", "invalid"); }
      if (!Object.keys(parsed).every((k) => ["provider", "key", "replace", "confirm"].includes(k))) return refuse(400, "bad_request", "invalid");
      if (parsed.confirm !== true || typeof parsed.provider !== "string" || typeof parsed.key !== "string") return refuse(400, "bad_request", "invalid");
      if (Object.hasOwn(parsed, "replace") && parsed.replace !== "key" && parsed.replace !== "subscription") return refuse(400, "bad_request", "invalid");
      if (!PROVIDERS_PROVIDER_ID_RE.test(parsed.provider) || parsed.provider.length > 64) return refuse(400, "bad_request", "invalid");
      const provider = parsed.provider;
      const replace = parsed.replace === "key" || parsed.replace === "subscription" ? parsed.replace : undefined;
      let answer;
      try {
        answer = await deps.providerKey.save({ provider, key: parsed.key, ...(replace !== undefined ? { replace } : {}) });
      } catch {
        answer = { ok: false as const, reason: "failed" as const };
      }
      const address = await deps.providerKey.addressClass(provider).catch(() => "unknown");
      if (answer.ok) audit.log("provider_key_saved", { provider, address, result: "ok" }, fp);
      else providerKeyRefusedAudit("provider_key_refused", { code: answer.reason, provider, address }, fp);
      json(res, 200, answer);
    } finally {
      providerKeyInFlight--;
    }
  }

  /** POST /api/agents/change (design 8.2): cookie, exact Origin (generic non-GET check), JSON, 8 KiB, no-store.
   *  The login token travels in the body and is verified by ownerapi with its own limiter. */
  async function agentsChange(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = sessionIdOf(req, COOKIE);
    if (!store.valid(id)) return json(res, 401, "unauthorized", { "Cache-Control": "no-store" });
    if (!/^application\/json\s*(;.*)?$/i.test(String(req.headers["content-type"] ?? ""))) {
      return json(res, 415, "unsupported_media_type", { Connection: "close", "Cache-Control": "no-store" });
    }
    const declared = req.headers["content-length"];
    if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > AGENTS_CHANGE_MAX_BYTES) {
      return json(res, 413, "payload_too_large", { Connection: "close", "Cache-Control": "no-store" });
    }
    let body: Buffer;
    try {
      body = await readBody(req, AGENTS_CHANGE_MAX_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLarge) return json(res, 413, "payload_too_large", { Connection: "close", "Cache-Control": "no-store" });
      if (err instanceof Error && (err.message === "closed" || req.destroyed)) return;
      return json(res, 400, "bad_request", { "Cache-Control": "no-store" });
    }
    let answer: unknown;
    try { answer = await deps.agents!.change(body.toString("utf8"), fpOf(id!)); } catch { answer = { ok: false, reason: "failed" }; }
    json(res, 200, answer as object, { "Cache-Control": "no-store" });
  }

  const apiRoutes: Record<string, [method: string, handler: (req: IncomingMessage, res: ServerResponse) => unknown] | undefined> = {
    "/api/login": ["POST", login],
    "/api/logout": ["POST", logout],
    "/api/logout-all": ["POST", logoutAll],
    "/api/me": ["GET", me],
    "/api/background": ["PUT", backgroundUpload],
    "/api/bg": ["GET", backgroundGet],
    "/api/upload": ["POST", uploadFile],
    "/api/artifact": artifact && ["GET", artifactGet],
    "/api/agents/change": deps.agents !== undefined ? ["POST", agentsChange] : undefined,
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pre = preflight(req);
    if ("status" in pre) return json(res, pre.status, pre.code);
    const { path } = pre;
    const method = req.method ?? "";
    // CSRF/cross-site: every state-changing method needs an exact allowed Origin; the refusal
    // closes the connection so a cross-site prober's unread body never drains into the server
    if (method !== "GET" && method !== "HEAD" && !originAllowed(req)) return json(res, 403, "forbidden", { Connection: "close" });
    if (path === "/ws") return method === "GET" ? json(res, 426, "upgrade_required", { Upgrade: "websocket" }) : json(res, 405, "method_not_allowed", { Allow: "GET" });
    if (path === "/api/provider-key" && deps.providerKey !== undefined) {
      if (method === "GET") return void (await providerKeyGet(req, res));
      if (method === "POST") return void (await providerKeySave(req, res));
      return json(res, 405, "method_not_allowed", { Allow: "GET, POST" });
    }
    if (path.startsWith("/api/")) {
      const api = apiRoutes[path];
      if (!api) return json(res, 404, "not_found");
      if (api[0] !== method) return json(res, 405, "method_not_allowed", { Allow: api[0] });
      return void (await api[1](req, res));
    }
    if (method !== "GET" && method !== "HEAD") return json(res, 405, "method_not_allowed", { Allow: "GET, HEAD" });
    const failed = await serveStatic(deps.staticDir, path, method === "HEAD", res, renderPalette);
    if (failed) json(res, failed, failed === 400 ? "bad_request" : "not_found");
  }

  const server = existing ?? createHttpServer(HTTP_SERVER_OPTIONS);
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    route(req, res).catch((err: unknown) => {
      audit.log("internal_error", { name: err instanceof Error ? err.name : "unknown" });
      if (!res.headersSent) json(res, 500, "internal");
      else res.destroy();
    });
  });
  server.maxHeadersCount = 50;

  function refuse(socket: Duplex, status: number, code: string, why: string): void {
    wsRefusedAudit("ws_refused", { status, why, code: why }); // [af2-edge-r rev5] each refusal reason has its own limiter code
    const body = JSON.stringify({ error: code });
    const headers = Object.entries({ ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), Connection: "close" })
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join("");
    socket.once("finish", () => socket.destroy()); // the peer may send bytes after the handshake or keep its side open: never pin the fd
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n${headers}\r\n${body}`);
  }

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const pre = preflight(req);
    if ("status" in pre) return refuse(socket, pre.status, pre.code, "request");
    if (pre.path !== "/ws" || req.method !== "GET") return refuse(socket, 404, "not_found", "path");
    if (!originAllowed(req)) return refuse(socket, 403, "forbidden", "origin");
    const id = sessionIdOf(req, COOKIE);
    if (id === undefined || !store.valid(id)) return refuse(socket, 401, "unauthorized", "no session");
    if (open >= limits.maxWsConnections) return refuse(socket, 503, "unavailable", "too many connections");
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      open++;
      const loginKey = keyOf(id);
      const fp = loginKey.slice(0, 8);
      audit.log("ws_open", { ip: ipOf(req) }, fp);
      let killConn: Connection | undefined;
      const send = (m: ServerMsg) => {
        if (ws.readyState !== ws.OPEN) return;
        if (m.t === "term.closed") killConn?.sidEnded(m.sid); // the server ended a stream: drop its input budget
        if (ws.bufferedAmount > limits.sendBufferMaxBytes) {
          killConn?.kill(1013, "overloaded"); // the client never reads: bound the memory (pane frames, list/tree pushes)
          return;
        }
        ws.send(JSON.stringify(m));
      };
      const connStreams = deps.streams.connection(fp, send, () => ws.bufferedAmount);
      const conn = runConnection(ws, {
        hub: deps.hub, lifecycle: deps.lifecycle, connStreams, audit, browserFp: fp, loginKey, limits, now, stopFailAudit,
        settings: deps.settings,
        usage: deps.usage,
        push: deps.push,
        views: deps.views,
        team: deps.team,
        ...(deps.models !== undefined ? { models: deps.models } : {}), // [lc90-t2] the models.list surface
        ...(deps.setup !== undefined ? { setup: deps.setup } : {}), // [w99197bf0-b4] the setup.* surface
        ...(deps.providers !== undefined ? { providers: deps.providers } : {}), // [lc130-p2a] the providers.* surface
        ...(deps.agents !== undefined ? { agents: deps.agents, agentsLimiter } : {}), // [w114e39fb-b8b] the agents.* surface
        origin: req.headers.origin ?? "", // originAllowed() above has checked it
        ...(deps.modelLink !== undefined ? { modelLink: deps.modelLink } : {}), // [lc90-t5b] the model switch surface
        ...(deps.members !== undefined ? { members: deps.members } : {}), // [lc94-p5a] the membership surface
        ...(deps.templates !== undefined ? { templates: deps.templates } : {}), // [lc94-p7w] the templates surface
        ...(deps.works !== undefined ? { works: deps.works } : {}), // [lc98-w4e] the work screens' surface
        workWritesLimiter,
        ideas: deps.ideas,
        ideasLimiter,
        activity: deps.activity,
        ...(deps.containers !== undefined ? { containers: deps.containers } : {}), // [T18] the containers.* surface
        ...(deps.conversation !== undefined ? { conversation: deps.conversation } : {}), // [lc44] the pane.conversation surface
        ...(deps.diag !== undefined ? { diag: deps.diag } : {}), // [lc49] the diag.get surface
        ...(deps.usageToday !== undefined ? { usageToday: deps.usageToday } : {}), // [lc50] the usage.today surface
        ...(deps.timeline !== undefined ? { timeline: deps.timeline } : {}), // [lc54] the timeline.get surface
        ...(deps.budget !== undefined ? { budget: deps.budget } : {}), // [lc55] the budget.get surface
        ...(deps.hideSessions !== undefined ? { hideSessions: deps.hideSessions } : {}),
        ...(deps.queue !== undefined ? { queue: deps.queue } : {}), // [lc59] the queue.get surface
        ...(deps.inputLog !== undefined ? { inputLog: deps.inputLog } : {}), // [lc58 N1] the input log
        prompts,
        settingsLimiter,
        templatesLimiter,
        tabRenames,
        stillValid: () => store.valid(id),
        send, // the ONE send path with the 32 MiB whole-connection buffer cap
      });
      killConn = conn;
      if (!connections.has(id)) connections.set(id, new Set());
      connections.get(id)!.add(conn);
      pushSenders.add(send); // [G2] the containers push rides the SAME single send path
      ws.on("close", () => {
        open--;
        connections.get(id)?.delete(conn);
        pushSenders.delete(send);
        if (connections.get(id)?.size === 0) connections.delete(id);
      });
    });
  });

  return Object.assign(server, {
    closeWebSockets() {
      for (const ws of wss.clients) ws.terminate();
    },
    uploadsInFlight(): number {
      return uploadsInFlight; // read-only, for the fixture and the tests
    },
  });
}
