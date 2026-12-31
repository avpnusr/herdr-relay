// [lc116] The inbox's buttons for real: routing between two sessions and D1.10. No DOM: the component runs as a function on a small stand-in for the preact hooks.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ClientMsg, PaneNode, ServerMsg, SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";

// encoded: a data URL with raw newlines is normalised on one import path only, which loads the stand-in twice
const HOOKS = "data:text/javascript," + encodeURIComponent(`
let slots = new Map(), at = "", i = 0;
export const run = (id, fn) => { at = id; i = 0; return fn(); };
export const reset = () => { slots = new Map(); };
const slot = (make) => { const k = at + ":" + i++; if (!slots.has(k)) slots.set(k, make()); return slots.get(k); };
export const useState = (v) => { const s = slot(() => ({ v: typeof v === "function" ? v() : v })); return [s.v, (n) => { s.v = typeof n === "function" ? n(s.v) : n; }]; };
export const useRef = (v) => slot(() => ({ current: v }));
export const useEffect = (fn, deps) => { const s = slot(() => ({})); const key = JSON.stringify(deps); if (deps === undefined || s.key !== key) { s.key = key; fn(); } };
export const useLayoutEffect = useEffect;
export const useMemo = (f) => f();
export const useCallback = (f) => f;`);
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /useSignal\.ts|DecisionInbox\.tsx/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const hooks = (await import(HOOKS)) as { run<T>(id: string, fn: () => T): T; reset(): void };
const { DecisionInbox } = await import("./DecisionInbox.tsx");
const { coverageOf, decisionsOf, readSessions } = await import("./decisions.ts");
const { holdRead, readOf, workReads } = await import("../work/workclient.ts");
const { hiddenAsks, hiddenFor } = await import("./askhide.ts");
const { composerState, resetComposer, sendQuick } = await import("../composer.ts");
const { applyServerMsg, resetOnLogout, setConnection, setTransport, trees, wantTree } = await import("../store.ts");
const { orderOnPush } = await import("../sessionorder.ts");
await import("../settingsstore.ts");

const T = 1_000_000;
const lead = (session: string, paneId: string): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", agentName: "lead", gen: "aaaaaaaa" });
const tree = (name: string, p: PaneNode): SessionTree => ({ name, instance: `i-${name}`, workspaces: [], panes: { [p.paneId]: p } });
const ask = (id: string, text: string) => ({ id, text, task: "t1", since: T, options: ["Yes"] });
const SHOP = ask("aaaaaaaa", "Ship the cart?"), DOCS = ask("bbbbbbbb", "Ship the docs?");
const sessions = ["shop", "docs"].map((name) => ({ name, state: "running" })) as unknown as SessionSummary[];
let sent: ClientMsg[], now = 0;
mock.method(performance, "now", () => now);
beforeEach(() => {
  resetOnLogout(); resetComposer(); hooks.reset(); hiddenAsks.set(new Map());
  sent = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  setConnection("up");
  for (const [s, p] of [["shop", "w1:p1"], ["docs", "w2:p1"]]) { wantTree(s!); applyServerMsg({ t: "tree", tree: tree(s!, lead(s!, p!)) }); }
  orderOnPush(undefined);
});

