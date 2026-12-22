// lc67 D3b: the room holds the timeline loop ONCE (range `today`, the previous range given back). The strip no longer starts it.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { ClientMsg } from "../../../src/shared/protocol.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { diagEnv } from "../diag.ts";
import { setTimelineRange, timelineRange, timelineSnapshot } from "../timeline.ts";
import { applyServerMsg, resetOnLogout, setConnection, setTransport } from "../store.ts";
import { holdRoomTimeline, todayAnswer } from "./roomtimeline.ts";

let sent: ClientMsg[];
const origEnv = { ...diagEnv };
beforeEach(() => {
  resetOnLogout();
  sent = [];
  diagEnv.visible = () => true;
  diagEnv.onChange = () => () => {};
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { sent.push(m); return true; } });
  setConnection("up");
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); Object.assign(diagEnv, origEnv); });
const asks = (): string[] => sent.filter((m) => m.t === "timeline.get").map((m) => (m as { range: string }).range);
const ANSWER: TimelineAnswer = { from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] };

test("holding sets `today`, asks once, and the disposer restores the previous range exactly once", () => {
  setTimelineRange("7d");
  sent = [];
  const release = holdRoomTimeline();
  assert.equal(timelineRange.get(), "today");
  assert.deepEqual(asks(), ["today"]);
  release();
  assert.equal(timelineRange.get(), "7d");
  setTimelineRange("30d"); // the owner picks something else after the room went: a second release must not undo that
  release();
  assert.equal(timelineRange.get(), "30d", "idempotent: the second call does nothing");
});

test("the room alone starts the loop: after release nothing asks any more", () => {
  const release = holdRoomTimeline();
  release();
  sent = [];
  mock.timers.tick(10 * 60_000);
  assert.deepEqual(asks(), [], "the loop stopped with its last holder");
});

test("two holders (the room and the Settings panel): the loop runs until the last one is gone; the first release restores its range", () => {
  const first = holdRoomTimeline();
  const second = holdRoomTimeline(); // found `today`, will restore `today`
  applyServerMsg({ t: "timeline", ...ANSWER } as never); // the first ask is answered, so the next tick may ask again
  first();
  assert.equal(timelineRange.get(), "today");
  sent = [];
  mock.timers.tick(31_000);
  assert.ok(asks().length >= 1, "still polling for the second holder");
  applyServerMsg({ t: "timeline", ...ANSWER } as never);
  second();
  sent = [];
  mock.timers.tick(10 * 60_000);
  assert.deepEqual(asks(), []);
});

test("todayAnswer: only a snapshot of the `today` range is a card's source", () => {
  assert.equal(todayAnswer(undefined), undefined);
  assert.equal(todayAnswer({ range: "7d", answer: ANSWER }), undefined);
  assert.equal(todayAnswer({ range: "today", answer: ANSWER }), ANSWER);
  timelineSnapshot.set({ answer: ANSWER, at: 1, range: "today" });
  assert.equal(todayAnswer(timelineSnapshot.get()), ANSWER);
});

test("source: RoomPage calls useRoomTimeline once; no other file of the room starts the timeline", () => {
  const dir = new URL("./", import.meta.url);
  const page = readFileSync(new URL("RoomPage.tsx", dir), "utf8");
  assert.equal(page.match(/useRoomTimeline\(\)/g)?.length, 1);
  assert.match(page, /timeline,/, "its answer goes to cardsFor");
  for (const f of readdirSync(dir).filter((x) => /\.tsx?$/.test(x) && !/\.test\./.test(x) && x !== "roomtimeline.ts")) {
    assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /startTimeline\(/, f);
  }
  assert.match(readFileSync(new URL("roomtimeline.ts", dir), "utf8"), /useEffect\(\(\) => holdRoomTimeline\(\), \[\]\)/);
});
