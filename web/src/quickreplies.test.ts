import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STARTER_QUICK_REPLIES } from "../../src/shared/quickreplies.ts";
import { pendings } from "./pendingsetting.ts";
import { pushSettings } from "./settingstest.ts";
import { settingsStatus } from "./settingsstore.ts";
import { quickReplies, quickStatus } from "./quickreplies.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

beforeEach(() => { resetOnLogout(); mock.timers.enable({ apis: ["setTimeout"] }); });
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("registered as the pending `quickReplies`; the starters show until the first push", () => {
  assert.ok(pendings.has("quickReplies"));
  assert.deepEqual([...quickReplies.get()], ["continue", "yes", "no", "run the tests"]);
  assert.deepEqual([...quickReplies.get()], [...STARTER_QUICK_REPLIES]);
});

test("a push replaces the list; [] is a valid empty list", () => {
  pushSettings({ quickReplies: ["a b", "c"] });
  assert.deepEqual([...quickReplies.get()], ["a b", "c"]);
  pushSettings({ quickReplies: [] });
  assert.deepEqual([...quickReplies.get()], []);
});

test("an invalid push is ignored (13 entries, a duplicate, a non-array, a leading !, a non-string)", () => {
  pushSettings({ quickReplies: ["keep"] });
  for (const bad of [Array.from({ length: 13 }, (_, i) => `r${i}`), ["x", "x"], "yes", ["!ls"], [5], null, {}, ["x".repeat(201)]]) {
    pushSettings({ quickReplies: bad });
    assert.deepEqual([...quickReplies.get()], ["keep"], JSON.stringify(bad).slice(0, 30));
  }
});

test("logout restores the starters and an idle status", () => {
  pushSettings({ quickReplies: ["only"] });
  resetOnLogout();
  assert.deepEqual([...quickReplies.get()], [...STARTER_QUICK_REPLIES]);
  assert.deepEqual(quickStatus.get(), { kind: "idle" });
});

test("an error `settings:quickReplies` while nothing is pending is ignored, never the banner or the palette's line", () => {
  const before = settingsStatus.get();
  setTransport({ send: () => true });
  applyServerMsg({ t: "error", code: "limit", ref: "settings:quickReplies" });
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), before);
});

test("the chip CSS: wraps (no ellipsis, no nowrap), isolates bidi, tap-size, a scrolling row; tokens only", () => {
  const raw = readFileSync(new URL("app.css", import.meta.url), "utf8");
  const from = raw.indexOf("/* quick replies */");
  const block = raw.slice(from, raw.indexOf("\n/* ", from + 5) > 0 ? raw.indexOf("\n/* ", from + 5) : undefined); // this block only (later tasks append their own under their own banner)
  assert.ok(block.length > 20, "its own CSS block");
  const chip = /\.quick-chip\s*{([^}]*)}/.exec(block)?.[1] ?? "";
  assert.match(chip, /min-height:\s*var\(--tap\)/);
  assert.match(chip, /unicode-bidi:\s*isolate/);
  assert.match(chip, /white-space:\s*normal/);
  assert.doesNotMatch(block, /text-overflow|white-space:\s*nowrap/);
  const row = /\.quick-row\s*{([^}]*)}/.exec(block)?.[1] ?? "";
  assert.match(row, /max-height:/);
  assert.match(row, /overflow-y:\s*auto/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
});

// ---- the editor ----
import { addRow, beginQuickEdit, commitRow, deleteRow, DUPLICATE_TEXT, duplicateIds, editRow, FIX_TEXT, flushQuick, moveRow, quickDraft, QUICK_DEBOUNCE_MS, quickPayload, replyProblem, type ReplyRow } from "./quickreplies.ts";
import type { ClientMsg } from "../../src/shared/protocol.ts";

let sent: ClientMsg[];
let online: boolean;
const puts = () => sent.filter((m) => m.t === "settings.put").map((m) => (m as unknown as { value: string[] }).value);
const rowsOf = () => (quickDraft.get() ?? []).map((r) => r.text);
const setup = (list: string[]) => { resetOnLogout(); sent = []; online = true; setTransport({ send: (m) => { sent.push(m); return online; } }); pushSettings({ quickReplies: list }); };
const idOf = (i: number) => quickDraft.get()![i].id;

