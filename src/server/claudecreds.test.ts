// Unit tests of the Claude OAuth credentials reader. The token in every fixture is the FAKE
// value FAKE-OAUTH-do-not-use-0123456789 written into files in a temp dir; the real ~/.claude
// credentials are NEVER touched here. Security assertions: a failure result never carries file
// content, the file's bytes/mtime/mode are unchanged after every read, and the module source
// has no catch binding, no console, no env access, no refresh-token mention.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readClaudeToken, credentialsSignature, TOKEN_MIN_LIFE_MS, type ClaudeToken } from "./claudecreds.ts";

const TOKEN = "FAKE-OAUTH-do-not-use-0123456789";
const NOW = 1_767_174_000_000;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-creds-");
  dirs.push(d);
  return d;
};
const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");
const validJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + 3_600_000, refreshToken: "FAKE-REFRESH-do-not-use-987", ...over } });
const put = (dir: string, json: string, mode = 0o600): string => {
  const f = join(dir, `c-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(f, json);
  chmodSync(f, mode); // exact, umask-proof
  return f;
};

test("a valid file returns the token and expiresAtMs; expiresAt in seconds is converted", () => {
  const dir = tmp();
  const f = put(dir, validJson());
  assert.deepEqual(readClaudeToken(f, NOW), { ok: true, token: TOKEN, expiresAtMs: NOW + 3_600_000 });
  const s = put(dir, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: Math.floor((NOW + 3_600_000) / 1000) } }));
  assert.deepEqual(readClaudeToken(s, NOW), { ok: true, token: TOKEN, expiresAtMs: NOW + 3_600_000 }, "seconds (< 1e11) become ms");
  assert.equal(TOKEN_MIN_LIFE_MS, 60_000);
});

test("expired, and within 60 s of expiry, is \"expired\"", () => {
  const dir = tmp();
  const edge = put(dir, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + 60_000 } }));
  assert.deepEqual(readClaudeToken(edge, NOW), { ok: false, reason: "expired" }, "exactly 60 s left");
  const fresh = put(dir, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + 60_001 } }));
  assert.deepEqual(readClaudeToken(fresh, NOW), { ok: true, token: TOKEN, expiresAtMs: NOW + 60_001 }, "60 s + 1 ms is still ok");
});

test("unsafe credentials files are refused", () => {
  const dir = tmp();
  const realUid = process.getuid?.() ?? 0;
  const refuse = (f: string, o?: { uid?: number }): void =>
    assert.deepEqual(readClaudeToken(f, NOW, o), { ok: false, reason: "unsafe" }, f);
  // a symlink to a perfectly valid 0600 file
  const real = put(dir, validJson());
  const link = join(dir, "link.json");
  symlinkSync(real, link);
  refuse(link);
  // anything but exact 0600
  for (const mode of [0o640, 0o660, 0o644, 0o400, 0o700]) refuse(put(dir, validJson(), mode));
  // a foreign owner (the checker's uid does not match)
  refuse(put(dir, validJson()), { uid: realUid + 1 });
  // oversize: 64 KiB + 1 byte
  refuse(put(dir, "x".repeat(64 * 1024 + 1)));
  // a directory in the way
  const d = join(dir, "dir.json");
  mkdirSync(d);
  refuse(d);
});

test("a FIFO credentials file is refused without hanging", { timeout: 3000 }, () => {
  const dir = tmp();
  const f = join(dir, "fifo.json");
  execFileSync("mkfifo", [f]);
  // the 3 s timeout cannot fire if O_NONBLOCK were dropped (openSync would block the event loop);
  // the O_NONBLOCK inside readPrivateFile is the real protection, this row pins it
  assert.deepEqual(readClaudeToken(f, NOW), { ok: false, reason: "unsafe" });
});

test("a missing file is \"missing\"", () => {
  assert.deepEqual(readClaudeToken(join(tmp(), "nope.json"), NOW), { ok: false, reason: "missing" });
});

test("unparsable contents are refused", () => {
  const dir = tmp();
  const rows = [
    "not json",
    JSON.stringify({}),
    JSON.stringify({ claudeAiOauth: {} }),
    JSON.stringify({ claudeAiOauth: { accessToken: 5, expiresAt: NOW + 3_600_000 } }), // a number token
    JSON.stringify({ claudeAiOauth: { accessToken: `${TOKEN} space`, expiresAt: NOW + 3_600_000 } }),
    JSON.stringify({ claudeAiOauth: { accessToken: `${TOKEN}\n`, expiresAt: NOW + 3_600_000 } }),
    JSON.stringify({ claudeAiOauth: { accessToken: "non-ascii-\u00e9", expiresAt: NOW + 3_600_000 } }),
    JSON.stringify({ claudeAiOauth: { accessToken: "x".repeat(4097), expiresAt: NOW + 3_600_000 } }),
    JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }), // no expiresAt
    JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: null } }), // a null expiresAt (what JSON.stringify gave NaN)
    JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: "x" } }),
    `{"claudeAiOauth":{"accessToken":"${TOKEN}","expiresAt":1e999}}`, // JSON 1e999 parses to Infinity
  ];
  for (const row of rows) {
    assert.deepEqual(readClaudeToken(put(dir, row), NOW), { ok: false, reason: "unparsable" }, row.slice(0, 40));
  }
});

test("a failure result never contains file content", () => {
  const dir = tmp();
  const rows: Array<() => ClaudeToken> = [
    () => readClaudeToken(put(dir, validJson({ expiresAt: NOW - 1_000 })), NOW), // expired
    () => readClaudeToken(put(dir, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: "FAKE-REFRESH-do-not-use-987", expiresAt: "x" } })), NOW), // unparsable, secrets inside
    () => readClaudeToken(put(dir, `${validJson()}trailing`, 0o640), NOW), // unsafe, content present
    () => readClaudeToken(put(dir, validJson(), 0o660), NOW), // unsafe, the whole valid body inside
  ];
  for (const row of rows) {
    const r = row();
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes(TOKEN), "no file content in a failure result");
    assert.ok(!JSON.stringify(r).includes("FAKE-REFRESH"), "no refresh token in a failure result");
  }
});

test("the file's bytes, mtime and mode are unchanged after every read", () => {
  const dir = tmp();
  const f = put(dir, validJson());
  const before = { sha: sha(f), mtime: statSync(f).mtimeMs, mode: statSync(f).mode & 0o777 };
  for (let i = 0; i < 3; i++) {
    readClaudeToken(f, NOW); // the ok verdict
    readClaudeToken(f, NOW - 3_600_000); // the expired verdict
  }
  assert.equal(sha(f), before.sha, "bytes unchanged");
  assert.equal(statSync(f).mtimeMs, before.mtime, "mtime unchanged");
  assert.equal(statSync(f).mode & 0o777, before.mode, "mode unchanged");
});

test("credentialsSignature: stable, and changes on rewrite, utimes bump, chmod, delete", () => {
  const dir = tmp();
  const f = put(dir, validJson());
  const s1 = credentialsSignature(f);
  assert.equal(credentialsSignature(f), s1, "stable while nothing changes");
  assert.ok(/^\d+:\d+(\.\d+)?:\d+(\.\d+)?:\d+$/.test(s1), `size:mtime:ctime:mode shape: ${s1}`);
  utimesSync(f, new Date(), new Date(Date.now() + 123));
  assert.notEqual(credentialsSignature(f), s1, "a utimes bump changes it");
  const s2 = credentialsSignature(f);
  writeFileSync(f, validJson());
  assert.notEqual(credentialsSignature(f), s2, "a rewrite changes it");
  const s3 = credentialsSignature(f);
  chmodSync(f, 0o400);
  assert.notEqual(credentialsSignature(f), s3, "a chmod changes it");
  chmodSync(f, 0o600);
  rmSync(f);
  assert.equal(credentialsSignature(f), "missing", "deleted -> missing");
  assert.equal(credentialsSignature(join(dir, "never.json")), "missing", "never existed -> missing");
});

test("source: claudecreds.ts never mentions the refresh token, console, process.env and has no catch binding", () => {
  const src = readFileSync(new URL("./claudecreds.ts", import.meta.url), "utf8");
  assert.ok(!/refreshToken/.test(src), "the refresh token is never read");
  assert.ok(!/console/.test(src), "no console");
  assert.ok(!/process\.env/.test(src), "no environment access");
  assert.ok(!/catch\s*\(/.test(src), "no catch binding: an error object can quote file content");
});
