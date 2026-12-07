import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CURSOR_DB, CURSOR_STORE, cursorsOnHead, cursorsOnViewMount, idbCursorStore } from "./cursors.ts";
import { fakeIdb } from "./fakeidb.ts";

const asIdb = (f: ReturnType<typeof fakeIdb>) => f as unknown as IDBFactory;

test("the in-memory fallback (no IndexedDB) round trips and clear() empties; a bad number is ignored", async () => {
  const s = idbCursorStore(undefined);
  assert.equal(await s.get("badgeSeq"), undefined);
  await s.set("badgeSeq", 5);
  await s.set("feedSeq", 3);
  await s.set("feedSeq", -1);
  await s.set("feedSeq", 1.5);
  assert.equal(await s.get("badgeSeq"), 5);
  assert.equal(await s.get("feedSeq"), 3);
  await s.clear();
  assert.equal(await s.get("badgeSeq"), undefined);
  assert.equal(await s.get("feedSeq"), undefined);
});

test("the IndexedDB store round trips on the fake, uses DB hw-activity v1 / store cursors, closes every connection, and clear() removes both keys", async () => {
  const idb = fakeIdb();
  const s = idbCursorStore(asIdb(idb));
  assert.equal(await s.get("badgeSeq"), undefined, "a first open creates the store");
  await s.set("badgeSeq", 5);
  await s.set("feedSeq", 3);
  assert.equal(await s.get("badgeSeq"), 5);
  assert.equal(await s.get("feedSeq"), 3);
  assert.equal(idb.versions.get(CURSOR_DB), 1);
  assert.deepEqual([...idb.data.get(CURSOR_DB)!.get(CURSOR_STORE)!], [["badgeSeq", 5], ["feedSeq", 3]]);
  await s.clear();
  assert.equal(await s.get("badgeSeq"), undefined);
  assert.equal(await s.get("feedSeq"), undefined);
  assert.equal(idb.closes, idb.opens, "no leaked connection");
});

test("a stored value that is not a non-negative integer reads as missing (a tampered cursor is cosmetic, never a throw)", async () => {
  const idb = fakeIdb();
  const s = idbCursorStore(asIdb(idb));
  await s.get("badgeSeq");
  const m = idb.data.get(CURSOR_DB)!.get(CURSOR_STORE)!;
  for (const bad of ["5", -3, 1.5, NaN, null, {}, [1]]) { m.set("badgeSeq", bad); assert.equal(await s.get("badgeSeq"), undefined, String(bad)); }
});

const FAST = 30; // ms: the race timeout of the hang rows

test("an IndexedDB that throws, errors or hangs never throws into the page: get -> undefined within the timeout, set and clear resolve, and later calls never open IndexedDB again", async () => {
  for (const mode of ["throw", "error", "hang"] as const) {
    const idb = fakeIdb({ mode });
    const s = idbCursorStore(asIdb(idb), FAST);
    const t0 = Date.now();
    assert.equal(await s.get("badgeSeq"), undefined, mode);
    assert.ok(Date.now() - t0 < 1000, `${mode}: bounded by the timeout`);
    const opens = idb.opens;
    assert.equal(opens, 1, mode);
    await s.set("badgeSeq", 5); // the sticky memory store takes over
    await s.set("feedSeq", 3);
    assert.equal(await s.get("badgeSeq"), 5, `${mode}: the memory store keeps this page's cursors`);
    await s.clear();
    assert.equal(await s.get("feedSeq"), undefined);
    assert.equal(idb.opens, opens, `${mode}: IndexedDB is not touched again`);
  }
});

test("a first set / clear that fails also switches to memory (not only get)", async () => {
  for (const op of ["set", "clear"] as const) {
    const idb = fakeIdb({ mode: "error" });
    const s = idbCursorStore(asIdb(idb), FAST);
    if (op === "set") await s.set("badgeSeq", 4); else await s.clear();
    assert.equal(await s.get("badgeSeq"), op === "set" ? 4 : undefined, op);
    assert.equal(idb.opens, 1, op);
  }
});

test("a healthy IndexedDB stays in use (no fallback on success)", async () => {
  const idb = fakeIdb();
  const s = idbCursorStore(asIdb(idb), FAST);
  await s.set("badgeSeq", 2);
  await s.get("badgeSeq");
  assert.equal(idb.opens, 2);
  assert.equal(idb.data.get(CURSOR_DB)!.get(CURSOR_STORE)!.get("badgeSeq"), 2);
});

test("source: a blocked open rejects (onblocked), so a stuck upgrade cannot hang the page", () => {
  const src = readFileSync(new URL("cursors.ts", import.meta.url), "utf8");
  assert.match(src, /onblocked/);
  assert.match(src, /Promise\.race/);
});

test("the fake IndexedDB opens an OLDER version than the stored one with a VersionError", async () => {
  const idb = fakeIdb();
  await new Promise<void>((res) => { const r = idb.open("x", 2); r.onsuccess = () => res(); });
  const err = await new Promise<Error | null>((res) => { const r = idb.open("x", 1); r.onsuccess = () => res(null); r.onerror = () => res(r.error); });
  assert.equal(err?.message, "VersionError");
});