type Node = { type: unknown; props: Record<string, unknown> };
/** Every host node of one render, with its props; the inbox's own small components are run too. */
function nodes(n: unknown, id: string, out: Node[] = []): Node[] {
  if (Array.isArray(n)) { n.forEach((x, k) => nodes(x, `${id}.${k}`, out)); return out; }
  if (n === null || typeof n !== "object") return out;
  const v = n as Node;
  if (typeof v.type === "function" && /^(AskActions|Choices|Fragment|k)$/.test(v.type.name)) return nodes(hooks.run(id, () => (v.type as (p: object) => unknown)(v.props)), `${id}>`, out);
  out.push(v);
  return nodes(v.props.children, `${id}/`, out);
}
const source = (leadPane = "w2:p1") => ({
  open: "shop", all: true, asked: "idle" as const, conn: "up" as const, loaded: true, fed: true, leadPane: "w1:p1", sessions, trees: trees.get(),
  qa: { session: "shop", a: { state: "ok" as const, holdAll: false, skipped: 0, workers: [], asks: [SHOP] } },
  read: (s: string) => ({ phase: "ok" as const, data: { t: "work.decisions" as const, session: s, state: "ok" as const, asks: s === "docs" ? [DOCS] : [], results: [], ...(s === "docs" ? { leadPane } : {}) } }),
  hidden: (s: string) => hiddenFor(hiddenAsks.get(), s),
});
const NONE = { read: "read" as const, rows: [] };
const render = (leadPane?: string): Node[] => {
  const src = source(leadPane);
  return nodes(hooks.run("inbox", () => DecisionInbox({ session: "shop", all: true, items: decisionsOf(src), coverage: coverageOf(src), others: 0, cards: [], trees: src.trees, now: T + 1000, narrow: false, assistants: NONE, onOpen: () => {} })), "root");
};
/** The button `testid` inside the group of `session`, after the tap guard has let go. */
const inGroup = (session: string, testid: RegExp, leadPane?: string): Node | undefined => {
  const all = render(leadPane);
  const group = all.find((n) => n.props["data-session"] === session)!;
  return nodes(group, `g-${session}`).find((n) => testid.test(String(n.props["data-testid"])));
};
const tap = (b: Node): void => { now += 1000; (b.props.onClick as () => void)(); };
const prompts = () => sent.filter((m) => m.t === "pane.prompt") as Array<{ session: string; pane: string; text: string }>;

test("routing: an answer to another session's question reaches that lead once and closes only that id; the open lead gets nothing", () => {
  render(); // the guard sees the list
  tap(inGroup("docs", /^decision-option-/)!);
  assert.deepEqual(prompts().map((p) => [p.session, p.pane]), [["docs", "w2:p1"]]);
  assert.match(prompts()[0]!.text, /bbbbbbbb\): Yes$/);
  applyServerMsg({ t: "prompt.result", session: "docs", pane: "w2:p1" });
  assert.deepEqual([...hiddenFor(hiddenAsks.get(), "docs")], [`bbbbbbbb:${T}`]);
  assert.equal(hiddenFor(hiddenAsks.get(), "shop").size, 0);
  assert.equal(inGroup("shop", /^decision-option-/) !== undefined, true, "the open session's question is still there");
});

test("routing: \"Already answered\" closes that id in that session", () => {
  render();
  tap(inGroup("docs", /^decision-done-/)!);
  const closes = sent.filter((m) => m.t === "ask.close") as Array<{ session: string; ask: string; op: string }>;
  assert.deepEqual(closes.map((m) => [m.session, m.ask]), [["docs", "bbbbbbbb"]]);
  applyServerMsg({ t: "work.result", op: closes[0]!.op, ok: true } as ServerMsg);
  assert.deepEqual([...hiddenFor(hiddenAsks.get(), "docs")], [`bbbbbbbb:${T}`]);
  assert.equal(prompts().length, 0);
});

test("a lead pane the live tree does not confirm: no answer buttons, the reason and a way to the session", () => {
  assert.equal(inGroup("docs", /^decision-option-/, "w2:p9"), undefined);
  assert.equal(inGroup("docs", /^decision-own-/, "w2:p9"), undefined);
  assert.ok(inGroup("docs", /^decision-done-/, "w2:p9"));
  assert.ok(inGroup("docs", /^decision-session-/, "w2:p9"));
});

test("D1.10: while any prompt is being sent, every option button is off", () => {
  const off = () => render().filter((n) => /^decision-option-/.test(String(n.props["data-testid"]))).map((n) => n.props.disabled);
  assert.deepEqual(off(), [false, false]);
  sendQuick("docs", "w2:p1", "go on");
  assert.equal(composerState.get().status, "sending");
  assert.deepEqual(off(), [true, true]);
});

test("D1.10: the hero and the drawer too: their option buttons follow any flight, not only their own pane's", () => {
  const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  assert.match(read("AttentionCard.tsx"), /const chipsDisabled = rv\.chipsDisabled \|\| cs\.status === "sending";/);
  assert.match(read("DrawerFoot.tsx"), /\.chipsDisabled \|\| state\.status === "sending";/);
});

