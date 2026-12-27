// lc98-f1w: wire answers -> view models. Every fixture goes through the strict parser first, so it is a shape the wire can carry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseWorkServerMsg, WORK_RESULT_CODES, type WorkServerMsg } from "../../../src/shared/workproto.ts";
import { answerDraft, assignmentView, earlierBriefs, reviewerChoices, copiedText, historyLine, reviewHref, deliverableOf, detailView, dialogMembers, evidenceOf, linkChoices, memberKeys, missionCards, missionChoices, noticeOf, readText, recipientsOf, resultText, rowDetail, writeText } from "./workmap.ts";
import { fmtWhen } from "../timelinefeed.ts";

const NOW = Date.UTC(2026, 11, 24, 12);
const wire = <T extends WorkServerMsg["t"]>(m: Record<string, unknown> & { t: T }): Extract<WorkServerMsg, { t: T }> => {
  const out = parseWorkServerMsg(JSON.stringify(m));
  assert.ok(out, `not a wire message: ${m.t}`);
  return out as Extract<WorkServerMsg, { t: T }>;
};
const HOSTILE = "<img src=x onerror=alert(1)>";
const part = (over: Record<string, unknown> = {}) => ({ id: "aaaaaaaa", task: "t1", member: { name: "Kit", avatar: "kit" }, state: "queued", ...over });
const row = (over: Record<string, unknown> = {}) => ({ id: "aaaaaaaa", root: "aaaaaaaa", title: "Payment form", state: "queued", parts: [part()], buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [], fileCount: 0, ts: NOW, ...over });
const DETAIL = { id: "m-00000001", title: "Checkout", objective: "Guests can pay.", criteria: [], state: "active", rev: 2, ideas: [], labels: [], createdAt: NOW, updatedAt: NOW, status: "active", progress: { completed: 0, total: 1 }, assignments: [row()], asks: [], deliverables: [], events: [] };
const members = wire({ t: "work.members", session: "shop", lead: { name: "Milo", avatar: "milo", working: true }, members: [
  { key: "backend", name: "Kit", role: "Developer", avatar: "kit", availability: "Free" },
  { key: "tests", name: "Pip", role: "Tester", avatar: "pip", availability: "Gone", disabled: "Leaving the team" },
] });

test("a row with nothing optional maps to a row with nothing invented", () => {
  const m = wire({ t: "work.mission", session: "shop", mission: DETAIL });
  const v = assignmentView(m.mission.assignments[0]!, NOW, "shop");
  assert.deepEqual(v, { id: "aaaaaaaa", title: "Payment form", state: "queued", parts: [{ id: "aaaaaaaa", member: { name: "Kit", avatar: "kit" }, task: "t1", state: "queued" }], buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [], fileCount: 0 });
});

test("a result that waits for the owner can be reviewed, with or without files [lc98-f8 R103]", () => {
  const ready = { id: "aaaaaaaa", state: "ready_for_review" as const, parts: [{ id: "bbbbbbbb", state: "ready_for_review" as const }], deliverables: [] };
  assert.equal(reviewHref("shop", ready), "#/s/shop/deliverables/aaaaaaaa", "no file: the viewer of the record");
  assert.equal(reviewHref("shop", { ...ready, deliverables: [{ href: "#/s/shop/deliverables/aaaaaaaa" }] }), "#/s/shop/deliverables/aaaaaaaa");
  assert.equal(reviewHref("shop", { ...ready, parts: [{ id: "cccccccc", state: "done" }, { id: "bbbbbbbb", state: "ready_for_review" }], deliverables: [{ href: "#/s/shop/deliverables/cccccccc" }] }), "#/s/shop/deliverables/bbbbbbbb", "a group: the part that waits, not another part's file");
  assert.equal(reviewHref("shop", { ...ready, state: "working" }), undefined);
  const m = wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, assignments: [row({ state: "ready_for_review", parts: [part({ state: "ready_for_review" })] })] } });
  assert.equal(assignmentView(m.mission.assignments[0]!, NOW, "shop").reviewHref, "#/s/shop/deliverables/aaaaaaaa");
});

