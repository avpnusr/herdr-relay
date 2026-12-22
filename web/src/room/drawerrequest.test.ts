// [lc76 3b] The drawer's requests and the reader's places, on the real components: a tiny hook runtime (no DOM in the repo's tests), .tsx compiled by rolldown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { ReadPos } from "./useReadingPosition.ts";
import type { Card } from "./roomview.ts";

interface Effect { deps?: unknown[]; run: () => (() => void) | void; changed: boolean; off?: () => void }
interface Runtime { slots: unknown[]; effects: Effect[]; at: number; eat: number }
const g = globalThis as unknown as { rt: Runtime; document: unknown; CSS: unknown };
const HOOKS = "data:text/javascript," + encodeURIComponent(`
const slot = (make) => { const r = globalThis.rt, i = r.at++; if (!(i in r.slots)) r.slots[i] = make(); return [r, i]; };
export const useState = (v) => { const [r, i] = slot(() => (typeof v === "function" ? v() : v)); return [r.slots[i], (n) => { r.slots[i] = typeof n === "function" ? n(r.slots[i]) : n; }]; };
export const useRef = (v) => { const [r, i] = slot(() => ({ current: v })); return r.slots[i]; };
export const useLayoutEffect = (run, deps) => { const r = globalThis.rt, i = r.eat++, old = r.effects[i]; const changed = old === undefined || deps === undefined || deps.some((d, n) => !Object.is(d, old.deps[n])); r.effects[i] = { ...old, run, deps, changed }; };
export const useEffect = () => {};
export const useMemo = (f) => f(); export const useCallback = (f) => f; export const useId = () => "id";
`);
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
g.document = { addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null, activeElement: null };
g.CSS = { escape: (s: string) => s };
const { AgentDrawer } = await import("./AgentDrawer.tsx");
const { ActivityTab } = await import("./ActivityTab.tsx");
const { threadKey, threads } = await import("../threadstore.ts");

interface V { type: unknown; ref?: { current: unknown }; props: Record<string, any> }
function find(node: unknown, hit: (v: V) => boolean): V[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, hit));
  if (node === null || typeof node !== "object") return [];
  const v = node as V;
  return [...(hit(v) ? [v] : []), ...find(v.props?.children, hit)];
}
const named = (node: unknown, name: string): V | undefined => find(node, (v) => typeof v.type === "function" && v.type.name === name)[0];

const card: Card = { paneId: "w1:p2", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "backend", state: "idle", label: "Ada", cs: { variant: "idle", line: "available", bucket: "idle" } };
const tree = { name: "s", instance: "i", workspaces: [], panes: {} };

/** One mounted drawer; `props` can change between renders, `unmount` runs the effect cleanups. */
function mount(over: Record<string, unknown> = {}, paneId = card.paneId) {
  const rt: Runtime = { slots: [], effects: [], at: 0, eat: 0 };
  const body = { scrollTop: 0, scrollHeight: 2000, clientHeight: 500, getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => [] };
  let props: Record<string, unknown> = { card: { ...card, paneId }, session: "s", tabId: "t", tree, feed: undefined, queue: undefined, cards: [card], handoffs: [], asks: [], leadName: "Milo", now: 100_000, canMsg: false, narrow: false, back: "room", wide: false, onWide: () => {}, paneStatus: undefined, onClose: () => {}, request: 1, ...over };
  let out: unknown;
  const render = (more: Record<string, unknown> = {}) => {
    props = { ...props, ...more };
    // a state set inside an effect shows in the next pass
    for (let pass = 0; pass < 2; pass++) {
      g.rt = rt; rt.at = 0; rt.eat = 0;
      out = (AgentDrawer as (p: unknown) => unknown)(props);
      const scroller = find(out, (v) => v.props?.id === "r-drawer-body")[0];
      if (scroller?.ref !== undefined) scroller.ref.current = body;
      for (const e of rt.effects) if (e.changed) { e.changed = false; e.off?.(); e.off = e.run() ?? undefined; }
    }
  };
  render();
  const tabButton = (id: string) => find(out, (v) => v.props?.["data-testid"] === `room-drawer-tab-${id}`)[0]!;
  return {
    body, render,
    tab: () => ["conversation", "overview", "activity"].find((id) => tabButton(id).props["aria-selected"]),
    pick: (id: string) => { tabButton(id).props.onClick(); render(); },
    position: () => named(out, "ConversationView")!.props.position as ReadPos,
    activity: () => named(out, "ActivityTab")!.props as { onConversation: (row?: string) => void; position: ReadPos; entries?: readonly ThreadEntry[] },
    unmount: () => { for (const e of rt.effects) e.off?.(); },
  };
}

