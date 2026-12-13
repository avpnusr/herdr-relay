// Pure decisions of the main area (mainstate.ts): which panes render, as what, which stay live. The components only apply them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { swallowOpenRepeat } from "./composer.ts";
import {
  applyGoLive, controlledElsewhere, effectiveFocus, extraKeyTarget, nextPhonePane, planMain, repin, reduceControl, replyKeyAllowed, replyTarget, shouldRelease, touch, zoomKeyAllowed, type PlanItem,
} from "./mainstate.ts";
import { paneKey } from "./panes.ts";
import type { TabLayout, TabNode } from "../../src/shared/protocol.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `w1:p${i + 1}`);
const quad: TabLayout = { width: 100, height: 40, focusedPane: "w1:p2", panes: [
  { paneId: "w1:p1", x: 0, y: 0, w: 50, h: 20 }, { paneId: "w1:p2", x: 50, y: 0, w: 50, h: 20 },
  { paneId: "w1:p3", x: 0, y: 20, w: 50, h: 20 }, { paneId: "w1:p4", x: 50, y: 20, w: 50, h: 20 },
] };
const tab = (n: number, layout?: TabLayout): TabNode => ({ tabId: "w1:t1", label: "t", paneIds: ids(n), ...(layout ? { layout } : {}) });
const plan = (over: Partial<Parameters<typeof planMain>[0]> = {}) => planMain({ session: "s", tab: tab(4, quad), narrow: false, recent: [], cap: 4, ...over });
const by = (items: PlanItem[], id: string) => items.find((i) => i.paneId === id);

test("zoom keeps the same key as the grid cell", () => {
  const grid = plan();
  const zoom = plan({ zoom: "w1:p3" });
  assert.equal(by(grid.items, "w1:p3")?.key, paneKey("s", "w1:p3"));
  assert.equal(by(zoom.items, "w1:p3")?.key, by(grid.items, "w1:p3")?.key); // same key = same component instance = same xterm, sid and lease
  assert.equal(by(zoom.items, "w1:p3")?.variant, "zoom");
  assert.equal(by(grid.items, "w1:p3")?.variant, "cell");
  assert.deepEqual(by(zoom.items, "w1:p3")?.rect, { left: 0, top: 0, width: 100, height: 100 });
});

test("zoom lists only the zoomed pane (the others' streams close)", () => {
  const zoom = plan({ zoom: "w1:p3" });
  assert.deepEqual(zoom.items.map((i) => i.paneId), ["w1:p3"]);
  assert.deepEqual(zoom.live, ["w1:p3"]);
  assert.equal(zoom.zoomed, "w1:p3");
});

test("zoom keeps a controlled pane of the same tab alive, hidden, so its stream and lease survive", () => {
  const zoom = plan({ zoom: "w1:p3", controlled: "w1:p1" });
  assert.deepEqual(zoom.items.map((i) => [i.paneId, i.hidden]), [["w1:p3", false], ["w1:p1", true]]);
  assert.deepEqual(zoom.live, ["w1:p3", "w1:p1"]);
  // zooming the controlled pane itself adds nothing
  assert.deepEqual(plan({ zoom: "w1:p1", controlled: "w1:p1" }).items.map((i) => i.paneId), ["w1:p1"]);
  // a controlled pane that is not in this tab is not kept
  assert.deepEqual(plan({ zoom: "w1:p3", controlled: "w9:p9" }).items.map((i) => i.paneId), ["w1:p3"]);
});

test("a 5-pane tab has 4 live and 1 placeholder; the focused pane is live first only the first time", () => {
  const p = planMain({ session: "s", tab: tab(5, { ...quad, panes: [] }), narrow: false, recent: [], cap: 4 }); // inconsistent layout -> even grid
  assert.equal(p.items.length, 5);
  assert.equal(p.items.filter((i) => i.kind === "live").length, 4);
  assert.equal(p.items.filter((i) => i.kind === "placeholder").length, 1);
  const focusedFifth = planMain({ session: "s", tab: tab(5, { width: 10, height: 10, focusedPane: "w1:p5", panes: [] }), narrow: false, recent: [], cap: 4 });
  assert.equal(by(focusedFifth.items, "w1:p5")?.kind, "live");
  assert.equal(by(focusedFifth.items, "w1:p4")?.kind, "placeholder");
  // later (something remembered): a different herdr focus does not reshuffle
  const later = planMain({ session: "s", tab: tab(5, { width: 10, height: 10, focusedPane: "w1:p4", panes: [] }), narrow: false, recent: focusedFifth.live, cap: 4 });
  assert.deepEqual([...later.live].sort(), [...focusedFifth.live].sort());
});

