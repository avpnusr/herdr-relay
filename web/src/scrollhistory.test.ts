// The helpers of the history overlay and the rules of the rework: the live window never reacts to scrolling, the History button toggles, no gesture exit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as H from "./scrollhistory.ts";
import {
  atBottom, defaultView, errorText, fitGrid, keyCloses, keyDecision, keyReturnsLive, onlySgr, overlayFont, overlayScrollback, historyNote, searchLabel, shouldRefresh, toTerminalText, touchScrollLines, REFRESH_MS, SCROLLBAR_PX,
} from "./scrollhistory.ts";
import { cssSource } from "./csssource.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("keys: Escape closes; typing keys return to live; navigation and Ctrl/Cmd combos do not", () => {
  assert.equal(keyCloses({ key: "Escape" }), true);
  assert.equal(keyCloses({ key: "q" }), false);
  for (const k of ["a", " ", "Enter", "Backspace", "Tab"]) assert.equal(keyReturnsLive({ key: k }), true, k);
  for (const k of ["Shift", "PageUp", "PageDown", "ArrowUp", "Escape", "Control"]) assert.equal(keyReturnsLive({ key: k }), false, k);
  assert.equal(keyReturnsLive({ key: "c", ctrlKey: true }), false, "Ctrl+C copies");
  assert.equal(keyReturnsLive({ key: "c", metaKey: true }), false);
});

