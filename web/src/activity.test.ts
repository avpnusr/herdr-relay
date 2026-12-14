import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { activityEvents, activityLoaded, activityNewest, feedUnread, requestList, setFeedCursor } from "./activity.ts";
import { activityHooks, applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

const ev = (seq: number, over: Record<string, unknown> = {}) => ({ v: 1, seq, ts: 1_700_000_000_000 + seq, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1", ...over });
const head = (newest: unknown) => applyServerMsg({ t: "activity.head", newest } as never);
const list = (events: unknown[], newest: unknown) => applyServerMsg({ t: "activity", events, newest } as never);

let sent: ClientMsg[];
let up: boolean;
beforeEach(() => {
  resetOnLogout();
  sent = [];
  up = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { if (!up) return false; sent.push(m); return true; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });
const lists = () => sent.filter((m) => m.t === "activity.list").length;

test("a head sets activityNewest; malformed heads (-1, 1.5, '3', 2**31, NaN, null, undefined) are ignored", () => {
  assert.equal(activityNewest.get(), undefined);
  head(9);
  assert.equal(activityNewest.get(), 9);
  for (const bad of [-1, 1.5, "3", 2 ** 31, NaN, null, undefined, Infinity]) { head(bad); assert.equal(activityNewest.get(), 9, String(bad)); }
  head(0);
  assert.equal(activityNewest.get(), 0, "0 = an empty log is valid");
});

test("an `activity` answer keeps the valid events only: a malformed event is dropped, never thrown", () => {
  list([ev(1), { v: 1, seq: 2, kind: "blocked" }, ev(3, { outcome: "snoozed" }), "x", null, ev(4)], 4);
  assert.deepEqual(activityEvents.get().map((e) => e.seq), [1, 4]);
  assert.equal(activityLoaded.get(), true);
});

test("600 events -> the last 500; a malformed `newest` or a non-array drops the whole message", () => {
  list(Array.from({ length: 600 }, (_, i) => ev(i + 1)), 600);
  assert.equal(activityEvents.get().length, 500);
  assert.equal(activityEvents.get()[0].seq, 101);
  assert.equal(activityEvents.get().at(-1)!.seq, 600);
  list([ev(1)], -1);
  list("nope" as never, 3);
  assert.equal(activityEvents.get().length, 500, "unchanged");
});

test("feedUnread follows unreadCount: cursor 4 + head 9 -> 5; head 3 with cursor 500 -> 3 (restart); unknown cursor -> 0", () => {
  head(9);
  assert.equal(feedUnread.get(), 0, "no cursor known: nothing is new");
  setFeedCursor(4);
  assert.equal(feedUnread.get(), 5);
  head(10);
  assert.equal(feedUnread.get(), 6);
  setFeedCursor(500);
  head(3);
  assert.equal(feedUnread.get(), 3);
  setFeedCursor(undefined);
  assert.equal(feedUnread.get(), 0);
});

test("an error {ref:'activity'} reaches activityHooks.error and NOT lastError (never the banner)", () => {
  let got: string | undefined;
  const old = activityHooks.error;
  activityHooks.error = (c) => { got = c; old?.(c); };
  try { applyServerMsg({ t: "error", code: "limit", ref: "activity" }); } finally { activityHooks.error = old; }
  assert.equal(got, "limit");
  assert.equal(lastError.get(), undefined);
});

test("resetOnLogout empties everything", () => {
  head(9);
  list([ev(1)], 9);
  setFeedCursor(2);
  resetOnLogout();
  assert.equal(activityNewest.get(), undefined);
  assert.deepEqual(activityEvents.get(), []);
  assert.equal(activityLoaded.get(), false);
  assert.equal(feedUnread.get(), 0);
});

test("GUARD: with activityHooks unset (a build without the module) a head and a list are ignored without throwing", () => {
  const saved = { head: activityHooks.head, list: activityHooks.list };
  activityHooks.head = undefined;
  activityHooks.list = undefined;
  try { head(5); list([ev(1)], 1); } finally { activityHooks.head = saved.head; activityHooks.list = saved.list; }
  assert.equal(activityNewest.get(), undefined);
});

// --- list requests ---
test("coalescing: a burst of 10 requests sends at most 2 lists (one in flight, one queued); the answer releases the queued one", () => {
  for (let i = 0; i < 10; i++) requestList();
  assert.equal(lists(), 1);
  list([ev(1)], 1);
  assert.equal(lists(), 2, "the queued request goes out when the answer arrives");
  list([ev(1)], 1);
  assert.equal(lists(), 2, "and no more");
});

test("a refused list (limit) is retried ONCE after a second; a second refusal is not retried again", () => {
  requestList();
  assert.equal(lists(), 1);
  applyServerMsg({ t: "error", code: "limit", ref: "activity" });
  assert.equal(lists(), 1, "not at once");
  mock.timers.tick(999);
  assert.equal(lists(), 1);
  mock.timers.tick(2);
  assert.equal(lists(), 2, "retried after 1 s");
  applyServerMsg({ t: "error", code: "limit", ref: "activity" });
  mock.timers.tick(5000);
  assert.equal(lists(), 2, "ONE retry only");
  requestList(); // a later request works again
  assert.equal(lists(), 3);
});

test("an answer re-arms the retry; requestList is false while the socket is down and sends nothing", () => {
  requestList();
  applyServerMsg({ t: "error", code: "limit", ref: "activity" });
  mock.timers.tick(1100);
  list([ev(1)], 1); // the retry was answered
  requestList();
  applyServerMsg({ t: "error", code: "limit", ref: "activity" });
  mock.timers.tick(1100);
  assert.equal(lists(), 4, "the retry flag was re-armed by the answer");
  resetOnLogout();
  up = false;
  setTransport({ send: () => false });
  assert.equal(requestList(), false);
});

test("an answer that never comes does not block the next request for ever (5 s safety)", () => {
  requestList();
  requestList();
  assert.equal(lists(), 1);
  mock.timers.tick(5100);
  assert.equal(lists(), 2, "the safety net released the queued request");
});

test("a list in flight when the socket drops is forgotten at once: after the reconnect the next request is sent immediately, not after the 5 s safety", () => {
  setConnection("up");
  requestList();
  requestList(); // one queued
  assert.equal(lists(), 1);
  setConnection("down");
  setConnection("up");
  requestList();
  assert.equal(lists(), 2, "sent at once after the reconnect");
  requestList();
  assert.equal(lists(), 2, "and coalescing works again from a clean state");
  list([ev(1)], 1);
  assert.equal(lists(), 3);
});

test("the connection going down also cancels a pending limit retry", () => {
  setConnection("up");
  requestList();
  applyServerMsg({ t: "error", code: "limit", ref: "activity" });
  setConnection("down");
  mock.timers.tick(2000);
  assert.equal(lists(), 1, "no retry on a dead socket");
});

// ---- [lc48] clear activity ----
import { clearActivity } from "./activity.ts";
import { cursorsOnHead } from "./cursors.ts";

test("head 0 empties the list (an open view shows its empty text); head > 0 does not", () => {
  list([ev(1), ev(2)], 2);
  head(3);
  assert.equal(activityEvents.get().length, 2, "a head above 0 leaves the list alone");
  head(0);
  assert.deepEqual(activityEvents.get(), []);
  assert.equal(activityNewest.get(), 0);
  head(0); // harmless on an already empty log
  assert.deepEqual(activityEvents.get(), []);
});

test("after head 0 the unread count is 0 for every cursor (the restart rule), and the cursors fall to 0 so the badge clears", () => {
  head(9);
  setFeedCursor(4);
  assert.equal(feedUnread.get(), 5);
  head(0);
  assert.equal(feedUnread.get(), 0);
  setFeedCursor(500);
  head(0);
  assert.equal(feedUnread.get(), 0);
  assert.deepEqual(cursorsOnHead({ badgeSeq: 5, feedSeq: 7 }, 0, true), { badgeSeq: 0, feedSeq: 0 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: 5, feedSeq: 7 }, 0, false), { badgeSeq: 0, feedSeq: 0 });
});

test("clearActivity sends exactly one activity.clear; false when the socket is down", () => {
  assert.equal(clearActivity(), true);
  assert.deepEqual(sent, [{ t: "activity.clear" }]);
  up = false;
  assert.equal(clearActivity(), false);
  assert.equal(sent.length, 1);
});

test("a failed clear (error ref activity.clear) never reaches the list bookkeeping: a list in flight stays in flight; the user sees the page banner", () => {
  assert.equal(requestList(), true);
  assert.equal(lists(), 1);
  applyServerMsg({ t: "error", code: "failed", ref: "activity.clear" } as never);
  assert.equal(requestList(), true);
  assert.equal(lists(), 1, "still in flight: the second ask is queued, not sent");
  assert.equal(lastError.get()?.ref, "activity.clear", "an honest page banner (the log is NOT empty), not silence");
  list([ev(1)], 1);
  assert.equal(lists(), 2, "the answer settles the flight and the queued ask goes out");
});
