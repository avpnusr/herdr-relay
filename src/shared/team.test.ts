import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TEAM_ROLE_RE,
  TEAM_MAX_ROLES,
  TEAM_NAME_MAX,
  TEAM_PATH_RE,
  TEAM_LANE_MAX,
  TEAM_MODEL_RE,
  OP_CEILING_MS,
  TEAM_EXTRA_MS,
  TEAM_MS, TEAM_MIN_MS, TEAM_KILL_MS, TEAM_GRACE_MS, TEAM_REFRESH_MS, TEAM_MARGIN_MS,
  TEAM_CEILING, TEAM_POST_RUN_MS,
  TEAM_MODELS_MAX,
  TEAM_WHY,
  validRoleKeys,
  validCatalogRoles,
  validTeamResult,
  validTeamModels,
  teamRequestProblem,
  TEAM_MEMBERS_MAX,
  TEAM_EXTRAS_MAX,
  TEAM_EXTRA_STEP_MS,
  validTeamExtras,
  validTeamExtraModels,
  validLaunchModels,
  TEAM_LAUNCH_MODELS_MAX,
  teamCeiling,
} from "./team.ts";
import { MEMBER_CODES } from "./membersview.ts";

const role = (key: string, o: Partial<{ model: string; lane: string; available: boolean }> = {}) => ({
  key, model: o.model ?? "ollama-cloud/glm-5.3", lane: o.lane ?? "builds", available: o.available ?? true,
});

test("constants", () => {
  assert.equal(TEAM_ROLE_RE.source, "^[a-z][a-z0-9]{0,19}$");
  assert.equal(TEAM_MAX_ROLES, 16, "[lc51] presets need up to 16 roles");
  assert.equal(TEAM_MODELS_MAX, 17, "[lc51] 16 roles + the lead");
  assert.equal(TEAM_WHY.indexOf("model"), TEAM_WHY.indexOf("rate") + 1, "model sits after rate");
  assert.equal(TEAM_NAME_MAX, 41);
  assert.equal(TEAM_PATH_RE.source, "^\\/[A-Za-z0-9._/@+:=,-]*$"); // a RegExp literal keeps the / escaped in .source
  assert.equal(TEAM_LANE_MAX, 200);
  assert.equal(TEAM_MODEL_RE.source, "^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$");
  assert.equal(OP_CEILING_MS + TEAM_EXTRA_MS, 330_000, "team ops run under one 330 s ceiling");
  // the TEAM_* timing constants live HERE (one module, browser-safe): team.ts and lifecycle.ts import them
  assert.equal(TEAM_MS, TEAM_EXTRA_MS);
  assert.equal(TEAM_CEILING, 330_000, "CEILING + TEAM_MS");
  assert.equal(TEAM_MIN_MS, 90_000);
  assert.equal(TEAM_KILL_MS, 2_000);
  assert.equal(TEAM_GRACE_MS, 5_000);
  assert.equal(TEAM_REFRESH_MS, 5_000);
  assert.equal(TEAM_MARGIN_MS, 5_000);
  assert.equal(TEAM_POST_RUN_MS, TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS, "the post-run sum");
  assert.equal(TEAM_POST_RUN_MS, 17_000);
});

test("validRoleKeys: length before elements, pattern, no duplicates", () => {
  assert.deepEqual(validRoleKeys(["backend"]), ["backend"]);
  const nine = Array.from({ length: 9 }, (_, i) => `r${i}`);
  assert.deepEqual(validRoleKeys(nine), nine, "9 ok");
  const ten = Array.from({ length: 10 }, (_, i) => `r${i}`);
  assert.deepEqual(validRoleKeys(ten), ten, "[lc51] 10 ok (Full preset needs 9, cap is 16)");
  const sixteen = Array.from({ length: 16 }, (_, i) => `r${i}`);
  assert.deepEqual(validRoleKeys(sixteen), sixteen, "[lc51] 16 ok");
  assert.equal(validRoleKeys(Array.from({ length: 17 }, (_, i) => `r${i}`)), undefined, "[lc51] 17 refused");
  assert.equal(validRoleKeys([]), undefined, "empty");
  assert.equal(validRoleKeys(Array.from({ length: 10 }, () => 5)), undefined, "10 non-strings refused by the pattern");
  for (const bad of [["a", "a"], ["Backend"], ["1a"], ["a-b"], ["a;b"], ["$(x)"], ["-x"], ["a".repeat(21)], ["a\nb"], ["backend tests"], [""], [5], [null]]) {
    assert.equal(validRoleKeys(bad as unknown[]), undefined, JSON.stringify(bad));
  }
  assert.equal(validRoleKeys("backend" as unknown), undefined, "a string is not an array");
  assert.equal(validRoleKeys(null), undefined);
});

