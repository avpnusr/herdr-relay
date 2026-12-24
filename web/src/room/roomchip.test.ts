import { test } from "node:test";
import assert from "node:assert/strict";
import { chipText, chipWord } from "./roomchip.ts";
import { personaFor } from "./personas.ts";
import type { Card, CardState } from "./roomview.ts";

const card = (state: CardState, over: Partial<Card> = {}): Card => ({ paneId: "w1:p1", session: "s", persona: personaFor("backend"), role: "backend", state, cs: { variant: "idle", line: "available", bucket: "idle" }, label: "Kit", ...over });

test("chipText: a short label for every state", () => {
  const want: Record<CardState, string> = { working: "Working", blocked: "Waiting for input", idle: "Available", done: "Finished", waiting: "Waiting", paused: "Blocked", unknown: "Unknown", input: "Waiting for input" };
  for (const [s, t] of Object.entries(want)) assert.equal(chipText(card(s as CardState)), t, s);
});
test("chipText: a waiting card names who it waits for, as declared", () => {
  assert.equal(chipText(card("waiting", { waiting: { on: "kit", text: "x", since: 1 } })), "Waiting for Kit");
  assert.equal(chipText(card("waiting", { waiting: { on: "backend", text: "x", since: 1 } })), "Waiting for Backend developer", "a role key is never shown raw");
});
test("chipText: never throws on an odd state and never returns an empty text", () => {
  assert.equal(chipText(card("weird" as CardState)), "Unknown");
});

test("chipWord: the tile's status is one word: a waiting card does not say on whom [lc76]", () => {
  const c = { state: "waiting", cs: { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: "backend", since: 1, via: "wait" } } } as unknown as Parameters<typeof chipWord>[0];
  assert.equal(chipWord(c), "Waiting");
  assert.equal(chipWord({ ...c, state: "done" }), "Finished");
});
