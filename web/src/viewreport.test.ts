import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { parseRoute, type Route } from "./route.ts";
import { replayHooks, trees } from "./store.ts";
import { ACTIVE_MS, HEARTBEAT_MS, realEnv, startViewReporter, viewMessage } from "./viewreport.ts";

const TAB: Route = { name: "tab", session: "s1", tab: "w1:t1" };
const NONE: ClientMsg = { t: "view" };
const AT: ClientMsg = { t: "view", session: "s1", tab: "w1:t1" };

test("viewMessage: a target only when visible, focused, active and on a tab route", () => {
  const m = (o: { visible?: boolean; focused?: boolean; idle?: number; route?: Route }) =>
    viewMessage({ visible: o.visible ?? true, focused: o.focused ?? true, lastActivityAt: 1000, now: 1000 + (o.idle ?? 0), route: o.route ?? TAB });
  assert.deepEqual(m({}), AT);
  assert.deepEqual(m({ idle: 59_999 }), AT);
  assert.deepEqual(m({ idle: ACTIVE_MS }), AT);
  assert.deepEqual(m({ idle: 60_001 }), NONE);
  assert.deepEqual(m({ visible: false }), NONE);
  assert.deepEqual(m({ focused: false }), NONE);
  for (const route of [{ name: "home" }, { name: "session", session: "s1" }, { name: "legacy", session: "s1", pane: "w1:p1" }] as Route[]) assert.deepEqual(m({ route }), NONE, route.name);
  assert.deepEqual(m({ route: { ...TAB, pane: "w1:p1" } as Route }), AT, "a zoomed pane is still on that tab");
  assert.deepEqual(m({ route: { name: "ideas", session: "s1" } }), NONE, "the Ideas view is no tab: nothing to suppress a push for");
  assert.deepEqual(m({ route: parseRoute("#/s/s1/ideas") }), NONE);
});

function env(init: { visible?: boolean; focused?: boolean; hash?: string } = {}) {
  const st = { t: 1_000_000, visible: init.visible ?? true, focused: init.focused ?? true, hash: init.hash ?? "#/s/s1/t/w1%3At1", online: true, lead: {} as Record<string, string | undefined> };
  const sent: ClientMsg[] = [];
  const listeners = new Map<string, Set<() => void>>();
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const intervals = new Map<number, { every: number; next: number; fn: () => void }>();
  const e = {
    send: (m: ClientMsg) => { sent.push(m); return st.online; },
    now: () => st.t,
    setTimer: (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: st.t + ms, fn }); return id; },
    clearTimer: (h: unknown) => { timers.delete(h as number); },
    setInterval: (fn: () => void, ms: number) => { const id = ++seq; intervals.set(id, { every: ms, next: st.t + ms, fn }); return id; },
    clearInterval: (h: unknown) => { intervals.delete(h as number); },
    getRoute: () => parseRoute(st.hash),
    leadTab: (session: string) => st.lead[session],
    isVisible: () => st.visible,
    isFocused: () => st.focused,
    listen: (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); return () => { listeners.get(type)?.delete(fn); }; },
  };
  const fire = (type: string) => { for (const f of [...(listeners.get(type) ?? [])]) f(); };
  /** Advances the fake clock, running due timers and intervals in order. */
  const advance = (ms: number) => {
    const end = st.t + ms;
    for (;;) {
      const due = [...Array.from(timers, ([id, x]) => ({ id, at: x.at, kind: "t" as const })), ...Array.from(intervals, ([id, x]) => ({ id, at: x.next, kind: "i" as const }))].filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      st.t = due.at;
      if (due.kind === "t") { const x = timers.get(due.id)!; timers.delete(due.id); x.fn(); } else { const x = intervals.get(due.id)!; x.next += x.every; x.fn(); }
    }
    st.t = end;
  };
  return { st, e, sent, fire, advance, listeners, timers, intervals };
}

test("reporter: sends the target at start, then only on change", () => {
  const r = env();
  const stop = startViewReporter(r.e);
  assert.deepEqual(r.sent, [AT]);
  r.fire("pointerdown"); // activity that changes nothing
  r.fire("focus");
  assert.deepEqual(r.sent, [AT]);
  stop();
});

test("reporter: nothing to say at start when there is no target", () => {
  const r = env({ hash: "#/" });
  const stop = startViewReporter(r.e);
  assert.deepEqual(r.sent, []);
  stop();
});

test("reporter: repeats every 20 s", () => {
  const r = env();
  const stop = startViewReporter(r.e);
  r.advance(HEARTBEAT_MS - 1);
  assert.equal(r.sent.length, 1);
  r.advance(1);
  assert.deepEqual(r.sent, [AT, AT]);
  r.advance(HEARTBEAT_MS);
  assert.equal(r.sent.length, 3);
  stop();
});

