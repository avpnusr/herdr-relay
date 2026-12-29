// [lc130-u1] What the launch screen shows is what starts: the slots, what blocks, the wire, Built-in mix, the load text and the result lines.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { TeamRole } from "../../src/shared/team.ts";
import type { ModelDefault } from "../../src/shared/launchmodels.ts";
import { parseModelList } from "../../src/shared/models.ts";
import { parseClientMsg, type ClientMsg } from "../../src/shared/protocol.ts";
import type { TemplateChoice } from "./memberadd.ts";
import { unlistedStandard, type LaunchContext,
  blocks, confirmView, isMix, loadLines, PRESET_CARDS, planWire, presetOf, problemText, resultModels, setModel, setModelForAll, soloPlan, sourceText, teamPlan, toggleMix,
  type PickerState,
} from "./team.ts";
import "./settingsstore.ts";
import { pushSettings } from "./settingstest.ts";
import { applySaved, presetFrom } from "./teampresets.ts";
import { adding, chooseTemplate, checkAdd, discardAdd, openAdd, openTemplate } from "./memberadd.ts";
import { applyServerMsg, dismissProgress, launched, resetOnLogout, sendNewSession, setTransport } from "./store.ts";

const role = (key: string, model = `p/${key}`): TeamRole => ({ key, lane: key, available: true, model } as TeamRole);
const catalog = [role("backend"), role("tests"), role("reviewer")];
const list = parseModelList({ default: { p: "p", id: "pi" }, providers: [], models: ["pi", "relay", "lead", "backend", "tests", "mine", "own"].map((id) => ({ p: "p", id, name: id })) })!;
const UNSET: ModelDefault = { mode: "unset" };
const PI: ModelDefault = { mode: "pi" };
const RELAY: ModelDefault = { mode: "model", ref: "p/relay" };
const builtin = { id: "b-doc", name: "Docs", role: "Writer", avatar: "owl", model: "p/table", access: "write" } as unknown as TemplateChoice;
const personal = { id: "t-own", name: "Own", role: "Own", avatar: "owl", model: "p/own", access: "write", rev: 1 } as unknown as TemplateChoice;
const picked = (models: Record<string, string> = {}, saved?: Record<string, string>): PickerState => ({ selected: ["backend", "tests"], models, ...(saved ? { saved } : {}) });
const refs = (m: Map<string, { ref?: string; source: string }>) => Object.fromEntries([...m].map(([k, e]) => [k, `${e.ref ?? "-"} ${e.source}`]));

let sent: ClientMsg[];
beforeEach(() => { resetOnLogout(); sent = []; setTransport({ send: (m) => { sent.push(m); return true; } }); discardAdd(); });

test("team plan: choice > saved preset > the chosen default > the role table, per mode", () => {
  const state = picked({ backend: "p/mine", lead: "p/own" }, { lead: "p/own" });
  assert.deepEqual(refs(teamPlan({ def: UNSET, list }, state, catalog, "p/lead").team), { lead: "p/own preset", backend: "p/mine choice", tests: "p/tests builtin" });
  assert.deepEqual(refs(teamPlan({ def: PI, list }, picked(), catalog, "p/lead").team), { lead: "p/pi pi", backend: "p/pi pi", tests: "p/pi pi" });
  assert.deepEqual(refs(teamPlan({ def: RELAY, list }, picked({ tests: "p/mine" }), catalog, "p/lead").team), { lead: "p/relay relay", backend: "p/relay relay", tests: "p/mine choice" });
});

