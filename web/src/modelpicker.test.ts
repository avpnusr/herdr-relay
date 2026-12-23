// [lc90 t8] One model picker and session creation with it: the pure part, the store, the picker, the model button and the dialog flow.
// Components are rendered as vnode trees (.tsx through rolldown, no DOM); `preact/hooks` is a tiny stateful stand-in, so a second render keeps state and refs.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ModelList } from "../../src/shared/models.ts";
import type { TeamRole } from "../../src/shared/team.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { buttonNote, ctxText, CUT, facts, modelRows, moveTo, openAt, providerTiles, quotaUsedUp, splitRef, startReason, statusOf } from "./modelpicker.ts";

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
const { containersStatus } = await import("./containers.ts");
const { applySaved } = await import("./teampresets.ts");
const { ModelPicker, ModelButton } = await import("./ModelPicker.tsx");
const { NewSessionDialog } = await import("./NewSessionDialog.tsx");
const { TeamPicker } = await import("./TeamPicker.tsx");

type El = { name: string; props: Record<string, any> };
type View = { els: El[]; text: string[] };
/** Every element; function components are recorded by name, not run. */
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
const allById = (v: View, id: string): El[] => v.els.filter((e) => e.props["data-testid"] === id);
const named = (v: View, name: string): El | undefined => v.els.find((e) => e.name === name);
const textOf = (v: View | El): string => ("els" in v ? v.text : walk(v.props.children).text).join("");
const press = (key: string) => { const hit = { prevented: false, stopped: false }; return { hit, e: { key, target: { matches: () => false }, preventDefault: () => { hit.prevented = true; }, stopPropagation: () => { hit.stopped = true; } } }; };

const OPUS = "claude-bridge/claude-opus-5-5";
const SONNET = "claude-bridge/claude-sonnet-5-5";
const GLM = "ollama-cloud/glm-5.3";
const row = (ref: string, name: string, extra: object = {}) => ({ ...splitRef(ref)!, name, ...extra });
const LIST: ModelList = {
  default: { p: "claude-bridge", id: "claude-sonnet-5-5" },
  providers: [{ p: "claude-bridge", name: "Claude Bridge", n: 2 }, { p: "ollama-cloud", name: "Ollama Cloud", n: 1 }, { p: "empty", name: "Empty", n: 0 }],
  models: [row(OPUS, "Claude Opus", { ctx: 200_000, reasoning: true, image: true }), row(SONNET, "Claude Sonnet"), row(GLM, "GLM 5.3", { ctx: 131_072 }), row("openrouter/anthropic/claude", "Claude via OpenRouter")],
};
const ROLES: TeamRole[] = [
  { key: "backend", model: SONNET, lane: "server", available: true },
  { key: "tests", model: GLM, lane: "tests", available: true },
];
const answer = (list: object = LIST) => ({ t: "models.list", state: "ok", at: 1000, ...list }) as never;

beforeEach(() => store.resetOnLogout());

// ---- pure ------------------------------------------------------------------------------------------------------------------------
test("a ref is split at the first slash, so ids with slashes stay whole", () => {
  assert.deepEqual(splitRef("openrouter/anthropic/claude"), { p: "openrouter", id: "anthropic/claude" });
  for (const bad of [undefined, "", "plain", "/x"]) assert.equal(splitRef(bad), undefined, String(bad));
});

test("providerTiles: only providers with a model, the server's order, a provider without a row shows its id; the count is what you can open", () => {
  assert.deepEqual(providerTiles(LIST), [{ p: "claude-bridge", name: "Claude Bridge", n: 2 }, { p: "ollama-cloud", name: "Ollama Cloud", n: 1 }, { p: "openrouter", name: "openrouter", n: 1 }]);
  assert.deepEqual(providerTiles(LIST, "  CLOUD ").map((t) => t.p), ["ollama-cloud"]);
  assert.deepEqual(providerTiles(LIST, "claude-br").map((t) => t.p), ["claude-bridge"], "the id is searched too");
});

