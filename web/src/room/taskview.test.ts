// [lc66 A] The card's "Current task": a short title from the lead's latest confirmed message, only while the agent is working. Pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardTask, taskTitle, TASK_TITLE_MAX } from "./taskview.ts";
import type { CardMsg } from "./cardlines.ts";

const NOW = 10_000_000_000;
const MIN = 60_000;
const msg = (full: string, over: Partial<CardMsg> = {}): CardMsg => ({ id: "m1", at: NOW - 12 * MIN, line: full, full, truncated: false, ...over });
const card = (o: { state?: "working" | "idle" | "blocked" | "done" | "unknown"; task?: string } = {}) => ({ state: o.state ?? "working", ...(o.task !== undefined ? { task: o.task } : {}) });

test("taskTitle: a leading heading is the title, marks stripped", () => {
  assert.equal(taskTitle("# lc65-r1: two security fixes\n\nBody text. More."), "lc65-r1: two security fixes");
  assert.equal(taskTitle("\n\n## **Fix** the `parser`\nrest"), "Fix the parser");
});

test("taskTitle: else the first sentence (up to `. `, `? `, `! ` or a newline, whichever is first)", () => {
  assert.equal(taskTitle("Please fix the login form. Then run the tests."), "Please fix the login form");
  assert.equal(taskTitle("Can you check the logs? I need them soon."), "Can you check the logs?");
  assert.equal(taskTitle("Stop now! Really."), "Stop now!");
  assert.equal(taskTitle("First line without a stop\nsecond line. third"), "First line without a stop");
  assert.equal(taskTitle("One sentence only."), "One sentence only");
  assert.equal(taskTitle("no punctuation at all"), "no punctuation at all");
  assert.equal(taskTitle("version 1.2 ships today"), "version 1.2 ships today", "a dot inside a word is not a sentence end");
});

test("taskTitle: a fenced code block is never the title; the first paragraph after it is", () => {
  assert.equal(taskTitle("```\nrm -rf nothing\n```\nRun the cleanup. Carefully."), "Run the cleanup");
  assert.equal(taskTitle("```ts\nconst a = 1;\n```"), undefined);
});

test("taskTitle: lists and quotes give their first item / first words; marks stay out", () => {
  assert.equal(taskTitle("- fix the bug\n- add tests"), "fix the bug");
  assert.equal(taskTitle("1. deploy the build. then wait\n2. relax"), "deploy the build");
  assert.equal(taskTitle("> the lead said: wait. ok"), "the lead said: wait");
});

test("taskTitle: whitespace collapsed; empty or blank text is undefined; hostile text stays text", () => {
  assert.equal(taskTitle("   \n\n  "), undefined);
  assert.equal(taskTitle(""), undefined);
  assert.equal(taskTitle("a    b \t c"), "a b c");
  assert.equal(taskTitle("<script>alert(1)</script> **x** now"), "<script>alert(1)</script> x now");
  assert.equal(taskTitle("npm run test:unit -- --watch"), "npm run test:unit -- --watch", "a command is just text");
});

test("taskTitle: at most 90 UTF-16 units, cut with an ellipsis, never splitting a surrogate pair", () => {
  assert.equal(TASK_TITLE_MAX, 90);
  const ok = "x".repeat(90);
  assert.equal(taskTitle(ok), ok);
  const cut = taskTitle("y".repeat(200))!;
  assert.equal(cut.length, 90);
  assert.ok(cut.endsWith("…"));
  const emoji = taskTitle("z".repeat(88) + "😀😀😀")!; // the pair straddles the cut at unit 89
  assert.ok(emoji.length <= 90 && emoji.endsWith("…"));
  assert.ok(!/[\ud800-\udbff]…$/.test(emoji), "no lone high surrogate before the ellipsis");
  assert.equal(emoji, "z".repeat(88) + "…");
});

test("cardTask: only while working", () => {
  for (const state of ["idle", "blocked", "done", "unknown"] as const) assert.equal(cardTask(card({ state, task: "t1" }), msg("Do it."), "Milo", NOW), undefined, state);
  assert.notEqual(cardTask(card(), msg("Do it."), "Milo", NOW), undefined);
});

test("cardTask: the lead's message gives the title and `from <lead> · <age>`", () => {
  assert.deepEqual(cardTask(card(), msg("# Ship it\nnow"), "Milo", NOW), { title: "Ship it", src: "from Milo · 12 min ago" });
});

test("cardTask: the queue task id joins the small line; without a message it is the title (today's `Task <id>`)", () => {
  assert.deepEqual(cardTask(card({ task: "lc65-r1" }), msg("Fix it. Now."), "Milo", NOW), { title: "Fix it", src: "Task lc65-r1 · from Milo · 12 min ago" });
  assert.deepEqual(cardTask(card({ task: "lc65-r1" }), undefined, "Milo", NOW), { title: "Task lc65-r1" });
});

test("cardTask: nothing known = no task (the card shows no box, no `No assignment known`)", () => {
  assert.equal(cardTask(card(), undefined, "Milo", NOW), undefined);
  assert.equal(cardTask(card(), msg("```\ncode only\n```"), "Milo", NOW), undefined, "a message with no title is no task");
  assert.deepEqual(cardTask(card({ task: "t9" }), msg("   "), "Milo", NOW), { title: "Task t9" });
});

test("cardTask: an unreadable age is left out", () => {
  assert.deepEqual(cardTask(card(), msg("Go.", { at: NOW + 10 * MIN }), "Milo", NOW), { title: "Go", src: "from Milo" });
});
