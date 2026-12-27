import { test } from "node:test";
import assert from "node:assert/strict";
import { FOCUS_CALL_MS, IN_USE_MS, watchUse } from "./devuse.ts";

const rig = (hidden = false) => {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden });
  let now = 1000;
  const use = watchUse(win, doc, () => now);
  return { win, doc, use, at: (t: number) => { now = t; }, later: () => { now += IN_USE_MS + 1; } };
};

test("[lc120] devuse: a page just opened is in use, for 5 s", () => {
  const r = rig();
  assert.equal(IN_USE_MS, 5000);
  assert.equal(r.use.inUse(), true);
  r.at(6000);
  assert.equal(r.use.inUse(), true, "5 s still counts");
  r.at(6001);
  assert.equal(r.use.inUse(), false);
});

test("[lc120] devuse: the pointer's release, keydown, wheel and becoming visible count and are told; mouse movement does not", () => {
  const r = rig();
  let told = 0;
  r.use.onUse(() => { told++; });
  for (const [target, type] of [[r.win, "pointerup"], [r.win, "pointercancel"], [r.win, "keydown"], [r.win, "wheel"], [r.doc, "visibilitychange"]] as const) {
    r.later();
    const before = told;
    target.dispatchEvent(new Event(type));
    assert.equal(r.use.inUse(), true, type);
    assert.equal(told, before + 1, type);
  }
  r.later();
  for (const type of ["pointermove", "mousemove", "scroll", "blur"]) r.win.dispatchEvent(new Event(type));
  assert.equal(r.use.inUse(), false);
  assert.equal(told, 5);
});

test("[lc120] devuse: a press is use but tells nobody until it is released: nothing may move what is being pressed", () => {
  const r = rig();
  let told = 0;
  r.use.onUse(() => { told++; });
  for (const release of ["pointerup", "pointercancel"]) {
    r.later();
    const before = told;
    r.win.dispatchEvent(new Event("pointerdown"));
    assert.equal(r.use.inUse(), true);
    assert.equal(told, before);
    r.win.dispatchEvent(new Event(release));
    assert.equal(told, before + 1, release);
  }
});

test("[lc120] devuse: the window's focus tells after a short delay, and not while a pointer is down", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = rig();
  let told = 0;
  r.use.onUse(() => { told++; });
  r.later();
  r.win.dispatchEvent(new Event("focus"));
  assert.equal(r.use.inUse(), true);
  assert.equal(told, 0, "the press that brought the focus may still come");
  t.mock.timers.tick(FOCUS_CALL_MS);
  assert.equal(told, 1);
  // a click on a background window
  r.win.dispatchEvent(new Event("focus"));
  r.win.dispatchEvent(new Event("pointerdown"));
  t.mock.timers.tick(FOCUS_CALL_MS);
  assert.equal(told, 1, "not while the button is held");
  r.win.dispatchEvent(new Event("pointerup"));
  assert.equal(told, 2);
  // a release that never arrives blocks nothing for good
  r.win.dispatchEvent(new Event("pointerdown"));
  r.later();
  r.win.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(FOCUS_CALL_MS);
  assert.equal(told, 3);
  // hidden again before the delay ran out: no use
  r.win.dispatchEvent(new Event("focus"));
  r.doc.hidden = true;
  t.mock.timers.tick(FOCUS_CALL_MS);
  assert.equal(told, 3);
});

test("[lc120] devuse: a hidden page is not in use, and hiding it is no use", () => {
  const r = rig(true);
  let told = 0;
  r.use.onUse(() => { told++; });
  r.win.dispatchEvent(new Event("pointerdown"));
  r.win.dispatchEvent(new Event("pointerup"));
  r.doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(r.use.inUse(), false);
  assert.equal(told, 0);
});

test("[lc120] devuse: a focus that only passes through the window (an element's) is no use", () => {
  const r = rig();
  r.later();
  const ev = new Event("focus");
  Object.defineProperty(ev, "target", { value: {} });
  r.win.dispatchEvent(ev);
  assert.equal(r.use.inUse(), false);
});

test("[lc120] devuse: unsubscribing and stop() remove the listeners", () => {
  const r = rig();
  let told = 0;
  const off = r.use.onUse(() => { told++; });
  off();
  r.win.dispatchEvent(new Event("keydown"));
  assert.equal(told, 0);
  r.later();
  r.use.stop();
  r.win.dispatchEvent(new Event("keydown"));
  r.doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(r.use.inUse(), false);
});
