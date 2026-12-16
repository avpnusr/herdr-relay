import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { activityNewest, onActivityHead, onActivityReset } from "./activity.ts";
import { cursorsOnHead } from "./cursors.ts";
import { activityHooks, applyServerMsg, resetOnLogout, setTransport } from "./store.ts";

// [lc54] the feed screen is gone: only the head (the badge's input) and the logout reset are left here.
const head = (newest: unknown) => applyServerMsg({ t: "activity.head", newest } as never);

beforeEach(() => { resetOnLogout(); setTransport({ send: () => true }); });
afterEach(() => { resetOnLogout(); });

test("a head sets activityNewest; malformed heads (-1, 1.5, '3', 2**31, NaN, null, undefined) are ignored", () => {
  assert.equal(activityNewest.get(), undefined);
  head(9);
  assert.equal(activityNewest.get(), 9);
  for (const bad of [-1, 1.5, "3", 2 ** 31, NaN, null, undefined, Infinity]) { head(bad); assert.equal(activityNewest.get(), 9, String(bad)); }
  head(0);
  assert.equal(activityNewest.get(), 0, "0 = an empty log is valid");
});

test("head listeners run after every valid head and stop when unsubscribed; reset listeners run on logout", () => {
  let heads = 0;
  let resets = 0;
  const unhead = onActivityHead(() => { heads++; });
  const unreset = onActivityReset(() => { resets++; });
  head(1);
  head(-1); // malformed: no listener
  head(2);
  assert.equal(heads, 2);
  unhead();
  head(3);
  assert.equal(heads, 2);
  resetOnLogout();
  assert.equal(resets, 1);
  unreset();
  resetOnLogout();
  assert.equal(resets, 1);
});

test("resetOnLogout forgets the head", () => {
  head(9);
  resetOnLogout();
  assert.equal(activityNewest.get(), undefined);
});

test("GUARD: with activityHooks unset (a build without the module) a head is ignored without throwing", () => {
  const saved = activityHooks.head;
  activityHooks.head = undefined;
  try { head(5); } finally { activityHooks.head = saved; }
  assert.equal(activityNewest.get(), undefined);
});

test("a stray `activity` list answer (the client no longer asks for one) is ignored without throwing and changes nothing", () => {
  head(4);
  assert.doesNotThrow(() => applyServerMsg({ t: "activity", events: [], newest: 9 } as never));
  assert.equal(activityNewest.get(), 4);
});

test("after head 0 (a cleared log) the cursors fall to 0 so the badge clears (the restart rule)", () => {
  assert.deepEqual(cursorsOnHead({ badgeSeq: 5, feedSeq: 7 }, 0, true), { badgeSeq: 0, feedSeq: 0 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: 5, feedSeq: 7 }, 0, false), { badgeSeq: 0, feedSeq: 0 });
});
