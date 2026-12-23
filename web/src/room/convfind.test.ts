// lc85 D3: search, jump targets, bookmarks (no text stored) and reading preferences of the drawer conversation. The pure modules, and the markup by its source.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ThreadItem } from "./threadview.ts";
import { rowKeys } from "./readingpos.ts";
import { findRows, jumpOptions, matchKeys, matchSpans, senderList, stepHit } from "./convsearch.ts";
import { MARKS_MAX, marksKey, readMarks, toggleMark } from "./bookmarks.ts";
import { cardOpenTab, DRAWER_TAB_KEY, drawerTabPref, markSeen, parseDrawerTab, parseReadMode, READ_MODE_KEY, readMode, seenAt, setDrawerTabPref, setReadMode, toolLine } from "./convprefs.ts";
import { cssFile, roomCssSource } from "../csssource.ts";
import { blockOf, contrast, stripComments } from "../colortest.ts";

const items: ThreadItem[] = [
  { kind: "bubble", who: "you", at: 10, text: "Run the Tests", truncated: false },
  { kind: "tools", at: 11, count: 2, summary: "bash ×2", items: [{ name: "bash", gist: "tests" }, { name: "bash" }] },
  { kind: "msg", dir: "in", at: 20, id: "a", name: "milo", text: "please run tests", truncated: false, persona: "Milo", pane: "p9", unconfirmed: false },
  { kind: "msg", dir: "in", at: 30, id: "b", name: "Milo", text: "tests? trust me", truncated: false, unconfirmed: true },
  { kind: "msg", dir: "out", at: 40, id: "c", name: "milo", text: "done", truncated: false, persona: "Milo", pane: "p9", unconfirmed: false },
  { kind: "bubble", who: "assistant", at: 50, text: "All tests pass", truncated: false },
];
const keys = rowKeys(items);
const rows = findRows(items, keys, "Ada");

test("findRows: messages only (no tool rows); an outgoing message is the agent's; an unconfirmed claim never merges with the confirmed sender", () => {
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.who), ["You", "Milo", "Milo (unconfirmed)", "Ada", "Ada"]);
  assert.equal(rows[3]!.from, rows[4]!.from, "a message the agent sent and its own answer are one sender");
  assert.notEqual(rows[1]!.from, rows[2]!.from);
  assert.deepEqual(senderList(rows).map((s) => s.label), ["You", "Milo", "Milo (unconfirmed)", "Ada"]);
});

test("matchKeys: any case, oldest first; a sender narrows it, alone too; nothing asked matches nothing", () => {
  assert.deepEqual(matchKeys(rows, "tests"), [keys[0], keys[2], keys[3], keys[5]]);
  assert.deepEqual(matchKeys(rows, "  TESTS ", rows[1]!.from), [keys[2]]);
  assert.deepEqual(matchKeys(rows, "", rows[3]!.from), [keys[4], keys[5]]);
  assert.deepEqual(matchKeys(rows, "   "), []);
  assert.deepEqual(matchKeys(rows, "nothing here"), []);
});

test("stepHit: starts at the newest, then older and newer, and wraps", () => {
  const hits = ["a", "b", "c"];
  assert.equal(stepHit(hits, undefined, -1), "c");
  assert.equal(stepHit(hits, undefined, 1), "c");
  assert.equal(stepHit(hits, "gone", -1), "c");
  assert.equal(stepHit(hits, "c", -1), "b");
  assert.equal(stepHit(hits, "a", -1), "c");
  assert.equal(stepHit(hits, "c", 1), "a");
  assert.equal(stepHit([], "a", 1), undefined);
});

const jump = (more: object = {}) => jumpOptions({ rows, older: false, marks: [], clock: (at) => `t${at}`, ...more });
const pick = (list: ReturnType<typeof jump>, id: string) => list.find((o) => o.id === id);

test("jumpOptions: latest always; unread, assignment, finished task and your message only when known", () => {
  assert.deepEqual(jump().map((o) => o.id), ["latest", "mine"]);
  assert.equal(pick(jump(), "mine")!.key, keys[0]);
  const all = jump({ seen: 30, current: 15, done: 45 });
  assert.deepEqual(all.map((o) => o.id), ["latest", "unread", "current", "done", "mine"]);
  assert.equal(pick(all, "unread")!.key, keys[4]);
  assert.equal(pick(all, "current")!.key, keys[2]);
  assert.equal(pick(all, "done")!.key, keys[5]);
  assert.equal(pick(jump({ seen: 50 }), "unread"), undefined, "nothing newer than what was seen");
  assert.equal(pick(jump({ done: 999 }), "done")!.key, keys[5], "finished after the last message: the last one");
});