test("a pane that left the tree is dropped without an error", () => {
  const p = planMain({ session: "s", tab: tab(3), narrow: false, zoom: "w1:p9", recent: ["w1:p9", "w1:p1"], controlled: "w1:p9", cap: 4 });
  assert.equal(p.zoomed, undefined); // zoom of a vanished pane falls back to the grid
  assert.deepEqual(p.items.map((i) => i.paneId), ["w1:p1", "w1:p2", "w1:p3"]);
  assert.equal(p.items.some((i) => i.paneId === "w1:p9"), false);
  assert.equal(planMain({ session: "s", tab: tab(0), narrow: false, recent: [], cap: 4 }).items.length, 0);
});

test("a single-pane tab renders that pane big (single, 100%), also when a zoom is asked", () => {
  const p = planMain({ session: "s", tab: tab(1), narrow: false, recent: [], cap: 4 });
  assert.deepEqual(p.items.map((i) => [i.paneId, i.variant, i.rect.width, i.rect.height]), [["w1:p1", "single", 100, 100]]);
  assert.equal(planMain({ session: "s", tab: tab(1), narrow: false, zoom: "w1:p1", recent: [], cap: 4 }).zoomed, undefined);
});

test("narrow width shows one pane with a switcher (herdr's focused pane first, the chosen one afterwards)", () => {
  const n = plan({ narrow: true });
  assert.deepEqual(n.items.map((i) => [i.paneId, i.variant]), [["w1:p2", "single"]]);
  assert.deepEqual(n.switcher, ids(4));
  assert.deepEqual(plan({ narrow: true, phonePane: "w1:p4" }).items.map((i) => i.paneId), ["w1:p4"]);
  assert.deepEqual(plan({ narrow: true, zoom: "w1:p3" }).items.map((i) => i.paneId), ["w1:p3"]);
  assert.deepEqual(plan({ narrow: true, phonePane: "w1:p9" }).items.map((i) => i.paneId), ["w1:p2"]); // a vanished choice falls back
  assert.deepEqual(planMain({ session: "s", tab: tab(1), narrow: true, recent: [], cap: 4 }).switcher, []); // nothing to switch
  assert.deepEqual(plan({ narrow: true, phonePane: "w1:p4", controlled: "w1:p1" }).items.map((i) => [i.paneId, i.hidden]), [["w1:p4", false], ["w1:p1", true]]);
});

test("taking control of a second pane releases the first", () => {
  let cur: string | undefined = reduceControl(undefined, "w1:p1", true); // p1 controlled
  assert.equal(cur, "w1:p1");
  assert.equal(controlledElsewhere(cur, "w1:p1"), false);
  cur = reduceControl(cur, "w1:p2", true); // p2 takes control
  assert.equal(cur, "w1:p2");
  assert.equal(controlledElsewhere(cur, "w1:p1"), true); // p1 now sees "elsewhere"
  assert.equal(shouldRelease("control", controlledElsewhere(cur, "w1:p1")), true); // and releases
  assert.equal(shouldRelease("observe", true), false);
  assert.equal(shouldRelease("control", false), false);
  cur = reduceControl(cur, "w1:p1", false); // p1's late "no longer controlled" must not clear p2
  assert.equal(cur, "w1:p2");
  assert.equal(reduceControl(cur, "w1:p2", false), undefined);
});

test("touch moves a pane to the end (most recently focused last)", () => {
  assert.deepEqual(touch(["a", "b", "c"], "a"), ["b", "c", "a"]);
  assert.deepEqual(touch([], "a"), ["a"]);
});