test("specialists: a built-in's table model counts only while unset; a personal template's model always; one model for all wins", () => {
  const none: PickerState = { selected: [], models: {} };
  const of = (def: ModelDefault, s = none) => refs(teamPlan({ def, list }, s, catalog, "p/lead", [builtin, personal]).extras);
  assert.deepEqual(of(UNSET), { "b-doc": "p/table template", "t-own": "p/own template" });
  assert.deepEqual(of(RELAY), { "b-doc": "p/relay relay", "t-own": "p/own template" });
  assert.deepEqual(of(PI), { "b-doc": "p/pi pi", "t-own": "p/own template" });
  assert.deepEqual(of(RELAY, { ...none, extraModel: "p/mine" }), { "b-doc": "p/mine choice", "t-own": "p/mine choice" });
  assert.deepEqual(refs(teamPlan({ def: RELAY, list }, none, catalog, "p/lead", [builtin]).team), { lead: "p/relay relay" }, "specialists only: the lead still gets the model");
  assert.equal(teamPlan({ def: UNSET, list }, none, catalog, "p/lead", [builtin]).team.size, 0, "as today: a plain pi as lead");
});

test("what blocks Start: a gone choice or preset in every mode, a missing default only once a default is chosen, never a missing list by itself", () => {
  const plan = (def: ModelDefault, s: PickerState, l = list) => [...teamPlan({ def, list: l }, s, catalog, "p/lead").team].filter(([, e]) => blocks(e, def)).map(([k]) => k);
  assert.deepEqual(plan(UNSET, picked({ backend: "p/gone" }, { backend: "p/gone" })), ["backend"]);
  assert.deepEqual(plan(UNSET, picked()), [], "the role table starts as in v0.6.0, listed or not");
  assert.deepEqual(plan({ mode: "model", ref: "p/gone" }, picked()), ["lead", "backend", "tests"]);
  assert.deepEqual(plan(PI, picked(), parseModelList({ providers: [], models: [] })!), ["lead", "backend", "tests"]);
  const unread = [...teamPlan({ def: RELAY }, picked(), catalog, "p/lead").team.values()];
  assert.ok(unread.every((e) => e.ref === "p/relay" && !blocks(e, RELAY)), "no list: the server checks");
  const e = teamPlan({ def: PI }, picked(), catalog, "p/lead").team.get("lead")!;
  assert.equal(blocks(e, PI), true, "pi's default cannot be named before the list is read");
  assert.match(problemText(e, false), /Waiting for pi's model list/);
  assert.match(problemText(e, true), /no default model/i);
});

test("solo: unset sends only the choice; pi sends none and says what is expected; a chosen model is sent as the Relay default", () => {
  assert.equal(soloPlan({ def: UNSET, list }, undefined).ref, undefined);
  const pi = soloPlan({ def: PI, list }, undefined);
  assert.deepEqual([pi.source, pi.ref, blocks(pi, PI, false)], ["pi", "p/pi", false]);
  assert.equal(soloPlan({ def: RELAY, list }, undefined).ref, "p/relay");
  assert.equal(soloPlan({ def: RELAY, list, container: true }, undefined).ref, undefined);
});

test("the wire once a default is chosen: an exact ref for the lead, every role and every specialist", () => {
  const plan = teamPlan({ def: RELAY, list }, picked({ tests: "p/mine" }), catalog, "p/lead", [builtin, personal]);
  const wire = planWire(plan);
  assert.deepEqual(wire, { models: { lead: "p/relay", backend: "p/relay", tests: "p/mine" }, extraModels: { "b-doc": "p/relay", "t-own": "p/own" } });
  assert.equal(sendNewSession("w", "/tmp/x", ["backend", "tests"], undefined, wire.models, undefined, ["b-doc", "t-own"], wire.extraModels), true);
  const msg = sent.at(-1)!;
  assert.deepEqual((msg as { team?: unknown }).team, { roles: ["backend", "tests"], models: wire.models, extras: ["b-doc", "t-own"], extraModels: wire.extraModels });
  assert.ok(parseClientMsg(JSON.stringify(msg)), "the server's parser takes it");
});

test("a choice equal to the role table's model is kept once a default is chosen, and dropped as today while unset", () => {
  const defaults = { roles: catalog, lead: "p/lead" };
  assert.deepEqual(setModel(picked(), "backend", "p/backend", defaults).models, {});
  assert.deepEqual(setModel(picked(), "backend", "p/backend", { ...defaults, explicit: true }).models, { backend: "p/backend" });
  assert.deepEqual(setModelForAll({ selected: [], models: {} }, "p/lead", { ...defaults, explicit: true }, true), { selected: [], models: { lead: "p/lead" }, extraModel: "p/lead" });
});

test("Built-in mix writes the role-table models as explicit choices; a second tap takes them out; a missing one is marked, not dropped", () => {
  const on = toggleMix(picked(), catalog, "p/lead");
  assert.deepEqual(on.models, { lead: "p/lead", backend: "p/backend", tests: "p/tests" });
  const plan = teamPlan({ def: RELAY, list }, on, catalog, "p/lead");
  assert.equal(isMix(plan.team, ["backend", "tests"], catalog, "p/lead"), true);
  assert.equal(sourceText(plan.team.get("backend")!, true), "Built-in mix");
  assert.deepEqual(toggleMix(on, catalog, "p/lead").models, {});
  assert.equal(isMix(teamPlan({ def: RELAY, list }, picked(), catalog, "p/lead").team, ["backend", "tests"], catalog, "p/lead"), false);
  const short = parseModelList({ providers: [], models: [{ p: "p", id: "lead", name: "l" }] })!;
  const gone = teamPlan({ def: RELAY, list: short }, on, catalog, "p/lead").team.get("backend")!;
  assert.deepEqual([gone.ref, blocks(gone, RELAY)], ["p/backend", true]);
});

test("saved presets keep a gone model in its slot, and keep a default-equal one once a default is chosen", () => {
  const p = { name: "x", roles: ["backend"], models: { backend: "p/gone", lead: "p/lead" } };
  const unset = applySaved(p, catalog, { lead: "p/lead" }).state;
  assert.deepEqual([unset.models, unset.saved], [{ backend: "p/gone" }, { backend: "p/gone" }]);
  pushSettings({ modelDefault: RELAY });
  assert.deepEqual(applySaved(p, catalog, { lead: "p/lead" }).state.models, { backend: "p/gone", lead: "p/lead" });
  assert.deepEqual(presetFrom("x", { selected: ["backend"], models: { backend: "p/backend" } }, catalog, true), { name: "x", roles: ["backend"], models: { backend: "p/backend" } });
});

test("Pair has its card and is recognised as itself", () => {
  assert.equal(PRESET_CARDS[0]!.id, "pair");
  assert.equal(presetOf({ selected: ["reviewer"], models: {} }, catalog), "pair");
});

test("the load text counts concurrent requests and warns for a provider Relay does not know, and for a large team", () => {
  const cloud = loadLines(2, ["anthropic/x", "openrouter/y"]);
  assert.deepEqual(cloud, ["Up to 2 model requests can run at the same time, one per agent."]);
  assert.match(loadLines(2, ["ollama/llama"]).join(" "), /ollama runs on your own computer.*one at a time/);
  assert.match(loadLines(6, ["anthropic/x"]).join(" "), /large team/i);
});

test("the confirm view shows the effective ref of every agent and where it came from", () => {
  const plan = teamPlan({ def: RELAY, list }, picked({ tests: "p/mine" }), catalog, "p/lead", [personal]);
  const v = confirmView(["backend", "tests"], planWire(plan).models, catalog, "p/lead", [personal], undefined, plan);
  assert.deepEqual(v.lines, ["Lead: p/relay (Relay default)", "Backend developer: p/relay (Relay default)", "Tester: p/mine (your choice)", "Own (Own): p/own (the template's model)"]);
});

test("result lines: the actual model per agent; different and not confirmed are never called ok", () => {
  const rows = resultModels([
    { key: "lead", want: "p/a", got: "p/a", state: "same" },
    { key: "backend", want: "p/a", got: "p/b", state: "different" },
    { key: "t-own", want: "p/own", state: "not_reported" },
  ], [personal]);
  assert.deepEqual(rows.map((r) => [r.text, r.state]), [
    ["Lead: p/a", "same"],
    ["Backend developer: asked for p/a, runs p/b", "different"],
    ["Own (Own): p/own, not confirmed", "not_reported"],
  ]);
});

test("[lc130-u2b] a picked table role wins over a specialist of the same id; an unknown pi default is only 'not confirmed'", () => {
  const same = { ...personal, id: "frontend", role: "Frontend developer", name: "Ada" };
  const one = (key: string, roles: string[]) => resultModels([{ key, want: "p/a", got: "p/a", state: "same" }], [same], roles)[0]!.text;
  assert.equal(one("frontend", ["frontend"]), "Frontend developer: p/a");
  assert.equal(one("frontend", []), "Frontend developer (Ada): p/a");
  assert.equal(resultModels([{ key: "solo", want: "default", state: "not_reported" }], [], [])[0]!.text, "pi: default, not confirmed");
});

test("the store keeps the models of a Solo start and clears them with its progress", () => {
  sendNewSession("s", "/tmp/s");
  applyServerMsg({ t: "session.progress", name: "s", step: "done", models: [{ key: "solo", want: "p/a", got: "p/b", state: "different" }] });
  assert.deepEqual(launched.get(), { name: "s", models: [{ key: "solo", want: "p/a", got: "p/b", state: "different" }] });
  dismissProgress("s");
  assert.equal(launched.get(), undefined);
  applyServerMsg({ t: "session.progress", name: "s", step: "done", models: [{ key: "solo", want: "p/a", state: "bogus" }] } as never);
  assert.equal(launched.get(), undefined, "an invalid row is not shown");
});

test("member added later: the Relay default is what is shown and sent; a built-in's table model counts only while unset", () => {
  const model = () => checkAdd(adding.get()!, undefined, list).model;
  const start = (c: TemplateChoice) => { discardAdd(); openAdd("s", []); chooseTemplate(c, []); };
  start(builtin); assert.equal(model(), "p/table");
  discardAdd(); openAdd("s", []); assert.equal(model(), "p/pi", "unset: pi's default as today");
  pushSettings({ modelDefault: RELAY });
  assert.equal(model(), "p/relay");
  start(builtin); assert.equal(model(), "p/relay");
  start(personal); assert.equal(model(), "p/own");
  openTemplate("s", builtin, [], "p/mine"); assert.equal(model(), "p/mine", "Try again keeps the model the start used");
});

test("[lc130-u2c] unset: the standard models pi does not list are named; choices, presets and own templates are not; no list = not checked", () => {
  const cat = [role("backend", "p/gone"), role("tests"), role("reviewer", "p/gone2")];
  const state: PickerState = { selected: ["backend", "tests", "reviewer"], models: { reviewer: "p/gone3" } };
  const doc = { ...builtin, model: "p/gone4" } as TemplateChoice;
  const own = { ...personal, model: "p/gone5" } as TemplateChoice;
  const of = (ctx: LaunchContext) => unlistedStandard(ctx, teamPlan(ctx, state, cat, "p/nolead", [doc, own]), [doc, own]);
  assert.deepEqual(of({ def: UNSET, list }), [{ key: "lead", ref: "p/nolead" }, { key: "backend", ref: "p/gone" }, { key: "b-doc", ref: "p/gone4" }]);
  assert.equal(of({ def: UNSET }), undefined);
  assert.equal(of({ def: UNSET, list, stale: true }), undefined);
  assert.deepEqual(of({ def: PI, list }), []);
  assert.deepEqual(of({ def: RELAY, list }), []);
  assert.deepEqual(of({ def: UNSET, list, container: true }), []);
  const fine = { def: UNSET, list };
  assert.deepEqual(unlistedStandard(fine, teamPlan(fine, picked(), catalog, "p/lead"), []), []);
  const onlyOwn = { def: UNSET };
  assert.deepEqual(unlistedStandard(onlyOwn, teamPlan(onlyOwn, { selected: [], models: {} }, catalog, "p/lead", [own]), [own]), [], "nothing standard, nothing to say");
});