test("editRow sends nothing, however many keystrokes; the draft opens on the first edit with the stored list", () => {
  setup(["yes", "no"]);
  beginQuickEdit();
  assert.deepEqual(rowsOf(), ["yes", "no"]);
  for (const t of ["y", "ye", "yes ", "yes p", "yes pl", "yes please"]) editRow(idOf(0), t);
  mock.timers.tick(10_000);
  assert.deepEqual(sent, []);
  assert.deepEqual(rowsOf(), ["yes please", "no"]);
});

test("commitRow sends ONCE with the non-empty rows in order (normalised); the same list again sends nothing; an empty row is dropped", () => {
  setup(["yes", "no"]);
  beginQuickEdit();
  editRow(idOf(0), "  yes please \n");
  addRow();
  commitRow();
  assert.deepEqual(puts(), [["yes please", "no"]]);
  commitRow();
  commitRow();
  assert.equal(puts().length, 1, "same list: nothing more");
  assert.deepEqual(quickStatus.get().kind, "saving");
});

test("a confirmed save closes the draft and the rows show the stored (normalised) texts", () => {
  setup(["yes"]);
  beginQuickEdit();
  editRow(idOf(0), " yes please\tnow ");
  commitRow();
  assert.deepEqual(puts(), [["yes please now"]], "a tab becomes a space, the ends are trimmed");
  pushSettings({ quickReplies: ["yes please now"] });
  assert.deepEqual(quickStatus.get(), { kind: "saved", text: "Saved" });
  assert.equal(quickDraft.get(), undefined);
  assert.deepEqual([...quickReplies.get()], ["yes please now"]);
});

test("a confirmed save does NOT close a draft the owner kept typing in", () => {
  setup(["a", "b"]);
  beginQuickEdit();
  editRow(idOf(0), "a2");
  commitRow();
  editRow(idOf(1), "b2");
  pushSettings({ quickReplies: ["a2", "b"] });
  assert.deepEqual(rowsOf(), ["a2", "b2"]);
});

test("up / down / delete send ONE message 400 ms after the last action (not at 399); flushQuick inside the window sends at once", () => {
  setup(["a", "b", "c"]);
  moveRow(1, 1);
  assert.deepEqual(rowsOf(), ["a", "c", "b"]);
  mock.timers.tick(300);
  deleteRow(idOf(0));
  mock.timers.tick(QUICK_DEBOUNCE_MS - 1);
  assert.deepEqual(puts(), []);
  mock.timers.tick(1);
  assert.deepEqual(puts(), [["c", "b"]]);

  setup(["a", "b", "c"]);
  moveRow(0, 1);
  flushQuick();
  assert.deepEqual(puts(), [["b", "a", "c"]]);
  mock.timers.tick(10_000);
  assert.equal(puts().length, 1, "the debounce was cancelled by the flush");
});

test("moves at the edge and unknown ids change nothing and send nothing", () => {
  setup(["a", "b"]);
  moveRow(0, -1);
  moveRow(1, 1);
  moveRow(99, 1);
  deleteRow(99);
  mock.timers.tick(1000);
  assert.deepEqual(sent, []);
});

test("addRow adds an empty row and sends nothing; it is refused at 12", () => {
  setup(Array.from({ length: 11 }, (_, i) => `r${i}`));
  addRow();
  assert.equal(rowsOf().length, 12);
  addRow();
  assert.equal(rowsOf().length, 12);
  mock.timers.tick(1000);
  assert.deepEqual(sent, []);
});

test("a duplicate (yes and ' yes ') is flagged on both rows, nothing is sent, the status says so", () => {
  setup(["yes", "no"]);
  beginQuickEdit();
  editRow(idOf(1), " yes ");
  assert.deepEqual([...duplicateIds(quickDraft.get()!)].sort(), [0, 1]);
  commitRow();
  assert.deepEqual(puts(), []);
  assert.deepEqual(quickStatus.get(), { kind: "error", text: DUPLICATE_TEXT });
  assert.equal(DUPLICATE_TEXT, "Remove the duplicate reply.");
  editRow(idOf(1), "no");
  commitRow();
  assert.deepEqual(quickStatus.get().kind, "idle", "the validation message goes away once the rows are valid");
});

