// [lc90 t9] The drawer's model panel and status line, as vnode trees (.tsx through rolldown, no DOM; `preact/hooks` is a tiny stateful stand-in). Focus needs a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { askModel, switches, type Target } from "../modelswitch.ts";
import * as store from "../store.ts";

interface Runtime { cells: unknown[]; at: number }
const g = globalThis as unknown as { hk: Runtime };
g.hk = { cells: [], at: 0 };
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
const { ModelSwitchPanel, ModelSwitchLine } = await import("./ModelSwitchPanel.tsx");

type El = { name: string; props: Record<string, any> };
/** Every element; components are recorded by name, not run. */
function walk(node: unknown, out: { els: El[]; text: string } = { els: [], text: "" }): { els: El[]; text: string } {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text += `${node}`;
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (type === Fragment) walk(props.children, out);
    else { out.els.push({ name: typeof type === "function" ? type.name : String(type), props }); if (typeof type !== "function") walk(props.children, out); }
  }
  return out;
}

const T: Target = { session: "s", pane: "p1", instance: "i1", gen: "0123abcd" };
const FROM = { provider: "radius", model: "claude-opus-4-6" };
const LISTED = { providers: [{ p: "openai-codex", name: "OpenAI", n: 1 }, { p: "radius", name: "Radius", n: 1 }], models: [{ p: "openai-codex", id: "gpt-6", name: "GPT 6", ctx: 128000 }, { p: "radius", id: "claude-opus-4-6", name: "Claude Opus 4.6" }] };
let sent: any[] = [];
let closed = 0;
const answer = (over: object = {}): void => store.applyServerMsg({ t: "model.state", session: "s", pane: "p1", current: FROM, thinking: "low", busy: false, tokens: 180000, ...LISTED, ...over } as never);
const props = { target: T, name: "Ada", working: false, onClose: () => { closed++; } };
const view = (more: object = {}) => { g.hk.at = 0; return walk(ModelSwitchPanel({ ...props, ...more } as never)); };
const byId = (v: ReturnType<typeof view>, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id);
const picker = (v: ReturnType<typeof view>): El => v.els.find((e) => e.name === "ModelPicker")!;
const pick = (i: number): void => picker(view()).props.onPick(LISTED.models[i]);

beforeEach(() => {
  g.hk = { cells: [], at: 0 };
  closed = 0;
  store.resetOnLogout();
  sent = [];
  store.setTransport({ send: (m) => { sent.push(m); return true; } });
  askModel(T);
});

test("waiting and failing: plain words; `not_loaded` says what to do; a final refusal has no retry", () => {
  assert.ok(view().text.includes("Asking Ada for its models…"));
  store.applyServerMsg({ t: "model.failed", session: "s", pane: "p1", op: "get", code: "not_loaded" });
  const v = view();
  assert.match(v.text, /Run the Relay installer.*\/reload/);
  byId(v, "drawer-model-retry")!.props.onClick();
  assert.equal(sent.length, 2);
  store.applyServerMsg({ t: "model.failed", session: "s", pane: "p1", op: "get", code: "gone" });
  assert.equal(byId(view(), "drawer-model-retry"), undefined);
});

test("picker: the agent's own list with its current model; picking it again just closes", () => {
  answer();
  const p = picker(view());
  assert.deepEqual(p.props.current, { p: "radius", id: "claude-opus-4-6" });
  assert.equal(p.props.list.models.length, 2);
  pick(1);
  assert.equal(closed, 1);
  assert.equal(byId(view(), "drawer-model-confirm"), undefined);
});

test("confirm: both exact ids, the context warning only when both numbers are known, the relaunch note, no choice for an idle agent", () => {
  answer();
  pick(0);
  const v = view({ configured: "claude-bridge/claude-opus-5-5" });
  for (const s of ["radius/claude-opus-4-6", "openai-codex/gpt-6", "about 180k tokens", "GPT 6 takes 128k", "Ada starts on claude-bridge/claude-opus-5-5 again"]) assert.ok(v.text.includes(s), s);
  assert.equal(byId(v, "drawer-model-when-now"), undefined);
  assert.ok(view().text.includes("A relaunch restores the configured model."));
  answer({ tokens: null });
  byId(v, "drawer-model-apply")!.props.onClick();
  assert.equal(sent.at(-1).when, "now");
  assert.deepEqual(sent.at(-1).to, { provider: "openai-codex", model: "gpt-6" });
  assert.equal(closed, 1);
});

