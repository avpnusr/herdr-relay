import { test } from "node:test";
import assert from "node:assert/strict";
import { stampSince, type SinceMap } from "./panesince.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

function pane(over: Partial<PaneNode> & { paneId: string }): PaneNode {
  return { tabId: "t1", workspaceId: "w1", cwd: "/x", title: "T", ...over } as PaneNode;
}

function tree(panes: PaneNode[]): SessionTree {
  const record: Record<string, PaneNode> = {};
  for (const p of panes) record[p.paneId] = p;
  return { name: "s", instance: "i1", workspaces: [], panes: record };
}

function mapOf(entries: [string, { status: string; gen?: string; since?: number; workedAt?: number }][]): SinceMap {
  return new Map(entries);
}

test("first tree (prev undefined): no pane gets since, map has every agent pane", () => {
  const t = tree([
    pane({ paneId: "p", status: "working", gen: "g1" }),
    pane({ paneId: "shell1" }),
  ]);
  const map = stampSince(undefined, t, 5000);
  assert.equal(t.panes.p.since, undefined, "no since on the first tree");
  assert.equal(t.panes.shell1.since, undefined, "shell pane untouched");
  assert.deepEqual([...map.keys()], ["p"], "only agent panes are in the map");
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: undefined });
});

test("unchanged pane keeps prev.since", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.p.since, 100, "since kept from the map");
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: 100 });
});

test("status change working -> done stamps since = now; prev is not mutated", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([pane({ paneId: "p", status: "done", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.p.since, 5000);
  assert.deepEqual(map.get("p"), { status: "done", gen: "g1", since: 5000 });
  assert.deepEqual(
    prev.get("p"),
    { status: "working", gen: "g1", since: 100 },
    "prev is never mutated",
  );
});

test("same id, different gen (reused id) stamps since = now", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g2" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.p.since, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g2", since: 5000, workedAt: 5000 });
});

