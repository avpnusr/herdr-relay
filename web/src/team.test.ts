import { test } from "node:test";
import assert from "node:assert/strict";
import type { TeamRole } from "../../src/shared/team.ts";
import {
  closeOnDone, confirmView, labelLines, resendArgs, modelFamily, modelLabel, pickedRoles, pickerInit, resetToSuggestion, rolesSummary, setAnswers, teamResultText, toggleRole,
} from "./team.ts";

const role = (key: string, model: string, available = true): TeamRole => ({ key, model, lane: `${key} lane`, available });
// the spec sketch catalogue: the models of the real table (explorer, backend and tests run on "other" models)
const CAT: TeamRole[] = [
  role("explorer", "ollama-cloud/glm-5.3-flash"), role("planner", "claude-bridge/claude-sonnet-5-5"), role("architect", "claude-bridge/claude-opus-5-5"),
  role("backend", "ollama-cloud/glm-5.3"), role("frontend", "claude-bridge/claude-sonnet-5-5"), role("tests", "ollama-cloud/minimax-m3.1"),
  role("reviewer", "claude-bridge/claude-opus-5-5"), role("secrev", "claude-bridge/claude-opus-5-5"), role("debugger", "ollama-cloud/glm-5.3-flash"),
];
const SKETCH = { job: "feature" as const, touches: ["backend", "ui", "data", "security"] as ("backend" | "ui" | "data" | "security")[], length: "days" as const };

test("pickerInit: nothing answered, nothing picked, not touched, no suggestion", () => {
  assert.deepEqual(pickerInit(), { answers: { touches: [] }, selected: [], touched: false });
});

test("no suggestion until the job AND the length are set; touches may stay empty", () => {
  let s = pickerInit();
  s = setAnswers(s, { job: "feature" }, CAT);
  assert.equal(s.suggestion, undefined);
  assert.deepEqual(s.selected, []);
  s = setAnswers(s, { length: "days" }, CAT);
  assert.ok(s.suggestion !== undefined);
  assert.deepEqual(s.selected, s.suggestion!.picks.map((p) => p.key), "untouched: the selection follows the suggestion");
  assert.deepEqual(s.answers.touches, []);
});

test("untouched: changing an answer changes the selection (the suggestion is recomputed)", () => {
  let s = setAnswers(pickerInit(), { job: "feature", length: "days" }, CAT);
  const before = s.selected;
  s = setAnswers(s, { job: "fix", length: "hours" }, CAT);
  assert.notDeepEqual(s.selected, before);
  assert.deepEqual(s.selected, ["explorer", "backend", "tests"]);
  s = setAnswers(s, { touches: ["ui"] }, CAT);
  assert.ok(s.selected.includes("frontend"));
});

test("after a toggle the selection never moves with the answers, but the NEW suggestion is available", () => {
  let s = setAnswers(pickerInit(), { ...SKETCH }, CAT);
  s = toggleRole(s, "debugger", CAT);
  assert.equal(s.touched, true);
  assert.ok(s.selected.includes("debugger"));
  const mine = s.selected;
  s = setAnswers(s, { job: "fix", length: "hours", touches: [] }, CAT);
  assert.deepEqual(s.selected, mine, "the owner's selection is kept");
  assert.deepEqual(s.suggestion!.picks.map((p) => p.key), ["explorer", "backend", "tests"], "the new suggestion is shown");
});

test("resetToSuggestion restores the suggestion and clears `touched`", () => {
  let s = setAnswers(pickerInit(), { ...SKETCH }, CAT);
  const suggested = s.selected;
  s = toggleRole(s, "explorer", CAT);
  s = toggleRole(s, "debugger", CAT);
  s = resetToSuggestion(s, CAT);
  assert.deepEqual([s.selected, s.touched], [suggested, false]);
  s = setAnswers(s, { job: "fix", length: "hours", touches: [] }, CAT);
  assert.deepEqual(s.selected, ["explorer", "backend", "tests"], "following the suggestion again");
  assert.deepEqual(resetToSuggestion(pickerInit(), CAT).selected, [], "no suggestion yet: reset empties the picks");
});

