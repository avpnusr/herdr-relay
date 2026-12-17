// The activity recorder (activity feed spec, T2): the quiet-log brakes in the A1 order
// (key check -> budget take -> append -> set the key ONLY on success) and the ONE wiring
// helper `activityFor`. `pushed` is never braked; the brakes never touch anything outside
// the recorder. Fake clock throughout.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activityFor, createActivityRecorder, type ActivityRecord } from "./activityrecorder.ts";
import { createActivityStore } from "./activitystore.ts";
import type { ActivityDraft } from "../shared/activity.ts";

const homes: string[] = [];
const home = (): string => {
  const d = tmpDir("hw-actrec-");
  homes.push(d);
  return d;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const quietBlocked = (key: string, outcome: "snooze" | "quiet_hours" = "snooze"): ActivityDraft =>
  ({ kind: "blocked", outcome, session: key, tab: "w1:t1", pane: "w1:p1" }) as ActivityDraft; // the brake key varies through the session
const pushed = (): ActivityDraft => ({ kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" }) as ActivityDraft;
const quietUsage = (window: string): ActivityDraft => ({ kind: "usage", outcome: "quiet_hours", window, pct: 90 }) as ActivityDraft;
const mk = (o: { now: () => number } ): { record: ActivityRecord; logs: string[]; store: ReturnType<typeof createActivityStore> } => {
  const logs: string[] = [];
  const h = home();
  const store = createActivityStore({ home: h, now: o.now, log: (e, f) => logs.push(JSON.stringify({ e, ...f })) });
  const record = createActivityRecorder({ store, now: o.now, audit: (e, f) => logs.push(JSON.stringify({ e, ...f })) });
  return { record, logs, store };
};

test("pushed is never braked: 100 in one minute all get seqs, no audit line", () => {
  const t = { v: 1_000 };
  const { record, logs, store } = mk({ now: () => t.v });
  for (let i = 0; i < 100; i++) assert.equal(record(pushed()), i + 1, `pushed ${i}`);
  assert.equal(store.snapshot().newest, 100);
  assert.deepEqual(logs, [], "nothing was dropped, nothing logged");
});

test("the same quiet key twice within 10 minutes: the second is braked, stored once, one drop line", () => {
  const t = { v: 1_000 };
  const { record, logs, store } = mk({ now: () => t.v });
  assert.equal(record(quietBlocked("a")), 1, "the first is stored");
  assert.equal(record(quietBlocked("a")), undefined, "the same key within 10 min is braked");
  t.v += 5 * 60_000;
  assert.equal(record(quietBlocked("a")), undefined, "still braked at +5 min");
  const drops = logs.filter((l) => l.includes("activity_dropped"));
  assert.equal(drops.length, 2, "one drop line per minute per why: two calls five minutes apart");
  assert.ok(drops.every((l) => l.includes('"why":"key"')), "the fixed why word");
  t.v += 6 * 60_000; // past the 10-minute key expiry
  assert.equal(record(quietBlocked("a")), 2, "at +11 min the key is accepted again");
  assert.equal(store.snapshot().events.length, 2);
});

test("a different pane key and a different window key are independent", () => {
  const t = { v: 1_000 };
  const { record } = mk({ now: () => t.v });
  assert.equal(record(quietBlocked("a")), 1);
  assert.equal(record(quietBlocked("b")), 2, "a different pane key is not braked");
  assert.equal(record(quietUsage("claude5h")), 3, "the usage key space is separate");
  assert.equal(record(quietUsage("claude5h")), undefined, "the same window is braked");
  assert.equal(record(quietUsage("ollamaWeek")), 4);
});

test("the global quiet budget: 50 distinct keys in one minute -> exactly 30 stored, ONE budget drop line", () => {
  const t = { v: 1_000 };
  const { record, logs, store } = mk({ now: () => t.v });
  let stored = 0;
  for (let i = 0; i < 50; i++) if (record(quietBlocked(`k${i}`)) !== undefined) stored++;
  assert.equal(stored, 30, "the per-minute budget is 30");
  assert.equal(store.snapshot().events.length, 30);
  const drops = logs.filter((l) => l.includes("activity_dropped"));
  assert.equal(drops.length, 1, "one line per minute per why");
  assert.ok(drops[0]!.includes('"why":"budget"'));
  // a pushed row between them still gets its seq
  assert.equal(record(pushed()), 31);
  // once the budget recovers (before the 10-minute key expiry), a BUDGET-braked key is accepted: it was never stored, so its key was never set
  t.v += 61 * 1000;
  assert.equal(record(quietBlocked("k49")), 32, "k49 was braked by the budget, so its key was never set");
});

test("the hour budget: the 201st quiet row within an hour is braked", () => {
  const t = { v: 1_000 };
  const { record, logs } = mk({ now: () => t.v });
  let stored = 0;
  for (let i = 0; i < 210; i++) {
    t.v += 2501; // under 30 per minute, all inside one hour
    if (record(quietBlocked(`h${i}`)) !== undefined) stored++;
  }
  assert.equal(stored, 200, "the per-hour budget is 200");
  assert.ok(logs.some((l) => l.includes('"why":"budget"')), "the brake is visible");
});

test("a failed append does not set the key: the same quiet row is retried and stored", () => {
  const t = { v: 1_000 };
  const logs: string[] = [];
  const h = home();
  const real = createActivityStore({ home: h, now: () => t.v, log: (e, f) => logs.push(JSON.stringify({ e, ...f })) });
  let fail = true;
  const stub = {
    append: (d: ActivityDraft): number | undefined => {
      if (fail) { fail = false; return undefined; } // the write fails: the key must NOT be set
      return real.append(d);
    },
  };
  const record = createActivityRecorder({ store: stub, now: () => t.v, audit: (e, f) => logs.push(JSON.stringify({ e, ...f })) });
  assert.equal(record(quietBlocked("a")), undefined, "the append failed");
  assert.equal(record(quietBlocked("a")), 1, "the key was not set: the retry is stored");
});

test("activityFor: record returns the seq the store shows; the audit carries only fixed words", () => {
  const t = { v: 1_000 };
  const logs: string[] = [];
  const audit = { log: (event: string, fields?: Record<string, string | number>): void => { logs.push(JSON.stringify({ event, ...fields })); } };
  const { store, record } = activityFor(home(), audit, () => t.v);
  assert.equal(record(pushed()), 1);
  assert.equal(record(quietBlocked("a")), 2);
  assert.equal(record(quietBlocked("a")), undefined, "the brakes are wired through activityFor too");
  assert.equal(store.snapshot().newest, 2);
  assert.deepEqual(store.snapshot().events.map((e) => e.seq), [1, 2]);
  assert.deepEqual(logs.filter((l) => !l.includes("activity_dropped")), [], "a healthy path logs nothing");
  const drops = logs.filter((l) => l.includes("activity_dropped"));
  assert.ok(drops.length <= 1 && (drops.length === 0 || drops[0]!.includes('"why":"key"')), "only the fixed why words");
});

test("a throwing audit sink never escapes the recorder: pushed rows store, braked rows return undefined", () => {
  const t = { v: 1_000 };
  const logs: string[] = [];
  const boom = (event: string): never => { throw new Error("sink bug"); };
  const h = home();
  const store = createActivityStore({ home: h, now: () => t.v, log: boom });
  const record = createActivityRecorder({ store, now: () => t.v, audit: boom });
  assert.equal(record(pushed()), 1, "a pushed row stores even with a dead sink");
  assert.equal(record(quietBlocked("a")), 2, "a quiet row stores");
  assert.equal(record(quietBlocked("a")), undefined, "the braked duplicate returns undefined, no throw");
  assert.equal(store.snapshot().newest, 2);
});