test("applyGoLive swaps the least recently focused pane, never the controlled one", () => {
  const live = ["w1:p1", "w1:p2", "w1:p3", "w1:p4"];
  const r = applyGoLive(live, ["w1:p1", "w1:p2", "w1:p3", "w1:p4"], "w1:p5", "w1:p1");
  assert.deepEqual(r?.live, ["w1:p1", "w1:p5", "w1:p3", "w1:p4"]); // p1 is the oldest but controlled: p2 goes
  assert.equal(r?.recent.at(-1), "w1:p5"); // the new pane is the most recent
  assert.equal(applyGoLive(["w1:p1"], ["w1:p1"], "w1:p2", "w1:p1"), undefined); // every live pane is controlled
});

test("z is ignored when focus is inside an xterm (and in inputs, with modifiers)", () => {
  const el = (over: Record<string, unknown> = {}, insideXterm = false) => ({ tagName: "DIV", isContentEditable: false, closest: (sel: string) => (insideXterm && sel.includes(".xterm") ? {} : null), ...over });
  const key = (target: unknown, over: Record<string, unknown> = {}) => ({ key: "z", ctrlKey: false, metaKey: false, altKey: false, target: target as never, ...over });
  assert.equal(zoomKeyAllowed(key(el())), true);
  assert.equal(zoomKeyAllowed(key(null)), true);
  assert.equal(zoomKeyAllowed(key(el({}, true))), false); // a controlled xterm receives the key
  assert.equal(zoomKeyAllowed(key(el({ tagName: "INPUT" }))), false);
  assert.equal(zoomKeyAllowed(key(el({ tagName: "TEXTAREA" }))), false);
  assert.equal(zoomKeyAllowed(key(el({ isContentEditable: true }))), false);
  assert.equal(zoomKeyAllowed(key(el(), { key: "x" })), false);
  assert.equal(zoomKeyAllowed(key(el(), { ctrlKey: true })), false);
  assert.equal(zoomKeyAllowed(key(el(), { metaKey: true })), false);
  assert.equal(zoomKeyAllowed(key(el(), { altKey: true })), false);
});

test("zoom or phone with a hidden controlled pane gives no extra-key target", () => {
  const zoom = plan({ zoom: "w1:p3", controlled: "w1:p1" });
  assert.equal(by(zoom.items, "w1:p1")?.hidden, true);
  assert.equal(extraKeyTarget(zoom, "w1:p1"), undefined); // the user sees p3 read-only: Esc/Tab/Ctrl must not reach p1
  const phone = plan({ narrow: true, phonePane: "w1:p4", controlled: "w1:p1" });
  assert.equal(extraKeyTarget(phone, "w1:p1"), undefined);
  // controlled and on screen: the target; nothing controlled: none
  assert.equal(extraKeyTarget(plan({ zoom: "w1:p1", controlled: "w1:p1" }), "w1:p1"), "w1:p1");
  assert.equal(extraKeyTarget(plan({ controlled: "w1:p2" }), "w1:p2"), "w1:p2");
  assert.equal(extraKeyTarget(plan(), undefined), undefined);
});

test("z is ignored inside a hidden cell", () => {
  const target = { tagName: "DIV", isContentEditable: false, closest: (sel: string) => (sel.includes(".cell.hidden") ? {} : null) };
  assert.equal(zoomKeyAllowed({ key: "z", ctrlKey: false, metaKey: false, altKey: false, target }), false);
});

test("a tree push with another focusedPane on narrow keeps the pane shown (the first choice is pinned)", () => {
  const first = plan({ narrow: true }); // herdr focuses p2: that seeds the first choice
  const shown = first.items[0].paneId;
  assert.equal(shown, "w1:p2");
  const pinned = repin(undefined, ids(4), shown);
  assert.equal(pinned, "w1:p2");
  assert.equal(repin(pinned, ids(4), "w1:p4"), "w1:p2"); // later candidates never replace it
  const moved = planMain({ session: "s", tab: tab(4, { ...quad, focusedPane: "w1:p4" }), narrow: true, phonePane: pinned, recent: [], cap: 4 }); // someone focused p4 in the TUI
  assert.deepEqual(moved.items.map((i) => i.paneId), ["w1:p2"]);
  // a controlled pane is therefore never hidden by a TUI focus change
  const ctl = planMain({ session: "s", tab: tab(4, { ...quad, focusedPane: "w1:p4" }), narrow: true, phonePane: pinned, controlled: "w1:p2", recent: [], cap: 4 });
  assert.equal(ctl.items.find((i) => i.paneId === "w1:p2")?.hidden, false);
});

