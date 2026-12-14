// The activity store (activity feed spec, T2): a memory ring of the last 500 events backed
// by events.jsonl, seq continuation with the torn-line rule, the count rewrite, the
// unreadable-startup refusal, memory-only snapshots and the listener set. Fake clock.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityStore, type ActivityStore } from "./activitystore.ts";
import { activityDir, appendActivityLine } from "./activityfile.ts";
import { encodeActivityLine, type ActivityDraft } from "../shared/activity.ts";

const homes: string[] = [];
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-actstore-"));
  homes.push(d);
  return d;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const draft = (over: Partial<ActivityDraft> = {}): ActivityDraft => ({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1", ...over }) as ActivityDraft;
const fileOf = (h: string): string => join(activityDir(h), "events.jsonl");
const lines = (h: string): string[] => readFileSync(fileOf(h), "utf8").split("\n").filter((l) => l.length > 0);

test("seq 1, 2, 3 in order; a second store on the same home continues", () => {
  const h = home();
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.equal(s.append(draft()), 1);
  assert.equal(s.append(draft()), 2);
  assert.equal(s.append(draft()), 3);
  assert.equal(s.snapshot().newest, 3);
  const again = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.equal(again.append(draft()), 4, "max valid + 1");
  assert.equal(again.snapshot().newest, 4);
});

test("1200 appends: newest 1200, 200 in the snapshot, the file <= 1000 lines ending at seq 1200; modes", () => {
  const h = home();
  const oldUmask = process.umask(0o000);
  let seq = 0;
  try {
    const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
    for (let i = 0; i < 1200; i++) seq = s.append(draft())!;
    assert.equal(seq, 1200);
    const snap = s.snapshot();
    assert.equal(snap.newest, 1200);
    assert.equal(snap.events.length, 200, "the snapshot lists the last 200");
    assert.equal(snap.events[0]!.seq, 1001);
    assert.equal(snap.events[199]!.seq, 1200);
    const file = lines(h);
    assert.ok(file.length <= 1000, `the count rewrite ran: ${file.length} lines`);
    assert.equal(file[file.length - 1], encodeActivityLine({ v: 1, seq: 1200, ts: 1_000, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" })!);
    assert.equal(lstatSync(activityDir(h)).mode & 0o777, 0o700);
    assert.equal(lstatSync(fileOf(h)).mode & 0o777, 0o600);
  } finally {
    process.umask(oldUmask);
  }
});

test("no age trim: a store created 15 days later still loads the events and continues the seq", () => {
  const h = home();
  const a = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  a.append(draft());
  a.append(draft());
  const b = createActivityStore({ home: h, now: () => 1_000 + 15 * 24 * 3600_000, log: () => {} });
  assert.equal(b.snapshot().events.length, 2, "nothing was age-trimmed");
  assert.equal(b.append(draft()), 3);
});

test("a torn last line: the rest loads, the next append never reuses the torn seq, a third store reads it back", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const e = (n: number) => encodeActivityLine({ v: 1, seq: n, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!;
  writeFileSync(fileOf(h), [e(1), e(2), e(3), '{"v":1,"seq":4,"ts":1,"kind":"blocked","outc'].join("\n"), { mode: 0o600 });
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.deepEqual(s.snapshot().events.map((x) => x.seq), [1, 2, 3]);
  assert.equal(s.append(draft()), 5, "the torn seq 4 is never reused");
  const third = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.deepEqual(third.snapshot().events.map((x) => x.seq), [1, 2, 3, 5], "read back intact");
});

test("hostile lines are dropped: non-increasing seq, an invalid kind, an extra key, 513 bytes, garbage only", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const e = (n: number) => encodeActivityLine({ v: 1, seq: n, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!;
  const hostile = [
    e(1),
    e(1), // a duplicate seq is dropped
    "not json at all", // garbage
    `{"v":1,"seq":5,"ts":1,"kind":"nope","outcome":"pushed"}`,
    `{"v":1,"seq":6,"ts":1,"kind":"blocked","outcome":"pushed","session":"sess-a","tab":"w1:t1","pane":"w1:p1","extra":1}`,
    `{"v":1,"seq":7,"ts":1,"kind":"blocked","outcome":"pushed","session":"${"a".repeat(480)}","tab":"w1:t1","pane":"w1:p1"}`, // over 512 B
    e(9),
  ];
  writeFileSync(fileOf(h), hostile.join("\n") + "\n", { mode: 0o600 });
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.deepEqual(s.snapshot().events.map((x) => x.seq), [1, 9]);
  assert.equal(s.append(draft()), 10, "the seq continues after the highest VALID line");
  // a garbage-only file: empty, next seq 1
  const h2 = home();
  mkdirSync(activityDir(h2), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h2), "garbage that is not json\n{}\n[]\n", { mode: 0o600 });
  const s2 = createActivityStore({ home: h2, now: () => 1_000, log: () => {} });
  assert.deepEqual(s2.snapshot(), { events: [], newest: 0 });
  assert.equal(s2.append(draft()), 1);
});

test("a 1.5 MiB file loads only from its tail and never blocks", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parts: string[] = [];
  for (let i = 1; i <= 12_000; i++) parts.push(encodeActivityLine({ v: 1, seq: i, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!);
  writeFileSync(fileOf(h), parts.join("\n") + "\n", { mode: 0o600 });
  const t0 = Date.now();
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.ok(Date.now() - t0 < 500, "the load is bounded by the 1 MiB read cap");
  assert.equal(s.snapshot().newest, 12_000);
  assert.equal(s.append(draft()), 12_001);
  assert.ok(lines(h).length <= 500, "a tailed file is over the rewrite threshold: ONE append brings it back into the ring size");
});

test("refusals: a symlinked dir, a loose dir, a symlinked or FIFO file -> undefined, one fixed audit line, no path, no throw", () => {
  const one = (plant: (dir: string, h: string) => void): string[] => {
    const h = home();
    const logs: string[] = [];
    const log = (event: string, fields: Record<string, string | number>): void => { logs.push(JSON.stringify({ event, ...fields })); };
    plant(activityDir(h), h);
    const s = createActivityStore({ home: h, now: () => 1_000, log });
    assert.equal(s.append(draft()), undefined, "the append is refused");
    return logs;
  };
  // the dir replaced by a symlink
  const outside = mkdtempSync(join(tmpdir(), "hw-act-out-"));
  const l1 = one((dir) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); rmSync(dir, { recursive: true, force: true }); symlinkSync(outside, dir); });
  assert.equal(l1.length, 1, "one audit line");
  assert.ok(l1[0]!.includes("activity_write_failed"), l1[0]);
  assert.ok(!l1[0]!.includes("/tmp"), "no path in the line");
  assert.equal(readdirSync(outside).length, 0, "nothing was written through the symlink");
  // a loose dir
  const l2 = one((dir) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o755); });
  assert.ok(l2[0]!.includes("activity_write_failed"));
  // the FILE is a symlink
  const l3 = one((dir, h) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(join(h, "outside"), "x"); symlinkSync(join(h, "outside"), join(dir, "events.jsonl")); });
  assert.equal(l3.length, 1);
  // a FIFO named events.jsonl: no hang
  const l4 = one((dir) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); assert.equal(spawnSync("mkfifo", [join(dir, "events.jsonl")]).status, 0); });
  assert.equal(l4.length, 1);
  // a read-only dir (skipped as root): refused, and after the chmod the next append works with the NEXT seq
  if (process.getuid?.() !== 0) {
    const h5 = home();
    const logs5: string[] = [];
    const log5 = (event: string, fields: Record<string, string | number>): void => { logs5.push(JSON.stringify({ event, ...fields })); };
    const dir5 = activityDir(h5);
    mkdirSync(dir5, { recursive: true, mode: 0o700 });
    const s5 = createActivityStore({ home: h5, now: () => 1_000, log: log5 });
    assert.equal(s5.append(draft()), 1);
    chmodSync(dir5, 0o000); // no permission at all: ensureIdeasDir refuses (appending to an existing file would ignore a mere r-x dir)
    assert.equal(s5.append(draft()), undefined, "the unusable dir refuses");
    assert.equal(logs5.length, 1);
    chmodSync(dir5, 0o700);
    assert.equal(s5.append(draft()), 2, "the counter was unchanged during the failure");
  }
});

