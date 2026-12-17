// [lc55 T2] the PURE evaluator decide(): spend + budgets + month + previous pauses + notified
// -> pauses, per-row states and the events to deliver. No fs, no clock, no mutation, no throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Budgets, Notified } from "../shared/budgets.ts";
import { decide } from "./budgets.ts";

const M = "2026-12";
const budgets = (rows: Record<string, { limit: number; until?: string }>): Budgets => ({ sessions: rows });
const run = (o: {
  spend?: Record<string, number>;
  budgets: Budgets;
  month?: string;
  prevPaused?: string[];
  complete?: boolean;
  notified?: Notified;
}) =>
  decide({
    spend: new Map(Object.entries(o.spend ?? {})),
    budgets: o.budgets,
    month: o.month ?? M,
    prevPaused: new Set(o.prevPaused ?? []),
    complete: o.complete ?? true,
    notified: o.notified ?? {},
  });

test("no limit: never listed, never paused", () => {
  const d = run({ spend: { other: 500 }, budgets: budgets({ shop: { limit: 10 } }) });
  assert.deepEqual(d.paused, []);
  assert.equal(d.states.has("other"), false, "a session without a limit is not in the result");
  assert.deepEqual(d.events, []);
  assert.equal(d.states.get("shop"), "ok");
});

test("79.99 of 100 ok, 80 warn, 99.99 warn, 100 paused", () => {
  const b = budgets({ a: { limit: 100 } });
  assert.equal(run({ spend: { a: 79.99 }, budgets: b }).states.get("a"), "ok");
  assert.equal(run({ spend: { a: 80 }, budgets: b }).states.get("a"), "warn", "exactly 80% warns");
  assert.equal(run({ spend: { a: 99.99 }, budgets: b }).states.get("a"), "warn");
  const d = run({ spend: { a: 100 }, budgets: b });
  assert.equal(d.states.get("a"), "paused");
  assert.deepEqual(d.paused, ["a"]);
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 100 }]);
});

test("an incomplete snapshot with S >= L pauses", () => {
  const d = run({ spend: { a: 150 }, budgets: budgets({ a: { limit: 100 } }), complete: false });
  assert.equal(d.states.get("a"), "paused");
  assert.deepEqual(d.paused, ["a"]);
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 100 }], "reaching pauses even on a partial snapshot");
});

test("an incomplete snapshot with S < L keeps a previous pause and sends no event", () => {
  const d = run({ spend: { a: 90 }, budgets: budgets({ a: { limit: 100 } }), prevPaused: ["a"], complete: false });
  assert.equal(d.states.get("a"), "paused");
  assert.deepEqual(d.paused, ["a"]);
  assert.deepEqual(d.events, [], "a partial snapshot may not lift a pause and sends nothing");
});

test("a complete snapshot with S < L lifts a previous pause", () => {
  const d = run({ spend: { a: 90 }, budgets: budgets({ a: { limit: 100 } }), prevPaused: ["a"], complete: true });
  assert.equal(d.states.get("a"), "warn", "back to the state the spend deserves");
  assert.deepEqual(d.paused, []);
  assert.deepEqual(d.events, [{ kind: "warn", session: "a", limit: 100 }], "the lift re-arms the warn event");
});

test("continued this month never pauses and sends no event, even at 500 percent", () => {
  const d = run({ spend: { a: 500 }, budgets: budgets({ a: { limit: 100, until: M } }) });
  assert.equal(d.states.get("a"), "continued");
  assert.deepEqual(d.paused, []);
  assert.deepEqual(d.events, []);
});

test("continued LAST month does not count (until 2026-11, month 2026-12)", () => {
  const d = run({ spend: { a: 500 }, budgets: budgets({ a: { limit: 100, until: "2026-11" } }), month: "2026-12" });
  assert.equal(d.states.get("a"), "paused");
  assert.deepEqual(d.paused, ["a"]);
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 100 }]);
});

test("a notified entry of last month is pending again", () => {
  const d = run({
    spend: { a: 150 },
    budgets: budgets({ a: { limit: 100 } }),
    notified: { a: { month: "2026-11", warn: true, reached: true } },
  });
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 100 }], "last month's notification is gone");
});

