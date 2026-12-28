import { test } from "node:test";
import assert from "node:assert/strict";
import { leadTabOf, pushTapPending, resolveRoute, rollup } from "./nav.ts";
import { readFileSync } from "node:fs";
import { parseRoute, roomHref, roomQueueHref, tabHref } from "./route.ts";
import type { AgentStatus, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";

const counts = { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 };
const sum = (name: string, state: SessionState = "running"): SessionSummary => ({ name, state, directory: "/x", counts });
const pane = (id: string, tabId: string, status?: AgentStatus, extra: Partial<PaneNode> = {}): PaneNode => ({ paneId: id, tabId, workspaceId: "w1", cwd: "/x", title: "", ...(status ? { status, agent: "pi" } : {}), ...extra });
function tree(name: string, over: Partial<SessionTree> = {}): SessionTree {
  const panes = { "w1:p1": pane("w1:p1", "w1:t1", "idle", { agentName: "w1" }), "w1:p2": pane("w1:p2", "w1:t2", "working", { agentName: "w2" }), "w2:p1": pane("w2:p1", "w2:t1") }; // named agents = workers: no lead, so the focus fallback is what these tests see
  return {
    name, instance: "i1", panes,
    workspaces: [
      { workspaceId: "w1", label: "main", tabs: [{ tabId: "w1:t1", label: "one", paneIds: ["w1:p1"] }, { tabId: "w1:t2", label: "two", paneIds: ["w1:p2"] }] },
      { workspaceId: "w2", label: "notes", tabs: [{ tabId: "w2:t1", label: "shell", paneIds: ["w2:p1"] }] },
    ],
    ...over,
  };
}
const trees = (...t: SessionTree[]) => new Map(t.map((x) => [x.name, x]));
const go = (hash: string, t: ReadonlyMap<string, SessionTree>, s: SessionSummary[], ...order: [(readonly string[] | undefined)?]) => resolveRoute(parseRoute(hash), t, s, order.length === 0 ? [] : order[0]); // an explicit undefined must reach resolveRoute

test("home resolves to the first running session's ROOM as a redirect [lc63 T6]", () => {
  const r = go("#/", trees(tree("b", { focusedTabId: "w1:t2" })), [sum("a", "stopped"), sum("b")]);
  assert.deepEqual(r, { kind: "redirect", hash: roomHref("b") });
});

test("the terminals route (no tab in the url) uses the lead tab, then focusedTabId, then the first tab", () => {
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a", { focusedTabId: "w2:t1" })), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a", { focusedTabId: "w9:t9" })), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") }); // stale focus
});

test("no running session gives empty; a stopped or unknown session in the url gives empty too", () => {
  assert.deepEqual(go("#/", trees(), [sum("a", "stopped"), sum("b", "incompatible")]), { kind: "empty" });
  assert.deepEqual(go("#/", trees(), []), { kind: "empty" });
  assert.deepEqual(go("#/s/a/terminals", trees(), [sum("a", "stopped")]), { kind: "empty" });
  assert.deepEqual(go("#/s/gone/t/w1:t1", trees(), [sum("a")]), { kind: "empty" });
});

test("wait while the tree has not arrived (or is the server's empty tree)", () => {
  assert.deepEqual(go("#/s/a/terminals", trees(), [sum("a")]), { kind: "wait" });
  assert.deepEqual(go("#/s/a/t/w1:t1", trees(), [sum("a")]), { kind: "wait" });
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a", { instance: "", workspaces: [], panes: {} })), [sum("a")]), { kind: "wait" });
});

test("a view of an existing tab (and pane) stays a view", () => {
  assert.deepEqual(go("#/s/a/t/w1:t2", trees(tree("a")), [sum("a")]), { kind: "view", session: "a", tab: "w1:t2" });
  assert.deepEqual(go("#/s/a/t/w1:t2/p/w1:p2", trees(tree("a")), [sum("a")]), { kind: "view", session: "a", tab: "w1:t2", pane: "w1:p2" });
});

