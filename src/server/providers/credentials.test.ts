// [lc130-p3] pure auth.json shape and key-format rules (Relay never writes auth.json any more).
import { test } from "node:test";
import assert from "node:assert/strict";
import { authPath, isProviderKey, parseAuthText, validCredential } from "./credentials.ts";

test("[lc130-p3] authPath and key format M2", () => {
  assert.equal(authPath("/home/u"), "/home/u/.pi/agent/auth.json");
  assert.equal(isProviderKey("sk-abc_123-XYZ"), true);
  for (const bad of ["", "!touch x", "$HOME", "${A}", "a b", "a\nb", "é", "x$", "x".repeat(1025)]) assert.equal(isProviderKey(bad), false, JSON.stringify(bad));
});

test("[lc130-p3] validCredential and parseAuthText", () => {
  assert.deepEqual(validCredential({ type: "api_key", key: "k", extra: 1 }), { kind: "key", key: "k" });
  assert.deepEqual(validCredential({ type: "oauth", access: "a", refresh: "r", expires: 1 }), { kind: "subscription" });
  assert.equal(validCredential({ type: "api_key", key: 5 }), undefined);
  assert.equal(validCredential({ type: "api_key", env: { A: 1 } }), undefined);
  assert.equal(validCredential({ type: "oauth", access: 5 }), undefined);
  assert.equal(validCredential(null), undefined);
  assert.deepEqual(parseAuthText(""), { ok: true, entries: {}, empty: true });
  assert.deepEqual(parseAuthText("\uFEFF{}"), { ok: true, entries: {} });
  const ok = parseAuthText(JSON.stringify({ p: { type: "api_key", key: "k" }, o: { type: "oauth", access: "a", refresh: "r", expires: 1 } }));
  assert.equal(ok.ok, true);
  if (ok.ok) { assert.deepEqual(Object.keys(ok.entries), ["p", "o"]); assert.equal(ok.entries.p!.kind, "key"); assert.equal(ok.entries.o!.kind, "subscription"); }
  for (const bad of ["[]", "null", "\"str\"", "42", "{bad", "{\"mine\":5}", "{\"p\":{\"type\":\"api_key\",\"env\":{\"A\":1}}}"]) {
    assert.deepEqual(parseAuthText(bad), { ok: false, reason: "auth_broken" }, bad);
  }
});
