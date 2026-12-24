// [lc94-p13w] "More specialists" at team creation: the pure part, the store, the picker group, the dialog flow and "Try again".
// Components are rendered as vnode trees (.tsx through rolldown, no DOM); `preact/hooks` is the same tiny stand-in as in modelpicker.test.ts.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { parseClientMsg } from "../../src/shared/protocol.ts";
import type { TeamRole } from "../../src/shared/team.ts";
import type { TemplatesState } from "../../src/shared/templates.ts";

interface Runtime { cells: unknown[]; at: number }
const g = globalThis as unknown as { hk: Runtime };
const runtime = (): Runtime => ({ cells: [], at: 0 });
g.hk = runtime();
const HOOKS = "data:text/javascript," + [
  "export const useState=(v)=>{const h=globalThis.hk;const i=h.at++;if(!(i in h.cells))h.cells[i]=typeof v==='function'?v():v;return [h.cells[i],(n)=>{h.cells[i]=typeof n==='function'?n(h.cells[i]):n}]};",
  "export const useRef=(v)=>{const h=globalThis.hk;const i=h.at++;return h.cells[i]??={current:v}};",
  "export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';",
].join("");
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const store = await import("./store.ts");
const { templates } = await import("./templatestate.ts");
const { adding, addShown, discardAdd, editFields, openAdd, openTemplate } = await import("./memberadd.ts");
const { applyPreset, closeOnDone, confirmView, extraChoices, resendArgs, setModelForAll, teamResultText, toggleRole } = await import("./team.ts");
const { stepText } = await import("./lifecycle.ts");
const { NewSessionDialog } = await import("./NewSessionDialog.tsx");
const { TeamPicker } = await import("./TeamPicker.tsx");
const { MoreSpecialists, ExtrasResult } = await import("./TeamExtras.tsx");

type El = { name: string; props: Record<string, any> };
type View = { els: El[]; text: string[] };
function walk(node: unknown, out: View = { els: [], text: [] }): View {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text.push(`${node}`);
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (type === Fragment) return walk(props.children, out);
    out.els.push({ name: typeof type === "function" ? type.name : String(type), props });
    if (typeof type !== "function") walk(props.children, out);
  }
  return out;
}
const render = <P>(hk: Runtime, C: (p: P) => unknown, props: P): View => { g.hk = hk; hk.at = 0; return walk(C(props)); };
const byId = (v: View, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id || e.props.testid === id);
const named = (v: View, name: string): El | undefined => v.els.find((e) => e.name === name);
const textOf = (v: View | El): string => ("els" in v ? v.text : walk(v.props.children).text).join("");

const M = "anthropic/m";
const ROLES: TeamRole[] = [
  { key: "frontend", model: M, lane: "client", available: true },
  { key: "tests", model: M, lane: "tests", available: true },
];
const builtin = (id: string, base: string, role: string, name: string, model: string | null = M) =>
  ({ id, base, role, name, avatar: "ada" as const, description: `${role} things`, access: "write" as const, ...(model === null ? {} : { model, thinking: "high" as const }) });
const OFFERED: TemplatesState = {
  t: "templates.state",
  builtins: [builtin("frontend", "frontend", "Frontend developer", "Ada"), builtin("tester", "tests", "Tester", "Pip"), builtin("devops", "devops", "DevOps engineer", "Rex"), builtin("docs", "docs", "Documentation writer", "Dot", null)],
  personal: [{ id: "poet", name: "Verse", avatar: "kit", role: "Poet", model: M, thinking: "low", access: "read", rev: 1 }],
};
const CHOICES = extraChoices(OFFERED, ROLES);
const DEVOPS = CHOICES.find((t) => t.id === "devops")!;
const POET = CHOICES.find((t) => t.id === "poet")!;

let sent: Record<string, any>[] = [];
beforeEach(() => {
  store.resetOnLogout();
  discardAdd();
  sent = [];
  store.setConnection("up");
  store.setTransport({ send: (m) => { sent.push(m as never); return true; } });
});
const msg = (m: object) => store.applyServerMsg(m as never);

test("extra choices: built-ins outside the script table, then My templates", () => {
  assert.deepEqual(CHOICES.map((t) => t.id), ["devops", "docs", "poet"]);
  assert.deepEqual(extraChoices(undefined, ROLES), []);
});

