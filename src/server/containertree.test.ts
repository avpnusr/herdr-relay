// The hostile-tree hardening ([lc35] T6): a container's herdr server is adversarial.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hardenTree } from "./containertree.ts";
import type { SessionTree } from "../shared/protocol.ts";

const pane = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: "pi", status: "idle", ...over,
});
const small = (): SessionTree => ({
  name: "sess-a", instance: "inst-1", workspaces: [{ workspaceId: "w1", label: "main", tabs: [{ tabId: "w1:t1", label: "tab 1", paneIds: ["w1:p1"] }] }],
  panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: "pi", status: "idle" } } as SessionTree["panes"],
});

test("GUARD: a valid small tree comes back deepEqual; a structurally invalid one is undefined", () => {
  const t = small();
  assert.deepEqual(hardenTree(t), t, "the host-shape tree is untouched");
  for (const bad of [null, undefined, "x", [], 5, {}, { name: "x" }, { name: "x", instance: "i", panes: "x" }, { name: "x", instance: "i", panes: [], workspaces: 5 }]) {
    assert.equal(hardenTree(bad), undefined, String(JSON.stringify(bad) ?? String(bad)).slice(0, 40));
  }
});

test("caps: 300 panes -> 256 in tree order; 300 tabs -> 256; 70 workspaces -> 64; a 10 MB label capped to 200", () => {
  const panes: Record<string, unknown> = {};
  for (let i = 0; i < 300; i++) panes[`w1:p${i}`] = pane(`w1:p${i}`);
  const t = { name: "s", instance: "i", workspaces: [{ workspaceId: "w1", label: "m", tabs: [{ tabId: "w1:t1", label: "t", paneIds: [] }] }], panes };
  const h = hardenTree(t)!;
  assert.equal(Object.keys(h.panes).length, 256, "the pane cap");
  const tabs = Array.from({ length: 300 }, (_, i) => ({ tabId: `w1:t${i}`, label: "t", paneIds: [] }));
  const h2 = hardenTree({ name: "s", instance: "i", workspaces: [{ workspaceId: "w1", label: "m", tabs }], panes: {} })!;
  assert.equal(h2.workspaces[0]!.tabs.length, 256, "the tab cap");
  const ws = Array.from({ length: 70 }, (_, i) => ({ workspaceId: `w${i}`, label: "m", tabs: [] }));
  const h3 = hardenTree({ name: "s", instance: "i", workspaces: ws, panes: {} })!;
  assert.equal(h3.workspaces.length, 64, "the workspace cap");
  const h4 = hardenTree({ name: "s".repeat(500), instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", { title: "x".repeat(10 * 1024 * 1024) }) } })!;
  assert.ok((h4.panes["w1:p1"]!.title.length <= 200), "the string cap");
  assert.ok(h4.name.length <= 200, "the name cap");
});

test("hostile ids and statuses: a bad pane id dropped, a hostile status -> unknown, a bad tab dropped, gen revalidated", () => {
  const t = {
    name: "s", instance: "i", workspaces: [{ workspaceId: "w1", label: "m", tabs: [
      { tabId: "w1:t1", label: "t", paneIds: ["w1:p1", "w1:p1;rm"] }, // a hostile pane id in the tab list
      { tabId: "bad tab", label: "t", paneIds: [] }, // dropped
    ] }],
    panes: {
      "w1:p1": pane("w1:p1", { status: "pwned", gen: "zz" }), // unknown status; a bad gen
      "w1:p1;rm": pane("w1:p1;rm"), // dropped at the id check
    },
  };
  const h = hardenTree(t)!;
  assert.equal(h.panes["w1:p1"]!.status, "unknown", "a hostile status becomes unknown");
  assert.equal(h.panes["w1:p1;rm"], undefined, "a hostile pane id is dropped");
  assert.equal(h.workspaces[0]!.tabs.length, 1, "the bad tab is dropped");
  assert.deepEqual(h.workspaces[0]!.tabs[0]!.paneIds, ["w1:p1"], "the hostile pane id is dropped from the list");
  assert.equal(h.panes["w1:p1"]!.gen, undefined, "a bad gen is dropped (the prompt gate compares it)");
  const g = hardenTree({ name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", { gen: "0123abcd" }) } })!;
  assert.equal(g.panes["w1:p1"]!.gen, "0123abcd", "a valid 8-hex gen passes");
});

test("m8: the tab cap is per TREE; a tab referencing a missing pane id drops it; an empty title is accepted", () => {
  // 3 workspaces x 200 tabs = 600 > 256: kept in tree order across workspaces
  const ws = Array.from({ length: 3 }, (_, i) => ({ workspaceId: `w${i}`, label: "m", tabs: Array.from({ length: 200 }, (_, j) => ({ tabId: `w${i}:t${j}`, label: "t", paneIds: [] })) }));
  const h = hardenTree({ name: "s", instance: "i", workspaces: ws, panes: {} })!;
  assert.equal(h.workspaces.reduce((n, w) => n + w.tabs.length, 0), 256, "the tab cap counts the whole tree");
  // a tab referencing a pane the hostile tree dropped: the id goes from the tab's list
  const h2 = hardenTree({
    name: "s", instance: "i",
    workspaces: [{ workspaceId: "w1", label: "m", tabs: [{ tabId: "w1:t1", label: "t", paneIds: ["w1:p1", "w1:p1;rm", "w1:pGONE"] }] }],
    panes: { "w1:p1": pane("w1:p1") },
  })!;
  assert.deepEqual(h2.workspaces[0]!.tabs[0]!.paneIds, ["w1:p1"], "the missing pane id is dropped from the tab");
  // an empty title/label is ACCEPTED (a fresh shell)
  const h3 = hardenTree({ name: "s", instance: "i", workspaces: [{ workspaceId: "w1", label: "", tabs: [{ tabId: "w1:t1", label: "", paneIds: [] }] }], panes: {} })!;
  assert.equal(h3.workspaces[0]!.label, "", "an empty workspace label is kept");
  assert.equal(h3.workspaces[0]!.tabs[0]!.label, "", "an empty tab label is kept");
  const h4 = hardenTree({ name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", { title: "" }) } })!;
  assert.equal(h4.panes["w1:p1"]!.title, "", "an empty pane title is kept");
});

test("lc47: the field whitelist drops a raw since from a hostile pane", () => {
  // a hostile container tree pins a "since" on the pane to fake an age; only the
  // hub may stamp one (b1/b2) - the whitelist rebuild never copies it
  for (const since of [1, "x", -5, 0, { fake: true }]) {
    const h = hardenTree({ name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", { since }) } })!;
    assert.equal("since" in h.panes["w1:p1"]!, false, `since = ${JSON.stringify(since)} is not copied`);
    // positive control: the same pane keeps its legitimate fields
    assert.equal(h.panes["w1:p1"]!.status, "idle");
  }
  const g = hardenTree({ name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", { since: 1, gen: "0123abcd" }) } })!;
  assert.equal(g.panes["w1:p1"]!.gen, "0123abcd", "legitimate fields survive alongside the drop");
});

test("GUARD: hardenTree drops a reported model from a container snapshot pane", () => {
  const t = small();
  (t.panes["w1:p1"] as unknown as Record<string, unknown>).reported = { provider: "radius", model: "glm-5.3" };
  const h = hardenTree(t)!;
  assert.equal("reported" in h.panes["w1:p1"]!, false, "a container pane never carries reported");
});