test("every optional field is carried over; times become words; hostile text stays text", () => {
  const full = row({ reason: "busy", meta: HOSTILE, text: "do it", expect: "done", historyHref: "#/s/shop/queue/aaaaaaaa", mission: "m-00000001", worker: "backend", usage: null,
    parts: [part({ reason: "busy", responsibility: "API", idle: true })], decisions: [{ id: "bbbbbbbb", text: "Keep?", options: ["Yes"], ts: NOW, answered: null }], messages: [{ from: "Kit", to: "Milo", ts: NOW, text: HOSTILE }] });
  const m = wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, assignments: [full] } });
  const v = assignmentView(m.mission.assignments[0]!, NOW, "shop");
  assert.equal(v.meta, HOSTILE);
  assert.equal(v.usage, null);
  assert.equal(v.parts[0]!.idle, true);
  assert.equal(v.decisions[0]!.answered, null);
  assert.match(v.decisions[0]!.when, /^\d\d:\d\d$/);
  assert.match(v.messages[0]!.when, /^\d\d:\d\d$/);
});

test("the detail: lead and team fall back without inventing; met and wrapping are carried", () => {
  const m = wire({ t: "work.mission", session: "shop", mission: DETAIL });
  const d = detailView(m.mission, { name: "Milo", avatar: "milo" }, NOW, "shop");
  assert.deepEqual([d.lead, d.participants, d.briefing], [{ name: "Milo", avatar: "milo" }, [], {}]);
  assert.equal("usage" in d, false);
  const own = detailView(wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, lead: { name: "Nova", avatar: "teal" }, participants: [{ name: "Old", avatar: "rose", role: "Developer", former: true }], met: ["x"], wrapping: true, briefing: { records: "One done." } } }).mission, { name: "Milo", avatar: "milo" }, NOW, "shop");
  assert.deepEqual([own.lead.name, own.participants[0]!.former, own.met, own.wrapping, own.briefing.records], ["Nova", true, ["x"], true, "One done."]);
});

test("cards link to their mission; a cut is said, never silent", () => {
  const card = { id: "m-00000001", title: "Checkout", objective: "Pay.", status: "active", lead: { name: "Milo", avatar: "milo" }, participants: [], progress: { completed: 0, total: 0 }, decisions: 0, blockers: [{ id: "aaaaaaaa", title: "Form", kind: "hold" }], deliverables: 0 };
  const m = wire({ t: "work.missions", session: "shop", missions: [card, { ...card, id: "m-00000002", status: "completed", update: { text: "Done", ts: NOW } }], assignments: [row(), row({ id: "cccccccc", mission: "m-00000001" })], more: true });
  const cards = missionCards("shop", m, NOW);
  assert.equal(cards[0]!.href, "#/s/shop/missions/m-00000001");
  assert.deepEqual(cards[0]!.blockers, [{ title: "Form", kind: "hold" }]);
  assert.equal(cards[1]!.update?.text, "Done");
  assert.match(noticeOf(m)!, /Not everything is shown/);
  assert.equal(noticeOf({ notice: "Older records were unreadable." }), "Older records were unreadable.");
  assert.equal(noticeOf({}), undefined);
  assert.deepEqual(missionChoices(m), [{ id: "m-00000001", title: "Checkout" }], "only missions that still take work");
  assert.deepEqual(linkChoices(m.assignments).map((c) => [c.id, c.member.name]), [["aaaaaaaa", "Kit"]], "only assignments without a mission");
});

test("the dialog's people come from the server's answer; keys are found by name for 'Assign again'", () => {
  const d = dialogMembers(members);
  assert.deepEqual(d.lead, { name: "Milo", avatar: "milo", working: true });
  assert.equal(d.members[1]!.disabled, "Leaving the team");
  assert.equal(d.why, undefined);
  assert.equal(dialogMembers(wire({ t: "work.members", session: "shop", members: [], why: "No team here." })).why, "No team here.");
  assert.deepEqual(memberKeys(assignmentView(wire({ t: "work.mission", session: "shop", mission: DETAIL }).mission.assignments[0]!, NOW, "shop"), members), ["backend"]);
});

const file = { name: "report.md", sha: "a".repeat(64), size: 10 };
const D1 = "1".repeat(64), D2 = "2".repeat(64);
const revision = (rev: number, over: Record<string, unknown> = {}) => ({ root: "aaaaaaaa", rev, assignmentId: "aaaaaaaa", files: [file, { ...file, name: "shot.png", type: "image", available: false }], doneSummary: "ok", at: NOW, doneAt: NOW, digest: rev === 1 ? D1 : D2, ...over });
const answer = (over: Record<string, unknown> = {}) => wire({ t: "work.assignment", session: "shop", id: "aaaaaaaa", root: "aaaaaaaa", assignment: row({ state: "ready_for_review", worker: "backend", mission: "m-00000001" }), chain: [], revisions: [revision(1)], reviews: [], history: [], ...over });
const ctx = { members, missionTitle: "Checkout", now: NOW };

