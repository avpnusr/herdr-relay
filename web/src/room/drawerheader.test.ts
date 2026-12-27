// [lc74 T8] The drawer header, rendered as a vnode tree: .tsx compiled by rolldown and `preact/hooks` replaced by inert ones (no render library, no DOM). Focus and outside-press need a browser.
import { test } from "node:test";
import { closePanel, panelOpen, takePanelSection } from "../panelstate.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { feeds } from "../feedstore.ts";
import { trees } from "../store.ts";
import { threadKey, threads } from "../threadstore.ts";
import type { Card } from "./roomview.ts";
import { readMode, setReadMode } from "./convprefs.ts";

// `globalThis.hwGroup` stands in for the only `useState(false)` of the header: the open "Reading mode" group
const HOOKS = "data:text/javascript,export const useState=(v)=>[typeof v==='function'?v():v===false&&globalThis.hwGroup===true?true:v,(n)=>{globalThis.hwSet=n}];export const useRef=(v)=>({current:v});export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /useSignal\.ts|DrawerHeader\.tsx/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { DrawerHeader } = await import("./DrawerHeader.tsx");

type El = { type: unknown; name: string; props: Record<string, any> };
/** Every element; Icon, Avatar, ProviderMark and ModelChip are recorded by name, not run. The children of the shared Menu and its items are read too. */
function render(node: unknown, out: { els: El[]; text: string } = { els: [], text: "" }): { els: El[]; text: string } {
  if (Array.isArray(node)) for (const n of node) render(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text += `${node}`;
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, unknown> };
    if (typeof type === "function" && type.name === "Fragment") render(props.children, out);
    else { out.els.push({ type, name: typeof type === "function" ? type.name : String(type), props }); if (typeof type !== "function" || type.name === "Menu" || type.name === "MenuItem") render(props.children, out); }
  }
  return out;
}

const card: Card = { paneId: "p1", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "frontend", state: "idle", label: "Ada", model: "claude-haiku-4-5", cs: { variant: "idle", line: "available", bucket: "idle" } };
const calls: unknown[][] = [];
const log = (name: string) => (...a: unknown[]) => { calls.push([name, ...a]); };
const props = { card, now: 1_000_000_000, session: "s", tabId: "t1", narrow: false, closeRef: { current: null }, wide: false, onWide: log("wide"), pop: undefined, onPop: log("pop"), onTab: log("tab"), onClose: log("close"), queue: undefined };
const thread = (extra: object): void => { threads.set(new Map([[threadKey("s", "p1"), { key: threadKey("s", "p1"), status: "ok", entries: [], more: false, ...extra }]])); };
const view = (more: object = {}) => render(DrawerHeader({ ...props, ...more }));
const byId = (v: ReturnType<typeof view>, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id);
const textOf = (e: El): string => render(e.props.children).text;
const used = { provider: "radius", model: "claude-opus-4-6" };
const queue = (model: string) => ({ state: "ok" as const, holdAll: false, skipped: 0, workers: [], roles: [{ role: "frontend", model }] });
/** The shared Popover element of the model button (recorded, not run by the inert hooks). */
const popover = (v: ReturnType<typeof view>): El => v.els.find((e) => e.name === "Popover")!;
const trigger = (v: ReturnType<typeof view>) => render(popover(v).props.trigger);
const panel = (v: ReturnType<typeof view>): string => render(popover(v).props.children).text;

test("the Completed line under the status: only for an available agent with a record [lc94]", () => {
  assert.equal(byId(view(), "drawer-completed"), undefined);
  const done = { ...card, cs: { ...card.cs, completed: { title: "Responsive layout", at: 1_000_000_000 - 7_200_000 } } };
  const line = byId(view({ card: done }), "drawer-completed")!;
  assert.deepEqual(render(line.props.children).els[0]!.props.done, { title: "Responsive layout", age: "2 h ago" });
  assert.equal(byId(view({ card: { ...done, state: "working" } }), "drawer-completed"), undefined);
});

