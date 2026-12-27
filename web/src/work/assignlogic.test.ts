// lc98-f1a: the rules of the New assignment form (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isTitle } from "../../../src/shared/queueassign.ts";
import { safeTitle, type LeadChoice, type MemberChoice } from "./types.ts";
import { TEXT_TOTAL_MAX, draftOf, initialForm, isDirty, needsSteer, problemOf, receiptLine, receiptOf, receivesLine, recordedText, steerDraft, reviewerOf, reviewersOf, shortAvailability, titleOf } from "./assignlogic.ts";
import { REASON_TEXT } from "./missionlogic.ts";

const lead: LeadChoice = { name: "Milo", avatar: "milo", working: false };
const m = (key: string, name: string, extra: Partial<MemberChoice> = {}): MemberChoice => ({ key, name, role: key, avatar: "kit", availability: "Free", ...extra });
const members = [m("frontend", "Ada"), m("backend", "Kit"), m("tests", "Pip"), m("reviewer", "Remy"), m("gate", "Vera", { disabled: "Not managed by this team" })];
const missions = [{ id: "m-1a2b3c4d", title: "Guest checkout" }];
const form = (initial = {}) => initialForm(initial, members);
const filled = (initial = {}) => ({ ...form(initial), text: "Verify guest checkout" });

test("safeTitle: quotes and long dashes mapped, the rest dropped; the result is empty or a queue title", () => {
  assert.equal(safeTitle("Fix “guest” checkout — now"), "Fix 'guest' checkout - now");
  assert.equal(safeTitle('say "hi" – ‘x’ <b> `y`'), "say 'hi' - 'x' b 'y'");
  assert.equal(safeTitle("  a \n\t b  "), "a b");
  assert.equal(safeTitle("Prüfe Über-Kasse"), "Prüfe Über-Kasse");
  assert.equal(safeTitle("étude"), "étude", "composed before the letter class is applied");
  assert.equal([...safeTitle("x".repeat(500))].length, 80);
  for (const raw of ["", "<>\"", "ㅤᅟ", "‮abc​", "😀 ok", "a\u0000b", "𝔘".repeat(200), "= $ ^ ~ | \\ { } [ ] *"]) {
    const s = safeTitle(raw);
    assert.ok(s === "" || isTitle(s), `${JSON.stringify(raw)} -> ${JSON.stringify(s)}`);
  }
});

test("title: from the first non-empty line until the field is edited; an emptied field falls back", () => {
  const f = { ...form(), text: "\n\nVerify “checkout”\nthen the cart" };
  assert.equal(titleOf(f), "Verify 'checkout'");
  assert.equal(titleOf({ ...f, title: "Mine — really" }), "Mine - really");
  assert.equal(titleOf({ ...f, title: "  " }), "Verify 'checkout'");
});

test("defaults (G12) and preselection", () => {
  const f = form();
  assert.deepEqual([f.method, f.pri, f.start, f.approval, f.review, f.mission], ["lead", "normal", "now", true, false, ""]);
  const p = form({ members: ["tests", "gate", "nobody"], mission: "m-1a2b3c4d", text: "from an idea" });
  assert.deepEqual([p.method, p.picked, p.mission, p.text], ["team", ["tests"], "m-1a2b3c4d", "from an idea"]);
});

test("problemOf: one reason, in the order of the form; none when the draft can go", () => {
  assert.match(problemOf(form(), members, missions)!, /Describe/);
  assert.equal(problemOf(filled(), members, missions), undefined);
  assert.match(problemOf({ ...filled(), text: "<<<" }, members, missions)!, /title/i);
  assert.match(problemOf({ ...filled(), method: "team" }, members, missions)!, /at least one teammate/);
  assert.match(problemOf({ ...filled(), method: "team", picked: ["gate"] }, members, missions)!, /Vera.*Not managed/);
  assert.match(problemOf({ ...filled(), mission: "new", missionName: " " }, members, missions)!, /Name the new mission/);
  assert.match(problemOf({ ...filled(), mission: "m-99999999" }, members, missions)!, /no longer/);
  assert.match(problemOf({ ...filled(), extra: "x".repeat(TEXT_TOTAL_MAX) }, members, missions)!, /Too long/);
  assert.match(problemOf({ ...filled(), review: true }, [], missions)!, /reviewer/i);
});

