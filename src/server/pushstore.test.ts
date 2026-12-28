import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPushStore, MAX_SUBS } from "./pushstore.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-pushstore-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const P = "p".repeat(87);
const A = "a".repeat(22);
const ep = (n: number | string): string => `https://fcm.googleapis.com/fcm/send/${n}`;
const sub = (n: number | string, p256dh = P, auth = A) => ({ endpoint: ep(n), p256dh, auth });
const FP = "fp-1234";
const file = (d: string): string => join(d, "push.json");

interface LogLine { event: string; fields: Record<string, string> }
const mk = (dir: string, extra: Partial<Parameters<typeof createPushStore>[0]> = {}) => {
  const lines: LogLine[] = [];
  const store = createPushStore({ dir, fingerprint: FP, log: (event, fields) => lines.push({ event, fields }), ...extra });
  return { store, lines };
};

test("a missing file gives an empty store, no log, no write", () => {
  const d = tmp();
  const { store, lines } = mk(d);
  assert.deepEqual(store.list(), []);
  assert.equal(lines.length, 0);
  assert.equal(existsSync(file(d)), false);
});

test("add/list/has round trip across a reload; file is 0600", () => {
  const d = tmp();
  const { store } = mk(d, { now: () => 1234 });
  assert.equal(store.add(sub(1)), "ok");
  assert.equal(store.has(ep(1)), true);
  assert.equal(statSync(file(d)).mode & 0o777, 0o600);
  const again = mk(d).store;
  assert.deepEqual(again.list(), [{ endpoint: ep(1), p256dh: P, auth: A, createdAt: 1234 }]);
});

test("lookups are canonical", () => {
  const { store } = mk(tmp());
  assert.equal(store.add({ endpoint: "https://FCM.googleapis.com:443/x", p256dh: P, auth: A }), "ok");
  assert.equal(store.has("https://fcm.googleapis.com/x"), true);
  assert.equal(store.has("https://FCM.googleapis.com/x"), true);
  assert.equal(store.list()[0].endpoint, "https://fcm.googleapis.com/x");
  assert.equal(store.has("https://evil.com/x"), false);
  assert.equal(store.has("garbage"), false);
});

test("a duplicate endpoint replaces its keys and is not counted against the cap", () => {
  const { store } = mk(tmp());
  for (let i = 0; i < MAX_SUBS; i++) assert.equal(store.add(sub(i)), "ok");
  assert.equal(store.add(sub(3, "q".repeat(87), "b".repeat(22))), "ok");
  assert.equal(store.list().length, MAX_SUBS);
  const s = store.list().find((x) => x.endpoint === ep(3))!;
  assert.equal(s.p256dh, "q".repeat(87));
  assert.equal(s.auth, "b".repeat(22));
});

test("the 21st distinct endpoint is refused, nothing evicted", () => {
  const { store } = mk(tmp());
  for (let i = 0; i < 20; i++) assert.equal(store.add(sub(i)), "ok");
  assert.equal(store.add(sub(20)), "limit");
  assert.equal(store.list().length, 20);
  assert.equal(store.has(ep(0)), true);
  assert.equal(store.has(ep(20)), false);
});

test("bad: refused endpoint or wrong key lengths", () => {
  const { store } = mk(tmp());
  assert.equal(store.add({ endpoint: "https://evil.com/x", p256dh: P, auth: A }), "bad");
  assert.equal(store.add(sub(1, "short")), "bad");
  assert.equal(store.add(sub(1, P, "short")), "bad");
  assert.equal(store.add(sub(1, P + "!", A)), "bad");
  assert.deepEqual(store.list(), []);
});

test("remove returns the count and writes once; unknown endpoints are ignored", () => {
  const writes: string[] = [];
  const d = tmp();
  const { store } = mk(d, { writer: (j) => void writes.push(j) });
  store.add(sub(1)); store.add(sub(2)); store.add(sub(3));
  writes.length = 0;
  assert.equal(store.remove([ep(1), ep(2), ep(99), "garbage"]), 2);
  assert.equal(writes.length, 1);
  assert.equal(store.remove([ep(99)]), 0);
  assert.equal(writes.length, 1); // nothing changed: no write
  assert.deepEqual(store.list().map((s) => s.endpoint), [ep(3)]);
});

test("removeAll empties and persists", () => {
  const d = tmp();
  const { store } = mk(d);
  store.add(sub(1)); store.add(sub(2));
  assert.equal(store.removeAll(), 2);
  assert.deepEqual(mk(d).store.list(), []);
  assert.equal(store.removeAll(), 0);
});

