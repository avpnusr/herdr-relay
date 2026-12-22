import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { DayUsage } from "../../src/shared/usageday.ts";
import { diagEnv } from "./diag.ts";
import { DAY_ANSWER_MS, DAY_POLL_MS, daySnapshot, dayState, shares, startDay } from "./usagetoday.ts";
import { applyServerMsg, dayHooks, lastError, progress, resetOnLogout, setConnection, setTransport } from "./store.ts";
import { isReplayable } from "./ws.ts";

const GOOD: DayUsage = { totalUsd: 10, rows: [{ names: ["a"], usd: 6 }, { names: ["b", "c"], usd: 3 }], otherUsd: 1, partial: false };
const raw = (day: unknown) => applyServerMsg({ t: "usage.day", day } as never);
const reply = () => raw(GOOD);

let sent: ClientMsg[];
let visible: boolean;
let visListeners: Set<() => void>;
let connectionUp = true;
const origEnv = { ...diagEnv };
const asks = () => sent.filter((m) => m.t === "usage.today").length;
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

// ---- shares ----
const row = (usd: number, ...names: string[]) => ({ names, usd });
const day = (rows: { names: string[]; usd: number }[], otherUsd = 0): DayUsage => ({ totalUsd: rows.reduce((a, r) => a + r.usd, otherUsd), rows, otherUsd, partial: false });
const sum = (r: { percent: number }[]) => r.reduce((a, x) => a + x.percent, 0);

test("shares: 33.4 / 33.3 / 33.3 -> 34 + 33 + 33 = 100 (largest remainder, not plain rounding)", () => {
  const r = shares(day([row(33.4, "a"), row(33.3, "b"), row(33.3, "c")]));
  assert.deepEqual(r.map((x) => x.percent), [34, 33, 33]);
  assert.equal(sum(r), 100);
});

test("shares: three equal rows round to 33 each (99), the largest remainder rule hands the missing point to the first: 34 + 33 + 33", () => {
  const r = shares(day([row(1, "a"), row(1, "b"), row(1, "c")]));
  assert.equal(sum(r), 100);
  assert.deepEqual(r.map((x) => x.percent), [34, 33, 33]);
});

test("shares: one row is 100; a tiny share rounds to 0 but the rows still add to 100", () => {
  assert.deepEqual(shares(day([row(5, "a")])), [{ label: "a", percent: 100 }]);
  const r = shares(day([row(999, "big"), row(0.001, "tiny")]));
  assert.equal(r[1]!.percent, 0);
  assert.equal(sum(r), 100);
});

test("shares: sorted by spend, Other last even when it is the largest, labels joined with a comma", () => {
  const r = shares(day([row(1, "small"), row(2, "b", "c")], 7));
  assert.deepEqual(r.map((x) => x.label), ["b, c", "small", "Other"]);
  assert.equal(r[2]!.other, true);
  assert.equal(r[0]!.other, undefined);
  assert.deepEqual(r.map((x) => x.percent), [20, 10, 70]);
  assert.equal(sum(r), 100);
});

test("shares: Other only when it spent something; total 0 gives no rows (also when the total lies)", () => {
  assert.deepEqual(shares(day([row(1, "a")])).map((x) => x.label), ["a"], "positive control: no Other row at 0");
  assert.deepEqual(shares(day([row(0, "a")])), []);
  assert.deepEqual(shares({ totalUsd: 0, rows: [], otherUsd: 0, partial: false }), []);
  assert.deepEqual(shares({ totalUsd: 0, rows: [row(1, "a")], otherUsd: 0, partial: false }), [], "a total of 0 never divides");
});

test("shares: 50/50 and 25/75 come out exact even where a float division is 1e-14 off (0.3 of 0.4 is 74.99999999999999)", () => {
  assert.deepEqual(shares(day([row(0.1, "a"), row(0.3, "b")])).map((x) => x.percent), [75, 25]);
  assert.deepEqual(shares(day([row(1, "a"), row(1, "b")])).map((x) => x.percent), [50, 50]);
});

