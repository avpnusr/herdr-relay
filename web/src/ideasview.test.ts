// I5: the pure view logic + static rules over the sources (tsx cannot load under node, so they are read as text like css.test.ts does).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Idea } from "../../src/shared/ideas.ts";
import { addConfirmed, addOutcome, chipCount, chipText, discussDraft, draftState, editConfirmed, editOutcome, filterIdeas, groupIdeas, provenance, taskFacts, taskHref } from "./ideasview.ts";
import type { AssignmentView } from "../../src/shared/assignview.ts";
import { cssSource } from "./csssource.ts";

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
  assert.deepEqual(groupIdeas([], 0), { doing: [], planned: [], open: [], done: [], archived: [], doneTotal: 0 });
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
const rawCss = cssSource();

test("every test id of the Ideas UI exists", () => {
  for (const id of ["ideas-add", "ideas-done", "idea-row", "ideas-status", "idea-edit", "idea-edit-text", "idea-edit-save", "idea-edit-cancel", "idea-note-clear", "idea-remove", "idea-remove-confirm", "idea-remove-cancel"]) assert.ok(view.includes(`"${id}"`), id);
  assert.ok(view.includes("idea-status-${"), "idea-status-<status>");
  for (const id of ["idea-text", "idea-add"]) assert.ok(dialog.includes(`"${id}"`), id);
  assert.ok(dialog.includes("idea-kind-${"), "idea-kind-<kind>");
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

test("TabStrip has no Ideas chip any more (the sidebar's Ideas entry replaced it); Shell passes no `ideas=` [lc63 T1a-5]", () => {
  assert.doesNotMatch(strip, /ideas-chip|ideasHref|ideas\?:/);
  assert.doesNotMatch(shell, /ideas=\{/);
});

/** The ideas block of the app CSS: from its marker to the next block (the backgrounds block), never to the end of the file. */
const ideasCss = (): string => rawCss.slice(rawCss.indexOf("/* ideas */"), rawCss.indexOf("/* backgrounds"));

test("ideas CSS: chips and buttons are tap-size, tokens only, no text-overflow, the tab strip rules untouched", () => {
  assert.match(rawCss, /\/\* ideas \*\//);
  const rules = ideasCss();
  for (const sel of [".idea-kind-chip", ".idea-status-chip", ".idea-head", ".idea-action"]) assert.match(rules, new RegExp(`${sel.replace(".", "\\.")}[^{]*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(rules, /text-overflow/);
  assert.match(rules, /\.idea-text\s*{[^}]*unicode-bidi:\s*isolate/);
});

test("the strip is a non-scrolling row, the .tablist scrolls inside it, the right side honours the safe area; no chip CSS is left", () => {
  const strip = /(?:^|\n)\.tabstrip\s*{([^}]*)}/.exec(rawCss)?.[1] ?? "";
  const list = /(?:^|\n)\.tablist\s*{([^}]*)}/.exec(rawCss)?.[1] ?? "";
  assert.ok(strip.length > 0 && list.length > 0);
  assert.doesNotMatch(strip, /overflow/, ".tabstrip itself does not scroll");
  assert.match(strip, /min-width:\s*0/);
  assert.match(list, /overflow-x:\s*auto/);
  assert.match(list, /flex:\s*1 1 auto/);
  assert.match(list, /min-width:\s*0/);
  assert.match(strip, /padding-right:\s*calc\(.*env\(safe-area-inset-right\)/);
  assert.doesNotMatch(ideasCss(), /position:\s*sticky/);
  assert.doesNotMatch(rawCss, /ideas-chip|queue-chip/);
  assert.doesNotMatch(ideasCss(), /@media \(max-width: 480px\)/);
});

test("the strip still has its renaming class", () => {
  assert.match(strip, /class=\{`tabstrip\$\{open !== undefined \? " renaming" : ""\}`\}/);
});

test("chipCount: the count text the sidebar's Ideas entry shows (`7 ▶2`)", () => {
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

test("[lc76 3c] the state is visible on every row; meta text is unchanged; state colours match the status chips", () => {
  assert.match(view, /<span class="idea-state" data-status=\{i\.status\}/);
  assert.match(view, /<span class="idea-meta">\{i\.kind\} · \{i\.by === "web" && <OwnerAvatar size=\{20\} \/>\}\{provenance\(i\.by\)\}<\/span>/); // the owner's picture beside "you" only [lc91 D]
  const rules = ideasCss();
  assert.match(rules, /\.idea-state\s*{[^}]*background:\s*var\(--c-bg/);
  assert.match(rules, /\.idea-state\[data-status="doing"\]\s*{[^}]*--c-fg:\s*var\(--chip-input-fg\)/);
  assert.match(rules, /\.idea-state\[data-status="done"\]\s*{[^}]*--c-fg:\s*var\(--chip-ok-fg\)/);
  assert.doesNotMatch(rules, /\.idea-state[^{]*{[^}]*text-overflow/);
});

test("[lc85 E3] archived items leave every status group and keep their own; doneTotal is the server's", () => {
  const g = groupIdeas([idea("a", "open", { archived: true }), idea("b", "done", { archived: true }), idea("c", "done"), idea("d", "doing")], 1);
  assert.deepEqual([g.doing, g.planned, g.open, g.done, g.archived].map((l) => l.map((i) => i.id)), [["d"], [], [], ["c"], ["a", "b"]]);
  assert.equal(g.doneTotal, 1);
});

test("[lc85 E3] filterIdeas: text, title, note and task id, without case; priority; who changed it last", () => {
  const items = [idea("a", "open", { title: "Discount Codes" }), idea("b", "open", { note: "ask about VAT", priority: "high" }), idea("c", "open", { task: "lc85-e3", by: "cli" }), idea("d", "open", { text: "plain" })];
  const ids = (f: Parameters<typeof filterIdeas>[1]): string[] => filterIdeas(items, f).map((i) => i.id);
  const none = { query: "", priority: "", from: "" } as const;
  assert.deepEqual(ids(none), ["a", "b", "c", "d"]);
  assert.deepEqual(ids({ ...none, query: "  discount " }), ["a"]);
  assert.deepEqual(ids({ ...none, query: "vat" }), ["b"]);
  assert.deepEqual(ids({ ...none, query: "LC85" }), ["c"]);
  assert.deepEqual(ids({ ...none, query: "plain" }), ["d"]);
  assert.deepEqual(ids({ ...none, priority: "high" }), ["b"]);
  assert.deepEqual(ids({ ...none, from: "agent" }), ["c"]);
  assert.deepEqual(ids({ ...none, from: "you", query: "lc85" }), []);
});

test("an idea turned into work links to it and shows its teammates' rows too [lc98-f8 R22]", () => {
  assert.equal(taskHref("shop", "w0123abcd"), "#/s/shop/queue/0123abcd");
  assert.equal(taskHref("shop", "w0123abcd-backend"), "#/s/shop/queue/0123abcd");
  assert.equal(taskHref("shop", "lc85-e3"), undefined, "a task of the queue's own has no record page");
  assert.equal(taskHref("shop", undefined), undefined);
  const list = [{ task: "w0123abcd-backend", worker: "backend", kind: "task", state: "open", at: 1 }, { task: "w0123abcd-tests", worker: "tests", kind: "task", state: "queued", at: 1 }, { task: "w0123abcdef", worker: "x", kind: "task", state: "queued", at: 1 }] as never;
  assert.deepEqual(taskFacts("w0123abcd", list), ["backend: assigned", "tests: queued"]);
  assert.deepEqual(taskFacts("lc85", [{ task: "lc85-e3", worker: "backend", kind: "task", state: "open", at: 1 }] as never), [], "no prefix match for other ids");
});

test("[lc85 E3] taskFacts: only the recorded assignments of that id, never a claim that work runs", () => {
  const a = (over: Partial<AssignmentView>): AssignmentView => ({ task: "lc85-e3", worker: "backend", from: "lead", by: "lead", kind: "task", title: "x", dependsOn: [], at: 1, state: "open", recordedFor: true, ...over });
  const list = [a({}), a({ worker: "reviewer", kind: "review", state: "done", verdict: "changes" }), a({ worker: "tests", state: "queued" }), a({ task: "other" })];
  assert.deepEqual(taskFacts("lc85-e3", list), ["backend: assigned", "reviewer (review): done, changes requested", "tests: queued"]);
  assert.deepEqual(taskFacts("lc85-e3", [a({ state: "done", report: "lc85-e3.md" })]), ["backend: done, report lc85-e3.md"]);
  assert.deepEqual(taskFacts("lc85-e3", [a({ state: "done", at: 1 }), a({ state: "done", at: 3, report: "r2.md" }), a({ state: "queued", at: 4 })]), ["backend: queued"], "rounds: the newest per worker and kind, whatever its state");
  assert.deepEqual(taskFacts("lc85-e3", [a({ worker: "reviewer", kind: "review", state: "done", verdict: "approved", at: 9 }), a({ worker: "reviewer", kind: "review", state: "done", verdict: "changes", at: 2 })]), ["reviewer (review): done, approved"]);
  assert.deepEqual(taskFacts(undefined, list), []);
  assert.deepEqual(taskFacts("lc85-e3", undefined), []);
});

test("[lc85 E3] discussDraft: one line naming the idea by id and title, else text", () => {
  assert.equal(discussDraft(idea("0a1b2c3d", "open", { title: "Codes" })), "Let's discuss idea 0a1b2c3d: Codes");
  assert.equal(discussDraft(idea("0a1b2c3d", "open")), "Let's discuss idea 0a1b2c3d: t 0a1b2c3d");
});

test("[lc85 E3] editConfirmed knows title and task; an emptied field is confirmed by its absence", () => {
  assert.equal(editConfirmed([idea("a", "open", { title: "New" })], "a", " New ", "title"), true);
  assert.equal(editConfirmed([idea("a", "open", { title: "Old" })], "a", "New", "title"), false);
  assert.equal(editConfirmed([idea("a", "open")], "a", "", "title"), true);
  assert.equal(editConfirmed([idea("a", "open", { task: "x-1" })], "a", "x-1", "task"), true);
  assert.equal(editConfirmed([idea("a", "open")], "a", "", "task"), true);
  assert.equal(editConfirmed([], "a", "", "task"), false);
});

test("[lc85 E3] the view: discuss only drafts, never sends; every text is a text node; the new CSS is token-only with phone tap targets", () => {
  for (const id of ["ideas-search", "ideas-priority", "ideas-origin", "ideas-archived", "idea-archive", "idea-discuss", "idea-edit-title", "idea-link-task"]) assert.ok(view.includes(`"${id}"`), id);
  for (const id of ["idea-title", "idea-priority", "idea-task"]) assert.ok(dialog.includes(`"${id}"`), id);
  assert.match(view, /setDraft\(session, lead,/);
  assert.match(view, /goToAgent\(session, lead, false\)/);
  assert.doesNotMatch(view, /sendPrompt|sendQuick/);
  assert.match(view, /<span class="idea-title" dir="auto">\{i\.title\}<\/span>/);
  assert.doesNotMatch(view, /(?:title|aria-label|placeholder)=\{i\./);
  const css = read("ideas.css");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|[^-]font-size:\s*[\d.]+px/i);
  assert.match(css, /\.idea-head\[aria-expanded="false"\] \.idea-text\s*{[^}]*line-clamp:\s*3/);
  assert.match(css, /@media \(max-width: 719px\)\s*{[^@]*min-height:\s*2\.75rem/);
});

test("[lc85 e2f] `by` is the LAST writer: the filter says so and never claims an author", () => {
  assert.match(view, /aria-label="Last changed by"/);
  for (const text of ["Changed by anyone", "Changed by you", "Changed by agents"]) assert.ok(view.includes(`>${text}</option>`), text);
  assert.doesNotMatch(view, /Added by|>By (?:anyone|you|agents)</);
});
