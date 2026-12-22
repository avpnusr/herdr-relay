import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initToken, LoginLimiter, loadTokenHash, rotateToken, SessionStore, verifyToken } from "./auth.ts";

const dirs: string[] = [];
const tmp = () => { const d = tmpDir("cc-auth-"); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const mode = (p: string) => statSync(p).mode & 0o777;
const check = (dir: string, token: string) => verifyToken(loadTokenHash(dir), token);

test("initToken prints plaintext once and stores only a hash with mode 0600", () => {
  const dir = join(tmp(), "nested", "cc");
  const first = initToken(dir);
  assert.equal(first.created, true);
  assert.match(first.plaintext!, /^[A-Za-z0-9_-]{43}$/); // 32 bytes base64url
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(join(dir, "token.hash")), 0o600);
  const stored = readFileSync(join(dir, "token.hash"), "utf8");
  assert.ok(!stored.includes(first.plaintext!));
  assert.match(stored, /scrypt/);
  assert.deepEqual(readdirSync(dir), ["token.hash"]); // no temp file left behind
  const second = initToken(dir);
  assert.deepEqual(second, { created: false });
  assert.equal(readFileSync(join(dir, "token.hash"), "utf8"), stored); // never overwritten
  assert.equal(check(dir, first.plaintext!), true);
});

test("initToken tightens a group-readable directory owned by us, and never invents a plaintext twice", () => {
  const dir = tmp();
  chmodSync(dir, 0o755);
  initToken(dir);
  assert.equal(mode(dir), 0o700);
  assert.notEqual(initToken(tmp()).plaintext, initToken(tmp()).plaintext);
});

test("verifyToken rejects wrong token", () => {
  const dir = tmp();
  const { plaintext } = initToken(dir);
  const stored = loadTokenHash(dir);
  assert.equal(verifyToken(stored, plaintext!), true);
  for (const bad of ["", "x", plaintext! + "x", plaintext!.slice(1), plaintext!.toUpperCase(), " " + plaintext!, "x".repeat(513), "x".repeat(100_000)]) assert.equal(verifyToken(stored, bad), false);
  assert.equal(verifyToken(stored, undefined as unknown as string), false);
  assert.equal(verifyToken(stored, 42 as unknown as string), false);
  assert.equal(verifyToken(stored, { toString: () => plaintext } as unknown as string), false);
});

test("loadTokenHash refuses a missing, empty, corrupt or hostile hash file with a plain message that never quotes the content", () => {
  const dir = tmp();
  assert.throws(() => loadTokenHash(dir), /cannot be read/);
  assert.throws(() => loadTokenHash(join(dir, "nope")), /cannot be read/);
  const file = join(dir, "token.hash");
  const other = tmp();
  initToken(other);
  const good = JSON.parse(readFileSync(join(other, "token.hash"), "utf8"));
  chmodSync(dir, 0o700);
  for (const content of ["", "garbage-SECRETISH", "{}", "[]", "null", JSON.stringify({ ...good, N: 2 ** 30 }), JSON.stringify({ ...good, N: 3 }), JSON.stringify({ ...good, hash: "" }), JSON.stringify({ ...good, hash: "AAAA" }), JSON.stringify({ ...good, keylen: 4096 }), JSON.stringify({ ...good, salt: 5 })]) {
    writeFileSync(file, content, { mode: 0o600 });
    assert.throws(() => loadTokenHash(dir), (e: Error) => /login token: .*(valid|rotate)/.test(e.message) && !e.message.includes("SECRETISH"), content.slice(0, 40));
  }
});

test("loadTokenHash refuses loose modes (file 0644, directory 0755), a symlinked hash and accepts the 0600/0700 pair", () => {
  const dir = tmp();
  initToken(dir);
  assert.doesNotThrow(() => loadTokenHash(dir));
  chmodSync(join(dir, "token.hash"), 0o640);
  assert.throws(() => loadTokenHash(dir), /chmod 600/);
  chmodSync(join(dir, "token.hash"), 0o600);
  chmodSync(dir, 0o755);
  assert.throws(() => loadTokenHash(dir), /chmod 700/);
  chmodSync(dir, 0o700);
  const elsewhere = join(tmp(), "real.hash");
  writeFileSync(elsewhere, readFileSync(join(dir, "token.hash")), { mode: 0o600 });
  rmSync(join(dir, "token.hash"));
  symlinkSync(elsewhere, join(dir, "token.hash"));
  assert.throws(() => loadTokenHash(dir), /regular file/);
});

