// lc67 FX4 S1: bindInside, the pure half of useInside: "the pointer or the focus is inside an element", with a fake element.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REST_MS, bindInside } from "./inside.ts";

class Fake extends EventTarget {
  kids = new Set<unknown>();
  contains = (o: unknown): boolean => this.kids.has(o);
  fire(type: string, related?: unknown): void { const e = new Event(type); Object.defineProperty(e, "relatedTarget", { value: related ?? null }); this.dispatchEvent(e); }
}
const setup = () => { const el = new Fake(); const log: boolean[] = []; const off = bindInside(el, (v) => log.push(v)); return { el, log, off }; };

test("bindInside: the pointer entering and leaving", () => {
  const { el, log } = setup();
  el.fire("pointerenter"); el.fire("pointerleave");
  assert.deepEqual(log, [true, false]);
});
test("bindInside: focus is inside until it leaves for outside; focus moving between two children stays inside", () => {
  const { el, log } = setup();
  const kid = {}; el.kids.add(kid);
  el.fire("focusin"); el.fire("focusout", kid);
  assert.deepEqual(log, [true], "relatedTarget is inside: no change");
  el.fire("focusout", {}); el.fire("focusin"); el.fire("focusout");
  assert.deepEqual(log, [true, false, true, false]);
});
test("bindInside: inside = pointer OR focus: leaving with the pointer while the focus stays does not release", () => {
  const { el, log } = setup();
  el.fire("pointerenter"); el.fire("focusin"); el.fire("pointerleave");
  assert.deepEqual(log, [true, true, true]);
  el.fire("focusout");
  assert.equal(log.at(-1), false);
});
test("bindInside: unbinding while the pointer is inside RELEASES it (the element went away: no pointerleave will come) and removes the listeners [FX4 S1]", () => {
  const { el, log, off } = setup();
  el.fire("pointerenter");
  off();
  assert.deepEqual(log, [true, false]);
  el.fire("pointerenter"); el.fire("focusin");
  assert.deepEqual(log, [true, false], "nothing is heard after the unbind");
});

test("bindInside: a pointer or focus that rests releases the hold, the next movement or key takes it again (a wall screen must not wait for a mouse) [lc77]", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { el, log, off } = setup();
    el.fire("pointerenter"); el.fire("focusin");
    mock.timers.tick(REST_MS - 1); el.fire("pointermove");
    mock.timers.tick(REST_MS - 1);
    assert.equal(log.at(-1), true, "a movement starts the rest time again");
    mock.timers.tick(1);
    assert.equal(log.at(-1), false, "resting: nothing is held");
    for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) {
      el.fire(type);
      assert.equal(log.at(-1), true, `${type} holds again`);
      mock.timers.tick(REST_MS);
      assert.equal(log.at(-1), false);
    }
    off();
    const n = log.length;
    el.fire("pointermove"); mock.timers.tick(REST_MS);
    assert.equal(log.length, n, "no timer and no listener after the unbind");
  } finally { mock.timers.reset(); }
});

const hook = readFileSync(new URL("useInside.ts", import.meta.url), "utf8");
const panel = readFileSync(new URL("CollabPanel.tsx", import.meta.url), "utf8");
test("useInside(active): binds when the element EXISTS (active), re-binds when it appears, is false while inactive; the panel says active = it has rows [FX4 S1]", () => {
  assert.match(hook, /export function useInside<T extends HTMLElement>\(active: boolean\)/);
  assert.match(hook, /if \(!active \|\| el === null\) return;\s*return bindInside\(el, setInside\);\s*\}, \[active\]\);/);
  assert.match(hook, /return \[ref, active && inside\];/);
  assert.match(panel, /useInside<HTMLElement>\(full\.total > 0\)/);
});
