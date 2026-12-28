// w99197bf0-b2: the one-time setup code (100 bits, sha256 + expiry, constant-time verify).
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newSetupCode, writeSetupCode, readSetupCode, verifySetupCode, parseSetupCodeRecord, removeSetupCode, SETUP_CODE_FILE, SETUP_CODE_TTL_MS } from "./setupcode.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const mk = (): string => { const d = tmpDir("hw-setupcode-"); dirs.push(d); return d; };

test("newSetupCode: 20 base32 chars, four groups of five, canonical shape", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const c = newSetupCode();
    assert.match(c, /^[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    seen.add(c);
  }
  assert.equal(seen.size, 30, "no repeats in 30 codes");
});

test("writeSetupCode stores only the sha256 and a 60-minute expiry in a 0600 file", () => {
  const dir = mk();
  const now = 1_700_000_000_000;
  const code = newSetupCode();
  const rec = writeSetupCode(dir, code, now);
  const file = join(dir, SETUP_CODE_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(code) && !raw.includes(code.replaceAll("-", "")), "the plaintext code is never stored");
  assert.deepEqual(JSON.parse(raw), rec);
  assert.equal(rec.v, 1);
  assert.equal(rec.alg, "sha256");
  assert.equal(rec.hash, createHash("sha256").update(code, "utf8").digest("hex"));
  assert.equal(rec.expiresAt, now + SETUP_CODE_TTL_MS);
  assert.equal(SETUP_CODE_TTL_MS, 60 * 60 * 1000);
  const read = readSetupCode(dir, now);
  assert.equal(read.state, "ok");
  if (read.state === "ok") {
    assert.equal(read.expired, false);
    assert.equal(verifySetupCode(read.record, code, now), "ok");
  }
});

test("verifySetupCode: wrong code fails, expired code fails at expiresAt, malformed fails", () => {
  const dir = mk();
  const now = 1_700_000_000_000;
  const code = newSetupCode();
  const rec = writeSetupCode(dir, code, now);
  assert.equal(verifySetupCode(rec, newSetupCode(), now), "wrong");
  assert.equal(verifySetupCode(rec, "not-a-code", now), "wrong");
  assert.equal(verifySetupCode(rec, code, rec.expiresAt - 1), "ok");
  assert.equal(verifySetupCode(rec, code, rec.expiresAt), "expired");
  const read = readSetupCode(dir, rec.expiresAt);
  assert.equal(read.state, "ok");
  if (read.state === "ok") assert.equal(read.expired, true);
});

test("a new write replaces the old code; remove deletes and is idempotent", () => {
  const dir = mk();
  const now = 1_700_000_000_000;
  const a = newSetupCode();
  const b = newSetupCode();
  const ra = writeSetupCode(dir, a, now);
  const rb = writeSetupCode(dir, b, now + 1);
  assert.notEqual(ra.hash, rb.hash);
  assert.equal(verifySetupCode(rb, a, now + 2), "wrong", "the old code is gone");
  assert.equal(verifySetupCode(rb, b, now + 2), "ok");
  removeSetupCode(dir);
  removeSetupCode(dir);
  assert.equal(readSetupCode(dir, now + 2).state, "missing");
});

test("missing, corrupt, loose-mode and strict record parsing refuse", () => {
  const dir = mk();
  assert.equal(readSetupCode(dir, 1).state, "missing");
  const file = join(dir, SETUP_CODE_FILE);
  writeFileSync(file, "{not json", { mode: 0o600 });
  assert.equal(readSetupCode(dir, 1).state, "unusable");
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify({ v: 1, alg: "sha256", hash: "a".repeat(64), expiresAt: 10, extra: 1 }), { mode: 0o600 });
  assert.equal(readSetupCode(dir, 1).state, "unusable", "unknown key");
  writeSetupCode(dir, newSetupCode(), 1);
  chmodSync(file, 0o644);
  assert.equal(readSetupCode(dir, 2).state, "unusable", "a loose mode refuses");
  assert.equal(parseSetupCodeRecord(JSON.stringify({ v: 1, alg: "sha256", hash: "a".repeat(64), expiresAt: 10 }))?.expiresAt, 10);
  assert.equal(parseSetupCodeRecord(JSON.stringify({ v: 1, alg: "md5", hash: "a".repeat(64), expiresAt: 10 })), undefined);
  assert.equal(parseSetupCodeRecord(JSON.stringify({ v: 1, alg: "sha256", hash: "XYZ", expiresAt: 10 })), undefined);
  assert.equal(parseSetupCodeRecord(JSON.stringify({ v: 1, alg: "sha256", hash: "a".repeat(64), expiresAt: 0 })), undefined);
});
