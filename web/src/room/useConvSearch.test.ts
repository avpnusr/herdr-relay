// [lc91-b] The conversation search of the drawer (useConvSearch.ts): its state over opens, tab changes and reads. A tiny hook runtime, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { ThreadState } from "../threadstore.ts";
import { markSeen } from "./convprefs.ts";

interface Runtime { slots: unknown[]; at: number }
const g = globalThis as unknown as { rt: Runtime };
const HOOKS = "data:text/javascript," + encodeURIComponent(`
const slot = (make) => { const r = globalThis.rt, i = r.at++; if (!(i in r.slots)) r.slots[i] = make(); return [r, i]; };
export const useState = (v) => { const [r, i] = slot(() => (typeof v === "function" ? v() : v)); return [r.slots[i], (n) => { r.slots[i] = typeof n === "function" ? n(r.slots[i]) : n; }]; };
export const useRef = (v) => { const [r, i] = slot(() => ({ current: v })); return r.slots[i]; };
export const useEffect = () => {}; export const useLayoutEffect = () => {};
`);
registerHooks({
  resolve: (spec, context, next) => (spec === "preact/hooks" ? { url: HOOKS, shortCircuit: true } : next(spec, context)),
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { useConvSearch } = await import("./useConvSearch.ts");
const { ConvFind } = await import("./ConvFind.tsx");

const bubble = (at: number, text: string): ThreadEntry => ({ k: "you", at, text }) as ThreadEntry;
const thread = (entries: ThreadEntry[], more = false): ThreadState => ({ key: "k", status: "ok", entries, more }) as ThreadState;
const entries = [bubble(10, "alpha one"), bubble(20, "beta"), bubble(30, "alpha two")];

function mount(pane: string, over: Record<string, unknown> = {}) {
  const rt: Runtime = { slots: [], at: 0 };
  let input = { session: "s-search", pane, viewing: true, thread: thread(entries), feed: undefined, tree: { name: "s", instance: "i", workspaces: [], panes: {} }, label: "Ada", ...over };
  const render = (more: Record<string, unknown> = {}) => { input = { ...input, ...more }; g.rt = rt; rt.at = 0; return useConvSearch(input as never); };
  return render;
}

test("closed: nothing is computed; open: the matches, oldest first, the newest is the current one", () => {
  const r = mount("p1");
  assert.equal(r().shown, false);
  assert.equal(r().rows, 0);
  r().show();
  assert.equal(r().shown, true);
  assert.equal(r().rows, 3);
  r().ask("alpha");
  const s = r();
  assert.equal(s.hits.length, 2);
  assert.equal(s.hit, s.hits[1]);
  assert.equal(s.at, 2);
  assert.equal(s.step(-1), s.hits[0]);
  assert.equal(r().at, 1);
});

test("close keeps the query and the sender and drops the current match and the filters; not on screen = not shown", () => {
  const r = mount("p2");
  r().show();
  r().ask("alpha");
  r().pick("you");
  r().setFilters(true);
  r().close();
  r().show();
  const s = r();
  assert.deepEqual([s.query, s.sender, s.hit, s.filters], ["alpha", "you", undefined, false]);
  assert.equal(s.hits.length, 2);
  assert.equal(r({ viewing: false }).shown, false);
});

test("First unread is what was unseen when the conversation was entered, also after the view marked it seen", () => {
  markSeen("s-search", "p3", 10);
  const r = mount("p3");
  r(); // the view mounts in this render; its effect marks the newest afterwards
  markSeen("s-search", "p3", 30);
  r().show();
  const unread = r().jumps.find((j) => j.id === "unread");
  assert.ok(unread?.key?.includes("20"), JSON.stringify(unread));
  // entered again (another tab and back): read now, nothing is unread
  r({ viewing: false });
  r({ viewing: true });
  assert.equal(r().jumps.find((j) => j.id === "unread"), undefined);
});

test("older messages: more, loading, failed, capped at the kept maximum, none", () => {
  const r = mount("p4");
  r().show();
  assert.equal(r().older, "none");
  assert.equal(r({ thread: thread(entries, true) }).older, "more");
  assert.equal(r({ thread: { ...thread(entries, true), older: "loading" } }).older, "loading");
  assert.equal(r({ thread: { ...thread(entries, true), older: "failed" } }).older, "failed");
  assert.equal(r({ thread: thread(Array.from({ length: 600 }, (_, i) => bubble(i, `m${i}`)), true) }).older, "capped");
  assert.equal(r({ thread: thread([], false) }).none, true);
  assert.equal(r({ thread: undefined }).none, false, "loading is not 'no conversation'");
});

/** The text of the toolbar's vnode tree (the icons are not run). */
const textOf = (node: unknown): string => Array.isArray(node) ? node.map(textOf).join("") : typeof node === "string" || typeof node === "number" ? `${node}` : node !== null && typeof node === "object" ? textOf((node as { props: { children?: unknown } }).props.children) : "";

test("the toolbar says nothing about matches while the conversation is still loading [lc91-f]", () => {
  const r = mount("p-loading", { thread: undefined });
  r().show();
  r().ask("alpha");
  const draw = (): string => { const search = r(); g.rt = { slots: [], at: 0 }; return textOf(ConvFind({ search, onStep: () => {}, onOlder: () => {}, onJump: () => {}, onClose: () => {} })); };
  assert.equal(r().loading, true);
  assert.doesNotMatch(draw(), /No match/);
  r({ thread: thread(entries) });
  assert.match(draw(), /2 matches|2 messages/, "read: the matches are counted");
});
