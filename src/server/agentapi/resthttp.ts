// w114e39fb-b7: small HTTP helpers for the REST handler and the listener: RFC 9457 problem answers
// (design 5.4), correlation ids, raw header access and header rules. Split from rest.ts to keep it small.
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  ALLOW_HEADER, CACHE_CONTROL_HEADER, CORRELATION_HEADER, JSON_POINTER_RE, MEDIA_JSON, MEDIA_PROBLEM_JSON,
  PROBLEM_HEADERS, PROBLEM_STATUS, RETRY_AFTER_HEADER, VALIDATION_ERROR_CODES, WWW_AUTHENTICATE_HEADER,
  type AgentValidationError, type ProblemCode,
} from "../../shared/agentapi.ts";

export const PROBLEM_DOCS_BASE = "https://github.com/avpnusr/herdr-relay/blob/main/docs/wiki/Agent-API.md";
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PROBLEM_TEXT: Readonly<Record<ProblemCode, { title: string; detail: string }>> = {
  "bad-request": { title: "Bad request", detail: "The request is malformed or a value is outside the contract." },
  "idempotency-key-required": { title: "Idempotency-Key required", detail: "A submission must carry an Idempotency-Key header." },
  "invalid-credential": { title: "Invalid credential", detail: "The Authorization header is missing or the credential is not valid." },
  "origin-not-allowed": { title: "Origin not allowed", detail: "The API refuses requests that carry an Origin header." },
  "secure-transport-required": { title: "Secure transport required", detail: "The request did not arrive over the allowed transport for this API." },
  "insufficient-scope": { title: "Insufficient scope", detail: "The credential is not granted the scope this action needs." },
  "not-found": { title: "Not found", detail: "The requested object does not exist or is not available to this credential." },
  "method-not-allowed": { title: "Method not allowed", detail: "The HTTP method is not allowed for this path." },
  "idempotency-conflict": { title: "Idempotency conflict", detail: "The Idempotency-Key was already used with different content." },
  "session-not-ready": { title: "Session not ready", detail: "The granted session cannot accept an assignment right now." },
  "already-finished": { title: "Already finished", detail: "The request is already in another terminal state." },
  "idempotency-key-expired": { title: "Idempotency key expired", detail: "The request was closed and its idempotency key has expired." },
  "result-unavailable": { title: "Result unavailable", detail: "The released result is missing or damaged." },
  "length-required": { title: "Length required", detail: "A POST body must declare its Content-Length." },
  "too-large": { title: "Too large", detail: "The request body is larger than the allowed maximum." },
  "unsupported-media-type": { title: "Unsupported media type", detail: "A POST body must use application/json." },
  "misdirected": { title: "Misdirected request", detail: "The Host header does not name this Relay." },
  "invalid-content": { title: "Invalid content", detail: "The submitted content failed validation." },
  "rate-limited": { title: "Rate limited", detail: "A request rate or concurrency limit was reached; retry after the indicated delay." },
  "backlog-full": { title: "Backlog full", detail: "The request store is full; retry after the indicated delay." },
  "internal": { title: "Internal error", detail: "Relay could not complete the request." },
  "busy": { title: "Busy", detail: "Relay cannot answer this request safely right now; retry after the indicated delay." },
};
const DEFAULT_RETRY: Partial<Record<ProblemCode, number>> = { "rate-limited": 60, "backlog-full": 60, busy: 30 };
const VALIDATION_CODE_SET: ReadonlySet<string> = new Set(VALIDATION_ERROR_CODES);

export interface ProblemOptions {
  readonly errors?: readonly AgentValidationError[];
  readonly retryAfterSeconds?: number;
  readonly allow?: string;
  readonly docsBase?: string;
}

export const safeCorrelation = (make?: () => string): string => {
  let v: string | undefined;
  try { v = make?.() ?? randomUUID(); } catch { v = undefined; }
  return typeof v === "string" && UUID_RE.test(v) ? v : randomUUID();
};

export function writeProblem(res: ServerResponse, code: ProblemCode, correlationId: string, o: ProblemOptions = {}): void {
  const status = PROBLEM_STATUS[code];
  const errors = (o.errors ?? []).filter((e): e is AgentValidationError =>
    e !== null && typeof e === "object" && typeof e.pointer === "string" && e.pointer.length <= 256
    && JSON_POINTER_RE.test(e.pointer) && typeof e.code === "string" && VALIDATION_CODE_SET.has(e.code)).slice(0, 10);
  const body: Record<string, unknown> = {
    type: `${o.docsBase ?? PROBLEM_DOCS_BASE}#${code}`,
    title: PROBLEM_TEXT[code].title,
    status,
    detail: PROBLEM_TEXT[code].detail,
    instance: `urn:uuid:${correlationId}`,
    code,
  };
  if (errors.length > 0) body.errors = errors;
  const text = JSON.stringify(body);
  const headers: Record<string, string | number> = {
    "Content-Type": MEDIA_PROBLEM_JSON,
    "Content-Length": Buffer.byteLength(text),
    [CACHE_CONTROL_HEADER]: "no-store",
    [CORRELATION_HEADER]: correlationId,
  };
  if (code === "invalid-credential") headers[WWW_AUTHENTICATE_HEADER] = "Bearer";
  if (code === "method-not-allowed") headers[ALLOW_HEADER] = o.allow !== undefined && o.allow !== "" ? o.allow : "GET";
  if (PROBLEM_HEADERS[code].includes(RETRY_AFTER_HEADER)) {
    const raw = o.retryAfterSeconds;
    const n = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : (DEFAULT_RETRY[code] ?? 1);
    headers[RETRY_AFTER_HEADER] = String(n);
  }
  res.writeHead(status, headers);
  res.end(text);
}

export function isLoopbackAddress(addr: unknown): boolean {
  if (typeof addr !== "string") return false;
  const a = addr.toLowerCase().replace(/^::ffff:/, "");
  return a === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}
export function peerKind(addr: unknown): "loopback" | "proxy" {
  return isLoopbackAddress(addr) ? "loopback" : "proxy";
}
export function rawHeaderValues(req: IncomingMessage, lowerName: string): string[] {
  const out: string[] = [];
  const raw = req.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i]!.toLowerCase() === lowerName) out.push(raw[i + 1]!);
  }
  return out;
}
export function hasAnyForwardedHeader(req: IncomingMessage): boolean {
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!.toLowerCase();
    if (name === "forwarded" || name === "via" || name.startsWith("x-forwarded-")) return true;
  }
  return false;
}
export function xForwardedProtoHttpsOnce(req: IncomingMessage): boolean {
  const values = rawHeaderValues(req, "x-forwarded-proto");
  return values.length === 1 && values[0] === "https";
}
export const isJsonContentType = (value: string): boolean => {
  const parts = value.split(";").map((p) => p.trim().toLowerCase());
  if (parts[0] !== MEDIA_JSON) return false;
  return parts.length === 1 || (parts.length === 2 && (parts[1] === "charset=utf-8" || parts[1] === 'charset="utf-8"'));
};