test("a tree push with another focusedPane on desktop keeps the focused pane (herdr's focus only seeds the first choice)", () => {
  const seed = effectiveFocus({ shown: ["w1:p1", "w1:p2", "w1:p3"], herdrFocused: "w1:p2" });
  assert.equal(seed, "w1:p2");
  const pinned = repin(undefined, ["w1:p1", "w1:p2", "w1:p3"], seed);
  assert.equal(effectiveFocus({ focused: pinned, shown: ["w1:p1", "w1:p2", "w1:p3"], herdrFocused: "w1:p3" }), "w1:p2"); // the TUI focused p3 later
  assert.equal(effectiveFocus({ focused: "w1:p9", shown: ["w1:p1"], herdrFocused: "w1:p1" }), "w1:p1"); // a pinned pane that left falls back
  assert.equal(effectiveFocus({ zoom: "w1:p3", shown: ["w1:p3"], herdrFocused: "w1:p1" }), "w1:p3");
  assert.equal(effectiveFocus({ shown: [] }), undefined);
});

test("narrow + pinned p2 + zoom route p3 shows p3 (the route is the user's explicit choice and overrides the pin)", () => {
  const ids4 = ids(4);
  assert.equal(nextPhonePane({ phonePane: "w1:p2", routePane: "w1:p3", routeChanged: true, paneIds: ids4, seed: "w1:p1" }), "w1:p3");
  // without a route change the pin (or a chip tap) stays, even though the URL still names p3
  assert.equal(nextPhonePane({ phonePane: "w1:p4", routePane: "w1:p3", routeChanged: false, paneIds: ids4, seed: "w1:p1" }), "w1:p4");
  const shown = planMain({ session: "s", tab: tab(4, quad), narrow: true, zoom: "w1:p3", phonePane: nextPhonePane({ phonePane: "w1:p2", routePane: "w1:p3", routeChanged: true, paneIds: ids4, seed: "w1:p1" }), recent: [], cap: 4 });
  assert.deepEqual(shown.items.map((i) => i.paneId), ["w1:p3"]);
  // a route pane that is not in the tab is ignored
  assert.equal(nextPhonePane({ phonePane: "w1:p2", routePane: "w1:p9", routeChanged: true, paneIds: ids4, seed: "w1:p1" }), "w1:p2");
});

test("a pinned pane that closes is replaced by the next shown pane; a tab change re-pins", () => {
  const ids4 = ids(4);
  assert.equal(nextPhonePane({ phonePane: "w1:p2", routePane: undefined, routeChanged: false, paneIds: ["w1:p1", "w1:p3"], seed: "w1:p1" }), "w1:p1"); // p2 closed
  assert.equal(nextPhonePane({ phonePane: undefined, routePane: undefined, routeChanged: false, paneIds: ids4, seed: "w1:p2" }), "w1:p2"); // first choice seeds
  // another tab: its panes do not contain the old pin, so the seed of that tab is taken
  assert.equal(nextPhonePane({ phonePane: "w1:p2", routePane: undefined, routeChanged: true, paneIds: ["w2:p1", "w2:p2"], seed: "w2:p1" }), "w2:p1");
  assert.equal(repin("w1:p2", ["w1:p1", "w1:p3"], "w1:p1"), "w1:p1"); // desktop focus pin that vanished
  assert.equal(repin("w1:p2", ["w1:p1", "w1:p2"], "w1:p1"), "w1:p2");
  assert.equal(repin(undefined, [], undefined), undefined);
});

