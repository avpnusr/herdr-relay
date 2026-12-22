// [lc76 fx3] Folded/clipped boxes render no live links; open boxes do (P1). Rendered as VNode trees: .tsx is
// compiled by rolldown and `preact/hooks` is replaced by inert stubs (no DOM in the repo's tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { lastMessageKey, lastMessages } from "../lastmessage.ts";
import { threadKey, threads } from "../threadstore.ts";
import type { Card } from "./roomview.ts";

const HOOKS = "data:text/javascript,export const useState=(v)=>[typeof v==='function'?v():v,()=>{}];export const useRef=(v)=>({current:v});export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';";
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
const { Markdown } = await import("../Markdown.tsx");
const { MessagesView } = await import("./MessagesView.tsx");
const { OverviewTab } = await import("./OverviewTab.tsx");
const { ConversationView } = await import("./ConversationView.tsx");
const { AgentDrawer } = await import("./AgentDrawer.tsx");
const { ReplyDialog } = await import("../ReplyDialog.tsx");

interface El { type: unknown; name: string; props: Record<string, any> }
const EXPAND = new Set(["Markdown", "Row", "AssignRow", "LongText", "ConversationView"]);
/** Recursively expands the components under test and returns plain elements. */
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (node === null || typeof node !== "object") return node;
  const v = node as { type: any; props: Record<string, any> };
  const name = typeof v.type === "function" ? v.type.name : typeof v.type === "string" ? v.type : "";
  if (name === "Fragment" || typeof v.type === "symbol") return expand(v.props?.children);
  if (typeof v.type === "function") {
    if (EXPAND.has(name)) return expand(v.type({ ...v.props }));
    return { type: v.type, name, props: { ...v.props, children: expand(v.props?.children) } };
  }
  return { type: v.type, name, props: { ...v.props, children: expand(v.props?.children) } };
}
function walk(node: unknown, visit: (el: El) => void): void {
  if (Array.isArray(node)) for (const n of node) walk(n, visit);
  else if (node !== null && typeof node === "object") {
    const el = node as El;
    if (typeof el.type !== "object" && el.props !== undefined) visit(el);
    walk(el.props?.children, visit);
  }
}
function anchors(node: unknown): string[] {
  const out: string[] = [];
  walk(expand(node), (el) => { if (el.type === "a") out.push(String(el.props.href)); });
  return out;
}
function byId(node: unknown, id: string): El | undefined {
  let found: El | undefined;
  walk(expand(node), (el) => { if (found === undefined && el.props?.id === id) found = el; });
  return found;
}

const LINK_URL = "https://a.example/x";
const pane = (id: string, name: string) => ({ paneId: id, tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: name });
const tree: SessionTree = { name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", "lead"), "w1:p2": pane("w1:p2", "backend") } };
const feedEntry = (id: string, text: string): FeedEntry => ({ id, at: 1_800_000_000_000 - 60_000, from: "s.lead", to: "s.backend", text, state: "confirmed", fromPane: "w1:p1", toPane: "w1:p2" });
const feed = (text: string): FeedState => ({ session: "s", status: "ok", entries: [feedEntry("m1", text)] });
const card: Card = { paneId: "w1:p2", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "backend", state: "idle", label: "Ada", cs: { variant: "idle", line: "available", bucket: "idle" } };

test("Markdown: links false renders 0 <a>; links true renders 1 <a>", () => {
  assert.deepEqual(anchors(Markdown({ text: `see ${LINK_URL} now`, links: false })), []);
  assert.deepEqual(anchors(Markdown({ text: `see ${LINK_URL} now`, links: true })), [LINK_URL]);
});

test("MessagesView: folded = 0 <a>, open = 1 <a>", () => {
  const folded = MessagesView({ session: "s", tree, feed: feed(`see ${LINK_URL} ` + "word ".repeat(80)) });
  assert.equal(anchors(folded).length, 0);
  const open = MessagesView({ session: "s", tree, feed: feed(`see ${LINK_URL} now`) });
  assert.equal(anchors(open).length, 1);
});

test("OverviewTab assignment message: folded = 0 <a>, open/fits = 1 <a>", () => {
  const props = (full: string) => ({ card, session: "s", now: 100_000, leadName: "Milo", queue: undefined, handoffs: [], cards: [card], terminalHref: "#/t", msgs: { from: { label: "Latest message from Milo", line: "x", full, truncated: false } } });
  const folded = OverviewTab(props(`see ${LINK_URL} ` + "word ".repeat(80)));
  const boxFolded = byId(folded, "r-drawer-from");
  assert.equal(anchors(boxFolded?.props.children).length, 0);
  const open = OverviewTab(props(`see ${LINK_URL} now`));
  const boxOpen = byId(open, "r-drawer-from");
  assert.equal(anchors(boxOpen?.props.children).length, 1);
  assert.match(String(boxOpen?.props.class), /is-open/);
});

test("ConversationView message between agents: folded LongText = 0 <a>, short/open = 1 <a>", () => {
  const render = (text: string) => {
    const key = threadKey("s", "w1:p2");
    threads.set(new Map([[key, { key, status: "ok", entries: [{ k: "msg-in", at: 5, id: "m1", from: "s.lead", text }], more: false }]]));
    return ConversationView({ session: "s", pane: "w1:p2", tree, feed: undefined, label: "Ada" });
  };
  assert.equal(anchors(render(`see ${LINK_URL} ` + "word ".repeat(220))).length, 0);
  assert.equal(anchors(render(`see ${LINK_URL} now`)).length, 1);
  threads.set(new Map());
});

test("AgentDrawer last message: folded = 0 <a> and no is-open; fits = 1 <a> and is-open", () => {
  const render = (text: string) => {
    lastMessages.set(new Map([[lastMessageKey("s", "w1:p2"), { key: lastMessageKey("s", "w1:p2"), status: "ok", text, truncated: false, at: 1000 }]]));
    const key = threadKey("s", "w1:p2");
    threads.set(new Map([[key, { key, status: "none", entries: [], more: false }]]));
    return AgentDrawer({ card, session: "s", tabId: "t1", tree, feed: undefined, queue: undefined, cards: [card], handoffs: [], asks: [], leadName: "Milo", now: 100_000, canMsg: false, narrow: false, back: "room", request: 1, wide: false, onWide: () => {}, paneStatus: undefined, onClose: () => {} });
  };
  const foldedTree = render("word ".repeat(80) + `see ${LINK_URL} done`);
  const folded = byId(foldedTree, "r-drawer-last");
  assert.equal(anchors(folded?.props.children).length, 0);
  assert.doesNotMatch(String(folded?.props.class), /is-open/);
  const fitTree = render(`see ${LINK_URL} now`);
  const fit = byId(fitTree, "r-drawer-last");
  assert.equal(anchors(fit?.props.children).length, 1);
  assert.match(String(fit?.props.class), /is-open/);
  threads.set(new Map());
  lastMessages.set(new Map());
});

test("ReplyDialog last message: links false = 0 <a> (both branches pinned in the source test)", () => {
  lastMessages.set(new Map([[lastMessageKey("s", "w1:p2"), { key: lastMessageKey("s", "w1:p2"), status: "ok", text: `see ${LINK_URL} now`, truncated: false, at: 1000 }]]));
  const out = ReplyDialog({ session: "s", pane: "w1:p2", label: "Ada", paneStatus: undefined, onClose: () => {} });
  assert.equal(anchors(out).length, 0);
  lastMessages.set(new Map());
});
