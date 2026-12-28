import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync as mkdirSyncLocal, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { initToken, LoginLimiter, loadTokenHash, rotateToken, SessionStore, tokenHashFingerprint, verifyToken } from "./auth.ts";
import { collectState } from "./backup/collect.ts";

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


// ---------------------------------------------------------------- [lc109] persisted sessions

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const cookie = (i: number): string => `${String(i).padStart(6, "0")}${"A".repeat(37)}`;

test("[lc109] SessionStore writes sessions.json (0600, sha256 keys) on login and restores the login on restart", () => {
  const dir = tmp();
  let t = 1000;
  const fp = "a".repeat(64);
  const logs: { e: string; f: Record<string, string> }[] = [];
  const s = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, log: (e, f) => logs.push({ e, f }) });
  const id = s.create();
  const file = join(dir, "sessions.json");
  assert.equal(mode(file), 0o600);
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(id), "the cookie value is never in the file");
  assert.deepEqual(JSON.parse(raw), { v: 1, fp, sessions: [[sha256(id), 2000]] });
  assert.equal(logs.length, 0);
  const again = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, log: (e, f) => logs.push({ e, f }) });
  assert.equal(again.valid(id), true);
  assert.equal(again.size(), 1);
  t = 1999;
  assert.equal(again.valid(id), true);
  t = 2000;
  assert.equal(again.valid(id), false, "absolute expiry survives the restart");
});

test("[lc109] sessions.json drops expired and beyond-TTL entries, caps at 50 and requires 64-hex keys", () => {
  let t = 10_000;
  const fp = "b".repeat(64);
  const mk = (sessions: unknown): { dir: string; log: string[] } => {
    const dir = tmp();
    writeFileSync(join(dir, "sessions.json"), JSON.stringify({ v: 1, fp, sessions }), { mode: 0o600 });
    return { dir, log: [] };
  };
  const a = mk([[sha256(cookie(1)), 11_000], [sha256(cookie(2)), 9_000], [sha256(cookie(3)), 11_001]]);
  const s = new SessionStore({ ttlMs: 1000, now: () => t, dir: a.dir, fp, log: (e, f) => a.log.push(`${e}:${f.reason}`) });
  assert.equal(s.valid(cookie(1)), true);
  assert.equal(s.valid(cookie(2)), false, "expired dropped");
  assert.equal(s.valid(cookie(3)), false, "later than now + TTL dropped");
  assert.equal(s.size(), 1);
  assert.deepEqual(a.log, []);
  const many = mk(Array.from({ length: 60 }, (_, i) => [sha256(cookie(i)), 11_000]));
  const s2 = new SessionStore({ ttlMs: 1000, now: () => t, dir: many.dir, fp, log: (e, f) => many.log.push(`${e}:${f.reason}`) });
  assert.equal(s2.size(), 50);
  // [lc109 fix 4] the newest logins are at the end of the file: those stay
  assert.equal(s2.valid(cookie(9)), false);
  assert.equal(s2.valid(cookie(10)), true);
  assert.equal(s2.valid(cookie(59)), true);
  // bad keys / bad expiry types make the whole file bad: no logins and one log line
  for (const bad of [[[sha256(cookie(1)), 11_000], ["abc", 11_000]], [[sha256(cookie(1)), 11_000], [sha256(cookie(2)), "x"]], [[sha256(cookie(1))]], [42]]) {
    const b = mk(bad);
    const sb = new SessionStore({ ttlMs: 1000, now: () => t, dir: b.dir, fp, log: (e, f) => b.log.push(`${e}:${f.reason}`) });
    assert.equal(sb.size(), 0);
    assert.deepEqual(b.log, ["sessions_read_failed:corrupt"], JSON.stringify(bad));
  }
});

