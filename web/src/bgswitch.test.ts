// The per-device switch of web/src/background.ts. Its own file: every case imports a FRESH module, and a fresh module re-registers the `backgrounds` pending (the pending tests live in background.test.ts).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

interface Fake { items: Map<string, string>; sets: number; gets: number }
async function load(init: Record<string, string> = {}, opts: { throwGet?: boolean; throwSet?: boolean } = {}) {
  const f: Fake = { items: new Map(Object.entries(init)), sets: 0, gets: 0 };
  const storage = {
    getItem: (k: string) => { f.gets++; if (opts.throwGet) throw new Error("denied"); return f.items.get(k) ?? null; },
    setItem: (k: string, v: string) => { f.sets++; if (opts.throwSet) throw new Error("full"); f.items.set(k, v); },
    removeItem: (k: string) => { f.items.delete(k); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { return storage; } });
  const m = await import(`./background.ts?load=${Math.random()}`) as typeof import("./background.ts");
  return { f, m };
}
afterEach(() => { Reflect.deleteProperty(globalThis, "localStorage"); });

test("importing the module writes NOTHING; the key is hw.bgoff", async () => {
  const { f, m } = await load();
  assert.equal(f.sets, 0);
  assert.equal(m.BG_OFF_KEY, "hw.bgoff");
  assert.equal(m.bgOff.get(), false);
});

test("a stored '1' is read at load as off; anything else is on", async () => {
  assert.equal((await load({ "hw.bgoff": "1" })).m.bgOff.get(), true);
  for (const v of ["0", "", "true", "yes", "1 ", "__proto__"]) assert.equal((await load({ "hw.bgoff": v })).m.bgOff.get(), false, v);
});

test("setBgOff updates the signal and writes only on the call", async () => {
  const { f, m } = await load();
  m.setBgOff(true);
  assert.equal(m.bgOff.get(), true);
  assert.equal(f.items.get("hw.bgoff"), "1");
  m.setBgOff(false);
  assert.equal(m.bgOff.get(), false);
  assert.equal(f.sets, 2);
  assert.deepEqual([...f.items.keys()], ["hw.bgoff"]);
});

test("a throwing storage (get and set) keeps the choice in memory with no exception", async () => {
  const { m } = await load({}, { throwGet: true, throwSet: true });
  assert.equal(m.bgOff.get(), false);
  m.setBgOff(true);
  assert.equal(m.bgOff.get(), true);
});