test("[lc51 t4b] the key 'lead' is reserved: a role key 'lead' is refused everywhere", () => {
  assert.equal(validRoleKeys(["lead"]), undefined, "lead is the override key");
  assert.deepEqual(validRoleKeys(["backend"]), ["backend"], "positive control: another key works");
});

test("validCatalogRoles: at most 16 before elements, exact keys, patterns, clean lanes", () => {
  assert.deepEqual(validCatalogRoles([role("backend"), role("architect", { model: "claude-bridge/claude-opus-5-5", lane: "designs" })])!.map((r) => r.key), ["backend", "architect"]);
  assert.equal(validCatalogRoles(Array.from({ length: 17 }, (_, i) => role(`r${i}`))), undefined, "17 entries");
  assert.equal(validCatalogRoles(Array.from({ length: 17 }, () => 5)), undefined, "17 non-objects by LENGTH");
  assert.equal(validCatalogRoles([{ ...role("x"), persona: "x" }]), undefined, "an extra field");
  assert.equal(validCatalogRoles([role("Evil")]), undefined, "the role pattern");
  assert.equal(validCatalogRoles([role("x", { model: "a b" })]), undefined, "a model with a space");
  assert.equal(validCatalogRoles([role("x", { model: "a;b" })]), undefined, "a model with ;");
  assert.equal(validCatalogRoles([role("x", { lane: "a".repeat(201) })]), undefined, "a lane of 201 chars");
  for (const bad of ["\u001b", "\u0000", "\u202e", "\u200b", "\n"]) {
    assert.equal(validCatalogRoles([role("x", { lane: `a${bad}b` })]), undefined, `lane with ${JSON.stringify(bad)}`);
  }
  assert.equal(validCatalogRoles([role("x"), role("x")]), undefined, "duplicate keys");
  assert.equal(validCatalogRoles([role("x", { available: "yes" as unknown as boolean })]), undefined, "a non-boolean available");
  assert.equal(validCatalogRoles([5]), undefined, "a non-object entry");
  assert.equal(validCatalogRoles("x"), undefined, "a non-array");
  assert.equal(validCatalogRoles([{ ...role("x"), model: "" }]), undefined, "an empty model");
});

test("[lc94 B3] validCatalogRoles accepts optional access read/write, refuses anything else", () => {
  assert.deepEqual(validCatalogRoles([{ ...role("backend"), access: "write" }]), [{ ...role("backend"), access: "write" }]);
  assert.deepEqual(validCatalogRoles([{ ...role("reviewer"), access: "read" }]), [{ ...role("reviewer"), access: "read" }]);
  assert.equal(validCatalogRoles([{ ...role("backend"), access: "admin" }]), undefined, "access outside the enum");
  assert.equal(validCatalogRoles([{ ...role("backend"), access: 5 }]), undefined, "non-string access");
  assert.equal(validCatalogRoles([{ ...role("backend"), access: null }]), undefined, "null access");
  assert.equal(validCatalogRoles([{ ...role("backend"), access: undefined }]), undefined, "undefined access is an extra key");
  assert.equal(validCatalogRoles([{ ...role("x"), persona: "x" }]), undefined, "an extra field");
});

test("validTeamResult: started 0..16, at most 16 unique role keys, reason in the enum, no extras", () => {
  assert.deepEqual(validTeamResult({ started: 3, failed: [] }), { started: 3, failed: [] });
  assert.deepEqual(validTeamResult({ started: 0, failed: ["a", "b"], reason: "timeout" }), { started: 0, failed: ["a", "b"], reason: "timeout" });
  assert.deepEqual(validTeamResult({ started: 10, failed: [] }), { started: 10, failed: [] }, "[lc51] 10 is a valid result now");
  assert.deepEqual(validTeamResult({ started: 0, failed: Array.from({ length: 10 }, (_, i) => `r${i}`) }), { started: 0, failed: Array.from({ length: 10 }, (_, i) => `r${i}`) }, "[lc51] 10 failed keys are valid");
  assert.equal(validTeamResult({ started: 17, failed: [] }), undefined, "[lc51] started 17 refused");
  assert.equal(validTeamResult({ started: 0, failed: Array.from({ length: 17 }, (_, i) => `r${i}`) }), undefined, "[lc51] 17 failed keys refused");
  assert.equal(validTeamResult({ started: 1.5, failed: [] }), undefined, "non-integer started");
  assert.equal(validTeamResult({ started: -1, failed: [] }), undefined);
  assert.equal(validTeamResult({ started: 0, failed: ["a", "a"] }), undefined, "duplicate failed keys");
  assert.equal(validTeamResult({ started: 0, failed: ["Evil"] }), undefined, "a bad key shape");
  assert.equal(validTeamResult({ started: 0, failed: [], reason: "nope" }), undefined, "reason outside the enum");
  assert.equal(validTeamResult({ started: 0, failed: [], extra: 1 }), undefined, "an extra key");
  assert.equal(validTeamResult([1]), undefined);
  assert.equal(validTeamResult({ started: 0 }), undefined, "missing failed");
});