test("[lc109] bad sessions.json (corrupt, symlink, wrong mode, oversized, token changed) loads no logins and one line", () => {
  const t = 1000, fp = "c".repeat(64);
  const base = (): { dir: string; log: { e: string; f: Record<string, string> }[] } => ({ dir: tmp(), log: [] });
  const open = (dir: string, log: { e: string; f: Record<string, string> }[], useFp = fp) => new SessionStore({ ttlMs: 1000, now: () => t, dir, fp: useFp, log: (e, f) => log.push({ e, f }) });
  // corrupt JSON
  let x = base(); writeFileSync(join(x.dir, "sessions.json"), "{oops", { mode: 0o600 });
  let s = open(x.dir, x.log); assert.equal(s.size(), 0); assert.deepEqual(x.log, [{ e: "sessions_read_failed", f: { reason: "corrupt" } }]);
  // corrupt shape / wrong version / extra key / bad fp
  for (const text of [JSON.stringify({ v: 1, fp, sessions: "x" }), JSON.stringify({ v: 2, fp, sessions: [] }), JSON.stringify({ v: 1, fp: "short", sessions: [] }), JSON.stringify({ v: 1, fp, sessions: [], extra: 1 })]) {
    x = base(); writeFileSync(join(x.dir, "sessions.json"), text, { mode: 0o600 });
    s = open(x.dir, x.log); assert.equal(s.size(), 0); assert.equal(x.log.length, 1); assert.equal(x.log[0]!.e, "sessions_read_failed");
  }
  // wrong mode
  x = base(); writeFileSync(join(x.dir, "sessions.json"), JSON.stringify({ v: 1, fp, sessions: [] }), { mode: 0o644 });
  s = open(x.dir, x.log); assert.equal(s.size(), 0); assert.deepEqual(x.log, [{ e: "sessions_read_failed", f: { reason: "wrong mode" } }]);
  // symlink
  x = base(); const real = join(tmp(), "real.json"); writeFileSync(real, JSON.stringify({ v: 1, fp, sessions: [[sha256(cookie(1)), 2000]] }), { mode: 0o600 });
  symlinkSync(real, join(x.dir, "sessions.json"));
  s = open(x.dir, x.log); assert.equal(s.size(), 0); assert.deepEqual(x.log, [{ e: "sessions_read_failed", f: { reason: "not a regular file" } }]);
  // oversized
  x = base(); writeFileSync(join(x.dir, "sessions.json"), " ".repeat(100_000), { mode: 0o600 });
  s = open(x.dir, x.log); assert.equal(s.size(), 0); assert.deepEqual(x.log, [{ e: "sessions_read_failed", f: { reason: "too large" } }]);
  // token changed: no logins, no log line
  x = base(); writeFileSync(join(x.dir, "sessions.json"), JSON.stringify({ v: 1, fp, sessions: [[sha256(cookie(1)), 2000]] }), { mode: 0o600 });
  s = open(x.dir, x.log, "d".repeat(64)); assert.equal(s.size(), 0); assert.deepEqual(x.log, []);
});

test("[lc109] SessionStore writes only on login/logout/logout-all, not on valid; logout falls back to deleting the file", () => {
  const dir = tmp();
  let t = 1000;
  const fp = "e".repeat(64);
  const writes: string[] = [];
  const s = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, writer: (text) => writes.push(text) });
  const a = s.create();
  assert.equal(writes.length, 1);
  assert.equal(s.valid(a), true);
  assert.equal(writes.length, 1, "a request does not write");
  const b = s.create();
  assert.equal(writes.length, 2);
  s.destroy(a);
  assert.equal(writes.length, 3);
  assert.deepEqual(JSON.parse(writes[2]!).sessions.map(([k]: string[]) => k), [sha256(b)]);
  s.destroyAll();
  assert.equal(writes.length, 4);
  assert.deepEqual(JSON.parse(writes[3]!).sessions, []);
  // a failing write on logout deletes the file instead, so a restart holds
  const file = join(dir, "sessions.json");
  const base = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp }); // no persistence write hook => real write
  const id = base.create();
  assert.ok(existsSync(file));
  const logs: { e: string; f: Record<string, string> }[] = [];
  const failing = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, writer: () => { throw new Error("disk full"); }, log: (e, f) => logs.push({ e, f }) });
  assert.equal(failing.destroy(id), true, "delete fallback succeeded");
  assert.equal(existsSync(file), false);
  assert.equal(logs.some((l) => l.e === "sessions_write_failed" && l.f.reason === "write"), true);
  assert.equal(new SessionStore({ ttlMs: 1000, now: () => t, dir, fp }).valid(id), false);
  // both write and delete fail: false (the HTTP layer answers 500), both audited
  const id2 = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp }).create();
  const logs2: { e: string; f: Record<string, string> }[] = [];
  const both = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, writer: () => { throw new Error("disk full"); }, remover: () => { throw new Error("no unlink"); }, log: (e, f) => logs2.push({ e, f }) });
  assert.equal(both.destroy(id2), false);
  assert.deepEqual(logs2.map((l) => `${l.e}:${l.f.reason}`), ["sessions_write_failed:write", "sessions_write_failed:delete"]);
  assert.equal(existsSync(file), true);
});

