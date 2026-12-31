// w114e39fb-b7: REST v1 handler over the agent service (design 5.1-5.5, 7, 8.1; A1, A4, A30, A32, A33).
// One handler: method/path -> Origin -> Bearer + callerActive -> limits -> bounded JSON body -> service.
// Every answer is no-store and carries a Relay correlation id; errors are RFC 9457 problems, never echoing input.
import type { IncomingMessage, ServerResponse } from "node:http";
import { disposition } from "../artifacthttp.ts";
import {
  AGENT_API_ROUTES, ASSIGNMENT_REQUEST_SCHEMA, CACHE_CONTROL_HEADER,
  CANCEL_REQUEST_SCHEMA, CORRELATION_HEADER, DELIVERABLE_MEDIA_TYPES, IDEMPOTENCY_REPLAYED_HEADER, LOCATION_HEADER, MEDIA_JSON,
  PROBLEM_STATUS, REQUEST_BODY_TIMEOUT_MS, REQUEST_ID_RE, RETRY_AFTER_HEADER,
  SESSIONS_QUERY_SCHEMA, checkAssignmentText, normalizeAssignmentRequest, validateValue,
  type AgentRoute, type AgentSuccessSpec, type AgentValidationError, type ProblemCode,
} from "../../shared/agentapi.ts";
import { createLimits, type Limits } from "./limits.ts";
import { callerActive } from "./policy.ts";
import type { AgentCaller, AgentService } from "./service.ts";
import type { AgentAuditInput, AgentStore } from "./store.ts";
import { parseToken, verifyToken } from "./tokens.ts";
import {
  PROBLEM_DOCS_BASE, UUID_RE, isJsonContentType, peerKind, rawHeaderValues, safeCorrelation, writeProblem,
  type ProblemOptions,
} from "./resthttp.ts";

const INTEGRATION_RE = /^int_[A-Za-z0-9_-]{22}$/;
/** A37: the short all-clients limits (bodies read at once). */
const SHORT_LIMIT_RETRY_SECONDS = 60;
/** An answer with a file is ended after this long, read or not: it sits in memory until then. */
const DOWNLOAD_SEND_TIMEOUT_MS = 120_000;
/** A verified caller's refused body up to this size is read and thrown away, so the answer is not lost. */
const REFUSED_BODY_KEPT_MAX = 1 << 20;

export interface RestDownloadInput {
  readonly caller: AgentCaller;
  readonly requestId: string;
  readonly artifactId: string;
  readonly correlationId: string;
  readonly now: number;
}
export type RestDownloadAnswer =
  | { readonly ok: true; readonly data: Buffer; readonly mediaType: string; readonly fileName: string }
  | { readonly ok: false; readonly code: ProblemCode; readonly retryAfterSeconds?: number };
/** B9: check access again after reading the file, as the last step without `await`; this handler does not. */
export type RestDownload = (input: RestDownloadInput) => RestDownloadAnswer | Promise<RestDownloadAnswer>;

export interface RestDeps {
  readonly service: AgentService;
  readonly store: AgentStore;
  readonly now: () => number;
  /** Current login fingerprint (64 hex) of the logged-in browser; undefined while paused. */
  readonly loginFp: () => string | undefined;
  /** B9 supplies the released-file download; absent makes the route 404. */
  readonly download?: RestDownload;
  /** The process's one set of limits, which `/mcp` counts on too; absent = its own. */
  readonly limits?: Limits;
  readonly newCorrelation?: () => string;
  readonly problemDocsBase?: string;
  /** Test seam; default REQUEST_BODY_TIMEOUT_MS (10 s). */
  readonly bodyTimeoutMs?: number;
  /** Test seam; default 2 minutes. */
  readonly downloadTimeoutMs?: number;
}

interface CompiledRoute { readonly route: AgentRoute; readonly re: RegExp; readonly names: string[] }
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const COMPILED: readonly CompiledRoute[] = AGENT_API_ROUTES.map((route) => {
  const names: string[] = [];
  const pattern = route.path.split(/(\{[a-zA-Z0-9_]+\})/).map((part) => {
    const m = /^\{([a-zA-Z0-9_]+)\}$/.exec(part);
    if (m === null) return escapeRe(part);
    names.push(m[1]!);
    return "([^/]+)";
  }).join("");
  return { route, re: new RegExp(`^${pattern}$`, "u"), names };
});