test("reporter: {t:view} exactly 60 s after the last activity; activity re-arms it and brings the target back", () => {
  const r = env();
  const stop = startViewReporter(r.e);
  r.advance(30_000);
  r.fire("keydown"); // activity at +30 s
  r.sent.length = 0;
  r.advance(ACTIVE_MS - 1);
  assert.ok(!r.sent.some((m) => m.t === "view" && m.session === undefined), "still active one ms before the window ends");
  r.sent.length = 0;
  r.advance(1);
  assert.deepEqual(r.sent[0], NONE, "idle exactly at +60 s");
  r.sent.length = 0;
  r.fire("touchstart");
  assert.deepEqual(r.sent, [AT]);
  stop();
});

test("reporter: hidden and blur send {t:view} at once, visible and focus bring the target back", () => {
  const r = env();
  const stop = startViewReporter(r.e);
  r.sent.length = 0;
  r.st.visible = false; r.fire("visibilitychange");
  assert.deepEqual(r.sent, [NONE]);
  r.st.visible = true; r.fire("visibilitychange");
  assert.deepEqual(r.sent, [NONE, AT]);
  r.st.focused = false; r.fire("blur");
  assert.deepEqual(r.sent.at(-1), NONE);
  r.st.focused = true; r.fire("focus");
  assert.deepEqual(r.sent.at(-1), AT);
  stop();
});

test("reporter: hashchange to another tab sends the new target, to the home route none", () => {
  const r = env();
  const stop = startViewReporter(r.e);
  r.st.hash = "#/s/s2/t/w2%3At9"; r.fire("hashchange");
  assert.deepEqual(r.sent.at(-1), { t: "view", session: "s2", tab: "w2:t9" });
  r.st.hash = "#/"; r.fire("hashchange");
  assert.deepEqual(r.sent.at(-1), NONE);
  stop();
});

test("reporter: the replay hook returns the CURRENT message; the disposer removes hook, timers and listeners", () => {
  const r = env();
  const before = replayHooks.length;
  const stop = startViewReporter(r.e);
  assert.equal(replayHooks.length, before + 1);
  const hook = replayHooks.at(-1)!;
  assert.deepEqual(hook(), [AT]);
  r.st.hash = "#/s/s2/t/w2%3At9";
  assert.deepEqual(hook(), [{ t: "view", session: "s2", tab: "w2:t9" }]);
  r.st.visible = false;
  assert.deepEqual(hook(), [NONE]);
  stop();
  assert.equal(replayHooks.length, before);
  assert.equal(r.timers.size, 0);
  assert.equal(r.intervals.size, 0);
  assert.ok([...r.listeners.values()].every((s) => s.size === 0));
  const n = r.sent.length;
  r.fire("keydown"); r.advance(120_000);
  assert.equal(r.sent.length, n, "silent after dispose");
});

test("reporter: an offline send (false) is harmless", () => {
  const r = env();
  r.st.online = false;
  const stop = startViewReporter(r.e);
  r.advance(HEARTBEAT_MS * 2);
  assert.ok(r.sent.length >= 3);
  stop();
});

// The room as home [lc63 T0c]: the room's hero shows the lead, so the LEAD's tab is the viewed target on any room view.
const ROOM: Route = { name: "room", session: "s1" };
const LEAD: ClientMsg = { t: "view", session: "s1", tab: "w1:t7" };
test("viewMessage on a room route: the lead's tab of THAT session (the room only, NOT the queue view); no lead -> none; the same gates as a tab (visible, focused, active)", () => {
  const lead = (session: string) => (session === "s1" ? "w1:t7" : undefined);
  const m = (o: { visible?: boolean; focused?: boolean; idle?: number; route?: Route; leadTab?: (s: string) => string | undefined }) =>
    viewMessage({ visible: o.visible ?? true, focused: o.focused ?? true, lastActivityAt: 1000, now: 1000 + (o.idle ?? 0), route: o.route ?? ROOM, leadTab: o.leadTab ?? lead });
  assert.deepEqual(m({}), LEAD);
  assert.deepEqual(m({ route: { name: "room", session: "s1", view: "queue" } }), NONE, "the queue view shows no hero: the lead is not being looked at [T8 P2-5]");
  assert.deepEqual(m({ route: { name: "room", session: "s2" } }), NONE, "s2 has no lead pane: nothing is reported");
  assert.deepEqual(m({ leadTab: () => undefined }), NONE);
  assert.deepEqual(m({ idle: ACTIVE_MS }), LEAD);
  assert.deepEqual(m({ idle: 60_001 }), NONE);
  assert.deepEqual(m({ visible: false }), NONE);
  assert.deepEqual(m({ focused: false }), NONE);
  assert.deepEqual(viewMessage({ visible: true, focused: true, lastActivityAt: 1000, now: 1000, route: ROOM }), NONE, "without a lookup the room reports nothing");
  assert.deepEqual(m({ route: TAB }), AT, "a tab route is unchanged (the lookup is not consulted)");
  assert.deepEqual(m({ route: TAB, leadTab: () => "w9:t9" }), AT);
  for (const route of [{ name: "queue", session: "s1" }, { name: "ideas", session: "s1" }, { name: "session", session: "s1" }, { name: "terminals", session: "s1" }, { name: "home" }] as Route[]) assert.deepEqual(m({ route }), NONE, route.name);
});

