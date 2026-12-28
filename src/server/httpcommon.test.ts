// w99197bf0-b2: the HTTP primitives shared by the normal server and the setup gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { AUTHISH_PARAM, BodyTooLarge, HTTP_SERVER_OPTIONS, SECURITY_HEADERS, checkRequest, isOriginAllowed, readBody } from "./httpcommon.ts";

const req = (o: { host?: string; url?: string; origin?: string }): IncomingMessage =>
  ({ headers: { ...(o.host !== undefined ? { host: o.host } : {}), ...(o.origin !== undefined ? { origin: o.origin } : {}) }, url: o.url ?? "/" }) as unknown as IncomingMessage;

test("checkRequest: Host list, URL length, relative URL and secret-looking query are refused", () => {
  const hosts = new Set(["127.0.0.1:8787", "hw.example.org"]);
  assert.deepEqual(checkRequest(req({ host: "127.0.0.1:8787", url: "/api/setup?x=1" }), hosts, 2048), { path: "/api/setup" });
  assert.deepEqual(checkRequest(req({ host: "HW.EXAMPLE.ORG", url: "/" }), hosts, 2048), { path: "/" });
  assert.deepEqual(checkRequest(req({ host: "evil.example", url: "/" }), hosts, 2048), { status: 421, code: "misdirected" });
  assert.deepEqual(checkRequest(req({ url: "/" }), hosts, 2048), { status: 421, code: "misdirected" });
  assert.deepEqual(checkRequest(req({ host: "127.0.0.1:8787", url: "/x?token=1" }), hosts, 2048), { status: 400, code: "bad_request" });
  assert.deepEqual(checkRequest(req({ host: "127.0.0.1:8787", url: "/x?Key=1" }), hosts, 2048), { status: 400, code: "bad_request" });
  assert.deepEqual(checkRequest(req({ host: "127.0.0.1:8787", url: "x" }), hosts, 2048), { status: 400, code: "bad_request" });
  assert.deepEqual(checkRequest(req({ host: "127.0.0.1:8787", url: "/" + "a".repeat(20) }), hosts, 10), { status: 414, code: "uri_too_long" });
  assert.ok(AUTHISH_PARAM.test("session"));
  assert.ok(!AUTHISH_PARAM.test("page"));
});

test("isOriginAllowed requires an exact string match from the allowed set", () => {
  const origins = new Set(["https://hw.example.org"]);
  assert.equal(isOriginAllowed(req({ origin: "https://hw.example.org" }), origins), true);
  assert.equal(isOriginAllowed(req({ origin: "https://hw.example.org.evil.test" }), origins), false);
  assert.equal(isOriginAllowed(req({ origin: "https://hw.example.org/" }), origins), false);
  assert.equal(isOriginAllowed(req({}), origins), false);
});

test("readBody returns the bytes within the limit and BodyTooLarge beyond it", async () => {
  const small = Readable.from([Buffer.from("ab"), Buffer.from("cd")]) as unknown as IncomingMessage;
  assert.equal((await readBody(small, 4)).toString("utf8"), "abcd");
  const big = Readable.from([Buffer.alloc(5, 1)]) as unknown as IncomingMessage;
  await assert.rejects(() => readBody(big, 4), (e: unknown) => e instanceof BodyTooLarge);
});

test("the shared header set and server options stay pinned", () => {
  assert.equal(SECURITY_HEADERS["X-Content-Type-Options"], "nosniff");
  assert.match(SECURITY_HEADERS["Content-Security-Policy"]!, /script-src 'self'/);
  assert.ok(!/script-src[^;]*unsafe/.test(SECURITY_HEADERS["Content-Security-Policy"]!));
  assert.equal(SECURITY_HEADERS["Cache-Control"], "no-store");
  assert.equal(HTTP_SERVER_OPTIONS.headersTimeout, 10_000);
});