test("jumpOptions: a time before the loaded messages is not guessed while older ones exist", () => {
  const o = pick(jump({ current: 5, older: true }), "current")!;
  assert.equal(o.key, undefined);
  assert.match(o.off!, /earlier messages/);
  assert.equal(pick(jump({ current: 5 }), "current")!.key, keys[0], "nothing older exists: the first message");
});

test("jumpOptions: bookmarks newest first, named by sender and time; a row that is not there says so", () => {
  const marks = [{ pane: "p", key: keys[2]!, at: 20 }, { pane: "p", key: "bubble:1:0", at: 1 }];
  const saved = jump({ marks }).filter((o) => o.id.startsWith("mark:"));
  assert.deepEqual(saved.map((o) => [o.label, o.key, o.off]), [["Saved: Milo, t20", keys[2], undefined], ["Saved: t1", undefined, "No longer available"]]);
  assert.match(jump({ marks, older: true }).find((o) => o.id === "mark:bubble:1:0")!.off!, /earlier messages/);
});

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const use = (s: Store | "blocked"): void => { Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { if (s === "blocked") throw new Error("SecurityError"); return s; } }); };
const memory = (): Store & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
};
afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

test("bookmarks: session, pane, row key and time, and NO text; toggle; at most 50, the newest kept", () => {
  const s = memory();
  use(s);
  assert.equal(toggleMark("s1", { pane: "p1", key: "msg:20:0", at: 20, text: "secret" } as never), true);
  assert.deepEqual(JSON.parse(s.data.get(marksKey("s1"))!), [{ pane: "p1", key: "msg:20:0", at: 20 }]);
  assert.equal(toggleMark("s1", { pane: "p1", key: "msg:20:0", at: 20 }), false);
  assert.deepEqual(readMarks("s1"), []);
  for (let i = 0; i < MARKS_MAX + 5; i++) toggleMark("s1", { pane: "p1", key: `msg:${i}:0`, at: i });
  assert.equal(MARKS_MAX, 50);
  assert.equal(readMarks("s1").length, 50);
  assert.equal(readMarks("s1")[0]!.key, "msg:5:0");
});

test("bookmarks: a broken store reads as none; blocked or full storage keeps them for this page", () => {
  const s = memory();
  s.data.set(marksKey("bad"), "{not json");
  s.data.set(marksKey("odd"), JSON.stringify([{ pane: 1, key: "k", at: 1 }, { pane: "p", key: "k", at: "x" }, null, { pane: "p", key: "ok", at: 2, extra: 1 }]));
  use(s);
  assert.deepEqual(readMarks("bad"), []);
  assert.deepEqual(readMarks("odd"), [{ pane: "p", key: "ok", at: 2 }]);
  use("blocked");
  assert.equal(toggleMark("s-blocked", { pane: "p", key: "k", at: 1 }), true);
  assert.equal(readMarks("s-blocked").length, 1);
  use({ ...memory(), setItem: () => { throw new Error("QuotaExceededError"); } });
  assert.equal(toggleMark("s-full", { pane: "p", key: "k", at: 1 }), true);
  assert.equal(readMarks("s-full").length, 1);
});

test("preferences: clean reading and the Conversation tab by default; unknown values are the default; stored only on a choice", () => {
  assert.equal(parseReadMode(null), "clean");
  assert.equal(parseReadMode("__proto__"), "clean");
  assert.equal(parseReadMode("technical"), "technical");
  assert.equal(parseDrawerTab(undefined), "conversation");
  assert.equal(parseDrawerTab("activity"), "activity");
  const s = memory();
  use(s);
  assert.equal(readMode.get(), "clean");
  setReadMode("detailed");
  setDrawerTabPref("overview");
  setReadMode("x" as never);
  assert.deepEqual([readMode.get(), s.data.get(READ_MODE_KEY), drawerTabPref.get(), s.data.get(DRAWER_TAB_KEY)], ["detailed", "detailed", "overview", "overview"]);
  use("blocked");
  setReadMode("technical");
  assert.equal(readMode.get(), "technical");
  setReadMode("clean");
  setDrawerTabPref("conversation");
});