test("teamRequestProblem: the team-only name cap and the team-only path rule", () => {
  assert.equal(teamRequestProblem("a".repeat(41), "/a/b"), undefined, "41 ok with a team");
  assert.equal(teamRequestProblem("a".repeat(42), "/a/b"), "name");
  assert.equal(teamRequestProblem("x", "/a/b c"), "path", "a space");
  assert.equal(teamRequestProblem("x", "~/x"), "path");
  assert.equal(teamRequestProblem("x", "/a/b&c"), "path");
  assert.equal(teamRequestProblem("x", "/a/b\nc"), "path");
  assert.equal(teamRequestProblem("x", "/a/b_c-d.e@f+g:h=i,j"), undefined, "every allowed punctuation");
  assert.equal(teamRequestProblem("x", "relative/x"), "path");
});

test("drift guard: the shared patterns equal the script's regexes (the sibling repo)", async () => {
  // resolve the sibling from THIS FILE, never the cwd (the webui service runs from /)
  const lib = resolve(dirname(fileURLToPath(import.meta.url)), "../../herdr-team-setup/lib/herdr-team-lib.sh");
  const has = existsSync(lib);
  if (!has) {
    if (process.env.HW_REQUIRE_DRIFT === "1") assert.ok(false, `HW_REQUIRE_DRIFT=1 but ${lib} is missing`);
    return; // the sibling repo is absent: skipped (G1 sets HW_REQUIRE_DRIFT=1)
  }
  const text = readFileSync(lib, "utf8");
  const re = (name: string): string => {
    const m = new RegExp(`${name}='([^']*)'`).exec(text);
    assert.ok(m, `${name} not found in the lib`);
    return m[1]!;
  };
  assert.equal(re("HT_PATH_RE"), TEAM_PATH_RE.source, "TEAM_PATH_RE drifted from HT_PATH_RE");
  assert.equal(re("HT_MODEL_RE"), TEAM_MODEL_RE.source, "TEAM_MODEL_RE drifted from HT_MODEL_RE");
  const nameRe = re("HT_NAME_RE");
  assert.ok(new RegExp("\\{0,40\\}").test(nameRe), "HT_NAME_RE lost its {0,40}");
  assert.equal(TEAM_NAME_MAX, 41, "TEAM_NAME_MAX = HT_NAME_RE's cap + 1");
  assert.equal(nameRe, "^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$");
});

test("LANE_BAD also catches Zl/Zp and the word-joiner family (m8)", () => {
  for (const bad of ["\u200e", "\u2060", "\u2028", "\u2029"]) {
    assert.equal(validCatalogRoles([role("x", { lane: `a${bad}b` })]), undefined, `lane with U+${bad.codePointAt(0)!.toString(16)}`);
  }
  assert.deepEqual(validCatalogRoles([role("x", { lane: "a normal lane" })])!.map((r) => r.lane), ["a normal lane"]);
});

// --- [lc51] the model-override contract -----------------------------------------------------------

test("[lc51 t4b] the catalogue refuses a role key 'lead'", () => {
  assert.equal(validCatalogRoles([{ key: "lead", model: "m", lane: "l", available: true }]), undefined, "lead is the override key");
  assert.equal(validCatalogRoles([{ key: "reviewer", model: "m", lane: "l", available: true }])?.length, 1, "positive control");
});

