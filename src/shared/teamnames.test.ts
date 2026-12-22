// lc64 F0: the shared name -> pane rule. Pure, no fs/process/timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paneOfName, leadPaneOf } from "./teamnames.ts";
import type { PaneNode, SessionTree } from "./protocol.ts";

const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const agent = (paneId: string, agentName?: string, over: Partial<PaneNode> = {}): PaneNode =>
  pane(paneId, { agent: "pi", ...(agentName !== undefined ? { agentName } : {}), ...over });
const tree = (panes: PaneNode[], name = "herdr-relay"): SessionTree => ({
  name,
  instance: "i1",
  workspaces: [],
  panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});

test("lead: one unnamed agent pane matches <session>.lead and leadPaneOf equals it", () => {
  const t = tree([agent("w1:p1"), agent("w1:p5", "backend"), pane("w1:p9")]);
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay.lead"), "w1:p1");
  assert.equal(leadPaneOf(t, "herdr-relay"), "w1:p1");
});

test("lead: one agent pane explicitly named lead matches; empty agentName counts as unnamed", () => {
  const t1 = tree([agent("w1:p1", "lead"), agent("w1:p5", "backend")]);
  assert.equal(paneOfName(t1, "herdr-relay", "herdr-relay.lead"), "w1:p1");
  const t2 = tree([agent("w1:p2", ""), agent("w1:p5", "backend")]);
  assert.equal(paneOfName(t2, "herdr-relay", "herdr-relay.lead"), "w1:p2");
});

test("backend: the pane named backend resolves; another group or a tree name mismatch is undefined", () => {
  const t = tree([agent("w1:p1"), agent("w1:p5", "backend")]);
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay.backend"), "w1:p5");
  assert.equal(paneOfName(t, "herdr-relay", "other.backend"), undefined, "another group");
  assert.equal(paneOfName(tree([agent("w1:p5", "backend")], "different"), "herdr-relay", "herdr-relay.backend"), undefined, "tree.name mismatch");
});

test("lookalike, no dot, empty group, empty role, too long: all undefined", () => {
  const t = tree([agent("w1:p1", "lead"), agent("w1:p5", "backend")]);
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay.Iead"), undefined, "capital I is not lead");
  assert.equal(paneOfName(t, "herdr-relay", "lead"), undefined, "no dot");
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay."), undefined, "empty role");
  assert.equal(paneOfName(t, "herdr-relay", ".lead"), undefined, "empty group");
  const n65 = "a".repeat(65);
  assert.equal(paneOfName(t, "herdr-relay", n65), undefined, "65 chars fails TIMELINE_NAME_RE");
  assert.equal(paneOfName(t, "herdr-relay", `${"herdr-relay."}${"x".repeat(53)}`), undefined, "65-char role name");
  assert.equal(leadPaneOf(t, "a".repeat(64)), undefined, "a 64-char session gives a 69-char name -> undefined");
});

test("ambiguity is never guessed: two same-role panes, two lead-role panes, unknown role", () => {
  assert.equal(paneOfName(tree([agent("w1:p5", "backend"), agent("w1:p6", "backend")]), "herdr-relay", "herdr-relay.backend"), undefined);
  const mixedLead = tree([agent("w1:p1", "lead"), agent("w1:p2")]);
  assert.equal(paneOfName(mixedLead, "herdr-relay", "herdr-relay.lead"), undefined, "named lead + unnamed lead = ambiguous");
  const twoUnnamed = tree([agent("w1:p1"), agent("w1:p2")]);
  assert.equal(paneOfName(twoUnnamed, "herdr-relay", "herdr-relay.lead"), undefined, "two unnamed agents = ambiguous");
  assert.equal(paneOfName(twoUnnamed, "herdr-relay", "herdr-relay.backend"), undefined, "nobody named backend");
});

test("a pane without agent (a plain shell) is never matched, even with agentName backend", () => {
  const t = tree([pane("w1:p5", { agentName: "backend" }), pane("w1:p1", { agentName: "lead" })]);
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay.backend"), undefined);
  assert.equal(paneOfName(t, "herdr-relay", "herdr-relay.lead"), undefined);
});

test("undefined and partial trees never throw and give undefined", () => {
  assert.equal(paneOfName(undefined, "herdr-relay", "herdr-relay.lead"), undefined);
  const noPanes = { name: "herdr-relay", instance: "i", workspaces: [], panes: undefined } as unknown as SessionTree;
  assert.equal(paneOfName(noPanes, "herdr-relay", "herdr-relay.lead"), undefined);
  assert.equal(leadPaneOf(noPanes, "herdr-relay"), undefined);
  assert.equal(leadPaneOf(undefined, "herdr-relay"), undefined);
});

test("hostile role names __proto__ and constructor are undefined, do not throw and read no prototype", () => {
  const t = tree([agent("w1:p1"), agent("w1:p5", "backend")]);
  for (const role of ["__proto__", "constructor", "toString"]) {
    assert.equal(paneOfName(t, "herdr-relay", `herdr-relay.${role}`), undefined, role);
  }
  assert.equal(({} as Record<string, unknown>).paneId, undefined);
  assert.equal(({} as Record<string, unknown>).lead, undefined);
});

test("a dot in the session: split at the LAST dot", () => {
  const t = tree([agent("w1:p1"), agent("w1:p5", "backend")], "a.b");
  assert.equal(paneOfName(t, "a.b", "a.b.lead"), "w1:p1");
  assert.equal(paneOfName(t, "a.b", "a.b.backend"), "w1:p5");
  assert.equal(paneOfName(t, "a.b", "a.lead"), undefined, "group a is not the session a.b");
  assert.equal(paneOfName(tree([agent("w1:p5", "backend")], "a"), "a.b", "a.b.backend"), undefined, "tree.name mismatch");
});