test("keyDecision: Esc closes inside the pane or with nothing focused; typing closes only from inside the pane; other elements are never touched", () => {
  assert.equal(keyDecision({ key: "Escape" }, "inside"), "close");
  assert.equal(keyDecision({ key: "Escape" }, "body"), "close");
  assert.equal(keyDecision({ key: "Escape" }, "outside"), "ignore", "Esc in the reply dialog closes the dialog, not the history");
  for (const k of ["a", "Z", " ", "1", "Enter", "Backspace", "Tab"]) {
    assert.equal(keyDecision({ key: k }, "inside"), "close", `${k} inside`);
    assert.equal(keyDecision({ key: k }, "outside"), "ignore", `${k} outside (reply textarea, settings, another pane)`);
    assert.equal(keyDecision({ key: k }, "body"), "ignore", `${k} with nothing focused goes nowhere`);
  }
  for (const w of ["inside", "body", "outside"] as const) {
    assert.equal(keyDecision({ key: "c", ctrlKey: true }, w), "ignore", "Ctrl+C copies");
    assert.equal(keyDecision({ key: "c", metaKey: true }, w), "ignore");
    assert.equal(keyDecision({ key: "a", altKey: true }, w), "ignore");
    for (const k of ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", "Shift", "Control", "F5"]) assert.equal(keyDecision({ key: k }, w), "ignore", `${k} ${w}`);
  }
});

test("no trigger and no gesture exit exist: the module offers neither", () => {
  const names = Object.keys(H);
  for (const gone of ["wheelOpens", "touchOpens", "keyOpens", "wheelCloses", "touchCloses", "exitAllowed", "continuesGesture", "wheelPx"]) assert.ok(!names.includes(gone), gone);
});

test("refresh policy: open, at the bottom, idle, visible and 3 s since the last; never while scrolled up or loading", () => {
  const ok = { open: true, atBottom: true, loading: false, visible: true, searching: false, slow: false, now: 10_000, lastAt: 10_000 - REFRESH_MS };
  assert.equal(shouldRefresh(ok), true);
  assert.equal(shouldRefresh({ ...ok, now: ok.now - 1 }), false, "not yet 3 s");
  assert.equal(shouldRefresh({ ...ok, atBottom: false }), false, "scrolled up: the view must not jump");
  assert.equal(shouldRefresh({ ...ok, loading: true }), false);
  assert.equal(shouldRefresh({ ...ok, open: false }), false);
  assert.equal(shouldRefresh({ ...ok, visible: false }), false);
  assert.equal(shouldRefresh({ ...ok, searching: true }), false, "a search in progress pauses the refresh");
  assert.equal(shouldRefresh({ ...ok, slow: true }), false, "the plain-text fallback is a slow read: no automatic refresh");
  assert.ok(REFRESH_MS > 2000, "above the server's per-pane cooldown");
});

test("atBottom", () => {
  assert.equal(atBottom(100, 100), true);
  assert.equal(atBottom(99, 100), false);
  assert.equal(atBottom(0, 0), true);
});

test("LF -> CRLF without doubling", () => {
  assert.equal(toTerminalText("a\nb\n"), "a\r\nb\r\n");
  assert.equal(toTerminalText("a\r\nb"), "a\r\nb");
  assert.equal(toTerminalText("plain"), "plain");
});

test("fitGrid: whole cells, room for the scrollbar, never below 2 x 1, a bad cell size does not divide by zero", () => {
  assert.deepEqual(fitGrid({ w: 814, h: 400 }, { w: 8, h: 16 }), { cols: Math.floor((814 - SCROLLBAR_PX) / 8), rows: 25 });
  assert.deepEqual(fitGrid({ w: 5, h: 3 }, { w: 8, h: 16 }), { cols: 2, rows: 1 });
  assert.deepEqual(fitGrid({ w: 500, h: 500 }, { w: 0, h: 16 }), { cols: 2, rows: 1 });
  assert.deepEqual(fitGrid({ w: 500, h: 500 }, { w: Number.NaN, h: 16 }), { cols: 2, rows: 1 });
});

test("own touch scrolling: finger down = older lines (negative), whole cells only, bad input is 0", () => {
  assert.equal(touchScrollLines(50, 16), -3);
  assert.equal(touchScrollLines(-50, 16), 3);
  assert.equal(touchScrollLines(10, 16), 0);
  assert.equal(touchScrollLines(Number.NaN, 16), 0);
  assert.equal(touchScrollLines(50, 0), 0);
});

test("overlay font: at least 12 px in a narrow box, the live font elsewhere", () => {
  assert.equal(overlayFont(8, 366), 12);
  assert.equal(overlayFont(14, 366), 14);
  assert.equal(overlayFont(8, 1000), 8);
});

test("onlySgr drops invisible spoofing characters (soft hyphen, U+2028/9, invisible operators, annotation anchors)", () => {
  assert.equal(onlySgr("a\u00adb\u2028c\u2029d\u2060e\u2064f\ufff9g\ufffbh"), "abcdefgh");
});
test("onlySgr keeps colours, LF, TAB and text; drops everything else", () => {
  assert.equal(onlySgr("\u001b[31mred\u001b[0m\n\tok"), "\u001b[31mred\u001b[0m\n\tok");
  assert.equal(onlySgr("\u001b[38;2;1;2;3mx\u001b[38:2::1:2:3my"), "\u001b[38;2;1;2;3mx\u001b[38:2::1:2:3my");
  assert.equal(onlySgr("a\u001b]52;c;AAAA\u0007b"), "a]52;c;AAAAb");
  assert.ok(!onlySgr("x\u001b[2Jy\u001b[Hz\u001b[?1049h").includes("\u001b"));
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(onlySgr("a\u0000b\u0007c\r\u009b31md\u007f")));
  assert.equal(onlySgr("a‮b​c"), "abc", "bidi and zero-width dropped");
});

test("texts: every error code has a sentence", () => {
  for (const c of ["limit", "not_found", "failed", undefined]) assert.ok(errorText(c).length > 10);
  assert.notEqual(errorText("limit"), errorText("not_found"));
});

