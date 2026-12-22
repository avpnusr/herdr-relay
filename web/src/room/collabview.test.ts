// lc67 E3: collabview.ts, part 1: stuckOf, stuckLabel, actionsFor and the source rules. The rows are in collabviewrows.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { actionsFor, STUCK_MS, stuckLabel, stuckOf } from "./collabview.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";
import type { Card } from "./roomview.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
export const hf = (state: HandoffState, over: Partial<Handoff> = {}): Handoff =>
  ({ id: `${state}-1`, from: "lead", to: "backend", subject: "Migrate", state, at: NOW - 20 * MIN, ref: { t: "queue", worker: "backend", task: "t1" }, ...over });
const card = (paneId: string, role: string): Card => ({ paneId, role, label: role }) as unknown as Card;

test("STUCK_MS is 15 minutes", () => assert.equal(STUCK_MS, 15 * MIN));

test("stuckOf: the boundary, both sides (14:59 no, 15:00 yes), for waiting with any worker state", () => {
  assert.equal(stuckOf(hf("waiting", { at: NOW - (15 * MIN - 1000) }), NOW), false);
  assert.equal(stuckOf(hf("waiting", { at: NOW - 15 * MIN }), NOW), true);
  assert.equal(stuckOf(hf("waiting", { at: NOW - 16 * MIN }), NOW, "working"), true);
  assert.equal(stuckOf(hf("waiting", { at: NOW - 3 * 3600_000 }), NOW, undefined), true);
});

test("stuckOf: an assigned row only counts when the worker is idle", () => {
  const old = hf("assigned", { at: NOW - 15 * MIN });
  assert.equal(stuckOf(old, NOW, "idle"), true);
  for (const v of ["working", "needs", "finished", "waiting", "paused", "unknown", undefined, ""]) assert.equal(stuckOf(old, NOW, v), false, String(v));
  assert.equal(stuckOf(hf("assigned", { at: NOW - (15 * MIN - 1) }), NOW, "idle"), false);
});

test("stuckOf: reported, result and message are never waiting too long", () => {
  for (const s of ["reported", "result", "message"] as const) assert.equal(stuckOf(hf(s, { at: NOW - 5 * 3600_000 }), NOW, "idle"), false, s);
});

test("stuckOf: a time in the future, NaN, junk rows and junk clocks are false and never throw", () => {
  assert.equal(stuckOf(hf("waiting", { at: NOW + 5 * MIN }), NOW), false);
  assert.equal(stuckOf(hf("waiting", { at: Number.NaN }), NOW), false);
  assert.equal(stuckOf(hf("waiting", { at: Infinity }), NOW), false);
  assert.equal(stuckOf(hf("waiting"), Number.NaN), false);
  assert.equal(stuckOf(undefined as unknown as Handoff, NOW), false);
  assert.equal(stuckOf(null as unknown as Handoff, NOW), false);
  assert.equal(stuckOf({ state: "waiting" } as unknown as Handoff, NOW), false);
});

test("stuckLabel: exactly 'Waiting for <age>'", () => {
  assert.equal(stuckLabel(hf("waiting", { at: NOW - 25 * MIN }), NOW), "Waiting for 25 min");
  assert.equal(stuckLabel(hf("assigned", { at: NOW - 90 * MIN }), NOW), "Waiting for 1 h 30 min");
  assert.equal(stuckLabel(hf("waiting", { at: NOW - 15 * MIN }), NOW), "Waiting for 15 min");
});

const yes = (): boolean => true;
const lead = card("p1", "lead");
const back = card("p2", "backend");
const front = card("p3", "frontend");

test("actionsFor: a waiting row messages the agent waited on (from); an assigned row messages the worker (to)", () => {
  const cards = [lead, back, front];
  const w = actionsFor(hf("waiting", { from: "frontend", to: "backend" }), cards, lead, yes);
  assert.deepEqual(w, { view: true, message: front, ask: lead });
  const a = actionsFor(hf("assigned", { from: "lead", to: "backend" }), cards, lead, yes);
  assert.deepEqual(a, { view: true, message: back, ask: lead });
});

