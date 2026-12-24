// lc67 E5: collabrow.ts, the pure view of one panel row: names, persona, sentence, chip words, age, which rows are overdue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rowView, stuckIdsOf } from "./collabrow.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";
import { personaFor } from "./personas.ts";
import type { Card } from "./roomview.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const hf = (state: HandoffState, over: Partial<Handoff> = {}): Handoff =>
  ({ id: `${state}-1`, from: "lead", to: "backend", subject: "Migrate", state, at: NOW - 4 * MIN, ref: { t: "assign", worker: "backend", task: "t1", review: false }, ...over });
const card = (paneId: string, role: string, label: string, variant = "working"): Card =>
  ({ paneId, role, label, persona: personaFor(role), cs: { variant } }) as unknown as Card;
const lead = card("p1", "lead", "Milo");
const back = card("p2", "backend", "Kit");

test("rowView: names from the cards (case-insensitive role), the sentence of handoffSentence, chip words of handoffLabel, age 'N min ago'", () => {
  const v = rowView(hf("assigned"), [lead, back], NOW, false);
  assert.equal(v.sentence, "Milo → Kit: Migrate");
  assert.equal(v.label, "Assigned");
  assert.equal(v.when, "4 min ago");
  assert.equal(v.icon, "bolt");
  assert.equal(v.open, back);
  assert.equal(v.b, back.persona);
  assert.equal(v.a, lead.persona);
  assert.equal(v.stuck, false);
  assert.equal(rowView(hf("assigned", { to: "BACKEND " }), [lead, back], NOW, false).open, back);
});

test("rowView: an unknown role is its sanitized text (clamped to 40), a persona from the role, nothing to open", () => {
  const v = rowView(hf("assigned", { to: `<b>${"x".repeat(60)}</b>`, from: "ghost" }), [lead], NOW, false);
  assert.ok(v.sentence.startsWith("ghost → b"));
  assert.equal(v.open, undefined);
  assert.ok(v.sentence.length < 130);
  assert.ok(v.sentence.endsWith(`→ b${"x".repeat(39)}: Migrate`), v.sentence);
  assert.equal(v.a.file, personaFor("ghost").file);
  assert.equal(rowView(hf("assigned", { to: "" , from: ""}), [], NOW, false).sentence, "an agent → an agent: Migrate");
});

test("rowView: two cards with one role: no card to open, the role text as name (ambiguous is never a guess)", () => {
  const v = rowView(hf("assigned"), [lead, back, card("p9", "backend", "Pip")], NOW, false);
  assert.equal(v.open, undefined);
  assert.match(v.sentence, /→ backend: Migrate$/);
});

test("rowView: icon per state: assigned bolt, result check, reported and waiting circle, message chat", () => {
  const want: Record<HandoffState, string> = { assigned: "bolt", result: "check", reported: "circle", waiting: "circle", message: "chat" };
  for (const s of Object.keys(want) as HandoffState[]) assert.equal(rowView(hf(s, { ref: { t: "messages", n: 1 } }), [lead, back], NOW, false).icon, want[s], s);
});

test("rowView: a message row says 'Message', a result 'Result delivered · recorded', reported 'Reported done (not recorded)'", () => {
  assert.equal(rowView(hf("message", { ref: { t: "messages", n: 2 } }), [lead, back], NOW, false).label, "Message");
  assert.equal(rowView(hf("result"), [lead, back], NOW, false).label, "Result delivered · recorded");
  assert.equal(rowView(hf("reported"), [lead, back], NOW, false).label, "Reported done (not recorded)");
});

test("rowView: an overdue row says exactly 'Waiting for <age>' and has no extra age; an overdue assigned row adds '<Name> has not started'", () => {
  const w = rowView(hf("waiting", { from: "lead", to: "backend", at: NOW - 25 * MIN }), [lead, back], NOW, true);
  assert.equal(w.label, "Waiting for 25 min");
  assert.equal(w.when, "");
  assert.equal(w.sub, undefined);
  const a = rowView(hf("assigned", { at: NOW - 40 * MIN }), [lead, back], NOW, true);
  assert.equal(a.label, "Waiting for 40 min");
  assert.equal(a.sub, "Kit has not started");
  assert.equal(rowView(hf("assigned", { at: NOW - 40 * MIN }), [lead, back], NOW, false).sub, undefined);
});

test("rowView: 'now' reads 'just now'; a time in the future reads 'just now'", () => {
  assert.equal(rowView(hf("assigned", { at: NOW }), [lead, back], NOW, false).when, "just now");
  assert.equal(rowView(hf("assigned", { at: NOW + 30_000 }), [lead, back], NOW, false).when, "just now");
});

test("rowView: the key is id|state (a brief that becomes a result is one row, a new key for the animation)", () => {
  assert.equal(rowView(hf("assigned"), [lead, back], NOW, false).key, "assigned-1|assigned");
  assert.equal(rowView(hf("assigned"), [lead, back], NOW, false).id, "assigned-1");
});

test("stuckIdsOf: waiting 15 min and assigned 15 min with an IDLE worker; a working worker or a young row is not", () => {
  const idle = card("p2", "backend", "Kit", "idle");
  const hs = [hf("waiting", { id: "w", at: NOW - 16 * MIN }), hf("assigned", { id: "a", at: NOW - 20 * MIN }), hf("assigned", { id: "young", at: NOW - 5 * MIN }), hf("result", { id: "r", at: NOW - 3 * 3600_000 })];
  assert.deepEqual([...stuckIdsOf(hs, [lead, idle], NOW)].sort(), ["a", "w"]);
  assert.deepEqual([...stuckIdsOf(hs, [lead, back], NOW)].sort(), ["w"], "the worker works: only the wait counts");
  assert.deepEqual([...stuckIdsOf(hs, [lead], NOW)].sort(), ["w"], "no worker card: not idle");
});

test("junk never throws", () => {
  assert.doesNotThrow(() => rowView(undefined as unknown as Handoff, undefined as unknown as Card[], NOW, false));
  assert.doesNotThrow(() => stuckIdsOf(undefined as unknown as Handoff[], [], NOW));
  assert.doesNotThrow(() => stuckIdsOf([null as unknown as Handoff], [null as unknown as Card], NOW));
});

const src = readFileSync(new URL("collabrow.ts", import.meta.url), "utf8");
test("collabrow.ts: no 'stuck' in a string, no DOM/JSX/style, at most 200 lines", () => {
  assert.doesNotMatch(src.replace(/\b\w*[Ss]tuck\w*\b/g, "ID"), /stuck/i);
  assert.doesNotMatch(src, /\sstyle=|document\.|innerHTML|<[a-z]+[ /]/);
  assert.ok(src.split("\n").length <= 200);
});
