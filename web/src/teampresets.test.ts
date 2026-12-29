// [lc85 E2] Saved team presets, web side: what is saved, what a saved preset brings back (and what it names as skipped), the list edits and the one write.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TeamRole } from "../../src/shared/team.ts";
import { TEAM_PRESETS_MAX, type TeamPreset } from "../../src/shared/teampresets.ts";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import "./settingsstore.ts"; // registers the settings hooks
import { pushSettings } from "./settingstest.ts";
import { resetOnLogout, setTransport } from "./store.ts";
import { applySaved, duplicated, presetFrom, presetNameProblem, presets, presetStatus, removed, renamed, saved, savePresets } from "./teampresets.ts";

const role = (key: string, available = true, model = `p/${key}`): TeamRole => ({ key, lane: key, available, model } as TeamRole);
const catalog = [role("backend"), role("tests"), role("senior", false)];
const OFFER = { lead: "p/lead" };
const preset = (name: string, roles: string[] = ["backend"], models?: Record<string, string>): TeamPreset => ({ name, roles, ...(models ? { models } : {}) });

let sent: ClientMsg[];
beforeEach(() => { resetOnLogout(); sent = []; mock.timers.enable({ apis: ["setTimeout"] }); setTransport({ send: (m) => { sent.push(m); return true; } }); });
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("presetFrom: the picked roles in catalogue order and only the models that are shown and differ", () => {
  const state = { selected: ["tests", "backend", "senior"], models: { backend: "p/fast", lead: "p/big", senior: "p/big" } };
  assert.deepEqual(presetFrom("  Mine ", state, catalog, true), { name: "Mine", roles: ["backend", "tests"], models: { backend: "p/fast", lead: "p/big" } });
  assert.deepEqual(presetFrom("Mine", state, catalog, false), { name: "Mine", roles: ["backend", "tests"] }, "no menus (old server, container): no models");
});

test("applySaved: what the server offers is applied, everything else is NAMED as skipped", () => {
  const r = applySaved(preset("x", ["backend", "senior", "gone", "tests"], { lead: "p/big", backend: "p/fast", tests: "p/removed", gone: "p/fast" }), catalog, OFFER);
  const models = { lead: "p/big", backend: "p/fast", tests: "p/removed" };
  assert.deepEqual(r.state, { selected: ["backend", "tests"], models, saved: models }, "[lc130] a model that is gone stays in its slot");
  assert.deepEqual(r.skippedRoles, ["senior", "gone"]);
  assert.deepEqual(r.skippedModels, []);
});

test("applySaved: a model equal to the default is no deviation; a lead model on a server that names no lead is named as skipped", () => {
  assert.deepEqual(applySaved(preset("x", ["backend"], { backend: "p/backend", lead: "p/lead" }), catalog, OFFER).state.models, {});
  const old = applySaved(preset("x", ["backend"], { backend: "p/fast", lead: "p/big" }), catalog, {});
  assert.deepEqual(old.state.models, { backend: "p/fast" });
  assert.deepEqual(old.skippedModels.map((m) => m.key), ["lead"]);
});

test("applySaved: a role key that is an Object member is a plain key", () => {
  const r = applySaved(preset("x", ["constructor"], { lead: "p/big" }), [role("constructor")], OFFER);
  assert.deepEqual(r.state, { selected: ["constructor"], models: { lead: "p/big" }, saved: { lead: "p/big" } });
});

test("list edits: save adds or replaces in place; rename, duplicate and delete touch one entry", () => {
  const list = [preset("a"), preset("b", ["tests"])];
  assert.deepEqual(saved(list, preset("c")).map((p) => p.name), ["a", "b", "c"]);
  assert.deepEqual(saved(list, preset("a", ["tests"])), [preset("a", ["tests"]), list[1]]);
  assert.deepEqual(renamed(list, "a", "z"), [preset("z"), list[1]]);
  assert.deepEqual(duplicated(list, "a").map((p) => p.name), ["a", "a (copy)", "b"]);
  assert.deepEqual(duplicated(duplicated(list, "a"), "a").map((p) => p.name), ["a", "a (copy 2)", "a (copy)", "b"]);
  assert.equal(duplicated([preset("n".repeat(40))], "n".repeat(40))[1]!.name.length, 40);
  assert.deepEqual(removed(list, "a"), [list[1]]);
});

