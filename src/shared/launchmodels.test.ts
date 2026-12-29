// [lc130-c] The one model resolver: every row of the design table and each rule below it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_SOURCE, MODEL_PROBLEMS, DEFAULT_MODEL_DEFAULT, containerTeamRefused, resolveLaunch, splitLaunchRef, validModelDefault, validLaunchRef, type LaunchSlot, type ModelDefault } from "./launchmodels.ts";
import { validLaunchModels } from "./team.ts";
import type { ModelList } from "./models.ts";

const RELAY = "local/llama-3:8b";
const CHOICE = "anthropic/claude-sonnet-5-6";
const PRESET = "claude-bridge/claude-opus-5-6";
const BUILTIN = "claude-bridge/claude-sonnet-5-6";
const TEMPLATE = "ollama-cloud/glm-5.3-flash";
const GONE = "anthropic/gone-model";

const UNSET: ModelDefault = { mode: "unset" };
const PI: ModelDefault = { mode: "pi" };
const MODEL: ModelDefault = { mode: "model", ref: RELAY };

const list = (over: Partial<ModelList> = {}): ModelList => ({
  default: { p: "anthropic", id: "claude-sonnet-5-6" },
  providers: [],
  models: [
    { p: "anthropic", id: "claude-sonnet-5-6", name: "Sonnet" },
    { p: "claude-bridge", id: "claude-opus-5-6", name: "Opus" },
    { p: "claude-bridge", id: "claude-sonnet-5-6", name: "Bridge Sonnet" },
    { p: "ollama-cloud", id: "glm-5.3-flash", name: "GLM" },
    { p: "local", id: "llama-3:8b", name: "Llama" },
    { p: "Twin", id: "m", name: "A" },
    { p: "twin", id: "M", name: "B" },
  ],
  ...over,
});
const PI_REF = "anthropic/claude-sonnet-5-6";

const slot = (over: Partial<LaunchSlot>): LaunchSlot => ({ key: "lead", kind: "lead", ...over });
/** list: omitted = the fixture list, null = no list at all. */
const one = (d: ModelDefault, s: LaunchSlot, extra: { list?: ModelList | null; stale?: true; container?: true } = {}) => {
  const l = extra.list === undefined ? list() : extra.list === null ? undefined : extra.list;
  return resolveLaunch({ default: d, slots: [s], ...(l !== undefined ? { list: l } : {}), ...(extra.stale !== undefined ? { stale: extra.stale } : {}), ...(extra.container !== undefined ? { container: extra.container } : {}) })[0]!;
};