test("modelRows: one provider, search over name and id; facts only when known", () => {
  assert.deepEqual(modelRows(LIST, "claude-bridge").map((m) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.deepEqual(modelRows(LIST, "claude-bridge", "OPUS").map((m) => m.id), ["claude-opus-5-5"]);
  assert.deepEqual(modelRows(LIST, "claude-bridge", "sonnet-5").map((m) => m.name), ["Claude Sonnet"]);
  assert.deepEqual(modelRows(LIST, "nobody"), []);
  assert.deepEqual(facts(LIST.models[0]!), ["200k context", "Reasoning", "Images"]);
  assert.deepEqual(facts(LIST.models[1]!), []);
  assert.deepEqual([ctxText(512), ctxText(131_072), ctxText(1_000_000), ctxText(1_048_576), ctxText(2_500_000)], ["512", "131k", "1M", "1M", "2.5M"]);
});

test("startReason: a startable row has none; a case twin and an id pi cannot be passed say why", () => {
  assert.equal(startReason(LIST, LIST.models[0]!), undefined);
  const twins: ModelList = { providers: [], models: [row("x/Model", "A"), row("x/model", "B")] };
  assert.match(startReason(twins, twins.models[0]!)!, /capital letters/);
  const odd: ModelList = { providers: [], models: [{ p: "x", id: "two words", name: "Odd" }, { p: "my provider", id: "m", name: "Odd" }] };
  for (const m of odd.models) assert.match(startReason(odd, m)!, /cannot pass/);
});

test("openAt: the current model's provider; a current model that is not listed is named; nothing current = the provider step", () => {
  assert.deepEqual(openAt(LIST, splitRef(OPUS)), { provider: "claude-bridge" });
  assert.deepEqual(openAt(LIST, { p: "claude-bridge", id: "gone" }), { missing: "claude-bridge/gone" });
  assert.deepEqual(openAt(LIST, undefined), {});
  assert.deepEqual(openAt(undefined, splitRef(OPUS)), {});
});

test("moveTo: arrows, Home and End; up from the first row goes back to the search field", () => {
  assert.equal(moveTo("ArrowDown", 0, 3), 1);
  assert.equal(moveTo("ArrowDown", 2, 3), 2);
  assert.equal(moveTo("ArrowUp", 1, 3), 0);
  assert.equal(moveTo("ArrowUp", 0, 3), -1);
  assert.equal(moveTo("Home", 2, 3), 0);
  assert.equal(moveTo("End", 0, 3), 2);
  assert.equal(moveTo("Enter", 0, 3), undefined);
});

test("quotaUsedUp: only a usable reading at 100 % with no money left, only for that provider", () => {
  const credits = (balanceUsd: number, purchasedUsd: number) => ({ claude: { state: "unconfigured" }, ollama: { state: "ok", plan: "credits", balanceUsd, allowanceUsd: 10, purchasedUsd, from: "2026-12-01", until: "2027-01-01", checkedAt: 0 } }) as unknown as Usage;
  assert.equal(quotaUsedUp(credits(0, 0), "ollama-cloud", 0), true);
  assert.equal(quotaUsedUp(credits(5, 0), "ollama-cloud", 0), false);
  assert.equal(quotaUsedUp(credits(0, 3), "ollama-cloud", 0), false, "money left");
  assert.equal(quotaUsedUp(credits(0, 0), "claude-bridge", 0), false, "no reading, no claim");
  assert.equal(quotaUsedUp(credits(0, 0), "constructor", 0), false);
});

test("statusOf: loading, failed + Retry, limited = try again (never a failed list), stale + Refresh, empty; a fresh list says when it was read", () => {
  const at = new Date(2026, 11, 23, 14, 5).getTime();
  const say = (s: Parameters<typeof statusOf>[0]) => statusOf(s, at);
  assert.deepEqual(say(undefined), { text: "Loading the model list…" });
  assert.deepEqual(say({ phase: "loading" }), { text: "Loading the model list…" });
  assert.deepEqual(say({ phase: "failed" }), { text: "The model list could not be read.", action: "Retry", refresh: true });
  for (const s of [{ phase: "limited" as const }, { phase: "limited" as const, list: LIST, at }]) {
    assert.deepEqual(say(s), { text: "Asked too often. Try again in a moment.", action: "Try again" });
    assert.doesNotMatch(say(s)!.text, /could not|fail/i);
  }
  assert.deepEqual(say({ phase: "ok", list: LIST, at, stale: true }), { text: "List from 14:05.", action: "Refresh", refresh: true });
  assert.deepEqual(say({ phase: "failed", list: LIST, at }), { text: "Could not refresh. List from 14:05.", action: "Refresh", refresh: true });
  assert.deepEqual(say({ phase: "loading", list: LIST, at }), { text: "Refreshing…" });
  assert.deepEqual(say({ phase: "ok", list: LIST, at }), { text: "List from 14:05.", action: "Refresh", refresh: true });
  assert.match(say({ phase: "ok", list: { providers: [], models: [] }, at })!.text, /no models/);
});

test("buttonNote: not checked without a list; gone and not startable named; a default is never refused", () => {
  assert.equal(buttonNote(undefined, "x/y", false), "not checked");
  assert.equal(buttonNote(undefined, "x/y", true), undefined);
  assert.equal(buttonNote(LIST, OPUS, false), undefined);
  assert.equal(buttonNote(LIST, "x/y", false), "Not in pi's list: choose another.");
  assert.equal(buttonNote(LIST, "x/y", true), "Not in pi's list right now: pi may start a different model.");
  assert.equal(buttonNote(LIST, undefined, true), undefined);
});

// ---- store -----------------------------------------------------------------------------------------------------------------------
const wire = (): unknown[] => { const sent: unknown[] = []; store.setTransport({ send: (m) => { sent.push(m); return true; } }); return sent; };

test("requestModels: one ask at a time; the answer goes through parseModelList (a bad row is dropped, never trusted)", () => {
  const sent = wire();
  assert.equal(store.modelsState.get(), undefined);
  store.requestModels();
  store.requestModels();
  assert.deepEqual(sent, [{ t: "models.list" }]);
  assert.equal(store.modelsState.get()!.phase, "loading");
  store.applyServerMsg(answer({ providers: LIST.providers, models: [...LIST.models, { p: "x", id: "a‮b", name: "bad" }] }));
  const s = store.modelsState.get()!;
  assert.equal(s.phase, "ok");
  assert.equal(s.at, 1000);
  assert.equal(s.list!.models.length, LIST.models.length);
  assert.equal(s.list!.dropped, 1);
  store.requestModels(true);
  assert.deepEqual(sent.at(-1), { t: "models.list", refresh: true });
  assert.equal(store.modelsState.get()!.list!.models.length, 4, "the list stays while asking again");
  store.resetOnLogout();
  assert.equal(store.modelsState.get(), undefined);
});

test("requestModels: limit = limited (the list stays), a failed or unusable answer = failed, a dropped socket and no answer too", () => {
  wire();
  store.requestModels();
  store.applyServerMsg({ t: "error", code: "limit", ref: "models" });
  assert.deepEqual(store.modelsState.get(), { phase: "limited" });
  assert.equal(store.lastError.get(), undefined, "never the page banner");
  store.requestModels();
  store.applyServerMsg(answer());
  store.requestModels();
  store.applyServerMsg({ t: "error", code: "limit", ref: "models" });
  assert.equal(store.modelsState.get()!.phase, "limited");
  assert.equal(store.modelsState.get()!.list!.models.length, 4);
  store.requestModels(true);
  store.applyServerMsg({ t: "models.list", state: "failed", at: 2000, providers: [], models: [] });
  assert.equal(store.modelsState.get()!.phase, "failed");
  assert.equal(store.modelsState.get()!.list!.models.length, 4, "a failed refresh keeps the last list");
  store.requestModels();
  store.applyServerMsg({ t: "models.list", state: "ok", at: 3000 } as never);
  assert.equal(store.modelsState.get()!.phase, "failed");
  store.setConnection("up");
  store.requestModels();
  store.setConnection("down");
  assert.equal(store.modelsState.get()!.phase, "failed");
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    wire();
    store.requestModels();
    mock.timers.tick(20_000);
    assert.equal(store.modelsState.get()!.phase, "failed");
  } finally { mock.timers.reset(); }
});

test("requestModels: a refresh waits 65 s (the server takes up to 60: a running probe first, then its own)", () => {
  store.resetOnLogout();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    wire();
    store.requestModels(true);
    mock.timers.tick(64_999);
    assert.equal(store.modelsState.get()!.phase, "loading");
    mock.timers.tick(1);
    assert.equal(store.modelsState.get()!.phase, "failed");
  } finally { mock.timers.reset(); }
});

