// Unit tests of the OpenAI (ChatGPT login) credentials reader. Every fixture is a FAKE value
// written into a file in a temp dir; the real ~/.pi/agent/auth.json is NEVER touched here.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { authSignature, OPENAI_AUTH_MAX, readOpenAiAuth } from "./openaicreds.ts";

const ACCESS = "FAKE-OAUTH-do-not-use-0123456789";
const ACCT = "acct_FAKE_do_not_use_0001";
const NOW = 1_767_174_000_000;

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ type: "oauth", access: ACCESS, accountId: ACCT, expires: NOW + 3_600_000, ...over });
const json = (over: Record<string, unknown> = {}): string => JSON.stringify({ "openai-codex": entry(over) });
let seq = 0;
const put = (dir: string, text: string, mode = 0o600): string => {
  const f = join(dir, `auth-${++seq}.json`);
  writeFileSync(f, text);
  chmodSync(f, mode); // exact, umask-proof
  return f;
};
const dir = (): string => tmpDir("hw-openaicreds-");

test("a valid file returns token, accountId and expiresAtMs; expires in seconds is converted", () => {
  const d = dir();
  const f = put(d, json());
  assert.deepEqual(readOpenAiAuth(f, NOW), { ok: true, token: ACCESS, accountId: ACCT, expiresAtMs: NOW + 3_600_000 });
  const s = put(d, json({ expires: Math.floor((NOW + 3_600_000) / 1000) }));
  assert.deepEqual(readOpenAiAuth(s, NOW), { ok: true, token: ACCESS, accountId: ACCT, expiresAtMs: NOW + 3_600_000 }, "seconds (< 1e11) become ms");
  assert.equal(OPENAI_AUTH_MAX, 256 * 1024);
  assert.equal(readOpenAiAuth(put(d, json({ accountId: "a".repeat(128) })), NOW).ok, true, "128 chars is legal");
});

test("within 60 s of expiry is expired, 60 s + 1 ms is still ok", () => {
  const d = dir();
  assert.deepEqual(readOpenAiAuth(put(d, json({ expires: NOW + 59_000 })), NOW), { ok: false, reason: "expired" });
  assert.deepEqual(readOpenAiAuth(put(d, json({ expires: NOW + 60_000 })), NOW), { ok: false, reason: "expired" }, "exactly 60 s left");
  assert.deepEqual(readOpenAiAuth(put(d, json({ expires: NOW + 60_001 })), NOW), { ok: true, token: ACCESS, accountId: ACCT, expiresAtMs: NOW + 60_001 });
});

test("missing file and every unsafe shape give a fixed word", () => {
  const d = dir();
  assert.deepEqual(readOpenAiAuth(join(d, "nope.json"), NOW), { ok: false, reason: "missing" }, "missing");
  const real = put(d, json());
  const link = join(d, "link.json");
  symlinkSync(real, link);
  assert.deepEqual(readOpenAiAuth(link, NOW), { ok: false, reason: "unsafe" }, "symlink");
  for (const mode of [0o640, 0o644, 0o660, 0o700, 0o400]) {
    assert.deepEqual(readOpenAiAuth(put(d, json(), mode), NOW), { ok: false, reason: "unsafe" }, `mode ${mode.toString(8)}`);
  }
  const realUid = process.getuid?.() ?? 0;
  assert.deepEqual(readOpenAiAuth(put(d, json()), NOW, { uid: realUid + 1 }), { ok: false, reason: "unsafe" }, "foreign uid");
  assert.deepEqual(readOpenAiAuth(put(d, "x".repeat(OPENAI_AUTH_MAX + 1)), NOW), { ok: false, reason: "unsafe" }, "256 KiB + 1");
  const sub = join(d, "dir.json");
  mkdirSync(sub);
  assert.deepEqual(readOpenAiAuth(sub, NOW), { ok: false, reason: "unsafe" }, "a directory");
});

