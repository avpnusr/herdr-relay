// lc76-p0: the shared popover. The behaviour (popover.ts) is tested for real with fake timers; the component and popover.css are pinned as source text like the rest of the UI tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "../colortest.ts";
import { HOVER_MS, placePopover, popoverControl } from "./popover.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

/** A popover with a hand-driven clock: `run()` fires what is due. */
function rig() {
  let open = false;
  let timers: { id: number; fn: () => void; ms: number }[] = [];
  let n = 0;
  const log: string[] = [];
  const ctl = popoverControl({
    show: () => { open = true; log.push("show"); },
    hide: () => { open = false; log.push("hide"); },
    isOpen: () => open,
    later: (fn, ms) => { timers.push({ id: ++n, fn, ms }); return n; },
    cancel: (h) => { timers = timers.filter((t) => t.id !== h); },
  });
  return {
    ctl, log,
    open: () => open,
    /** The browser closed it itself (a press outside, another popover). */
    lightDismiss: () => { open = false; ctl.closed(); },
    pending: () => timers.map((t) => t.ms),
    run: () => { const due = timers; timers = []; for (const t of due) t.fn(); },
  };
}
const key = (k: string) => { const e = { key: k, prevented: false, stopped: false, preventDefault: () => { e.prevented = true; }, stopPropagation: () => { e.stopped = true; } }; return e; };

test("a click opens, a second click closes", () => {
  const r = rig();
  r.ctl.click();
  assert.equal(r.open(), true);
  r.ctl.click();
  assert.equal(r.open(), false);
});

test("keyboard focus opens; focus from a pointer does not (the click does that)", () => {
  const r = rig();
  r.ctl.focus(false);
  assert.equal(r.open(), false);
  r.ctl.focus(true);
  assert.equal(r.open(), true);
  r.ctl.click(); // Enter on the focused trigger keeps it
  assert.equal(r.open(), true);
  r.ctl.click();
  assert.equal(r.open(), false);
});

test("mouse hover opens after 200 ms and not before; touch and pen never hover", () => {
  assert.equal(HOVER_MS, 200);
  const r = rig();
  r.ctl.enter("touch");
  r.ctl.enter("pen");
  assert.deepEqual(r.pending(), []);
  r.ctl.enter("mouse");
  assert.equal(r.open(), false);
  assert.deepEqual(r.pending(), [200]);
  r.run();
  assert.equal(r.open(), true);
});

test("leaving before the delay opens nothing", () => {
  const r = rig();
  r.ctl.enter("mouse");
  r.ctl.leave("mouse");
  r.run();
  assert.equal(r.open(), false);
});

test("a hover popover closes after the pointer left, not while it came back; a clicked one stays", () => {
  const r = rig();
  r.ctl.enter("mouse");
  r.run();
  r.ctl.leave("mouse");
  r.ctl.enter("mouse"); // back over the gap to the panel
  r.run();
  assert.equal(r.open(), true);
  r.ctl.leave("mouse");
  r.run();
  assert.equal(r.open(), false);

  r.ctl.enter("mouse");
  r.run();
  r.ctl.click(); // the click on a hovered one keeps it open
  assert.equal(r.open(), true);
  r.ctl.leave("mouse");
  r.run();
  assert.equal(r.open(), true);
});

test("focus moving out closes it; focus inside, or a press on nothing focusable (null), does not", () => {
  const r = rig();
  r.ctl.click();
  r.ctl.blur(true);
  r.ctl.blur(null);
  assert.equal(r.open(), true);
  r.ctl.blur(false);
  assert.equal(r.open(), false);
});

test("Escape on an open popover closes only the popover: prevented and stopped, so the drawer does not see it", () => {
  const r = rig();
  r.ctl.click();
  const e = key("Escape");
  r.ctl.key(e);
  assert.equal(r.open(), false);
  assert.deepEqual([e.prevented, e.stopped], [true, true]);
});