test("confirm: unknown tokens say nothing; while the agent works `After this task` is the default, `Now` explains itself; no interrupt", () => {
  answer({ tokens: null, busy: true });
  pick(0);
  let v = view();
  assert.ok(!v.text.includes("tokens"));
  assert.equal(byId(v, "drawer-model-when-settled")!.props.checked, true);
  assert.ok(!/interrupt|stop/i.test(v.text));
  byId(v, "drawer-model-when-now")!.props.onChange();
  v = view();
  assert.ok(v.text.includes("Ada finishes the current answer on Claude Opus 4.6. The next step uses GPT 6."));
  byId(v, "drawer-model-back")!.props.onClick();
  assert.equal(byId(view(), "drawer-model-confirm"), undefined);
  pick(0);
  byId(view(), "drawer-model-apply")!.props.onClick();
  assert.equal(sent.at(-1).when, "now");
});

test("confirm while the pane works (the list said idle): after this task by default", () => {
  answer();
  g.hk.at = 0;
  picker(view({ working: true })).props.onPick(LISTED.models[0]);
  byId(view({ working: true }), "drawer-model-apply")!.props.onClick();
  assert.equal(sent.at(-1).when, "settled");
});

test("no current model: nothing can be sent", () => {
  answer({ current: null });
  assert.equal(byId(view(), "drawer-model-apply"), undefined);
  assert.equal(view().els.find((e) => e.name === "ModelPicker"), undefined);
  assert.ok(view().text.includes("Ada has no model selected."));
});

test("Escape: confirm goes back, the panel closes; neither reaches the drawer", () => {
  answer();
  pick(0);
  let stopped = 0;
  const esc = () => ({ key: "Escape", preventDefault: () => {}, stopPropagation: () => { stopped++; } });
  byId(view(), "drawer-model-panel")!.props.onKeyDown(esc());
  assert.equal(byId(view(), "drawer-model-confirm"), undefined);
  byId(view(), "drawer-model-panel")!.props.onKeyDown(esc());
  assert.deepEqual([stopped, closed], [2, 1]);
});

test("status line: a live region that is always there; its buttons come with the state", () => {
  const line = (l: object | undefined) => walk(ModelSwitchLine({ line: l as never, onCancel: () => { closed += 10; }, onDismiss: () => { closed++; } }));
  const empty = line(undefined);
  assert.equal(empty.els[0]!.props.role, "status");
  assert.equal(empty.text, "");
  const v = line({ state: "pending", text: "Changes after this task.", cancel: true });
  assert.equal(v.els[0]!.props["data-state"], "pending");
  byId(v, "drawer-model-cancel")!.props.onClick();
  assert.equal(byId(v, "drawer-model-dismiss"), undefined);
  byId(line({ state: "failed", text: "x", dismiss: true }), "drawer-model-dismiss")!.props.onClick();
  assert.equal(closed, 11);
  assert.equal(switches.get().size, 1);
});

test("source: text nodes only, no timer, no style attribute", () => {
  assert.doesNotMatch(readFileSync(new URL("ModelSwitchPanel.tsx", import.meta.url), "utf8"), /setTimeout|setInterval|innerHTML|\sstyle=/);
});

test("source (drawer): the picker takes the tabs' place, asks on open only, and every refusal has its own reason", () => {
  const d = readFileSync(new URL("AgentDrawer.tsx", import.meta.url), "utf8");
  assert.equal(d.match(/askModel\(/g)?.length, 1, "asked in openModel only");
  assert.match(d, /CODE_TEXT\.container : node === undefined \? CODE_TEXT\.gone : node\.agent !== "pi" \? CODE_TEXT\.not_pi/);
  assert.match(d, /\{picking \? <ModelSwitchPanel /);
  assert.match(d, /if \(e\.key === "Escape" && pickingRef\.current\)/);
  assert.match(d, /useEffect\(\(\) => \(\) => dropAsk\(session, pane\), \[session, pane, node\?\.gen\]\)/);
  assert.match(d, /<ModelSwitchLine line=\{line\}/);
});

test("[lc90 t18] the Now and New rows name a provider by its real id, like the drawer header", () => {
  answer();
  pick(0);
  const t = view().text;
  assert.ok(t.includes("radius · Claude Opus 4.6") && t.includes("openai-codex · GPT 6"), t);
  assert.ok(!/OpenAI ·|Radius ·/.test(t), t);
});