test("an unreadable log at startup: appends refused with code 'unread' until a read succeeds; never seq 1 over a file", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let i = 1; i <= 3; i++) appendActivityLine(dir, encodeActivityLine({ v: 1, seq: i, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!);
  chmodSync(fileOf(h), 0o000);
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (e, f) => logs.push(JSON.stringify({ e, ...f })) });
  assert.equal(s.append(draft()), undefined, "refused while unreadable");
  assert.ok(logs.some((l) => l.includes("activity_write_failed") && l.includes('"code":"unread"')), JSON.stringify(logs));
  chmodSync(fileOf(h), 0o600);
  assert.equal(s.append(draft()), 4, "file max + 1 after the read succeeds, never 1");
});

test("nothing is created without an append; snapshots are memory-only", () => {
  const h = home();
  createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.ok(!existsSync(activityDir(h)), "no activity directory at startup");
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  s.append(draft());
  s.append(draft());
  rmSync(fileOf(h));
  const snap = s.snapshot();
  assert.equal(snap.events.length, 2, "the snapshot never reads the file");
  assert.equal(snap.newest, 2);
});

test("listeners: newest after each successful append, never after a failure; a throw never breaks; unsubscribe twice", () => {
  const h = home();
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  const seen: number[] = [];
  const seen2: number[] = [];
  s.onEvent(() => { throw new Error("first listener throws"); });
  const un1 = s.onEvent((n: number) => { seen.push(n); });
  const un2 = s.onEvent((n: number) => { seen2.push(n); });
  assert.equal(s.append(draft()), 1);
  assert.equal(s.append(draft()), 2);
  assert.deepEqual(seen, [1, 2], "the throwing sibling never broke it");
  assert.deepEqual(seen2, [1, 2]);
  // a failed append fires no listener (an unusable dir mode: appending to an existing file ignores a mere r-x dir)
  chmodSync(activityDir(h), 0o000);
  assert.equal(s.append(draft()), undefined);
  chmodSync(activityDir(h), 0o700);
  assert.deepEqual(seen, [1, 2], "no listener call for the failed append");
  un1();
  un1(); // idempotent
  un2();
  assert.equal(s.append(draft()), 3);
  assert.deepEqual(seen, [1, 2], "unsubscribed");
  assert.deepEqual(seen2, [1, 2], "unsubscribed");
});