test("re-adding identical keys writes nothing", () => {
  const writes: string[] = [];
  const { store } = mk(tmp(), { writer: (j) => void writes.push(j) });
  store.add(sub(1));
  assert.equal(store.add(sub(1)), "ok");
  assert.equal(writes.length, 1);
});

test("a failing writer: failed, memory rolled back, no throw", () => {
  let fail = false;
  const { store } = mk(tmp(), { writer: () => { if (fail) throw new Error("disk"); } });
  assert.equal(store.add(sub(1)), "ok");
  fail = true;
  assert.equal(store.add(sub(2)), "failed");
  assert.equal(store.add(sub(1, "q".repeat(87))), "failed");
  assert.equal(store.remove([ep(1)]), 0);
  assert.equal(store.removeAll(), 0);
  assert.deepEqual(store.list(), [{ endpoint: ep(1), p256dh: P, auth: A, createdAt: store.list()[0].createdAt }]);
  assert.equal(store.list()[0].p256dh, P);
  fail = false;
  assert.equal(store.add(sub(2)), "ok");
});

const noContent = (lines: LogLine[], ...secrets: string[]): void => {
  const all = JSON.stringify(lines);
  for (const s of secrets) assert.equal(all.includes(s), false, `log leaks ${s}`);
};
const SECRET = "https://fcm.googleapis.com/fcm/send/SECRETENDPOINT";

test("a corrupt file gives an empty store and exactly one fixed-reason log line", () => {
  const d = tmp();
  writeFileSync(file(d), `{"v":1,"fingerprint":"${FP}","subs":[ ${SECRET}`);
  const { store, lines } = mk(d);
  assert.deepEqual(store.list(), []);
  assert.equal(lines.length, 1);
  noContent(lines, "SECRETENDPOINT", FP);
});

test("wrong shapes (array, wrong version) are corrupt", () => {
  for (const body of ["[]", "null", '{"v":2,"fingerprint":"fp-1234","subs":[]}', '{"v":1,"fingerprint":"fp-1234","subs":{}}']) {
    const d = tmp();
    writeFileSync(file(d), body);
    const { store, lines } = mk(d);
    assert.deepEqual(store.list(), []);
    assert.equal(lines.length, 1, body);
  }
});

test("a symlink, a FIFO and an oversize file give an empty store and one line", () => {
  const d1 = tmp();
  writeFileSync(join(d1, "real"), JSON.stringify({ v: 1, fingerprint: FP, subs: [{ ...sub(1), createdAt: 1 }] }));
  symlinkSync(join(d1, "real"), file(d1));
  const d2 = tmp();
  assert.equal(spawnSync("mkfifo", [file(d2)]).status, 0);
  const d3 = tmp();
  writeFileSync(file(d3), "x".repeat(129 * 1024));
  for (const d of [d1, d2, d3]) {
    const { store, lines } = mk(d);
    assert.deepEqual(store.list(), []);
    assert.equal(lines.length, 1);
  }
});

test("a fingerprint mismatch gives an empty store and one line; load writes nothing", () => {
  const d = tmp();
  const body = JSON.stringify({ v: 1, fingerprint: "other", subs: [{ ...sub(1), createdAt: 1 }] });
  writeFileSync(file(d), body);
  const writes: string[] = [];
  const { store, lines } = mk(d, { writer: (j) => void writes.push(j) });
  assert.deepEqual(store.list(), []);
  assert.equal(lines.length, 1);
  noContent(lines, "other", FP);
  assert.equal(writes.length, 0);
  assert.equal(readFileSync(file(d), "utf8"), body);
});

test("an on-disk file with 25 entries and one invalid loads as 20 valid; load does not write", () => {
  const d = tmp();
  const subs: unknown[] = [];
  subs.push({ endpoint: "https://evil.com/x", p256dh: P, auth: A, createdAt: 1 });
  subs.push({ ...sub("dup"), createdAt: 1 });
  subs.push({ ...sub("dup"), createdAt: 2 });
  for (let i = 0; i < 24; i++) subs.push({ ...sub(i), createdAt: 1 });
  subs.push(null, "x", 5);
  const body = JSON.stringify({ v: 1, fingerprint: FP, subs });
  writeFileSync(file(d), body);
  const { store, lines } = mk(d);
  assert.equal(store.list().length, 20);
  assert.equal(new Set(store.list().map((s) => s.endpoint)).size, 20);
  assert.equal(store.has("https://evil.com/x"), false);
  assert.equal(lines.length, 0);
  assert.equal(readFileSync(file(d), "utf8"), body);
});