test("sendNewSession: a solo model travels as `model`; without one the message is byte-identical to before; never with a team or a container", () => {
  const sent = wire();
  store.sendNewSession("a", "/x", undefined, undefined, undefined, "LocalAI/llama-3:q4");
  store.sendNewSession("b", "/x");
  store.sendNewSession("c", "/x", ["backend"], undefined, undefined, OPUS);
  store.sendNewSession("d", "/x", undefined, true, undefined, OPUS);
  assert.equal(JSON.stringify(sent[0]), '{"t":"session.new","name":"a","cwd":"/x","model":"LocalAI/llama-3:q4"}');
  assert.equal(JSON.stringify(sent[1]), '{"t":"session.new","name":"b","cwd":"/x"}');
  assert.deepEqual(sent[2], { t: "session.new", name: "c", cwd: "/x", team: { roles: ["backend"] } });
  assert.deepEqual(sent[3], { t: "session.new", name: "d", cwd: "/x", container: true });
});

// ---- picker ----------------------------------------------------------------------------------------------------------------------
type PickerProps = Parameters<typeof ModelPicker>[0];
const picker = (over: Partial<PickerProps> = {}) => {
  const picked: string[] = [];
  let closed = 0;
  const hk = runtime();
  const props: PickerProps = { list: LIST, state: { phase: "ok", at: 1000 }, current: undefined, default: undefined, onPick: (m) => picked.push(`${m.p}/${m.id}`), onClose: () => { closed++; }, ...over };
  return { view: () => render(hk, ModelPicker, props), picked, closed: () => closed };
};