test("model button: modelFacts drives it — `used` wins with its provider's mark; without it the configured model or 'Not confirmed', never a guessed logo", () => {
  thread({ used });
  const v = view();
  const p = popover(v);
  assert.equal(p.props.class, "r-dh-model");
  assert.equal(p.props.label, "Model: radius claude-opus-4-6. Details");
  const inner = trigger(v);
  assert.equal(inner.els.find((e) => e.name === "ProviderMark")!.props.provider, "radius");
  assert.equal(inner.text, "radius · Opus 4.6"); // [lc90-t9] "Provider · model"; [t14] the real provider id, as in the picker
  assert.ok(byId(inner, "room-drawer-model"), "the test id stays");
  assert.ok(byId(inner, "card-model"), "the model chip test id stays");

  thread({}); // nothing confirmed: the timeline id is NOT shown as a logo or a model, and no provider is guessed from it
  const c = view({ queue: queue("claude-bridge/claude-opus-5-5") });
  const ci = trigger(c);
  assert.equal(ci.els.find((e) => e.name === "ProviderMark")!.props.provider, "", "no confirmed provider: the neutral mark");
  assert.equal(ci.text, "Configured: Opus 5.5");
  assert.ok(panel(c).includes("No model confirmed yet"));
  assert.ok(panel(c).includes("Configured: claude-bridge/claude-opus-5-5"));
  assert.ok(panel(c).includes("Last used: claude-haiku-4-5"), "the timeline model is only ever 'Last used'");
  assert.ok(!panel(c).includes("claude-haiku-4-5 Opus"), "never shown as a confirmed model");

  const n = view({ card: { ...card, model: undefined } }); // no used, no configured, no timeline id: still a truthful trigger
  assert.equal(trigger(n).text, "Not confirmed");
  assert.ok(panel(n).includes("No model confirmed yet"));
  assert.ok(!panel(n).includes("Last used"));
  assert.equal(trigger(view()).els.find((e) => e.name === "ModelChip"), undefined, "the old guessed ModelChip is gone");
});

test("model popover: provider, model id, configured on a real mismatch, and the fallback only when `home` differs from the used model or provider", () => {
  const home = { provider: "claude-bridge", model: "claude-opus-4-6", at: 1 };
  thread({ used, home }); // the quota guard's fallback keeps the model id and changes the provider
  let v = view();
  let t = panel(v);
  for (const s of ["radius", "claude-opus-4-6", "Opus 4.6", "Fallback, normally Opus 4.6 (claude-bridge)"]) assert.ok(t.includes(s), s);
  assert.ok(!t.includes("Configured:"), "a fallback is no configured-model warning");
  assert.equal(byId(trigger(v), "room-drawer-fallback")!.props.title, "Fallback, normally Opus 4.6 (claude-bridge)");
  assert.ok(popover(v).props.label.includes("Fallback, normally Opus 4.6 (claude-bridge)"));
  thread({ used, home: { provider: "radius", model: "claude-sonnet-4-6", at: 1 } });
  assert.ok(panel(view()).includes("Fallback, normally Sonnet 4.6"));
  thread({ used, home: { ...used, at: 1 } });
  assert.ok(!panel(view()).includes("Fallback"), "the same model");
  thread({ used });
  assert.ok(!panel(view()).includes("Fallback"), "no home");
  thread({ home });
  assert.ok(!panel(view()).includes("Fallback"), "no used model to compare with");

  thread({ used });
  assert.ok(!panel(view({ queue: queue("radius/claude-opus-4-6") })).includes("Configured:"), "the same model (normalised) is no mismatch");
  assert.ok(panel(view({ queue: queue("claude-bridge/claude-opus-4-6") })).includes("Configured: claude-bridge/claude-opus-4-6"));
  thread({ used });
  assert.equal(popover(view()).props.class, "r-dh-model", "always the shared popover, no native title only");
});