// ---- loop ----
test("a good usage.day sets the snapshot and the state back to idle", () => {
  const dispose = startDay();
  assert.equal(dayState.get(), "waiting");
  reply();
  assert.deepEqual(daySnapshot.get()?.day, GOOD);
  assert.equal(dayState.get(), "idle");
  dispose();
});

test("a malformed body keeps the last snapshot (and an unknown key is not copied)", () => {
  const dispose = startDay();
  raw({ ...GOOD, secret: "/home/x" });
  assert.equal("secret" in daySnapshot.get()!.day, false);
  const kept = daySnapshot.get();
  for (const bad of [undefined, null, "x", { ...GOOD, totalUsd: -1 }, { ...GOOD, rows: [{ names: [], usd: 1 }] }, { ...GOOD, partial: "no" }]) { raw(bad); assert.equal(daySnapshot.get(), kept, JSON.stringify(bad)); }
  dispose();
});

test("asks at once, then every 30 s once the answer is in", () => {
  const dispose = startDay();
  assert.equal(asks(), 1);
  reply();
  mock.timers.tick(DAY_POLL_MS - 1);
  assert.equal(asks(), 1, "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(asks(), 2);
  assert.deepEqual(sent[0], { t: "usage.today" });
  dispose();
});

test("the in-flight guard: hidden -> visible while an ask waits (inside the 5 s) never sends a second ask; after the answer it asks at once", () => {
  const dispose = startDay();
  assert.equal(asks(), 1);
  mock.timers.tick(DAY_ANSWER_MS - 1);
  setVisible(false);
  setVisible(true); // begin() runs: ask() must refuse while the first is in flight
  assert.equal(asks(), 1, "exactly ONE usage.today");
  assert.equal(dayState.get(), "waiting");
  reply();
  setVisible(false);
  setVisible(true);
  assert.equal(asks(), 2, "positive control: with nothing in flight the same event asks");
  dispose();
});

test("a connection that dropped and came back is a NEW socket: the old ask is forgotten and exactly one new ask goes out", () => {
  const dispose = startDay();
  setConnection("down");
  setConnection("up");
  assert.equal(asks(), 2);
  dispose();
});

test("an INVALID usage.day body settles the ask (idle, not noanswer), keeps the last snapshot, and the loop goes on; a valid body still replaces it", () => {
  const dispose = startDay();
  reply();
  const kept = daySnapshot.get();
  mock.timers.tick(DAY_POLL_MS);
  assert.equal(asks(), 2);
  assert.equal(dayState.get(), "waiting");
  raw({ ...GOOD, totalUsd: -1 }); // a refused body: version skew or hostile
  assert.equal(dayState.get(), "idle", "settled by the refusal");
  assert.equal(daySnapshot.get(), kept, "the previous snapshot stays");
  mock.timers.tick(DAY_ANSWER_MS + 1);
  assert.equal(dayState.get(), "idle", "the 5 s timer was cancelled: never 'noanswer'");
  mock.timers.tick(DAY_POLL_MS);
  assert.equal(asks(), 3, "the loop keeps going");
  raw({ ...GOOD, totalUsd: 99, rows: [], otherUsd: 99 });
  assert.equal(daySnapshot.get()!.day.totalUsd, 99, "positive control: a valid body replaces the snapshot");
  dispose();
});

test("an invalid body as the FIRST answer: no snapshot, but not 'noanswer' either", () => {
  const dispose = startDay();
  raw(null);
  assert.equal(daySnapshot.get(), undefined);
  assert.equal(dayState.get(), "idle");
  dispose();
});

test("an error with ref usage.today never reaches lastError and an open lifecycle op stays; positive control: no ref and no ask in flight still ends it", () => {
  const dispose = startDay();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit", ref: "usage.today" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server", "failInFlight was not called");
  applyServerMsg({ t: "error", code: "bad_request", ref: "usage.today" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server");
  assert.equal(dayState.get(), "idle", "a refusal WITH the ref is not 'no answer'");
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: no ref and no ask in flight ends the dialog");
  dispose();
});

test("a limit error with ref usage.today settles the ask: the next tick asks again", () => {
  const dispose = startDay();
  applyServerMsg({ t: "error", code: "limit", ref: "usage.today" } as never);
  mock.timers.tick(DAY_ANSWER_MS + 1);
  assert.equal(dayState.get(), "idle", "the 5 s timer was cancelled by the refusal");
  mock.timers.tick(DAY_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("no answer within 5 s -> noanswer and the loop stops", () => {
  const dispose = startDay();
  mock.timers.tick(DAY_ANSWER_MS - 1);
  assert.equal(dayState.get(), "waiting", "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(dayState.get(), "noanswer");
  mock.timers.tick(DAY_POLL_MS * 4);
  assert.equal(asks(), 1, "the loop stopped");
  dispose();
});

test("version skew: a bare bad_request while an ask is in flight is 'noanswer' at once, never the dialog or the banner", () => {
  const dispose = startDay();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(progress.get().get("x")?.step, "server");
  assert.equal(lastError.get(), undefined);
  assert.equal(dayState.get(), "noanswer");
  mock.timers.tick(DAY_POLL_MS * 4);
  assert.equal(asks(), 1);
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: later the same message ends the dialog");
  dispose();
});

test("a bare LIMIT while an ask is in flight is not claimed by the tab", () => {
  const dispose = startDay();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit" } as never);
  assert.equal(progress.get().get("x")?.step, "failed");
  assert.equal(dayState.get(), "waiting");
  dispose();
});

test("a late usage.day after noanswer resumes the loop", () => {
  const dispose = startDay();
  mock.timers.tick(DAY_ANSWER_MS);
  assert.equal(dayState.get(), "noanswer");
  reply();
  assert.equal(dayState.get(), "idle");
  mock.timers.tick(DAY_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("after noanswer the loop restarts when the connection goes down and up again", () => {
  const dispose = startDay();
  mock.timers.tick(DAY_ANSWER_MS);
  assert.equal(dayState.get(), "noanswer");
  setConnection("down");
  assert.equal(dayState.get(), "idle");
  setConnection("up");
  assert.equal(asks(), 2);
  assert.equal(dayState.get(), "waiting");
  dispose();
});

test("hidden pauses the loop; visible again asks at once", () => {
  const dispose = startDay();
  reply();
  setVisible(false);
  mock.timers.tick(DAY_POLL_MS * 3);
  assert.equal(asks(), 1, "no ask while hidden");
  setVisible(true);
  assert.equal(asks(), 2, "asks at once when visible again");
  dispose();
});

test("dispose stops everything: no ask, no timer fires a state change", () => {
  const dispose = startDay();
  dispose();
  mock.timers.tick(DAY_POLL_MS * 4);
  assert.equal(asks(), 1);
  assert.equal(dayState.get(), "idle");
  assert.equal(visListeners.size, 0, "the visibility listener is gone");
});

test("[x2fix] startDay is reference counted: two starts, one disposer still active; both stopped; a disposer called twice counts once", () => {
  const first = startDay();
  const second = startDay();
  first();
  first();
  reply();
  mock.timers.tick(DAY_POLL_MS);
  assert.equal(asks(), 2, "the surviving user's loop still ticks");
  second();
  mock.timers.tick(DAY_POLL_MS * 4);
  assert.equal(asks(), 2, "both gone: stopped");
  assert.equal(visListeners.size, 0);
});

test("logout clears the snapshot and the state", () => {
  const dispose = startDay();
  reply();
  resetOnLogout();
  assert.equal(daySnapshot.get(), undefined);
  assert.equal(dayState.get(), "idle");
  dispose();
});

test("usage.today is not replayable (the loop restarts itself on a reconnect); the usage.sub pin stays", () => {
  assert.equal(isReplayable({ t: "usage.today" }), false);
  assert.equal(isReplayable({ t: "usage.sub" } as ClientMsg), true, "positive control");
});

test("dayHooks is the only door store.ts uses", () => {
  assert.equal(typeof dayHooks.snapshot, "function");
  assert.equal(typeof dayHooks.error, "function");
  assert.equal(typeof dayHooks.inFlight, "function");
  assert.equal(typeof dayHooks.reset, "function");
});