test("a deliverable: the newest revision by default, its digest, the creator by role", () => {
  const d = deliverableOf(answer({ revisions: [revision(1), revision(2)] }), undefined, ctx)!;
  assert.deepEqual([d.view.id, d.view.rev, d.view.newest, d.digest, d.view.state], ["aaaaaaaa", 2, 2, D2, "ready"]);
  assert.deepEqual(d.view.creator, { name: "Kit", role: "Developer", avatar: "kit" });
  assert.match(d.view.context, /^Checkout · /);
  assert.deepEqual(d.view.files, [{ name: "report.md", type: "markdown", size: 10 }, { name: "shot.png", type: "image", size: 10 }]);
  assert.deepEqual(d.gone, [1]);
});

test("a late copy says when it was copied [lc98-f7]", () => {
  const d = deliverableOf(answer({ revisions: [revision(1, { files: [{ ...file, late: NOW - 60_000 }, { ...file, name: "b.md" }] })] }), undefined, ctx)!;
  assert.match(d.view.files[0]!.copied!, /^Copied on .+, may differ from what was reported$/);
  assert.equal(d.view.files[1]!.copied, undefined);
});

test("a review counts for the revision AND digest it names", () => {
  const review = (rev: number, digest: string, verdict: string) => ({ ts: NOW, op: "0123456789abcdef", a: "aaaaaaaa", rev, digest, verdict, note: "n" });
  const msg = answer({ revisions: [revision(1), revision(2)], reviews: [review(1, D1, "changes"), review(2, D1, "approved")] });
  assert.equal(deliverableOf(msg, 1, ctx)!.view.state, "changes");
  assert.equal(deliverableOf(msg, 2, ctx)!.view.state, "ready", "an approval of other content is not an approval");
  assert.deepEqual(deliverableOf(msg, 2, ctx)!.view.history.map((h) => [h.rev, h.verdict, h.owner, h.by]), [[1, "changes", true, "You"], [2, "approved", true, "You"]]);
});

test("not sealed yet is 'still working'; no revision is no deliverable; a revision that is gone shows the newest", () => {
  const open = answer({ assignment: row({ state: "working", worker: "backend" }), revisions: [revision(1, { doneAt: undefined })] });
  assert.equal(deliverableOf(open, undefined, ctx)!.view.state, "working");
  assert.equal(deliverableOf(answer({ revisions: [] }), undefined, ctx), undefined);
  assert.equal(deliverableOf(answer(), 7, ctx)!.view.rev, 1);
});

test("without the member list the name and face come from the record", () => {
  const d = deliverableOf(answer(), undefined, { now: NOW })!;
  assert.deepEqual([d.view.creator.name, d.view.creator.avatar], ["Kit", "kit"]);
});

test("others are offered only when the creator cannot take the work back", () => {
  assert.equal(recipientsOf("backend", members), undefined);
  assert.equal(recipientsOf("lead", members), undefined);
  assert.deepEqual(recipientsOf("tests", members)!.map((r) => r.key), ["lead", "backend"]);
  assert.deepEqual(recipientsOf("docs", members)!.map((r) => r.key), ["lead", "backend"]);
  assert.equal(recipientsOf("docs", undefined), undefined, "unknown is not gone");
});

test("every refusal code has a fixed sentence; a write state says what happened", () => {
  for (const code of WORK_RESULT_CODES) assert.match(resultText(code, "assign.create"), /\.$/, code);
  assert.match(resultText("busy", "assign.cancel"), /Stop not delivered yet/);
  assert.equal(resultText("open_work", "assign.done"), "It still has open parts. Those must be finished, closed or cancelled first."); // [lc109]
  assert.match(resultText("changed", "review.approve"), /newer version/);
  assert.equal(writeText(undefined), undefined);
  assert.equal(writeText({ op: "x", type: "assign.create", phase: "sending" }), undefined);
  assert.equal(writeText({ op: "x", type: "assign.create", phase: "noanswer" }), "No answer yet, try again.");
  assert.match(writeText({ op: "x", type: "assign.create", phase: "offline" })!, /Not connected/);
  assert.match(writeText({ op: "x", type: "assign.create", phase: "refused", perMember: [{ key: "backend", ok: false, code: "full" }, { key: "lead", ok: true }] })!, /^backend: /);
  for (const e of ["unavailable", "noanswer", "refused", "unreadable", "not_found"] as const) assert.match(readText(e), /\.$/);
});

