import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionItems, DONE_WINDOW_MS, updateDoneSince } from "./attention.ts";
import { paneKey } from "./panes.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";

const pane = (id: string, status?: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", status, cwd: "/x", title: "t" });
const tree = (name: string, ...panes: PaneNode[]): SessionTree => ({
  name, instance: "i", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const NOW = 10_000_000;
const opts = (doneSince = new Map<string, number>()) => ({ doneWindowMs: DONE_WINDOW_MS, now: NOW, doneSince });
const ids = (l: { session: string; pane: PaneNode }[]) => l.map((i) => `${i.session}/${i.pane.paneId}`);

test("attentionItems lists blocked panes across sessions", () => {
  const items = attentionItems([tree("b", pane("w1:p1", "blocked"), pane("w1:p2", "working")), tree("a", pane("w1:p1", "blocked"), pane("w1:p3", "idle"))], opts());
  assert.deepEqual(ids(items), ["a/w1:p1", "b/w1:p1"]);
});

test("done panes expire after the window", () => {
  const t = tree("a", pane("w1:p1", "done"), pane("w1:p2", "done"));
  const since = new Map([[paneKey("a", "w1:p1"), NOW - DONE_WINDOW_MS + 1000], [paneKey("a", "w1:p2"), NOW - DONE_WINDOW_MS - 1]]);
  assert.deepEqual(ids(attentionItems([t], opts(since))), ["a/w1:p1"]);
});

test("blocked sorts before done", () => {
  const t = tree("a", pane("w1:p1", "done"), pane("w1:p2", "blocked"));
  const since = new Map([[paneKey("a", "w1:p1"), NOW - 1000]]);
  assert.deepEqual(ids(attentionItems([t], opts(since))), ["a/w1:p2", "a/w1:p1"]);
});

test("a pane that returned to working disappears", () => {
  const since = new Map([[paneKey("a", "w1:p1"), NOW - 1000]]);
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "working"))], opts(since))), []); // stale entry is ignored
  assert.equal(updateDoneSince([tree("a", pane("w1:p1", "working"))], since, new Set(), NOW).size, 0); // and dropped
});

test("a pane first seen as done is not recent; one seen turning done is", () => {
  const first = updateDoneSince([tree("a", pane("w1:p1", "done"))], new Map(), new Set(), NOW);
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "done"))], opts(first))), []);
  const seen = new Set([paneKey("a", "w1:p1")]); // the pane was observed before in another state
  const turned = updateDoneSince([tree("a", pane("w1:p1", "done"))], new Map(), seen, NOW);
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1", "done"))], opts(turned))), ["a/w1:p1"]);
  // the first timestamp is kept while it stays done
  assert.equal(updateDoneSince([tree("a", pane("w1:p1", "done"))], turned, seen, NOW + 5000).get(paneKey("a", "w1:p1")), NOW);
});

test("shell panes (no status) never need attention", () => {
  assert.deepEqual(ids(attentionItems([tree("a", pane("w1:p1"), pane("w1:p2", "blocked"))], opts())), ["a/w1:p2"]);
});