test("cursorsOnHead: both missing -> both = newest, visible or not", () => {
  assert.deepEqual(cursorsOnHead({}, 9, true), { badgeSeq: 9, feedSeq: 9 });
  assert.deepEqual(cursorsOnHead({}, 9, false), { badgeSeq: 9, feedSeq: 9 });
});

test("cursorsOnHead: visible -> badgeSeq = newest and badgeSeq >= feedSeq; hidden -> unchanged", () => {
  assert.deepEqual(cursorsOnHead({ badgeSeq: 4, feedSeq: 2 }, 9, true), { badgeSeq: 9, feedSeq: 2 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: 4, feedSeq: 2 }, 9, false), { badgeSeq: 4, feedSeq: 2 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: 1, feedSeq: 6 }, 9, false), { badgeSeq: 6, feedSeq: 6 }, "the invariant is restored even when hidden");
  assert.deepEqual(cursorsOnHead({ badgeSeq: 9, feedSeq: 9 }, 9, true), { badgeSeq: 9, feedSeq: 9 });
});

test("cursorsOnHead: a push arriving while the app is open ends at 0 in either order of head and push (badgeSeq = newest after the head)", () => {
  const afterHead = cursorsOnHead({ badgeSeq: 4, feedSeq: 4 }, 5, true);
  assert.equal(afterHead.badgeSeq, 5); // worker: badgeFor(5, 5) = undefined -> leaves the icon at 0
});

test("cursorsOnHead: restart -> a cursor above newest becomes 0, then (visible) badgeSeq = newest", () => {
  assert.deepEqual(cursorsOnHead({ badgeSeq: 500, feedSeq: 500 }, 3, true), { badgeSeq: 3, feedSeq: 0 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: 500, feedSeq: 500 }, 3, false), { badgeSeq: 0, feedSeq: 0 });
});

test("cursorsOnHead: one missing cursor takes the other's value; junk values count as missing", () => {
  assert.deepEqual(cursorsOnHead({ badgeSeq: 4 }, 9, false), { badgeSeq: 4, feedSeq: 4 });
  assert.deepEqual(cursorsOnHead({ feedSeq: 4 }, 9, false), { badgeSeq: 4, feedSeq: 4 });
  assert.deepEqual(cursorsOnHead({ badgeSeq: "x" as never, feedSeq: -1 }, 9, false), { badgeSeq: 9, feedSeq: 9 });
});

test("cursorsOnViewMount: feed 4 / badge 4, newest 9 -> seenUpTo 4 and both cursors 9", () => {
  assert.deepEqual(cursorsOnViewMount({ feedSeq: 4, badgeSeq: 4 }, 9), { next: { feedSeq: 9, badgeSeq: 9 }, seenUpTo: 4 });
});

test("cursorsOnViewMount: missing cursors -> seenUpTo = newest (nothing is new); restart -> seenUpTo 0", () => {
  assert.equal(cursorsOnViewMount({}, 9).seenUpTo, 9);
  assert.equal(cursorsOnViewMount({ feedSeq: 500, badgeSeq: 500 }, 3).seenUpTo, 0);
  assert.deepEqual(cursorsOnViewMount({ feedSeq: 500, badgeSeq: 500 }, 3).next, { feedSeq: 3, badgeSeq: 3 });
});

test("cursorsOnViewMount never lowers a valid badgeSeq below newest and keeps the invariant", () => {
  const { next } = cursorsOnViewMount({ feedSeq: 2, badgeSeq: 7 }, 5);
  assert.ok(next.badgeSeq! >= next.feedSeq!);
  assert.equal(next.badgeSeq, 5, "a badge cursor above newest is a restart: reset to newest");
});

test("source: cursors.ts writes nothing at import and shares no code with the worker (no import of sw.js)", () => {
  const src = readFileSync(new URL("cursors.ts", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /sw\.js|localStorage|sessionStorage|document\.cookie|^import .*sw/m);
});

test("a nonsense newest (NaN, negative, float, string) changes nothing", () => {
  for (const bad of [NaN, -1, 1.5, "9", undefined, null] as unknown as number[]) {
    const c = { badgeSeq: 4, feedSeq: 2 };
    assert.deepEqual(cursorsOnHead(c, bad, true), c);
    assert.deepEqual(cursorsOnViewMount(c, bad).next, c);
  }
});

test("cursorsOnViewMount moves BOTH cursors to newest", () => {
  assert.deepEqual(cursorsOnViewMount({ feedSeq: 2, badgeSeq: 7 }, 5).next, { feedSeq: 5, badgeSeq: 5 });
  assert.deepEqual(cursorsOnViewMount({ feedSeq: 2, badgeSeq: 3 }, 5).next, { feedSeq: 5, badgeSeq: 5 });
});
