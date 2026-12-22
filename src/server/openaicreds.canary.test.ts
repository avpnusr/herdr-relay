// lc68-T2 canary tests (RF1 + RF2): the other providers' entries, the refresh value and the
// account id must never appear in any result; the source reads one entry only.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readOpenAiAuth } from "./openaicreds.ts";

const CANARY_RADIUS = "CANARY-RADIUS-DO-NOT-USE-0001-abcdef";
const CANARY_OLLAMA = "CANARY-OLLAMA-DO-NOT-USE-0002-abcdef";
const CANARY_OPENAI = "CANARY-OPENAI-DO-NOT-USE-0003-abcdef";
const CANARY_REFRESH = "CANARY-REFRESH-DO-NOT-USE-0004-abcdef";
const FAKE_ACCESS = "FAKE-ACCESS-DO-NOT-USE-0005-abcdef";
const CANARY_ACCOUNT = "acct_CANARY_ACCOUNT_DO_NOT_USE_0006";
const NOW = 1_767_174_000_000;

const AUTH_JSON = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    radius: { type: "api_key", key: CANARY_RADIUS },
    "ollama-cloud": { type: "api_key", key: CANARY_OLLAMA },
    openai: { type: "api_key", key: CANARY_OPENAI },
    "openai-codex": {
      type: "oauth",
      access: FAKE_ACCESS,
      refresh: CANARY_REFRESH,
      accountId: CANARY_ACCOUNT,
      expires: NOW + 3_600_000,
      ...over,
    },
  });

let seq = 0;
const put = (text: string, mode = 0o600): string => {
  const f = join(tmpDir("hw-openaicreds-canary-"), `auth-${++seq}.json`);
  writeFileSync(f, text);
  chmodSync(f, mode);
  return f;
};
const NO_CANARY = [CANARY_RADIUS, CANARY_OLLAMA, CANARY_OPENAI, CANARY_REFRESH, FAKE_ACCESS, CANARY_ACCOUNT];
const assertClean = (v: unknown, label: string): void => {
  const s = JSON.stringify(v);
  for (const c of NO_CANARY) assert.ok(!s.includes(c), `${label}: leaked ${c.slice(0, 12)}`);
  assert.ok(!s.includes("refresh"), `${label}: no refresh key`);
};

test("ok result has exactly the four result keys and no other provider content", () => {
  const r = readOpenAiAuth(put(AUTH_JSON()), NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r), ["ok", "token", "accountId", "expiresAtMs"]);
  assert.deepEqual(r, { ok: true, token: FAKE_ACCESS, accountId: CANARY_ACCOUNT, expiresAtMs: NOW + 3_600_000 });
  // the allowed values are the token and accountId themselves; everything else must be absent
  const s = JSON.stringify(r);
  for (const c of [CANARY_RADIUS, CANARY_OLLAMA, CANARY_OPENAI, CANARY_REFRESH]) {
    assert.ok(!s.includes(c), `ok result leaked ${c.slice(0, 12)}`);
  }
  assert.ok(!s.includes("refresh"));
});

test("every failure variant carries none of the canaries", () => {
  const variants: Array<[string, ReturnType<typeof readOpenAiAuth>]> = [
    ["expired", readOpenAiAuth(put(AUTH_JSON({ expires: NOW - 1_000 })), NOW)],
    ["no_entry", readOpenAiAuth(put(JSON.stringify({ radius: { type: "api_key", key: CANARY_RADIUS }, "ollama-cloud": { key: CANARY_OLLAMA }, openai: { key: CANARY_OPENAI } })), NOW)],
    ["no_entry api_key", readOpenAiAuth(put(AUTH_JSON({ type: "api_key" })), NOW)],
    ["unparsable", readOpenAiAuth(put(`{"radius":{"key":"${CANARY_RADIUS}"},"openai-codex":{"type":"oauth","access":5,"refresh":"${CANARY_REFRESH}"}}`), NOW)],
    ["bad accountId", readOpenAiAuth(put(AUTH_JSON({ accountId: `${CANARY_ACCOUNT}/bad` })), NOW)],
    ["expires string", readOpenAiAuth(put(AUTH_JSON({ expires: "9999999999999" })), NOW)],
    ["[] root", readOpenAiAuth(put("[]"), NOW)],
    ["missing", readOpenAiAuth(join(tmpDir("hw-openaicreds-canary-"), "nope.json"), NOW)],
    ["unsafe", readOpenAiAuth(put(AUTH_JSON(), 0o644), NOW)],
  ];
  for (const [label, r] of variants) {
    assert.equal(r.ok, false, `${label} is a failure`);
    assertClean(r, label);
  }
});

test("source pins: only openaicreds.ts entry access, no console / log / writeFile / refresh", () => {
  const src = readFileSync(new URL("./openaicreds.ts", import.meta.url), "utf8");
  assert.equal(src.split('"openai-codex"').length - 1, 1, 'exactly one "openai-codex" string');
  assert.ok(!/console/.test(src), "no console");
  assert.ok(!/\blog\(/.test(src), "no log(");
  assert.ok(!/writeFile/.test(src), "no writeFile");
  assert.ok(!/refresh/i.test(src), "no refresh mention");
  assert.ok(!/Object\.entries|\.\.\.parsed|Object\.assign/.test(src), "no whole-object spread/entries");
  assert.ok(!/process\.env/.test(src), "no environment access");
  assert.ok(!/catch\s*\(/.test(src), "no catch binding");
  // [lc68 F3] every failure return uses a fixed string literal (or the fixed privatefile mapping): no content, no interpolation
  const reasons = [...src.matchAll(/return \{ ok: false, reason: ([^}]+?) \};/g)].map((m) => m[1]!.trim());
  assert.ok(reasons.length >= 5, "failure returns found");
  for (const v of reasons) {
    const ok = /^"[a-z_]+"$/.test(v) || v === 'r.reason === "missing" ? "missing" : "unsafe"';
    assert.ok(ok, `reason must be a fixed string literal: ${v}`);
  }
  assert.ok(!/reason:[^\n]*`/.test(src), "no template literal in a reason: it can never interpolate content");
});