test("[lc109] logout and logout-all persist, so a restart keeps the browser logged out", () => {
  const dir = tmp();
  const fp = "f".repeat(64);
  const t = 1000;
  const s = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp });
  const a = s.create();
  const b = s.create();
  assert.equal(s.destroy(a), true);
  const afterLogout = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp });
  assert.equal(afterLogout.valid(a), false, "the logged-out browser stays out after a restart");
  assert.equal(afterLogout.valid(b), true, "other browsers stay logged in");
  assert.equal(afterLogout.destroyAll(), true);
  const afterAll = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp });
  assert.equal(afterAll.size(), 0, "logout-all holds after a restart");
  assert.equal(afterAll.valid(b), false);
});

test("[lc109] destroyAll falls back to deleting the file when the write fails", () => {
  const dir = tmp();
  const fp = "1".repeat(64);
  const t = 1000;
  const id = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp }).create();
  const logs: { e: string; f: Record<string, string> }[] = [];
  const failing = new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, writer: () => { throw new Error("disk full"); }, log: (e, f) => logs.push({ e, f }) });
  assert.equal(failing.destroyAll(), true);
  assert.equal(existsSync(join(dir, "sessions.json")), false);
  assert.equal(logs.some((l) => l.e === "sessions_write_failed" && l.f.reason === "write"), true);
  assert.equal(new SessionStore({ ttlMs: 1000, now: () => t, dir, fp }).valid(id), false);
});

test("[lc109 fix 3] the fingerprint comes from the loaded hash: a later rotation on disk cannot change it", () => {
  const dir = tmp();
  const { plaintext } = initToken(dir);
  const loaded = loadTokenHash(dir);
  const fp = tokenHashFingerprint(loaded);
  assert.equal(fp, sha256(JSON.stringify(loaded)));
  assert.ok(!fp.includes(plaintext!));
  assert.equal(tokenHashFingerprint(loadTokenHash(dir)), fp, "the same file gives the same fingerprint after a restart");
  rotateToken(dir);
  assert.equal(tokenHashFingerprint(loaded), fp);
  assert.notEqual(tokenHashFingerprint(loadTokenHash(dir)), fp, "a rotated token drops the logins");
});

test("[lc109 fix 1] logging out an unknown cookie writes nothing, also while the disk fails", () => {
  const dir = tmp();
  const fp = "2".repeat(64);
  const t = 1000;
  const file = join(dir, "sessions.json");
  const mk = (over: Partial<ConstructorParameters<typeof SessionStore>[0]> = {}) => new SessionStore({ ttlMs: 1000, now: () => t, dir, fp, ...over });
  const id = mk().create();
  const before = readFileSync(file, "utf8");
  let writes = 0;
  const logs: string[] = [];
  const s = mk({ writer: () => { writes++; throw new Error("disk full"); }, remover: () => { writes++; throw new Error("no unlink"); }, log: (e, f) => logs.push(`${e}:${f.reason}`) });
  assert.equal(s.destroy("nobody"), true);
  assert.equal(writes, 0);
  assert.deepEqual(logs, []);
  assert.equal(readFileSync(file, "utf8"), before);
  // a logout that failed stays failed when it is repeated: the file still holds it
  assert.equal(s.destroy(id), false);
  assert.equal(s.destroy(id), false, "the second try writes again instead of answering ok");
  assert.equal(writes, 4);
});

test("[lc109 fix 1] a login that could not be saved, and no file: a logout of nobody is still fine", () => {
  const dir = tmp();
  const s = new SessionStore({ ttlMs: 1000, now: () => 1000, dir, fp: "3".repeat(64), writer: () => { throw new Error("disk full"); } });
  s.create();
  assert.equal(s.destroy("nobody"), true, "there is nothing on disk that could come back");
});