test("a team of specialists only is a team: no close on done, the team path rule, their count and models on the confirm screen", () => {
  assert.equal(closeOnDone(undefined, [DEVOPS]), false);
  assert.equal(closeOnDone(undefined, []), true);
  assert.deepEqual(resendArgs({ name: "shop", cwd: "/x", extras: [DEVOPS] }, "/home/you/a b"), { ok: false, problems: { dir: "With a team the path may only contain letters, digits and . _ / @ + : = , -" } });
  assert.deepEqual(resendArgs({ name: "shop", cwd: "/x", extras: [DEVOPS] }, "/home/you/shop"), { ok: true, name: "shop", cwd: "/home/you/shop" });
  const only = confirmView([], undefined, ROLES, undefined, [DEVOPS, POET]);
  assert.equal(only.agents, 3);
  assert.equal(only.text, "Start 3 agents (the lead + 2 workers)? Models: other x2 (+ the lead). They cost money while they work.");
  assert.deepEqual(only.lines, ["Lead: pi's default model", `DevOps engineer (Rex): ${M}`, `Poet (Verse): ${M}`]);
  const mixed = confirmView(["tests"], undefined, ROLES, M, [POET]);
  assert.equal(mixed.agents, 3);
  assert.deepEqual(mixed.lines.slice(0, 1), [`Lead: ${M}`]);
});

test("result lines: specialists are counted, and a specialists-only team never says '0 workers'", () => {
  assert.deepEqual(teamResultText({ started: 0, failed: [], extras: [{ id: "devops", ok: true }, { id: "poet", ok: false, code: "rate" }] }).lines, ["Specialists added: 1 of 2."]);
  assert.deepEqual(teamResultText({ started: 2, failed: [], extras: [{ id: "devops", ok: true }] }).lines.slice(0, 2), ["Team started: 2 workers.", "Specialists added: 1 of 1."]);
  assert.equal(stepText("extra"), "adding specialists");
});

test("the request carries extras as ids only, the server's parser accepts it, and without extras it is byte for byte today's", () => {
  store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["devops", "poet"]);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "shop", cwd: "/home/you/shop", team: { roles: [], extras: ["devops", "poet"] } });
  assert.notEqual(parseClientMsg(JSON.stringify(sent.at(-1))), undefined);
  store.sendNewSession("docs", "/home/you/docs", ["tests"], undefined, { tests: M }, undefined, ["poet"]);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "docs", cwd: "/home/you/docs", team: { roles: ["tests"], models: { tests: M }, extras: ["poet"] } });
  store.sendNewSession("web", "/home/you/web", ["tests"]);
  assert.equal(JSON.stringify(sent.at(-1)), '{"t":"session.new","name":"web","cwd":"/home/you/web","team":{"roles":["tests"]}}');
});

test("progress step 'extra' is kept per specialist; a failed one does not fail the session; the client waits 90 s more for each", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["devops", "poet"]);
    const step = (id: string, phase: string, more: object = {}) => msg({ t: "session.progress", name: "shop", step: "extra", extra: { id, phase, ...more } });
    step("devops", "start");
    step("devops", "failed", { code: "rate" });
    step("poet", "start");
    const p = store.progress.get().get("shop")!;
    assert.equal(p.step, "extra");
    assert.deepEqual([...p.extras!], [["devops", "failed"], ["poet", "start"]]);
    mock.timers.tick(store.PENDING_MAX_TEAM_MS + 179_000);
    assert.equal(store.progress.get().get("shop")!.step, "extra", "still waiting inside the server's ceiling");
    mock.timers.tick(2_000);
    assert.equal(store.progress.get().get("shop")!.step, "failed");
    step("poet", "done");
    assert.equal(store.progress.get().get("shop")!.step, "failed", "a late message does not revive it");
  } finally {
    mock.timers.reset();
  }
});

test("picker: one checkbox per specialist; no known model or a full team disables the unchosen ones; the chosen order is kept", () => {
  const got: string[][] = [];
  const view = (chosen: string[], room = 24) => render(runtime(), MoreSpecialists, { list: CHOICES, chosen, room, onChange: (n: string[]) => got.push(n) });
  const box = (v: View, id: string) => byId(v, `team-extra-${id}`)!.props;
  const v = view(["poet"]);
  assert.deepEqual([box(v, "poet").checked, box(v, "devops").checked, box(v, "docs").disabled], [true, false, true]);
  assert.match(textOf(v), /Built-in specialists.*DevOps engineer.*My templates.*Poet/);
  box(v, "devops").onChange();
  box(v, "poet").onChange();
  assert.deepEqual(got, [["poet", "devops"], []]);
  const full = view(["poet"], 1);
  assert.deepEqual([box(full, "poet").disabled, box(full, "devops").disabled], [false, true]);
});

