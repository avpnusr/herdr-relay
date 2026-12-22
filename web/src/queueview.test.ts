// [lc59 F1] The queue page's ask loop (keyed by session; same harness as budgets.test.ts).
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../src/shared/queueview.ts";
import { diagEnv } from "./diag.ts";
import { QUEUE_ANSWER_MS, QUEUE_POLL_MS, pokeQueue, queueAnswer, queueState, startQueue } from "./queueview.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport } from "./store.ts";

const GOOD: QueueAnswer = { state: "ok", holdAll: false, skipped: 0, workers: [] };
const frame = (session: string, o: object = {}) => applyServerMsg({ t: "queue", session, ...GOOD, ...o } as never);

let sent: ClientMsg[];
let visible: boolean;
let visListeners: Set<() => void>;
let connectionUp = true;
const origEnv = { ...diagEnv };
const asks = () => sent.filter((m) => m.t === "queue.get").length;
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

test("asks at once with exactly { t, session }; a good answer is stored with its session and settles", () => {
  const dispose = startQueue("a");
  assert.deepEqual(sent, [{ t: "queue.get", session: "a" }]);
  assert.equal(queueState.get(), "waiting");
  frame("a");
  assert.deepEqual(queueAnswer.get()?.a, GOOD);
  assert.equal(queueAnswer.get()?.session, "a");
  assert.equal(typeof queueAnswer.get()?.at, "number");
  assert.equal(queueState.get(), "idle");
  dispose();
});

