// lc98-w6: the briefing (design 4.4 + G8): fixed sentences over recorded facts, the lead's words apart.
import { briefing, NOTHING_RECORDED, type BriefingInput } from "./briefing.ts";
import { normalizeWorkText } from "./work.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const none: BriefingInput = { results: [], objectives: [], ready: 0, questions: 0, blockers: 0, running: 0 };
const say = (o: Partial<BriefingInput>) => briefing({ ...none, ...o });

test("briefing: nothing recorded says so, and nothing else", () => {
  assert.deepEqual(say({}), { records: NOTHING_RECORDED });
  assert.equal(NOTHING_RECORDED, "Nothing has been recorded yet");
});

test("briefing: one sentence per fact", () => {
  assert.equal(say({ results: [{ who: "Pip", title: "Old", ts: 1 }, { who: "Pip", title: "Test desktop checkout", summary: "All green.", ts: 2 }] }).records, "Pip completed Test desktop checkout: All green.");
  assert.equal(say({ results: [{ who: "Ada", title: "Form", ts: 1 }] }).records, "Ada completed Form.");
  assert.equal(say({ ready: 1 }).records, "1 result is ready for your review.");
  assert.equal(say({ ready: 2 }).records, "2 results are ready for your review.");
  assert.equal(say({ questions: 1 }).records, "1 question waits for your answer.");
  assert.equal(say({ ready: 2, questions: 3 }).records, "2 results are ready for your review and 3 questions wait for your answer.");
  assert.equal(say({ blockers: 1 }).records, "1 assignment is blocked.");
  assert.equal(say({ blockers: 2 }).records, "2 assignments are blocked.");
  assert.equal(say({ running: 1 }).records, "1 assignment is in progress.");
  assert.equal(say({ running: 2 }).records, "2 assignments are in progress.");
  assert.equal(say({ objectives: [{ title: "Checkout" }] }).records, "Objective completed: Checkout.");
  assert.equal(say({ objectives: [{ title: "A" }, { title: "B" }] }).records, "2 objectives are completed.");
});

test("briefing: at most three sentences - newest result, then what needs the owner, then the rest", () => {
  const all: Partial<BriefingInput> = { results: [{ who: "Ada", title: "Form", ts: 1 }], objectives: [{ title: "Checkout" }], ready: 1, blockers: 1, running: 1 };
  assert.equal(say(all).records, "Ada completed Form. 1 result is ready for your review. 1 assignment is blocked.");
  assert.equal(say({ ...all, ready: 0, blockers: 0 }).records, "Ada completed Form. Objective completed: Checkout. 1 assignment is in progress.");
});

test("briefing: the lead's words come apart from the records and replace 'nothing recorded'", () => {
  assert.deepEqual(say({ lead: "Both halves are merged", running: 1 }), { lead: "Both halves are merged", records: "1 assignment is in progress." });
  assert.deepEqual(say({ lead: "Both halves are merged" }), { lead: "Both halves are merged" });
  assert.deepEqual(say({ lead: "‮  " }), { records: NOTHING_RECORDED });
});

test("briefing: hostile and long input stays one bounded line per field", () => {
  const r = say({ lead: "a\nb‮".repeat(2000), results: [{ who: "P\n".repeat(100), title: "<img>".repeat(100), summary: "😀".repeat(900), ts: 1 }] });
  for (const s of [r.lead!, r.records!]) {
    assert.ok(s.length <= 2000 && s.length > 100);
    assert.equal(normalizeWorkText(s, 2000), s, "what a work.mission answer accepts");
    assert.ok(!/[\n\r‮]/.test(s) && s === s.trim() && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(s));
  }
});

test("briefing: a count that is not a positive whole number says nothing", () => {
  assert.deepEqual(say({ ready: -1, questions: 1.5, blockers: Number.NaN, running: 0 }), { records: NOTHING_RECORDED });
});


test("[lc98-x10 1] queued work is a separate sentence and records come before the lead's words", () => {
  const withQueued = { ...none, queued: 1 };
  assert.equal(briefing(withQueued).records, "1 assignment is queued.");
  assert.equal(briefing({ ...none, queued: 2 }).records, "2 assignments are queued.");
  assert.equal(briefing({ ...none, running: 1, queued: 2 }).records, "1 assignment is in progress and 2 assignments are queued.");
  assert.deepEqual(Object.keys(say({ lead: "Both halves are merged", running: 1 })), ["records", "lead"]);
});


test("[lc98-x11 4] open work has its own count and combines with running and queued", () => {
  assert.equal(say({ open: 1 }).records, "1 assignment is open.");
  assert.equal(say({ open: 2 }).records, "2 assignments are open.");
  assert.equal(say({ running: 1, open: 2 }).records, "1 assignment is in progress and 2 assignments are open.");
  assert.equal(say({ running: 1, queued: 2, open: 3 }).records, "1 assignment is in progress and 2 assignments are queued and 3 assignments are open.");
  assert.deepEqual(say({ open: 0 }), { records: NOTHING_RECORDED });
});