test("picker step 1: a tile per provider with logo, name and count; the note that Relay does not test them, once", () => {
  const v = picker().view();
  const tiles = allById(v, "model-provider");
  assert.deepEqual(tiles.map((t) => t.props["data-p"]), ["claude-bridge", "ollama-cloud", "openrouter"]);
  assert.match(textOf(tiles[0]!), /Claude Bridge2 models/);
  assert.match(textOf(tiles[1]!), /1 model(?!s)/);
  assert.equal(v.els.filter((e) => e.name === "ProviderMark").length, 3);
  assert.equal(v.text.join("").split("does not test").length, 2);
  assert.equal(byId(v, "model-back"), undefined);
});

test("picker: opens on the current model's provider with that row selected; back shows the providers; a row picks the exact model", () => {
  const p = picker({ current: splitRef(SONNET), default: splitRef(OPUS) });
  let v = p.view();
  const rows = allById(v, "model-row");
  assert.deepEqual(rows.map((r) => [r.props["data-ref"], r.props["aria-selected"], r.props.tabIndex]), [[OPUS, "false", -1], [SONNET, "true", 0]]);
  assert.match(textOf(rows[0]!), /Claude Opus.*claude-opus-5-5.*200k context · Reasoning · Images.*default/);
  rows[0]!.props.onClick();
  assert.deepEqual(p.picked, [OPUS]);
  byId(v, "model-back")!.props.onClick();
  v = p.view();
  assert.equal(allById(v, "model-row").length, 0);
  assert.equal(allById(v, "model-provider").find((t) => t.props["aria-selected"] === "true")!.props["data-p"], "claude-bridge");
});

test("picker: a current model that is not listed is named on the provider step", () => {
  const v = picker({ current: { p: "gone", id: "m" } }).view();
  assert.match(v.text.join(""), /Now: gone\/m, not in this list/);
  assert.ok(allById(v, "model-provider").length > 0);
});

test("picker: a model that cannot be chosen here is shown with the reason and a click does nothing", () => {
  const p = picker({ current: splitRef(OPUS), blocked: (_l, m) => (m.id === "claude-opus-5-5" ? "Cannot be chosen: nope." : undefined) });
  const [opus, sonnet] = allById(p.view(), "model-row");
  assert.equal(opus!.props["aria-disabled"], "true");
  assert.match(textOf(opus!), /nope/);
  assert.equal(sonnet!.props["aria-disabled"], undefined);
  opus!.props.onClick();
  assert.deepEqual(p.picked, []);
});