// --- the reply shortcut (`r`) ---
/** A DOM-ish target: closest(sel) hits when ANY of the comma-separated selector parts is exactly one of `matches` (a real element matches each of its ancestors' selectors). */
const rel = (over: Record<string, unknown> = {}, ...matches: string[]) => ({ tagName: "DIV", isContentEditable: false, closest: (sel: string) => (sel.split(",").map((x) => x.trim()).some((x) => matches.includes(x)) ? {} : null), ...over });
const HELPER = "textarea.xterm-helper-textarea";
const CONTROL = '[data-testid="pane"][data-mode="control"]';
const PENDING = '[data-testid="pane"][data-pending="control"]';
const rkey = (target: unknown, over: Record<string, unknown> = {}) => ({ key: "r", ctrlKey: false, metaKey: false, altKey: false, target: target as never, ...over });

test("replyKeyAllowed: a plain r from outside a terminal or a text field; the same guard table as z", () => {
  assert.equal(replyKeyAllowed(rkey(rel())), true);
  assert.equal(replyKeyAllowed(rkey(null)), true);
  for (const bad of [{ key: "R" }, { key: "z" }, { key: "x" }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) assert.equal(replyKeyAllowed(rkey(rel(), bad)), false, JSON.stringify(bad));
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(replyKeyAllowed(rkey(rel({ tagName }))), false, tagName);
  assert.equal(replyKeyAllowed(rkey(rel({ isContentEditable: true }))), false);
  for (const hit of [".xterm", ".history-dialog", ".cell.hidden"]) assert.equal(replyKeyAllowed(rkey(rel({}, hit))), false, hit);
  assert.equal(zoomKeyAllowed(rkey(rel(), { key: "r" })), false, "z and r do not overlap");
  assert.equal(zoomKeyAllowed({ key: "z", ctrlKey: false, metaKey: false, altKey: false, target: rel() as never }), true, "zoomKeyAllowed is unchanged");
});

test("replyKeyAllowed: the terminal's helper textarea in a READ-ONLY (observe) pane is not a typing target (a click in the body focuses it); under control it still is", () => {
  const helper = (...extra: string[]) => rel({ tagName: "TEXTAREA" }, HELPER, ".xterm", ...extra);
  assert.equal(replyKeyAllowed(rkey(helper())), true, "observe pane: allowed");
  assert.equal(replyKeyAllowed(rkey(helper(CONTROL))), false, "control pane: the keystroke belongs to the terminal");
  assert.equal(replyKeyAllowed(rkey(helper(PENDING))), false, "a control request is pending (data-mode still observe): the first key after Take control belongs to the terminal");
  assert.equal(replyKeyAllowed(rkey(helper(".cell.hidden"))), false, "a hidden cell");
  assert.equal(replyKeyAllowed(rkey(helper(".history-dialog"))), false, "the History dialog's own terminal");
  for (const bad of [{ key: "R" }, { key: "x" }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) assert.equal(replyKeyAllowed(rkey(helper(), bad)), false, JSON.stringify(bad));
  assert.equal(replyKeyAllowed(rkey(rel({ tagName: "TEXTAREA" }))), false, "a real textarea elsewhere (the reply dialog's own)");
  assert.equal(replyKeyAllowed(rkey(rel({ tagName: "INPUT" }, ".xterm"))), false, "an INPUT is never the helper");
  assert.equal(replyKeyAllowed(rkey(rel({ tagName: "TEXTAREA" }, ".xterm"))), false, "a textarea inside .xterm that is not the helper");
  assert.equal(zoomKeyAllowed(rkey(helper(), { key: "z" })), false, "z is unchanged: the helper textarea is still refused");
});

test("replyTarget: the focused agent pane that is a live cell on screen; undefined for everything else", () => {
  const base = { focused: "w1:p2", statusOf: (p: string) => (p === "w1:p2" ? "idle" : undefined), live: ["w1:p1", "w1:p2"], composerOpen: false, dialogOpen: false };
  assert.equal(replyTarget(base), "w1:p2");
  assert.equal(replyTarget({ ...base, focused: undefined }), undefined, "no pane focused");
  assert.equal(replyTarget({ ...base, focused: "w1:p1" }), undefined, "a plain shell pane (no status): no Reply button");
  assert.equal(replyTarget({ ...base, live: ["w1:p1"] }), undefined, "not mounted as a live cell (hidden or a placeholder): the dialog would not mount");
  assert.equal(replyTarget({ ...base, composerOpen: true }), undefined);
  assert.equal(replyTarget({ ...base, dialogOpen: true }), undefined);
  assert.equal(replyTarget({ ...base, statusOf: () => "blocked" }), "w1:p2", "any status: the dialog itself says why a working or blocked agent is refused");
});

test("source: the r handler runs in the CAPTURE phase, preventDefault + stopPropagation only on a match, uses the focused pane's live cells, the composer slot and any .backdrop / History overlay; z stays a bubble listener", () => {
  const src = readFileSync(new URL("MainArea.tsx", import.meta.url), "utf8");
  const at = src.indexOf("const onReply = (e: KeyboardEvent) => {");
  assert.ok(at > 0);
  const tail = src.slice(at, src.indexOf('document.addEventListener("keydown", onZoom);', at));
  assert.ok(tail.indexOf("if (!replyKeyAllowed(keyOf(e))) return;") > 0, "a refused target returns before the event is touched");
  assert.ok(tail.indexOf("if (target === undefined) return;") < tail.indexOf("e.preventDefault()"), "no preventDefault before the target is known");
  assert.equal((tail.match(/preventDefault/g) ?? []).length, 1);
  assert.equal((tail.match(/stopPropagation/g) ?? []).length, 1, "xterm never also sees the r");
  assert.ok(tail.indexOf("e.preventDefault()") < tail.indexOf("e.stopPropagation()") && tail.indexOf("e.stopPropagation()") < tail.indexOf("openComposer("));
  assert.match(tail, /composerSlot\.get\(\) !== undefined/);
  assert.doesNotMatch(tail, /panelOpen: /, "no dead panelOpen argument: the open settings panel returned earlier");
  assert.match(tail, /if \(panelOpen\.get\(\)\) return;/);
  assert.ok(tail.indexOf("if (e.isComposing) return;") > 0 && tail.indexOf("if (e.isComposing) return;") < tail.indexOf("replyKeyAllowed("), "an IME composition is checked first");
  assert.match(tail, /document\.querySelector\("\.backdrop, \.scroll-overlay"\) !== null/, "an open dialog or the History overlay suppresses r");
  assert.match(tail, /openComposer\(z\.session, target\)/);
  assert.match(src, /document\.addEventListener\("keydown", onReply, true\);/, "capture phase");
  assert.match(src, /document\.addEventListener\("keydown", onZoom\);/, "z is still a plain bubble listener");
  assert.match(src, /document\.removeEventListener\("keydown", onReply, true\)/, "removed with the same phase");
  const zoomBody = src.slice(src.indexOf("const onZoom = (e: KeyboardEvent) => {"), at);
  assert.doesNotMatch(zoomBody, /stopPropagation/, "z does not stop the event");
  assert.match(src, /const liveShown = plan\.items\.filter\(\(i\) => i\.kind === "live" && !i\.hidden\)/);
  assert.doesNotMatch(src, /\sstyle=/);
});

test("source: the Reply button advertises the shortcut", () => {
  const src = readFileSync(new URL("PaneHeader.tsx", import.meta.url), "utf8");
  assert.match(src, /class=\{`reply-btn\$\{replyIsPrimary\(p\.status\) \? " primary" : ""\}`\} data-testid="pane-reply" title="Reply \(r\)" aria-keyshortcuts="r"/);
});

test("swallowOpenRepeat: a held r (repeat) with an EMPTY draft is swallowed; a fresh press, other keys, modifiers and a non-empty draft type normally", () => {
  const k = (over: Record<string, unknown> = {}) => ({ key: "r", repeat: true, ctrlKey: false, metaKey: false, altKey: false, ...over });
  assert.equal(swallowOpenRepeat(k(), ""), true);
  assert.equal(swallowOpenRepeat(k({ repeat: false }), ""), false, "a fresh press types");
  assert.equal(swallowOpenRepeat(k(), "a"), false, "something is typed already");
  for (const over of [{ key: "R" }, { key: "x" }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) assert.equal(swallowOpenRepeat(k(over), ""), false, JSON.stringify(over));
});

test("source: ReplyDialog swallows the open key's repeat through swallowOpenRepeat with the current draft", () => {
  const src = readFileSync(new URL("ReplyDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /if \(swallowOpenRepeat\(e, d\.text\)\) \{ e\.preventDefault\(\); return; \}/);
});

test("source: PaneTerminal exposes a pending control request as data-pending and every place that clears pendingControl keeps the attribute in sync", () => {
  const src = readFileSync(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /data-mode=\{mode\} data-pending=\{pending \? "control" : undefined\}/);
  assert.doesNotMatch(src.replace(/const setPending = [^\n]*\n/, ""), /(?:L|live\.current)\.pendingControl = /, "writes go through setPending (ref + state together)");
  assert.match(src, /setPendingState\(exposedPending\(\)\); \/\/ controlError/, "a failed control request clears the attribute");
  assert.ok((src.match(/setPendingState\(false\)/g) ?? []).length >= 3, "endControl sites (new stream, term.mode, reconnect) clear it");
});

test("source: data-pending exposes only the USER's control request, never the automatic fill ask (a fill cell would refuse `r` for as long as its lease is outstanding)", () => {
  const src = readFileSync(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /const exposedPending = \(\): boolean => live\.current\.pendingControl && !live\.current\.fillAsk;/);
  assert.match(src, /const setPending = \(v: boolean\): void => \{ live\.current\.pendingControl = v; setPendingState\(exposedPending\(\)\); \};/);
  assert.match(src, /setPendingState\(exposedPending\(\)\); \/\/ controlError/);
  const take = src.indexOf("const takeControl = ");
  const body = src.slice(take, take + 400);
  assert.ok(body.indexOf("live.current.fillAsk = false;") > 0 && body.indexOf("live.current.fillAsk = false;") < body.indexOf("setPending(true);"), "the user's take clears fillAsk BEFORE it exposes the pending state");
  const ask = src.indexOf("L.fillAsk = true;");
  assert.ok(ask > 0 && src.indexOf("setPending(true);", ask) > ask, "the fill ask sets fillAsk first, so its pending is not exposed");
});

// --- phone chrome [lc46 U2] ---
test("source: the main area carries has-switcher when the pane switcher shows; the extra keys render nothing without control", () => {
  const main = readFileSync(new URL("MainArea.tsx", import.meta.url), "utf8");
  assert.match(main, /class=\{`main-area\$\{plan\.switcher\.length > 0 \? " has-switcher" : ""\}`\} data-testid="main-area"/);
  assert.match(main, /enabled=\{keyTarget !== undefined\}/);
  const keys = readFileSync(new URL("ExtraKeys.tsx", import.meta.url), "utf8");
  assert.match(keys, /if \(!enabled\) return null;/);
  assert.doesNotMatch(keys, /disabled=\{!enabled\}/, "no disabled keys are left: the bar is not there while read-only");
});

test("source: the status bar keeps the connection text for assistive tech and shows a dot on a phone", () => {
  const bar = readFileSync(new URL("StatusBar.tsx", import.meta.url), "utf8");
  assert.match(bar, /<span role="status" class="sb-conn" data-conn=\{conn\}><span class="sb-dot" aria-hidden="true" \/><span class="sb-conn-text">\{conn === "up" \? "connected" : "disconnected"\}<\/span><\/span>/);
  const css = readFileSync(new URL("app.css", import.meta.url), "utf8");
  assert.match(css, /\.sb-dot\s*{[^}]*display:\s*none/, "desktop: text only");
  const phone = css.slice(css.indexOf("@media (max-width: 719px) {\n  .shell"));
  assert.match(phone, /\.sb-dot\s*{[^}]*display:\s*inline-block/);
  assert.match(phone, /\.sb-conn-text\s*{[^}]*clip-path:\s*inset\(50%\)/, "the text stays for screen readers");
  assert.match(phone, /\.has-switcher \.cell-head-single \.dot, \.has-switcher \.cell-head-single \.cell-title, \.has-switcher \.cell-head-single \.pill:not\(\.pill-control\)\s*{\s*display:\s*none/);
  assert.doesNotMatch(css.match(/\.sb-dot[^{]*{[^}]*}/g)?.join("") ?? "", /#[0-9a-fA-F]{3,8}\b|rgb\(/);
});