test("actionsFor: the role lookup is the room's (lower-case, trimmed); 'herdr-relay.backend' is its own role, not 'backend'", () => {
  const named = card("p9", "herdr-relay.backend");
  assert.equal(actionsFor(hf("assigned", { to: "Herdr-Relay.Backend " }), [lead, named], lead, yes).message, named);
  assert.equal(actionsFor(hf("assigned", { to: "BACKEND" }), [lead, back], lead, yes).message, back);
  assert.equal(actionsFor(hf("assigned", { to: "backend" }), [lead, named], lead, yes).message, undefined, "the queue role 'backend' is not the agent name 'herdr-relay.backend' (what cardsFor does)");
});

test("actionsFor: two cards with the same role are ambiguous: no message button (never the wrong agent)", () => {
  assert.equal(actionsFor(hf("assigned", { to: "backend" }), [lead, back, card("p7", "backend")], lead, yes).message, undefined);
});

test("actionsFor: a missing or not messageable card gives no entry; ask needs the lead card AND canMessage", () => {
  const none = actionsFor(hf("waiting", { from: "ghost" }), [lead, back], lead, yes);
  assert.deepEqual(none, { view: true, ask: lead });
  const gate = (c: Card): boolean => c.paneId !== "p2";
  assert.deepEqual(actionsFor(hf("assigned", { to: "backend" }), [lead, back], lead, gate), { view: true, ask: lead });
  assert.deepEqual(actionsFor(hf("assigned", { to: "backend" }), [lead, back], lead, (c) => c.paneId === "p2"), { view: true, message: back });
  assert.deepEqual(actionsFor(hf("assigned", { to: "backend" }), [lead, back], undefined, yes), { view: true, message: back });
  assert.deepEqual(actionsFor(hf("assigned", { to: "backend" }), [], undefined, yes), { view: true });
});

test("actionsFor: when the responsible agent IS the lead, 'Ask the lead' is not a second button to the same agent", () => {
  assert.deepEqual(actionsFor(hf("assigned", { to: "lead" }), [lead, back], lead, yes), { view: true, message: lead });
});

test("actionsFor: rows that are not waiting or assigned have no message button; junk and a throwing gate never throw", () => {
  for (const s of ["reported", "result", "message"] as const) assert.equal(actionsFor(hf(s, { to: "backend", from: "backend" }), [lead, back], lead, yes).message, undefined, s);
  assert.doesNotThrow(() => actionsFor(undefined as unknown as Handoff, undefined as unknown as Card[], lead, yes));
  assert.deepEqual(actionsFor(hf("assigned", { to: "backend" }), [lead, back, null as unknown as Card], lead, () => { throw new Error("x"); }), { view: true });
});

test("actionsFor: the input is not changed", () => {
  const h = Object.freeze(hf("waiting", { from: "frontend" }));
  const cards = Object.freeze([Object.freeze(lead), Object.freeze(front)]);
  assert.doesNotThrow(() => actionsFor(h, cards, lead, yes));
});

const src = readFileSync(new URL("collabview.ts", import.meta.url), "utf8");
test("collabview.ts: the word 'stuck' is in no string, the word 'acknowledged' nowhere; no style, no DOM; at most 200 lines", () => {
  const noIdents = src.replace(/\b\w*[Ss][Tt][Uu][Cc][Kk]\w*\b/g, "ID");
  assert.doesNotMatch(noIdents, /stuck/i, "only identifiers (stuckOf, STUCK_MS, stuckIds, hasStuck) may contain it");
  assert.doesNotMatch(src, /acknowledg/i);
  assert.doesNotMatch(src, /\sstyle=|document\.|window\.|innerHTML/);
  assert.ok(src.split("\n").length <= 200);
  assert.match(src, /`Waiting for \$\{ageText\(now - h\.at\)\}`/);
});