function routeFor(method: string, path: string): { route: AgentRoute; params: Record<string, string> } | { allow: string } | undefined {
  const hits: { route: AgentRoute; params: Record<string, string> }[] = [];
  for (const c of COMPILED) {
    const m = c.re.exec(path);
    if (m === null) continue;
    const params: Record<string, string> = {};
    c.names.forEach((name, i) => { params[name] = m[i + 1]!; });
    hits.push({ route: c.route, params });
  }
  if (hits.length === 0) return undefined;
  const exact = hits.find((h) => h.route.method === method);
  if (exact !== undefined) return exact;
  const allow = [...new Set(hits.map((h) => h.route.method))].sort().join(", ");
  return { allow };
}

class BodyFailure extends Error {
  readonly problem: ProblemCode;
  constructor(problem: ProblemCode) { super(problem); this.problem = problem; }
}
function readLimitedBody(req: IncomingMessage, declared: number, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      req.off("close", onClose);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new BodyFailure("busy"))), timeoutMs);
    timer.unref?.();
    const onData = (c: Buffer): void => {
      size += c.length;
      if (size > maxBytes || size > declared) { finish(() => reject(new BodyFailure("too-large"))); return; }
      chunks.push(c);
    };
    const onEnd = (): void => finish(() => {
      if (size !== declared) reject(new BodyFailure("bad-request"));
      else resolve(Buffer.concat(chunks));
    });
    const onError = (): void => finish(() => reject(new BodyFailure("bad-request")));
    const onAborted = (): void => finish(() => reject(new BodyFailure("bad-request")));
    const onClose = (): void => { if (!done) finish(() => reject(new BodyFailure("bad-request"))); };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    req.on("close", onClose);
  });
}

function validateQuery(route: AgentRoute, queryRaw: string | undefined): { ok: true; limit?: number; cursor?: string } | { ok: false; errors: AgentValidationError[] } {
  if (route.querySchema === undefined) {
    if (queryRaw !== undefined && queryRaw !== "") return { ok: false, errors: [{ pointer: "", code: "unexpected_field" }] };
    return { ok: true };
  }
  if (queryRaw === undefined || queryRaw === "") return { ok: true };
  const obj: Record<string, unknown> = {};
  const errors: AgentValidationError[] = [];
  let unknown = false;
  let dup = false;
  for (const [k, value] of new URLSearchParams(queryRaw)) {
    if (k !== "limit" && k !== "cursor") { unknown = true; continue; }
    if (Object.hasOwn(obj, k)) { dup = true; continue; }
    if (k === "limit") obj.limit = /^(?:0|[1-9]\d{0,8})$/.test(value) ? Number(value) : value;
    else obj.cursor = value;
  }
  if (unknown || dup) errors.push({ pointer: "", code: "unexpected_field" });
  for (const e of validateValue(SESSIONS_QUERY_SCHEMA, obj)) if (errors.length < 10) errors.push(e);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, ...(obj.limit !== undefined ? { limit: obj.limit as number } : {}), ...(obj.cursor !== undefined ? { cursor: obj.cursor as string } : {}) };
}

function validatePathParams(route: AgentRoute, params: Record<string, string>): boolean {
  for (const p of route.pathParams) {
    const v = params[p.name];
    if (typeof v !== "string" || validateValue(p.schema, v, 1).length > 0) return false;
  }
  return true;
}