test("an answer in own words starts a line that names the question, once, under what is already there", () => {
  assert.equal(answerDraft("", "0123abcd"), "Answer to 0123abcd: ");
  assert.equal(answerDraft("note\n", "0123abcd"), "note\nAnswer to 0123abcd: ");
  assert.equal(answerDraft("Answer to 0123abcd: because", "0123abcd"), "Answer to 0123abcd: because");
});

test("one line per history record, with names for role keys and only what is recorded [lc98-f8 R99]", () => {
  const names = new Map([["backend", "Kit"]]);
  assert.equal(historyLine({ kind: "done", ts: NOW, id: "aaaaaaaa", worker: "backend", title: "Payment form", summary: "ok" }, (k) => names.get(k), NOW), `${fmtWhen(NOW, NOW)} · done · Kit · Payment form · ok`);
  assert.equal(historyLine({ kind: "deliver", ts: NOW, id: "aaaaaaaa", worker: "gone", files: [{ name: "r.md", size: 1, late: NOW }] as never }, (k) => names.get(k), NOW), `${fmtWhen(NOW, NOW)} · deliver · gone · r.md (${copiedText(NOW, NOW)})`);
});

// --- lc98-f9: what the server now sends ----------------------------------------------------------

test("not reviewed and the additional instructions reach the row and its parts", () => {
  const w = wire({ t: "work.mission", session: "shop", mission: DETAIL }).mission.assignments[0]!;
  const plain = assignmentView(w, NOW, "shop");
  assert.equal(plain.notReviewed, undefined);
  assert.equal(plain.extra, undefined);
  const v = assignmentView({ ...w, extra: "Ask first", notReviewed: true, parts: [{ ...w.parts[0]!, notReviewed: true }] }, NOW, "shop");
  assert.deepEqual([v.extra, v.notReviewed, v.parts[0]!.notReviewed], ["Ask first", true, true]);
});

test("a deliverable says 'not reviewed' of the newest revision only", () => {
  const msg = answer({ assignment: row({ state: "ready_for_review", worker: "backend", notReviewed: true }), revisions: [revision(1), revision(2)] });
  assert.equal(deliverableOf(msg, 2, ctx)!.view.notReviewed, true);
  assert.equal(deliverableOf(msg, 1, ctx)!.view.notReviewed, undefined);
  assert.equal(deliverableOf(answer(), 1, ctx)!.view.notReviewed, undefined);
});

test("a progress record says what was reported", () => {
  const h = { kind: "progress" as const, ts: NOW, id: "aaaaaaaa", worker: "backend", progress: { label: "Testing", done: 3, total: 9, failed: 1, stages: [{ name: "Build", state: "ok" as const }, { name: "Tests", state: "now" as const }], next: "Report", by: "lead" as const } };
  assert.equal(historyLine(h, () => "Kit", NOW), `${fmtWhen(NOW, NOW)} · progress · Kit · Testing · 3 of 9 · 1 failed · Build done, Tests now · next: Report · reported by the lead`);
  assert.equal(historyLine({ kind: "progress", ts: NOW, id: "aaaaaaaa", progress: { label: "Started" } }, () => undefined, NOW), `${fmtWhen(NOW, NOW)} · progress · Started`);
});

test("asking for a review: refusals in plain words", () => {
  assert.match(resultText("member", "review.request"), /[Cc]hoose who reviews/);
  assert.match(resultText("changed", "review.request"), /already/);
  assert.match(resultText("full", "review.request"), /queue is full/);
  assert.match(resultText("changed", "review.approve"), /newer version/);
});

test("earlier briefs are all but the newest, newest first; reviewers are everyone who can, but not the author", () => {
  const b = (ts: number) => ({ sha: String(ts).repeat(64), ts, text: `v${ts}` });
  assert.deepEqual(earlierBriefs([b(1), b(2), b(3)]).map((x) => x.text), ["v2", "v1"]);
  assert.deepEqual(earlierBriefs([b(1)]), []);
  assert.deepEqual(earlierBriefs(undefined), []);
  assert.deepEqual(reviewerChoices(members, "Kit").map((r) => r.key), ["lead"]);
  assert.deepEqual(reviewerChoices(members, "Milo").map((r) => r.key), ["backend"]);
});

