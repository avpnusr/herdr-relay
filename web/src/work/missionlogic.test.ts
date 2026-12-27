// lc98-f2a: the pure rules of the Missions screens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WORK_STATES } from "../../../src/shared/workstate.ts";
import { WORK_CRITERIA_MAX, WORK_CRITERION_MAX, WORK_OBJECTIVE_MAX, WORK_TITLE_MAX } from "../../../src/shared/work.ts";
import { ASK_CLOSED_TEXT } from "../../../src/shared/askanswer.ts";
import {
  ACTION_LABELS, MISSION_FILTERS, STATE_TAGS, STATUS_TAGS, barTotal, blockerLine, confirmText, costText, editorDirty, editorDraft, editorForm, editorProblem,
  REASON_TEXT, filterMissions, firstDecision, openWorkOf, ownersOf, progressText, reviewHrefOf, rowActions, showsMeta, assignPatch, briefSection, answeredText,
} from "./missionlogic.ts";
import { briefText } from "../../../src/server/workbrief.ts";
import type { AssignmentView, MissionCard, PartView } from "./types.ts";

const card = (over: Partial<MissionCard>): MissionCard => ({
  id: "m-00000001", href: "#/x", title: "Guest checkout", objective: "Buy without a login", status: "active",
  lead: { name: "Milo", avatar: "milo" }, participants: [], progress: { completed: 0, total: 0 }, decisions: 0, blockers: [], deliverables: 0, ...over,
});
const part = (over: Partial<PartView> = {}): PartView => ({ id: "aaaaaaaa", member: { name: "Pip", avatar: "pip" }, task: "test-mobile", state: "working", ...over });
const row = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  id: "aaaaaaaa", title: "Test mobile", state: "working", parts: [part()], buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [], ...over,
});

test("filters: the five of the spec, one status each, All is everything", () => {
  assert.deepEqual(MISSION_FILTERS.map((f) => f.label), ["All", "Active", "Needs attention", "Completed", "Archived"]);
  const list = [card({ id: "m-1", status: "active" }), card({ id: "m-2", status: "needs_attention" }), card({ id: "m-3", status: "completed" }), card({ id: "m-4", status: "archived" })];
  const ids = (f: (typeof MISSION_FILTERS)[number]["id"]) => filterMissions(list, f, "").map((m) => m.id);
  assert.deepEqual(ids("all"), ["m-1", "m-2", "m-3", "m-4"]);
  assert.deepEqual(ids("active"), ["m-1"]);
  assert.deepEqual(ids("needs_attention"), ["m-2"]);
  assert.deepEqual(ids("completed"), ["m-3"]);
  assert.deepEqual(ids("archived"), ["m-4"]);
});

test("search: title and objective, any case, together with the filter", () => {
  const list = [card({ id: "m-1" }), card({ id: "m-2", title: "Release", objective: "Ship the CHECKOUT" }), card({ id: "m-3", title: "Docs", objective: "Write" })];
  assert.deepEqual(filterMissions(list, "all", "  checkout ").map((m) => m.id), ["m-1", "m-2"]);
  assert.deepEqual(filterMissions(list, "completed", "checkout"), []);
  assert.equal(filterMissions(list, "all", "").length, 3);
});

test("progress: words, never a percentage; no bar without a reliable total", () => {
  assert.equal(progressText({ completed: 3, total: 4 }), "3 of 4 complete");
  assert.equal(progressText({ completed: 3, total: 4, incomplete: true }), "at least 3 complete");
  assert.equal(progressText({ completed: 0, total: 0 }), "No assignments yet");
  assert.equal(barTotal({ completed: 3, total: 4 }), 4);
  assert.equal(barTotal({ completed: 3, total: 4, incomplete: true }), 0);
});

test("every state and status has words and a tone", () => {
  for (const s of WORK_STATES) assert.ok(STATE_TAGS[s].label.length > 0, s);
  assert.equal(STATE_TAGS.done.label, "Done");
  assert.equal(STATE_TAGS.done.tone, "done");
  assert.equal(STATE_TAGS.ready_for_review.label, "Ready for your review");
  assert.equal(STATE_TAGS.ready_for_review.tone, "attention");
  assert.equal(STATE_TAGS.no_result.label, "No result yet");
  assert.equal(STATE_TAGS.cancelled.tone, "neutral");
  assert.deepEqual(Object.values(STATUS_TAGS).map((t) => t.label).sort(), ["Active", "Archived", "Completed", "Needs attention"]);
  assert.equal(blockerLine({ title: "Test mobile", kind: "cannot_start", note: "Pip is offline" }), "Cannot start: Test mobile (Pip is offline)");
  assert.equal(blockerLine({ title: "Test mobile", kind: "hold" }), "On hold: Test mobile");
});