test("a FIFO auth file is refused without hanging", { timeout: 3000 }, () => {
  const d = dir();
  const f = join(d, "fifo.json");
  execFileSync("mkfifo", [f]);
  // the 3 s timeout cannot fire if O_NONBLOCK were dropped (openSync would block the event loop)
  assert.deepEqual(readOpenAiAuth(f, NOW), { ok: false, reason: "unsafe" });
});

test("no entry, wrong type or a non-object root is no_entry / unparsable", () => {
  const d = dir();
  assert.deepEqual(readOpenAiAuth(put(d, JSON.stringify({})), NOW), { ok: false, reason: "no_entry" }, "no entry");
  assert.deepEqual(readOpenAiAuth(put(d, JSON.stringify({ openai: entry() })), NOW), { ok: false, reason: "no_entry" }, "only another provider");
  assert.deepEqual(readOpenAiAuth(put(d, json({ type: "api_key" })), NOW), { ok: false, reason: "no_entry" }, "type api_key");
  assert.deepEqual(readOpenAiAuth(put(d, JSON.stringify({ "openai-codex": "oauth" })), NOW), { ok: false, reason: "no_entry" }, "entry is a string");
  for (const bad of ["not json", "null", "5", "[]", '""']) {
    assert.deepEqual(readOpenAiAuth(put(d, bad), NOW), { ok: false, reason: "unparsable" }, bad);
  }
});

test("bad access / accountId / expires are unparsable", () => {
  const d = dir();
  const rows: Array<Record<string, unknown>> = [
    { access: `${ACCESS} space` },
    { access: `${ACCESS}\n` },
    { access: "non-ascii-\u00e9" },
    { access: "" },
    { access: "x".repeat(4097) },
    { access: 5 },
    { accountId: "acct/1" },
    { accountId: "acct 1" },
    { accountId: "a".repeat(129) },
    { accountId: "" },
    { accountId: 5 },
    { expires: null },
    { expires: "x" },
    { expires: Number.POSITIVE_INFINITY },
  ];
  for (const row of rows) {
    assert.deepEqual(readOpenAiAuth(put(d, json(row)), NOW), { ok: false, reason: "unparsable" }, JSON.stringify(row));
  }
  const inf = `{"openai-codex":{"type":"oauth","access":"${ACCESS}","accountId":"${ACCT}","expires":1e999}}`;
  assert.deepEqual(readOpenAiAuth(put(d, inf), NOW), { ok: false, reason: "unparsable" }, "JSON 1e999 is Infinity");
});

test("authSignature: stable, changes on rewrite / utimes / chmod, missing otherwise", () => {
  const d = dir();
  const f = put(d, json());
  const s1 = authSignature(f);
  assert.ok(/^\d+:\d+(\.\d+)?:\d+(\.\d+)?:\d+$/.test(s1), `size:mtimeMs:ctimeMs:mode shape: ${s1}`);
  assert.equal(authSignature(f), s1, "stable while nothing changes");
  utimesSync(f, new Date(), new Date(Date.now() + 123));
  assert.notEqual(authSignature(f), s1, "a utimes bump changes it");
  const s2 = authSignature(f);
  writeFileSync(f, json({ expires: NOW + 7_200_000 }));
  assert.notEqual(authSignature(f), s2, "a rewrite changes it");
  const s3 = authSignature(f);
  // the same mode still moves ctime, but only once the kernel's coarse clock has ticked: compare the rest
  const sizeMtimeMode = (s: string): string[] => s.split(":").filter((_, i) => i !== 2);
  chmodSync(f, 0o600);
  assert.deepEqual(sizeMtimeMode(authSignature(f)), sizeMtimeMode(s3), "the same mode changes at most ctime");
  chmodSync(f, 0o640);
  assert.notEqual(authSignature(f).split(":")[3], s3.split(":")[3], "another mode changes it");
  const missing = join(d, "never.json");
  assert.equal(authSignature(missing), "missing", "never existed -> missing");
  rmSync(f);
  assert.equal(authSignature(f), "missing", "deleted -> missing");
  assert.ok(readFileSync(new URL("./openaicreds.ts", import.meta.url), "utf8").length > 0);
});
