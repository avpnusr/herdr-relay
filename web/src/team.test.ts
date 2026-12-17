import { test } from "node:test";
import assert from "node:assert/strict";
import type { TeamRole } from "../../src/shared/team.ts";
import {
  PRESETS, applyPreset, closeOnDone, confirmView, modelFamily, modelLabel, modelOptions, modelsView, modelsToSend, pickedRoles, pickerInit, presetOf, resendArgs, roleLabel, setModel, skippedByPreset, teamResultText, toggleRole,
} from "./team.ts";

const role = (key: string, model: string, available = true): TeamRole => ({ key, model, lane: `${key} lane`, available });
const SONNET = "claude-bridge/claude-sonnet-5-5";
const OPUS = "claude-bridge/claude-opus-5-5";
// the real table of the script, senior included (catalogue order)
const CAT: TeamRole[] = [
  role("explorer", "ollama-cloud/glm-5.3-flash"), role("planner", SONNET), role("architect", OPUS),
  role("backend", "ollama-cloud/deepseek-v4.1-flash:1214"), role("senior", SONNET), role("frontend", SONNET), role("tests", "ollama-cloud/minimax-m3.1-flash"),
  role("reviewer", OPUS), role("secrev", OPUS), role("debugger", "ollama-cloud/glm-5.3-flash"),
];
const NO_SENIOR = CAT.filter((r) => r.key !== "senior"); // an old script: no senior at all
const DEFS = { roles: CAT, lead: SONNET };
const sorted = (a: readonly string[]) => [...a].sort();

