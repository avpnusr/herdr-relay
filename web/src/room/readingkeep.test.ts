// [lc74 fx2] The reader's place in the Activity tab (newest first) and after "Show less": the real code on a fake scroller, with `preact/hooks` replaced by two tiny ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { ReadPos } from "./useReadingPosition.ts";
import type { Card } from "./roomview.ts";

const g = globalThis as unknown as { refs: { current: unknown }[]; at: number; effects: (() => void)[] };
const HOOKS = "data:text/javascript,export const useRef=(v)=>globalThis.refs[globalThis.at++]??={current:v};export const useState=(v)=>[v,()=>{}];export const useLayoutEffect=(f)=>{globalThis.effects.push(f)};export const useEffect=()=>{};";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /ActivityTab\.tsx|useReadingPosition\.ts|useLatest\.ts/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { ActivityTab } = await import("./ActivityTab.tsx");
const { drawerPlace, keepPlace, savePlace, useReadingPosition } = await import("./useReadingPosition.ts");

/** A scroller whose rows are [key, top, height] in content coordinates. */
function scroller(rows: [string, number, number][], scrollTop: number) {
  const el = {
    rows, scrollTop, clientHeight: 500, scrollHeight: 2000,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => el.rows.map(([key, top, height]) => ({ dataset: { row: key }, classList: { contains: () => false }, getBoundingClientRect: () => ({ top: top - el.scrollTop, bottom: top + height - el.scrollTop }) })),
  };
  return el;
}
const card: Card = { paneId: "p1", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "frontend", state: "idle", label: "Ada", cs: { variant: "idle", line: "available", bucket: "idle" } };
const entries: ThreadEntry[] = [{ k: "assistant", at: 1000, text: "a" }];

/** Mounts the tab, then renders it again with a row inserted above the two that were there. */
function insertAbove(scrollTop: number) {
  g.refs = [];
  const el = scroller([["a", 0, 100], ["b", 100, 100], ["c", 200, 1800]], scrollTop);
  const draw = () => { g.at = 0; g.effects = []; ActivityTab({ card, session: "s", cards: [card], now: 5000, entries }); };
  draw(); // mount: no root yet
  g.effects.forEach((f) => f());
  g.refs[0]!.current = { closest: () => el };
  draw(); // the old list is measured while rendering
  el.rows = [["new", 0, 80], ...el.rows.map(([k, top, h]): [string, number, number] => [k, top + 80, h])];
  g.effects.forEach((f) => f());
  return el;
}

test("Activity: a scrolled reader keeps the first visible row; at the top the newest shows; never to the bottom", () => {
  assert.equal(insertAbove(130).scrollTop, 210);
  assert.equal(insertAbove(0).scrollTop, 0);
  assert.equal(insertAbove(1450).scrollTop, 1530, "within the stick distance of the bottom: still the same row");
});

test("hold: collapsing pins the row at the top of the view or lower, never above it", () => {
  const el = scroller([["long", 0, 1500]], 900);
  const pos: ReadPos = { stuck: false };
  const from = { closest: () => ({ dataset: { row: "long" } }) } as unknown as Element;
  g.refs = [];
  g.at = 0;
  g.effects = [];
  const r = useReadingPosition({ current: { closest: () => el } as unknown as HTMLElement }, [], pos, true, "");
  r.hold(from);
  assert.equal(pos.anchor!.offset, -900, "opening keeps the place");
  r.hold(from, true);
  assert.equal(pos.anchor!.offset, 0);
});

test("Activity: switching tabs and coming back keeps the reader's row in the new body [lc76 18.4]", () => {
  g.refs = [];
  const pos: ReadPos = { stuck: false };
  const mount = (el: ReturnType<typeof scroller>) => {
    g.at = 0; g.effects = [];
    ActivityTab({ card, session: "s", cards: [card], now: 5000, entries, position: pos });
    g.refs[0]!.current = { closest: () => el };
    g.effects.forEach((f) => f());
  };
  const old = scroller([["a", 0, 100], ["b", 100, 100], ["c", 200, 1800]], 130);
  mount(old);
  keepPlace(old as unknown as HTMLElement, pos); // what AgentDrawer does when leaving the Activity tab
  const fresh = scroller([["new", 0, 80], ["a", 80, 100], ["b", 180, 100], ["c", 280, 1720]], 0);
  mount(fresh); // the keyed .r-body is a new element after the tab switch
  assert.equal(fresh.scrollTop, 210, "row b stays at the same offset below the view top");
});

// [lc74 fx8] acc P1-2: the browser clamps scrollTop when the list shrinks; that scroll event arrives after the foot has already shrunk the body.
test("onScroll: the event of a layout change does not stop following; the reader's own scroll does", () => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} disconnect() {} };
  let onScroll = (): void => {};
  const el = Object.assign(scroller([["a", 0, 2000]], 1500), { addEventListener: (_: string, f: () => void) => { onScroll = f; }, removeEventListener: () => {} });
  const pos: ReadPos = { stuck: true };
  g.refs = [];
  g.at = 0;
  g.effects = [];
  useReadingPosition({ current: { closest: () => el } as unknown as HTMLElement }, [], pos, true, "");
  g.effects.forEach((f) => f());
  Object.assign(el, { clientHeight: 200, scrollHeight: 1980, scrollTop: 1498 }); // 282 px from the end
  onScroll();
  assert.equal(pos.stuck, true, "still following: the ResizeObserver restores the bottom");
  Object.assign(el, { scrollTop: 100 }); // the same box: the reader
  onScroll();
  assert.equal(pos.stuck, false);
});

test("reopen [lc76-fx7]: a kept row that is gone from the loaded page opens at the latest; a row that is there is restored", () => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} disconnect() {} };
  const open = (key: string) => {
    const el = Object.assign(scroller([["a", 0, 100], ["b", 100, 1900]], 0), { addEventListener: () => {}, removeEventListener: () => {} });
    const pos: ReadPos = { stuck: false, anchor: { key, offset: -30, scrollTop: 900 } };
    g.refs = [];
    g.at = 0;
    g.effects = [];
    useReadingPosition({ current: { closest: () => el } as unknown as HTMLElement }, [], pos, true, "");
    g.effects.forEach((f) => f());
    return [el.scrollTop, pos.stuck];
  };
  assert.deepEqual(open("gone"), [1500, true], "not the old scrollTop: that is an arbitrary message now");
  assert.deepEqual(open("b"), [130, false]);
});

test("Activity [lc76-fx7]: reopened before the thread is there, neither the load nor a close overwrites the kept place", () => {
  g.refs = [];
  const place = drawerPlace("s", "fx7");
  place.tab = "activity";
  place.activity.anchor = { key: "b", offset: -30, scrollTop: 130 };
  const el = scroller([["x", 0, 2000]], 0); // the list without the conversation's events
  const draw = (more: { entries?: ThreadEntry[] }) => {
    g.at = 0; g.effects = [];
    ActivityTab({ card, session: "s", cards: [card], now: 5000, position: place.activity, ...more });
    g.refs[0]!.current = { closest: () => el };
    g.effects.forEach((f) => f());
  };
  draw({});
  draw({}); // a clock tick while loading
  savePlace(el as unknown as HTMLElement, place); // closed while loading
  assert.equal(place.activity.anchor?.key, "b");
  el.rows = [["x", 0, 100], ["b", 100, 1900]];
  draw({ entries }); // the thread arrives: the page still showed the loading list
  assert.equal(el.scrollTop, 130);
  assert.equal(place.activity.anchor?.key, "b");
});