test("row actions follow the state", () => {
  assert.deepEqual(rowActions(part({ state: "queued" })), ["edit", "reassign", "cancel"]);
  for (const state of ["open", "delivered", "working", "no_result"] as const) {
    assert.deepEqual(rowActions(part({ state })), ["stop", "done"], state);
    assert.deepEqual(rowActions(part({ state, idle: true })), ["stop", "close", "done"], state);
  }
  assert.equal(ACTION_LABELS.done, "Mark as done");
  assert.deepEqual(rowActions(part({ state: "stopping" })), []);
  assert.deepEqual(rowActions(part({ state: "stopping", idle: true })), ["close"]);
  assert.deepEqual(rowActions(part({ state: "cancelled" })), ["again"]);
  for (const state of ["in_review", "ready_for_review", "changes_requested", "done"] as const) assert.deepEqual(rowActions(part({ state })), [], state);
});

test("a confirmation names the member and the task", () => {
  for (const a of ["cancel", "stop", "close"] as const) {
    const s = confirmText(a, "Test mobile", part());
    assert.match(s, /Pip/, a);
    assert.match(s, /Test mobile/, a);
    assert.match(s, /test-mobile/, a);
  }
});

test("open work is what is neither done nor cancelled, per member", () => {
  const rows = [
    row({ title: "Flow", state: "done", parts: [part({ state: "done" })] }),
    row({ title: "Cart", state: "cancelled", parts: [part({ state: "cancelled" }), part({ state: "done" })] }),
    row({ title: "Mobile", parts: [part({ state: "done" }), part({ member: { name: "Ada", avatar: "ada" }, state: "ready_for_review" })] }),
  ];
  assert.deepEqual(openWorkOf(rows), ["Mobile (Ada): Ready for your review"]);
});

test("the mission actions point at a real row", () => {
  const ask = { id: "q1", text: "Which?", options: ["A"], when: "10:00" };
  assert.equal(firstDecision([row(), row({ id: "b", decisions: [{ ...ask, answered: "A" }] })]), undefined);
  assert.equal(firstDecision([row(), row({ id: "b", decisions: [ask] })]), "b");
  const ready = row({ state: "ready_for_review", reviewHref: "#/d/1" });
  assert.equal(reviewHrefOf([row({ deliverables: [{ title: "x", href: "#/d/0" }] }), ready]), "#/d/1");
  assert.equal(reviewHrefOf([row()]), undefined);
});

test("owners: the first member and how many more, each counted once", () => {
  const ada = part({ member: { name: "Ada", avatar: "ada" } });
  assert.deepEqual(ownersOf(row({ parts: [part(), ada, part()] })), { member: { name: "Pip", avatar: "pip" }, more: 1 });
  assert.deepEqual(ownersOf(row()), { member: { name: "Pip", avatar: "pip" }, more: 0 });
});

test("the sub line only on unfinished rows", () => {
  assert.equal(showsMeta(row({ state: "queued", meta: "x" })), true);
  assert.equal(showsMeta(row({ state: "done", meta: "x" })), false);
  assert.equal(showsMeta(row({ state: "cancelled", meta: "x" })), false);
  assert.equal(showsMeta(row({ state: "queued" })), false);
});

test("cost: a lower bound, rounded down, or nothing", () => {
  assert.equal(costText(undefined), "Reading…");
  assert.equal(costText(null), "Not attributable");
  assert.equal(costText("unread"), "Could not be read", "a failed read claims nothing about the cost [lc98-f10 r12-11]");
  assert.equal(costText({ atLeast: 1.209 }), "At least $1.20 (pi's estimate)");
  assert.equal(costText({ atLeast: 1.2, from: 3, of: 5 }), "At least $1.20, from 3 of 5 assignments (pi's estimate)");
  assert.equal(costText({ atLeast: 0.004 }), "Under $0.01 recorded (pi's estimate)");
  assert.equal(costText({ atLeast: 0.29 }), "At least $0.29 (pi's estimate)"); // no float loss
  assert.equal(costText({ atLeast: NaN }), "Not attributable");
});

