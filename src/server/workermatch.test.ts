// lc59 Q3: the ONE pure worker matcher extracted from workerqueue.ts (delivery loop + noticeFacts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { paneGen } from "./hub.ts";
import { matchLead, matchWorker } from "./workermatch.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const pn = (paneId: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName: "backend",
  status: "idle", gen: paneGen("term_b"), since: 1_000, cwd: "/x", title: paneId, ...over,
});

const treeOf = (panes: PaneNode[]): SessionTree => ({
  name: "s1", instance: "I1", workspaces: [],
  panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});

test("matchWorker: agent pi, agentName w, gen of the recorded terminal -> match", () => {
  const p = pn("w1:p5");
  const r = matchWorker(treeOf([p]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.p, p);
  assert.equal(r.matches, true);
  assert.equal(r.panes, 1);
});

test("matchWorker: wrong agent ('claude') -> no match, panes 0", () => {
  const p = pn("w1:p5", { agent: "claude" });
  const r = matchWorker(treeOf([p]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.p, p);
  assert.equal(r.matches, false);
  assert.equal(r.panes, 0);
});

test("matchWorker: wrong agentName -> no match, panes 0", () => {
  const r = matchWorker(treeOf([pn("w1:p5", { agentName: "frontend" })]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.matches, false);
  assert.equal(r.panes, 0);
});

test("matchWorker: wrong gen -> no match, panes 0", () => {
  const r = matchWorker(treeOf([pn("w1:p5", { gen: paneGen("term_other") })]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.matches, false);
  assert.equal(r.panes, 0);
});

test("matchWorker: pane missing -> p undefined, no match, panes 0", () => {
  const r = matchWorker(treeOf([pn("w1:p5")]), { pane: "w1:p9", terminal: "term_b" }, "backend");
  assert.equal(r.p, undefined);
  assert.equal(r.matches, false);
  assert.equal(r.panes, 0);
});

test("matchWorker: a '__proto__' or 'constructor' pane key is never found (Object.hasOwn)", () => {
  for (const key of ["__proto__", "constructor"]) {
    const r = matchWorker(treeOf([pn("w1:p5")]), { pane: key, terminal: "term_b" }, "backend");
    assert.equal(r.p, undefined, key);
    assert.equal(r.matches, false, key);
    assert.equal(r.panes, 0, key);
  }
});

test("matchWorker: two pi panes named w -> panes 2 when the recorded pane matches", () => {
  const a = pn("w1:p5");
  const b = pn("w1:p6");
  const r = matchWorker(treeOf([a, b]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.p, a);
  assert.equal(r.matches, true);
  assert.equal(r.panes, 2);
});

test("matchWorker: ONE other pane carries the name while the recorded pane does not match -> panes 0", () => {
  const other = pn("w1:p6");
  const rec = pn("w1:p5", { gen: paneGen("term_other") });
  const r = matchWorker(treeOf([rec, other]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.p, rec);
  assert.equal(r.matches, false);
  assert.equal(r.panes, 0);
});

test("matchWorker: a pane named w but agent not pi is not counted", () => {
  const a = pn("w1:p5");
  const b = pn("w1:p6", { agent: "claude" });
  const r = matchWorker(treeOf([a, b]), { pane: "w1:p5", terminal: "term_b" }, "backend");
  assert.equal(r.matches, true);
  assert.equal(r.panes, 1);
});

test("matchLead: UNNAMED lead pane by pane id + pi + gen matches", () => {
  const p = pn("w1:p1", { agentName: undefined, gen: paneGen("term_lead") });
  const r = matchLead(treeOf([p]), { pane: "w1:p1", terminal: "term_lead" });
  assert.equal(r.p, p);
  assert.equal(r.matches, true);
});

test("matchLead: a lead pane named anything works; another pane named lead does not matter", () => {
  const p = pn("w1:p1", { agentName: "chief", gen: paneGen("term_lead") });
  const other = pn("w1:p9", { agentName: "lead", gen: paneGen("term_other") });
  const other2 = pn("w1:p10", { agentName: "lead", gen: paneGen("term_other2") });
  const r = matchLead(treeOf([p, other, other2]), { pane: "w1:p1", terminal: "term_lead" });
  assert.equal(r.p, p);
  assert.equal(r.matches, true);
  assert.equal(matchLead(treeOf([p, other, other2]), { pane: "w1:p1", terminal: "term_lead" }).matches, true, "no exactly-one-lead count");
});

test("matchLead refusals: gen mismatch, non-pi, absent, __proto__/constructor key", () => {
  const p = pn("w1:p1", { agentName: undefined, gen: paneGen("term_lead") });
  assert.equal(matchLead(treeOf([p]), { pane: "w1:p1", terminal: "term_other" }).matches, false, "gen mismatch");
  const nonPi = pn("w1:p1", { agent: "claude", agentName: undefined, gen: paneGen("term_lead") });
  assert.equal(matchLead(treeOf([nonPi]), { pane: "w1:p1", terminal: "term_lead" }).matches, false, "non-pi");
  assert.equal(matchLead(treeOf([p]), { pane: "w1:p9", terminal: "term_lead" }).p, undefined, "absent");
  assert.equal(matchLead(treeOf([p]), { pane: "w1:p9", terminal: "term_lead" }).matches, false);
  for (const key of ["__proto__", "constructor"]) {
    const r = matchLead(treeOf([p]), { pane: key, terminal: "term_lead" });
    assert.equal(r.p, undefined, key);
    assert.equal(r.matches, false, key);
  }
});