test("validTeamModels: shape only, key = lead or in roles, value matches TEAM_MODEL_RE", () => {
  assert.deepEqual(validTeamModels({ lead: "claude-bridge/claude-opus-5-5" }, ["backend"]), { lead: "claude-bridge/claude-opus-5-5" });
  assert.deepEqual(validTeamModels({ backend: "ollama-cloud/glm-5.3" }, ["backend"]), { backend: "ollama-cloud/glm-5.3" });
  assert.equal(validTeamModels({ frontend: "x" }, ["backend"]), undefined, "a key outside roles");
  for (const bad of ["a=b", "a,b", "-x", "a b", " a", "", "+x"]) {
    assert.equal(validTeamModels({ backend: bad }, ["backend"]), undefined, `value ${JSON.stringify(bad)}`);
  }
  assert.equal(validTeamModels({}, ["backend"]), undefined, "empty object");
  const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `r${i}`);
  const entries = (n: number): Record<string, string> => Object.fromEntries(names(n).map((k) => [k, "m"]));
  assert.equal(validTeamModels(entries(18), names(18)), undefined, "18 entries: over the cap although every key is a role (positive control below)");
  assert.deepEqual(validTeamModels(entries(17), names(17)), entries(17), "17 entries ok");
  assert.equal(validTeamModels(5, ["backend"]), undefined, "not an object");
  assert.equal(validTeamModels({ backend: 5 }, ["backend"]), undefined, "a number value");
  assert.equal(validTeamModels({ backend: null }, ["backend"]), undefined, "a null value");
  assert.equal(validTeamModels({ backend: ["m"] }, ["backend"]), undefined, "an array value");
  // prototype keys are never own-enumerable in a JSON parse, but a hostile object may carry them: refuse
  const proto = JSON.parse('{"__proto__": {"x": 1}}');
  assert.equal(validTeamModels(proto, ["__proto__"]), undefined, "__proto__ is not lead and not a role key");
  assert.equal(validTeamModels({ constructor: "x" }, ["backend"]), undefined, "constructor sits in the prototype");
  assert.deepEqual(validTeamModels(JSON.parse('{"backend":"ollama-cloud/glm-5.3"}'), ["backend"]), { backend: "ollama-cloud/glm-5.3" }, "a plain JSON object still passes");
});


// --- [lc94-p13] extras in a team request / result ---------------------------------------------
test("[lc94-p13] extras: validTeamExtras, teamCeiling and TeamResult.extras validation", () => {
  assert.equal(TEAM_EXTRAS_MAX, 24);
  assert.equal(TEAM_MEMBERS_MAX, 24);
  assert.equal(TEAM_EXTRA_STEP_MS, 90_000);
  assert.deepEqual(validTeamExtras(["backend-developer", "my-template"]), ["backend-developer", "my-template"]);
  assert.equal(validTeamExtras([]), undefined);
  assert.equal(validTeamExtras(["backend-developer", "backend-developer"]), undefined);
  assert.equal(validTeamExtras(["Bad Id"]), undefined);
  assert.equal(validTeamExtras(["lead"]), undefined);
  assert.equal(validTeamExtras(["x".repeat(41)]), undefined);
  assert.equal(validTeamExtras("backend-developer"), undefined);
  assert.equal(validTeamExtras(Array.from({ length: 25 }, (_, i) => `t${i}`)), undefined);
  assert.equal(validTeamExtras(Array.from({ length: 24 }, (_, i) => `t${i}`))?.length, 24);
  assert.equal(teamCeiling(0), TEAM_CEILING);
  assert.equal(teamCeiling(1), TEAM_CEILING + 90_000);
  assert.equal(teamCeiling(4), TEAM_CEILING + 360_000);
  // result extras: strict entries and closed codes
  const good = { started: 1, failed: [], extras: [{ id: "backend-developer", ok: true, key: "backend2", confirmed: true }, { id: "my-template", ok: false, code: "model" }] };
  assert.deepEqual(validTeamResult(good), good);
  assert.deepEqual(validTeamResult({ started: 0, failed: [], extras: [{ id: "my-template", ok: false, key: "my2", code: "failed" }] }), { started: 0, failed: [], extras: [{ id: "my-template", ok: false, key: "my2", code: "failed" }] });
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: false }] }), undefined, "failed extra needs code");
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: true, code: "failed" }] }), undefined, "ok extra cannot carry code");
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: true, key: "lead" }] }), undefined, "lead is not a member key");
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: false, code: "nope" }] }), undefined, "code outside MemberCode");
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: false, code: "failed", junk: 1 }] }), undefined);
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [{ id: "x", ok: false, code: "failed" }, { id: "x", ok: true }] }), undefined, "duplicate extra ids");
  assert.equal(validTeamResult({ started: 0, failed: [], extras: "x" }), undefined);
  assert.equal(validTeamResult({ started: 0, failed: [], extras: [] }), undefined, "empty extras is refused");
  assert.deepEqual([...MEMBER_CODES], ["off", "container", "no_lead", "many_leads", "busy", "rate", "cap", "full", "model", "name", "text", "changed", "working", "open_work", "lead", "gone", "start_failed", "not_confirmed", "pane_busy", "pane_text", "failed"]);
});

