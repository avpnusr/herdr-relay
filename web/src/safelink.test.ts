// [lc76 1e] One link validator shared by the terminal and markdown: http(s) only, no credentials, no controls/bidi/ZW,
// no backslash, at most 2048 chars, and the app's own origin stays text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSafeLink, safeLinkHref } from "./safelink.ts";
import { isSafeLink as termIsSafeLink, safeLinkHref as termSafeLinkHref } from "./term.ts";

function withOrigin<T>(origin: string | undefined, fn: () => T): T {
  const g = globalThis as unknown as { location?: unknown };
  const old = Object.getOwnPropertyDescriptor(g, "location");
  if (origin === undefined) delete g.location;
  else Object.defineProperty(g, "location", { value: { origin }, configurable: true, writable: true });
  try { return fn(); } finally {
    if (old === undefined) delete g.location;
    else Object.defineProperty(g, "location", old);
  }
}

test("term.ts re-exports the one validator from safelink.ts", () => {
  assert.equal(termSafeLinkHref, safeLinkHref);
  assert.equal(termIsSafeLink, isSafeLink);
  assert.equal(safeLinkHref("https://ex\u0430mple.com/x"), "https://xn--exmple-4nf.com/x");
  assert.equal(safeLinkHref("HTTPS://Example.COM"), "https://example.com/");
});

test("scheme and backslash are checked before URL() can repair them", () => {
  for (const u of ["https:evil.example", "http:evil.example", "ttps://a.example/", "http/example.com", "https:\\a.example/", "https://a\\@b.example/", "https://a.example\\x", "https://\\a.example/"]) {
    assert.equal(safeLinkHref(u), undefined, u);
  }
  assert.equal(safeLinkHref("https://a.example/x"), "https://a.example/x");
});

test("the old refusals hold: schemes, host, userinfo, spaces/controls, bidi/ZW, length", () => {
  for (const u of [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "file:///etc/passwd", "vbscript:x", "blob:https://a/b",
    "//host", "/path", "#/s/x", "https://", "https://[::1", "https://user:pw@example.com/", "https://github.com@evil.example/",
    "https://a.example/ x", "https://a.example/\x01", "https://a.example/\u202e", "https://a.example/\u200b", "https://a.example/\u2066",
    "https://a.example/" + "a".repeat(3000), "",
  ]) assert.equal(safeLinkHref(u), undefined, JSON.stringify(u));
  assert.equal(isSafeLink("http://localhost:3000/"), true);
  assert.equal(isSafeLink("https://example.com/a?b=c#d"), true);
});

test("the app's own origin stays text; another host, port, subdomain or scheme links", () => {
  withOrigin("https://app.example", () => {
    assert.equal(safeLinkHref("https://app.example/x"), undefined);
    assert.equal(safeLinkHref("HTTPS://APP.EXAMPLE:443/x"), undefined);
    assert.equal(isSafeLink("https://app.example/x"), false);
    assert.equal(safeLinkHref("https://app.example.evil/x"), "https://app.example.evil/x");
    assert.equal(safeLinkHref("https://sub.app.example/x"), "https://sub.app.example/x");
    assert.equal(safeLinkHref("https://app.example:8443/x"), "https://app.example:8443/x");
    assert.equal(safeLinkHref("http://app.example/x"), "http://app.example/x");
  });
  withOrigin(undefined, () => assert.equal(safeLinkHref("https://app.example/x"), "https://app.example/x"));
});
