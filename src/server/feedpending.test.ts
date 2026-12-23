// [lc90-t5b] PaneModel.pending comes from the pending switch this server holds, and its version changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeedService } from "./feedservice.ts";
import { mergeFeed } from "./feedmerge.ts";
import type { FeedScanner } from "./feedscan.ts";
import type { SessionTree, PaneNode } from "../shared/protocol.ts";
import type { ThreadPending } from "../shared/teamfeed.ts";

const S = "herdr-relay", P = "w1:p1";
const USED = { provider: "LocalAI", model: "llama-3" };
const PENDING: ThreadPending = { provider: "claude-bridge", model: "claude-opus-5-5", at: 5000 };

test("[lc90-t5b] feedservice fills/clears PaneModel.pending from the live pending switch; version changes and cache refreshes", async () => {
  let pending: ThreadPending | undefined;
  let scans = 0;
  let clock = 10_000;
  const tree: SessionTree = {
    name: S, instance: "i1", workspaces: [],
    panes: { [P]: { paneId: P, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", agent: "pi" } as PaneNode },
  };
  const scanner: FeedScanner = {
    scan: async () => {
      scans++;
      return { files: [{ pane: P, fileKey: "f1", entries: [], marks: { used: USED } }], budgetHit: false };
    },
    stats: () => ({ sessions: 0, files: 0 }),
  };
  const svc = createFeedService({
    scanner, hub: { tree: () => tree, agentSessionPath: () => "/s.jsonl" }, now: () => clock,
    pending: () => pending,
  });
  const first = (await svc.get(S))!;
  assert.deepEqual(first.models, [{ pane: P, used: USED }]);
  assert.equal(svc.peek(S), first, "unchanged pending keeps the cached answer");
  assert.equal(scans, 1);

  pending = PENDING;
  assert.equal(svc.peek(S), undefined, "a changed pending invalidates the cache view");
  const second = (await svc.get(S))!;
  assert.deepEqual(second.models, [{ pane: P, used: USED, pending: PENDING }]);
  assert.notEqual(second.version, first.version, "pending is part of the version");
  clock += 2500;
  assert.deepEqual((await svc.get(S))!.models, [{ pane: P, used: USED, pending: PENDING }]);

  pending = undefined;
  const cleared = (await svc.get(S))!;
  assert.deepEqual(cleared.models, [{ pane: P, used: USED }], "cleared on applied/failed/lost/cancel");
  assert.equal(cleared.version, first.version, "back to the original version");
});

test("[lc90-t15] pending without a readable file: scanner returns no files -> answer carries the pending switch; cleared -> no answer as before", async () => {
  let pending: ThreadPending | undefined = PENDING;
  let scans = 0;
  const tree: SessionTree = {
    name: S, instance: "i1", workspaces: [],
    panes: {
      [P]: { paneId: P, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", agent: "pi" } as PaneNode,
      "w1:p2": { paneId: "w1:p2", tabId: "t2", workspaceId: "w1", cwd: "/p", title: "" } as PaneNode,
    },
  };
  const scanner: FeedScanner = {
    scan: async () => { scans++; return { files: [], budgetHit: false }; },
    stats: () => ({ sessions: 0, files: 0 }),
  };
  const svc = createFeedService({
    scanner, hub: { tree: () => tree, agentSessionPath: () => "/s.jsonl" }, now: () => 10_000,
    pending: () => pending,
  });
  const answer = await svc.get(S);
  assert.ok(answer, "the feed does not disappear while a pending switch exists");
  assert.deepEqual(answer.entries, []);
  assert.deepEqual(answer.models, [{ pane: P, pending: PENDING }], "the model row needs no used marker");
  assert.equal(scans, 1);
  assert.equal(svc.peek(S), answer, "cached while the pending switch is unchanged");

  pending = undefined;
  assert.equal(svc.peek(S), undefined, "clearing the pending switch invalidates the cached answer");
  assert.equal(await svc.get(S), undefined, "without files and without pending it is no feed as before");
  assert.equal(scans, 2);
  assert.equal(svc.peek(S), undefined);
});

test("[lc90-t15] mergeFeed: a pending agent pane without an active file is added, a shell pane is not, and an active pane keeps its markers", () => {
  const tree: SessionTree = {
    name: S, instance: "i1", workspaces: [],
    panes: {
      [P]: { paneId: P, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", agent: "pi" } as PaneNode,
      "w1:p2": { paneId: "w1:p2", tabId: "t2", workspaceId: "w1", cwd: "/p", title: "", agent: "pi" } as PaneNode,
      "w1:p3": { paneId: "w1:p3", tabId: "t3", workspaceId: "w1", cwd: "/p", title: "" } as PaneNode,
    },
  };
  const r = mergeFeed([{ pane: P, fileKey: "f1", entries: [], marks: { used: USED } }], tree, S, 10_000, (pane) => pane === "w1:p2" || pane === "w1:p3" ? PENDING : undefined);
  assert.deepEqual(r.models, [{ pane: P, used: USED }, { pane: "w1:p2", pending: PENDING }], "shell pane pending omitted, agent pane pending added after active");
});
