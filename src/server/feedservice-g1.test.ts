// lc64-g1 step 2: a budget-hit warm-up scan drops unconfirmed entries and recomputes the version.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feedservice-g1-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const S = "herdr-relay";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "t1", workspaceId: "w1", cwd: "/p", title: "", ...over });
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });
const recvLine = (id: string, from: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom_message", timestamp: String(at), customType: "intercom_message", display: true, details: { from: { name: from }, message: { id, content: { text } } } });
const write = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};

test("budgetHit warm-up: first answer has NO unconfirmed entry, second (full) answer has the confirmed one", async () => {
  // receiver pane w1:p1 sorts before sender/lead pane w1:p2: the tiny budget only completes the receiver file
  const recvText = recvLine("M1", "herdr-relay.lead", "backend view", NOW - 500) + "\n";
  const recvFile = write("g1-recv.jsonl", recvText);
  const leadFile = write("g1-lead.jsonl", sentLine("M1", "herdr-relay.backend", "lead text", NOW - 1000) + "\n");
  const budget = Buffer.byteLength(recvText); // after the receiver file, remaining <= 0: the sender is not read
  const reader = createConversationReader({ home: base });
  const scanner = createFeedScanner({ reader, root, budget });
  const tree: SessionTree = {
    name: S, instance: "inst-1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", { agent: "pi", agentName: "backend" }),
      "w1:p2": pane("w1:p2", { agent: "pi", agentName: "lead" }),
    },
  };
  const hub = {
    tree: (name: string) => (name === S ? tree : undefined),
    agentSessionPath: (_name: string, paneId: string) => (paneId === "w1:p1" ? recvFile : paneId === "w1:p2" ? leadFile : undefined),
  };
  let now = NOW;
  const svc = createFeedService({ scanner, hub, now: () => now });

  const first = await svc.get(S);
  assert.ok(first);
  assert.equal(first.entries.some((e) => e.state === "unconfirmed"), false, "partial scan must not show unconfirmed");
  assert.equal(first.entries.length, 0, "only the unconfirmed receiver entry was visible in the partial scan");
  assert.equal(svc.peek(S), undefined, "a budget-hit answer is still not cached");

  const second = await svc.get(S);
  assert.ok(second);
  assert.deepEqual(second.entries, [{
    id: "M1", at: NOW - 1000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: "w1:p2", toPane: "w1:p1", text: "lead text", state: "confirmed",
  }]);
  assert.equal(second.leadPane, "w1:p2");
  assert.notEqual(second.version, first.version, "version is recomputed for the filtered answer");
  assert.deepEqual(svc.peek(S), second, "the complete answer caches");
});
