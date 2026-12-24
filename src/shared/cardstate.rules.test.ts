// lc67 B4a rules: precedence pairs, lookback edge, hostile inputs, performance, purity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DONE_LOOKBACK_MS, WAITING_STUCK_MS, cardState, type CardStateInput } from "./cardstate.ts";
import type { AssignmentView } from "./assignview.ts";

const NOW = 1_700_000_000_000;
const av = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 5000, state: "open", recordedFor: false, ...over,
});
const inp = (over: Partial<CardStateInput> = {}): CardStateInput => ({ status: "idle", now: NOW, role: "backend", assigns: [], since: NOW, doneWindowMs: 600_000, ...over }); // done: just now
const valid = (s: ReturnType<typeof cardState>): void => {
  assert.ok(["working", "finished", "waiting", "idle", "needs", "paused", "unknown"].includes(s.variant), JSON.stringify(s));
  assert.ok(["current", "last", "next", "waiting", "needs", "available", "unavailable"].includes(s.line), JSON.stringify(s));
  assert.ok(["working", "needs", "finished", "idle", "waiting"].includes(s.bucket), JSON.stringify(s));
};

test("constants", () => {
  assert.equal(WAITING_STUCK_MS, 15 * 60_000);
  assert.equal(DONE_LOOKBACK_MS, 24 * 3_600_000);
});

test("precedence pairs: blocked beats paused/wait; paused beats wait; wait beats working; working beats reportedDone; done beats open; unknown+open", () => {
  const open = av({ dependsOn: ["d1"] });
  const dep = av({ task: "d1", worker: "frontend" });
  const wait = { on: "lead", text: "x", since: NOW - 100 };
  const bp = cardState(inp({ status: "blocked", providerPausedUntil: NOW + 1000 }));
  assert.equal(bp.variant, "needs");
  assert.deepEqual(bp.paused, { until: NOW + 1000, kind: "neutral" });
  const bw = cardState(inp({ status: "blocked", assigns: [open, dep], wait }));
  assert.equal(bw.variant, "needs");
  assert.equal("waitingFor" in bw, false);
  const pw = cardState(inp({ status: "idle", assigns: [dep], wait, providerPausedUntil: NOW + 1000 }));
  assert.equal(pw.variant, "paused");
  assert.equal(pw.paused?.kind, "waiting");
  assert.equal("waitingFor" in pw, false);
  const ww = cardState(inp({ status: "working", assigns: [open, dep] }));
  assert.equal(ww.variant, "waiting");
  assert.equal("task" in ww, false);
  const wr = cardState(inp({ status: "working", assigns: [av()], reportedDone: { task: "t1", at: NOW } }));
  assert.equal(wr.variant, "working");
  assert.equal(wr.reportedDone, true);
  const dow = cardState(inp({ status: "done", assigns: [av(), av({ task: "d2", state: "done", doneAt: NOW - 1 })] }));
  assert.equal(dow.line, "current");
  assert.equal(dow.task!.task, "t1");
  const unk = cardState(inp({ status: "unknown", assigns: [av()] }));
  assert.equal(unk.variant, "unknown");
  assert.equal(unk.line, "next");
});

test("lookback edge: exactly 24 h counts, 1 ms over does not; done status ignores lookback", () => {
  const exact = av({ state: "done", at: NOW - 1000, doneAt: NOW - DONE_LOOKBACK_MS });
  const over = av({ state: "done", at: NOW - 1000, doneAt: NOW - DONE_LOOKBACK_MS - 1 });
  assert.equal(cardState(inp({ assigns: [exact] })).line, "last");
  assert.deepEqual(cardState(inp({ assigns: [over] })), { variant: "idle", line: "available", bucket: "idle", completed: { title: "Title", at: over.doneAt! } }); // lc94: 7 days for that line only
  assert.equal(cardState(inp({ status: "done", assigns: [over] })).line, "last");
});

test("hostile NaN/negative inputs never throw and return valid states; invalid pauses/waits ignored", () => {
  const bad = [
    inp({ now: NaN }), inp({ now: -1 }), inp({ status: "weird" as never }),
    inp({ status: "idle", providerPausedUntil: NaN }), inp({ status: "idle", providerPausedUntil: -1 }),
    inp({ status: "idle", assigns: [av()], wait: { on: "lead", text: "x", since: NaN } }),
    inp({ status: "idle", assigns: [av()], wait: { on: "lead", text: "x", since: -1 } }),
    inp({ status: "idle", assigns: [av()], relaunchedAt: NaN }),
    inp({ status: "idle", assigns: [av()], startedAt: NaN }),
    inp({ status: "working", assigns: [av()], startedAt: -1 }),
    inp({ status: "working", assigns: [av()], reportedDone: { task: "t1", at: NaN } }),
    inp({ status: "idle", assigns: [av({ at: NaN as never, task: "x" })] }),
  ];
  for (const i of bad) {
    let s;
    assert.doesNotThrow(() => { s = cardState(i); });
    valid(s!);
    assert.equal(s!.paused?.kind === "waiting" && !(Number.isFinite(i.now) && i.now >= 0), false, "no waiting pause on bad now");
  }
  assert.equal(cardState(inp({ status: "idle", providerPausedUntil: NaN })).variant, "idle");
  assert.equal(cardState(inp({ status: "idle", providerPausedUntil: -1 })).variant, "idle");
  assert.equal(cardState(inp({ status: "idle", wait: { on: "lead", text: "x", since: -1 } })).variant, "idle");
  assert.equal(cardState(inp({ status: "weird" as never })).variant, "unknown");
  const nanRelaunch = cardState(inp({ status: "idle", assigns: [av()], relaunchedAt: NaN }));
  assert.equal(nanRelaunch.task?.task, "t1", "non-finite relaunch ignored");
});

test("100 assigns performance bound (< 50 ms)", () => {
  const assigns = Array.from({ length: 100 }, (_, i) => av({ task: `t${i}`, at: NOW - 10000 + i, state: i % 3 === 0 ? "done" : "open", ...(i % 3 === 0 ? { doneAt: NOW - 100 + i } : {}) }));
  const i = inp({ status: "working", assigns });
  const t0 = performance.now();
  for (let k = 0; k < 10; k++) cardState(i);
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `10 calls took ${ms} ms`);
});

test("purity: deep-frozen input is not mutated and result is stable", () => {
  const a = Object.freeze({ ...av({ dependsOn: ["d1"], summary: "S" }) });
  const d = Object.freeze({ ...av({ task: "d1", worker: "frontend" }) });
  const arr = Object.freeze([a, d]);
  const wait = Object.freeze({ on: "lead", text: "x", since: NOW - 500 });
  const i = Object.freeze({ status: "working", now: NOW, role: "backend", assigns: arr, runningTask: "t1", wait, providerPausedUntil: NOW + 1000, startedAt: NOW - 100, reportedDone: Object.freeze({ task: "t1", at: NOW - 100 }) });
  const r1 = cardState(i);
  const r2 = cardState(i);
  assert.deepEqual(r1, r2);
  assert.equal(r1.variant, "waiting", "wait beats working; neutral paused attached");
  assert.deepEqual(r1.paused, { until: NOW + 1000, kind: "neutral" });
});