test("reviewers: never an assignee or a disabled one; default the reviewer role, else the lead", () => {
  assert.deepEqual(reviewersOf(filled(), members, lead).map((r) => r.key), ["frontend", "backend", "tests", "reviewer"]);
  const team = { ...filled(), method: "team" as const, picked: ["reviewer", "tests"] };
  assert.deepEqual(reviewersOf(team, members, lead).map((r) => r.key), ["lead", "frontend", "backend"]);
  assert.equal(reviewerOf(filled(), members, lead), "reviewer");
  assert.equal(reviewerOf(team, members, lead), "lead");
  assert.equal(reviewerOf({ ...filled(), reviewer: "tests" }, members, lead), "tests");
  assert.equal(reviewerOf({ ...team, reviewer: "tests" }, members, lead), "lead", "a reviewer who became an assignee is replaced");
});

test("draftOf: the wire shape; optional texts are left out when empty; parts only for the picked, in team order", () => {
  assert.deepEqual(draftOf(filled(), members, lead), { title: "Verify guest checkout", text: "Verify guest checkout", to: "lead", pri: "normal", start: "now", approval: true });
  const f = { ...filled(), method: "team" as const, picked: ["tests", "frontend"], parts: { tests: " test it ", backend: "not picked" }, expect: " green ", extra: "careful", mission: "m-1a2b3c4d", review: true, pri: "high" as const, start: "free" as const, approval: false };
  assert.deepEqual(draftOf(f, members, lead), {
    title: "Verify guest checkout", text: "Verify guest checkout", expect: "green", extra: "careful",
    to: [{ key: "frontend" }, { key: "tests", part: "test it" }], pri: "high", start: "free", mission: "m-1a2b3c4d", approval: false, review: "reviewer",
  });
  const n = draftOf({ ...filled({ idea: "1a2b3c4d" }), mission: "new", missionName: " Checkout " }, members, lead);
  assert.deepEqual([n.newMission, "mission" in n, n.idea], ["Checkout", false, "1a2b3c4d"]);
});

test("steering is asked only for: the lead, immediately, while working", () => {
  const busy = { ...lead, working: true };
  assert.equal(needsSteer(filled(), busy), true);
  assert.equal(needsSteer(filled(), lead), false);
  assert.equal(needsSteer({ ...filled(), start: "free" }, busy), false);
  assert.equal(needsSteer({ ...filled(), method: "team", picked: ["tests"] }, busy), false);
});

test("who receives it", () => {
  assert.equal(receivesLine(filled(), members, lead), "Milo receives it and decides who does what.");
  const team = (picked: string[]) => receivesLine({ ...filled(), method: "team", picked }, members, lead);
  assert.equal(team([]), "Nobody is selected yet.");
  assert.equal(team(["tests"]), "Pip receives it.");
  assert.equal(team(["tests", "frontend"]), "Ada and Pip each receive an assignment.");
  assert.equal(team(["tests", "frontend", "backend"]), "Ada, Kit and Pip each receive an assignment.");
});

test("dirty: only what the person typed or chose", () => {
  const initial = { text: "from an idea" };
  assert.equal(isDirty(form(initial), initial, members), false);
  assert.equal(isDirty({ ...form(initial), text: "from an idea, more" }, initial, members), true);
  assert.equal(isDirty({ ...form(initial), expect: "x" }, initial, members), true);
});

test("a preselection survives until the team has been read [lc98-f1w]", () => {
  assert.deepEqual(initialForm({ members: ["backend"] }, []).picked, ["backend"]);
  assert.deepEqual(initialForm({ members: ["gate", "nobody"] }, members).picked, []);
});

test("assign again: the new assignment names the one it replaces [lc98-f6]", () => {
  assert.equal(draftOf(filled({ replaces: "0123abcd" }), members, lead).replaces, "0123abcd");
  assert.equal("replaces" in draftOf(filled(), members, lead), false);
});

test("a suggested title ends on a whole word [lc98-f11 r14-18]", () => {
  const f = { ...initialForm({}, []), text: "Verify guest checkout on mobile. Test a declined payment and confirm the cart survives a retry." };
  assert.equal(titleOf(f), "Verify guest checkout on mobile. Test a declined payment and confirm the cart");
  assert.equal(titleOf({ ...f, text: "x".repeat(100) }), "x".repeat(80), "one long word is cut hard");
});

test("a teammate pill says one short word, and nothing for a free one [lc98-f11]", () => {
  const m = (availability: string, disabled?: string) => ({ key: "k", name: "Kit", role: "Dev", avatar: "kit", availability, ...(disabled !== undefined ? { disabled } : {}) });
  assert.equal(shortAvailability(m("Free")), undefined);
  assert.equal(shortAvailability(m("Busy: starts when Kit is free")), "Busy");
  assert.equal(shortAvailability(m("Offline: waits until Kit is back")), "Offline");
  assert.equal(shortAvailability(m("Availability not known")), "Availability not known");
  assert.equal(shortAvailability(m("Free", "Leaving the team")), "Leaving the team");
});