test("new pane while prev exists stamps since = now", () => {
  const prev = mapOf([["o", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([
    pane({ paneId: "o", status: "working", gen: "g1" }),
    pane({ paneId: "n", status: "blocked", gen: "g2" }),
  ]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.n.since, 5000, "new pane gets now");
  assert.equal(t.panes.o.since, 100, "existing pane keeps its since");
  assert.deepEqual(map.get("o"), { status: "working", gen: "g1", since: 100 });
});

test("unknown is a transient glitch: old status and old since are kept (blocked -> unknown -> blocked)", () => {
  const prev = mapOf([["p", { status: "blocked", gen: "g1", since: 100 }]]);
  const tUnknown = tree([pane({ paneId: "p", status: "unknown", gen: "g1" })]);
  const mapUnknown = stampSince(prev, tUnknown, 5000);
  assert.equal(tUnknown.panes.p.since, 100, "unknown does not stamp");
  assert.deepEqual(
    mapUnknown.get("p"),
    { status: "blocked", gen: "g1", since: 100 },
    "the map entry keeps the old status",
  );

  const prev2 = mapUnknown;
  const tBack = tree([pane({ paneId: "p", status: "blocked", gen: "g1" })]);
  const mapBack = stampSince(prev2, tBack, 6000);
  assert.equal(tBack.panes.p.since, 100, "blocked again keeps the original time");
  assert.deepEqual(mapBack.get("p"), { status: "blocked", gen: "g1", since: 100 });
});

test("a new pane arriving as unknown gets no since", () => {
  const prev = mapOf([["o", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([
    pane({ paneId: "o", status: "working", gen: "g1" }),
    pane({ paneId: "n", status: "unknown", gen: "g2" }),
  ]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.n.since, undefined);
  assert.deepEqual(map.get("n"), { status: "unknown", gen: "g2", since: undefined });
});

test("pane becomes a shell (status undefined) or vanishes: since deleted, out of the map", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const tShell = tree([pane({ paneId: "p" })]);
  const mapShell = stampSince(prev, tShell, 5000);
  assert.equal("since" in tShell.panes.p, false, "since deleted when the agent exits");
  assert.equal(mapShell.has("p"), false, "out of the map");

  const tGone = tree([]);
  const mapGone = stampSince(prev, tGone, 5000);
  assert.equal(mapGone.has("p"), false);
  assert.deepEqual([...mapGone.keys()], []);
});

test("a shell pane (no status) never gets since and is never in the map", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const t = tree([pane({ paneId: "shell1" }), pane({ paneId: "p", status: "working", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal("since" in t.panes.shell1, false);
  assert.equal(map.has("shell1"), false);
  assert.deepEqual([...map.keys()], ["p"]);
});

test("hostile raw since on the incoming tree is overwritten or deleted, never trusted", () => {
  // prev undefined: the hostile value is removed
  const t1 = tree([pane({ paneId: "p", status: "working", gen: "g1", since: 1 })]);
  stampSince(undefined, t1, 5000);
  assert.equal("since" in t1.panes.p, false, "hostile since removed on the first tree");

  // prev exists: replaced by prev's value, never by the hostile one
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100 }]]);
  const t2 = tree([pane({ paneId: "p", status: "working", gen: "g1", since: 1 })]);
  stampSince(prev, t2, 5000);
  assert.equal(t2.panes.p.since, 100, "the value only comes from prev or now, not the tree");
});

test("__proto__ and constructor as pane ids do not break it", () => {
  const t = JSON.parse(
    '{"panes":{"__proto__":{"paneId":"__proto__","status":"blocked","gen":"g1"},"constructor":{"paneId":"constructor","status":"done","gen":"g2"}}}',
  ) as unknown as SessionTree;
  const map = stampSince(undefined, t, 5000);
  assert.deepEqual(
    [...map.entries()].map(([k, v]) => [k, v.status]),
    [
      ["__proto__", "blocked"],
      ["constructor", "done"],
    ],
  );
  assert.equal("since" in (t.panes.__proto__ as unknown as PaneNode), false, "no since stamped on the first tree");
});

test("a hostile since on a shell pane is dropped", () => {
  const t = tree([pane({ paneId: "sh", since: 1 } as Partial<PaneNode> & { paneId: string }), pane({ paneId: "a", status: "done", gen: "g", since: 2 })]);
  stampSince(undefined, t, 5000);
  assert.equal(t.panes.sh.since, undefined);
  assert.equal(t.panes.a.since, undefined, "positive control: the agent pane's hostile since goes too");
});

// --- lc62 W1.2: workedAt = the time the pane last ENTERED working -------------------------

test("[lc62] workedAt: the first tree has none (nothing is invented)", () => {
  const t = tree([pane({ paneId: "p", status: "working", gen: "g1" }), pane({ paneId: "shell1" })]);
  const map = stampSince(undefined, t, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: undefined });
  assert.equal(Object.hasOwn(map.get("p")!, "workedAt"), false);
  assert.equal(map.has("shell1"), false);
  assert.equal(JSON.stringify(t).includes("workedAt"), false);
});

test("[lc62] workedAt: idle -> working sets it to now; never on the tree", () => {
  const prev = mapOf([["p", { status: "idle", gen: "g1", since: 100 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.p.since, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: 5000, workedAt: 5000 });
  assert.equal(Object.hasOwn(t.panes.p!, "workedAt"), false);
  assert.equal(JSON.stringify(t).includes("workedAt"), false);
});

test("[lc62] workedAt: working -> working keeps the first value", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: 100, workedAt: 200 });
});

test("[lc62] workedAt: working -> idle keeps the last time it worked", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "p", status: "idle", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual(map.get("p"), { status: "idle", gen: "g1", since: 5000, workedAt: 200 });
});

test("[lc62] workedAt: idle -> working again updates it to now", () => {
  const prev = mapOf([["p", { status: "idle", gen: "g1", since: 300, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: 5000, workedAt: 5000 });
});

test("[lc62] workedAt: unknown glitch while working keeps the entry exactly", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "p", status: "unknown", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(t.panes.p.since, 100);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g1", since: 100, workedAt: 200 });
});

test("[lc62] workedAt: new pane starting working gets now; starting idle gets none", () => {
  const prev = mapOf([["o", { status: "idle", gen: "g0", since: 50 }]]);
  const t = tree([
    pane({ paneId: "o", status: "idle", gen: "g0" }),
    pane({ paneId: "n", status: "working", gen: "g2" }),
    pane({ paneId: "m", status: "idle", gen: "g3" }),
  ]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual(map.get("n"), { status: "working", gen: "g2", since: 5000, workedAt: 5000 });
  assert.deepEqual(map.get("m"), { status: "idle", gen: "g3", since: 5000 });
  assert.equal(Object.hasOwn(map.get("m")!, "workedAt"), false);
});

test("[lc62] workedAt: changed gen starting working gets now, the old value is not carried", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "p", status: "working", gen: "g2" })]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual(map.get("p"), { status: "working", gen: "g2", since: 5000, workedAt: 5000 });
});

test("[lc62] workedAt: prev is never mutated", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const before = [...prev.entries()].map(([k, v]) => [k, { ...v }] as const);
  const t = tree([pane({ paneId: "p", status: "idle", gen: "g1" })]);
  const map = stampSince(prev, t, 5000);
  assert.deepEqual([...prev.entries()], before, "prev map and its value objects unchanged");
  assert.equal(prev.get("p")!.workedAt, 200);
  assert.equal(map.get("p")!.workedAt, 200);
});

test("[lc62] workedAt: a pane without status (shell) is never in the map", () => {
  const prev = mapOf([["p", { status: "working", gen: "g1", since: 100, workedAt: 200 }]]);
  const t = tree([pane({ paneId: "sh" }), pane({ paneId: "p" })]);
  const map = stampSince(prev, t, 5000);
  assert.equal(map.has("sh"), false);
  assert.equal(map.has("p"), false);
  assert.equal(JSON.stringify(t).includes("workedAt"), false);
});
