// [lc130-u1] The dialog with a chosen default: what it says, what it sends, what it says afterwards. Vnodes only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { all, mount, text } = await import("./setup/uiharness.ts");
const store = await import("./store.ts");
await import("./settingsstore.ts");
const { pushSettings } = await import("./settingstest.ts");
const { parseModelList } = await import("../../src/shared/models.ts");
const { parseClientMsg } = await import("../../src/shared/protocol.ts");
const { NewSessionDialog } = await import("./NewSessionDialog.tsx");
const { TeamPicker } = await import("./TeamPicker.tsx");
const { ConfirmDialog } = await import("./ConfirmDialog.tsx");
const { presets } = await import("./teampresets.ts");
const { SAMPLE_TASK } = await import("./team.ts");
const { firstSolo } = await import("./firstsolo.ts");
const { containersStatus } = await import("./containers.ts");
const { templates } = await import("./templatestate.ts");

const sent: any[] = [];
const place = { hash: "" };
(globalThis as unknown as { location: unknown }).location = place;
(globalThis as unknown as { document: unknown }).document = { activeElement: null, querySelector: () => null, documentElement: { dataset: {}, setAttribute() {}, removeAttribute() {} }, head: { appendChild() {}, append() {} }, createElement: () => ({ setAttribute() {}, remove() {} }), getElementById: () => null, querySelectorAll: () => [] };
const role = (key: string) => ({ key, lane: key, available: true, model: `p/${key}`, persona: key, thinking: "high", access: "write" });
const list = parseModelList({ default: { p: "p", id: "pi" }, providers: [], models: ["pi", "relay", "lead", "reviewer", "backend"].map((id) => ({ p: "p", id, name: id })) })!;

beforeEach(() => {
  store.resetOnLogout();
  sent.length = 0; place.hash = "";
  store.setTransport({ send: (m) => { sent.push(m); return true; } });
  store.connection.set("up");
  store.teamCatalog.set([role("backend"), role("reviewer")] as never);
  store.teamMeta.set({ lead: "p/lead" } as never);
  store.modelsState.set({ phase: "ok", list } as never);
  containersStatus.set(undefined);
});

const open = (preset?: string) => {
  const ui = mount(NewSessionDialog, {
    existing: [], dirs: ["/srv/shop"], ...(preset ? { preset } : {}), onCancel: () => {},
    onSubmit: (n: string, d: string, r?: string[], c?: true, m?: Record<string, string>, one?: string, x?: string[], xm?: string | Record<string, string>) => store.sendNewSession(n, d, r, c, m, one, x, xm),
  });
  const id = (testid: string) => ui.find((n) => n.props["data-testid"] === testid);
  const team = () => id("team-mode-team")!.props.onChange();
  const submit = () => ui.find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
  return { ui, id, team, submit, picker: () => ui.of(TeamPicker)[0]!.props };
};
const last = () => sent.filter((m) => m.t === "session.new").at(-1);

test("unset: a team goes out as before, and the picker shows the role table", () => {
  const d = open();
  d.team();
  assert.deepEqual(d.picker().state.selected, [], "nothing is preselected");
  assert.equal(d.picker().effective, undefined);
  d.picker().onChange({ selected: ["backend", "reviewer"], models: {} });
  d.submit();
  d.id("team-confirm-start")!.props.onClick();
  assert.deepEqual(last().team, { roles: ["backend", "reviewer"] });
});

test("a chosen default: Team starts at Pair, every agent is named with its source and sent as an exact ref", () => {
  pushSettings({ modelDefault: { mode: "model", ref: "p/relay" } });
  const d = open();
  d.team();
  assert.deepEqual(d.picker().state.selected, ["reviewer"]);
  assert.equal(d.picker().effective.get("reviewer").ref, "p/relay");
  d.submit();
  assert.match(text(d.id("team-confirm-lines")), /Lead: p\/relay \(Relay default\).*Reviewer: p\/relay \(Relay default\)/);
  assert.match(text(d.id("team-load")), /Up to 2 model requests/);
  d.id("team-confirm-start")!.props.onClick();
  assert.deepEqual(last().team, { roles: ["reviewer"], models: { lead: "p/relay", reviewer: "p/relay" } });
  assert.ok(parseClientMsg(JSON.stringify(last())));
});

test("a gone model blocks Start in its slot, with Choose another and Use the default", () => {
  presets.set([{ name: "mine", roles: ["reviewer"], models: { reviewer: "p/gone" } }]);
  const d = open("mine");
  d.ui.tree();
  assert.equal(d.picker().state.models.reviewer, "p/gone", "kept, not dropped");
  assert.match(text(d.id("model-blocked")), /Choose another model for Code reviewer|Choose another model for Reviewer/);
  d.submit();
  assert.equal(d.id("team-confirm"), undefined);
  assert.ok(d.id("model-choose-reviewer"));
  d.id("model-reset-reviewer")!.props.onClick();
  assert.equal(d.id("model-blocked"), undefined);
});