test("a `!` row, a 201-unit row and an ill-formed row show their replyProblem and block the save", () => {
  assert.equal(replyProblem("!ls"), "Starts with ! (that would run a shell command).");
  assert.equal(replyProblem("​!x"), "Starts with ! (that would run a shell command).", "a hidden character in front does not dodge it");
  assert.equal(replyProblem("x".repeat(201)), "Longer than 200 characters.");
  assert.equal(replyProblem("x".repeat(200)), undefined);
  assert.equal(replyProblem("x".repeat(5000)), "Longer than 200 characters.");
  assert.equal(replyProblem("a\ud800b"), "Contains an invalid character.");
  assert.equal(replyProblem(""), undefined);
  assert.equal(replyProblem("   "), undefined);
  assert.equal(replyProblem("​​"), undefined, "only invisibles is an empty row");
  assert.equal(replyProblem("a‮b"), undefined, "bidi is stripped, not a problem");
  for (const bad of ["!ls", "x".repeat(201), "a\ud800b"]) {
    setup(["yes"]);
    beginQuickEdit();
    addRow();
    editRow(idOf(1), bad);
    commitRow();
    flushQuick();
    assert.deepEqual(puts(), [], JSON.stringify(bad).slice(0, 10));
    assert.equal(quickStatus.get().text, FIX_TEXT);
    assert.ok(quickDraft.get() !== undefined, "an invalid draft is kept, not lost silently");
    resetOnLogout();
  }
});

test("quickPayload: non-empty rows only, normalised; undefined while a row has a problem or a duplicate", () => {
  const r = (...t: string[]): ReplyRow[] => t.map((text, id) => ({ id, text }));
  assert.deepEqual(quickPayload(r(" a b\n", "", "  ", "c")), ["a b", "c"]);
  assert.deepEqual(quickPayload(r()), []);
  assert.equal(quickPayload(r("a", "!b")), undefined);
  assert.equal(quickPayload(r("a", "A ".trim() === "A" ? "a " : "a")), undefined, "a duplicate");
  assert.equal(quickPayload(Array.from({ length: 13 }, (_, i) => ({ id: i, text: `r${i}` }))), undefined);
});

test("an incoming push while a draft is open changes no row; broadcasts show again once the draft is closed", () => {
  setup(["a", "b"]);
  beginQuickEdit();
  editRow(idOf(0), "mine");
  pushSettings({ quickReplies: ["x", "y", "z"] });
  assert.deepEqual(rowsOf(), ["mine", "b"]);
  assert.deepEqual([...quickReplies.get()], ["a", "b"], "the shown list waits too");
  editRow(idOf(0), "a");
  commitRow();
  assert.deepEqual(puts(), [["a", "b"]], "the owner's draft wins over the broadcast and is sent");
  pushSettings({ quickReplies: ["a", "b"] });
  assert.equal(quickDraft.get(), undefined, "confirmed: no draft");
  pushSettings({ quickReplies: ["x", "y", "z"] });
  assert.deepEqual([...quickReplies.get()], ["x", "y", "z"], "the broadcast shows again once there is no draft");
});

test("[] (all rows deleted) is sent and valid", () => {
  setup(["a"]);
  deleteRow(0);
  mock.timers.tick(QUICK_DEBOUNCE_MS);
  assert.deepEqual(puts(), [[]]);
});

test("an error settings:quickReplies -> own status error, the draft kept; offline -> Not connected.; the palette line is never touched", () => {
  const before = settingsStatus.get();
  setup(["a", "b"]);
  moveRow(0, 1);
  mock.timers.tick(QUICK_DEBOUNCE_MS);
  applyServerMsg({ t: "error", code: "limit", ref: "settings:quickReplies" });
  assert.deepEqual(quickStatus.get(), { kind: "error", text: "Could not save the quick replies (limit)." });
  assert.deepEqual(rowsOf(), ["b", "a"]);
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), before);
  online = false;
  deleteRow(idOf(0));
  mock.timers.tick(QUICK_DEBOUNCE_MS);
  assert.deepEqual(quickStatus.get(), { kind: "error", text: "Not connected." });
});

