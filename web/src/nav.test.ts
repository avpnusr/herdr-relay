import { test } from "node:test";
import assert from "node:assert/strict";
import { agentRows, groupAgentRows, resolveRoute, rollup } from "./nav.ts";
import { parseRoute, tabHref } from "./route.ts";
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

test("home resolves to the first running session's focused tab as a redirect", () => {
  const r = go("#/", trees(tree("b", { focusedTabId: "w1:t2" })), [sum("a", "stopped"), sum("b")]);
  assert.deepEqual(r, { kind: "redirect", hash: tabHref("b", "w1:t2") });
});

test("no tab in the url uses focusedTabId then the first tab", () => {
  assert.deepEqual(go("#/s/a", trees(tree("a", { focusedTabId: "w2:t1" })), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  assert.deepEqual(go("#/s/a", trees(tree("a")), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a", trees(tree("a", { focusedTabId: "w9:t9" })), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") }); // stale focus
});

test("no running session gives empty; a stopped or unknown session in the url gives empty too", () => {
  assert.deepEqual(go("#/", trees(), [sum("a", "stopped"), sum("b", "incompatible")]), { kind: "empty" });
  assert.deepEqual(go("#/", trees(), []), { kind: "empty" });
  assert.deepEqual(go("#/s/a", trees(), [sum("a", "stopped")]), { kind: "empty" });
  assert.deepEqual(go("#/s/gone/t/w1:t1", trees(), [sum("a")]), { kind: "empty" });
});

test("wait while the tree has not arrived (or is the server's empty tree)", () => {
  assert.deepEqual(go("#/", trees(), [sum("a")]), { kind: "wait" });
  assert.deepEqual(go("#/s/a/t/w1:t1", trees(), [sum("a")]), { kind: "wait" });
  assert.deepEqual(go("#/s/a", trees(tree("a", { instance: "", workspaces: [], panes: {} })), [sum("a")]), { kind: "wait" });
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

const rowTree = (): SessionTree => ({
  name: "s", instance: "i",
  panes: {
    "w1:p1": pane("w1:p1", "w1:t1", "idle", { agentName: "alpha" }),
    "w1:p2": pane("w1:p2", "w1:t1", "blocked", { title: "needs me" }),
    "w1:p3": pane("w1:p3", "w1:t1"), // shell
    "w2:p1": pane("w2:p1", "w2:t1", "done", { agent: "claude" }),
    "w2:p2": pane("w2:p2", "w2:t1", "blocked", { agentName: "", title: "", agent: "pi" }),
    "w2:p3": pane("w2:p3", "w2:t1", "idle", { agentName: "omega" }),
  },
  workspaces: [
    { workspaceId: "w1", label: "main", tabs: [{ tabId: "w1:t1", label: "one", paneIds: ["w1:p1", "w1:p2", "w1:p3"] }] },
    { workspaceId: "w2", label: "notes", tabs: [{ tabId: "w2:t1", label: "two", paneIds: ["w2:p1", "w2:p2", "w2:p3"] }] },
  ],
});
const att = (t: SessionTree, ...ids: string[]) => ids.map((id) => ({ session: t.name, pane: t.panes[id] }));

test("agentRows puts blocked first then recently-done and skips shells", () => {
  const t = rowTree();
  const rows = agentRows(t, { grouped: false, items: att(t, "w1:p2", "w2:p2", "w2:p1") });
  assert.deepEqual(rows.map((r) => r.pane.paneId), ["w1:p2", "w2:p2", "w2:p1", "w1:p1", "w2:p3"]); // blocked, blocked, recent done, rest in tree order
  assert.equal(rows.some((r) => r.pane.paneId === "w1:p3"), false);
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.session, r.space, r.tab]), [["s", "main", "one"], ["s", "notes", "two"]]);
});

test("agentRows ignores attention items of other sessions and old done panes", () => {
  const t = rowTree();
  const other = [{ session: "other", pane: t.panes["w1:p1"] }];
  assert.deepEqual(agentRows(t, { grouped: false, items: other }).map((r) => r.pane.paneId), ["w1:p2", "w2:p2", "w1:p1", "w2:p1", "w2:p3"]); // blocked still first by status alone
});

test("agentRows grouped keeps spaces together with the same priority inside each", () => {
  const t = rowTree();
  const rows = agentRows(t, { grouped: true, items: att(t, "w1:p2", "w2:p2", "w2:p1") });
  assert.deepEqual(rows.map((r) => r.pane.paneId), ["w1:p2", "w1:p1", "w2:p2", "w2:p1", "w2:p3"]);
});

test("label falls back name > title > kind", () => {
  const t = rowTree();
  const by = Object.fromEntries(agentRows(t, { grouped: false, items: [] }).map((r) => [r.pane.paneId, r.label]));
  assert.equal(by["w1:p1"], "alpha");
  assert.equal(by["w1:p2"], "needs me");
  assert.equal(by["w2:p1"], "claude");
  assert.equal(by["w2:p2"], "pi");
});

