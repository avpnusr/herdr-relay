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
let page = "<script type=\"module\" src=\"./assets/index-1.js\"></script>";
let tokenShown = false, reloads = 0;
Object.assign(globalThis, {
  HTMLInputElement: Field,
  HTMLTextAreaElement: Area,
  window: { addEventListener: (type: string, fn: (e: { target: unknown }) => void) => { if (type === "input") listeners.push(fn); } },
  document: { querySelector: (q: string) => (q.startsWith("script") ? { getAttribute: () => "./assets/index-1.js" } : tokenShown && q.includes(".ag-token") ? {} : held !== "" && q.split(", ").includes(held) ? {} : null) },
  location: { reload: () => { reloads++; } },
  setInterval: (fn: () => void) => { ticks.push(fn); return 0; },
  fetch: async () => ({ ok: true, text: async () => page }),
});
let held = "";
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
  open.deref()!.isConnected = false;
});

test("[w114e39fb-f1f] no reload for a new version while a new client token is on screen", async () => {
  page = page.replace("index-1", "index-2");
  const real = Date.now;
  Date.now = () => real() + 120_000; // long after the last input
  const look = async () => { for (const tick of ticks) tick(); await turn(); };
  tokenShown = true;
  await look(); await look(); await look();
  assert.equal(reloads, 0);
  tokenShown = false;
  await look();
  assert.equal(reloads, 1);
  Date.now = real;
});

test("[w114e39fb-f2f] no reload while the owner has chosen something about an assistant's request", async () => {
  page = page.replace("index-2", "index-3");
  const real = Date.now;
  Date.now = () => real() + 240_000;
  const look = async () => { for (const tick of ticks) tick(); await turn(); };
  const before = reloads;
  for (const sel of [".ag-page input:checked", ".ag-page [data-held]", ".ag-release input:checked"]) {
    held = sel;
    await look(); await look(); await look();
    assert.equal(reloads, before, sel);
  }
  held = "";
  await look();
  assert.equal(reloads, before + 1);
  Date.now = real;
});
