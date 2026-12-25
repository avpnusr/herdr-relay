// lc98-f1a: the rules of the deliverable viewer (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileTypeOf, type DeliverableView } from "./types.ts";
import { STATE_TAGS } from "./missionlogic.ts";
import { approveBlock, firstFile, reviewTag, tabsOf } from "./viewlogic.ts";

const file = (name: string) => ({ name, type: fileTypeOf(name), size: 10 });
const d = (over: Partial<DeliverableView> = {}): DeliverableView => ({ id: "1a2b3c4d", title: "Checkout review", creator: { name: "Pip", role: "Tester", avatar: "pip" }, context: "", state: "ready", rev: 1, newest: 1, files: [], history: [], ...over });

test("fileTypeOf: by the extension; unknown is a download", () => {
  const want: [string, string][] = [["report.md", "markdown"], ["a.PNG", "image"], ["a.jpg", "image"], ["a.jpeg", "image"], ["a.gif", "image"], ["a.webp", "image"], ["a.pdf", "pdf"],
    ["x.patch", "diff"], ["x.diff", "diff"], ["x.spec.ts", "code"], ["x.py", "code"], ["x.txt", "text"], ["x.log", "text"], ["x.csv", "text"], ["x.svg", "code"], ["x.html", "code"],
    ["x.zip", "binary"], ["noext", "binary"], ["constructor", "binary"], ["x.constructor", "binary"], [".md", "markdown"]];
  for (const [name, type] of want) assert.equal(fileTypeOf(name), type, name);
});

test("tabs: labelled by type, the report first, the index of the file kept; a repeated label is the file name", () => {
  const t = tabsOf([file("shot.png"), file("a.spec.ts"), file("report.md"), file("x.patch"), file("x.pdf"), file("x.txt"), file("x.zip")]);
  assert.deepEqual(t.map((x) => [x.index, x.label]), [[2, "Report"], [0, "Screenshot"], [1, "Code"], [3, "Changes"], [4, "PDF"], [5, "Text"], [6, "File"]]);
  assert.deepEqual(tabsOf([file("a.png"), file("b.png")]).map((x) => x.label), ["a.png", "b.png"]);
  assert.deepEqual(tabsOf([file("one.md"), file("two.md")]).map((x) => x.label), ["one.md", "two.md"]);
  assert.deepEqual(tabsOf([]), []);
});

test("approve is blocked with a reason: newer revision, still working, already approved", () => {
  assert.equal(approveBlock(d()), undefined);
  assert.equal(approveBlock(d({ state: "none" })), undefined, "the owner may approve without a requested review");
  assert.equal(approveBlock(d({ state: "changes" })), undefined);
  assert.match(approveBlock(d({ rev: 1, newest: 2 }))!, /newer version/);
  assert.match(approveBlock(d({ state: "working" }))!, /Still working/);
  assert.match(approveBlock(d({ state: "approved" }))!, /approved/i);
});

test("review states are words with a tone", () => {
  assert.deepEqual(reviewTag("ready"), { tone: "attention", word: "Ready for your review" });
  assert.deepEqual(reviewTag("changes"), { tone: "attention", word: "Changes requested" });
  assert.deepEqual(reviewTag("approved"), { tone: "done", word: "Approved" });
  assert.deepEqual(reviewTag("none"), { tone: "neutral", word: "No review requested" });
  assert.deepEqual(reviewTag("working"), { tone: "neutral", word: "Handed in, still working" });
});

test("one state, one name and colour; another agent's review says so; the report opens first [lc98-f11 r14-3]", () => {
  assert.deepEqual(reviewTag("ready"), { tone: STATE_TAGS.ready_for_review.tone, word: STATE_TAGS.ready_for_review.label });
  assert.deepEqual(reviewTag("in_review"), { tone: STATE_TAGS.in_review.tone, word: STATE_TAGS.in_review.label });
  assert.equal(firstFile([file("shot.png"), file("report.md")]), 1);
  assert.equal(firstFile([file("shot.png")]), 0);
  assert.equal(firstFile([]), 0);
});
