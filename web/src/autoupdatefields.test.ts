// [af2 A6-2] A field the user typed in is let go when its form is gone: the login token must not stay referenced for the life of the page.
// The DOM wiring of startAutoUpdate with fake globals; the reference is checked with a forced garbage collection.
import { test } from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;
const listeners: ((e: { target: unknown }) => void)[] = [];
const ticks: (() => void)[] = [];
class Field { isConnected = true; type = "password"; value = "secret"; closest() { return null; } }
class Area extends Field {}
const page = "<script type=\"module\" src=\"./assets/index-1.js\"></script>";
Object.assign(globalThis, {
  HTMLInputElement: Field,
  HTMLTextAreaElement: Area,
  window: { addEventListener: (type: string, fn: (e: { target: unknown }) => void) => { if (type === "input") listeners.push(fn); } },
  document: { querySelector: (q: string) => (q.startsWith("script") ? { getAttribute: () => "./assets/index-1.js" } : null) },
  setInterval: (fn: () => void) => { ticks.push(fn); return 0; },
  fetch: async () => ({ ok: true, text: async () => page }),
});
const { startAutoUpdate } = await import("./autoupdate.ts");

const turn = () => new Promise((r) => setTimeout(r, 5));

test("[af2 A6-2] the typed field of a form that is gone is no longer held after the next look for a new version", async () => {
  startAutoUpdate();
  const [gone, open] = (() => {
    const a = new Field(), b = new Field();
    for (const el of [a, b]) listeners[0]!({ target: el });
    a.isConnected = false; // signed in: the login form is unmounted
    return [new WeakRef(a), new WeakRef(b)];
  })();
  for (const tick of ticks) tick();
  await turn();
  gc(); await turn(); gc();
  assert.equal(gone.deref(), undefined);
  assert.notEqual(open.deref(), undefined, "a field still on screen keeps holding the reload back");
});