test("[lc130-c] validTeamExtraModels: one model per extra at start, only ids in the extras list, wins over extraModel", () => {
  assert.deepEqual(validTeamExtraModels({ "backend-developer": "anthropic/m", "my-template": "ollama-cloud/glm-5.3" }, ["backend-developer", "my-template"]), { "backend-developer": "anthropic/m", "my-template": "ollama-cloud/glm-5.3" });
  assert.deepEqual(validTeamExtraModels({ "my-template": "anthropic/m" }, ["backend-developer", "my-template"]), { "my-template": "anthropic/m" });
  for (const bad of [
    {}, { "my-template": "anthropic/m", other: "anthropic/m" }, { "my-template": "" }, { "my-template": "bad model" }, { "my-template": 5 },
    { lead: "anthropic/m" }, [], "x", null, { "my-template": "anthropic/m", junk: 1 },
    Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`t${i}`, "anthropic/m"])),
  ]) {
    assert.equal(validTeamExtraModels(bad, ["my-template"]), undefined, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(validTeamExtraModels({ "my-template": "anthropic/m" }, undefined), undefined, "refused without extras");
  assert.equal(validTeamExtraModels({ "my-template": "anthropic/m" }, []), undefined, "refused with an empty extras list");
  // [lc130-c correction] a specialists-only team may name only the lead's model
  assert.deepEqual(validTeamModels({ lead: "anthropic/m" }, []), { lead: "anthropic/m" });
  assert.equal(validTeamModels({ reviewer: "anthropic/m" }, []), undefined);
  assert.equal(validTeamModels({ lead: "anthropic/m", reviewer: "anthropic/m" }, []), undefined);
  assert.equal(validTeamModels({}, []), undefined);
});

test("[lc130-c] TeamResult.models: LaunchedModel parser states, got consistency, caps and result round-trip", () => {
  assert.deepEqual(TEAM_LAUNCH_MODELS_MAX, 25);
  const good = { started: 2, failed: [], models: [{ key: "lead", want: "anthropic/m", got: "anthropic/m", state: "same" }, { key: "reviewer", want: "anthropic/m", got: "local/l", state: "different" }, { key: "solo", want: "local/l", state: "not_reported" }] };
  assert.deepEqual(validTeamResult(good), good);
  assert.deepEqual(validTeamResult({ started: 0, failed: [], models: [] }), { started: 0, failed: [], models: [] }, "an empty list is valid");
  for (const models of [
    "x", null, [null],
    [{ key: "lead", want: "anthropic/m", state: "same" }],
    [{ key: "lead", want: "anthropic/m", got: "anthropic/m", state: "different" }],
    [{ key: "lead", want: "anthropic/m", got: "local/l", state: "same" }],
    [{ key: "lead", want: "anthropic/m", got: "bad ref", state: "not_reported" }],
    [{ key: "bad key", want: "anthropic/m", state: "not_reported" }],
    [{ key: "lead", want: "bad ref", state: "not_reported" }],
    [{ key: "lead", want: "anthropic/m", state: "ok" }],
    [{ key: "lead", want: "anthropic/m", state: "not_reported", x: 1 }],
    [{ key: "lead", want: "anthropic/m", state: "not_reported" }, { key: "lead", want: "local/l", state: "not_reported" }],
  ]) {
    assert.equal(validTeamResult({ started: 1, failed: [], models }), undefined, JSON.stringify(models));
  }
  assert.equal(validTeamResult({ started: 1, failed: [], models: Array.from({ length: 26 }, (_, i) => ({ key: `r${i}`, want: "anthropic/m", state: "not_reported" })) }), undefined, "26 rows refused");
  assert.equal(validTeamResult({ started: 1, failed: [], models: Array.from({ length: 25 }, (_, i) => ({ key: `r${i}`, want: "anthropic/m", state: "not_reported" })) })?.models?.length, 25);
});