test("rotateToken replaces the hash: the old token stops working, the new one is shown once", () => {
  const dir = tmp();
  const old = initToken(dir).plaintext!;
  const fresh = rotateToken(dir);
  assert.notEqual(fresh, old);
  assert.equal(check(dir, old), false);
  assert.equal(check(dir, fresh), true);
  assert.equal(mode(join(dir, "token.hash")), 0o600);
  assert.deepEqual(readdirSync(dir), ["token.hash"]);
  assert.ok(!readFileSync(join(dir, "token.hash"), "utf8").includes(fresh));
});

test("login limiter blocks after N attempts and recovers when the window passes", () => {
  let t = 1000;
  const l = new LoginLimiter(3, 60_000, () => t);
  assert.deepEqual([l.allow("a"), l.allow("a"), l.allow("a"), l.allow("a"), l.allow("a")], [true, true, true, false, false]);
  assert.equal(l.allow("b"), true); // other ip unaffected
  t += 59_999;
  assert.equal(l.allow("a"), false); // blocked attempts do not extend the window, but it has not passed yet
  t += 1;
  assert.equal(l.allow("a"), true);
});

test("login limiter fails closed instead of growing without bound", () => {
  const l = new LoginLimiter(1, 60_000, () => 1, 100);
  for (let i = 0; i < 100; i++) assert.equal(l.allow(`ip${i}`), true);
  assert.equal(l.allow("another"), false);
  assert.equal(l.allow("ip0"), false); // known ip still limited normally
});

test("SessionStore: random ids, absolute expiry, destroy", () => {
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, now: () => t });
  const a = s.create();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(s.valid(a), true);
  assert.equal(s.valid("nope"), false);
  assert.equal(s.valid(undefined), false);
  t = 999;
  assert.equal(s.valid(a), true); // validity does not extend the expiry (absolute)
  t = 1000;
  assert.equal(s.valid(a), false);
  const b = s.create();
  s.destroy(b);
  assert.equal(s.valid(b), false);
  assert.notEqual(s.create(), s.create());
});

test("SessionStore: size counts live sessions", () => {
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, now: () => t });
  assert.equal(s.size(), 0);
  const a = s.create();
  assert.equal(s.size(), 1);
  s.create();
  assert.equal(s.size(), 2);
  t = 1000; // both expired
  assert.equal(s.size(), 0);
  s.destroy(a);
  assert.equal(s.size(), 0);
});

test("SessionStore: destroyAll invalidates every id", () => {
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, now: () => t });
  const ids = [s.create(), s.create(), s.create()];
  assert.equal(s.size(), 3);
  s.destroyAll();
  assert.equal(s.size(), 0);
  for (const id of ids) assert.equal(s.valid(id), false);
});

test("SessionStore: the cap evicts the least recently used login, and a use does not extend it [lc78]", () => {
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, max: 3, now: () => t });
  const [a, b, c] = [s.create(), s.create(), s.create()];
  assert.equal(s.valid(a), true); // the dashboard: old, but in use
  const d = s.create();
  assert.deepEqual([a, b, c, d].map((x) => s.valid(x)), [true, false, true, true]);
  t = 1001;
  assert.equal(s.valid(a), false, "using it did not move the expiry");
});

test("SessionStore: the cap drops expired sessions first, then the oldest", () => {
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, max: 3, now: () => t });
  const [a, b, c] = [s.create(), s.create(), s.create()];
  const d = s.create();
  assert.deepEqual([a, b, c, d].map((x) => s.valid(x)), [false, true, true, true]);
  t = 1000; // all expired: no live session is evicted for a new one
  const e = s.create();
  assert.deepEqual([b, c, d, e].map((x) => s.valid(x)), [false, false, false, true]);
});