test("Escape on a closed popover, and other keys, pass through", () => {
  const r = rig();
  const closed = key("Escape");
  r.ctl.key(closed);
  assert.deepEqual([closed.prevented, closed.stopped], [false, false]);
  r.ctl.click();
  const tab = key("Tab");
  r.ctl.key(tab);
  assert.deepEqual([tab.prevented, tab.stopped, r.open()], [false, false, true]);
});

test("after the browser closed it, the next click opens again (it is no longer pinned)", () => {
  const r = rig();
  r.ctl.click();
  r.lightDismiss();
  r.ctl.click();
  assert.equal(r.open(), true);
});

test("dispose drops a pending hover", () => {
  const r = rig();
  r.ctl.enter("mouse");
  r.ctl.dispose();
  assert.deepEqual(r.pending(), []);
});

const view = { width: 400, height: 800 };
const size = { width: 200, height: 100 };
const at = (left: number, top: number) => ({ left, top, bottom: top + 40, width: 40 });

test("placePopover: centred under the trigger", () => {
  assert.deepEqual(placePopover(at(180, 100), size, view), { x: 100, y: 148 });
});

test("placePopover: clamped at the left and right edges with a margin", () => {
  assert.equal(placePopover(at(0, 100), size, view).x, 8);
  assert.equal(placePopover(at(360, 100), size, view).x, 192);
});

test("placePopover: above when there is no room below; inside the view when neither side fits", () => {
  assert.equal(placePopover(at(180, 700), size, view).y, 592);
  assert.equal(placePopover(at(180, 60), { width: 200, height: 760 }, view).y, 32);
  assert.deepEqual(placePopover(at(180, 100), { width: 500, height: 900 }, view), { x: 8, y: 8 });
});

test("Popover.tsx: a native auto popover, the browser toggle cancelled, Escape taken in the capture phase, placement through CSS variables", () => {
  const tsx = read("Popover.tsx");
  assert.match(tsx, /popover="auto"/);
  assert.match(tsx, /popovertarget=\{id\}/);
  assert.match(tsx, /e\.preventDefault\(\); ctl\.click\(\)/);
  assert.match(tsx, /document\.addEventListener\("keydown", onKey, true\)/);
  assert.match(tsx, /document\.removeEventListener\("keydown", onKey, true\)/);
  assert.match(tsx, /contains\(to as Node\) \|\| \(to as Node\)\.contains\(wrap\.current\)/, "focus to an ancestor (a press on the panel text) does not close it");
  assert.match(tsx, /setProperty\("--pop-x"/);
  assert.match(tsx, /setProperty\("--pop-y"/);
  assert.doesNotMatch(tsx, /style=/, "no style attribute (CSP)");
});

test("popover.css: ui- selectors, tokens only, rem type, never a display on the panel (that would show a closed popover)", () => {
  const css = stripComments(read("popover.css"));
  const rules = [...css.matchAll(/(?<=^|[{}])\s*([^{}@]+?)\s*{([^}]*)}/g)];
  assert.ok(rules.length >= 3);
  for (const [, sel, body] of rules) {
    for (const s of sel.split(",")) assert.match(s.trim(), /^\.ui-pop/, s);
    if (/^\.ui-pop(?![\w-])/.test(sel.trim()) && !sel.includes(":popover-open")) assert.doesNotMatch(body, /(?:^|;)\s*display\s*:/, sel);
  }
  assert.deepEqual(colorLiterals(css), []);
  assert.doesNotMatch(css, /font-size\s*:[^;}]*\bpx\b|!important/);
  assert.match(css, /\.ui-pop\s*{[^}]*background:\s*var\(--surface\)/);
  assert.match(css, /\.ui-pop-btn\s*{[^}]*min-width:\s*max\(2\.75rem,\s*var\(--tap\)\);\s*min-height:\s*max\(2\.75rem,\s*var\(--tap\)\)/, "44px at every width: the logo triggers sit on cards");
});