test("picker: more than 200 matches = the first 200 and 'Show all N'; the search narrows", () => {
  const many: ModelList = { providers: [{ p: "big", name: "Big", n: 412 }], models: Array.from({ length: 412 }, (_, i) => ({ p: "big", id: `m${i}`, name: `Model ${i}` })) };
  const p = picker({ list: many, current: { p: "big", id: "m0" } });
  let v = p.view();
  assert.equal(allById(v, "model-row").length, CUT);
  assert.equal(textOf(byId(v, "model-show-all")!), "Show all 412");
  byId(v, "model-show-all")!.props.onClick();
  v = p.view();
  assert.equal(allById(v, "model-row").length, 412);
  byId(v, "model-search")!.props.onInput({ target: { value: "Model 41" } });
  v = p.view();
  assert.deepEqual(allById(v, "model-row").map((r) => r.props["data-ref"]), ["big/m41", "big/m410", "big/m411"]);
  assert.equal(byId(v, "model-show-all"), undefined);
});

test("picker: a current model past row 200 is shown selected (all rows then)", () => {
  const many: ModelList = { providers: [{ p: "big", name: "Big", n: 412 }], models: Array.from({ length: 412 }, (_, i) => ({ p: "big", id: `m${i}`, name: `Model ${i}` })) };
  const v = picker({ list: many, current: { p: "big", id: "m250" } }).view();
  const rows = allById(v, "model-row");
  assert.equal(rows.length, 412);
  assert.deepEqual(rows.filter((r) => r.props["aria-selected"] === "true").map((r) => [r.props["data-ref"], r.props.tabIndex]), [["big/m250", 0]]);
  assert.equal(byId(v, "model-show-all"), undefined);
});

test("picker: Escape goes model list -> providers -> close and never reaches the dialog", () => {
  const p = picker({ current: splitRef(OPUS) });
  const first = press("Escape");
  byId(p.view(), "model-picker")!.props.onKeyDown(first.e);
  assert.equal(p.closed(), 0);
  assert.ok(first.hit.stopped && first.hit.prevented);
  const second = press("Escape");
  byId(p.view(), "model-picker")!.props.onKeyDown(second.e);
  assert.equal(p.closed(), 1);
  assert.ok(second.hit.stopped);
});

test("picker: loading, failed with Retry, stale with Refresh; the action asks the server again", () => {
  const sent = wire();
  let v = picker({ list: undefined, state: { phase: "loading" } }).view();
  assert.match(v.text.join(""), /Loading the model list/);
  assert.equal(byId(v, "model-refresh"), undefined);
  v = picker({ list: undefined, state: { phase: "failed" } }).view();
  assert.equal(textOf(byId(v, "model-refresh")!), "Retry");
  byId(v, "model-refresh")!.props.onClick();
  assert.deepEqual(sent.at(-1), { t: "models.list", refresh: true });
  store.resetOnLogout();
  const again = wire();
  v = picker({ state: { phase: "limited", at: 1000 } }).view();
  assert.equal(textOf(byId(v, "model-refresh")!), "Try again");
  byId(v, "model-refresh")!.props.onClick();
  assert.deepEqual(again, [{ t: "models.list" }]);
});