test("a result in a group waits for the owner whatever the other parts do [lc98-f10 r12-5]", () => {
  const of = (state: string, ...parts: string[]) => reviewHref("shop", { id: "aaaaaaaa", state: state as never, deliverables: [], parts: parts.map((s, i) => ({ id: `bbbbbbb${i}`, state: s as never })) });
  for (const other of ["no_result", "stopping", "changes_requested", "working"]) assert.equal(of(other, other, "ready_for_review"), "#/s/shop/deliverables/bbbbbbb1", other);
  assert.equal(of("working", "working", "queued"), undefined);
});

test("\"Changes requested\" waits for the owner too: it can be opened and decided [lc98-f10 r12-6]", () => {
  const of = (state: string, ...parts: string[]) => reviewHref("shop", { id: "aaaaaaaa", state: state as never, deliverables: [], parts: parts.map((s, i) => ({ id: `bbbbbbb${i}`, state: s as never })) });
  assert.equal(of("changes_requested", "changes_requested"), "#/s/shop/deliverables/aaaaaaaa");
  assert.equal(of("working", "working", "changes_requested"), "#/s/shop/deliverables/bbbbbbb1");
  assert.equal(of("changes_requested", "changes_requested", "ready_for_review"), "#/s/shop/deliverables/bbbbbbb1", "the ready one first");
});

test("what a list row no longer carries comes from each part's own record: nothing is invented, nothing doubled [lc98-f10 r12-2]", () => {
  const record = (id: string, over: Record<string, unknown>) => wire({ t: "work.assignment", session: "shop", id, root: id, assignment: row({ id, root: id, parts: [part({ id })], ...over }), chain: [], revisions: [], reviews: [], history: [] });
  const said = (from: string, ts: number, text: string) => ({ from, to: "Milo", ts, text });
  const a = record("aaaaaaaa", { text: "Do it.", expect: HOSTILE, messages: [said("Kit", NOW - 1000, "second"), said("Kit", NOW - 2000, "first")] });
  const b = record("bbbbbbbb", { messages: [said("Kit", NOW - 1000, "second"), said("Pip", NOW - 500, "third")] });
  const d = rowDetail([a, b], NOW);
  assert.equal(d.text, "Do it.");
  assert.equal(d.expect, HOSTILE);
  assert.equal(d.extra, undefined);
  assert.deepEqual(d.messages.map((m) => m.text), ["first", "second", "third"]);
  assert.deepEqual(d.briefed, [true, false], "only a part with an owner's brief has versions to show");
  assert.equal(d.notice, undefined);
  assert.deepEqual(rowDetail([undefined, b], NOW).briefed, [false, false]);
  assert.equal(rowDetail([undefined], NOW).text, undefined);
  const cut = wire({ ...a, more: true });
  assert.match(rowDetail([cut], NOW).notice!, /Not everything is shown/);
});

test("a mission's assignments: oldest first, the queued ones last [lc98-f11]", () => {
  const one = (id: string, state: string, ts: number) => row({ id, root: id, state, ts, parts: [part({ id, state })] });
  const m = wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, assignments: [one("dddddddd", "queued", NOW), one("cccccccc", "done", NOW - 1), one("bbbbbbbb", "queued", NOW - 2), one("aaaaaaaa", "done", NOW - 3)] } });
  assert.deepEqual(detailView(m.mission, { name: "Milo", avatar: "milo" }, NOW, "shop").assignments.map((r) => r.id), ["aaaaaaaa", "cccccccc", "bbbbbbbb", "dddddddd"]);
});

test("the open parts of the lead's objective reach the row [lc98-f13]", () => {
  const m = wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, assignments: [row({ state: "working", openParts: 2, parts: [part({ state: "working" })] })] } });
  assert.equal(assignmentView(m.mission.assignments[0]!, NOW, "shop").openParts, 2);
});

