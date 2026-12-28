// Shared HTTP primitives of the normal app server (http.ts) and the setup gate
// (setupgate.ts): the security headers, Host/URL/Origin checks and the bounded body
// reader moved verbatim out of http.ts. The existing http tests pin the behaviour.
import type { IncomingMessage } from "node:http";

// Controller-approved (xterm's DomRenderer needs inline styles; script-src is never relaxed)
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cache-Control": "no-store",
};
// A credential in a URL ends up in logs, history and Referer headers: refuse any parameter that looks like one.
export const AUTHISH_PARAM = /token|auth|pass|secret|key|session|cookie|jwt|bearer|credential/;
export const MAX_LOGIN_BODY = 4096;
export const HTTP_SERVER_OPTIONS = { maxHeaderSize: 8192, requestTimeout: 30_000, headersTimeout: 10_000, keepAliveTimeout: 5_000 };

export class BodyTooLarge extends Error {}

export function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        req.removeAllListeners("data");
        req.resume();
        reject(new BodyTooLarge());
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("close", () => reject(new Error("closed")));
  });
}

/** DNS-rebinding Host check, URL length/prefix and the secret-looking query refusal. */
export function checkRequest(req: IncomingMessage, hosts: ReadonlySet<string>, maxUrlLength: number): { status: number; code: string } | { path: string } {
  const host = req.headers.host?.toLowerCase();
  if (!host || !hosts.has(host)) return { status: 421, code: "misdirected" }; // DNS rebinding
  const url = req.url ?? "";
  if (url.length > maxUrlLength) return { status: 414, code: "uri_too_long" };
  if (!url.startsWith("/")) return { status: 400, code: "bad_request" };
  const q = url.indexOf("?");
  if (q >= 0) for (const key of new URLSearchParams(url.slice(q + 1)).keys()) if (AUTHISH_PARAM.test(key.toLowerCase())) return { status: 400, code: "bad_request" };
  return { path: q >= 0 ? url.slice(0, q) : url };
}

/** Exact Origin allow-list check (the browser controls the Origin value). */
export function isOriginAllowed(req: IncomingMessage, origins: ReadonlySet<string>): boolean {
  return typeof req.headers.origin === "string" && origins.has(req.headers.origin);
}