test("picker and its stylesheet: no style attribute or innerHTML, no own scroller, tap targets on a phone", () => {
  const src = readFileSync(new URL("./ModelPicker.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\sstyle=|innerHTML/);
  const css = readFileSync(new URL("./modelpicker.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /overflow(-[xy])?:\s*(auto|scroll)|max-height/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|font-size:\s*\d+px/);
  assert.match(css, /@media \(max-width: 719px\)[\s\S]*min-height: 2\.75rem/);
});

// ---- model button ----------------------------------------------------------------------------------------------------------------
const button = (props: Partial<Parameters<typeof ModelButton>[0]>) => render(runtime(), ModelButton, { testid: "b", label: "Tester", value: undefined, list: undefined, isDefault: false, onClick: () => {}, ...props });

test("model button: logo from the provider, name, exact ref, 'default' where true; pi's default when nothing is named", () => {
  let v = button({ value: SONNET, isDefault: true, list: LIST });
  assert.equal(named(v, "ProviderMark")!.props.provider, "claude-bridge");
  assert.match(v.text.join(""), /Model for Tester: Claude Sonnet.*claude-bridge\/claude-sonnet-5-5.*default/);
  v = button({ value: OPUS, list: undefined });
  assert.match(v.text.join(""), /claude-opus-5-5.*not checked/);
  v = button({ isDefault: true, list: LIST });
  assert.match(v.text.join(""), /pi's default/);
  assert.equal(named(v, "ProviderMark"), undefined);
});

test("model button: an untouched pi default names the probed model only as 'usually', without its logo", () => {
  const v = button({ isDefault: true, usually: SONNET, list: LIST });
  assert.match(v.text.join(""), /pi's default \(usually Claude Sonnet\).*claude-bridge\/claude-sonnet-5-5/);
  assert.equal(named(v, "ProviderMark"), undefined);
});

// ---- dialog ----------------------------------------------------------------------------------------------------------------------
function dialog() {
  const sent = wire();
  const calls: unknown[][] = [];
  store.setConnection("up");
  store.teamCatalog.set(ROLES);
  store.teamMeta.set({ lead: SONNET });
  store.modelsState.set({ phase: "ok", list: LIST, at: 1000 });
  const hk = runtime();
  const view = () => render(hk, NewSessionDialog, { existing: [], dirs: ["/home/you/shop"], onSubmit: (...a: unknown[]) => { calls.push(a); }, onCancel: () => {} });
  const open = (slot: string) => { const v = view(); if (slot === "solo") byId(v, "solo-model")!.props.onClick({}); else named(v, "TeamPicker")!.props.onModel(slot, {}); };
  const pick = (ref: string) => named(view(), "ModelPicker")!.props.onPick(LIST.models.find((m) => `${m.p}/${m.id}` === ref));
  const submit = () => view().els.find((e) => e.name === "form")!.props.onSubmit({ preventDefault() {} });
  const team = () => { byId(view(), "team-mode-team")!.props.onChange(); named(view(), "TeamPicker")!.props.onChange({ selected: ["backend", "tests"], models: {} }); };
  return { view, open, pick, submit, team, calls, sent };
}

test("dialog: solo picks in a view of the same dialog; the form stays mounted; the model is submitted, the default sends none", () => {
  const d = dialog();
  const untouched = byId(d.view(), "solo-model")!.props;
  assert.deepEqual([untouched.value, untouched.usually, untouched.isDefault], [undefined, SONNET, true], "the probe's default is only what pi usually starts");
  d.open("solo");
  let v = d.view();
  assert.equal(v.els.find((e) => e.name === "form")!.props.hidden, true);
  assert.equal(named(v, "ModelPicker")!.props.current.id, "claude-sonnet-5-5");
  d.pick(OPUS);
  v = d.view();
  assert.equal(named(v, "ModelPicker"), undefined);
  assert.equal(v.els.find((e) => e.name === "form")!.props.hidden, false);
  assert.equal(byId(v, "solo-model")!.props.value, OPUS);
  d.submit();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", undefined, undefined, undefined, OPUS]);

  const e = dialog();
  e.open("solo");
  e.pick(SONNET);
  e.submit();
  assert.deepEqual(e.calls.at(-1), ["shop", "/home/you/shop", undefined, undefined, undefined, SONNET], "an explicit choice is sent even when it equals the reported default");
});

test("dialog: 'Use the default' undoes a choice", () => {
  const d = dialog();
  d.open("solo");
  d.pick(OPUS);
  d.open("solo");
  byId(d.view(), "model-use-default")!.props.onClick();
  assert.equal(byId(d.view(), "solo-model")!.props.value, undefined);
  assert.equal(byId(d.view(), "solo-model")!.props.isDefault, true);
  d.submit();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", undefined], "pi's default: the call is today's");
});

test("dialog: a member's and the lead's model, then the confirm screen lists provider and exact id", () => {
  const d = dialog();
  d.team();
  d.open("tests");
  assert.equal(named(d.view(), "ModelPicker")!.props.current.id, "glm-5.3");
  d.pick(OPUS);
  d.open("lead");
  d.pick(GLM);
  d.submit();
  assert.match(byId(d.view(), "team-confirm-lines") ? textOf(d.view()) : "", new RegExp(`Lead: ${GLM}.*${SONNET}.*Tester: ${OPUS}`));
  byId(d.view(), "team-confirm-start")!.props.onClick();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", ["backend", "tests"], undefined, { tests: OPUS, lead: GLM }]);
});

test("dialog: 'Use one model for all' sets the lead and every selected member; each stays editable", () => {
  const d = dialog();
  d.team();
  d.open("all");
  assert.match(textOf(d.view()), /Model for all 3 agents/);
  d.pick(OPUS);
  assert.deepEqual(named(d.view(), "TeamPicker")!.props.state.models, { lead: OPUS, backend: OPUS, tests: OPUS });
  d.open("backend");
  d.pick(SONNET);
  assert.deepEqual(named(d.view(), "TeamPicker")!.props.state.models, { lead: OPUS, tests: OPUS });
});

test("dialog: a chosen model that the list no longer offers blocks the start and says so", () => {
  const d = dialog();
  d.team();
  named(d.view(), "TeamPicker")!.props.onChange({ selected: ["backend"], models: { backend: "claude-bridge/removed" } });
  d.submit();
  const v = d.view();
  assert.equal(byId(v, "team-confirm"), undefined);
  assert.match(textOf(v), /Choose another/);
});

test("dialog: a container gets the hint and no model button, and sends no model", () => {
  const d = dialog();
  d.open("solo");
  d.pick(OPUS);
  containersStatus.set({ enabled: true, ok: true, containerSessions: [] });
  byId(d.view(), "new-container")!.props.onChange({ target: { checked: true } });
  let v = d.view();
  assert.equal(byId(v, "solo-model"), undefined);
  assert.ok(byId(v, "team-container-models-hint"));
  d.submit();
  assert.deepEqual(d.calls.at(-1), ["shop", "/home/you/shop", undefined, true]);

  const e = dialog();
  containersStatus.set({ enabled: true, ok: true, containerSessions: [] });
  e.team();
  byId(e.view(), "new-container")!.props.onChange({ target: { checked: true } });
  v = e.view();
  assert.equal(named(v, "TeamPicker")!.props.onModel, undefined);
  assert.ok(byId(v, "team-container-models-hint"));
});

// ---- team picker rows ------------------------------------------------------------------------------------------------------------
test("team picker: a model button per role and for the lead, 'Use one model for all' says how many; no onModel = no buttons", () => {
  const asked: string[] = [];
  const props = { catalog: ROLES, state: { selected: ["backend"], models: {} }, onChange: () => {}, list: LIST, lead: SONNET, onModel: (slot: string) => asked.push(slot) };
  const v = render(runtime(), TeamPicker, props);
  const buttons = v.els.filter((e) => e.name === "ModelButton");
  assert.deepEqual(buttons.map((b) => [b.props.testid, b.props.value, b.props.isDefault, b.props.disabled === true]), [["team-model-lead", SONNET, true, false], ["team-model-backend", SONNET, true, false], ["team-model-tests", GLM, true, true]]);
  buttons[1]!.props.onClick({});
  const all = byId(v, "team-model-all")!;
  assert.equal(textOf(all), "Use one model for all 2…");
  all.props.onClick({ currentTarget: {} });
  assert.deepEqual(asked, ["backend", "all"]);
  const boxed = render(runtime(), TeamPicker, { ...props, onModel: undefined });
  assert.equal(boxed.els.filter((e) => e.name === "ModelButton").length, 0);
  assert.equal(byId(boxed, "team-model-all"), undefined);
});

test("dialog: 'Use this path' keeps the solo model", () => {
  const d = dialog();
  d.open("solo");
  d.pick(OPUS);
  d.submit();
  store.progress.set(new Map([["shop", { step: "failed", code: "bad_request", path: "/srv/shop" }]]));
  const use = d.view().els.find((e) => e.name === "button" && textOf(e) === "Use this path");
  assert.ok(use, "the resolved path is offered");
  use.props.onClick();
  assert.deepEqual(d.calls.at(-1), ["shop", "/srv/shop", undefined, undefined, undefined, OPUS]);
});

test("saved preset: without a list it keeps its models; with one, a model that is gone is named", () => {
  const preset = { name: "mine", roles: ["backend"], models: { backend: "x/gone", lead: OPUS } };
  assert.deepEqual(applySaved(preset, ROLES, { models: undefined, lead: SONNET }).state.models, { lead: OPUS, backend: "x/gone" });
  const checked = applySaved(preset, ROLES, { models: [OPUS, SONNET], lead: SONNET });
  assert.deepEqual(checked.state.models, { lead: OPUS });
  assert.deepEqual(checked.skippedModels, [{ key: "backend", model: "x/gone" }]);
});

test("the form hidden behind the picker is really hidden (base.css makes every form a flex box)", () => {
  assert.match(readFileSync(new URL("./modelpicker.css", import.meta.url), "utf8"), /\.dialog form\[hidden\] \{ display: none; \}/);
});