test("seen: the newest time per agent, never backwards; kept for this page when storage is blocked", () => {
  use(memory());
  assert.equal(seenAt("s2", "p1"), undefined);
  markSeen("s2", "p1", 30);
  markSeen("s2", "p1", 10);
  markSeen("s2", "p2", 5);
  assert.deepEqual([seenAt("s2", "p1"), seenAt("s2", "p2")], [30, 5]);
  use("blocked");
  markSeen("s3", "p1", 7);
  assert.equal(seenAt("s3", "p1"), 7);
});

test("toolLine: clean is one line with the count and claims nothing; the others name the tools", () => {
  const t = items[1] as Extract<ThreadItem, { kind: "tools" }>;
  assert.equal(toolLine("clean", t), "2 tool calls");
  assert.equal(toolLine("clean", { count: 1, summary: "bash" }), "1 tool call");
  assert.equal(toolLine("detailed", t), "2 tool calls: bash ×2");
  assert.equal(toolLine("technical", t), "2 tool calls: bash ×2");
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("markup: the search toolbar and the bookmark button; text nodes only", () => {
  const find = read("ConvFind.tsx");
  for (const id of ["conv-find", "conv-find-input", "conv-find-sender", "conv-find-prev", "conv-find-next", "conv-find-count", "conv-find-older", "conv-jump", "conv-find-close", "conv-find-filter", "conv-find-filters", "conv-find-scope", "conv-find-none"]) assert.ok(find.includes(id), id);
  assert.match(find, /Only the \$\{rows\} loaded messages are searched/);
  assert.match(find, /All \$\{rows\} messages are searched/);
  assert.match(find, /e\.isComposing/);
  assert.match(read("DrawerHeader.tsx"), /data-testid=\{`conv-mode-\$\{id\}`\}/, "the reading modes are in the menu");
  const view = read("ConversationView.tsx");
  assert.match(view, /conv-mark-/);
  assert.match(view, /aria-pressed=\{/);
  assert.match(view, /highlights/);
  for (const src of [find, view]) assert.doesNotMatch(src, /innerHTML|dangerouslySetInnerHTML|\sstyle=/);
});

test("markup: the header offers search at every width; the toolbar stands before the body; Escape goes filters, search, drawer", () => {
  const head = read("DrawerHeader.tsx");
  assert.match(head, /data-testid="room-drawer-search"/);
  assert.doesNotMatch(head, /!narrow && <button[^\n]*room-drawer-search|room-drawer-menu-search/);
  const drawer = read("AgentDrawer.tsx");
  assert.ok(drawer.indexOf("<ConvFind") > drawer.indexOf('role="tablist"') && drawer.indexOf("<ConvFind") < drawer.indexOf('class="r-body"'), "between the tabs and the body");
  assert.doesNotMatch(read("ConversationView.tsx"), /<ConvFind/);
  assert.match(drawer, /searchRef\.current\.setFilters\(false\)[^\n]*conv-find-filter/);
  assert.match(drawer, /\[data-testid="room-drawer-search"\]'\)\?\.focus\(\)/);
  assert.ok(drawer.indexOf("searchRef.current.shown") < drawer.indexOf("closeRef.current()"), "the search first");
});

test("css: nothing of the header, the menu or the toolbar is sticky or layered; the highlight and the 44 px controls", () => {
  const css = roomCssSource();
  for (const [rule] of css.matchAll(/\.r-(?:find|dh)[a-z-]*[^{}\n]*\{[^{}]*\}/g)) assert.doesNotMatch(rule, /position:\s*sticky|z-index/, rule);
  assert.doesNotMatch(css, /\.r-dh-(?:pop|menu)/);
  assert.match(css, /\.r-drawer\[data-short\]:has\(\.r-find\) :is\(\.r-ds, \.r-dfoot\)\s*\{\s*display:\s*none/, "tied to the open toolbar, not to the focus: a press in the list must not move it [lc91-j]");
  assert.match(css, /::highlight\(conv-find\)/);
  assert.match(css, /\.r-find (?:input|:is\([^)]*\))[^{]*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.r-conv-mark\s*\{[^}]*(?:min-)?height:\s*44px/);
});

test("the Opens-on preference reaches a plain card click: only a named block or a targeted open keeps its own tab", () => {
  assert.equal(cardOpenTab("conversation"), undefined);
  assert.equal(cardOpenTab(undefined), undefined);
  assert.equal(cardOpenTab("conversation", true), "conversation");
  assert.equal(cardOpenTab("overview"), "overview");
  assert.equal(cardOpenTab("activity"), "activity");
  const page = readFileSync(new URL("./RoomPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const openFromRoster = useCallback\(\(c: Card, tab\?: DrawerTab, latest\?: boolean\) => openCard\(c, cardOpenTab\(tab, latest\), latest\), \[openCard\]\)/);
  assert.match(page, /<Roster [^\n]*onOpen=\{openFromRoster\}/);
});

test("matchSpans: positions in the text itself; a text whose lower case is longer is skipped, not mis-marked (it used to throw)", () => {
  assert.deepEqual(matchSpans("Xx x", "x"), [[0, 1], [1, 2], [3, 4]]);
  assert.deepEqual(matchSpans("aaaa", "aa", 1), [[0, 2]]);
  assert.deepEqual(matchSpans("abc", ""), []);
  assert.deepEqual(matchSpans("İİİ x", "x"), []);
  assert.match(read("ConversationView.tsx"), /matchSpans\(n\.textContent!, q/);
});

test("css: without the Highlight API the matching rows are outlined", () => {
  assert.match(roomCssSource(), /@supports not selector\(::highlight\(x\)\)\s*\{\s*\.r-conv \.is-match\s*\{[^}]*outline:/);
});

test("seen: a time in the future is stored as now, and a stored future time is ignored", () => {
  const s = memory();
  s.data.set("hw.seen.s4", JSON.stringify({ p1: Date.now() + 1e9, p2: 5 }));
  use(s);
  assert.deepEqual([seenAt("s4", "p1"), seenAt("s4", "p2")], [undefined, 5]);
  const before = Date.now();
  markSeen("s4", "p1", before + 1e9);
  const got = seenAt("s4", "p1")!;
  assert.ok(got >= before && got <= Date.now(), String(got));
});

test("jumpOptions: at the kept-message cap a time before the loaded messages is gone, not the oldest message", () => {
  const out = jumpOptions({ rows, older: false, capped: true, current: 1, done: 30, marks: [], clock: String });
  assert.deepEqual(out.filter((j) => j.id === "current" || j.id === "done").map((j) => [j.id, j.off, j.key]), [["current", "No longer available", undefined], ["done", undefined, rows[2]!.key]]);
  assert.match(read("useConvSearch.ts"), /capped: older === "capped"/); // the cap itself: useConvSearch.test.ts
});

test("css: the highlight stands out on both bubbles and its text is readable, in every palette [lc91-f P1-1]", () => {
  const room = stripComments(roomCssSource()), base = stripComments(cssFile("base.css"));
  const token = (decls: Map<string, string>, prop: string): string => /^var\((--[\w-]+)\)$/.exec(decls.get(prop) ?? "")![1]!;
  const mark = blockOf(room, ".r-conv ::highlight(conv-find)");
  const bubbles = [".r-conv-b", ".r-conv-b.is-you"].map((s) => /var\((--[\w-]+)\)/.exec(new RegExp(`\\n${s.replace(/\./g, "\\.")} \\{[^}]*background:[^;}]*`).exec(room)![0].split("background:")[1]!)![1]!);
  for (const sel of [':root, [data-palette="light"], [data-palette="auto"]', '[data-palette="dark"]', '[data-palette="contrast"]']) {
    const pal = blockOf(base, sel), bg = pal.get(token(mark, "background-color"))!;
    for (const b of bubbles) assert.ok(contrast(bg, pal.get(b)!) >= 3, `${sel}: the mark on ${b} is ${contrast(bg, pal.get(b)!).toFixed(2)}:1`);
    assert.ok(contrast(pal.get(token(mark, "color"))!, bg) >= 4.5, `${sel}: the marked text`);
  }
});

test("css: one x in the search field, a bolder three-dot sign, a pressed look while a header or filter button is open [lc91-f P2-1, P2-2]", () => {
  const css = roomCssSource();
  assert.match(css, /\.r-find input::-webkit-search-cancel-button\s*\{\s*display:\s*none/);
  assert.match(css, /\.r-dh-acts \[aria-haspopup="menu"\] \.r-ico\s*\{\s*stroke-width:\s*3/);
  assert.match(css, /\.r-dx\[aria-expanded="true"\]\s*\{\s*background:\s*var\(--hover\)/);
});
