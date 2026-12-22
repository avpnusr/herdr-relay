// lc64 F3b2: feedservice over the REAL reader + scanner on temp planted pi files.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feedservice-"));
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
const tree: SessionTree = {
  name: S, instance: "inst-1", workspaces: [],
  panes: {
    "w1:p1": pane("w1:p1", { agent: "pi" }),
    "w1:p2": pane("w1:p2", { agent: "pi", agentName: "backend" }),
  },
};
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });
const recvLine = (id: string, from: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom_message", timestamp: String(at), customType: "intercom_message", display: true, details: { from: { name: from }, message: { id, content: { text } } } });

test("real files: confirmed pair; append a lead message + 3 s -> new version with the sent entry; no path in the JSON", async () => {
  const leadFile = newFile("lead.jsonl", sentLine("M1", "herdr-relay.backend", "lead's text", NOW - 1000) + "\n");
  const backendFile = newFile("backend.jsonl", recvLine("M1", "herdr-relay.lead", "backend view", NOW - 500) + "\n");
  const hub = {
    tree: (name: string) => (name === S ? tree : undefined),
    agentSessionPath: (_name: string, paneId: string) => (paneId === "w1:p1" ? leadFile : paneId === "w1:p2" ? backendFile : undefined),
  };
  const reader = createConversationReader({ home: base });
  const scanner = createFeedScanner({ reader, root });
  let now = NOW;
  const svc = createFeedService({ scanner, hub, now: () => now });

  const r1 = await svc.get(S);
  assert.ok(r1);
  assert.equal(r1.leadPane, "w1:p1");
  assert.deepEqual(r1.entries, [{
    id: "M1", at: NOW - 1000, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: "w1:p1", toPane: "w1:p2", text: "lead's text", state: "confirmed",
  }]);
  const json1 = JSON.stringify(r1);
  assert.equal(json1.includes(base), false, "no temp dir in the answer");
  assert.equal(json1.includes("lead.jsonl") || json1.includes("backend.jsonl"), false, "no file names in the answer");

  // append a second message to the lead file only; no receiver file -> sent entry
  appendFileSync(leadFile, sentLine("M2", "herdr-relay.backend", "second lead message", NOW - 200) + "\n");
  now += 3000; // past the 2 s cache
  const r2 = await svc.get(S);
  assert.ok(r2);
  assert.notEqual(r2.version, r1.version);
  const sent = r2.entries.find((e) => e.id === "M2");
  assert.deepEqual(sent, {
    id: "M2", at: NOW - 200, from: "herdr-relay.lead", to: "herdr-relay.backend",
    fromPane: "w1:p1", toPane: "w1:p2", text: "second lead message", state: "sent",
  });
  assert.equal(r2.entries.find((e) => e.id === "M1")!.state, "confirmed");
  assert.equal(JSON.stringify(r2).includes(base), false);
  assert.equal(JSON.stringify(r2).includes("lead.jsonl") || JSON.stringify(r2).includes("backend.jsonl"), false);
});