test("editor: create sends what was typed, one line each", () => {
  const f = { title: "  Guest \n checkout ", objective: "Buy\n\nwithout a login", criteria: "Order works\n\n  Cart   survives \n" };
  assert.equal(editorProblem(f), undefined);
  assert.deepEqual(editorDraft(f), { title: "Guest checkout", objective: "Buy without a login", criteria: ["Order works", "Cart survives"] });
  assert.equal(editorDirty(f), true);
  assert.equal(editorDirty(editorForm()), false);
});

test("editor: the server's limits, said before sending", () => {
  const ok = { title: "t", objective: "o", criteria: "" };
  assert.equal(editorProblem({ title: "x".repeat(WORK_TITLE_MAX), objective: "x".repeat(WORK_OBJECTIVE_MAX), criteria: `${"x".repeat(WORK_CRITERION_MAX)}\n`.repeat(WORK_CRITERIA_MAX) }), undefined);
  assert.match(editorProblem({ ...ok, title: " " })!, /title/i);
  assert.match(editorProblem({ ...ok, objective: "" })!, /objective/i);
  assert.match(editorProblem({ ...ok, title: "x".repeat(WORK_TITLE_MAX + 1) })!, /80/);
  assert.match(editorProblem({ ...ok, objective: "x".repeat(WORK_OBJECTIVE_MAX + 1) })!, /2000/);
  assert.match(editorProblem({ ...ok, criteria: "a\n".repeat(WORK_CRITERIA_MAX + 1) })!, /10/);
  assert.match(editorProblem({ ...ok, criteria: `a\n${"x".repeat(WORK_CRITERION_MAX + 1)}` })!, /Criterion 2.*200/);
});

test("editor: an edit sends only the changed fields, with the newest revision", () => {
  const opened = { title: "T", objective: "O", criteria: ["a"], rev: 3 };
  const f = { ...editorForm(opened), title: "T2" };
  assert.deepEqual(editorDraft(f, opened), { title: "T2", rev: 3 });
  assert.deepEqual(editorDraft(f, opened, 5), { title: "T2", rev: 5 }); // after "changed": same input, the newer revision
  assert.equal(editorProblem(editorForm(opened), opened), "Nothing is changed yet.");
  assert.deepEqual(editorDraft({ ...editorForm(opened), criteria: "" }, opened), { criteria: [], rev: 3 });
});

test("assignment edit: only what changed goes out; an empty title or description keeps what is there [lc98-f1w]", () => {
  const row = { title: "Payment form", text: "Build it." };
  const same = { title: "Payment form", text: "Build it.", expect: "", pri: "" as const };
  assert.deepEqual(assignPatch(row, same), {});
  assert.deepEqual(assignPatch(row, { title: " Pay — “form” ", text: "  Build it well. ", expect: "Works", pri: "high" }), { title: "Pay - 'form'", text: "Build it well.", expect: "Works", pri: "high" });
  assert.deepEqual(assignPatch(row, { ...same, title: "<>", text: "" }), {});
  assert.deepEqual(assignPatch({ title: "T" }, { title: "T", text: "New", expect: "", pri: "" }), { text: "New" });
});

test("assignment edit: an emptied expected outcome or instruction goes out as \"\" and clears it [lc98-f6]", () => {
  const row = { title: "T", text: "Do", expect: "Works", extra: "Ask first" };
  const same = { title: "T", text: "Do", expect: "Works", extra: "Ask first", pri: "" as const };
  assert.deepEqual(assignPatch(row, same), {});
  assert.deepEqual(assignPatch(row, { ...same, expect: "  ", extra: "" }), { expect: "", extra: "" });
  assert.deepEqual(assignPatch(row, { ...same, extra: "Ask Milo" }), { extra: "Ask Milo" });
  assert.deepEqual(assignPatch({ title: "T" }, { title: "T", text: "", expect: "", extra: "", pri: "" }), {}, "nothing there, nothing cleared");
});

test("brief sections: the owner's quoted text of a brief the server wrote, headings inside it stay text [lc98-f6]", () => {
  const b = briefText({ kind: "task", task: "w-12345678", prefix: "shop", title: "T", text: "Do it\n\n## Expected outcome\nnot a heading", expect: "Works\n\nalways", extra: "> quoted", to: "lead" });
  assert.equal(briefSection(b, "Objective"), "Do it\n\n## Expected outcome\nnot a heading");
  assert.equal(briefSection(b, "Expected outcome"), "Works\n\nalways");
  assert.equal(briefSection(b, "Additional instructions"), "> quoted");
  assert.equal(briefSection(briefText({ kind: "task", task: "w-12345678", prefix: "shop", title: "T", text: "Do it", to: "lead" }), "Expected outcome"), "");
});