test("a partial write bumps the seq counter (never reused) and leaves memory unchanged", () => {
  const h = home();
  const logs: string[] = [];
  let partial = true;
  const s = createActivityStore({
    home: h, now: () => 1_000, log: (e, f) => logs.push(JSON.stringify({ e, ...f })),
    appendLine: (dir, line) => {
      if (partial) { partial = false; return "partial"; }
      return appendActivityLine(dir, line);
    },
  });
  assert.equal(s.append(draft()), undefined, "a partial write is a failed append");
  assert.equal(s.snapshot().newest, 0, "memory unchanged");
  assert.equal(s.append(draft()), 2, "seq 1 was consumed by the partial write: the next is 2");
  assert.equal(s.snapshot().newest, 2);
  assert.ok(logs.some((l) => l.includes("activity_write_failed")), "the failure is audited");
});

// --- the secrev fix: seq exhaustion, the failed rewrite, a throwing audit sink ---------------------

test("a planted seq at SEQ_MAX starts a FRESH log (load path): the ring clears, the next append is 1, one seq_wrap line", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const e = (n: number) => encodeActivityLine({ v: 1, seq: n, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!;
  writeFileSync(fileOf(h), [e(1), e(2), e(2 ** 31 - 1)].join("\n") + "\n", { mode: 0o600 });
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (ev, f) => logs.push(JSON.stringify({ ev, ...f })) });
  assert.deepEqual(s.snapshot(), { events: [], newest: 0 }, "the exhausted log was replaced by a fresh one");
  assert.equal(readFileSync(fileOf(h), "utf8"), "", "the file was rewritten empty");
  assert.ok(logs.some((l) => l.includes("activity_write_failed") && l.includes('"code":"seq_wrap"')), JSON.stringify(logs));
  assert.equal(s.append(draft()), 1, "the fresh log starts at 1");
});

test("the append path wraps too: an append that lands ON SEQ_MAX makes the NEXT append start a fresh log", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const e = (n: number) => encodeActivityLine({ v: 1, seq: n, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!;
  writeFileSync(fileOf(h), e(2 ** 31 - 2) + "\n", { mode: 0o600 });
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (ev, f) => logs.push(JSON.stringify({ ev, ...f })) });
  assert.equal(s.append(draft()), 2 ** 31 - 1, "the last usable seq");
  assert.equal(s.snapshot().newest, 2 ** 31 - 1);
  assert.equal(s.append(draft()), 1, "past the ceiling: the fresh log starts at 1");
  assert.equal(s.snapshot().events.length, 1, "the ring was cleared by the wrap");
  assert.ok(logs.some((l) => l.includes('"code":"seq_wrap"')), "one seq_wrap line");
});

test("a failed count rewrite is audited and retried; a r-x dir lets appends through but refuses the temp", () => {
  if (process.getuid?.() === 0) return; // skipped as root
  const h = home();
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (ev, f) => logs.push(JSON.stringify({ ev, ...f })) });
  for (let i = 0; i < 1001; i++) assert.equal(s.append(draft()), i + 1); // the rewrite at #1001 already ran: the file holds the 500-line ring
  chmodSync(activityDir(h), 0o500); // appends reach the EXISTING file; the temp "wx" cannot be created
  for (let i = 0; i < 501; i++) assert.equal(s.append(draft()), 1002 + i); // fileLines grows back to 1000, appends fine
  const seq = s.append(draft()); // fileLines 1001: the rewrite attempt fails on the r-x dir
  assert.equal(seq, 1503, "the append itself still works");
  assert.ok(logs.some((l) => l.includes('"code":"rewrite"')), "the failed rewrite is visible");
  chmodSync(activityDir(h), 0o700);
  assert.equal(s.append(draft()), 1504);
  assert.ok(lines(h).length <= 500, "the recovered rewrite brought the file back into the ring size");
});

