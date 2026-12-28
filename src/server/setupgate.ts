// w99197bf0-b2: the setup gate. Runs when there is no login token yet but setup.code
// exists. The gate holds ONE listening socket, always bound to 127.0.0.1 (S3); main.ts
// attaches the full app's handlers onto this same server after confirm or when
// token.hash appears (S1). Routes: static files, GET /api/setup, POST /api/setup/claim,
// POST /api/setup/confirm; every other /api and /ws answer 404. Claim issues a token in
// memory only; confirm writes token.hash create-only, deletes setup.code and ends the
// gate. Never logs the code or a token.
import { createServer as createHttpServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { createToken } from "./auth.ts";
import { createCodeAuditLimiter } from "./lifecycle.ts";
import { serveStatic } from "./static.ts";
import { BodyTooLarge, HTTP_SERVER_OPTIONS, MAX_LOGIN_BODY, SECURITY_HEADERS, checkRequest, isOriginAllowed, readBody } from "./httpcommon.ts";
import { readSetupCode, removeSetupCode, verifySetupCode } from "./setupcode.ts";
import { parseSetupClaimReq, parseSetupConfirmReq } from "../shared/setup.ts";
import type { Audit } from "./audit.ts";

/** Retained for old callers; the gate has NO request limiter (no lock-out): a 100-bit code,
 *  sha256 and a 4 KiB body need none, and the failed audit line is rate-limited instead. */
export interface GateLimits { loginMax?: number; globalLoginMax?: number; loginWindowMs?: number; maxUrlLength?: number }

export interface GateDeps {
  authDir: string;
  staticDir: string;
  allowedHosts: readonly string[];
  allowedOrigins: readonly string[];
  port: number;
  audit: Audit;
  now?: () => number;
  limits?: GateLimits;
  /** how often token.hash is checked for appearing; default 200 ms (tests inject a value). */
  pollMs?: number;
}

export type GateEnd = "confirmed" | "token";

export interface SetupGate {
  server: Server;
  port: number;
  ended: Promise<GateEnd>;
  /** Removes the gate's request/upgrade listeners so the app's handlers alone serve the socket. */
  detach(): void;
  close(): void;
}

const GATE_POLL_MS = 200;

export async function startSetupGate(deps: GateDeps): Promise<SetupGate> {
  const now = deps.now ?? Date.now;
  const audit = deps.audit;
  const hosts = new Set(deps.allowedHosts.map((h) => h.toLowerCase()));
  const origins = new Set(deps.allowedOrigins);
  const maxUrlLength = deps.limits?.maxUrlLength ?? 2048;
  const rateAudit = createCodeAuditLimiter(audit, now); // 1/s for failed lines: a flood never floods the journal
  const tokenPath = join(deps.authDir, "token.hash");
  const pollMs = deps.pollMs ?? GATE_POLL_MS;

  let phase: "gate" | "starting" | "done" = "gate";
  let lastToken: string | undefined;
  let poll: NodeJS.Timeout | undefined;
  let resolveEnded!: (how: GateEnd) => void;
  const ended = new Promise<GateEnd>((resolve) => { resolveEnded = resolve; });

  const finish = (how: GateEnd): void => {
    if (phase !== "gate") return;
    phase = "starting";
    if (poll !== undefined) { clearInterval(poll); poll = undefined; }
    resolveEnded(how);
  };

  const json = (res: ServerResponse, status: number, body: object | string, extra: Record<string, string | number> = {}): void => {
    const text = typeof body === "string" ? JSON.stringify({ error: body }) : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), ...extra });
    res.end(text);
  };
  const ipOf = (req: IncomingMessage): string => (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
  const expiredNow = (): boolean => {
    const s = readSetupCode(deps.authDir, now());
    return s.state !== "ok" || s.expired;
  };
  const failed = (ip: string): void => { rateAudit("setup_claim_failed", { ip, code: "bad" }); };

  async function readGateBody(req: IncomingMessage, res: ServerResponse): Promise<string | undefined> {
    if (!/^application\/json\s*(;.*)?$/i.test(req.headers["content-type"] ?? "")) {
      json(res, 415, "unsupported_media_type");
      return undefined;
    }
    if (Number(req.headers["content-length"]) > MAX_LOGIN_BODY) {
      json(res, 413, "payload_too_large", { Connection: "close" });
      return undefined;
    }
    try {
      return (await readBody(req, MAX_LOGIN_BODY)).toString("utf8");
    } catch (err) {
      if (err instanceof BodyTooLarge) { json(res, 413, "payload_too_large", { Connection: "close" }); return undefined; }
      if (err instanceof Error && err.message === "closed") return undefined; // client aborted: a non-event
      json(res, 400, "bad_request");
      return undefined;
    }
  }

  async function claim(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const text = await readGateBody(req, res);
    if (text === undefined) return;
    const ip = ipOf(req);
    const body = parseSetupClaimReq(text);
    if (body === undefined) { failed(ip); json(res, 400, "bad_request"); return; }
    const st = readSetupCode(deps.authDir, now());
    if (st.state !== "ok" || verifySetupCode(st.record, body.code, now()) !== "ok") {
      failed(ip);
      json(res, 401, "unauthorized");
      return;
    }
    lastToken = randomBytes(32).toString("base64url"); // in memory only; a new claim replaces the old one
    audit.log("setup_claimed", { ip });
    json(res, 200, { token: lastToken });
  }

  async function confirm(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const text = await readGateBody(req, res);
    if (text === undefined) return;
    const ip = ipOf(req);
    const body = parseSetupConfirmReq(text);
    if (body === undefined) { failed(ip); json(res, 400, "bad_request"); return; }
    if (existsSync(tokenPath)) {
      // [P2-10] a token already exists: no second confirm; clean the stale code and end
      try { removeSetupCode(deps.authDir); } catch { /* the token protects the app */ }
      json(res, 409, "token_exists");
      finish("token");
      return;
    }
    const st = readSetupCode(deps.authDir, now());
    if (st.state !== "ok" || verifySetupCode(st.record, body.code, now()) !== "ok") {
      failed(ip);
      json(res, 401, "unauthorized");
      return;
    }
    if (lastToken === undefined) { failed(ip); json(res, 401, "unauthorized"); return; }
    const got = Buffer.from(body.token, "utf8");
    const want = Buffer.from(lastToken, "utf8");
    if (got.length !== want.length || !timingSafeEqual(got, want)) {
      failed(ip);
      json(res, 401, "unauthorized");
      return;
    }
    let created = false;
    try { created = createToken(deps.authDir, body.token); } catch { json(res, 500, "internal"); return; }
    if (!created) {
      try { removeSetupCode(deps.authDir); } catch { /* the token protects the app */ }
      json(res, 409, "token_exists");
      finish("token");
      return;
    }
    lastToken = undefined;
    try { removeSetupCode(deps.authDir); } catch { /* the token is already live */ }
    audit.log("setup_done", { ip });
    json(res, 200, { ok: true });
    finish("confirmed");
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (phase !== "gate") return json(res, 503, "starting", { "Retry-After": "1" });
    const pre = checkRequest(req, hosts, maxUrlLength);
    if ("status" in pre) return json(res, pre.status, pre.code);
    const { path } = pre;
    const method = req.method ?? "";
    // CSRF: every non-GET/HEAD request needs an exact allowed Origin
    if (method !== "GET" && method !== "HEAD" && !isOriginAllowed(req, origins)) return json(res, 403, "forbidden", { Connection: "close" });
    if (path === "/ws") return json(res, 404, "not_found");
    if (path === "/api/setup") {
      if (method !== "GET") return json(res, 405, "method_not_allowed", { Allow: "GET" });
      return json(res, 200, { mode: "gate", expired: expiredNow() });
    }
    if (path === "/api/setup/claim") {
      if (method !== "POST") return json(res, 405, "method_not_allowed", { Allow: "POST" });
      return await claim(req, res);
    }
    if (path === "/api/setup/confirm") {
      if (method !== "POST") return json(res, 405, "method_not_allowed", { Allow: "POST" });
      return await confirm(req, res);
    }
    if (path.startsWith("/api/")) return json(res, 404, "not_found");
    if (method !== "GET" && method !== "HEAD") return json(res, 405, "method_not_allowed", { Allow: "GET, HEAD" });
    const failedStatus = await serveStatic(deps.staticDir, path, method === "HEAD", res);
    if (failedStatus) json(res, failedStatus, failedStatus === 400 ? "bad_request" : "not_found");
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    handle(req, res).catch((err: unknown) => {
      audit.log("internal_error", { name: err instanceof Error ? err.name : "unknown" });
      if (!res.headersSent) json(res, 500, "internal");
      else res.destroy();
    });
  };

  const refuseUpgrade = (socket: Duplex, status: number, code: string): void => {
    const body = JSON.stringify({ error: code });
    const headers = Object.entries({ ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), Connection: "close" })
      .map(([k, v]) => `${k}: ${v}\r\n`).join("");
    socket.once("finish", () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n${headers}\r\n${body}`);
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex): void => {
    socket.on("error", () => {});
    if (phase !== "gate") return refuseUpgrade(socket, 503, "starting");
    const pre = checkRequest(req, hosts, maxUrlLength);
    if ("status" in pre) return refuseUpgrade(socket, pre.status, pre.code);
    return refuseUpgrade(socket, 404, "not_found"); // the gate never upgrades: /ws is 404
  };

  const server = createHttpServer(HTTP_SERVER_OPTIONS);
  server.maxHeadersCount = 50;
  server.on("request", onRequest);
  server.on("upgrade", onUpgrade);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => reject(new Error(`cannot listen on 127.0.0.1:${deps.port}: ${err.code ?? "error"}`));
    server.once("error", onError);
    server.listen(deps.port, "127.0.0.1", () => { server.off("error", onError); resolve(); });
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : deps.port;
  poll = setInterval(() => {
    if (phase !== "gate" || !existsSync(tokenPath)) return;
    try { removeSetupCode(deps.authDir); } catch { /* the token protects the app */ }
    finish("token");
  }, pollMs);
  poll.unref?.();
  const detach = (): void => {
    server.off("request", onRequest);
    server.off("upgrade", onUpgrade);
    if (poll !== undefined) { clearInterval(poll); poll = undefined; }
  };
  const close = (): void => {
    phase = "done";
    detach();
    try { server.close(); } catch { /* already closed */ }
    try { server.closeAllConnections?.(); } catch { /* already closed */ }
  };
  return { server, port, ended, detach, close };
}