test("presetNameProblem: empty, bad characters, a taken name (rename), the limit (a new name)", () => {
  const list = [preset("a"), preset("b")];
  assert.equal(presetNameProblem("ok name", list), undefined);
  assert.equal(presetNameProblem("a", list), undefined, "saving under an existing name replaces it (the button says so)");
  assert.match(presetNameProblem("  ", list)!, /1 to 40/);
  assert.match(presetNameProblem("x‮y", list)!, /1 to 40/);
  assert.match(presetNameProblem("b", list, "a")!, /already/);
  assert.equal(presetNameProblem("a", list, "a"), undefined, "renaming to itself");
  const full = Array.from({ length: TEAM_PRESETS_MAX }, (_, i) => preset(`p${i}`));
  assert.match(presetNameProblem("new", full)!, /12 presets/);
  assert.equal(presetNameProblem("p0", full), undefined, "replacing is still fine");
});

test("the list is unknown until the server sent it; then one settings.put per real change", () => {
  assert.equal(presets.get(), undefined);
  assert.equal(savePresets([preset("a")]), false, "an unknown list is never overwritten");
  assert.equal(sent.length, 0);
  pushSettings({ teamPresets: [preset("a")] });
  assert.deepEqual(presets.get(), [preset("a")]);
  assert.equal(savePresets([preset("a")]), false, "the same list: the server would not answer");
  assert.equal(savePresets([preset("a"), preset("b", ["tests"], { tests: "p/fast", lead: "p/big" })]), true);
  assert.deepEqual(sent.filter((m) => m.t === "settings.put"), [{ t: "settings.put", key: "teamPresets", value: [preset("a"), { name: "b", roles: ["tests"], models: { lead: "p/big", tests: "p/fast" } }] }]);
  assert.equal(presetStatus.get().kind, "saving");
  pushSettings({ teamPresets: [preset("a"), preset("b", ["tests"], { lead: "p/big", tests: "p/fast" })] });
  assert.equal(presetStatus.get().kind, "saved");
});

test("the picker: buttons never submit the dialog; Enter and Escape in the name fields stay local; delete asks first; names are text nodes", () => {
  const src = readFileSync(new URL("SavedPresets.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("TeamPicker.tsx", import.meta.url), "utf8");
  assert.equal((src.match(/<button/g) ?? []).length, (src.match(/<button\s+(?:key=\{[^}]*\}\s+)?type="button"/g) ?? []).length);
  assert.match(src, /e\.key === "Enter"\) \{ e\.preventDefault\(\)/);
  assert.match(src, /e\.key === "Escape"\) \{ e\.preventDefault\(\); e\.stopPropagation\(\)/);
  assert.match(src, /useLayoutEffect\(\(\) => \{ field\.current\?\.focus\(\)/, "focused before the next key press, else Escape in a new field closes the whole dialog");
  assert.match(src, /data-testid="preset-delete-confirm"/);
  assert.match(src, /<span class="preset-name" dir="auto"[^>]*>\{p\.name\}<\/span>/);
  assert.doesNotMatch(src, /(?:title|aria-label|placeholder)=\{p\.name|\sstyle=|innerHTML|localStorage/);
  assert.match(picker, /<SavedPresets /);
  const css = readFileSync(new URL("presets.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|[^-]font-size:\s*[\d.]+px/i);
  assert.match(css, /@media \(max-width: 719px\)\s*{[^@]*min-height:\s*2\.75rem/);
});

test("[lc85 e2f] replacing with the model menus off keeps the stored models of the lead and the roles still picked", () => {
  const old = preset("x", ["backend", "tests"], { lead: "p/big", backend: "p/fast", tests: "p/big" });
  const state = { selected: ["backend"], models: {} };
  assert.deepEqual(presetFrom("x", state, catalog, false, old), preset("x", ["backend"], { lead: "p/big", backend: "p/fast" }));
  assert.deepEqual(presetFrom("x", state, catalog, false, preset("x", ["tests"], { tests: "p/big" })), preset("x"), "nothing left to keep: no models key");
  assert.deepEqual(presetFrom("x", state, catalog, true, old), preset("x"), "menus shown: the choice on screen is what is saved");
});

test("[lc85 e2f] the save form hands the replaced preset in and says what the default means", () => {
  const src = readFileSync(new URL("SavedPresets.tsx", import.meta.url), "utf8");
  assert.match(src, /presetFrom\(draft \?\? "", state, catalog, menus, list\?\.find\(/);
  assert.match(src, /Roles on the default model follow the server's default\./);
});
