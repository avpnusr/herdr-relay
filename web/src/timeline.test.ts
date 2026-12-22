import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { diagEnv } from "./diag.ts";
import { TIMELINE_ANSWER_MS, TIMELINE_POLL_MS, setTimelineRange, startTimeline, timelineRange, timelineSnapshot, timelineState } from "./timeline.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport, timelineHooks } from "./store.ts";
import { isReplayable } from "./ws.ts";

const GOOD: TimelineAnswer = {
  from: 1_000, to: 90_000_000, partial: false, reading: false, skipped: 0,
  lanes: [{ group: "team", role: "lead", bars: [{ s: 2_000, e: 9_000, n: 2, usd: 0.5, model: "claude-opus-4" }], marks: [{ ts: 5_000, kind: "blocked" }] }],
  links: [],
};
const raw = (a: unknown) => applyServerMsg({ t: "timeline", ...(a as object) } as never);
const reply = (o: Partial<TimelineAnswer> = {}) => raw({ ...GOOD, ...o });

let sent: ClientMsg[];
let visible: boolean;
let visListeners: Set<() => void>;
let connectionUp = true;
const origEnv = { ...diagEnv };
const asks = () => sent.filter((m) => m.t === "timeline.get").length;
const setVisible = (v: boolean) => { visible = v; for (const f of [...visListeners]) f(); };

beforeEach(() => {
  resetOnLogout();
  sent = [];
  visible = true;
  visListeners = new Set();
  diagEnv.visible = () => visible;
  diagEnv.onChange = (fn) => { visListeners.add(fn); return () => { visListeners.delete(fn); }; };
  mock.timers.enable({ apis: ["setTimeout"] });
  connectionUp = true;
  setTransport({ send: (m) => { if (connectionUp) sent.push(m); return connectionUp; } });
  setConnection("up");
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); Object.assign(diagEnv, origEnv); });

test("asks at once for the current range; the answer is the snapshot with its range and the state goes idle", () => {
  const dispose = startTimeline();
  assert.deepEqual(sent, [{ t: "timeline.get", range: "today" }]);
  assert.equal(timelineState.get(), "waiting");
  reply();
  assert.deepEqual(timelineSnapshot.get()?.answer, GOOD);
  assert.equal(timelineSnapshot.get()?.range, "today");
  assert.equal(timelineState.get(), "idle");
  dispose();
});

