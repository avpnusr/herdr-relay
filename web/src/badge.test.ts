import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { badgeFor } from "../../src/shared/activity.ts";
import { cursorsReady } from "./activity.ts";
import { clearBadgeQuiet, realBadgeEnv, startBadgeSync, type BadgeEnv } from "./badge.ts";
import { idbCursorStore, type CursorStore } from "./cursors.ts";
import { fakeIdb } from "./fakeidb.ts";
import { applyServerMsg, resetOnLogout, setTransport } from "./store.ts";

const head = (newest: number) => applyServerMsg({ t: "activity.head", newest });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };

interface Rig { env: BadgeEnv; store: CursorStore; vis: { v: boolean }; clears: number; listeners: Set<() => void>; fire(): void }
function rig(o: { clear?: () => Promise<void> | void; seed?: { badgeSeq?: number; feedSeq?: number }; idb?: boolean; store?: CursorStore } = {}): Rig {
  const store = o.store ?? idbCursorStore(o.idb ? (fakeIdb() as unknown as IDBFactory) : undefined);
  const vis = { v: true };
  const listeners = new Set<() => void>();
  const r: Rig = {
    store, vis, clears: 0, listeners,
    fire: () => { for (const fn of [...listeners]) fn(); },
    env: {
      store, visible: () => vis.v,
      listen: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      setBadge: () => {},
      clearBadge: () => { r.clears++; return o.clear?.(); },
    },
  };
  if (o.seed) { if (o.seed.badgeSeq !== undefined) void store.set("badgeSeq", o.seed.badgeSeq); if (o.seed.feedSeq !== undefined) void store.set("feedSeq", o.seed.feedSeq); }
  return r;
}
let stop: (() => void) | undefined;
beforeEach(() => { resetOnLogout(); setTransport({ send: () => true }); mock.timers.enable({ apis: ["setTimeout"] }); });
afterEach(() => { stop?.(); stop = undefined; mock.timers.reset(); resetOnLogout(); });
const start = async (r: Rig) => { stop = startBadgeSync(r.env); await flush(); };
const cursors = async (r: Rig) => ({ badgeSeq: await r.store.get("badgeSeq"), feedSeq: await r.store.get("feedSeq") });

test("the first head with NO cursors: both = newest, nothing is new, the icon is cleared (visible)", async () => {
  const r = rig();
  await start(r);
  head(9);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 9, feedSeq: 9 });
  assert.ok(r.clears >= 1);
});

test("a head while HIDDEN does not clear and does not move badgeSeq", async () => {
  const r = rig({ seed: { badgeSeq: 3, feedSeq: 3 } });
  r.vis.v = false;
  await start(r);
  head(7);
  await flush();
  assert.equal(r.clears, 0);
  assert.deepEqual(await cursors(r), { badgeSeq: 3, feedSeq: 3 });
});

test("becoming visible clears the icon and sets badgeSeq = newest; the feed cursor stays", async () => {
  const r = rig({ seed: { badgeSeq: 3, feedSeq: 3 } });
  r.vis.v = false;
  await start(r);
  head(7);
  await flush();
  r.vis.v = true;
  r.fire();
  await flush();
  assert.equal(r.clears, 1);
  assert.deepEqual(await cursors(r), { badgeSeq: 7, feedSeq: 3 });
});

test("[lc54] with NO view mounted (the feed screen is gone) a head while the app is visible still moves badgeSeq to newest and clears the icon; the feed cursor stays", async () => {
  const r = rig({ seed: { badgeSeq: 4, feedSeq: 4 } });
  await start(r);
  const before = r.clears;
  head(9);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 9, feedSeq: 4 });
  assert.ok(r.clears > before, "the icon was cleared by the head");
  head(12);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 12, feedSeq: 4 }, "and again on the next head");
});

test("push-then-head and head-then-push both end with badgeSeq === newest and the icon cleared after the head", async () => {
  // head-then-push: the head moved badgeSeq to 5 first, so the worker's badgeFor(5, 5) has nothing to show
  const a = rig({ seed: { badgeSeq: 4, feedSeq: 4 } });
  await start(a);
  head(5);
  await flush();
  assert.equal((await cursors(a)).badgeSeq, 5);
  assert.equal(badgeFor(5, (await cursors(a)).badgeSeq), undefined);
  stop?.(); resetOnLogout(); setTransport({ send: () => true });
  // push-then-head: the worker saw badgeSeq 4 and set the icon to 1; the head then clears it
  const b = rig({ seed: { badgeSeq: 4, feedSeq: 4 } });
  await start(b);
  assert.equal(badgeFor(5, (await cursors(b)).badgeSeq), 1);
  const before = b.clears;
  head(5);
  await flush();
  assert.equal((await cursors(b)).badgeSeq, 5);
  assert.ok(b.clears > before, "cleared after the head");
});

