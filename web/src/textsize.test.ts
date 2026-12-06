import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseTermText, parseUiText, termFont, TERM_TEXT_IDS, TERM_TEXT_KEY, uiScale, UI_TEXT_IDS, UI_TEXT_KEY,
} from "./textsize.ts";

interface Fake { items: Map<string, string>; sets: number; gets: number; attr: string | undefined }
/** A stub localStorage and document for one module load; the module is imported fresh each time (a query string makes a new instance). */
async function load(init: Record<string, string> = {}, opts: { throwGet?: boolean; throwSet?: boolean } = {}) {
  const f: Fake = { items: new Map(Object.entries(init)), sets: 0, gets: 0, attr: undefined };
  const storage = {
    getItem: (k: string) => { f.gets++; if (opts.throwGet) throw new Error("denied"); return f.items.get(k) ?? null; },
    setItem: (k: string, v: string) => { f.sets++; if (opts.throwSet) throw new Error("full"); f.items.set(k, v); },
    removeItem: (k: string) => { f.items.delete(k); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { return storage; } });
  const dataset = new Proxy({}, { set(_t, p, v) { if (p === "uiText") f.attr = v; return true; }, get(_t, p) { return p === "uiText" ? f.attr : undefined; } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { dataset } } });
  const m = await import(`./textsize.ts?load=${Math.random()}`) as typeof import("./textsize.ts");
  return { f, m };
}
afterEach(() => { Reflect.deleteProperty(globalThis, "localStorage"); Reflect.deleteProperty(globalThis, "document"); });

test("parseUiText / parseTermText: valid ids pass, everything else is the default", () => {
  for (const id of UI_TEXT_IDS) assert.equal(parseUiText(id), id);
  for (const id of TERM_TEXT_IDS) assert.equal(parseTermText(id), id);
  for (const bad of [null, undefined, "", "huge", "__proto__", "constructor", "16 ", " large", "LARGE", "1.15", "0"]) {
    assert.equal(parseUiText(bad as string), "default", String(bad));
    assert.equal(parseTermText(bad as string), "auto", String(bad));
  }
  assert.equal(parseUiText(16 as unknown as string), "default", "a number");
  assert.equal(parseTermText(16 as unknown as string), "auto", "a number is not the id '16'");
  assert.equal(parseTermText("16"), "16");
  assert.equal(parseTermText("20"), "auto", "20 is not a step");
});

test("uiScale and termFont", () => {
  assert.deepEqual(UI_TEXT_IDS.map(uiScale), [1, 1.15, 1.3]);
  assert.ok(UI_TEXT_IDS.every((id) => uiScale(id) >= 1), "never below 1: no Small step");
  assert.equal(termFont("auto"), undefined);
  assert.equal(termFont("16"), 16);
  assert.deepEqual(TERM_TEXT_IDS.map(termFont), [undefined, 12, 14, 16, 18]);
});

test("module load with stored values initialises the signals and writes NOTHING", async () => {
  const { f, m } = await load({ [UI_TEXT_KEY]: "large", [TERM_TEXT_KEY]: "16" });
  assert.equal(m.uiText.get(), "large");
  assert.equal(m.termText.get(), "16");
  assert.equal(f.sets, 0);
  assert.equal(f.attr, undefined, "the attribute is set by applyStoredUiText, not by the load");
});

test("garbage stored values give the defaults and no exception", async () => {
  const { f, m } = await load({ [UI_TEXT_KEY]: "nope", [TERM_TEXT_KEY]: "__proto__" });
  assert.equal(m.uiText.get(), "default");
  assert.equal(m.termText.get(), "auto");
  assert.equal(f.sets, 0);
});

test("applyStoredUiText sets the data-ui-text attribute from the signal and does not write", async () => {
  const { f, m } = await load({ [UI_TEXT_KEY]: "xlarge" });
  m.applyStoredUiText();
  assert.equal(f.attr, "xlarge");
  assert.equal(f.sets, 0);
  const d = await load();
  d.m.applyStoredUiText();
  assert.equal(d.f.attr, "default");
  assert.equal(d.f.sets, 0);
});

test("setUiText sets the attribute and the signal and writes hw.uitext; an invalid id is ignored", async () => {
  const { f, m } = await load();
  m.setUiText("large");
  assert.equal(f.attr, "large");
  assert.equal(m.uiText.get(), "large");
  assert.equal(f.items.get("hw.uitext"), "large");
  m.setUiText("huge" as never);
  m.setUiText("__proto__" as never);
  assert.equal(m.uiText.get(), "large");
  assert.equal(f.sets, 1);
  assert.deepEqual([...f.items.keys()], ["hw.uitext"]);
});

test("setTermText sets the signal and writes hw.termtext; an invalid id is ignored", async () => {
  const { f, m } = await load();
  m.setTermText("14");
  assert.equal(m.termText.get(), "14");
  assert.equal(f.items.get("hw.termtext"), "14");
  m.setTermText("20" as never);
  assert.equal(m.termText.get(), "14");
  assert.equal(f.sets, 1);
  m.setTermText("auto");
  assert.equal(f.items.get("hw.termtext"), "auto");
});

test("a throwing localStorage (get and set) still works in memory with no exception", async () => {
  const { m, f } = await load({}, { throwGet: true, throwSet: true });
  assert.equal(m.uiText.get(), "default");
  m.setUiText("large");
  m.setTermText("18");
  assert.equal(m.uiText.get(), "large");
  assert.equal(m.termText.get(), "18");
  assert.equal(f.attr, "large");
  m.applyStoredUiText();
});

test("a blocked storage object itself (the getter throws) is survived", async () => {
  const f: Fake = { items: new Map(), sets: 0, gets: 0, attr: undefined };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("SecurityError"); } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { dataset: {} } } });
  const m = await import(`./textsize.ts?load=${Math.random()}`) as typeof import("./textsize.ts");
  m.setUiText("large");
  assert.equal(m.uiText.get(), "large");
  void f;
});

test("only the two keys are ever used, and settingsstore.ts stays free of browser storage", () => {
  assert.equal(UI_TEXT_KEY, "hw.uitext");
  assert.equal(TERM_TEXT_KEY, "hw.termtext");
  assert.doesNotMatch(readFileSync(new URL("settingsstore.ts", import.meta.url), "utf8"), /from "\.\/(?:textsize|sidebarwidth)\.ts"|browserStore|\.(?:getItem|setItem)\(/, "the settings store neither imports the storage helpers nor calls storage");
  const main = readFileSync(new URL("main.tsx", import.meta.url), "utf8");
  assert.match(main, /applyStoredUiText\(\);[^\n]*\nrender\(<App \/>/, "applied before render()");
  assert.doesNotMatch(main, /setUiText|setTermText|setItem/, "no startup write");
});