test("flushQuick: sends a pending change, keeps the draft while a save is awaited, discards a clean draft", () => {
  setup(["a", "b"]);
  beginQuickEdit();
  flushQuick();
  assert.equal(quickDraft.get(), undefined, "nothing changed: no draft left behind");
  assert.deepEqual(sent, []);
  moveRow(0, 1);
  flushQuick();
  assert.equal(puts().length, 1);
  assert.ok(quickDraft.get() !== undefined, "awaiting the server");
  pushSettings({ quickReplies: ["b", "a"] });
  assert.equal(quickDraft.get(), undefined);
});

test("logout clears the draft and the timers; a dropped socket keeps the draft", () => {
  setup(["a", "b"]);
  moveRow(0, 1);
  setConnection("up"); setConnection("down");
  assert.ok(quickDraft.get() !== undefined);
  resetOnLogout();
  assert.equal(quickDraft.get(), undefined);
  mock.timers.tick(10_000);
  assert.deepEqual(puts(), []);
});

test("no localStorage and no cookie access in the editor", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  const noop = () => {};
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { setAttribute: noop }, head: { append: noop }, querySelectorAll: () => [], createElement: () => ({ setAttribute: noop, removeAttribute: noop }), get cookie() { touched++; return ""; }, set cookie(_v: string) { touched++; } } });
  try {
    setup(["a"]);
    beginQuickEdit();
    editRow(0, "b");
    commitRow();
    flushQuick();
  } finally { Reflect.deleteProperty(globalThis, "localStorage"); Reflect.deleteProperty(globalThis, "document"); }
  assert.equal(touched, 0);
});

test("editor sources: the input is 16px safe with maxlength 200, the test ids and aria are there, no style attribute, the panel flushes on close", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const ed = read("QuickRepliesEditor.tsx");
  for (const id of ["quick-row", "quick-up", "quick-down", "quick-del", "quick-add", "quick-status"]) assert.match(ed, new RegExp(`data-testid="${id}"`), id);
  assert.match(ed, /maxLength=\{QUICK_REPLY_CHARS\}/);
  assert.match(ed, /role="status" data-testid="quick-status"/);
  assert.doesNotMatch(ed, /\bstyle=|dangerouslySetInnerHTML|innerHTML|localStorage/);
  const css = read("app.css");
  assert.match(/\.quick-input\s*{([^}]*)}/.exec(css)?.[1] ?? "", /font-size:\s*max\(16px/);
  for (const sel of [".quick-btn", ".quick-input", ".quick-add"]) assert.match(new RegExp(`${sel.replace(".", "\\.")}\\s*{([^}]*)}`).exec(css)?.[1] ?? "", /min-height:\s*var\(--tap\)/, sel);
  const panel = read("SettingsPanel.tsx");
  assert.match(panel, /useLayoutEffect\(\(\) => \(\) => flushQuick\(\), \[\]\)/);
  assert.match(panel, /id: "quickreplies", title: "Quick replies"/);
});

test("m4: the dialog shows NO chip row until the first settings push (the starters are never tappable); after it, the pushed list", () => {
  const src = readFileSync(new URL("ReplyDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /const ready = useSignal\(settingsLoaded\)/);
  assert.match(src, /ready && chips\.length > 0 &&/);
});

test("review 9: the hidden-character regex lives ONCE in src/shared/quickreplies.ts and the web editor imports it", () => {
  const web = readFileSync(new URL("quickreplies.ts", import.meta.url), "utf8");
  assert.doesNotMatch(web, /\\p\{Cf\}/, "no second copy of the regex");
  assert.match(web, /import \{[^}]*\bHIDDEN\b[^}]*\} from "\.\.\/\.\.\/src\/shared\/quickreplies\.ts"/);
  const shared = readFileSync(new URL("../../src/shared/quickreplies.ts", import.meta.url), "utf8");
  assert.match(shared, /export const HIDDEN = /);
  assert.match(shared, /ZWJ|VS16/, "the accepted side effect on emoji sequences is documented");
});

test("review 13: the pendings registry says it is filled by import side effects", () => {
  const src = readFileSync(new URL("pendingsetting.ts", import.meta.url), "utf8");
  assert.match(src, /import side effects/);
});
