// lc98-f1a: the rules of the deliverable viewer (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileTypeOf, type DeliverableView } from "./types.ts";
import { STATE_TAGS } from "./missionlogic.ts";
import { approveBlock, approveWarnings, firstFile, reviewTag, tabsOf } from "./viewlogic.ts";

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

test("beside Approve [lc114-b1]: an unanswered review and a reviewer who asked for changes are said, nothing else", () => {
  assert.deepEqual(approveWarnings("in_review", [{ name: "Remy", open: true }]), ["Remy has not answered yet. Approving accepts it without that review; a review already queued still runs."]);
  assert.deepEqual(approveWarnings("in_review", []), ["The requested review has no answer yet. Approving accepts it without that review."]);
  assert.deepEqual(approveWarnings("changes", [{ name: "Remy", verdict: "changes", at: 2 }, { name: "Pip", verdict: "approved", at: 1 }]), ["Remy asked for changes. Approving accepts this version anyway."]);
  assert.deepEqual(approveWarnings("ready", [{ name: "Remy", verdict: "changes", at: 1 }, { name: "Pip", verdict: "approved", at: 2 }]), [], "the newest verdict counts");
  assert.deepEqual(approveWarnings("ready", []), []);
  // [lc114-b1fix] finished or closed without a verdict: not "no answer yet"
  assert.deepEqual(approveWarnings("in_review", [{ name: "Remy", at: 1 }]), ["The review ended without a verdict. Approving accepts this version anyway."]);
  assert.deepEqual(approveWarnings("in_review", [{ name: "Remy", at: 1 }, { name: "Pip", open: true }]), ["Pip has not answered yet. Approving accepts it without that review; a review already queued still runs."]);
});

test("the viewer and the route [lc114-b1]: consequences in words, evidence as text nodes, one read after the decision", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const viewer = read("./DeliverableViewer.tsx"), route = read("./DeliverableRoute.tsx"), css = read("./work.css");
  assert.match(viewer, />Send and queue rework<\/button>/);
  assert.match(viewer, /This queues a new task for \{[^}]*\} and uses model time\. Only a question\? Use Ask a question\./);
  for (const t of ["Requested", "You asked for", "Delivered", "Independent review", "No request text is recorded.", "No summary was recorded.", "No independent review of this version.", "Files added after it was finished", "No other result is waiting."]) assert.ok(viewer.includes(t), t);
  assert.match(viewer, /data-testid="deliverable-next"[^>]*>Next result \(\{[^}]*\} waiting\)<\/a>/);
  assert.doesNotMatch(viewer, /dangerouslySetInnerHTML/);
  assert.match(route, /useRead\(decided \? \{ t: "work\.missions", session \} : undefined\)/);
  assert.match(route, /nextResult\(session, /);
  assert.match(route, /evidence=\{evidenceOf\(data, view\.rev, members\.data\)\}/);
  assert.doesNotMatch(route, /setInterval/);
  // [lc114-b1fix] a decision on version 1 says nothing about version 2
  assert.match(route, /const decided = write\?\.phase === "ok" && last\?\.endsWith\(`:\$\{view\?\.rev\}`\) === true;/);
  assert.match(viewer, /\{r\.name\}: the review ended without a verdict/);
  assert.equal(viewer.split("Not shown: the records are incomplete.").length, 2);
  assert.match(viewer, /e\.incomplete === true \? INCOMPLETE : "No request text is recorded\."/);
  assert.match(viewer, /e\.incomplete === true \? INCOMPLETE : "No independent review of this version\."/);
  assert.match(read("./DeliverablesPage.tsx"), /<DeliverableRoute key=\{`\$\{session\}\/\$\{id\}`\}/, "one result's pinned version and last write never reach the next");
  assert.match(css, /\.w-ev-text\.is-clamped \{[^}]*line-clamp: 3/);
  assert.match(css, /\.w-ev \.ui-btn[^{]*\{ min-height: 2\.75rem; \}/);
});