test("the live window is untouched: PaneTerminal registers no wheel, touch or scroll-key listener, and the overlay is opened only from the History button", () => {
  const pt = read("PaneTerminal.tsx");
  assert.doesNotMatch(pt, /addEventListener\(\s*["'](?:wheel|touchstart|touchmove|touchend|scroll)["']/, "no scroll/touch listener on the live area");
  assert.doesNotMatch(pt, /PageUp|keyOpens|wheelOpens|touchOpens/);
  const opens = [...pt.matchAll(/openScroll\(/g)].length;
  assert.equal(opens, 1, "one call site");
  assert.match(pt, /const openHistory = \(\) => \{\s*if \(scrollOpen\) \{ closeScroll\(\); return; \}[\s\S]*?openScroll\(session, pane, instance, defaultView\(node\?\.agent, isContainerSession\(containers, session\)\)\);/, "the History button toggles");
  assert.match(pt, /onHistory=\{openHistory\} historyOpen=\{scrollOpen\}/);
});

test("the live window is untouched: no gesture, selection or pointer rule on the live area, only the overlay carries them; the overlay has no gesture exit", () => {
  const css = cssSource().replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/(?:^|\n)([^{}\n@][^{}]*){([^}]*)}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  for (const r of rules.filter((x) => /touch-action|overscroll-behavior/.test(x.body))) assert.ok(/(?:^|[ ,])\.scroll-|^\.sidebar-handle|handle/.test(r.sel) || r.sel.includes("scroll-") || r.sel === ".owner-stage canvas", `touch-action/overscroll outside the overlay: ${r.sel}`);
  const area = rules.find((r) => r.sel === ".term-area");
  assert.ok(area !== undefined);
  assert.doesNotMatch(area.body, /touch-action|overscroll|user-select|pointer-events|overflow|cursor/);
  const tsx = read("ScrollHistory.tsx");
  assert.doesNotMatch(tsx, /["']wheel["']/, "no wheel handler in the overlay: scrolling never leaves");
  assert.match(tsx, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*if \(d === "close"\) cur\.current\.onClose\(\)/, "a closing key is swallowed");
  assert.doesNotMatch(tsx, /onClose\(\)[^;]*(?:atBottom|bottom\(\))|touchCloses|wheelCloses|exitAllowed/);
});

// --- deep history [lc44]: the Screen | Conversation switch ---
test("defaultView: Conversation only for a pi pane of a host session", () => {
  assert.equal(defaultView("pi", false), "conversation");
  assert.equal(defaultView("pi", true), "screen");
  for (const a of ["claude", "codex", "", undefined]) assert.equal(defaultView(a, false), "screen", String(a));
});

test("overlayScrollback: the screen view keeps its size, the conversation view holds its 768 KiB", () => {
  assert.equal(overlayScrollback("screen"), H.OVERLAY_SCROLLBACK);
  assert.equal(overlayScrollback("conversation"), 15000);
});

test("labels and notes: the spike label is gone, the new texts are exported, no_conversation has its note", () => {
  assert.equal(H.HISTORY_LABEL, "Scrollable history");
  assert.deepEqual([H.SCREEN_LABEL, H.CONVERSATION_LABEL], ["Screen", "Conversation"]);
  assert.equal(H.TEXT_NOTE, "No colours: this pane keeps no coloured scrollback.");
  assert.equal(H.NO_CONVERSATION_NOTE, "Conversation is not available for this pane.");
  assert.equal(errorText("no_conversation"), H.NO_CONVERSATION_NOTE);
  assert.equal("SPIKE_LABEL" in H, false);
  for (const f of ["ScrollHistory.tsx", "scrollhistory.ts"]) assert.doesNotMatch(read(f), /SPIKE/, f);
});

test("ScrollHistory.tsx: the view group, pressed state, disabling, the one-time fall back to the screen, the view-change reset", () => {
  const tsx = read("ScrollHistory.tsx");
  assert.match(tsx, /aria-label=\{HISTORY_LABEL\}/);
  assert.match(tsx, /<div class="scroll-views" role="group" aria-label="History view">/);
  assert.match(tsx, /\(\["screen", "conversation"\] as const\)\.map\(\(v\)/);
  assert.match(tsx, /data-testid=\{`scroll-view-\${v}`\}/);
  assert.match(tsx, /aria-pressed=\{st\?\.view === v\}/);
  assert.match(tsx, /disabled=\{st\?\.loading === true \|\| \(v === "conversation" && noConv\)\}/);
  assert.match(tsx, /setScrollView\(v, instance\);\s*last\.current = Date\.now\(\)/);
  assert.match(tsx, /t\.reset\(\);\s*wipeSearch\(\);\s*t\.options\.scrollback = overlayScrollback\(st\.view\);\s*shown\.current = -1;/);
  assert.match(tsx, /error !== "no_conversation"[\s\S]*?setScrollView\("screen", instance\)/);
  assert.match(tsx, /onlySgr\(st\.text\)/, "pane text still goes through the SGR filter");
});

test("the app CSS: the view group is tokens only and the history rules carry no spike wording", () => {
  const css = cssSource();
  const rule = css.match(/\.scroll-views\s*{[^}]*}/)?.[0] ?? "";
  assert.match(rule, /display:\s*inline-flex/);
  assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.doesNotMatch(css.match(/\/\*\s*scroll history:[\s\S]*?\*\//i)?.[0] ?? "SPIKE", /SPIKE/i);
});

test("historyNote: error first, then loading, then the text and truncated notes; the no-conversation note stays once it was seen", () => {
  const ok = { loading: false, text: "x", truncated: false } as const;
  assert.equal(historyNote({ ...ok, error: "limit" }, true), errorText("limit"));
  assert.equal(historyNote({ loading: false, truncated: false, error: "no_conversation" }, true), H.NO_CONVERSATION_NOTE);
  assert.equal(historyNote({ loading: true, truncated: false }, true), H.LOADING_TEXT);
  assert.equal(historyNote({ loading: false, truncated: false }, false), H.LOADING_TEXT); // no answer yet
  assert.equal(historyNote({ ...ok, loading: true, truncated: true }, false), H.TRUNCATED_TEXT, "a refresh with text on screen shows no loading note");
  assert.equal(historyNote(ok, false), undefined);
  assert.equal(historyNote({ ...ok, note: "text" }, false), H.TEXT_NOTE);
  assert.equal(historyNote({ ...ok, truncated: true }, false), H.TRUNCATED_TEXT);
  assert.equal(historyNote({ ...ok, note: "text", truncated: true }, true), `${H.TEXT_NOTE} ${H.TRUNCATED_TEXT} ${H.NO_CONVERSATION_NOTE}`);
  assert.equal(historyNote(undefined, false), H.LOADING_TEXT);
});

// --- history search [lc45] ---
test("keyDecision in the search row: Esc closes only the search, every other key is left alone, Ctrl/Cmd+F refocuses the search", () => {
  assert.equal(keyDecision({ key: "Escape" }, "search"), "closeSearch");
  assert.equal(keyDecision({ key: "f", ctrlKey: true }, "search"), "openSearch");
  assert.equal(keyDecision({ key: "F", metaKey: true }, "search"), "openSearch");
  for (const e of [{ key: "a" }, { key: "Enter" }, { key: "Backspace" }, { key: "Tab" }, { key: "c", metaKey: true }]) assert.equal(keyDecision(e, "search"), "ignore", e.key);
});

test("keyDecision: Ctrl/Cmd+F opens the search from inside the pane only (the browser's find stays elsewhere)", () => {
  for (const e of [{ key: "f", ctrlKey: true }, { key: "F", ctrlKey: true }, { key: "f", metaKey: true }]) {
    assert.equal(keyDecision(e, "inside"), "openSearch", JSON.stringify(e));
    assert.equal(keyDecision(e, "outside"), "ignore");
    assert.equal(keyDecision(e, "body"), "ignore");
  }
  assert.equal(keyDecision({ key: "f", ctrlKey: true, altKey: true }, "inside"), "ignore");
  assert.equal(keyDecision({ key: "f" }, "inside"), "close", "a plain f is typing");
});

test("searchLabel: empty query, not yet known, no match, a count, 3 / 17 and the 1000+ limit", () => {
  assert.equal(searchLabel({ resultIndex: 0, resultCount: 5 }, ""), "");
  assert.equal(searchLabel(undefined, ""), "");
  assert.equal(searchLabel(undefined, "x"), "...");
  assert.equal(searchLabel({ resultIndex: -1, resultCount: 0 }, "x"), "no match");
  assert.equal(searchLabel({ resultIndex: -1, resultCount: 1 }, "x"), "1 match");
  assert.equal(searchLabel({ resultIndex: -1, resultCount: 4 }, "x"), "4 matches");
  assert.equal(searchLabel({ resultIndex: 2, resultCount: 17 }, "x"), "3 / 17");
  assert.equal(searchLabel({ resultIndex: 0, resultCount: 1 }, "x"), "1 / 1");
  assert.equal(searchLabel({ resultIndex: -1, resultCount: 1000 }, "x"), "1000+ matches");
  assert.equal(searchLabel({ resultIndex: 7, resultCount: 1000 }, "x"), "8 / 1000+");
});

test("search constants", () => {
  assert.deepEqual([H.SEARCH_LABEL, H.SEARCH_INPUT_LABEL, H.SEARCH_PREV_LABEL, H.SEARCH_NEXT_LABEL, H.SEARCH_CLOSE_LABEL, H.SEARCH_DEBOUNCE_MS], ["Search", "Search history", "Previous match", "Next match", "Close search", 150]);
});

test("ScrollHistory.tsx search wiring: add-on, proposed API, row, keys, refresh pause, reset, newest match, touch guard; the query goes nowhere", () => {
  const tsx = read("ScrollHistory.tsx");
  assert.match(tsx, /import \{ SearchAddon[^}]*\} from "@xterm\/addon-search"/);
  assert.match(tsx, /new SearchAddon\(\{ highlightLimit: SEARCH_LIMIT \}\)/);
  assert.equal(H.SEARCH_LIMIT, 1000);
  assert.match(tsx, /\.\.\.o, allowProposedApi: true/);
  assert.match(tsx, /data-testid="scroll-search"[^>]*aria-pressed=\{searchOpen\}|aria-pressed=\{searchOpen\}[^>]*data-testid="scroll-search"/);
  for (const id of ["scroll-search-row", "scroll-search-input", "scroll-search-count"]) assert.match(tsx, new RegExp(`data-testid="${id}"`));
  assert.match(tsx, /<input\s+type="search"/);
  assert.match(tsx, /<span role="status" aria-live="polite" data-testid="scroll-search-count"/);
  assert.match(tsx, /searching: searchOpenRef\.current && queryRef\.current !== ""/);
  assert.equal([...tsx.matchAll(/t\.reset\(\)/g)].length, 2);
  assert.equal([...tsx.matchAll(/wipeSearch\(\);\s*(?:\/\/[^\n]*\n\s*)?(?:t\.write|t\.options)/g)].length, 2, "both resets clear the highlights and the count");
  assert.match(tsx, /const dropSearch = \(\) => \{ wipeSearch\(\); term\.current\?\.clearSelection\(\); \}/, "closing clears highlights AND the selected match");
  assert.match(tsx, /const closeSearch = \(\) => \{[^}]*dropSearch\(\)/, "closing drops the search");
  assert.match(tsx, /dec === "close" && e\.key === "Escape" && searchOpenRef\.current \? "closeSearch"/, "Esc closes the open search first, wherever the focus is");
  assert.match(tsx, /if \(queryRef\.current !== searched\.current\) findRef\.current\?\.\("prev", true\)/, "the debounce is skipped when Enter already searched; the first search lands on the newest match");
  assert.match(tsx, /search\.clearDecorations\(\); findRef\.current\?\.\("next"\); \}/, "a palette change redraws all highlights and stays on the active match");
  assert.match(tsx, /clearDecorations\(\)/);
  assert.match(tsx, /scrollToBottom\(\); if \(searchOpenRef\.current && queryRef\.current !== ""\) findRef\.current\?\.\("prev"\)/, "after the write the NEWEST match is active");
  assert.match(tsx, /dir === "next" \? search\.findNext\(q, o\) : search\.findPrevious\(q, o\)/);
  assert.match(tsx, /el\.contains\(e\.target as Node\)/, "touch in the search row never scrolls the terminal");
  assert.match(tsx, /where = [^;]*"search"/);
  assert.doesNotMatch(tsx, /localStorage|sessionStorage|console\.|send\(/, "the query is local only");
});

test("the app CSS: the search row is flex: none, tokens only, coarse-pointer height", () => {
  const css = cssSource();
  const row = css.match(/\.scroll-search\s*{[^}]*}/)?.[0] ?? "";
  assert.match(row, /flex:\s*none/);
  assert.doesNotMatch(row, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.match(css, /@media \(pointer: coarse\) {[^}]*\.scroll-search[^}]*min-height: 32px/);
});
