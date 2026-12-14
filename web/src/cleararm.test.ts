import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ARM_MS, createArm, type Timer } from "./cleararm.ts";

function rig() {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const timer: Timer = { set: (fn, ms) => { timers.set(next, { fn, ms }); return next++; }, clear: (id) => { timers.delete(id as number); } };
  const log: boolean[] = [];
  let fired = 0;
  const a = createArm(() => { fired++; }, (v) => log.push(v), timer);
  return { a, timers, log, fired: () => fired, fire: () => { for (const [k, t] of [...timers]) { timers.delete(k); t.fn(); } } };
}

test("the first tap arms (4 s timer) and does NOT fire", () => {
  const r = rig();
  r.a.tap();
  assert.equal(r.a.armed, true);
  assert.equal(r.fired(), 0);
  assert.equal(ARM_MS, 4000);
  assert.deepEqual([...r.timers.values()].map((t) => t.ms), [4000]);
});

test("the second tap fires exactly once and disarms; a third tap only arms again", () => {
  const r = rig();
  r.a.tap(); r.a.tap();
  assert.equal(r.fired(), 1);
  assert.equal(r.a.armed, false);
  assert.equal(r.timers.size, 0, "the timer is gone");
  r.a.tap();
  assert.equal(r.fired(), 1, "double fire is impossible: a tap right after a fire only arms");
  assert.equal(r.a.armed, true);
});

test("the timeout disarms without firing; the next tap arms again", () => {
  const r = rig();
  r.a.tap();
  r.fire();
  assert.equal(r.a.armed, false);
  assert.equal(r.fired(), 0);
  r.a.tap();
  assert.equal(r.fired(), 0);
  assert.equal(r.a.armed, true);
});

test("blur / route change / unmount (disarm) clear the timer and the state; disarming an idle button is a no-op", () => {
  const r = rig();
  r.a.disarm();
  assert.deepEqual(r.log, [], "no change event for an idle disarm");
  r.a.tap();
  r.a.disarm();
  assert.equal(r.a.armed, false);
  assert.equal(r.timers.size, 0);
  assert.deepEqual(r.log, [true, false]);
  r.a.tap();
  assert.equal(r.fired(), 0, "after a disarm the next tap only arms");
});

test("the real timer is used by default and disarm leaves nothing running", () => {
  let fired = 0;
  const a = createArm(() => { fired++; });
  a.tap();
  a.disarm();
  assert.equal(fired, 0);
});

const side = readFileSync(new URL("./Sidebar.tsx", import.meta.url), "utf8");
const view = readFileSync(new URL("./ActivityView.tsx", import.meta.url), "utf8");
test("the sidebar no longer has a clear button; the chip lives in the Activity header, only while there are events, and uses the arm", () => {
  assert.doesNotMatch(side, /activity-clear|clearActivity|cleararm/, "the owner moved it out of the sidebar");
  assert.match(view, /\{events\.length > 0 && <button type="button" class="chip activity-clear" data-testid="activity-clear"/);
  assert.match(view, /aria-label=\{clearText\} onClick=\{\(\) => arm\.current!\.tap\(\)\} onBlur=\{\(\) => arm\.current!\.disarm\(\)\}>\{clearText\}<\/button>/);
  assert.match(view, /const clearText = armed \? "tap again to clear all" : "clear all"/);
  assert.match(view, /createArm\(\(\) => \{ clearActivity\(\); \}, setArmed\)/);
  assert.match(view, /useEffect\(\(\) => \(\) => arm\.current\?\.disarm\(\), \[\]\)/, "unmount (leaving the view disarms)");
  assert.doesNotMatch(view, /confirm\(/);
  assert.doesNotMatch(view, /\sstyle=/);
});