test("toggling an unavailable or unknown key does nothing (not even `touched`)", () => {
  const cat = CAT.map((r) => (r.key === "debugger" ? { ...r, available: false } : r));
  const s = setAnswers(pickerInit(), { ...SKETCH }, cat);
  for (const key of ["debugger", "nope", "__proto__", "constructor", ""]) assert.deepEqual(toggleRole(s, key, cat), s, key);
});

test("a toggle removes a picked role and adds an unpicked one", () => {
  let s = setAnswers(pickerInit(), { ...SKETCH }, CAT);
  assert.ok(s.selected.includes("tests"));
  s = toggleRole(s, "tests", CAT);
  assert.ok(!s.selected.includes("tests"));
  s = toggleRole(s, "tests", CAT);
  assert.ok(s.selected.includes("tests"));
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

test("modelLabel is the last path segment; modelFamily matches opus / sonnet / other", () => {
  assert.equal(modelLabel("claude-bridge/claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(modelLabel("ollama-cloud/glm-5.3-flash"), "glm-5.3-flash");
  assert.equal(modelLabel("plain"), "plain");
  assert.equal(modelFamily("claude-bridge/claude-opus-5-5"), "opus");
  assert.equal(modelFamily("claude-bridge/claude-sonnet-5-5"), "sonnet");
  assert.equal(modelFamily("ollama-cloud/glm-5.3-flash"), "other");
  assert.equal(modelFamily("CLAUDE-OPUS"), "opus");
});

test("confirmView: the lead is counted (workers + 1), the exact text with the tally, 3 / 2 / 3 for the spec sketch", () => {
  const eight = ["explorer", "planner", "architect", "backend", "frontend", "tests", "reviewer", "secrev"];
  assert.deepEqual(confirmView(eight, CAT), {
    agents: 9,
    text: "Start 9 agents (the lead + 8 workers)? Models: Opus x3, Sonnet x2, other x3 (+ the lead). They cost money while they work.",
  });
});

test("confirmView with ONE worker is singular", () => {
  assert.deepEqual(confirmView(["backend"], CAT), {
    agents: 2,
    text: "Start 2 agents (the lead + 1 worker)? Models: Opus x0, Sonnet x0, other x1 (+ the lead). They cost money while they work.",
  });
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

test("labelLines: `Suggested: <label>` once there is a suggestion, `Your pick: <label>` once a chip was touched", () => {
  let s = pickerInit();
  assert.deepEqual(labelLines(s, CAT), []);
  s = setAnswers(s, { ...SKETCH }, CAT);
  assert.deepEqual(labelLines(s, CAT), ["Suggested: Custom (8 workers)"]);
  s = toggleRole(s, "secrev", CAT);
  assert.deepEqual(labelLines(s, CAT), ["Suggested: Custom (8 workers)", "Your pick: Custom (7 workers)"]);
  const solo = toggleRole(pickerInit(), "tests", CAT);
  assert.deepEqual(labelLines(solo, CAT), ["Your pick: Custom (1 worker)"]);
  let none = setAnswers(pickerInit(), { job: "fix", length: "hours" }, CAT);
  for (const k of ["explorer", "backend", "tests"]) none = toggleRole(none, k, CAT);
  assert.equal(labelLines(none, CAT).at(-1), "Your pick: Solo", "all unticked: Solo");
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

test("rolesSummary: the closed fold's one line [lc46 U5]", () => {
  assert.equal(rolesSummary([]), "Roles (0)");
  assert.equal(rolesSummary(["lead"]), "Roles (1): lead");
  assert.equal(rolesSummary(["lead", "backend", "tests"]), "Roles (3): lead, backend, tests");
});
