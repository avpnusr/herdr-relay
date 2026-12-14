import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionItems, DONE_WINDOW_MS } from "./attention.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";

const NOW = 10_000_000;
/** `ago` = how long the pane is in its state (ms), undefined = the server sent no `since` */
const pane = (id: string, status?: AgentStatus, ago?: number): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", status, cwd: "/x", title: "t", ...(ago !== undefined ? { since: NOW - ago } : {}) });
const tree = (name: string, ...panes: PaneNode[]): SessionTree => ({
  name, instance: "i", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const opts = { doneWindowMs: DONE_WINDOW_MS, now: NOW };
const ids = (l: { session: string; pane: PaneNode }[]) => l.map((i) => `${i.session}/${i.pane.paneId}`);

test("attentionItems lists blocked panes across sessions, with or without a since", () => {
  const items = attentionItems([tree("b", pane("w1:p1", "blocked", 5000), pane("w1:p2", "working", 1)), tree("a", pane("w1:p1", "blocked"), pane("w1:p3", "idle", 1))], opts);
  assert.deepEqual(ids(items), ["a/w1:p1", "b/w1:p1"]);
});

test("blocked sorts by session then numeric pane id", () => {
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p10", "blocked"), pane("w1:p2", "blocked")), tree("0", pane("w1:p1", "blocked"))], opts)), ["0/w1:p1", "a/w1:p2", "a/w1:p10"]);
});

test("done panes: listed inside the window and AT it, not outside it", () => {
  const t = tree("a", pane("w1:p1", "done", DONE_WINDOW_MS - 1000), pane("w1:p2", "done", DONE_WINDOW_MS), pane("w1:p3", "done", DONE_WINDOW_MS + 1));
  assert.deepEqual(ids(attentionItems([t], opts)), ["a/w1:p1", "a/w1:p2"]);
});

test("a done pane without a (valid) since is NOT listed; positive control: the same pane with one is", () => {
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "done"))], opts)), []);
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "done", 1000))], opts)), ["a/w1:p1"]);
  const garbage = { ...pane("w1:p1", "done"), since: "now" } as unknown as PaneNode;
  assert.deepEqual(ids(attentionItems([tree("a", garbage)], opts)), []);
  const future = { ...pane("w1:p1", "done"), since: NOW + 120_000 };
  assert.deepEqual(ids(attentionItems([tree("a", future)], opts)), []);
});

test("blocked sorts before done; done is newest first, ties by name", () => {
  const t = tree("a", pane("w1:p1", "done", 300_000), pane("w1:p2", "blocked"), pane("w1:p3", "done", 1000), pane("w1:p4", "done", 1000), pane("w1:p5", "done", 5000));
  assert.deepEqual(ids(attentionItems([t], opts)), ["a/w1:p2", "a/w1:p3", "a/w1:p4", "a/w1:p5", "a/w1:p1"]);
});

test("a pane that returned to working or idle disappears, even with a recent since", () => {
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "working", 1000), pane("w1:p2", "idle", 1000))], opts)), []);
});

test("shell panes (no status) never need attention", () => {
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", undefined, 100), pane("w1:p2", "blocked"))], opts)), ["a/w1:p2"]);
});

test("no browser-side bookkeeping is left (the server's since is the only source)", async () => {
  const mod = await import("./attention.ts");
  assert.ok(!("updateDoneSince" in mod));
});

test("two finishes newer than the last tick (age clamped at 0) still sort newest first by their since", () => {
  const t = tree("a", pane("w1:p1", "done", -9000), pane("w1:p2", "done", -2000)); // both stamped ahead of a stale `now` (age 0 for both); p1 is the newer stamp
  assert.deepEqual(ids(attentionItems([t], opts)), ["a/w1:p1", "a/w1:p2"], "the newer stamp first, not the pane-id tie-break");
  const u = tree("a", pane("w1:p1", "done", -2000), pane("w1:p2", "done", -9000));
  assert.deepEqual(ids(attentionItems([u], opts)), ["a/w1:p2", "a/w1:p1"], "positive control: the newer one wins whichever id it has");
});
