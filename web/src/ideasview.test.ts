// I5: the pure view logic + static rules over the sources (tsx cannot load under node, so they are read as text like css.test.ts does).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Idea } from "../../src/shared/ideas.ts";
import { addConfirmed, addOutcome, chipCount, chipText, draftState, editConfirmed, editOutcome, groupIdeas, provenance } from "./ideasview.ts";

const dir = new URL("./", import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8");
const idea = (id: string, status: Idea["status"], over: Partial<Idea> = {}): Idea => ({ id, kind: "idea", text: `t ${id}`, status, by: "web", createdAt: 1, updatedAt: 1, ...over });

test("groupIdeas keeps the list order per group, passes done through, empty groups are empty", () => {
  const items = [idea("a", "open"), idea("b", "doing"), idea("c", "planned"), idea("d", "open"), idea("e", "done"), idea("f", "doing"), idea("g", "done")];
  const g = groupIdeas(items, 12);
  assert.deepEqual(g.doing.map((i) => i.id), ["b", "f"]);
  assert.deepEqual(g.planned.map((i) => i.id), ["c"]);
  assert.deepEqual(g.open.map((i) => i.id), ["a", "d"]);
  assert.deepEqual(g.done.map((i) => i.id), ["e", "g"]);
  assert.equal(g.doneTotal, 12);
  assert.deepEqual(groupIdeas([], 0), { doing: [], planned: [], open: [], done: [], doneTotal: 0 });
});

test("provenance: web is you, cli is agent", () => {
  assert.equal(provenance("web"), "you");
  assert.equal(provenance("cli"), "agent");
});

test("chipText: Ideas, Ideas · 7, Ideas · 7 ▶2; undefined and zero open are plain Ideas", () => {
  assert.equal(chipText(undefined), "Ideas");
  assert.equal(chipText({ open: 0, doing: 0 }), "Ideas");
  assert.equal(chipText({ open: 7, doing: 0 }), "Ideas · 7");
  assert.equal(chipText({ open: 7, doing: 2 }), "Ideas · 7 ▶2");
});

test("draftState: the counter counts the normalised text; Add needs 1..500", () => {
  assert.deepEqual(draftState(""), { n: 0, ok: false });
  assert.deepEqual(draftState("   \n "), { n: 0, ok: false });
  assert.deepEqual(draftState("  a   b  "), { n: 3, ok: true });
  assert.deepEqual(draftState("x".repeat(500)), { n: 500, ok: true });
  assert.deepEqual(draftState("x".repeat(501)), { n: 501, ok: false });
  assert.deepEqual(draftState("a\ud800"), { n: 0, ok: false }, "a lone surrogate is refused");
});

const view = read("IdeasView.tsx");
const dialog = read("IdeaDialog.tsx");
const strip = read("TabStrip.tsx");
const shell = read("Shell.tsx");
const rawCss = read("app.css");

test("every test id of the Ideas UI exists", () => {
  for (const id of ["ideas-add", "ideas-done", "idea-row", "ideas-status", "idea-edit", "idea-edit-text", "idea-edit-save", "idea-edit-cancel", "idea-note-clear", "idea-remove", "idea-remove-confirm", "idea-remove-cancel"]) assert.ok(view.includes(`"${id}"`), id);
  assert.ok(view.includes("idea-status-${"), "idea-status-<status>");
  for (const id of ["idea-text", "idea-add"]) assert.ok(dialog.includes(`"${id}"`), id);
  assert.ok(dialog.includes("idea-kind-${"), "idea-kind-<kind>");
  assert.ok(strip.includes('"ideas-chip"'));
});

test("no style attribute, no innerHTML, no browser storage in the Ideas sources", () => {
  for (const src of [view, dialog, strip]) {
    assert.doesNotMatch(src, /\sstyle=/);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/);
    assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie/);
  }
});

test("item text and note are rendered only as text nodes inside an element with dir=auto", () => {
  assert.match(view, /<span class="idea-text" dir="auto">\{i\.text\}<\/span>/);
  assert.match(view, /<span class="idea-note" dir="auto">\{i\.note\}<\/span>/);
  for (const m of view.matchAll(/\{i\.(text|note)\}/g)) {
    const before = view.slice(Math.max(0, m.index! - 40), m.index!);
    assert.match(before, /dir="auto">$/, `i.${m[1]} must sit directly in a dir=auto element`);
  }
  assert.doesNotMatch(view, /(?:title|aria-label|placeholder|alt|value)=\{i\.(?:text|note)\}/, "never as an attribute");
});