test("an entry with a non-finite createdAt is dropped", () => {
  const d = tmp();
  writeFileSync(file(d), JSON.stringify({ v: 1, fingerprint: FP, subs: [{ ...sub(1), createdAt: "x" }, { ...sub(2), createdAt: 5 }] }));
  assert.deepEqual(mk(d).store.list().map((s) => s.endpoint), [ep(2)]);
});

test("endpoints that differ only by fragment are ONE subscription", () => {
  const { store } = mk(tmp());
  assert.equal(store.add({ endpoint: `${ep(1)}#a`, p256dh: P, auth: A }), "ok");
  assert.equal(store.add({ endpoint: `${ep(1)}#b`, p256dh: P, auth: A }), "ok");
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].endpoint, ep(1));
  assert.equal(store.has(`${ep(1)}#zzz`), true);
  assert.equal(store.remove([`${ep(1)}#c`]), 1);
});

const LOGIN_A = "a".repeat(64);
const LOGIN_B = "b".repeat(64);

test("[af2-edge A6-3] a subscription remembers its login key; reload keeps it and removeLogin removes only that login", () => {
  const d = tmp();
  const { store } = mk(d, { now: () => 123 });
  assert.equal(store.add(sub(1), LOGIN_A), "ok");
  assert.equal(store.add(sub(2), LOGIN_B), "ok");
  assert.equal(store.add(sub(3)), "ok"); // legacy subscription without a login
  assert.equal(store.list().find((x) => x.endpoint === ep(1))!.login, LOGIN_A);
  const again = mk(d).store;
  assert.equal(again.list().find((x) => x.endpoint === ep(1))!.login, LOGIN_A);
  assert.equal(again.list().find((x) => x.endpoint === ep(3))!.login, undefined);
  assert.equal(again.removeLogin(LOGIN_A), 1);
  assert.deepEqual(again.list().map((x) => x.endpoint).sort(), [ep(2), ep(3)].sort());
  assert.equal(again.removeLogin(LOGIN_A), 0);
  assert.equal(mk(d).store.has(ep(1)), false, "the removal persisted");
  assert.equal(mk(d).store.has(ep(2)), true);
  assert.equal(mk(d).store.has(ep(3)), true, "a legacy subscription is not removed by another login ending");
});

test("[af2-edge A6-3] rebinding a legacy subscription to a login writes once even with identical keys", () => {
  const writes: string[] = [];
  const d = tmp();
  const { store } = mk(d, { writer: (j) => void writes.push(j), now: () => 5 });
  assert.equal(store.add(sub(1)), "ok");
  assert.equal(writes.length, 1);
  assert.equal(store.add(sub(1), LOGIN_A), "ok");
  assert.equal(writes.length, 2, "a legacy subscription gets a login on push.add");
  assert.equal(store.list()[0]!.login, LOGIN_A);
  assert.equal(store.add(sub(1), LOGIN_A), "ok");
  assert.equal(writes.length, 2, "identical keys and login write nothing");
  assert.equal(store.add(sub(1), LOGIN_B), "ok");
  assert.equal(writes.length, 3, "a different login rebinds");
});

test("[af2-edge A6-3] an invalid stored login is dropped; a bad login argument is refused", () => {
  const { store } = mk(tmp());
  assert.equal(store.add(sub(1), "not-a-key"), "bad");
  assert.equal(store.list().length, 0);
  const d = tmp();
  writeFileSync(file(d), JSON.stringify({ v: 1, fingerprint: FP, subs: [{ ...sub(1), createdAt: 1, login: "zz" }, { ...sub(2), createdAt: 1, login: LOGIN_B }] }));
  assert.deepEqual(mk(d).store.list().map((x) => x.endpoint), [ep(2)]);
});

test("[af2-edge-r rev7] claim takes over a subscription bound to another login; same login is a no-op", () => {
  const d = tmp();
  const { store } = mk(d);
  assert.equal(store.add(sub(1), LOGIN_A), "ok");
  assert.equal(store.claim(ep(1), LOGIN_A), false, "the same login changes nothing");
  assert.equal(store.claim(ep(1), LOGIN_B), true, "a newer login takes the device over");
  assert.equal(store.list()[0]!.login, LOGIN_B);
  assert.equal(mk(d).store.list()[0]!.login, LOGIN_B, "the takeover persisted");
  assert.equal(store.add(sub(2)), "ok");
  assert.equal(store.claim(ep(2), LOGIN_A), true, "a legacy subscription still gets its login");
});