test("Solo with pi's default sends no model and says what is expected", () => {
  pushSettings({ modelDefault: { mode: "pi" } });
  const d = open();
  assert.match(text(d.id("solo-source")), /Pi decides at start; expected p\/pi/);
  d.submit();
  assert.equal("model" in last(), false);
});

test("a container team cannot use a chosen default: said, and nothing is sent", () => {
  pushSettings({ modelDefault: { mode: "pi" } });
  containersStatus.set({ enabled: true, ok: true, containerSessions: [] });
  let went = false;
  const ui = mount(NewSessionDialog, { existing: [], dirs: ["/srv/shop"], container: true, onSubmit: () => { went = true; }, onCancel: () => {} });
  const id = (testid: string) => ui.find((n) => n.props["data-testid"] === testid);
  id("team-mode-team")!.props.onChange();
  assert.equal(text(id("team-container-refused")), 'A team in a container cannot use your default model yet. Run it on this machine, or choose "Keep the current model mix" in Settings, Providers & models.');
  ui.find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
  assert.equal(id("team-confirm"), undefined);
  assert.equal(went, false);
});

test("the result: each agent's real model; a different one offers Set the model and Stop; the sample task is copied, never sent", async () => {
  pushSettings({ modelDefault: { mode: "model", ref: "p/relay" } });
  const d = open();
  d.team();
  d.submit();
  d.id("team-confirm-start")!.props.onClick();
  const before = sent.length;
  store.applyServerMsg({ t: "session.progress", name: "shop", step: "done", team: { started: 1, failed: [], models: [{ key: "lead", want: "p/relay", state: "not_reported" }, { key: "reviewer", want: "p/relay", got: "p/other", state: "different" }] } });
  assert.match(text(d.id("team-models")), /Lead: p\/relay, not confirmed.*asked for p\/relay, runs p\/other/);
  assert.match(text(d.id("team-sample")), /Copy it, check it, and send it to the lead yourself/);
  assert.ok(text(d.id("team-sample")).includes(SAMPLE_TASK));
  assert.equal(sent.length, before, "nothing is sent by showing it");
  d.id("team-sample-copy")!.props.onClick(); // Node has no clipboard, as a page on plain http
  await new Promise((r) => setImmediate(r));
  assert.match(text(d.id("team-sample")), /Copy failed: select the text and copy it/);
  assert.ok(d.id("team-set-model"));
  d.id("team-stop")!.props.onClick();
  const confirm = d.ui.of(ConfirmDialog)[0]!.props;
  assert.equal(confirm.name, "shop", "the name must be typed");
  confirm.onConfirm("shop");
  assert.deepEqual(sent.at(-1), { t: "session.stop", name: "shop", typedName: "shop" });
});

test("a Solo start with another model than asked for stays open and says so; a matching one closes as before", () => {
  pushSettings({ modelDefault: { mode: "model", ref: "p/relay" } });
  for (const [state, got, stays] of [["different", "p/other", true], ["same", "p/relay", false]] as const) {
    store.dismissProgress("shop"); store.finished.set(undefined); place.hash = "";
    const d = open();
    d.submit();
    assert.equal(last().model, "p/relay");
    store.applyServerMsg({ t: "session.progress", name: "shop", step: "done", models: [{ key: "solo", want: "p/relay", got, state }] });
    d.ui.tree();
    assert.equal(place.hash === "", stays, state);
    if (stays) assert.match(text(d.id("team-models")), /pi: asked for p\/relay, runs p\/other/);
  }
});

const reviewTeam = (model: string) => {
  store.teamCatalog.set([role("backend"), { ...role("reviewer"), model }] as never);
  const d = open();
  d.team();
  d.picker().onChange({ selected: ["backend", "reviewer"], models: {} });
  d.submit();
  return d;
};

test("[lc130-u2c] unset with a standard model pi does not list: named, 'Choose one model for all' first, 'Start anyway' sends today's request", () => {
  const d = reviewTeam("q/gone");
  assert.equal(text(d.id("team-unlisted")), "Pi does not list these standard models now: Reviewer (q/gone). These agents may not start or may not answer. Pi will not use another provider for them.");
  assert.equal(d.id("team-one-model")!.props.class, "primary");
  assert.equal(text(d.id("team-confirm-start")), "Start anyway");
  assert.equal(d.id("team-confirm-start")!.props.class, undefined);
  d.id("team-confirm-start")!.props.onClick();
  assert.deepEqual(last().team, { roles: ["backend", "reviewer"] });
});