test("a new request retargets the open drawer; a plain re-render never does", () => {
  const d = mount({}, "w1:p3");
  d.pick("activity");
  d.render({ now: 200_000 });
  assert.equal(d.tab(), "activity", "the reader's tab stays");
  d.render({ request: 2 }); // the same target again: a push tap on the open agent
  assert.equal(d.tab(), "conversation");
});

test("a targeted request goes to the latest, also on the tab already shown", () => {
  const d = mount({}, "w1:p4");
  d.position().stuck = false;
  d.body.scrollTop = 40;
  d.render({ request: 2, latest: true });
  assert.equal(d.position().stuck, true);
  assert.equal(d.body.scrollTop, 2000);
});

test("positions survive closing and reopening, only when scrolled up; a targeted open wins", () => {
  const a = mount({}, "w1:p5");
  Object.assign(a.position(), { stuck: false, anchor: { key: "bubble:1:0", offset: 5, scrollTop: 40 } });
  a.pick("overview");
  a.body.scrollTop = 120;
  a.unmount();
  const b = mount({ initialTab: "overview" }, "w1:p5"); // back from the terminal
  assert.equal(b.body.scrollTop, 120, "the Overview's place, saved by the close");
  b.pick("conversation");
  assert.deepEqual([b.position().stuck, b.position().anchor?.key], [false, "bubble:1:0"]);
  b.unmount();
  assert.equal(mount({ latest: true }, "w1:p5").position().stuck, true, "a push tap or an ask opens at the latest");
  assert.equal(mount({}, "w1:p6").position().stuck, true, "per agent");
});

test("Activity gets no entries while the thread loads; close and reopen on Activity keep the anchor [lc76-fx7]", () => {
  const thread = (status: "loading" | "ok") => threads.set(new Map([[threadKey("s", "w1:p8"), { key: threadKey("s", "w1:p8"), status, entries: [], more: false }]]));
  thread("ok");
  const a = mount({}, "w1:p8");
  a.pick("activity");
  assert.deepEqual(a.activity().entries, []);
  const kept = a.activity().position;
  Object.assign(kept, { anchor: { key: "b", offset: 5, scrollTop: 40 }, pending: true }); // ActivityTab is not run here: it says its list is not loaded
  a.unmount();
  thread("loading");
  const b = mount({ initialTab: "activity" }, "w1:p8");
  assert.equal(b.activity().entries, undefined);
  assert.equal(b.activity().position.anchor?.key, "b");
  threads.set(new Map());
});

test("an Activity item opens the conversation at its message", () => {
  const d = mount({}, "w1:p7");
  d.pick("activity");
  const conversation = d.activity();
  conversation.onConversation("msg:1000:0");
  d.render();
  assert.equal(d.tab(), "conversation");
  assert.deepEqual([d.position().stuck, d.position().anchor?.key, d.position().anchor?.offset], [false, "msg:1000:0", 0]);
});

test("ActivityTab: each message event names its own conversation row", () => {
  const entries: ThreadEntry[] = [
    { k: "assistant", at: 500, text: "a" },
    { k: "msg-in", at: 1000, id: "m1", from: "s.lead", text: "one" },
    { k: "you", at: 2000, text: "two" },
  ];
  const rows: (string | undefined)[] = [];
  g.rt = { slots: [], effects: [], at: 0, eat: 0 };
  const out = (ActivityTab as (p: unknown) => unknown)({ card, session: "s", cards: [card], now: 5000, entries, onConversation: (row?: string) => rows.push(row) });
  for (const b of find(out, (v) => String(v.props?.["data-testid"] ?? "").startsWith("activity-open-conversation-"))) b.props.onClick();
  assert.deepEqual(rows, ["bubble:2000:0", "msg:1000:0"]);
});
