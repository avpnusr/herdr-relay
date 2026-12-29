// [lc130-u1] The wizard's team step: the same resolver as the launch dialog, and Pair for a new install.
import { test } from "node:test";
import assert from "node:assert/strict";

const { mount, ev } = await import("./uiharness.ts");
const { connection, modelsState, resetOnLogout, setTransport } = await import("../store.ts");
await import("../settingsstore.ts");
const { pushSettings } = await import("../settingstest.ts");
const { parseModelList } = await import("../../../src/shared/models.ts");
const { setup } = await import("./setupstore.ts");
const { presets } = await import("../teampresets.ts");
const { effectiveTeam } = await import("./teamlogic.ts");
const { StepTeam } = await import("./StepTeam.tsx");
const { StepVerify } = await import("./StepVerify.tsx");
const { FirstTeam } = await import("./FirstTeam.tsx");
const { TeamPicker } = await import("../TeamPicker.tsx");

const sent: any[] = [];
const run = { start: () => {}, job: undefined, interrupted: false, restore: false, busy: false, problem: undefined, done: "" };
const answer = (m: object) => setup.hooks.msg(m as never);
(globalThis as unknown as { location: unknown }).location = { hash: "#/setup", origin: "http://127.0.0.1:8787", protocol: "http:" };
(globalThis as unknown as { document: unknown }).document = { activeElement: null, documentElement: { dataset: {}, setAttribute() {}, removeAttribute() {} }, head: { append() {} }, createElement: () => ({ setAttribute() {}, remove() {} }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };

const role = (key: string) => ({ key, persona: `${key}-developer`, model: `p/${key}`, thinking: "high", lane: `${key} work`, available: true, access: "write" });
const catalog = { leadModel: "p/lead", roles: ["backend", "senior", "tests", "reviewer"].map(role) };
const list = parseModelList({ default: { p: "p", id: "pi" }, providers: [], models: ["pi", "relay", "lead", "backend", "senior", "tests", "reviewer"].map((id) => ({ p: "p", id, name: id })) })!;

function start(installed: string[], answers: object = {}, step = 5) {
  resetOnLogout();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  setup.hooks.reset();
  sent.length = 0;
  connection.set("up");
  presets.set([]);
  modelsState.set({ phase: "ok", list } as never);
  answer({ t: "setup.state", installed, teamCatalog: catalog, draft: { v: 1, rev: 1, step, features: ["core", "team", "ideas", "quota"], answers } });
}
const props = () => ({ get view() { return setup.view.get(); }, run });
const ready = () => answer({ t: "setup.check", items: [{ id: "pi", step: 2, state: "ok", text: "pi" }, { id: "pi-intercom", step: 4, state: "ok", text: "i" }] });
const saves = () => sent.filter((m) => m.t === "setup.save");

test("unset keeps the step 4 fallback; a chosen default replaces it with the resolver and leaves only the owner's choices in the state", () => {
  const own = { selected: ["backend", "tests"], models: { tests: "p/lead" } };
  const old = effectiveTeam(own, false, catalog.roles as never, "p/lead", "p/relay", list);
  assert.equal(old.plan, undefined);
  const chosen = effectiveTeam(own, false, catalog.roles as never, "p/lead", "p/relay", list, { mode: "pi" });
  assert.deepEqual(chosen.state, own);
  assert.deepEqual([...chosen.plan!].map(([k, e]) => `${k} ${e.ref} ${e.source}`), ["lead p/pi pi", "backend p/pi pi", "tests p/lead choice"]);
});

test("[lc130-u2d] a container team under a chosen default: step 5 names both ways out", () => {
  start(["core"], { "team.enable": true, "team.run": "container" });
  pushSettings({ modelDefault: { mode: "pi" } });
  setup.update({ features: ["core", "team", "containers"] });
  const ui = mount(StepTeam, props());
  ui.tree();
  ready();
  assert.match(ui.text(), /Choose "On this machine", or choose "Keep the current model mix" in Settings, Providers & models\./);
});

test("a new install starts its team at Pair; one that has the team keeps Small", () => {
  for (const [installed, want] of [[["core"], "pair"], [["core", "team"], undefined]] as const) {
    start([...installed]);
    const ui = mount(StepTeam, props());
    ui.tree();
    ready();
    ui.tree();
    assert.equal(saves().at(-1)?.answers["team.preset"], want, installed.join());
  }
});

test("step 5 shows what would start once a default is chosen, and saves only choices into the preset", () => {
  start(["core", "team"], { "team.enable": true, "team.roles": ["reviewer"] });
  pushSettings({ modelDefault: { mode: "model", ref: "p/relay" } });
  const ui = mount(StepTeam, props());
  const picker = ui.of(TeamPicker)[0]!.props;
  assert.equal(picker.effective.get("reviewer").ref, "p/relay");
  assert.equal(picker.effective.get("backend").ref, "p/relay", "a role that could be picked shows it too");
  assert.deepEqual(picker.state.models, {});
  ui.button('Save as team preset "Default team"')!.props.onClick(ev());
  assert.deepEqual(sent.find((m) => m.t === "settings.put").value, [{ name: "Default team", roles: ["reviewer"] }]);
});

test("step 8 creates the first team from the choices alone", () => {
  start(["core", "team"], { "team.enable": true, "team.roles": ["reviewer"] }, 8);
  pushSettings({ modelDefault: { mode: "pi" } });
  const ui = mount(StepVerify, props());
  ui.button("Create your first team")!.props.onClick(ev());
  assert.equal(ui.of(FirstTeam)[0]!.props.notice, undefined);
  assert.deepEqual(sent.find((m) => m.t === "settings.put").value, [{ name: "Default team", roles: ["reviewer"] }]);
  assert.deepEqual(sent.find((m) => m.t === "setup.auth").providers, ["p"]);
});