test("[lc130-u2c] 'Choose one model for all' opens the picker for all agents; the choice then needs no warning", () => {
  const d = reviewTeam("q/gone");
  d.id("team-one-model")!.props.onClick();
  assert.equal(d.id("team-confirm"), undefined);
  assert.equal(last(), undefined, "nothing was started");
  d.ui.find((n) => typeof n.type === "function" && n.props.onPick !== undefined)!.props.onPick({ p: "p", id: "relay", name: "relay" });
  d.submit();
  assert.equal(d.id("team-unlisted"), undefined);
  assert.equal(text(d.id("team-confirm-start")), "Start 3 agents");
  d.id("team-confirm-start")!.props.onClick();
  assert.deepEqual(last().team, { roles: ["backend", "reviewer"], models: { lead: "p/relay", backend: "p/relay", reviewer: "p/relay" } });
});

test("[lc130-u2c] a list that is stale or missing says 'not checked' and keeps Start; all listed or a chosen default says nothing", () => {
  for (const state of [{ phase: "ok", list, stale: true }, { phase: "failed" }]) {
    store.modelsState.set(state as never);
    const d = reviewTeam("q/gone");
    assert.equal(text(d.id("team-unchecked")), "Pi's model list could not be read: the standard models were not checked.");
    assert.equal(d.id("team-one-model"), undefined);
    assert.equal(d.id("team-confirm-start")!.props.class, "primary");
    store.resetOnLogout(); store.connection.set("up"); store.teamMeta.set({ lead: "p/lead" } as never);
  }
  store.modelsState.set({ phase: "ok", list } as never);
  const fine = reviewTeam("p/reviewer");
  assert.deepEqual([fine.id("team-unlisted"), fine.id("team-unchecked"), fine.id("team-one-model")], [undefined, undefined, undefined]);
  pushSettings({ modelDefault: { mode: "pi" } });
  const chosen = reviewTeam("q/gone");
  assert.deepEqual([chosen.id("team-unlisted"), chosen.id("team-unchecked"), chosen.id("team-one-model")], [undefined, undefined, undefined]);
});

test("[lc130-u2d] several specialists with a gone model: the buttons say they change all of them; one specialist keeps the short text", () => {
  pushSettings({ modelDefault: { mode: "model", ref: "p/relay" } });
  const own = (id: string) => ({ id, name: id, role: id, avatar: "owl", model: "p/gone", access: "write", rev: 1 });
  templates.set({ builtins: [], personal: [own("t1"), own("t2")] } as never);
  for (const [ids, label, reset] of [[["t1", "t2"], "Choose another for all specialists", "Use the default for all specialists"], [["t1"], "Choose another", "Use the default"]] as const) {
    const d = open();
    d.team();
    d.picker().onExtras([...ids]);
    assert.equal(text(d.id("model-choose-extra")), label);
    d.id("model-choose-extra")!.props.onClick({ currentTarget: null });
    d.ui.find((n) => typeof n.type === "function" && n.props.onPick !== undefined)!.props.onPick({ p: "p", id: "gone2", name: "g" });
    assert.equal(text(d.id("model-reset-extra")), reset);
  }
});

test("[lc130-u3b] Solo in a container says which logins go into it and that another model will not work there", () => {
  containersStatus.set({ enabled: true, ok: true, containerSessions: [] });
  for (const container of [true, false]) {
    const ui = mount(NewSessionDialog, { existing: [], dirs: ["/srv/shop"], container, onSubmit: () => true, onCancel: () => {} });
    const hint = ui.find((n) => n.props["data-testid"] === "solo-container-logins");
    assert.equal(hint !== undefined, container);
    if (container) assert.equal(text(hint), "Only the Ollama Cloud key and the Claude Code token go into a container. Another model you chose, such as your default, will not work there.");
  }
});

test("[lc130-u3b] the first Solo start leaves a note for its room and closes as before; a later one leaves none", () => {
  // herdr 0.9.5 always lists its `default` session, on a fresh host as stopped
  const def = (state: "stopped" | "running") => ({ name: "default", state, directory: "/srv", counts: { working: 0, blocked: 0, idle: 0, done: 0, unknown: 0 }, default: true });
  const other = { ...def("running"), name: "docs", default: false };
  for (const [before, noted] of [[[], "shop"], [[def("stopped")], "shop"], [[def("running")], undefined], [[def("stopped"), other], undefined]] as const) {
    store.resetOnLogout();
    store.setTransport({ send: (m) => { sent.push(m); return true; } });
    store.connection.set("up");
    store.applyServerMsg({ t: "list", sessions: [...before] } as never);
    firstSolo.set(undefined);
    place.hash = "";
    let closed = false;
    const ui = mount(NewSessionDialog, { existing: before.map((s) => s.name), dirs: ["/srv/shop"], onCancel: () => { closed = true; }, onSubmit: (n: string, d: string) => store.sendNewSession(n, d) });
    ui.find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
    store.applyServerMsg({ t: "session.progress", name: "shop", step: "done" });
    ui.tree();
    assert.equal(closed, true);
    assert.equal(place.hash, "#/s/shop");
    assert.equal(firstSolo.get(), noted, JSON.stringify(before.map((s) => [s.name, s.state])));
  }
});
