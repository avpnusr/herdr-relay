// lc98-f1a: the rules of the New assignment form (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isTitle } from "../../../src/shared/queueassign.ts";
import { safeTitle, type LeadChoice, type MemberChoice } from "./types.ts";
import { TEXT_TOTAL_MAX, draftOf, initialForm, isDirty, needsSteer, problemOf, receiptLine, receiptOf, receivesLine, recordedText, steerDraft, reviewerOf, reviewersOf, shortAvailability, titleOf, FILE_BYTES_MAX, tooBigFile, withFile } from "./assignlogic.ts";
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

// [w613e382e-f1] a picked text file
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

test("[w613e382e-f1] a file becomes the text of an empty field: BOM gone, CRLF and lone CR as LF, tabs kept", () => {
  assert.deepEqual(withFile(form(), members, bytes("\ufeff# Plan\r\n\r\n\tstep\rdone\r\n")), { text: "# Plan\n\n\tstep\ndone\n" });
  assert.deepEqual(withFile({ ...form(), text: "  \n " }, members, bytes("new")), { text: "new" }, "white space is not typed text");
});

test("[w613e382e-f1] with text already there the file follows after one blank line; nothing typed is lost", () => {
  for (const typed of ["Do this", "Do this\n", "Do this\n\n"]) assert.deepEqual(withFile({ ...form(), text: typed }, members, bytes("file")), { text: "Do this\n\nfile" }, JSON.stringify(typed));
});

test("[w613e382e-f1] what is not a plain UTF-8 text is refused with one fixed sentence", () => {
  assert.deepEqual(withFile(form(), members, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff])), { error: "The file is not UTF-8 text." });
  for (const bad of ["a\u0000b", "a\u000cb", "a\u001bb", "a\u007f", "a\u0085b"]) {
    assert.deepEqual(withFile(form(), members, bytes(bad)), { error: "The file has control characters, so it is not plain text." }, JSON.stringify(bad));
  }
  for (const none of ["", "\ufeff", "\r\n \n\t"]) assert.deepEqual(withFile(form(), members, bytes(none)), { error: "The file is empty." }, JSON.stringify(none));
});

test("[w613e382e-f1] the total of all free text stays under the cap; the sentence says both numbers", () => {
  const full = "x".repeat(TEXT_TOTAL_MAX);
  assert.deepEqual(withFile(form(), members, bytes(full)), { text: full });
  assert.deepEqual(withFile(form(), members, bytes(`${full}y`)), { error: `Too long with this file: ${TEXT_TOTAL_MAX + 1} of ${TEXT_TOTAL_MAX} characters.` });
  const others = { ...form(), text: "ab", expect: "cd", extra: "ef", method: "team" as const, picked: ["tests"], parts: { tests: "gh", frontend: "not picked" } };
  assert.deepEqual(withFile(others, members, bytes(full)), { error: `Too long with this file: ${TEXT_TOTAL_MAX + 10} of ${TEXT_TOTAL_MAX} characters.` }, "2 typed + blank line + file, 2 + 2 + 2");
});

test("[w613e382e-f1] the byte size is checked before the file is read: three bytes a character and a BOM is the most that can fit", () => {
  assert.equal(FILE_BYTES_MAX, TEXT_TOTAL_MAX * 3 + 3);
  assert.equal(tooBigFile(FILE_BYTES_MAX), undefined);
  assert.equal(tooBigFile(FILE_BYTES_MAX + 1), `The file is too large: ${FILE_BYTES_MAX + 1} bytes. An assignment takes at most ${TEXT_TOTAL_MAX} characters.`);
  assert.deepEqual(withFile(form(), members, bytes("\ufeff" + "€".repeat(TEXT_TOTAL_MAX))), { text: "€".repeat(TEXT_TOTAL_MAX) });
});

test("[w613e382e-f1] title: the first line with a letter or digit, without its Markdown heading marks", () => {
  const of = (text: string) => titleOf({ ...form(), text });
  assert.equal(of("# Title\nbody"), "Title");
  assert.equal(of("---\n\n### Second title"), "Second title");
  assert.equal(of("  ## Indented"), "Indented");
  assert.equal(of("#hashtag stays"), "#hashtag stays");
  assert.equal(of("***\n---\n12"), "12");
  assert.equal(of("---"), "");
  assert.match(problemOf({ ...form(), text: "---" }, members, missions)!, /title/i);
});

// [w613e382e-f2] what the owner cannot see in the field must not reach the agent
const HIDDEN = "The file has hidden characters.";
for (const [group, points] of [
  ["zero width space", [0x200b]], ["bidi embedding and override", [0x202a, 0x202e]], ["word joiner and invisible operators", [0x2060, 0x2064]],
  ["bidi isolates", [0x2066, 0x2069]], ["a BOM inside", [0xfeff]], ["tag characters", [0xe0000, 0xe0041, 0xe007f]],
] as const) {
  test(`a text file with hidden characters is refused: ${group}`, () => {
    const f = initialForm({}, []);
    for (const p of points) {
      const bytes = new TextEncoder().encode(`a${String.fromCodePoint(p)}b`);
      assert.deepEqual(withFile(f, [], bytes), { error: HIDDEN }, p.toString(16));
    }
  });
}

test("a text file with a joined emoji and direction marks loads; a second BOM does not", () => {
  const f = initialForm({}, []);
  const body = "\u{1f468}‍\u{1f4bb} a‌b ‎‏";
  assert.deepEqual(withFile(f, [], new TextEncoder().encode(`\uFEFF${body}`)), { text: body });
  assert.deepEqual(withFile(f, [], new TextEncoder().encode("\uFEFF\uFEFFx")), { error: HIDDEN });
});

// cut before NFC: a first line of tens of thousands of combining marks took over a second
test("safeTitle looks at the first 2,000 characters only", () => {
  assert.equal(safeTitle(`${" ".repeat(1999)}xy`), "x");
  assert.equal(safeTitle(`${" ".repeat(2000)}x`), "");
});