test("a throwing audit sink never escapes append: successes return seqs, failures return undefined", () => {
  const h = home();
  const boom = (): never => { throw new Error("sink bug"); };
  const s = createActivityStore({ home: h, now: () => 1_000, log: boom });
  assert.equal(s.append(draft()), 1, "a healthy append never touches the sink");
  chmodSync(activityDir(h), 0o000); // an unusable dir: failLog must swallow the sink throw too
  assert.equal(s.append(draft()), undefined, "no throw out of a failed append");
  chmodSync(activityDir(h), 0o700);
  assert.equal(s.append(draft()), 2);
});

// --- [lc48] clear: the whole log is deleted once, the numbering restarts at 1 --------------------

test("lc48 clear: ring and file emptied, newest 0, the numbering restarts at 1, listeners get 0, a thrower never breaks", () => {
  const h = home();
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  assert.equal(s.append(draft()), 1);
  assert.equal(s.append(draft()), 2);
  const seen: number[] = [];
  s.onEvent(() => { throw new Error("boom"); });
  const un2 = s.onEvent((n: number) => seen.push(n));
  assert.equal(s.clear(), "ok");
  assert.deepEqual(s.snapshot(), { events: [], newest: 0 }, "the ring is empty");
  assert.equal(readFileSync(fileOf(h), "utf8"), "", "the file is empty");
  assert.deepEqual(seen, [0], "the listeners were told newest 0");
  assert.equal(s.append(draft()), 1, "the emptied log starts at 1: the clients' cursors went to 0 on the head 0, so one new event counts as one");
  assert.equal(s.snapshot().newest, 1);
  assert.deepEqual(s.snapshot().events.map((x) => x.seq), [1]);
  un2();
});

test("lc48 clear on an empty or missing log is a no-op: no write, no broadcast", () => {
  const h = home(); // no dir, no file: the store never created one
  const s = createActivityStore({ home: h, now: () => 1_000, log: () => {} });
  const seen: number[] = [];
  s.onEvent((n: number) => seen.push(n));
  assert.equal(s.clear(), "empty");
  assert.equal(existsSync(fileOf(h)), false, "nothing was written");
  assert.deepEqual(seen, [], "nobody was told");
  assert.equal(s.append(draft()), 1, "the fresh log starts at 1");
  assert.equal(s.clear(), "ok", "positive control: a log with an entry is cleared and announced");
  assert.deepEqual(seen, [1, 0]);
  assert.equal(s.clear(), "empty", "and a second clear is a no-op again");
});

test("lc48 a failed clear leaves the memory unchanged and reports failed with one fixed audit line", () => {
  if (process.getuid?.() === 0) return; // skipped as root
  const h = home();
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (ev, f) => logs.push(JSON.stringify({ ev, ...f })) });
  assert.equal(s.append(draft()), 1);
  assert.equal(s.append(draft()), 2);
  chmodSync(activityDir(h), 0o000); // the temp for the empty rewrite cannot be created
  assert.equal(s.clear(), "failed");
  assert.deepEqual(s.snapshot().events.map((x) => x.seq), [1, 2], "memory unchanged");
  assert.equal(s.snapshot().newest, 2);
  assert.ok(logs.some((l) => l.includes("activity_write_failed") && l.includes('"code":"clear"')), JSON.stringify(logs));
  assert.ok(!logs.join("\n").includes("/tmp"), "no path in the line");
  chmodSync(activityDir(h), 0o700);
  assert.equal(s.clear(), "ok", "the retry works");
  assert.equal(s.append(draft()), 1, "the retry restarted the numbering");
});

test("lc48 a bad store is recovered by a successful clear (the one recovery path a bad store has)", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let i = 1; i <= 3; i++) appendActivityLine(dir, encodeActivityLine({ v: 1, seq: i, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" } as never)!);
  chmodSync(fileOf(h), 0o000); // the startup read fails: the store is bad
  const logs: string[] = [];
  const s = createActivityStore({ home: h, now: () => 1_000, log: (ev, f) => logs.push(JSON.stringify({ ev, ...f })) });
  assert.equal(s.append(draft()), undefined, "refused while bad");
  assert.ok(logs.some((l) => l.includes('"code":"unread"')));
  chmodSync(fileOf(h), 0o600);
  assert.equal(s.clear(), "ok", "the successful empty rewrite also clears bad");
  assert.deepEqual(s.snapshot(), { events: [], newest: 0 });
  assert.equal(readFileSync(fileOf(h), "utf8"), "");
  assert.equal(s.append(draft()), 1, "the emptied log starts fresh at 1 (nextSeq stays >= 1, never a reuse)");
  assert.equal(s.append(draft()), 2);
});