test("bounds: 20 sessions give at most 16 subscriptions and reads; a new head reads that one again; leaving unsubscribes all", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const many = Array.from({ length: 20 }, (_, n) => ({ name: `s${n}`, state: "running" })) as unknown as SessionSummary[];
  const of = <T extends ClientMsg["t"]>(t: T) => sent.filter((m) => m.t === t) as Array<{ session: string }>;
  const answer = (session: string): void => { applyServerMsg({ t: "work.decisions", session, state: "ok", asks: [], results: [] } as ServerMsg); };
  const answerAll = (): void => { // one read of a kind in flight, 8 a second: answer each, wait out the window
    for (let k = 0; ; k++) {
      if (of("work.decisions").length <= k) mock.timers.tick(1000);
      const m = of("work.decisions")[k];
      if (m === undefined) return;
      answer(m.session);
    }
  };
  const release = readSessions("s0", many).map((session) => holdRead({ t: "work.decisions", session }));
  assert.equal(of("work.sub").length, 16);
  answerAll();
  assert.equal(of("work.decisions").length, 16);
  assert.equal(readOf(workReads.get(), { t: "work.decisions", session: "s15" }).phase, "ok");
  for (const rev of [1, 2]) { applyServerMsg({ t: "work.head", session: "s3", rev } as ServerMsg); mock.timers.tick(1000); answer("s3"); }
  assert.deepEqual(of("work.decisions").slice(16).map((m) => m.session), ["s3", "s3"], "the first head reads once, a moved one once more");
  for (const r of release) r();
  assert.equal(of("work.unsub").length, 16);
  mock.timers.reset();
});

test("a stopped session: no link into its pages, the reason instead [lc116 review P2-4]", () => {
  const stopped = [sessions[0]!, { name: "docs", state: "stopped" }] as unknown as SessionSummary[];
  const src = { ...source(), sessions: stopped, trees: new Map(), read: (s: string) => ({ phase: "ok" as const, data: { t: "work.decisions" as const, session: s, state: "ok" as const, asks: s === "docs" ? [DOCS] : [], results: s === "docs" ? [{ id: "cccccccc", title: "Guide", member: { name: "Ada", avatar: "milo" as const } }] : [] } }) };
  const out = nodes(hooks.run("inbox", () => DecisionInbox({ session: "shop", all: true, items: decisionsOf(src), coverage: coverageOf(src), others: 0, cards: [], trees: src.trees, now: T + 1000, narrow: false, assistants: NONE, onOpen: () => {} })), "root");
  const group = nodes(out.find((n) => n.props["data-session"] === "docs")!, "g-docs");
  const ids = group.map((n) => String(n.props["data-testid"] ?? ""));
  assert.equal(ids.some((i) => /^decision-(review|session)-/.test(i)), false, ids.join(" "));
  assert.equal(ids.some((i) => /^decision-done-/.test(i)), true);
  const said = group.filter((n) => typeof n.props.children === "string").map((n) => n.props.children);
  assert.ok(said.includes("This session is not running."), said.join("|"));
  assert.ok(said.includes("This session is not running. Start it to review the result."), said.join("|"));
});

test("[w114e39fb-f4] the inbox never says nothing waits while a request from an assistant waits or is unread", () => {
  const empty = (assistants: object, over: object = {}) => {
    hooks.reset();
    const out = nodes(hooks.run("inbox", () => DecisionInbox({ session: "shop", all: true, items: [], coverage: { state: "complete", head: "", lines: [], sessions: 2 }, others: 0, cards: [], trees: trees.get(), now: T, narrow: false, onOpen: () => {}, assistants: assistants as typeof NONE, ...over })), "root");
    return { said: out.filter((n) => n.props["data-testid"] === "decision-empty").map((n) => String(n.props.children)), box: out.find((n) => typeof n.type === "function" && n.type.name === "WaitingRequests") };
  };
  const waits = { read: "read", rows: [{ id: "req_aaaaaaaaaaaaaaaaaaaaaa", session: "shop" }] };
  assert.deepEqual(empty(NONE).said, ["Nothing waits for you in these 2 sessions."]);
  for (const [name, a] of [["waiting", waits], ["pending", { read: "pending", rows: [] }], ["cannot", { read: "cannot", rows: [] }]] as const) {
    assert.deepEqual(empty(a).said, [], name);
    assert.deepEqual(empty(a, { all: false }).said, [], `${name}, this session`);
    assert.deepEqual(empty(a).box?.props, a, "the block gets what there is to show");
  }
  const gaps = { coverage: { state: "gaps" as const, head: "", lines: [], sessions: 2 } };
  assert.equal(empty(waits, gaps).said.length, 0, "something was found");
  assert.equal(empty({ read: "cannot", rows: [] }, gaps).said.length, 1, "no all-clear is claimed by that line");
});
