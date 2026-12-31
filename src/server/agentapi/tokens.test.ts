// w114e39fb-b2: agent API tokens (design 8.1, R10-R16): issue, parse, verify.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TOKEN_DAY_MS, TOKEN_FORMAT, TOKEN_LOOKUP_HEX, TOKEN_PREFIX, TOKEN_SECRET_CHARS,
  TOKEN_TTL_DEFAULT_DAYS, TOKEN_TTL_MAX_DAYS, TOKEN_TTL_MIN_DAYS,
  issueToken, parseToken, verifyToken, type TokenCredential,
} from "./tokens.ts";

const NOW = 1_800_000_000_000;

test("[w114e39fb-b2] tokens: issue gives hrat_<16 hex>_<43 chars>, 90 days, hash only, no secret in the credential", () => {
  assert.equal(TOKEN_PREFIX, "hrat_");
  assert.equal(TOKEN_LOOKUP_HEX, 16);
  assert.equal(TOKEN_SECRET_CHARS, 43);
  assert.equal(TOKEN_TTL_DEFAULT_DAYS, 90);
  assert.equal(TOKEN_TTL_MIN_DAYS, 1);
  assert.equal(TOKEN_TTL_MAX_DAYS, 365);
  assert.equal(TOKEN_DAY_MS, 86_400_000);
  const a = issueToken({ now: NOW });
  assert.match(a.token, TOKEN_FORMAT);
  assert.equal(a.token.length, 65);
  assert.equal(a.token.startsWith("hrat_"), true);
  assert.match(a.credential.lookup, /^[0-9a-f]{16}$/);
  assert.match(a.credential.sha256, /^[0-9a-f]{64}$/);
  assert.equal(a.credential.createdAt, NOW);
  assert.equal(a.credential.expiresAt, NOW + 90 * TOKEN_DAY_MS);
  assert.equal(a.credential.revokedAt, null);
  const parsed = parseToken(a.token);
  assert.deepEqual(parsed, { lookup: a.credential.lookup, sha256: a.credential.sha256 });
  assert.deepEqual(Object.keys(parsed!).sort(), ["lookup", "sha256"], "parse never returns the secret");
  const stored = JSON.stringify(a.credential);
  const secret = /^hrat_[0-9a-f]{16}_(.+)$/.exec(a.token)![1]!;
  assert.equal(stored.includes(a.token), false, "the credential holds no token");
  assert.equal(stored.includes(secret), false, "the credential holds no secret part");
  const b = issueToken({ now: NOW });
  assert.notEqual(a.token, b.token);
  assert.notEqual(a.credential.lookup, b.credential.lookup);
  assert.throws(() => issueToken({ now: NOW, ttlDays: 0 }), /ttlDays/);
  assert.throws(() => issueToken({ now: NOW, ttlDays: 366 }), /ttlDays/);
  assert.throws(() => issueToken({ now: NOW, ttlDays: 1.5 }), /ttlDays/);
  assert.throws(() => issueToken({ now: Number.NaN }), /now/);
  assert.equal(issueToken({ now: NOW, ttlDays: 1 }).credential.expiresAt, NOW + TOKEN_DAY_MS);
  assert.equal(issueToken({ now: NOW, ttlDays: 365 }).credential.expiresAt, NOW + 365 * TOKEN_DAY_MS);
});

test("[w114e39fb-b2] tokens: parse is strict and never accepts a malformed token", () => {
  const good = issueToken({ now: NOW }).token;
  const m = /^hrat_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/.exec(good)!;
  const lookup = m[1]!;
  const secret = m[2]!;
  for (const bad of [
    "", " ", "hrat_", "Bearer " + good, good + "\n", good + "x", good.slice(0, -1),
    `hrat_${"g" + lookup.slice(1)}_${secret}`,
    `hrat_${lookup}G_${secret}`,
    `hrat_${lookup}_${secret.slice(1)}`,
    `hrat_${lookup}_${secret} `,
    `HRAT_${lookup}_${secret}`,
    `hrat_${lookup}_${"+" + secret.slice(1)}`,
    `hrat_${lookup}_${"/" + secret.slice(1)}`,
    `hrat_${lookup}_${"a".repeat(44)}`,
    `hrat_${lookup}_${"a".repeat(42)}`,
    5, null, undefined, {}, [good],
  ]) assert.equal(parseToken(bad), undefined, JSON.stringify(bad));
});

test("[w114e39fb-b2] tokens: verify checks the digest in constant time, expiry and revocation", () => {
  const { token, credential } = issueToken({ now: NOW });
  assert.equal(verifyToken(token, credential, NOW), true);
  assert.equal(verifyToken(token, credential, credential.expiresAt - 1), true);
  assert.equal(verifyToken(token, credential, credential.expiresAt), false, "at expiresAt it is expired");
  assert.equal(verifyToken(token, credential, credential.expiresAt + 1), false);
  assert.equal(verifyToken(token, { ...credential, revokedAt: NOW }, NOW), false);
  assert.equal(verifyToken(token, { ...credential, revokedAt: 0 }, NOW), false);
  assert.equal(verifyToken(token, { ...credential, sha256: "0".repeat(64) }, NOW), false);
  assert.equal(verifyToken(token, { ...credential, lookup: "0".repeat(16) }, NOW), false);
  assert.equal(verifyToken(token, { ...credential, sha256: "not-a-hash" }, NOW), false);
  assert.equal(verifyToken(token, undefined, NOW), false, "unknown lookup still runs the dummy comparison");
  assert.equal(verifyToken("not-a-token", credential, NOW), false);
  assert.equal(verifyToken(token + "x", credential, NOW), false);
  const other = issueToken({ now: NOW });
  assert.equal(verifyToken(other.token, credential, NOW), false);
  assert.equal(verifyToken(token, other.credential, NOW), false);
  const expired: TokenCredential = { ...credential, createdAt: NOW - 1000, expiresAt: NOW };
  assert.equal(verifyToken(token, expired, NOW), false);
});