test("a delivered reached is not returned again; an undelivered one is returned on every call", () => {
  const b = budgets({ a: { limit: 100 } });
  const delivered: Notified = { a: { month: M, warn: false, reached: true } };
  const d1 = run({ spend: { a: 150 }, budgets: b, notified: delivered });
  assert.deepEqual(d1.events, [], "delivered: suppressed");
  assert.equal(d1.states.get("a"), "paused", "the state stays paused");
  const undelivered: Notified = { a: { month: M, warn: false, reached: false } };
  const d2 = run({ spend: { a: 150 }, budgets: b, notified: undelivered });
  assert.deepEqual(d2.events, [{ kind: "reached", session: "a", limit: 100 }]);
  const d3 = run({ spend: { a: 150 }, budgets: b, notified: undelivered });
  assert.deepEqual(d3.events, [{ kind: "reached", session: "a", limit: 100 }], "every call, until the service marks it");
});

test("reached suppresses warn", () => {
  const d = run({ spend: { a: 150 }, budgets: budgets({ a: { limit: 100 } }) });
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 100 }], "only reached is emitted");
  assert.equal(d.events.some((e) => e.kind === "warn"), false);
});

test("limit lowered below spend pauses", () => {
  const d = run({ spend: { a: 90 }, budgets: budgets({ a: { limit: 50 } }) });
  assert.equal(d.states.get("a"), "paused");
  assert.deepEqual(d.events, [{ kind: "reached", session: "a", limit: 50 }]);
});

test("a warn already notified is not returned again but the state stays warn", () => {
  const d = run({ spend: { a: 85 }, budgets: budgets({ a: { limit: 100 } }), notified: { a: { month: M, warn: true, reached: false } } });
  assert.deepEqual(d.events, []);
  assert.equal(d.states.get("a"), "warn");
});

test("inputs are not mutated", () => {
  // decide takes Readonly* inputs: frozen maps/sets/objects prove it never mutates (a direct
  // call, because the run helper wraps the spend object in its own Map)
  const b: Budgets = { sessions: Object.freeze({ a: Object.freeze({ limit: 100 }) }) };
  const spend: ReadonlyMap<string, number> = new Map(Object.freeze([["a", 150]] as Array<[string, number]>));
  const prev: ReadonlySet<string> = new Set(Object.freeze(["b"]));
  const notified: Notified = { a: { month: M, warn: false, reached: true } };
  Object.freeze(notified.a);
  Object.freeze(notified);
  let d: ReturnType<typeof decide> | undefined;
  assert.doesNotThrow(() => { d = decide({ spend, budgets: b, month: M, prevPaused: prev, complete: true, notified }); });
  assert.ok(d !== undefined);
  assert.deepEqual(d.paused, ["a"], "the session is paused");
  assert.deepEqual(d.events, [], "the notified entry suppressed the event without being touched");
  assert.equal(spend.get("a"), 150);
  assert.equal(prev.size, 1);
  assert.deepEqual(notified.a, { month: M, warn: false, reached: true });
});

test("a NaN or Infinity limit is skipped", () => {
  const d = run({ spend: { a: 5, b: 5 }, budgets: budgets({ a: { limit: Number.NaN }, b: { limit: Number.POSITIVE_INFINITY }, c: { limit: 10 } }) });
  assert.equal(d.states.has("a"), false, "NaN is like a missing entry");
  assert.equal(d.states.has("b"), false, "Infinity is like a missing entry");
  assert.equal(d.states.get("c"), "ok");
});

test("paused and events come back sorted", () => {
  const d = run({
    spend: { zeta: 150, alpha: 150, mid: 150, beta: 85 },
    budgets: budgets({ zeta: { limit: 100 }, alpha: { limit: 100 }, mid: { limit: 100 }, beta: { limit: 100 } }),
  });
  assert.deepEqual(d.paused, ["alpha", "mid", "zeta"], "paused sorted by name");
  assert.deepEqual(
    d.events.map((e) => [e.session, e.kind]),
    [["alpha", "reached"], ["beta", "warn"], ["mid", "reached"], ["zeta", "reached"]],
    "events sorted by session; reached only wins as a tie-break within one session",
  );
});
