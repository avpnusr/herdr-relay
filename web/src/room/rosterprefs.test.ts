// [lc76 1b] the two roster choices, per device (design B): Show models (default off) and Grid | List (default grid).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readRosterPrefs, saveModels, saveView } from "./rosterprefs.ts";

const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
};

test("defaults: models off, grid; anything unknown in storage is the default", () => {
  assert.deepEqual(readRosterPrefs(store()), { models: false, view: "grid" });
  assert.deepEqual(readRosterPrefs(store({ "hw.roster.models": "yes", "hw.roster.view": "table" })), { models: false, view: "grid" });
});
test("saved choices come back", () => {
  const s = store();
  saveModels(s, true);
  saveView(s, "list");
  assert.deepEqual(readRosterPrefs(s), { models: true, view: "list" });
  saveModels(s, false);
  saveView(s, "compact");
  assert.deepEqual(readRosterPrefs(s), { models: false, view: "compact" });
  saveView(s, "grid");
  assert.deepEqual(readRosterPrefs(s), { models: false, view: "grid" });
});
test("a throwing store (blocked or full) is not an error", () => {
  const bad = { getItem: (): string => { throw new Error("x"); }, setItem: (): void => { throw new Error("x"); }, removeItem: (): void => {} };
  assert.deepEqual(readRosterPrefs(bad), { models: false, view: "grid" });
  assert.doesNotThrow(() => { saveModels(bad, true); saveView(bad, "list"); });
});