test("[lc109 fix 2] a logout that could neither be written nor deleted is retried until it holds", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tmp();
  const fp = "4".repeat(64);
  const file = join(dir, "sessions.json");
  const mk = (over: Partial<ConstructorParameters<typeof SessionStore>[0]> = {}) => new SessionStore({ ttlMs: 1000, now: () => 1000, dir, fp, ...over });
  const id = mk().create();
  let writes = 0;
  const logs: string[] = [];
  const s = mk({
    writer: (text) => { if (++writes <= 3) throw new Error("disk full"); writeFileSync(file, text, { mode: 0o600 }); },
    remover: () => { throw new Error("no unlink"); },
    log: (e, f) => logs.push(`${e}:${f.reason}`),
  });
  assert.equal(s.destroy(id), false);
  assert.equal(mk().valid(id), true, "still on disk");
  for (let i = 0; i < 3; i++) t.mock.timers.tick(5_000);
  assert.equal(mk().valid(id), false, "the retry wrote it, without a new login");
  t.mock.timers.tick(60_000);
  assert.equal(writes, 4, "no more retries after it worked");
  assert.equal(logs.length, 2, "the retries do not flood the log");
  // a later save that works (here a login) also ends a pending retry
  writes = 0;
  const id2 = s.create();
  assert.equal(s.destroy(id2), false);
  s.create(); // fails like the two writes before it
  s.create(); // works
  assert.equal(writes, 4);
  t.mock.timers.tick(60_000);
  assert.equal(writes, 4, "nothing left to retry");
});

test("[lc109] a login that could not be saved owes no logout: an unknown cookie writes nothing and the file stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "hw-owe-"));
  chmodSync(dir, 0o700);
  const fp = "4".repeat(64);
  new SessionStore({ ttlMs: 1000, now: () => 1000, dir, fp }).create();
  const file = join(dir, "sessions.json");
  const before = readFileSync(file, "utf8");
  const s = new SessionStore({ ttlMs: 1000, now: () => 1000, dir, fp, writer: () => { throw new Error("disk full"); } });
  s.create();
  assert.equal(s.destroy("nobody"), true);
  assert.equal(readFileSync(file, "utf8"), before);
  rmSync(dir, { recursive: true, force: true });
});

test("[lc109] sessions.json is not collected in a backup", () => {
  const home = tmp();
  const configDir = join(home, ".config", "herdr-webui");
  mkdirSyncLocal(configDir, { recursive: true, mode: 0o700 });
  const configPath = join(configDir, "config.json");
  writeFileSync(configPath, "{}", { mode: 0o600 });
  writeFileSync(join(configDir, "token.hash"), "tok", { mode: 0o600 });
  writeFileSync(join(configDir, "sessions.json"), JSON.stringify({ v: 1, fp: "a".repeat(64), sessions: [[sha256(cookie(1)), 2000]] }), { mode: 0o600 });
  const p = collectState({ configPath, home, noSecrets: false });
  assert.equal(p.files.some((f) => f.name.includes("sessions")), false, "not in files");
  assert.equal(p.manifest.omitted.some((o) => String(o.name).includes("sessions")), false, "not even listed");
});

test("[af2-edge A1-7] token hash writes go through writePrivateFile (fsync + atomic)", () => {
  const src = readFileSync(new URL("./auth.ts", import.meta.url), "utf8");
  assert.match(src, /writePrivateFile\(dir, HASH_FILE,/, "rotateToken writes the hash through privatefile.ts");
  assert.match(src, /writePrivateFile\(dir, base,/, "initToken writes its temp through privatefile.ts");
});

test("[af2-edge A6-3] SessionStore reports every single login end (logout, expiry, eviction) with its hashed key", () => {
  const ended: string[] = [];
  let t = 1000;
  const s = new SessionStore({ ttlMs: 100, max: 2, now: () => t, onEnd: (k) => ended.push(k) });
  const a = s.create();
  t = 1100; // a expired
  assert.equal(s.valid(a), false);
  assert.deepEqual(ended, [sha256(a)], "expiry reports the hashed key, never the id");
  const b = s.create();
  const c = s.create(); // cap 2 full (b, c)
  const d = s.create(); // evicts b
  assert.equal(ended.includes(sha256(b)), true, "eviction reported");
  assert.equal(ended.filter((k) => k === sha256(a)).length, 1, "not reported twice");
  s.destroy(d);
  assert.equal(ended.includes(sha256(d)), true, "logout reported");
  assert.equal(s.isLoginAlive(sha256(c)), true);
  assert.equal(s.isLoginAlive(sha256(d)), false);
  t = 1200;
  assert.equal(s.isLoginAlive(sha256(c)), false, "an expired login is not alive");
  assert.equal(ended.filter((k) => k === sha256(c)).length, 1, "expiry reported once");
});

test("[af2-edge-r rev9] SessionStore keeps no periodic expiry timer", () => {
  const src = readFileSync(new URL("./auth.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /setInterval\(/, "expiry is checked on use and on the login end paths, not by a timer");
});