test("reporter on the room: reports the lead tab, re-sends it on the heartbeat, and when the lead moves tab (the tree changed) or the lead appears or goes", () => {
  const r = env({ hash: "#/s/s1/room" });
  r.st.lead.s1 = "w1:t7";
  const stop = startViewReporter(r.e);
  assert.deepEqual(r.sent, [LEAD]);
  r.advance(HEARTBEAT_MS);
  assert.deepEqual(r.sent, [LEAD, LEAD], "the heartbeat repeats it");
  r.fire("trees"); // a tree update that changes nothing
  assert.equal(r.sent.length, 2);
  r.st.lead.s1 = "w1:t9"; r.fire("trees");
  assert.deepEqual(r.sent.at(-1), { t: "view", session: "s1", tab: "w1:t9" }, "the lead moved to another tab");
  r.st.lead.s1 = undefined; r.fire("trees");
  assert.deepEqual(r.sent.at(-1), NONE, "the lead pane is gone");
  r.st.lead.s1 = "w1:t7"; r.fire("trees");
  assert.deepEqual(r.sent.at(-1), LEAD);
  r.st.hash = "#/s/s1/room/queue"; r.fire("hashchange");
  assert.deepEqual(r.sent.at(-1), NONE, "the room queue reports nothing");
  r.st.hash = "#/s/s1/t/w1%3At1"; r.fire("hashchange");
  assert.deepEqual(r.sent.at(-1), AT, "leaving the room for a tab");
  r.st.hash = "#/s/s1/room"; r.st.visible = false; r.fire("visibilitychange");
  assert.deepEqual(r.sent.at(-1), NONE);
  stop();
  assert.ok([...r.listeners.values()].every((s) => s.size === 0));
});

test("the real lead lookup reads the store's trees: the tab of the FIRST LEAD pane (an agent with no name or named lead), not the first pane; none for shells, workers only or an unknown session", () => {
  const pane = (id: string, tabId: string, extra: Partial<PaneNode> = {}): PaneNode => ({ paneId: id, tabId, workspaceId: "w1", cwd: "/x", title: "", ...extra });
  const tree = (panes: Record<string, PaneNode>, tabs: { tabId: string; label: string; paneIds: string[] }[]): SessionTree => ({ name: "a", instance: "i1", panes, workspaces: [{ workspaceId: "w1", label: "main", tabs }] });
  const before = trees.get();
  try {
    trees.set(new Map([["a", tree(
      { "w1:p1": pane("w1:p1", "w1:t1"), "w1:p2": pane("w1:p2", "w1:t2", { status: "working", agent: "pi", agentName: "worker" }), "w1:p3": pane("w1:p3", "w1:t3", { status: "idle", agent: "pi" }) },
      [{ tabId: "w1:t1", label: "shell", paneIds: ["w1:p1"] }, { tabId: "w1:t2", label: "worker", paneIds: ["w1:p2"] }, { tabId: "w1:t3", label: "lead", paneIds: ["w1:p3"] }],
    )], ["w", tree({ "w1:p1": pane("w1:p1", "w1:t1", { status: "idle", agent: "pi", agentName: "w1" }) }, [{ tabId: "w1:t1", label: "x", paneIds: ["w1:p1"] }])]]));
    assert.equal(realEnv.leadTab("a"), "w1:t3");
    assert.equal(realEnv.leadTab("w"), undefined, "a worker is no lead");
    assert.equal(realEnv.leadTab("nope"), undefined);
    assert.equal(realEnv.leadTab("__proto__"), undefined);
    const seen: number[] = [];
    const off = realEnv.listen("trees", () => seen.push(1));
    trees.set(new Map());
    off();
    trees.set(new Map(before));
    assert.equal(seen.length, 1, "the trees listener fires on a tree update and stops after the disposer");
  } finally { trees.set(before); }
});