/** One handler over the injected service, store and clock. `Origin` first, then Bearer only. */
export function createRestHandler(d: RestDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const docsBase = d.problemDocsBase ?? PROBLEM_DOCS_BASE;
  const timeoutMs = d.bodyTimeoutMs ?? REQUEST_BODY_TIMEOUT_MS;
  const limits = d.limits ?? createLimits();
  let lastFlush = -Infinity;

  const auditAuthDenied = (integration: string | undefined, action: string, peer: "loopback" | "proxy", now: number, corr: string): void => {
    if (!limits.mayDeny(integration, now)) return;
    const fields: Record<string, string> = { action, reason: "invalid", via: "rest", peer };
    if (integration !== undefined && INTEGRATION_RE.test(integration)) fields.integration = integration;
    const input: AgentAuditInput = { at: now, event: "auth_denied", correlationId: corr, fields };
    try { d.store.appendAudit(input, now); } catch { /* audit never breaks an answer */ }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const corr = safeCorrelation(d.newCorrelation);
    const method = typeof req.method === "string" ? req.method : "";
    let bodyRead = false;
    let keepOpen = false;
    const fail = (code: ProblemCode, o: Omit<ProblemOptions, "docsBase"> = {}, correlationId = corr): void => {
      if (method === "POST" && !bodyRead && !keepOpen) res.setHeader("Connection", "close");
      writeProblem(res, code, correlationId, { ...o, docsBase });
    };

    let now: number;
    try {
      const t = d.now();
      if (!Number.isSafeInteger(t) || t < 0) throw new Error("clock");
      now = t;
    } catch { fail("internal"); return; }
    const rawUrl = typeof req.url === "string" ? req.url : "";
    if (!rawUrl.startsWith("/") || rawUrl.includes("#")) { fail("bad-request"); return; }
    const qi = rawUrl.indexOf("?");
    const path = qi < 0 ? rawUrl : rawUrl.slice(0, qi);
    const queryRaw = qi < 0 ? undefined : rawUrl.slice(qi + 1);
    const hit = routeFor(method, path);
    if (hit === undefined) { fail("not-found"); return; }
    if ("allow" in hit) { fail("method-not-allowed", { allow: hit.allow }); return; }
    const { route, params } = hit;
    if (rawHeaderValues(req, "origin").length > 0) { fail("origin-not-allowed"); return; }

    // A damaged or missing store knows no token: that is not the caller's fault.
    let offReason: unknown;
    try { offReason = d.store.offReason(); } catch { offReason = "unreadable"; }
    if (offReason !== undefined) { fail("busy"); return; }

    const authVals = rawHeaderValues(req, "authorization");
    let token: string | undefined;
    if (authVals.length === 1) {
      const m = /^Bearer ([^\s]+)$/.exec(authVals[0]!);
      if (m !== null) token = m[1];
    }
    const parsedToken = token === undefined ? undefined : parseToken(token);
    let found: ReturnType<AgentStore["credential"]> | undefined;
    try { found = parsedToken === undefined ? undefined : d.store.credential(parsedToken.lookup); } catch { found = undefined; }
    let tokenOk = false;
    try { tokenOk = verifyToken(token, found?.credential, now); } catch { tokenOk = false; }
    const peer = peerKind(req.socket?.remoteAddress);
    if (!tokenOk || found === undefined) {
      auditAuthDenied(found?.integration.id, route.operationId, peer, now, corr);
      fail("invalid-credential");
      return;
    }
    const caller: AgentCaller = {
      kind: "client", integration: found.integration.id, credential: found.credential.lookup, via: "rest",
    };
    let loginFp: string | undefined;
    try { loginFp = d.loginFp(); } catch { loginFp = undefined; }
    let active = false;
    try { active = callerActive(d.store, caller, loginFp, now); } catch { active = false; }
    if (!active) {
      auditAuthDenied(found.integration.id, route.operationId, peer, now, corr);
      fail("invalid-credential");
      return;
    }
    try { d.store.recordUse(caller.credential, peer, now); } catch { /* last use is best effort */ }
    // Only now, with the token verified: keep the connection so that a refusal can be read.
    const lengths = rawHeaderValues(req, "content-length");
    keepOpen = rawHeaderValues(req, "transfer-encoding").length === 0 && lengths.length === 1
      && /^\d{1,7}$/.test(lengths[0]!) && Number(lengths[0]!) <= REFUSED_BODY_KEPT_MAX;

    const retry = limits.take(caller.integration, now);
    if (retry !== undefined) { fail("rate-limited", { retryAfterSeconds: retry }); return; }
    const release = limits.enter(caller.integration);
    if (typeof release === "number") { fail("rate-limited", { retryAfterSeconds: release }); return; }
    let releaseLater = false;
    try {
      if (!validatePathParams(route, params)) { fail("not-found"); return; }
      const query = validateQuery(route, queryRaw);
      if (!query.ok) { fail("bad-request", { errors: query.errors }); return; }
      let idempotencyKey: string | undefined;
      for (const h of route.requiredHeaders) {
        if (h.name.toLowerCase() !== "idempotency-key") continue;
        const vals = rawHeaderValues(req, "idempotency-key");
        if (vals.length === 0 || (vals.length === 1 && vals[0] === "")) { fail("idempotency-key-required"); return; }
        if (vals.length !== 1 || validateValue(h.schema, vals[0]!, 1).length > 0) { fail("bad-request"); return; }
        idempotencyKey = vals[0]!;
      }

      let parsedBody: unknown;
      const cls = rawHeaderValues(req, "content-length");
      const tes = rawHeaderValues(req, "transfer-encoding");
      if (route.body?.allowEmpty === true && tes.length === 0 && (cls.length === 0 || (cls.length === 1 && cls[0] === "0"))) {
        parsedBody = {}; // no body: nothing to declare a type or length for
        bodyRead = true;
      } else if (route.body !== undefined) {
        const cts = rawHeaderValues(req, "content-type");
        if (cts.length !== 1 || !isJsonContentType(cts[0]!)) { fail("unsupported-media-type"); return; }
        if (tes.length > 0 || cls.length !== 1 || !/^(?:0|[1-9]\d{0,8})$/.test(cls[0]!)) { fail("length-required"); return; }
        const declared = Number(cls[0]!);
        if (!Number.isSafeInteger(declared) || declared > route.body.maxBytes) { fail("too-large"); return; }
        const reading = limits.readBody();
        if (reading === undefined) {
          fail("rate-limited", { retryAfterSeconds: SHORT_LIMIT_RETRY_SECONDS });
          return;
        }
        keepOpen = false; // a body that failed part way is not waited for
        let buf: Buffer;
        try { buf = await readLimitedBody(req, declared, route.body.maxBytes, timeoutMs); bodyRead = true; }
        catch (e) {
          const code = e instanceof BodyFailure ? e.problem : "bad-request";
          fail(code);
          return;
        } finally { reading(); }
        // fatal: broken UTF-8 is refused, never turned into other text
        try { parsedBody = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf)); }
        catch { fail("bad-request"); return; }
        if (route.operationId === "cancelRequest") {
          const errs = validateValue(CANCEL_REQUEST_SCHEMA, parsedBody);
          if (errs.length > 0) { fail("invalid-content", { errors: errs }); return; }
        } else {
          const normalized = normalizeAssignmentRequest(parsedBody);
          const schemaErrs = validateValue(ASSIGNMENT_REQUEST_SCHEMA, normalized);
          if (schemaErrs.length > 0) { fail("invalid-content", { errors: schemaErrs }); return; }
          const checked = checkAssignmentText(normalized);
          if (!checked.ok) { fail("invalid-content", { errors: checked.errors }); return; }
          parsedBody = normalized;
        }
      }

      if (route.operationId === "downloadDeliverable") {
        if (d.download === undefined) { fail("not-found"); return; }
        const sending = limits.download(caller.integration);
        if (typeof sending === "number") { fail("rate-limited", { retryAfterSeconds: sending }); return; }
        // The places are held until the answer has left Relay (or the socket is gone), not until it is loaded.
        releaseLater = true;
        const socket = req.socket;
        const tooSlow = setTimeout(() => socket.destroy(), d.downloadTimeoutMs ?? DOWNLOAD_SEND_TIMEOUT_MS);
        tooSlow.unref?.();
        const free = (): void => {
          clearTimeout(tooSlow);
          sending();
          release();
        };
        let answer: RestDownloadAnswer;
        try {
          answer = await d.download({ caller, requestId: params.id!, artifactId: params.artifactId!, correlationId: corr, now });
        } catch { fail("internal"); return; }
        finally {
          // `close` of the response also fires for a queued (pipelined) one when the socket dies.
          if (socket.destroyed) free(); else res.once("close", free);
        }
        if (answer === null || typeof answer !== "object") { fail("internal"); return; }
        if (!answer.ok) {
          const code = typeof answer.code === "string" && Object.hasOwn(PROBLEM_STATUS, answer.code) ? answer.code : "internal";
          fail(code, answer.retryAfterSeconds !== undefined ? { retryAfterSeconds: answer.retryAfterSeconds } : {});
          return;
        }
        if (!Buffer.isBuffer(answer.data) || typeof answer.mediaType !== "string"
          || !(DELIVERABLE_MEDIA_TYPES as readonly string[]).includes(answer.mediaType)
          || typeof answer.fileName !== "string") { fail("internal"); return; }
        res.writeHead(200, {
          "Content-Type": answer.mediaType,
          "Content-Length": answer.data.length,
          "Content-Disposition": disposition("attachment", answer.fileName),
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          [CACHE_CONTROL_HEADER]: "no-store",
          [CORRELATION_HEADER]: corr,
        });
        res.end(answer.data);
        return;
      }

      let result: Awaited<ReturnType<AgentService["getRequest"]>> | Awaited<ReturnType<AgentService["listSessions"]>> | Awaited<ReturnType<AgentService["submit"]>> | Awaited<ReturnType<AgentService["cancel"]>>;
      try {
        if (route.operationId === "listSessions") result = await d.service.listSessions(caller, query.limit, query.cursor);
        else if (route.operationId === "createAssignment") result = await d.service.submit(caller, params.id!, idempotencyKey!, parsedBody);
        else if (route.operationId === "getRequest") result = await d.service.getRequest(caller, params.id!);
        else if (route.operationId === "cancelRequest") result = await d.service.cancel(caller, params.id!);
        else { fail("internal"); return; }
      } catch { fail("internal"); return; }
      const resCorr = typeof result.correlationId === "string" && UUID_RE.test(result.correlationId) ? result.correlationId : corr;
      if (!result.ok) {
        const code = typeof result.code === "string" && Object.hasOwn(PROBLEM_STATUS, result.code) ? result.code : "internal";
        fail(code, {
          ...(result.errors !== undefined ? { errors: result.errors } : {}),
          ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
        }, resCorr);
        return;
      }
      const spec: AgentSuccessSpec | undefined = route.success.find((s) => s.status === result.status);
      if (spec === undefined) { fail("internal", {}, resCorr); return; }
      let text: string;
      try { text = JSON.stringify(result.value); } catch { fail("internal", {}, resCorr); return; }
      if (typeof text !== "string") { fail("internal", {}, resCorr); return; }
      const headers: Record<string, string | number> = {
        "Content-Type": MEDIA_JSON,
        "Content-Length": Buffer.byteLength(text),
        [CACHE_CONTROL_HEADER]: "no-store",
        [CORRELATION_HEADER]: resCorr,
      };
      if (result.status === 202) {
        const poll = (result.value as { pollAfterSeconds?: unknown } | null)?.pollAfterSeconds;
        if (typeof poll === "number" && Number.isSafeInteger(poll) && poll >= 0) headers[RETRY_AFTER_HEADER] = String(poll);
      }
      if (route.operationId === "createAssignment") {
        const value = result.value as { id?: unknown; statusUrl?: unknown } | null;
        const location = value !== null && typeof value === "object" && typeof value.id === "string" && REQUEST_ID_RE.test(value.id)
          ? `/api/v1/requests/${value.id}` : undefined;
        if (location === undefined) { fail("internal", {}, resCorr); return; }
        headers[LOCATION_HEADER] = location;
        if ("replayed" in result && result.replayed === true) headers[IDEMPOTENCY_REPLAYED_HEADER] = "true";
      }
      res.writeHead(result.status, headers);
      res.end(text);
    } finally {
      if (!releaseLater) release();
    }
  };

  return (req, res) => {
    void handle(req, res).catch(() => {
      try {
        if (!res.headersSent) writeProblem(res, "internal", safeCorrelation(d.newCorrelation), { docsBase });
        else res.destroy();
      } catch { /* socket gone */ }
    }).finally(() => {
      // at most one attempt a second: a slow or full disk must not be written for every request
      try {
        const now = d.now();
        if (d.store.unsaved() && Math.abs(now - lastFlush) >= 1_000) { lastFlush = now; d.store.flush(); }
      } catch { /* owed write stays pending */ }
    });
  };
}