test("[w8869] the reported model: Set to, the sentence and the last reply; the drawer's own answer is Set too; edit and Keep never take it", () => {
  const reported = { provider: "claude-bridge", model: "claude-opus-5-5" };
  trees.set(new Map([["s", { name: "s", panes: { p1: { id: "p1", reported } } } as never]]));
  thread({ used });
  const v = view();
  assert.equal(trigger(v).text, "claude-bridge · Set to Opus 5.5");
  assert.equal(popover(v).props.label, "Model: Set to claude-bridge claude-opus-5-5. Details");
  assert.ok(panel(v).includes("The agent is set to this model. No reply from it yet."));
  assert.ok(panel(v).includes("Last reply: Opus 4.6 (radius)"));
  trees.set(new Map());
  thread({});
  assert.equal(trigger(view({ said: used })).text, "radius · Set to Opus 4.6");

  const drawer = readFileSync(new URL("./AgentDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /openEdit\(session, own\.key!, team, used === undefined \? undefined : `\$\{used\.provider\}\/\$\{used\.model\}`/, "the edit form keeps the recorded model");
  assert.match(drawer, /used\?\.provider === mismatch\.running\.provider && used\.model === mismatch\.running\.model[^\n]*onKeep/, "a reported model is never saved as the configured one");
});

test("[lc90-t9] switching possible: a Change button, and a tap on the model does the same; the label says so", () => {
  thread({ used });
  calls.length = 0;
  const v = view({ onModel: log("model") });
  const change = byId(v, "drawer-model-change")!;
  assert.equal(textOf(change), "Change");
  assert.equal(change.props["aria-label"], "Change model");
  change.props.onClick();
  popover(v).props.onPress();
  assert.deepEqual(calls, [["model"], ["model"]]);
  assert.equal(popover(v).props.label, "Model: radius claude-opus-4-6. Change");
  assert.ok(panel(v).includes("claude-opus-4-6"), "hover and focus still show the exact id");
});

test("[lc90-t9] switching not possible: no Change button, the popover says why, a tap opens it", () => {
  thread({ used });
  const v = view({ noModel: "Only pi agents can change their model here." });
  assert.equal(byId(v, "drawer-model-change"), undefined);
  assert.equal(popover(v).props.onPress, undefined);
  assert.ok(panel(v).includes("Only pi agents can change their model here."));
});

test("[lc90-t9] the header follows the feed where the thread knows nothing (a container or a thread still loading)", () => {
  thread({});
  feeds.set(new Map([["s", { session: "s", status: "ok", entries: [], models: [{ pane: "p1", used }] }]]));
  assert.equal(trigger(view()).text, "radius · Opus 4.6");
  thread({ used: { provider: "openai-codex", model: "gpt-6" } });
  assert.equal(trigger(view()).text, "openai-codex · gpt-6", "the open thread is the fresher one");
  feeds.set(new Map());
});

test("menu: details, diagnostics and the terminal; details falls back to the Overview tab until onDetails is passed", () => {
  thread({});
  assert.equal(byId(view(), "room-drawer-menu-details"), undefined, "closed");
  const v = view({ pop: "menu", onDetails: log("details") });
  assert.equal(byId(v, "room-drawer-menu")!.props["aria-expanded"], true);
  assert.equal(byId(v, "room-drawer-menu-terminal")!.props.href, "#/s/s/t/t1/p/p1");
  calls.length = 0;
  byId(v, "room-drawer-menu-diagnostics")!.props.onClick();
  assert.deepEqual(calls, [["pop", undefined]]);
  assert.equal(panelOpen.get(), true);
  assert.equal(takePanelSection(), "diagnostics");
  closePanel();
  calls.length = 0;
  byId(v, "room-drawer-menu-details")!.props.onClick();
  assert.deepEqual(calls, [["pop", undefined], ["details"]]);
  calls.length = 0;
  byId(view({ pop: "menu" }), "room-drawer-menu-details")!.props.onClick();
  assert.deepEqual(calls, [["pop", undefined], ["tab", "overview", true]]);
});

test("menu button: a press and the arrows open it, a second press closes it; the keys inside are the shared Menu's (ui/menu.test.ts)", () => {
  thread({});
  calls.length = 0;
  let stopped = 0;
  const key = (k: string) => ({ key: k, preventDefault: () => { stopped++; } });
  byId(view(), "room-drawer-menu")!.props.onClick();
  byId(view(), "room-drawer-menu")!.props.onKeyDown(key("ArrowUp"));
  byId(view(), "room-drawer-menu")!.props.onKeyDown(key("Enter"));
  byId(view({ pop: "menu" }), "room-drawer-menu")!.props.onClick();
  assert.deepEqual(calls, [["pop", "menu"], ["pop", "menu"], ["pop", undefined]]);
  assert.equal(stopped, 1);
  const menu = view({ pop: "menu" }).els.find((e) => e.name === "Menu")!;
  assert.deepEqual([menu.props.id, menu.props.label], ["r-dh-menu", "More actions"]);
  calls.length = 0;
  menu.props.onClose();
  assert.deepEqual(calls, [["pop", undefined]]);
});

test("[lc91] menu: the reading group opens in place; a choice keeps the reader's place, stores the mode and closes the menu; no search entry", () => {
  thread({});
  const g = globalThis as { hwGroup?: boolean; hwSet?: unknown };
  const row = (v: ReturnType<typeof view>) => byId(v, "room-drawer-menu-reading")!;
  const closed = view({ pop: "menu" });
  assert.equal(row(closed).props.expanded, false);
  assert.equal(row(closed).props.trail, "Clean");
  assert.equal(byId(closed, "conv-mode-clean"), undefined);
  assert.equal(byId(closed, "room-drawer-menu-search"), undefined);
  row(closed).props.onClick();
  assert.equal(g.hwSet, true);
  g.hwGroup = true;
  const open = view({ pop: "menu", onMode: log("mode") });
  assert.equal(row(open).props.expanded, true);
  assert.deepEqual(["clean", "detailed", "technical"].map((id) => byId(open, `conv-mode-${id}`)!.props.checked), [true, false, false]);
  calls.length = 0;
  byId(open, "conv-mode-technical")!.props.onClick();
  assert.deepEqual(calls, [["pop", undefined], ["mode"]]);
  assert.equal(readMode.get(), "technical");
  setReadMode("clean");
  g.hwGroup = false;
});

test("[lc91] the header's search is there at every width and says whether it is open", () => {
  thread({});
  for (const narrow of [false, true]) {
    calls.length = 0;
    const b = byId(view({ narrow, find: true, onFind: log("find") }), "room-drawer-search")!;
    assert.equal(b.props["aria-pressed"], true);
    b.props.onClick();
    assert.deepEqual(calls, [["find"]]);
  }
});

test("expand and close; no expand on a phone", () => {
  thread({});
  calls.length = 0;
  assert.equal(byId(view(), "room-drawer-expand")!.props["aria-label"], "Expand");
  byId(view({ wide: true }), "room-drawer-expand")!.props.onClick();
  assert.equal(byId(view({ wide: true }), "room-drawer-expand")!.props["aria-label"], "Restore size");
  byId(view(), "room-drawer-close")!.props.onClick();
  assert.deepEqual(calls, [["wide", false], ["close"]]);
  assert.equal(byId(view({ narrow: true }), "room-drawer-expand"), undefined);
});

test("source: read only (no hold, no timer), text nodes only", () => {
  const src = readFileSync(new URL("DrawerHeader.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /hold[A-Z]|setTimeout|setInterval|\bsend\(|innerHTML|\sstyle=/);
});

test("[lc76 p1] a phone: the name stays reachable (title) when its lines are clamped, and the state chip is one word so both chips share a row", () => {
  thread({});
  const waiting = { ...card, state: "waiting" as const, waiting: { on: "backend", text: "x", since: 1 } };
  const v = view({ narrow: true, card: waiting });
  assert.equal(v.els.find((e) => e.name === "h2")!.props.title, "Ada");
  assert.match(v.text, /Waiting(?! for)/);
  assert.match(view({ card: waiting }).text, /Waiting for Backend developer/, "a wide drawer keeps the whole chip");
});