test("a pane that moved tabs redirects to its tab", () => {
  assert.deepEqual(go("#/s/a/t/w1:t1/p/w1:p2", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2", "w1:p2") });
  assert.deepEqual(go("#/s/a/t/w9:t9/p/w1:p2", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2", "w1:p2") }); // the tab is gone too
  assert.deepEqual(go("#/s/a/p/w1:p2", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2", "w1:p2") }); // legacy route
});

test("a pane or tab that no longer exists falls back without an error", () => {
  assert.deepEqual(go("#/s/a/t/w1:t1/p/w1:pZ", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a/t/w9:t9", trees(tree("a", { focusedTabId: "w1:t2" })), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2") });
  assert.deepEqual(go("#/s/a/p/w1:pZ", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
});

test("a tree push with another focusedTabId does not change a view that names its tab", () => {
  const s = [sum("a")];
  const before = go("#/s/a/t/w1:t1", trees(tree("a", { focusedTabId: "w1:t1" })), s);
  const after = go("#/s/a/t/w1:t1", trees(tree("a", { focusedTabId: "w2:t1" })), s);
  assert.deepEqual(before, { kind: "view", session: "a", tab: "w1:t1" });
  assert.deepEqual(after, before);
});

test("ideas: a running or disconnected session resolves WITHOUT its tree; stopped, incompatible and unknown give empty; the other routes are unchanged", () => {
  assert.deepEqual(go("#/s/a/ideas", trees(), [sum("a")]), { kind: "ideas", session: "a" });
  assert.deepEqual(go("#/s/a/ideas", trees(tree("a", { instance: "" })), [sum("a")]), { kind: "ideas", session: "a" }, "the server's empty tree does not matter");
  assert.deepEqual(go("#/s/a/ideas", trees(), [sum("a", "disconnected")]), { kind: "ideas", session: "a" });
  assert.deepEqual(go("#/s/a/ideas", trees(tree("a")), [sum("a")]), { kind: "ideas", session: "a" });
  for (const state of ["stopped", "incompatible"] as SessionState[]) assert.deepEqual(go("#/s/a/ideas", trees(tree("a")), [sum("a", state)]), { kind: "empty" }, state);
  assert.deepEqual(go("#/s/gone/ideas", trees(), [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a/t/w1:t1", trees(tree("a")), [sum("a")]), { kind: "view", session: "a", tab: "w1:t1" });
});

test("rollup order", () => {
  assert.equal(rollup(["idle", "working", "blocked", "done"]), "blocked");
  assert.equal(rollup(["idle", "working", "done"]), "working");
  assert.equal(rollup(["idle", "done", "unknown"]), "done");
  assert.equal(rollup(["unknown", "idle"]), "idle");
  assert.equal(rollup(["unknown"]), "unknown");
  assert.equal(rollup([undefined, undefined]), undefined); // shells only
  assert.equal(rollup([]), undefined);
  assert.equal(rollup([undefined, "idle"]), "idle");
});

test("a session opens on the tab that holds the lead pane, not on herdr's focused tab", () => {
  const lead = tree("a", { focusedTabId: "w1:t2" });
  lead.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle"); // an unnamed agent pane in the third tab = the lead
  assert.deepEqual(go("#/s/a/terminals", trees(lead), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
});

test("the lead is an agent pane with no herdr name or the name lead; workers and shells never attract the default", () => {
  const named = tree("a", { focusedTabId: "w1:t2" });
  named.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle", { agentName: "lead" });
  assert.deepEqual(go("#/s/a/terminals", trees(named), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  const worker = tree("a", { focusedTabId: "w1:t2" }); // w1:p1/w1:p2 are named workers, w2:p1 is a shell
  assert.deepEqual(go("#/s/a/terminals", trees(worker), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2") });
});

test("with several lead-like tabs the first one in tree order wins; an explicit tab in the url still wins over everything", () => {
  const two = tree("a", { focusedTabId: "w1:t2" });
  two.panes["w1:p1"] = pane("w1:p1", "w1:t1", "idle");
  two.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle");
  assert.deepEqual(go("#/s/a/terminals", trees(two), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a/t/w1:t2", trees(two), [sum("a")]), { kind: "view", session: "a", tab: "w1:t2" });
});

const withBlocked = (name: string, blocked: number): SessionSummary => ({ ...sum(name), counts: { idle: 0, working: 0, blocked, done: 0, unknown: 0 } });

test("home with an order opens the first RUNNING session of that order, even when another has blocked agents", () => {
  const list = [withBlocked("a", 0), withBlocked("b", 5), sum("c", "stopped")];
  assert.deepEqual(go("#/", trees(tree("a"), tree("b")), list, []), { kind: "redirect", hash: roomHref("b") }, "automatic: blocked first");
  assert.deepEqual(go("#/", trees(tree("a"), tree("b")), list, ["c", "a", "b"]), { kind: "redirect", hash: roomHref("a") }, "the stopped c is skipped, a wins over blocked b");
});

test("home with the settings not loaded (order undefined) waits; every other route is unaffected", () => {
  assert.deepEqual(go("#/", trees(tree("a")), [sum("a")], undefined), { kind: "wait" });
  assert.deepEqual(go("#/", trees(), [], undefined), { kind: "wait" });
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a")), [sum("a")], undefined), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a/t/w1:t1", trees(tree("a")), [sum("a")], undefined), { kind: "view", session: "a", tab: "w1:t1" });
});

test("timeline: #/timeline (and the old #/activity) is its own view, NEVER a redirect to the first session and never a wait (running session present, none, order unknown, no trees)", () => {
  const t1 = tree("a");
  for (const [name, t, s, order] of [
    ["a running session", trees(t1), [sum("a")], [] as readonly string[] | undefined],
    ["no sessions", trees(), [] as SessionSummary[], [] as readonly string[] | undefined],
    ["order not loaded", trees(t1), [sum("a")], undefined],
    ["empty tree map with a session", trees(), [sum("a")], [] as readonly string[] | undefined],
    ["only a stopped session", trees(), [sum("a", "stopped")], [] as readonly string[] | undefined],
  ] as const) {
    assert.deepEqual(go("#/timeline", t, [...s], order), { kind: "timeline" }, name);
    assert.deepEqual(go("#/activity", t, [...s], order), { kind: "timeline", activity: true }, `${name} (Highlights)`);
  }
  assert.equal(go("#/", trees(t1), [sum("a")]).kind, "redirect", "GUARD: home still redirects to the first running session");
});

test("queue bookmark: #/s/<s>/queue redirects to the room's queue (running or disconnected, no tree needed); stopped, incompatible and unknown give empty [lc63 T6]", () => {
  assert.deepEqual(go("#/s/a/queue", trees(), [sum("a")]), { kind: "redirect", hash: roomQueueHref("a") });
  assert.deepEqual(go("#/s/a/queue", trees(tree("a", { instance: "" })), [sum("a")]), { kind: "redirect", hash: roomQueueHref("a") }, "the server's empty tree does not matter");
  assert.deepEqual(go("#/s/a/queue", trees(), [sum("a", "disconnected")]), { kind: "redirect", hash: roomQueueHref("a") });
  for (const state of ["stopped", "incompatible"] as SessionState[]) assert.deepEqual(go("#/s/a/queue", trees(tree("a")), [sum("a", state)]), { kind: "empty" }, state);
  assert.deepEqual(go("#/s/gone/queue", trees(), [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a/ideas", trees(), [sum("a")]), { kind: "ideas", session: "a" });
});

// ---- the Team Room is the home [lc63 T6] ----
test("room route: a running or disconnected session resolves WITHOUT its tree; stopped, incompatible and unknown give empty", () => {
  assert.deepEqual(go("#/s/a/room", trees(), [sum("a")]), { kind: "room", session: "a" });
  assert.deepEqual(go("#/s/a/room", trees(tree("a", { instance: "" })), [sum("a")]), { kind: "room", session: "a" });
  assert.deepEqual(go("#/s/a/room", trees(), [sum("a", "disconnected")]), { kind: "room", session: "a" });
  assert.deepEqual(go("#/s/a/room/queue", trees(), [sum("a")]), { kind: "room", session: "a", view: "queue" });
  for (const state of ["stopped", "incompatible"] as SessionState[]) assert.deepEqual(go("#/s/a/room", trees(tree("a")), [sum("a", state)]), { kind: "empty" }, state);
  assert.deepEqual(go("#/s/gone/room", trees(), [sum("a")]), { kind: "empty" });
});

test("the entry points open the room: `#/` (first running session) and `#/s/<s>` redirect to it WITHOUT waiting for a tree; stopped and unknown give empty; `#/` still waits for the order", () => {
  const t = trees(tree("a"), tree("b"));
  assert.deepEqual(go("#/", t, [sum("a", "stopped"), sum("b")]), { kind: "redirect", hash: roomHref("b") });
  assert.deepEqual(go("#/s/a", t, [sum("a")]), { kind: "redirect", hash: roomHref("a") });
  assert.deepEqual(go("#/s/a", trees(), [sum("a")]), { kind: "redirect", hash: roomHref("a") }, "the room needs no tree");
  assert.deepEqual(go("#/s/a", trees(), [sum("a", "disconnected")]), { kind: "redirect", hash: roomHref("a") }, "a disconnected session is not stuck on Loading");
  assert.deepEqual(go("#/", trees(), [sum("a")]), { kind: "redirect", hash: roomHref("a") });
  assert.deepEqual(go("#/", trees(), [sum("a", "stopped")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a", t, [sum("a", "stopped")]), { kind: "empty" });
  assert.deepEqual(go("#/s/gone", t, [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/", t, [sum("b")], undefined), { kind: "wait" }, "the order is not known yet");
});

test("the tab routes and the legacy route are unchanged; the terminals route is the explicit terminals entry (lead tab / focused tab / empty / wait)", () => {
  const t = trees(tree("a", { focusedTabId: "w2:t1" }));
  assert.deepEqual(go("#/s/a/p/w1:p2", t, [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2", "w1:p2") });
  assert.deepEqual(go("#/s/a/terminals", t, [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  assert.deepEqual(go("#/s/a/terminals", trees(tree("a", { workspaces: [] })), [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a/terminals", trees(), [sum("a")]), { kind: "wait" });
  assert.deepEqual(go("#/s/gone/terminals", t, [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a/terminals", t, [sum("a", "stopped")]), { kind: "empty" });
});

test("resolveRoute has no ui parameter any more; nav.ts does not import the preference", () => {
  const src = readFileSync(new URL("./nav.ts", import.meta.url), "utf8");
  assert.match(src, /order: readonly string\[\] \| undefined\): Resolved/);
  assert.doesNotMatch(src, /UiMode|room\/pref|\bui\b ===|\bui:/);
  assert.doesNotMatch(src, /kind: "queue"/, "the Classic queue page is gone");
});

test("leadTabOf: the first tab (tree order) that holds a lead pane (an agent with no herdr name, or named lead); none without one; a hostile pane id never reads the prototype [lc63 T10]", () => {
  const t = tree("a", { panes: { "w1:p1": pane("w1:p1", "w1:t1", "idle", { agentName: "w1" }), "w1:p2": pane("w1:p2", "w1:t2", "working", { agentName: "lead" }), "w2:p1": pane("w2:p1", "w2:t1", "idle") } });
  assert.equal(leadTabOf(t), "w1:t2", "named lead wins over a worker; the first lead tab in tree order");
  assert.equal(leadTabOf(tree("b")), undefined, "named workers and a shell: no lead");
  const proto = tree("c", { workspaces: [{ workspaceId: "w1", label: "m", tabs: [{ tabId: "w1:t1", label: "x", paneIds: ["constructor", "__proto__"] }] }] });
  assert.equal(leadTabOf(proto), undefined);
  assert.equal(leadTabOf(undefined), undefined);
});

test("the terminals route and the lead tab are one rule (defaultTab uses leadTabOf)", () => {
  const t = tree("a", { panes: { "w1:p1": pane("w1:p1", "w1:t1", "idle", { agentName: "w1" }), "w1:p2": pane("w1:p2", "w1:t2", "working", { agentName: "lead" }), "w2:p1": pane("w2:p1", "w2:t1") } });
  assert.deepEqual(go("#/s/a/terminals", trees(t), [sum("a")]), { kind: "redirect", hash: tabHref("a", leadTabOf(t)!) });
  const src = readFileSync(new URL("./nav.ts", import.meta.url), "utf8");
  assert.match(src, /const lead = leadTabOf\(t\)/);
  assert.doesNotMatch(readFileSync(new URL("./viewreport.ts", import.meta.url), "utf8"), /isLeadPane|hasOwn/, "viewreport has no copy of the lead rule");
  assert.match(readFileSync(new URL("./viewreport.ts", import.meta.url), "utf8"), /leadTabOf\(/);
});

test("pushTapPending: only a tab route carrying a ?reply marker [lc63 T10]; the Shell renders no terminals page for that commit (a warm tap would open a stream for one frame)", () => {
  assert.equal(pushTapPending(parseRoute("#/s/a/t/w1%3At1?reply=w1:p1")), true);
  assert.equal(pushTapPending(parseRoute("#/s/a/t/w1%3At1?reply=bad")), false, "a bad marker is dropped by the parser");
  assert.equal(pushTapPending(parseRoute("#/s/a/t/w1%3At1?x=1")), false);
  assert.equal(pushTapPending(parseRoute("#/s/a/t/w1%3At1")), false);
  assert.equal(pushTapPending(parseRoute("#/s/a/room")), false);
  const shell = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /const view = resolved\.kind === "view" && !pushTapPending\(route\) \? resolved : undefined;/);
});

test("usage: #/usage is its own view like the timeline, NEVER a redirect to the first session and never a wait [lc67 C2-T1a]", () => {
  const t1 = tree("a");
  for (const [name, t, s, order] of [
    ["a running session", trees(t1), [sum("a")], [] as readonly string[] | undefined],
    ["no sessions", trees(), [] as SessionSummary[], [] as readonly string[] | undefined],
    ["order not loaded", trees(t1), [sum("a")], undefined],
    ["empty tree map with a session", trees(), [sum("a")], [] as readonly string[] | undefined],
    ["only a stopped session", trees(), [sum("a", "stopped")], [] as readonly string[] | undefined],
  ] as const) assert.deepEqual(go("#/usage", t, [...s], order), { kind: "usage" }, name);
  assert.equal(go("#/", trees(t1), [sum("a")]).kind, "redirect", "GUARD: home still redirects");
});

test("usage: the landing target of an alert tap is carried through, without a tree or a redirect [lc113-a9]", () => {
  assert.deepEqual(resolveRoute({ name: "usage", limit: "shop" }, new Map(), [], undefined), { kind: "usage", limit: "shop" });
  assert.deepEqual(resolveRoute({ name: "usage", meter: "ollama" }, new Map(), [], undefined), { kind: "usage", meter: "ollama" });
  assert.deepEqual(resolveRoute({ name: "usage" }, new Map(), [], undefined), { kind: "usage" });
});

test("[w99197bf0-f1] the wizard needs no session and is never redirected", async () => {
  const { resolveRoute } = await import("./nav.ts");
  assert.deepEqual(resolveRoute({ name: "setup" }, new Map(), [], undefined), { kind: "setup" });
});
