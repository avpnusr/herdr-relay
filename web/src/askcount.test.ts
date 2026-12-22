// lc67 p5 T7: the count of the owner's open asks: the pure number, and where it is shown (session row, phone nav Team).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AskView, QueueAnswer } from "../../src/shared/queueview.ts";
import { askBadge, blockedBadge } from "./shellstate.ts";

const ask = (id: string, since = 1): AskView => ({ id, text: "Which?", options: ["A", "B"], since });
const qa = (asks: AskView[] | undefined, session = "acme", state: "ok" | "none" = "ok") => ({ a: { state, holdAll: false, skipped: 0, workers: [], ...(asks !== undefined ? { asks } : {}) } as QueueAnswer, session, at: 1 });

test("askBadge counts the live asks of THIS session's ok answer, nothing else", () => {
  assert.equal(askBadge(qa([ask("aaaaaaaa"), ask("bbbbbbbb")]), "acme"), 2);
  assert.equal(askBadge(qa([ask("aaaaaaaa")]), "other"), 0, "an answer of another session (a switch, a stale answer)");
  assert.equal(askBadge(qa([ask("aaaaaaaa")]), undefined), 0, "no session");
  assert.equal(askBadge(undefined, "acme"), 0, "no answer yet");
  assert.equal(askBadge(qa(undefined), "acme"), 0, "an answer without asks");
  assert.equal(askBadge(qa([ask("aaaaaaaa")], "acme", "none"), "acme"), 0, "a state that is not ok");
});

test("askBadge leaves out the asks the owner already answered (the room's hidden set)", () => {
  const h = new Set(["aaaaaaaa:1"]);
  assert.equal(askBadge(qa([ask("aaaaaaaa"), ask("bbbbbbbb")]), "acme", h), 1);
  assert.equal(askBadge(qa([ask("aaaaaaaa", 2)]), "acme", h), 1, "same id, new since: a new ask");
});

test("blockedBadge stays the server's count only", () => {
  assert.equal(blockedBadge({ name: "a", state: "running", counts: { blocked: 2, working: 0, idle: 0, done: 0, unknown: 0 } } as never), 2);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
test("source: useAskCount is the one reader (queue answer + hidden set); SessionList adds the asks to the SELECTED session's badge only", () => {
  const h = read("useAskCount.ts");
  assert.match(h, /askBadge\(qa, session, session === undefined \? undefined : hiddenFor\(hidden, session\)\)/);
  const l = read("SessionList.tsx");
  assert.match(l, /useAskCount\(selected\)/);
  assert.match(l, /asks=\{s\.name === selected \? asks : 0\}/);
  assert.match(l, /const total = blocked \+ asks;/);
  assert.match(l, /shortcut: one queue loop/);
  assert.match(l, /title=\{asks === 0 \? `\$\{blocked\} blocked` : `\$\{total\} waiting for you`\}/);
  assert.match(read("shellstate.ts"), /export const blockedBadge = \(s: SessionSummary\): number => s\.counts\.blocked;/);
});