test("status chips are type=button toggles with aria-pressed", () => {
  assert.match(view, /<button type="button" class="idea-status-chip"[^>]*aria-pressed=/);
});

test("the dialog is not inside a form; the textareas are 16px and focused in a layout effect; Esc and Ctrl/Cmd+Enter", () => {
  assert.doesNotMatch(dialog, /<form/);
  assert.match(dialog, /useLayoutEffect\(/);
  assert.match(dialog, /autocomplete="off"/);
  assert.match(dialog, /e\.key === "Escape"/);
  assert.match(dialog, /\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === "Enter"/);
  const rules = ideasCss();
  assert.match(rules, /\.idea-textarea\s*{[^}]*font-size:\s*max\(16px/);
  assert.match(view, /class="idea-textarea"/);
  assert.match(dialog, /class="idea-textarea"/);
});

test("TabStrip renders the chip after the .tablist and only when `ideas` is given; Shell passes it", () => {
  assert.match(strip, /<\/nav>\s*\{ideas !== undefined && \(?\s*<a class="ideas-chip"/);
  assert.match(strip, /href=\{ideasHref\(ideas\.session\)\}/);
  assert.match(strip, /aria-current=\{ideas\.active \? "page" : undefined\}/);
  assert.match(shell, /<TabStrip [^\n]*ideas=\{/);
});

/** The ideas block of app.css: from its marker to the next block (the backgrounds block), never to the end of the file. */
const ideasCss = (): string => rawCss.slice(rawCss.indexOf("/* ideas */"), rawCss.indexOf("/* backgrounds"));

test("ideas CSS: chips and buttons are tap-size, tokens only, no text-overflow, the tab strip rules untouched", () => {
  assert.match(rawCss, /\/\* ideas \*\//);
  const rules = ideasCss();
  for (const sel of [".ideas-chip", ".idea-kind-chip", ".idea-status-chip", ".idea-head", ".idea-action"]) assert.match(rules, new RegExp(`${sel.replace(".", "\\.")}[^{]*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(rules, /text-overflow/);
  assert.match(rules, /\.idea-text\s*{[^}]*unicode-bidi:\s*isolate/);
});

test("the Ideas chip does not overlay the tabs: the strip is a non-scrolling row, the .tablist scrolls, the chip is a plain flex item outside the scroller", () => {
  const strip = /(?:^|\n)\.tabstrip\s*{([^}]*)}/.exec(rawCss)?.[1] ?? "";
  const list = /(?:^|\n)\.tablist\s*{([^}]*)}/.exec(rawCss)?.[1] ?? "";
  assert.ok(strip.length > 0 && list.length > 0);
  assert.doesNotMatch(strip, /overflow/, ".tabstrip itself does not scroll");
  assert.match(strip, /min-width:\s*0/);
  assert.match(list, /overflow-x:\s*auto/);
  assert.match(list, /flex:\s*1 1 auto/);
  assert.match(list, /min-width:\s*0/);
  const chip = /(?:^|\n)\.ideas-chip\s*{([^}]*)}/.exec(rawCss)?.[1] ?? "";
  assert.ok(chip.length > 0);
  assert.doesNotMatch(chip, /position:\s*sticky|margin-left:\s*auto|\bright:/, "no sticky or floating trick");
  assert.match(chip, /flex:\s*none/);
  assert.match(chip, /min-height:\s*var\(--tap\)/);
  assert.doesNotMatch(ideasCss(), /position:\s*sticky/);
  assert.match(strip, /padding-right:\s*calc\(.*env\(safe-area-inset-right\)/, "the chip side honours the safe area");
});

test("the Ideas chip is compact on a phone: a (max-width: 480px) rule with a smaller font, tighter padding, the separator hidden, the tap height kept", () => {
  const tail = ideasCss();
  const at = tail.indexOf("@media (max-width: 480px) {");
  assert.ok(at >= 0, "the phone rule exists");
  const phone = tail.slice(at, tail.indexOf("\n}\n", at) + 3); // the phone @media block ONLY: later blocks of the file (backgrounds) are not policed here
  assert.match(phone, /\.ideas-chip\s*{[^}]*font-size:\s*var\(--fs-sm\)/);
  assert.match(phone, /\.ideas-chip\s*{[^}]*padding:\s*0 var\(--space-2\)/);
  assert.match(phone, /\.ideas-chip-sep\s*{[^}]*display:\s*none/);
  assert.doesNotMatch(phone, /min-height:(?!\s*var\()/, "never a smaller tap height"); // (?!\s*var\() instead of [^v]: with \s* backtracking the old class matched the space of any `min-height: var(...)`
});

test("while a tab is being renamed the chip steps aside (the form and its buttons get the room the strip had before the chip)", () => {
  assert.match(strip, /class=\{`tabstrip\$\{open !== undefined \? " renaming" : ""\}`\}/);
  assert.match(rawCss, /\.tabstrip\.renaming \.ideas-chip\s*{[^}]*display:\s*none/);
});

test("the chip is rendered as label, separator and count spans, so the phone can drop the dot (the full text is still `Ideas · 7 ▶2`)", () => {
  assert.match(strip, /<span class="ideas-chip-label">Ideas<\/span>/);
  assert.match(strip, /class="ideas-chip-sep" aria-hidden="true">·<\/span>/);
  assert.match(strip, /<span class="ideas-chip-count">\{ideas\.count\}<\/span>/);
  assert.equal(chipCount({ open: 7, doing: 2 }), "7 ▶2");
  assert.equal(chipCount({ open: 7, doing: 0 }), "7");
  assert.equal(chipCount({ open: 0, doing: 0 }), undefined);
  assert.equal(chipCount(undefined), undefined);
});

test("addConfirmed: only a NEW id whose text is the normalised draft confirms an add (a foreign push never does)", () => {
  const before = new Set(["a", "b"]);
  const items = [idea("a", "open"), idea("b", "open", { text: "dictated idea" })];
  assert.equal(addConfirmed(before, items, "dictated idea"), false, "the same text with a known id is not our add");
  assert.equal(addConfirmed(before, [...items, idea("c", "open", { text: "something an agent added" })], "dictated idea"), false, "a foreign push with a new id");
  assert.equal(addConfirmed(before, [...items, idea("c", "open", { text: "dictated idea" })], "  dictated   idea "), true, "the matching new item (normalised)");
  assert.equal(addConfirmed(before, items, ""), false);
  assert.equal(addConfirmed(new Set(), [], "x"), false);
});

test("editConfirmed: the item must show the saved text", () => {
  const items = [idea("a", "open", { text: "old" }), idea("b", "open", { text: "other" })];
  assert.equal(editConfirmed(items, "a", "new"), false, "an unrelated push");
  assert.equal(editConfirmed([idea("a", "open", { text: "new" })], "a", " new "), true);
  assert.equal(editConfirmed(items, "b", "new"), false);
  assert.equal(editConfirmed(items, "gone", "old"), false);
  assert.equal(editConfirmed(items, "a", ""), false);
});

test("the dialog and the editor close on a CONFIRMING push, not at send time or on any push; the counter uses the shared limit", () => {
  assert.match(dialog, /addOutcome\(sent\.before, /);
  assert.doesNotMatch(dialog, /sent && st === undefined/);
  assert.match(view, /editOutcome\(/);
  assert.doesNotMatch(view, /if \(setIdeaText\(session, i\.id, editing\.text\)\) setEditing\(undefined\)/, "the editor does not close at send time");
  assert.doesNotMatch(view, /\/ 500/);
  assert.match(view, /IDEA_TEXT_MAX/);
});

test("outcomes: a foreign push between send and answer waits, the matching push closes, an error keeps the text", () => {
  const before = new Set(["a"]);
  const mine = idea("n", "open", { text: "my dictated text" });
  const foreign = idea("f", "open", { text: "an agent's item" });
  const saving = { kind: "saving" }, error = { kind: "error" };
  assert.equal(addOutcome(before, [idea("a", "open"), foreign], "my dictated text", saving), "wait");
  assert.equal(addOutcome(before, [idea("a", "open"), foreign], "my dictated text", undefined), "wait", "the foreign push already cleared `saving`: still waiting");
  assert.equal(addOutcome(before, [idea("a", "open"), foreign, mine], "my dictated text", undefined), "close");
  assert.equal(addOutcome(before, [idea("a", "open")], "my dictated text", error), "keep");
  const items = [idea("a", "open", { text: "old" })];
  assert.equal(editOutcome(items, "a", "new text", undefined), "wait");
  assert.equal(editOutcome([idea("a", "open", { text: "new text" })], "a", "new text", undefined), "close");
  assert.equal(editOutcome(items, "a", "new text", error), "keep");
});