test("Stop on the lead's objective says what happens to its open parts [lc98-f13]", () => {
  const lead = part({ member: { name: "Milo", avatar: "milo" }, task: "checkout" });
  assert.equal(confirmText("stop", "Checkout", lead, 3), `Stop Milo's work on "Checkout" (checkout)? The files stay as they are. Milo is asked to stop its 3 open parts.`);
  assert.match(confirmText("stop", "Checkout", lead, 1), /Milo is asked to stop its 1 open part\.$/);
  for (const s of [confirmText("stop", "Checkout", lead), confirmText("stop", "Checkout", lead, 0), confirmText("close", "Checkout", lead, 2), confirmText("cancel", "Checkout", lead, 2)]) assert.doesNotMatch(s, /open part/);
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /confirmText\(confirm, title, part, openParts, part\.review\)/);
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /openParts=\{row\.openParts\}/);
  // [lc98-r18] a row with several parts: only the objective itself gets the sentence
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /openParts=\{\/\^w\[0-9a-f\]\{8\}\$\/\.test\(p\.task\) \? row\.openParts : undefined\}/);
});

test("a brief that waits for the input box says so, like the queue page [lc98-f13]", () => {
  assert.equal(REASON_TEXT.no_editor, "the agent's input box is not visible");
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /Waiting: \$\{REASON_TEXT\[row\.reason\]\}/);
});

test("Mark as done says when the agent is working and that a review gets no verdict [lc109]", () => {
  assert.equal(confirmText("done", "Test mobile", part({ state: "open" })), 'Mark "Test mobile" (test-mobile) as done for Pip?');
  assert.equal(confirmText("done", "Test mobile", part({ state: "working" })), 'Mark "Test mobile" (test-mobile) as done for Pip? Pip is working: the agent is not stopped. A summary or report it sends with done later is not stored.');
  assert.doesNotMatch(confirmText("done", "Test mobile", part({ state: "working", idle: true })), /is working/);
  assert.match(confirmText("done", "Test mobile", part({ state: "delivered" }), 0, true), /for Pip\? The review closes without a verdict\.$/);
  assert.doesNotMatch(confirmText("done", "Test mobile", part({ state: "delivered" })), /verdict/);
});

test("Mark as done asks first, then sends assign.done for that record [lc109]", () => {
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /const CONFIRMED: readonly RowAction\[\] = \["cancel", "stop", "close", "done"\];/);
  assert.match(readFileSync(new URL("./useRowActions.tsx", import.meta.url), "utf8"), /if \(action === "done"\) \{ submit\(`done:\$\{part\}`, \{ t: "assign\.done", session, id: part \}\); return; \}/);
});

test("Mark as done says that the chosen reviewer starts, and that a late report is lost [lc109]", () => {
  assert.equal(confirmText("done", "Test mobile", part({ state: "open", reviewNext: true })), 'Mark "Test mobile" (test-mobile) as done for Pip? The chosen reviewer starts now.');
  assert.match(confirmText("done", "Test mobile", part({ state: "working", reviewNext: true })), /not stored\. The chosen reviewer starts now\.$/);
  assert.doesNotMatch(confirmText("done", "Test mobile", part({ state: "working", idle: true, reviewNext: true })), /not stored/);
  assert.doesNotMatch(confirmText("done", "Test mobile", part({ state: "open" })), /reviewer|not stored/);
});

test("Mark as done is not offered while the part has open parts: the server always refuses it [lc109]", () => {
  for (const state of ["open", "delivered", "working", "no_result"] as const) {
    assert.deepEqual(rowActions(part({ state }), 2), ["stop"], state);
    assert.deepEqual(rowActions(part({ state }), 0), ["stop", "done"], state);
  }
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /const offered = rowActions\(part, openParts\);/);
});

test("an ask closed with \"Already answered\" is not shown as something the owner answered [lc113-a4]", () => {
  assert.equal(answeredText("Use SQLite"), "You answered: Use SQLite");
  assert.equal(answeredText(null), "Answer not recorded");
  assert.equal(answeredText(ASK_CLOSED_TEXT), "Closed by the owner without a recorded answer");
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /\{answeredText\(d\.answered\)\}/);
});