test("a clearBadge that throws or rejects never throws out of the head handler, the listeners or startBadgeSync", async () => {
  for (const clear of [() => { throw new Error("boom"); }, () => Promise.reject(new Error("boom"))]) {
    const r = rig({ clear });
    await start(r);
    head(2);
    r.fire();
    await flush();
    assert.ok(r.clears >= 1);
    stop?.(); stop = undefined; resetOnLogout(); setTransport({ send: () => true });
  }
});

test("no badge API at all is fine (the real env in node has no clearAppBadge / setAppBadge); a store that fails is swallowed", async () => {
  await assert.doesNotReject(async () => { await realBadgeEnv.clearBadge(); await realBadgeEnv.setBadge(1); });
  const r = rig();
  r.env.store = { get: () => Promise.reject(new Error("x")), set: () => Promise.reject(new Error("x")), clear: () => Promise.reject(new Error("x")) };
  await start(r);
  head(3);
  await flush();
});

test("the returned unlisten removes every listener: no more clears, no more cursor writes", async () => {
  const r = rig();
  await start(r);
  assert.equal(r.listeners.size, 1);
  stop!(); stop = undefined;
  assert.equal(r.listeners.size, 0);
  const clears = r.clears;
  head(9);
  r.fire();
  await flush();
  assert.equal(r.clears, clears);
  assert.deepEqual(await cursors(r), { badgeSeq: undefined, feedSeq: undefined });
});

test("logout (reset) clears the badge once, empties both cursors in the store and the in-memory mirror", async () => {
  const r = rig({ seed: { badgeSeq: 4, feedSeq: 4 } });
  await start(r);
  head(9);
  await flush();
  const before = r.clears;
  resetOnLogout();
  await flush();
  assert.equal(r.clears, before + 1, "exactly one clear");
  assert.deepEqual(await cursors(r), { badgeSeq: undefined, feedSeq: undefined });
  setTransport({ send: () => true });
  head(12); // the next login: no cursor -> both = newest
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 12, feedSeq: 12 });
});

test("the cursors survive in a (fake) IndexedDB the worker can read", async () => {
  const r = rig({ idb: true });
  await start(r);
  head(6);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 6, feedSeq: 6 });
});

test("an IndexedDB that HANGS: after the store's timeout the first head clears the icon, the cursors are loaded and the cursor rules apply", async () => {
  const store = idbCursorStore(fakeIdb({ mode: "hang" }) as unknown as IDBFactory, 30);
  const r = rig({ store });
  stop = startBadgeSync(r.env);
  await flush();
  assert.equal(cursorsReady.get(), false, "still waiting for the stored cursors");
  mock.timers.tick(31); // the store's race timeout
  await flush();
  assert.equal(cursorsReady.get(), true);
  head(5);
  await flush();
  assert.ok(r.clears >= 1, "the first head cleared the icon");
  r.vis.v = false;
  head(9);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 5, feedSeq: 5 }, "hidden: the cursors stay");
});

test("an IndexedDB that ERRORS: the same, at once (no timeout needed)", async () => {
  const store = idbCursorStore(fakeIdb({ mode: "error" }) as unknown as IDBFactory, 30);
  const r = rig({ store });
  await start(r);
  assert.equal(cursorsReady.get(), true);
  head(5);
  await flush();
  assert.ok(r.clears >= 1);
  r.vis.v = false;
  head(9);
  await flush();
  assert.deepEqual(await cursors(r), { badgeSeq: 5, feedSeq: 5 }, "hidden: the cursors stay");
});

test("cursor writes and the logout clear run in ONE chain: a slow set issued before the logout cannot land after the clear", async () => {
  const data = new Map<string, number>();
  const gates: (() => void)[] = [];
  const store: CursorStore = {
    get: async (k) => data.get(k),
    set: (k, n) => new Promise<void>((res) => { gates.push(() => { data.set(k, n); res(); }); }),
    clear: async () => { data.clear(); },
  };
  const r = rig({ store });
  await start(r);
  head(9); // two slow writes (badgeSeq, feedSeq) are now chained
  await flush();
  assert.ok(gates.length >= 1, "the first write is waiting");
  resetOnLogout(); // logout while the write is slow
  setTransport({ send: () => true });
  await flush();
  while (gates.length) { gates.shift()!(); await flush(); }
  assert.deepEqual([...data], [], "the clear ran AFTER every earlier write: nothing is left");
});

test("clearBadgeQuiet (the login screen): clears the icon once and both cursors; a throwing clearBadge or a failing store never throws", async () => {
  const r = rig({ seed: { badgeSeq: 4, feedSeq: 4 } });
  await flush();
  await clearBadgeQuiet(r.env);
  assert.equal(r.clears, 1);
  assert.deepEqual(await cursors(r), { badgeSeq: undefined, feedSeq: undefined });
  const bad = rig({ clear: () => { throw new Error("boom"); } });
  bad.env.store = { get: async () => undefined, set: async () => {}, clear: () => Promise.reject(new Error("x")) };
  await assert.doesNotReject(clearBadgeQuiet(bad.env));
});