test("polls every 30 s once the answer is in", () => {
  const dispose = startTimeline();
  reply();
  mock.timers.tick(TIMELINE_POLL_MS - 1);
  assert.equal(asks(), 1, "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(asks(), 2);
  dispose();
});

test("a range change asks at once for the new range and drops a snapshot of the OLD range; the same range keeps it", () => {
  const dispose = startTimeline();
  reply();
  setTimelineRange("today");
  assert.equal(asks(), 1, "same range: no new ask");
  assert.ok(timelineSnapshot.get() !== undefined);
  setTimelineRange("7d");
  assert.deepEqual(sent.at(-1), { t: "timeline.get", range: "7d" });
  assert.equal(timelineRange.get(), "7d");
  assert.equal(timelineSnapshot.get(), undefined, "the old range's picture is not shown under the new chip");
  dispose();
});

test("a LATE answer of another range is ignored: the old reply is not shown as the new range", () => {
  const dispose = startTimeline();
  setTimelineRange("30d"); // the "today" ask is still unanswered
  assert.equal(asks(), 2);
  reply({ to: 1_111 }); // answers "today": late
  assert.equal(timelineSnapshot.get(), undefined, "ignored");
  assert.equal(timelineState.get(), "waiting", "the 30d ask is still open");
  reply({ to: 2_222 }); // answers "30d"
  assert.equal(timelineSnapshot.get()?.answer.to, 2_222);
  assert.equal(timelineSnapshot.get()?.range, "30d");
  assert.equal(timelineState.get(), "idle");
  dispose();
});

test("answers that settle in order keep working after a switch back and forth", () => {
  const dispose = startTimeline();
  setTimelineRange("7d");
  setTimelineRange("today");
  reply({ to: 1_001 }); // today (first ask): current range is today again
  assert.equal(timelineSnapshot.get()?.answer.to, 1_001);
  reply({ to: 1_002 }); // 7d: stale
  assert.equal(timelineSnapshot.get()?.answer.to, 1_001);
  reply({ to: 1_003 }); // today again
  assert.equal(timelineSnapshot.get()?.answer.to, 1_003);
  assert.equal(timelineState.get(), "idle");
  dispose();
});

test("the in-flight guard: hidden -> visible while an ask waits never sends a second ask", () => {
  const dispose = startTimeline();
  mock.timers.tick(TIMELINE_ANSWER_MS - 1);
  setVisible(false);
  setVisible(true);
  assert.equal(asks(), 1);
  reply();
  setVisible(false);
  setVisible(true);
  assert.equal(asks(), 2, "positive control: with nothing in flight the same event asks");
  dispose();
});

test("hidden pauses the loop; visible again asks at once", () => {
  const dispose = startTimeline();
  reply();
  setVisible(false);
  mock.timers.tick(TIMELINE_POLL_MS * 3);
  assert.equal(asks(), 1, "no ask while hidden");
  setVisible(true);
  assert.equal(asks(), 2);
  dispose();
});

test("hidden: a reconnect asks nothing and arms no tick; a late answer arriving while hidden arms none either", () => {
  const dispose = startTimeline();
  reply();
  setVisible(false);
  setConnection("down");
  setConnection("up");
  mock.timers.tick(TIMELINE_POLL_MS * 3);
  assert.equal(asks(), 1, "nothing asked while hidden");
  setVisible(true);
  assert.equal(asks(), 2, "positive control: visible asks at once");
  setVisible(false);
  reply(); // the answer to that ask lands while hidden
  mock.timers.tick(TIMELINE_POLL_MS * 3);
  assert.equal(asks(), 2, "a hidden page does not tick");
  dispose();
});

test("no answer within 5 s -> noanswer and the loop stops", () => {
  const dispose = startTimeline();
  mock.timers.tick(TIMELINE_ANSWER_MS - 1);
  assert.equal(timelineState.get(), "waiting", "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(timelineState.get(), "noanswer");
  mock.timers.tick(TIMELINE_POLL_MS * 4);
  assert.equal(asks(), 1, "the loop stopped");
  dispose();
});

test("a late answer after noanswer resumes the loop", () => {
  const dispose = startTimeline();
  mock.timers.tick(TIMELINE_ANSWER_MS);
  reply();
  assert.equal(timelineState.get(), "idle");
  mock.timers.tick(TIMELINE_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("a range change after noanswer asks again", () => {
  const dispose = startTimeline();
  mock.timers.tick(TIMELINE_ANSWER_MS);
  setTimelineRange("7d");
  assert.equal(asks(), 2);
  assert.equal(timelineState.get(), "waiting");
  dispose();
});

test("the connection going down forgets the ask; up again asks exactly once; after noanswer too", () => {
  const dispose = startTimeline();
  setConnection("down");
  assert.equal(timelineState.get(), "idle");
  setConnection("up");
  assert.equal(asks(), 2);
  mock.timers.tick(TIMELINE_ANSWER_MS);
  assert.equal(timelineState.get(), "noanswer");
  setConnection("down");
  setConnection("up");
  assert.equal(asks(), 3);
  dispose();
});

test("an INVALID body settles the ask (idle, never noanswer), keeps the last snapshot and the loop goes on", () => {
  const dispose = startTimeline();
  reply();
  const kept = timelineSnapshot.get();
  mock.timers.tick(TIMELINE_POLL_MS);
  assert.equal(timelineState.get(), "waiting");
  raw({ ...GOOD, lanes: [{ group: "bad name!", role: "x", bars: [], marks: [] }] });
  assert.equal(timelineState.get(), "idle");
  assert.equal(timelineSnapshot.get(), kept);
  mock.timers.tick(TIMELINE_ANSWER_MS + 1);
  assert.equal(timelineState.get(), "idle", "the 5 s timer is gone");
  mock.timers.tick(TIMELINE_POLL_MS);
  assert.equal(asks(), 3);
  dispose();
});

test("an error with ref timeline.get never reaches lastError or an open lifecycle op and settles; a bare bad_request in flight is noanswer", () => {
  const dispose = startTimeline();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit", ref: "timeline.get" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server");
  assert.equal(timelineState.get(), "idle");
  mock.timers.tick(TIMELINE_POLL_MS);
  assert.equal(asks(), 2, "the next tick asks again");
  applyServerMsg({ t: "error", code: "bad_request" } as never); // an old server: no ref
  assert.equal(progress.get().get("x")?.step, "server");
  assert.equal(timelineState.get(), "noanswer");
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: later the same message ends the dialog");
  dispose();
});

test("dispose stops everything; [x2fix] starts are reference counted (a disposer twice counts once); logout clears snapshot, state and range", () => {
  const first = startTimeline();
  const second = startTimeline();
  first();
  first();
  reply();
  mock.timers.tick(TIMELINE_POLL_MS);
  assert.equal(asks(), 2, "the surviving user's loop still ticks");
  second();
  mock.timers.tick(TIMELINE_POLL_MS * 4);
  assert.equal(asks(), 2);
  assert.equal(visListeners.size, 0);
  const d = startTimeline();
  setTimelineRange("30d");
  reply();
  resetOnLogout();
  assert.equal(timelineSnapshot.get(), undefined);
  assert.equal(timelineState.get(), "idle");
  assert.equal(timelineRange.get(), "today");
  d();
});

test("a range set while no view is mounted asks nothing; timeline.get is not replayable", () => {
  setTimelineRange("7d");
  assert.equal(asks(), 0);
  assert.equal(timelineRange.get(), "7d");
  assert.equal(isReplayable({ t: "timeline.get", range: "today" }), false);
  assert.equal(isReplayable({ t: "usage.sub" } as ClientMsg), true, "positive control");
});

test("timelineHooks is the only door store.ts uses", () => {
  for (const k of ["snapshot", "error", "inFlight", "reset"] as const) assert.equal(typeof timelineHooks[k], "function", k);
});