test("agent labels, space and tab names are sanitized text", () => {
  const t = rowTree();
  t.panes["w1:p1"].agentName = "al\u202epha\x1b[31m";
  t.workspaces[0].label = "ma\u202ein";
  const row = agentRows(t, { grouped: false, items: [] }).find((r) => r.pane.paneId === "w1:p1")!;
  assert.equal(row.label, "alpha[31m");
  assert.equal(row.space, "main");
});

test("grouped agents are keyed by workspace id, not by label (two spaces may share a name)", () => {
  const t = rowTree();
  t.workspaces[1].label = "main"; // same label as w1
  for (const p of Object.values(t.panes)) p.workspaceId = p.paneId.split(":")[0]; // the fixture helper gives every pane w1
  const groups = groupAgentRows(agentRows(t, { grouped: true, items: [] }));
  assert.deepEqual(groups.map((g) => [g.workspaceId, g.space, g.rows.length]), [["w1", "main", 2], ["w2", "main", 3]]);
  assert.deepEqual(groupAgentRows([]), []);
});

test("a session opens on the tab that holds the lead pane, not on herdr's focused tab", () => {
  const lead = tree("a", { focusedTabId: "w1:t2" });
  lead.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle"); // an unnamed agent pane in the third tab = the lead
  assert.deepEqual(go("#/s/a", trees(lead), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  assert.deepEqual(go("#/", trees(lead), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
});

test("the lead is an agent pane with no herdr name or the name lead; workers and shells never attract the default", () => {
  const named = tree("a", { focusedTabId: "w1:t2" });
  named.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle", { agentName: "lead" });
  assert.deepEqual(go("#/s/a", trees(named), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w2:t1") });
  const worker = tree("a", { focusedTabId: "w1:t2" }); // w1:p1/w1:p2 are named workers, w2:p1 is a shell
  assert.deepEqual(go("#/s/a", trees(worker), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t2") });
});

test("with several lead-like tabs the first one in tree order wins; an explicit tab in the url still wins over everything", () => {
  const two = tree("a", { focusedTabId: "w1:t2" });
  two.panes["w1:p1"] = pane("w1:p1", "w1:t1", "idle");
  two.panes["w2:p1"] = pane("w2:p1", "w2:t1", "idle");
  assert.deepEqual(go("#/s/a", trees(two), [sum("a")]), { kind: "redirect", hash: tabHref("a", "w1:t1") });
  assert.deepEqual(go("#/s/a/t/w1:t2", trees(two), [sum("a")]), { kind: "view", session: "a", tab: "w1:t2" });
});

const withBlocked = (name: string, blocked: number): SessionSummary => ({ ...sum(name), counts: { idle: 0, working: 0, blocked, done: 0, unknown: 0 } });

test("home with an order opens the first RUNNING session of that order, even when another has blocked agents", () => {
  const list = [withBlocked("a", 0), withBlocked("b", 5), sum("c", "stopped")];
  assert.deepEqual(go("#/", trees(tree("a"), tree("b")), list, []), { kind: "redirect", hash: tabHref("b", "w1:t1") }, "automatic: blocked first");
  assert.deepEqual(go("#/", trees(tree("a"), tree("b")), list, ["c", "a", "b"]), { kind: "redirect", hash: tabHref("a", "w1:t1") }, "the stopped c is skipped, a wins over blocked b");
});

test("home with the settings not loaded (order undefined) waits; every other route is unaffected", () => {
  assert.deepEqual(go("#/", trees(tree("a")), [sum("a")], undefined), { kind: "wait" });
  assert.deepEqual(go("#/", trees(), [], undefined), { kind: "wait" });
  assert.deepEqual(go("#/s/a", trees(tree("a")), [sum("a")], undefined), { kind: "redirect", hash: tabHref("a", "w1:t1") });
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
    assert.deepEqual(go("#/activity", t, [...s], order), { kind: "timeline" }, `${name} (old bookmark)`);
  }
  assert.equal(go("#/", trees(t1), [sum("a")]).kind, "redirect", "GUARD: home still redirects to the first running session");
});

test("queue: a running or disconnected session resolves WITHOUT its tree; stopped, incompatible and unknown give empty; ideas is unchanged", () => {
  assert.deepEqual(go("#/s/a/queue", trees(), [sum("a")]), { kind: "queue", session: "a" });
  assert.deepEqual(go("#/s/a/queue", trees(tree("a", { instance: "" })), [sum("a")]), { kind: "queue", session: "a" }, "the server's empty tree does not matter");
  assert.deepEqual(go("#/s/a/queue", trees(), [sum("a", "disconnected")]), { kind: "queue", session: "a" });
  assert.deepEqual(go("#/s/a/queue", trees(tree("a")), [sum("a")]), { kind: "queue", session: "a" });
  for (const state of ["stopped", "incompatible"] as SessionState[]) assert.deepEqual(go("#/s/a/queue", trees(tree("a")), [sum("a", state)]), { kind: "empty" }, state);
  assert.deepEqual(go("#/s/gone/queue", trees(), [sum("a")]), { kind: "empty" });
  assert.deepEqual(go("#/s/a/ideas", trees(), [sum("a")]), { kind: "ideas", session: "a" });
});