test("polls every 5 s while visible, pauses hidden and asks at once when visible again", () => {
  const dispose = startQueue("a");
  frame("a");
  mock.timers.tick(QUEUE_POLL_MS - 1);
  assert.equal(asks(), 1, "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(asks(), 2);
  frame("a");
  setVisible(false);
  mock.timers.tick(QUEUE_POLL_MS * 3);
  assert.equal(asks(), 2, "no ask while hidden");
  setVisible(true);
  assert.equal(asks(), 3);
  frame("a");
  setVisible(false);
  connectionUp = false;
  setConnection("down");
  connectionUp = true;
  setConnection("up"); // back up while hidden: nothing is asked and no poll is scheduled
  mock.timers.tick(QUEUE_POLL_MS * 3);
  assert.equal(asks(), 3, "still hidden: no ask, no timer");
  setVisible(true);
  assert.equal(asks(), 4);
  dispose();
});

test("no answer in 5 s -> noanswer and no more asks until the connection returns; a late answer resumes", () => {
  const dispose = startQueue("a");
  mock.timers.tick(QUEUE_ANSWER_MS - 1);
  assert.equal(queueState.get(), "waiting", "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(queueState.get(), "noanswer");
  mock.timers.tick(QUEUE_POLL_MS * 4);
  assert.equal(asks(), 1, "the loop stopped");
  frame("a");
  assert.equal(queueState.get(), "idle");
  mock.timers.tick(QUEUE_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("noanswer stops the loop until the connection returns, then it asks again", () => {
  const dispose = startQueue("a");
  mock.timers.tick(QUEUE_ANSWER_MS);
  assert.equal(queueState.get(), "noanswer");
  connectionUp = false;
  setConnection("down");
  connectionUp = true;
  setConnection("up");
  assert.equal(asks(), 2);
  assert.equal(queueState.get(), "waiting");
  dispose();
});

test("an answer for another session is DROPPED: the signal is unchanged and the ask is not settled (the 5 s timeout still fires)", () => {
  const dispose = startQueue("a");
  frame("a", { skipped: 1 });
  const kept = queueAnswer.get();
  mock.timers.tick(QUEUE_POLL_MS);
  assert.equal(queueState.get(), "waiting");
  frame("b", { skipped: 7 });
  assert.equal(queueAnswer.get(), kept, "signal unchanged");
  assert.equal(queueState.get(), "waiting", "not settled");
  mock.timers.tick(QUEUE_ANSWER_MS);
  assert.equal(queueState.get(), "noanswer");
  dispose();
});

test("switching the session restarts, clears the shown answer, and a late answer for the old session is dropped", () => {
  const first = startQueue("a");
  frame("a");
  assert.ok(queueAnswer.get());
  const second = startQueue("b");
  assert.equal(queueAnswer.get(), undefined, "cleared");
  assert.deepEqual(sent.at(-1), { t: "queue.get", session: "b" });
  frame("a");
  assert.equal(queueAnswer.get(), undefined, "late answer of a dropped");
  assert.equal(queueState.get(), "waiting");
  frame("b");
  assert.equal(queueAnswer.get()?.session, "b");
  first(); // the old disposer is a no-op
  mock.timers.tick(QUEUE_POLL_MS);
  assert.equal(asks(), 3, "the surviving loop still ticks");
  second();
  mock.timers.tick(QUEUE_POLL_MS * 3);
  assert.equal(asks(), 3);
  assert.equal(visListeners.size, 0);
});

test("a refusal with ref queue.get keeps the last answer, settles, never reaches lastError or an open dialog; a bare bad_request in flight gives up", () => {
  const dispose = startQueue("a");
  frame("a");
  const kept = queueAnswer.get();
  mock.timers.tick(QUEUE_POLL_MS);
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit", ref: "queue.get" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server", "failInFlight was not called");
  assert.equal(queueAnswer.get(), kept);
  assert.equal(queueState.get(), "idle");
  mock.timers.tick(QUEUE_ANSWER_MS - 1);
  assert.equal(queueState.get(), "idle", "the 5 s timer was cancelled");
  mock.timers.tick(1);
  assert.equal(asks(), 3, "the next tick asks again");
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(queueState.get(), "noanswer", "bare bad_request while in flight = an old server");
  assert.equal(progress.get().get("x")?.step, "server");
  dispose();
});

test("an unusable answer settles and keeps the last answer; the loop goes on", () => {
  const dispose = startQueue("a");
  frame("a");
  const kept = queueAnswer.get();
  mock.timers.tick(QUEUE_POLL_MS);
  assert.equal(queueState.get(), "waiting");
  frame("a", { workers: "x" });
  assert.equal(queueAnswer.get(), kept);
  assert.equal(queueState.get(), "idle");
  mock.timers.tick(QUEUE_POLL_MS);
  assert.equal(asks(), 3);
  dispose();
});

test("connection down clears the in-flight ask and the timers; back up asks again", () => {
  const dispose = startQueue("a");
  connectionUp = false;
  setConnection("down");
  assert.equal(queueState.get(), "idle");
  mock.timers.tick(QUEUE_POLL_MS * 3);
  assert.equal(asks(), 1, "no ask, no noanswer while down");
  assert.equal(queueState.get(), "idle");
  connectionUp = true;
  setConnection("up");
  assert.equal(asks(), 2);
  dispose();
});

test("the disposer stops everything; reset (logout) clears answer and state", () => {
  const dispose = startQueue("a");
  frame("a");
  resetOnLogout();
  assert.equal(queueAnswer.get(), undefined);
  assert.equal(queueState.get(), "idle");
  assert.equal(visListeners.size, 0);
  setTransport({ send: (m) => { sent.push(m); return true; } }); // the logout reset dropped the transport and put the connection down
  setConnection("up");
  const d2 = startQueue("a");
  d2();
  mock.timers.tick(QUEUE_POLL_MS * 4);
  assert.equal(asks(), 2);
  assert.equal(queueState.get(), "idle");
  dispose();
});

test("[lc76] pokeQueue asks now; with an ask on the way one more follows its answer; the answer says when it was asked for", () => {
  pokeQueue();
  assert.equal(asks(), 0, "no loop: nothing is sent");
  const dispose = startQueue("a");
  pokeQueue(); // the first ask is still on the way: it was sent before the poke
  assert.equal(asks(), 1);
  frame("a");
  assert.equal(asks(), 2, "the follow-up");
  frame("a");
  assert.equal(asks(), 2, "one follow-up only");
  const before = Date.now();
  pokeQueue();
  assert.equal(asks(), 3, "idle: at once");
  frame("a");
  assert.ok(queueAnswer.get()!.askedAt! >= before);
  dispose();
});