test("without the herdr-queue command New assignment says what to install, and cannot be sent [lc98-f13]", () => {
  const d = dialogMembers(wire({ t: "work.members", session: "shop", members: [], why: "no_cli" }));
  assert.equal(d.why, "Install the herdr-queue command first: the agents hand in their work with it.");
  assert.equal(resultText("no_cli", "assign.create"), d.why, "a refused send says the same");
  const host = readFileSync(new URL("./AssignHost.tsx", import.meta.url), "utf8"), dialog = readFileSync(new URL("./AssignmentDialog.tsx", import.meta.url), "utf8");
  assert.match(host, /: team\.why;/); // the reason is what blocks the dialog
  assert.match(dialog, /const reason = blocked \?\? problemOf\(/);
});

test("a result of a completed mission says that changes reopen it [lc98-f13]", () => {
  assert.match(readFileSync(new URL("./DeliverableRoute.tsx", import.meta.url), "utf8"), /mission\.data\?\.mission\.state === "completed" \? \{ reopens: true \}/);
  const viewer = readFileSync(new URL("./DeliverableViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /\{p\.reopens && <p class="w-note" id="w-reopens" data-testid="deliverable-reopens">This reopens the mission\.<\/p>/);
  assert.match(viewer, /data-testid="deliverable-send" aria-describedby=\{p\.reopens \? "w-sends w-reopens" : "w-sends"\}/);
});

test("a part that is a review says so, for the Mark as done question [lc109]", () => {
  const m = wire({ t: "work.mission", session: "shop", mission: DETAIL });
  const w = m.mission.assignments[0]!;
  assert.equal(assignmentView({ ...w, parts: [{ ...w.parts[0]!, review: true } as never] }, NOW, "shop").parts[0]!.review, true);
  assert.equal(assignmentView(w, NOW, "shop").parts[0]!.review, undefined);
  assert.equal(assignmentView({ ...w, parts: [{ ...w.parts[0]!, reviewNext: true } as never] }, NOW, "shop").parts[0]!.reviewNext, true);
  assert.equal(assignmentView(w, NOW, "shop").parts[0]!.reviewNext, undefined);
  const real = wire({ t: "work.mission", session: "shop", mission: { ...DETAIL, assignments: [row({ parts: [part({ review: true, reviewNext: true })] })] } });
  const v = assignmentView(real.mission.assignments[0]!, NOW, "shop").parts[0]!;
  assert.deepEqual([v.review, v.reviewNext], [true, true], "the strict parser lets both through");
  assert.match(readFileSync(new URL("./AssignmentRow.tsx", import.meta.url), "utf8"), /confirmText\(confirm, title, part, openParts, part\.review\)/);
});

// ---- lc114-b1: the evidence beside Approve ---------------------------------------------------------------------------------

const rev = (n: number, at: number, over: Record<string, unknown> = {}) => revision(n, { at, doneAt: at, files: [file], doneSummary: `v${n}`, digest: n === 1 ? D1 : D2, ...over });
const task = (over: Record<string, unknown> = {}) => ({ id: "aaaaaaaa", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Payment form", ts: NOW - 1000, doneAt: NOW - 900, ...over });
const review = (id: string, ts: number, over: Record<string, unknown> = {}) => task({ id, task: `r-${id}`, worker: "tests", kind: "review", ts, doneAt: undefined, ...over });
const change = (n: number, ts: number, note: string) => ({ ts, op: `${n}`.repeat(16), a: "aaaaaaaa", rev: n, digest: n === 1 ? D1 : D2, verdict: "changes", note });

test("evidence: each version shows its own review, and version 2 on what you asked for before it", () => {
  const m = answer({
    assignment: row({ state: "ready_for_review", worker: "backend", text: "Build the form.", expect: "A working form." }),
    revisions: [rev(1, NOW - 900), rev(2, NOW - 400)], reviews: [change(1, NOW - 600, "Add the totals.")],
    chain: [task(), review("11111111", NOW - 800, { verdict: "changes", doneAt: NOW - 700, doneSummary: "No totals." }), review("22222222", NOW - 300, { verdict: "approved", doneAt: NOW - 200, doneSummary: HOSTILE })],
  });
  assert.deepEqual(evidenceOf(m, 1, members), { request: "A working form.", summary: "v1", files: 1, reviews: [{ name: "Pip", verdict: "changes", summary: "No totals.", at: NOW - 700 }] });
  assert.deepEqual(evidenceOf(m, 2, members), { request: "A working form.", asked: "Add the totals.", summary: "v2", files: 1, reviews: [{ name: "Pip", verdict: "approved", summary: HOSTILE, at: NOW - 200 }] });
});

test("evidence: a late copy starts its version when it was copied, not when the server dates it", () => {
  const m = answer({
    revisions: [rev(1, NOW - 900), rev(2, NOW - 900, { doneAt: undefined, files: [{ ...file, late: NOW - 100 }], doneSummary: "v1" })],
    chain: [task(), review("11111111", NOW - 500, { verdict: "approved", doneAt: NOW - 450 })],
  });
  assert.equal(evidenceOf(m, 1, members)!.reviews.length, 1, "asked before the files arrived");
  assert.deepEqual(evidenceOf(m, 2, members)!.reviews, []);
  assert.deepEqual([evidenceOf(m, 1, members)!.late, evidenceOf(m, 2, members)!.late], [undefined, true]);
});

test("evidence: a review belongs to the files it saw, also after a late copy [lc114-b1fix]", () => {
  const carried = { ...file, late: NOW - 500 };
  const handIn = answer({ // copied late, reviewed, then another file handed in: the server dates that one by itself
    revisions: [rev(1, NOW - 900), rev(2, NOW - 900, { doneAt: undefined, files: [carried] }), rev(3, NOW - 100, { doneAt: undefined, files: [carried, { ...file, name: "more.md" }] })],
    chain: [task(), review("11111111", NOW - 400, { verdict: "approved", doneAt: NOW - 350 })],
  });
  assert.deepEqual([1, 2, 3].map((n) => evidenceOf(handIn, n, members)!.reviews.length), [0, 1, 0]);
  const copiedAfter = { ...file, late: NOW - 100 }; // the report arrives after the rework was finished
  const m = answer({
    revisions: [rev(1, NOW - 900), rev(2, NOW - 900, { doneAt: undefined, files: [copiedAfter] }), rev(3, NOW - 500, { files: [copiedAfter] })],
    chain: [task(), review("11111111", NOW - 450, { verdict: "changes", doneAt: NOW - 400 })],
  });
  assert.deepEqual([1, 2, 3].map((n) => evidenceOf(m, n, members)!.reviews.length), [0, 0, 1], "a finished version is dated by its done time");
  const rework = { assignmentId: "bbbbbbbb" }; // [lc114-b1fix2] the FIRST task's report is copied after a hand-in for the finished rework was reviewed
  const last = answer({
    revisions: [rev(1, NOW - 900), rev(2, NOW - 900, { doneAt: undefined, files: [copiedAfter] }), rev(3, NOW - 500, { ...rework, files: [copiedAfter] }), rev(4, NOW - 400, { ...rework, doneAt: undefined, files: [copiedAfter, { ...file, name: "more.md" }] })],
    chain: [task(), task({ id: "bbbbbbbb", task: "t2", ts: NOW - 700, doneAt: NOW - 500 }), review("11111111", NOW - 300, { verdict: "approved", doneAt: NOW - 250 })],
  });
  assert.deepEqual([1, 2, 3, 4].map((n) => evidenceOf(last, n, members)!.reviews.length), [0, 0, 0, 1], "a normal hand-in keeps its own time");
});

test("evidence: a cut or incomplete answer is marked, so nothing missing is claimed [lc114-b1fix]", () => {
  for (const over of [{ more: true }, { notice: "Some records could not be read." }]) assert.equal(evidenceOf(answer({ revisions: [rev(1, NOW)], ...over }), 1, members)!.incomplete, true);
  assert.equal(evidenceOf(answer({ revisions: [rev(1, NOW)] }), 1, members)!.incomplete, undefined);
});

test("evidence: an open review has no answer; a cancelled or dropped one is not shown; one finished without a verdict says so", () => {
  const m = answer({
    revisions: [rev(1, NOW - 900)],
    chain: [task(), review("11111111", NOW - 800), review("22222222", NOW - 700, { cancelTs: NOW - 650 }), review("33333333", NOW - 600, { dropped: true }), review("44444444", NOW - 500, { worker: "lead", doneAt: NOW - 450, doneSummary: "looked" })],
  });
  assert.deepEqual(evidenceOf(m, 1, members)!.reviews, [{ name: "Pip", open: true }, { name: "Milo", summary: "looked", at: NOW - 450 }]);
});

test("evidence: nothing recorded is nothing claimed; an unknown version is none", () => {
  const m = answer({ revisions: [rev(1, NOW, { files: [], doneSummary: "" })] });
  assert.deepEqual(evidenceOf(m, 1, undefined), { files: 0, reviews: [] });
  assert.equal(evidenceOf(m, 7, undefined), undefined);
});