test("[lc130-c] resolver table: lead and roles = choice > preset > (unset: role table | pi: pi's listed default | model: relay ref)", () => {
  const full = { key: "backend", kind: "role" as const, choice: CHOICE, preset: PRESET, builtin: BUILTIN };
  // unset
  assert.deepEqual(one(UNSET, full), { key: "backend", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(UNSET, { ...full, choice: undefined }), { key: "backend", ref: PRESET, source: "preset" });
  assert.deepEqual(one(UNSET, { ...full, choice: undefined, preset: undefined }), { key: "backend", ref: BUILTIN, source: "builtin" });
  // pi: pi's listed default as an exact ref
  assert.deepEqual(one(PI, full), { key: "backend", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(PI, { ...full, choice: undefined }), { key: "backend", ref: PRESET, source: "preset" });
  assert.deepEqual(one(PI, { ...full, choice: undefined, preset: undefined }), { key: "backend", ref: PI_REF, source: "pi" });
  // model: the relay ref
  assert.deepEqual(one(MODEL, full), { key: "backend", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(MODEL, { ...full, choice: undefined }), { key: "backend", ref: PRESET, source: "preset" });
  assert.deepEqual(one(MODEL, { ...full, choice: undefined, preset: undefined }), { key: "backend", ref: RELAY, source: "relay" });
  // lead uses the same order
  assert.deepEqual(one(MODEL, slot({ choice: undefined, preset: undefined, builtin: BUILTIN })), { key: "lead", ref: RELAY, source: "relay" });
});

test("[lc130-c] resolver table: specialists at start = choice > template > (unset: as today no model | pi: pi default | model: relay ref)", () => {
  const s: LaunchSlot = { key: "reviewer", kind: "specialist", choice: CHOICE, template: TEMPLATE };
  assert.deepEqual(one(UNSET, s), { key: "reviewer", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(UNSET, { ...s, choice: undefined }), { key: "reviewer", ref: TEMPLATE, source: "template" });
  assert.deepEqual(one(UNSET, { ...s, choice: undefined, template: undefined }), { key: "reviewer", source: "builtin" });
  assert.deepEqual(one(PI, s), { key: "reviewer", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(PI, { ...s, choice: undefined }), { key: "reviewer", ref: TEMPLATE, source: "template" });
  assert.deepEqual(one(PI, { ...s, choice: undefined, template: undefined }), { key: "reviewer", ref: PI_REF, source: "pi" });
  assert.deepEqual(one(MODEL, s), { key: "reviewer", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(MODEL, { ...s, choice: undefined }), { key: "reviewer", ref: TEMPLATE, source: "template" });
  assert.deepEqual(one(MODEL, { ...s, choice: undefined, template: undefined }), { key: "reviewer", ref: RELAY, source: "relay" });
  // [lc130-c correction] pi/model refuse a missing model with no_default when pi has no default
  const none = list({ default: { p: "unknown", id: "unknown" } });
  assert.deepEqual(one(PI, { ...s, choice: undefined, template: undefined }, { list: none }), { key: "reviewer", source: "pi", problem: "no_default" });
});

test("[lc130-c] resolver table: member added later = choice > template > (unset and pi: pi default as today | model: relay ref)", () => {
  const s: LaunchSlot = { key: "reviewer", kind: "member", choice: CHOICE, template: TEMPLATE };
  for (const d of [UNSET, PI]) {
    assert.deepEqual(one(d, s), { key: "reviewer", ref: CHOICE, source: "choice" });
    assert.deepEqual(one(d, { ...s, choice: undefined }), { key: "reviewer", ref: TEMPLATE, source: "template" });
    assert.deepEqual(one(d, { ...s, choice: undefined, template: undefined }), { key: "reviewer", ref: PI_REF, source: "pi" });
  }
  assert.deepEqual(one(MODEL, s), { key: "reviewer", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(MODEL, { ...s, choice: undefined }), { key: "reviewer", ref: TEMPLATE, source: "template" });
  assert.deepEqual(one(MODEL, { ...s, choice: undefined, template: undefined }), { key: "reviewer", ref: RELAY, source: "relay" });
  const none = list({ default: { p: "unknown", id: "unknown" } });
  assert.deepEqual(one(UNSET, { ...s, choice: undefined, template: undefined }, { list: none }), { key: "reviewer", source: "pi", problem: "no_default" });
});

test("[lc130-c] resolver table: Solo = choice > no flag (unset), expected pi default (pi), relay ref (model)", () => {
  const s: LaunchSlot = { key: "solo", kind: "solo", choice: CHOICE };
  assert.deepEqual(one(UNSET, s), { key: "solo", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(UNSET, { key: "solo", kind: "solo" }), { key: "solo", source: "builtin" });
  assert.deepEqual(one(PI, s), { key: "solo", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(PI, { key: "solo", kind: "solo" }), { key: "solo", ref: PI_REF, source: "pi" }, "expected at start; no flag is sent for source pi");
  assert.deepEqual(one(PI, { key: "solo", kind: "solo" }, { list: list({ default: { p: "unknown", id: "unknown" } }) }), { key: "solo", source: "pi" }, "pi decides at start without a known default, never a blocking problem");
  assert.deepEqual(one(MODEL, s), { key: "solo", ref: CHOICE, source: "choice" });
  assert.deepEqual(one(MODEL, { key: "solo", kind: "solo" }), { key: "solo", ref: RELAY, source: "relay" });
});

test("[lc130-c] resolver table: container = as today (unset), team refused with a reason (pi/model), Solo uses pi's default inside", () => {
  const lead = slot({ key: "lead", kind: "lead", choice: CHOICE, preset: PRESET, builtin: BUILTIN });
  // unset: the role table as v0.6.0, no choice
  assert.deepEqual(one(UNSET, lead, { container: true }), { key: "lead", ref: BUILTIN, source: "builtin" });
  assert.deepEqual(one(UNSET, { key: "solo", kind: "solo", choice: CHOICE }, { container: true }), { key: "solo", source: "builtin" });
  // pi/model: a container team is refused by the caller with a reason
  assert.equal(containerTeamRefused(UNSET), false);
  assert.equal(containerTeamRefused(PI), true);
  assert.equal(containerTeamRefused(MODEL), true);
  // Solo inside a container under pi/model: no flag, pi's default inside the container is not the host list default
  assert.deepEqual(one(PI, { key: "solo", kind: "solo", choice: CHOICE }, { container: true }), { key: "solo", source: "pi" });
  assert.deepEqual(one(MODEL, { key: "solo", kind: "solo" }, { container: true }), { key: "solo", source: "pi" });
  assert.equal(containerTeamRefused(UNSET), false, "unset keeps container teams");
});

test("[lc130-c] rule: a chosen or saved model that is gone stays in its slot, marked; it is never dropped or replaced in any mode", () => {
  for (const d of [UNSET, PI, MODEL]) {
    assert.deepEqual(one(d, slot({ choice: GONE, preset: PRESET, builtin: BUILTIN })), { key: "lead", ref: GONE, source: "choice", problem: "not_listed" }, "choice is never replaced by preset");
    assert.deepEqual(one(d, slot({ preset: GONE, builtin: BUILTIN })), { key: "lead", ref: GONE, source: "preset", problem: "not_listed" }, "preset is never replaced by the default");
    assert.deepEqual(one(d, { key: "solo", kind: "solo", choice: GONE }), { key: "solo", ref: GONE, source: "choice", problem: "not_listed" }, "Solo choice blocks Start");
    assert.deepEqual(one(d, { key: "reviewer", kind: "member", template: GONE }), { key: "reviewer", ref: GONE, source: "template", problem: "not_listed" }, "a saved template model blocks Start");
    assert.deepEqual(one(d, { key: "reviewer", kind: "specialist", template: GONE }), { key: "reviewer", ref: GONE, source: "template", problem: "not_listed" });
  }
  assert.deepEqual(one(MODEL, slot({ builtin: BUILTIN }), { list: list({ models: [{ p: "anthropic", id: "claude-sonnet-5-6", name: "Sonnet" }] }) }), { key: "lead", ref: RELAY, source: "relay", problem: "not_listed" }, "a gone relay ref stays marked");
  assert.deepEqual(one(MODEL, slot({}), { list: null }), { key: "lead", ref: RELAY, source: "relay", problem: "not_checked" }, "no list = not checked");
  assert.deepEqual(one(PI, slot({}), { stale: true }), { key: "lead", ref: PI_REF, source: "pi", problem: "not_checked" }, "a stale list = not checked");
});

test("[lc130-c] rule: with pi or model a missing model is refused (no_default); unset keeps the role table and its warning", () => {
  const none = list({ default: { p: "unknown", id: "unknown" } });
  assert.deepEqual(one(PI, slot({ builtin: BUILTIN }), { list: none }), { key: "lead", source: "pi", problem: "no_default" });
  assert.deepEqual(one(PI, slot({ builtin: BUILTIN }), { list: list({ default: undefined }) }), { key: "lead", source: "pi", problem: "no_default" });
  // unset: an unlisted role-table model still starts, no problem (today's warning stays the catalogue's available flag)
  assert.deepEqual(one(UNSET, slot({ builtin: BUILTIN }), { list: list({ models: [] }) }), { key: "lead", ref: BUILTIN, source: "builtin" });
  assert.deepEqual(one(UNSET, slot({ builtin: BUILTIN }), { list: null }), { key: "lead", ref: BUILTIN, source: "builtin" });
  assert.deepEqual(one(UNSET, slot({ builtin: "bad provider/x" }), { list: list() }), { key: "lead", ref: "bad provider/x", source: "builtin" });
});

test("[lc130-c] rules: bad_id, twin, not_listed, not_checked; split at the first slash; exact row required", () => {
  // splitLaunchRef: first slash, both sides non-empty
  assert.deepEqual(splitLaunchRef("provider.b/with/slash"), { provider: "provider.b", id: "with/slash" });
  assert.deepEqual(splitLaunchRef("local/llama-3:8b"), { provider: "local", id: "llama-3:8b" });
  for (const bad of ["", "noslash", "/id", "provider/", 5 as unknown as string, null as unknown as string]) assert.equal(splitLaunchRef(bad), undefined, JSON.stringify(bad));
  assert.equal(validLaunchRef("provider.b/with/slash"), true);
  for (const bad of ["", "noslash", "/id", "provider/", "bad provider/x", "local/bad id", "local/" + "x".repeat(101)]) assert.equal(validLaunchRef(bad), false, bad);
  // problems
  const p = (choice: string, l: ModelList | null = list(), stale?: true) => one(UNSET, slot({ choice }), { list: l, ...(stale ? { stale } : {}) });
  assert.equal(p("bad provider/x").problem, "bad_id");
  assert.equal(p("nope").problem, "bad_id");
  assert.equal(p("anthropic/gone").problem, "not_listed");
  assert.equal(p("ANTHROPIC/CLAUDE-SONNET-5-6").problem, "not_listed", "wrong case is no exact row");
  assert.equal(p("Twin/m").problem, "twin", "case-only twins are refused even when the exact row exists");
  assert.equal(p("anthropic/claude-sonnet-5-6").problem, undefined);
  assert.equal(p("provider.b/with/slash", list({ models: [{ p: "provider.b", id: "with/slash", name: "S" }] })).problem, undefined, "slash inside the id is fine");
  assert.equal(p("anthropic/claude-sonnet-5-6", null).problem, "not_checked");
  assert.equal(p("anthropic/claude-sonnet-5-6", list(), true).problem, "not_checked");
  assert.deepEqual([...MODEL_PROBLEMS], ["not_listed", "twin", "bad_id", "no_default", "not_checked"]);
  assert.deepEqual([...MODEL_SOURCE], ["choice", "preset", "template", "relay", "pi", "builtin"]);
});

test("[lc130-c] pi default: unknown/unknown or unlisted counts as no default; Solo pi stays no flag", () => {
  for (const l of [
    list({ default: { p: "unknown", id: "unknown" } }),
    list({ default: undefined }),
    list({ default: { p: "anthropic", id: "gone" } }),
    list({ default: { p: "Twin", id: "m" } }),
  ]) {
    assert.deepEqual(one(PI, slot({}), { list: l }), { key: "lead", source: "pi", problem: "no_default" }, JSON.stringify(l.default));
    assert.deepEqual(one(PI, { key: "solo", kind: "solo" }, { list: l }), { key: "solo", source: "pi" }, "Solo never blocks, passes no flag");
  }
});

test("[lc130-c] ModelDefault validation: three strict modes, frozen, audit mode only; default is unset", () => {
  assert.deepEqual(DEFAULT_MODEL_DEFAULT, { mode: "unset" });
  assert.throws(() => ((DEFAULT_MODEL_DEFAULT as { mode: string }).mode = "pi"), "frozen");
  assert.deepEqual(validModelDefault({ mode: "unset" }), { mode: "unset" });
  assert.deepEqual(validModelDefault({ mode: "pi" }), { mode: "pi" });
  assert.deepEqual(validModelDefault({ mode: "model", ref: RELAY }), { mode: "model", ref: RELAY });
  assert.deepEqual(validModelDefault({ mode: "model", ref: "provider.b/with/slash" }), { mode: "model", ref: "provider.b/with/slash" });
  const ok = validModelDefault({ mode: "model", ref: RELAY })!;
  assert.throws(() => ((ok as { ref: string }).ref = "x/y"), "validated value is frozen");
  for (const bad of [null, undefined, "unset", 5, [], { mode: "unset", ref: RELAY }, { mode: "pi", x: 1 }, { mode: "model" }, { mode: "model", ref: "" }, { mode: "model", ref: "nope" }, { mode: "model", ref: "bad provider/x" }, { mode: "model", ref: 5 }, { mode: "other" }, { other: "pi" }, { ref: RELAY }]) {
    assert.equal(validModelDefault(bad), undefined, JSON.stringify(bad));
  }
});

test("[lc130-c] validLaunchModels (LaunchedModel parser): exact states and refs, got consistency, unique keys", () => {
  const good = { key: "lead", want: CHOICE, got: CHOICE, state: "same" };
  assert.deepEqual(validLaunchModels([good]), [good]);
  assert.deepEqual(validLaunchModels([{ key: "backend", want: CHOICE, got: RELAY, state: "different" }, { key: "solo", want: RELAY, state: "not_reported" }]), [{ key: "backend", want: CHOICE, got: RELAY, state: "different" }, { key: "solo", want: RELAY, state: "not_reported" }]);
  assert.deepEqual(validLaunchModels([]), []);
  for (const bad of [
    "x", [null], [{ key: "lead", want: CHOICE, state: "not_reported", got: CHOICE }], [{ key: "lead", want: CHOICE, state: "same" }],
    [{ key: "lead", want: CHOICE, got: RELAY, state: "same" }], [{ key: "lead", want: CHOICE, got: CHOICE, state: "different" }],
    [{ key: "lead", want: CHOICE, got: "bad ref", state: "different" }], [{ key: "lead", want: "bad ref", state: "not_reported" }],
    [{ key: "Bad Key", want: CHOICE, state: "not_reported" }], [{ key: "lead", want: CHOICE, state: "ok" }],
    [{ key: "lead", want: CHOICE, state: "not_reported", extra: 1 }],
    [{ key: "lead", want: CHOICE, state: "same", got: CHOICE }, { key: "lead", want: CHOICE, state: "same", got: CHOICE }],
    Array.from({ length: 26 }, (_, i) => ({ key: `r${i}`, want: CHOICE, state: "not_reported" })),
  ]) {
    assert.equal(validLaunchModels(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(validLaunchModels(Array.from({ length: 25 }, (_, i) => ({ key: `r${i}`, want: CHOICE, state: "not_reported" })))?.length, 25, "lead + 24 members");
});