test("team picker: specialists alone need no team size, and the lead's model cannot be chosen then (pi's default)", () => {
  const props = { catalog: ROLES, state: { selected: [], models: {} }, onChange: () => {}, lead: M, onModel: () => {}, specialists: CHOICES, extras: ["poet"], onExtras: () => {} };
  const v = render(runtime(), TeamPicker, props);
  assert.equal(textOf(byId(v, "team-status")!), "Specialists only: 1.");
  assert.equal(byId(v, "team-model-lead")!.props.disabled, true);
  assert.match(textOf(v), /starts with pi's default model/);
  assert.equal(named(v, "MoreSpecialists")!.props.room, 24);
  const both = render(runtime(), TeamPicker, { ...props, state: { selected: ["tests"], models: {} } });
  assert.match(textOf(byId(both, "team-status")!), /: 1 worker\. Plus 1 more specialist\./);
  assert.equal(byId(both, "team-model-lead")!.props.disabled, false);
  assert.equal(named(both, "MoreSpecialists")!.props.room, 23);
});

function dialog() {
  store.teamCatalog.set(ROLES);
  store.teamMeta.set({ lead: M });
  templates.set(OFFERED);
  const calls: unknown[][] = [];
  const hk = runtime();
  const view = () => render(hk, NewSessionDialog, { existing: [], dirs: ["/home/you/shop"], onSubmit: (...a: unknown[]) => { calls.push(a); }, onCancel: () => {} });
  byId(view(), "team-mode-team")!.props.onChange();
  const picker = () => named(view(), "TeamPicker")!.props;
  const submit = () => view().els.find((e) => e.name === "form")!.props.onSubmit({ preventDefault() {} });
  return { view, picker, submit, calls };
}

test("dialog: specialists only -> review -> start sends roles [] and the chosen ids; then steps per specialist and the failed one with 'Try again'", () => {
  const d = dialog();
  assert.deepEqual(d.picker().specialists.map((t: { id: string }) => t.id), ["devops", "docs", "poet"]);
  d.picker().onExtras(["poet", "devops", "deleted-meanwhile"]);
  assert.deepEqual(d.picker().extras, ["poet", "devops"]);
  d.submit();
  assert.match(textOf(byId(d.view(), "team-confirm")!), /Start 3 agents/);
  byId(d.view(), "team-confirm-start")!.props.onClick();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet", "devops"]]);

  store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet", "devops"]); // what Shell does
  msg({ t: "session.progress", name: "shop", step: "extra", extra: { id: "poet", phase: "done", key: "poet" } });
  msg({ t: "session.progress", name: "shop", step: "extra", extra: { id: "devops", phase: "start" } });
  const running = d.view();
  assert.equal(byId(running, "team-extra-step-poet")!.props["data-state"], "done");
  assert.equal(byId(running, "team-extra-step-devops")!.props["data-state"], "active");
  assert.match(textOf(byId(running, "team-extra-step-devops")!), /DevOps engineer \(Rex\)/);
  assert.equal(running.els.filter((e) => e.name === "li").some((li) => /starting the team/.test(textOf(li))), false, "no table role, no team step");

  msg({ t: "session.progress", name: "shop", step: "done", team: { started: 0, failed: [], extras: [{ id: "poet", ok: true, key: "poet" }, { id: "devops", ok: false, code: "rate" }] } });
  const done = d.view();
  assert.equal(byId(done, "team-extra-step-devops")!.props["data-state"], "failed");
  const res = named(done, "ExtrasResult")!.props;
  assert.deepEqual(res.results.map((r: { id: string }) => r.id), ["poet", "devops"]);
  res.onRetry("devops");
  assert.equal(addShown.get(), true);
  assert.deepEqual([adding.get()!.session, adding.get()!.pick?.id, adding.get()!.fields.role], ["shop", "devops", "DevOps engineer"]);
  adding.set({ ...adding.get()!, phase: "joined" });
  assert.deepEqual(named(d.view(), "ExtrasResult")!.props.added, ["devops"]);
});

test("dialog: more than 24 in total is refused before anything is sent", () => {
  const d = dialog();
  const many: TemplatesState = { ...OFFERED, personal: Array.from({ length: 24 }, (_, i) => ({ ...OFFERED.personal[0]!, id: `p${i}`, name: `P${i}` })) };
  templates.set(many);
  d.picker().onChange({ selected: ["tests"], models: {} });
  d.picker().onExtras(many.personal.map((p) => p.id));
  assert.match(textOf(byId(d.view(), "team-over")!), /At most 24 workers in a team\. Remove 1\./);
  d.submit();
  assert.equal(byId(d.view(), "team-confirm"), undefined);
  assert.deepEqual(d.calls, []);
});

test("failed specialists: the reason as text, 'Try again' only while the template exists, unconfirmed instructions are said", () => {
  const got: string[] = [];
  const v = render(runtime(), ExtrasResult, {
    choices: [DEVOPS, POET], offered: ["devops"], added: [], onRetry: (id: string) => got.push(id),
    results: [{ id: "devops", ok: false, code: "rate" as const }, { id: "poet", ok: false, code: "gone" as const }, { id: "docs", ok: true, confirmed: false }],
  });
  assert.match(textOf(v), /DevOps engineer \(Rex\) was not added\. Too many team changes/);
  assert.match(textOf(v), /docs.*could not be confirmed/);
  byId(v, "team-extra-retry-devops")!.props.onClick();
  assert.deepEqual(got, ["devops"]);
  assert.equal(byId(v, "team-extra-retry-poet"), undefined);
  const after = render(runtime(), ExtrasResult, { choices: [DEVOPS], offered: ["devops"], added: ["devops"], onRetry: () => {}, results: [{ id: "devops", ok: false, code: "rate" as const }] });
  assert.match(textOf(after), /was added\./);
  assert.equal(byId(after, "team-extra-retry-devops"), undefined);
});

test("'Try again' never overwrites an unfinished form of the owner", () => {
  openAdd("docs", []);
  editFields({ name: "Half typed" });
  openTemplate("shop", DEVOPS, []);
  assert.deepEqual([adding.get()!.session, adding.get()!.fields.name, adding.get()!.kept, adding.get()!.pick], ["docs", "Half typed", true, undefined]);
  discardAdd();
  openAdd("shop", []); // an untouched form is replaced
  openTemplate("shop", DEVOPS, []);
  assert.equal(adding.get()!.pick?.id, "devops");
});

// [lc94-p20w] live findings: one model for the specialists too, the count after "Try again".
const ONE = "anthropic/one";

test("p20 B2: 'all' covers the specialists, the preset resets it, unchecking a role keeps it, and it goes on the wire only with extras", () => {
  const defaults = { roles: ROLES, lead: M };
  const all = setModelForAll({ selected: ["tests"], models: {} }, ONE, defaults, true);
  assert.deepEqual(all, { selected: ["tests"], models: { lead: ONE, tests: ONE }, extraModel: ONE });
  assert.deepEqual(setModelForAll({ selected: [], models: {} }, ONE, defaults, true), { selected: [], models: {}, extraModel: ONE }, "specialists only: the lead stays on pi's default");
  assert.equal(setModelForAll(all, M, defaults, false).extraModel, undefined, "no specialist chosen: none, and no stale one");
  assert.equal(toggleRole(all, "tests", ROLES).extraModel, ONE);
  assert.equal(applyPreset("small", ROLES).extraModel, undefined);
  store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet"], ONE);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "shop", cwd: "/home/you/shop", team: { roles: [], extras: ["poet"], extraModel: ONE } });
  assert.notEqual(parseClientMsg(JSON.stringify(sent.at(-1))), undefined, "the server's parser accepts it");
  store.sendNewSession("web", "/home/you/web", ["tests"], undefined, undefined, undefined, undefined, ONE);
  assert.equal(JSON.stringify(sent.at(-1)), '{"t":"session.new","name":"web","cwd":"/home/you/web","team":{"roles":["tests"]}}');
});

test("p20 B2: the button counts the specialists and is there for specialists alone; each chosen row says its model", () => {
  const props = { catalog: ROLES, state: { selected: [], models: {} }, onChange: () => {}, lead: M, onModel: () => {}, specialists: CHOICES, extras: ["poet"], onExtras: () => {} };
  const label = (p: object) => textOf(byId(render(runtime(), TeamPicker, { ...props, ...p }), "team-model-all")!);
  assert.equal(label({ extras: ["poet", "devops"] }), "Use one model for all 2…");
  assert.equal(label({ state: { selected: ["tests"], models: {} } }), "Use one model for all 3…");
  assert.equal(label({}), "Choose the specialist's model…");
  assert.equal(byId(render(runtime(), TeamPicker, { ...props, extras: [] }), "team-model-all"), undefined);
  assert.equal(named(render(runtime(), TeamPicker, { ...props, state: { selected: [], models: {}, extraModel: ONE } }), "MoreSpecialists")!.props.model, ONE);
  const view = (model?: string) => textOf(render(runtime(), MoreSpecialists, { list: CHOICES, chosen: ["poet"], room: 24, model, onChange: () => {} }));
  assert.match(view(), new RegExp(`model: ${M}`));
  assert.equal(view().split("model: ").length, 2, "only the chosen row");
  assert.match(view(ONE), new RegExp(`model: ${ONE}`));
});

test("p20 B2: dialog: the model picked for all reaches the confirm screen and the request; 'Use the default' takes it away", () => {
  const d = dialog();
  store.modelsState.set({ list: { models: [{ p: "anthropic", id: "one", name: "One" }, { p: "anthropic", id: "m", name: "M" }] } } as never);
  const pickAll = () => { d.picker().onModel("all", null); };
  d.picker().onExtras(["poet"]);
  pickAll();
  assert.match(textOf(d.view()), /Model for the specialist/);
  named(d.view(), "ModelPicker")!.props.onPick({ p: "anthropic", id: "one", name: "One" });
  assert.equal(d.picker().state.extraModel, ONE);
  d.submit();
  assert.match(textOf(byId(d.view(), "team-confirm-lines")!), new RegExp(`Poet \\(Verse\\): ${ONE}`));
  byId(d.view(), "team-confirm-start")!.props.onClick();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet"], ONE]);

  const e = dialog();
  e.picker().onExtras(["poet"]);
  e.picker().onModel("all", null);
  named(e.view(), "ModelPicker")!.props.onPick({ p: "anthropic", id: "one", name: "One" });
  e.picker().onModel("all", null);
  byId(e.view(), "model-use-default")!.props.onClick();
  assert.equal(e.picker().state.extraModel, undefined);
});

test("p20 B3: a specialist added with 'Try again' is counted in the result line", () => {
  const r = { started: 0, failed: [], extras: [{ id: "poet", ok: false, code: "model" as const }] };
  assert.deepEqual(teamResultText(r, ["poet"]).lines, ["Specialists added: 1 of 1."]);
  assert.deepEqual(teamResultText(r, ["devops"]).lines, ["Specialists added: 0 of 1."]);
  const d = dialog();
  d.picker().onExtras(["poet"]);
  d.submit();
  byId(d.view(), "team-confirm-start")!.props.onClick();
  store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet"]);
  msg({ t: "session.progress", name: "shop", step: "done", team: r });
  named(d.view(), "ExtrasResult")!.props.onRetry("poet");
  adding.set({ ...adding.get()!, phase: "joined" });
  assert.match(textOf(byId(d.view(), "team-result")!), /Specialists added: 1 of 1\./);
});

test("p23: 'Try again' preselects the model picked for all; without that choice the template's own", () => {
  const r = { started: 0, failed: [], extras: [{ id: "poet", ok: false, code: "rate" as const }] };
  const run = (all: boolean) => {
    discardAdd();
    const d = dialog();
    d.picker().onExtras(["poet"]);
    if (all) {
      d.picker().onModel("all", null);
      named(d.view(), "ModelPicker")!.props.onPick({ p: "anthropic", id: "one", name: "One" });
    }
    d.submit();
    byId(d.view(), "team-confirm-start")!.props.onClick();
    store.sendNewSession("shop", "/home/you/shop", [], undefined, undefined, undefined, ["poet"]);
    msg({ t: "session.progress", name: "shop", step: "done", team: r });
    named(d.view(), "ExtrasResult")!.props.onRetry("poet");
    return adding.get()!;
  };
  store.modelsState.set({ list: { models: [{ p: "anthropic", id: "one", name: "One" }, { p: "anthropic", id: "m", name: "M" }] } } as never);
  const chosen = run(true);
  assert.deepEqual([chosen.pick?.id, chosen.fields.model, chosen.base.model], ["poet", ONE, ONE]); // preselected, not a change to lose
  const own = run(false).fields.model;
  assert.ok(own !== undefined && own !== ONE);
});
