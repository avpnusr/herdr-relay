// SPIKE: the helpers of the history overlay and the rules of the rework: the live window never reacts to scrolling, the History button toggles, no gesture exit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as H from "./scrollhistory.ts";
import {
  atBottom, errorText, fitGrid, keyCloses, keyDecision, keyReturnsLive, onlySgr, overlayFont, shouldRefresh, toTerminalText, touchScrollLines, REFRESH_MS, SCROLLBAR_PX,
} from "./scrollhistory.ts";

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
  const ok = { open: true, atBottom: true, loading: false, visible: true, now: 10_000, lastAt: 10_000 - REFRESH_MS };
  assert.equal(shouldRefresh(ok), true);
  assert.equal(shouldRefresh({ ...ok, now: ok.now - 1 }), false, "not yet 3 s");
  assert.equal(shouldRefresh({ ...ok, atBottom: false }), false, "scrolled up: the view must not jump");
  assert.equal(shouldRefresh({ ...ok, loading: true }), false);
  assert.equal(shouldRefresh({ ...ok, open: false }), false);
  assert.equal(shouldRefresh({ ...ok, visible: false }), false);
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
  assert.match(pt, /const openHistory = \(\) => \{\s*if \(scrollOpen\) \{ closeScroll\(\); return; \}[\s\S]*?openScroll\(session, pane, instance\);/, "the History button toggles");
  assert.match(pt, /onHistory=\{openHistory\} historyOpen=\{scrollOpen\}/);
});

test("the live window is untouched: no gesture, selection or pointer rule on the live area, only the overlay carries them; the overlay has no gesture exit", () => {
  const css = read("app.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/(?:^|\n)([^{}\n@][^{}]*){([^}]*)}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  for (const r of rules.filter((x) => /touch-action|overscroll-behavior/.test(x.body))) assert.ok(/(?:^|[ ,])\.scroll-|^\.sidebar-handle|handle/.test(r.sel) || r.sel.includes("scroll-"), `touch-action/overscroll outside the overlay: ${r.sel}`);
  const area = rules.find((r) => r.sel === ".term-area");
  assert.ok(area !== undefined);
  assert.doesNotMatch(area.body, /touch-action|overscroll|user-select|pointer-events|overflow|cursor/);
  const tsx = read("ScrollHistory.tsx");
  assert.doesNotMatch(tsx, /["']wheel["']/, "no wheel handler in the overlay: scrolling never leaves");
  assert.match(tsx, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*cur\.current\.onClose\(\)/, "a closing key is swallowed");
  assert.doesNotMatch(tsx, /onClose\(\)[^;]*(?:atBottom|bottom\(\))|touchCloses|wheelCloses|exitAllowed/);
});