// ---- the receipt after an assignment, and "Queue instead" [lc114-b2] ----

test("Queue instead keeps every field and sends no steerLead; only Send into the running turn adds it", () => {
  const f = { ...filled(), expect: "A green run", extra: "no rush", pri: "high" as const, mission: "new", missionName: "Checkout", review: true };
  const queued = steerDraft(f, members, lead, false);
  assert.deepEqual(queued, draftOf(f, members, lead));
  assert.ok(!("steerLead" in queued));
  assert.deepEqual(steerDraft(f, members, lead, true), { ...draftOf(f, members, lead), steerLead: true });
});

test("receipt: who it is recorded for comes from the result's ids; one recipient is named, several are counted", () => {
  assert.deepEqual(receiptOf("shop", [{ key: "lead", ok: true, id: "aaaaaaaa" }], members, lead), { session: "shop", id: "aaaaaaaa", name: "Milo", count: 1 });
  assert.deepEqual(receiptOf("shop", [{ key: "backend", ok: true, id: "bbbbbbbb" }], members, lead), { session: "shop", id: "bbbbbbbb", name: "Kit", count: 1 });
  const three = receiptOf("shop", ["frontend", "backend", "tests"].map((key, i) => ({ key, ok: true, id: `aaaaaaa${i}` })), members, lead)!;
  assert.equal(three.count, 3);
  assert.equal(three.id, "aaaaaaa0");
  assert.equal(recordedText(three), "Recorded for 3 teammates");
  assert.equal(recordedText({ session: "shop", id: "aaaaaaaa", name: "Milo", count: 1 }), "Recorded for Milo");
});

test("receipt: a partial failure or a result without ids makes none", () => {
  assert.equal(receiptOf("shop", [{ key: "frontend", ok: true, id: "aaaaaaaa" }, { key: "backend", ok: false, code: "failed" }], members, lead), undefined);
  assert.equal(receiptOf("shop", undefined, members, lead), undefined);
  assert.equal(receiptOf("shop", [], members, lead), undefined);
  assert.equal(receiptOf("shop", [{ key: "lead", ok: true }], members, lead), undefined);
});

test("receipt: the line says only what the record says, never Delivered while it is queued", () => {
  assert.equal(receiptLine({ state: "queued" }, "Milo"), "In the queue");
  for (const reason of Object.keys(REASON_TEXT) as (keyof typeof REASON_TEXT)[]) {
    assert.equal(receiptLine({ state: "queued", reason }, "Milo"), `Waiting: ${REASON_TEXT[reason]}`);
  }
  assert.equal(receiptLine({ state: "delivered" }, "Milo"), "Delivered to Milo");
  assert.equal(receiptLine({ state: "working" }, "Milo"), "Milo is working on it");
  assert.equal(receiptLine({ state: "working" }, "the lead"), "The lead is working on it");
  assert.equal(receiptLine({ state: "done" }, "Milo"), "Done");
  assert.equal(receiptLine({ state: "cancelled" }, "Milo"), "Cancelled");
  assert.equal(receiptLine(undefined, "Milo"), undefined);
});

test("receipt: mounted by the host after an ok write only; a held read, no polling; closed by the button or a page change", () => {
  const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  const host = src("./AssignHost.tsx"), box = src("./AssignReceipt.tsx"), dialog = src("./AssignmentDialog.tsx");
  assert.match(host, /if \(write\?\.phase !== "ok"\) return;/);
  assert.match(host, /receiptOf\(session, write\.perMember,/);
  assert.match(host, /<div class="w-receipt-live" role="status">/, "the live region is there before its text");
  assert.match(box, /useRead\(receipt\.count === 1 \? \{ t: "work\.assignment", session: receipt\.session, id: receipt\.id \} : undefined\)/);
  assert.doesNotMatch(box, /setInterval|setTimeout|innerHTML|dangerouslySetInnerHTML|style=/);
  assert.match(box, /addEventListener\("hashchange", onClose\)/);
  assert.match(box, /queueItemHref\(receipt\.session, receipt\.id\)/);
  assert.match(box, /data-testid="assign-receipt"/);
  assert.match(dialog, /data-testid="assign-queue" aria-describedby="w-assign-queue-help" onClick=\{\(\) => answer\(false\)\}/);
  assert.match(dialog, /Queue instead: \{lead\.name\} gets it when this turn ends\./);
  assert.match(dialog, /data-testid="assign-confirm" onClick=\{ask === "steer" \? \(\) => answer\(true\) : onClose\}/);
});