test("the presets: the exact key lists; Full is today's nine and has no senior", () => {
  assert.deepEqual(PRESETS.small, ["backend", "senior", "tests", "reviewer"]);
  assert.deepEqual(PRESETS.medium, ["backend", "senior", "tests", "reviewer", "frontend", "secrev"]);
  assert.deepEqual(PRESETS.full, ["architect", "planner", "explorer", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"]);
  assert.ok(!PRESETS.full.includes("senior"));
});

test("applyPreset selects the preset's roles with no model deviation; every preset is recognised as itself", () => {
  for (const p of ["small", "medium", "full"] as const) {
    const s = applyPreset(p, CAT);
    assert.deepEqual(sorted(s.selected), sorted(PRESETS[p]), p);
    assert.deepEqual(s.models, {});
    assert.equal(presetOf(s, CAT), p);
  }
  assert.equal(applyPreset("full", CAT).selected.includes("senior"), false);
});

test("a preset resets the models and the old selection", () => {
  let s = toggleRole(pickerInit(), "debugger", CAT);
  s = toggleRole(s, "tests", CAT);
  s = setModel(s, "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS);
  assert.deepEqual(s.models, { tests: "ollama-cloud/deepseek-v4.1-flash" }, "positive control: the override exists");
  const p = applyPreset("small", CAT);
  assert.deepEqual(p.models, {});
  assert.ok(!p.selected.includes("debugger"));
});

test("unavailable roles are skipped; presetOf compares against the preset MINUS them (positive control: with senior available the same state is Custom)", () => {
  const cat = CAT.map((r) => (r.key === "senior" ? { ...r, available: false } : r));
  const s = applyPreset("small", cat);
  assert.deepEqual(s.selected, ["backend", "tests", "reviewer"]);
  assert.equal(presetOf(s, cat), "small");
  assert.deepEqual(skippedByPreset("small", cat), ["senior"]);
  assert.equal(presetOf(s, CAT), undefined, "senior IS available there, so three roles are no longer Small");
  assert.deepEqual(skippedByPreset("small", CAT), []);
  // a role the catalogue does not list at all is skipped the same way
  assert.deepEqual(applyPreset("small", NO_SENIOR).selected, ["backend", "tests", "reviewer"]);
  assert.deepEqual(skippedByPreset("small", NO_SENIOR), ["senior"]);
  assert.equal(presetOf(applyPreset("small", NO_SENIOR), NO_SENIOR), "small");
  assert.deepEqual(skippedByPreset("full", CAT), []);
});

test("presetOf: nothing picked, an extra role, a missing role or any model deviation is Custom", () => {
  assert.equal(presetOf(pickerInit(), CAT), undefined);
  const small = applyPreset("small", CAT);
  assert.equal(presetOf(toggleRole(small, "debugger", CAT), CAT), undefined);
  assert.equal(presetOf(toggleRole(small, "tests", CAT), CAT), undefined);
  assert.equal(presetOf(setModel(small, "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS), CAT), undefined);
  assert.equal(presetOf(setModel(small, "lead", OPUS, DEFS), CAT), undefined);
  assert.equal(presetOf(small, CAT), "small", "positive control");
  assert.equal(presetOf({ selected: ["ghost", ...small.selected], models: {} }, CAT), "small", "a key the catalogue does not have is not picked");
});

test("setModel: a change keeps only the deviation; setting the default back removes it; the lead has its own key", () => {
  let s = applyPreset("small", CAT);
  assert.equal(modelsToSend(s, CAT), undefined, "no deviation: nothing to send");
  s = setModel(s, "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS);
  assert.deepEqual(modelsToSend(s, CAT), { tests: "ollama-cloud/deepseek-v4.1-flash" });
  s = setModel(s, "lead", OPUS, DEFS);
  assert.deepEqual(modelsToSend(s, CAT), { tests: "ollama-cloud/deepseek-v4.1-flash", lead: OPUS });
  s = setModel(s, "tests", "ollama-cloud/minimax-m3.1-flash", DEFS); // the default again
  s = setModel(s, "lead", SONNET, DEFS);
  assert.deepEqual(s.models, {});
  assert.equal(modelsToSend(s, CAT), undefined);
});

test("setModel refuses what cannot be a choice: unknown or unpicked key, a lead with no known default, a malformed id, prototype keys", () => {
  const s = applyPreset("small", CAT);
  for (const key of ["ghost", "frontend", "__proto__", "constructor", ""]) assert.equal(setModel(s, key, OPUS, DEFS), s, key);
  assert.equal(setModel(s, "lead", OPUS, { roles: CAT }), s, "an old server: no lead default, no lead menu");
  for (const bad of ["a=b", "a,b", "-x", "a b", "", "<b>x</b>"]) assert.equal(setModel(s, "backend", bad, DEFS), s, bad);
  assert.deepEqual(setModel(s, "backend", OPUS, DEFS).models, { backend: OPUS }, "positive control");
});

test("toggleRole: an unavailable or unknown key returns the SAME object; unchecking drops that role's override", () => {
  const cat = CAT.map((r) => (r.key === "debugger" ? { ...r, available: false } : r));
  const s = applyPreset("small", cat);
  for (const key of ["debugger", "nope", "__proto__", "constructor", ""]) assert.equal(toggleRole(s, key, cat), s, key);
  let t = setModel(s, "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS);
  t = setModel(t, "lead", OPUS, DEFS);
  const off = toggleRole(t, "tests", cat);
  assert.deepEqual(off.models, { lead: OPUS }, "the tester's override is gone, the lead's stays");
  assert.ok(!off.selected.includes("tests"));
  assert.deepEqual(toggleRole(off, "tests", cat).models, { lead: OPUS }, "checking it again does not bring the override back");
  assert.ok(toggleRole(s, "frontend", CAT).selected.includes("frontend"), "positive control: a usable key is added");
});

test("modelsToSend: only the lead and picked roles, only real deviations, never a stale entry", () => {
  const s = { selected: ["backend"], models: { backend: OPUS, tests: OPUS, lead: SONNET } };
  assert.deepEqual(modelsToSend(s, CAT), { backend: OPUS, lead: SONNET }, "tests is not picked; the lead entry is kept as stored");
  assert.equal(modelsToSend({ selected: ["backend"], models: { backend: "ollama-cloud/deepseek-v4.1-flash:1214" } }, CAT), undefined, "equal to the default is no deviation");
  assert.equal(modelsToSend({ selected: ["backend"], models: { backend: OPUS } }, CAT.map((r) => (r.key === "backend" ? { ...r, available: false } : r))), undefined, "an unavailable role is not started");
});

test("pickedRoles: catalogue order, available only, [] = Solo", () => {
  let s = pickerInit();
  assert.deepEqual(pickedRoles(s, CAT), []);
  s = toggleRole(s, "tests", CAT);
  s = toggleRole(s, "explorer", CAT);
  assert.deepEqual(pickedRoles(s, CAT), ["explorer", "tests"], "catalogue order, not click order");
  const cat = CAT.map((r) => (r.key === "tests" ? { ...r, available: false } : r)); // the catalogue changed under the selection
  assert.deepEqual(pickedRoles(s, cat), ["explorer"]);
  assert.deepEqual(pickedRoles({ ...s, selected: ["ghost", "explorer"] }, CAT), ["explorer"], "a key that is not in the catalogue is dropped");
});

test("roleLabel: the friendly map and the key as the fallback", () => {
  assert.deepEqual(["backend", "tests", "senior", "reviewer", "secrev", "frontend"].map(roleLabel), ["Main developer", "Tester", "Senior developer", "Reviewer", "Security reviewer", "Frontend developer"]);
  assert.deepEqual(["architect", "planner", "explorer", "debugger", "zzz", ""].map(roleLabel), ["architect", "planner", "explorer", "debugger", "zzz", ""]);
  for (const k of ["__proto__", "constructor", "toString", "hasOwnProperty"]) assert.equal(roleLabel(k), k, k);
});

test("confirmView: the lead is counted (workers + 1), the exact text with the tally, 3 / 2 / 3 for the real table", () => {
  const eight = ["explorer", "planner", "architect", "backend", "frontend", "tests", "reviewer", "secrev"];
  const v = confirmView(eight, undefined, CAT);
  assert.equal(v.agents, 9);
  assert.equal(v.text, "Start 9 agents (the lead + 8 workers)? Models: Opus x3, Sonnet x2, other x3 (+ the lead). They cost money while they work.");
});

test("confirmView with ONE worker is singular", () => {
  const v = confirmView(["backend"], undefined, CAT);
  assert.equal(v.agents, 2);
  assert.equal(v.text, "Start 2 agents (the lead + 1 worker)? Models: Opus x0, Sonnet x0, other x1 (+ the lead). They cost money while they work.");
});

test("confirmView: lines are '<label>: <model>' with the CHOSEN models, the lead first; the tally follows the choice", () => {
  const roles = ["backend", "senior", "tests", "reviewer"];
  const base = confirmView(roles, undefined, CAT, SONNET);
  assert.deepEqual(base.lines, [`Lead: ${SONNET}`, "Main developer: ollama-cloud/deepseek-v4.1-flash:1214", `Senior developer: ${SONNET}`, "Tester: ollama-cloud/minimax-m3.1-flash", `Reviewer: ${OPUS}`]);
  assert.match(base.text, /Opus x1, Sonnet x1, other x2/);
  const v = confirmView(roles, { backend: OPUS, lead: OPUS }, CAT, SONNET);
  assert.deepEqual(v.lines.slice(0, 2), [`Lead: ${OPUS}`, `Main developer: ${OPUS}`], "the lead's override wins over the default; so does the role's");
  assert.match(v.text, /Opus x2, Sonnet x1, other x1/, "the tally counts the chosen models");
  assert.equal(v.agents, 5);
  assert.ok(!confirmView(roles, undefined, CAT).lines.some((l) => l.startsWith("Lead")), "an unknown lead model is not invented");
});

test("a model string is returned as plain text, never interpreted (no markup handling, no throw)", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const v = confirmView(["backend"], { backend: evil }, CAT);
  assert.equal(v.lines[0], `Main developer: ${evil}`);
  assert.equal(modelFamily(evil), "other");
});

test("resendArgs keeps `models` for a team request (the choice survives 'Use this path'); none -> no key", () => {
  const withM = resendArgs({ name: "crew", cwd: "/link", roles: ["backend", "tests"], models: { tests: "ollama-cloud/deepseek-v4.1-flash" } }, "/real/dir");
  assert.deepEqual(withM, { ok: true, name: "crew", cwd: "/real/dir", roles: ["backend", "tests"], models: { tests: "ollama-cloud/deepseek-v4.1-flash" } });
  const without = resendArgs({ name: "crew", cwd: "/link", roles: ["backend"], models: {} }, "/real/dir");
  assert.equal("models" in without, false);
  assert.equal("models" in resendArgs({ name: "crew", cwd: "/link", roles: ["backend"] }, "/real/dir"), false);
  assert.equal("models" in resendArgs({ name: "solo", cwd: "/link", models: { backend: OPUS } }, "/real/dir"), false, "Solo never carries models");
  const bad = resendArgs({ name: "crew", cwd: "/link", roles: ["backend"], models: { backend: OPUS } }, "/real/my dir");
  assert.equal(bad.ok, false, "a bad path is still refused");
});

test("modelLabel is the last path segment; modelFamily matches opus / sonnet / other", () => {
  assert.equal(modelLabel("claude-bridge/claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(modelLabel("ollama-cloud/glm-5.3-flash"), "glm-5.3-flash");
  assert.equal(modelLabel("plain"), "plain");
  assert.equal(modelFamily("claude-bridge/claude-opus-5-5"), "opus");
  assert.equal(modelFamily("claude-bridge/claude-sonnet-5-5"), "sonnet");
  assert.equal(modelFamily("ollama-cloud/glm-5.3-flash"), "other");
  assert.equal(modelFamily("CLAUDE-OPUS"), "opus");
});

test("teamResultText: success, partial, each reason; the guidelines line is last and only when workers started; plain strings", () => {
  const G = "Ask the lead to read .herdr-team/lead-guidelines.md.";
  assert.deepEqual(teamResultText({ started: 4, failed: [] }).lines, ["Team started: 4 workers.", G]);
  assert.deepEqual(teamResultText({ started: 1, failed: [] }).lines, ["Team started: 1 worker.", G]);
  assert.deepEqual(teamResultText({ started: 2, failed: ["tests", "reviewer"] }).lines, ["These roles did not start: tests, reviewer. The session and its lead are fine.", G]);
  assert.deepEqual(teamResultText({ started: 0, failed: ["explorer"], reason: "timeout" }).lines, ["These roles did not start: explorer. The session and its lead are fine.", "The team start ran out of time."]);
  assert.deepEqual(teamResultText({ started: 0, failed: ["explorer"], reason: "script_failed" }).lines.slice(1, 2), ["The team script reported a failure."]);
  assert.deepEqual(teamResultText({ started: 0, failed: ["explorer"], reason: "stopped" }).lines.slice(1, 2), ["The team start was stopped."]);
  assert.deepEqual(teamResultText({ started: 3, failed: [], reason: "stopped" }).lines, ["The team start was stopped.", G]);
  for (const r of [{ started: 1, failed: [] }, { started: 0, failed: ["a"], reason: "timeout" as const }]) {
    for (const l of teamResultText(r).lines) assert.ok(typeof l === "string" && !/[<>]/.test(l), l);
  }
  // the guidelines line only when workers started: `up` writes the file only when it ran far enough (a tracked file of a hostile repo must not be recommended)
  for (const reason of [undefined, "timeout", "script_failed", "stopped"] as const) {
    const none = teamResultText({ started: 0, failed: ["explorer"], ...(reason ? { reason } : {}) }).lines;
    assert.ok(!none.some((l) => l.includes("lead-guidelines")), `started 0 / ${reason}`);
    const some = teamResultText({ started: 1, failed: ["tests"], ...(reason ? { reason } : {}) }).lines;
    assert.equal(some.at(-1), G, `started 1 / ${reason}`);
  }
  assert.ok(!teamResultText({ started: 0, failed: [] }).lines.some((l) => l.includes("lead-guidelines")));
});

test("closeOnDone: a team start never closes the dialog on done; Solo (no roles) does", () => {
  assert.equal(closeOnDone(undefined), true);
  assert.equal(closeOnDone([]), true);
  assert.equal(closeOnDone(["backend"]), false);
  assert.equal(closeOnDone(["explorer", "tests"]), false);
});

test("resendArgs ('Use this path' after a symlink resolve): a team request keeps its roles, Solo stays Solo", () => {
  assert.deepEqual(resendArgs({ name: "crew", cwd: "/link", roles: ["explorer", "tests"] }, "/real/dir"), { ok: true, name: "crew", cwd: "/real/dir", roles: ["explorer", "tests"] });
  const solo = resendArgs({ name: "solo", cwd: "/link" }, "/real/dir");
  assert.deepEqual(solo, { ok: true, name: "solo", cwd: "/real/dir" });
  assert.equal("roles" in solo, false);
});

test("resendArgs re-checks the TEAM path rule on the resolved path: a space is refused for a team, fine for Solo", () => {
  const r = resendArgs({ name: "crew", cwd: "/link", roles: ["backend"] }, "/real/my dir");
  assert.deepEqual(r, { ok: false, problems: { dir: "With a team the path may only contain letters, digits and . _ / @ + : = , -" } });
  assert.deepEqual(resendArgs({ name: "solo", cwd: "/link" }, "/real/my dir"), { ok: true, name: "solo", cwd: "/real/my dir" });
});

test("modelOptions: the default comes FIRST, once, whether or not it is on the list; an unknown default is added; no default = the list", () => {
  const list = [OPUS, SONNET, "ollama-cloud/glm-5.3"];
  assert.deepEqual(modelOptions(SONNET, list), [SONNET, OPUS, "ollama-cloud/glm-5.3"], "on the list: moved to the front, not repeated");
  assert.deepEqual(modelOptions(OPUS, list), [OPUS, SONNET, "ollama-cloud/glm-5.3"], "already first stays first");
  assert.deepEqual(modelOptions("x/own-default", list), ["x/own-default", ...list], "off the list: added in front");
  assert.deepEqual(modelOptions(undefined, list), list);
  assert.deepEqual(list, [OPUS, SONNET, "ollama-cloud/glm-5.3"], "the input list is not changed");
});

test("modelsView: a container team has no menus, a hint and NO models even with a deviation picked; unticked again the menus and the models are back", () => {
  let s = applyPreset("small", CAT);
  s = setModel(s, "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS);
  const free = modelsView(true, false, true, s, CAT);
  assert.deepEqual(free, { menus: true, models: { tests: "ollama-cloud/deepseek-v4.1-flash" }, hint: false }, "positive control: without the container the deviation is sent");
  const boxed = modelsView(true, true, true, s, CAT);
  assert.deepEqual(boxed, { menus: false, models: undefined, hint: true });
  assert.deepEqual(modelsView(true, false, true, s, CAT), free, "unticked again: the choice was kept in the picker and comes back");
  assert.deepEqual(s.models, { tests: "ollama-cloud/deepseek-v4.1-flash" }, "ticking the box does not erase the owner's choice");
});

test("modelsView: no model list from the server (old server) = no menus, no models, no hint, container or not; Solo sends no models", () => {
  const s = setModel(applyPreset("small", CAT), "tests", "ollama-cloud/deepseek-v4.1-flash", DEFS);
  assert.deepEqual(modelsView(false, false, true, s, CAT), { menus: false, models: undefined, hint: false });
  assert.deepEqual(modelsView(false, true, true, s, CAT), { menus: false, models: undefined, hint: false });
  assert.deepEqual(modelsView(true, false, false, s, CAT), { menus: true, models: undefined, hint: false }, "no roles picked = Solo");
});
