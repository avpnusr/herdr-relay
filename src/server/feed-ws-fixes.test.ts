// lc64 R2-B fix 2: team.messages takes no historyInFlight slot; pane.thread keeps its slot.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, until, wsOpen } from "./http-fixture.ts";
import { createConversationReader, type ConversationReader, type ConversationResult, type LastMessageResult, type TailResult, type ThreadReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import { createThreadService } from "./threadservice.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feed-ws-fixes-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const S = "webui-test-1";
const TS = "2026-12-19T10:00:00.000Z";
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: paneId, ...over });

test("held team.messages read does not use the connection's historyInFlight slots for lastmessage/history", async () => {
  const file = join(root, "gate.jsonl");
  const userLine = JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: [{ type: "text", text: "hello" }] } });
  const assistantLine = JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text: "the answer" }], stopReason: "stop" } });
  writeFileSync(file, userLine + "\n" + assistantLine + "\n");
  chmodSync(file, 0o600);
  const reader = createConversationReader({ home: base });
  let entered!: () => void;
  const didEnter = new Promise<void>((r) => { entered = r; });
  let openGate!: () => void;
  const gate = new Promise<void>((r) => { openGate = r; });
  const scanner = createFeedScanner({
    reader, root,
    wrapSeam: (s) => ({
      read: async (...a: Parameters<typeof s.read>) => { entered(); await gate; return s.read(...a); },
    }),
  });
  let f!: Awaited<ReturnType<typeof start>>;
  const hub = {
    tree: (n: string) => f.hubF.hub.tree(n),
    agentSessionPath: (n: string, p: string, i: string) => f.hubF.hub.agentSessionPath(n, p, i),
  };
  const feed = createFeedService({ scanner, hub, now: () => Date.now() });
  f = await start({ conversation: { reader, root, feed } });
  const tree: SessionTree = { name: S, instance: "inst-1", workspaces: [], panes: { "w1:p1": pane("w1:p1", { agent: "pi" }) } };
  f.hubF.trees[S] = tree;
  f.hubF.agentSessionPath = file;
  let relHist!: () => void;
  f.hubF.historyHold = new Promise<void>((r) => { relHist = r; });
  const c = await wsOpen(f);
  try {
    c.send({ t: "team.messages", session: S });
    await didEnter; // the scan's read is gated in flight
    c.send({ t: "pane.history", session: S, pane: "w1:p1", instance: "inst-1" });
    await until(() => f.hubF.historyCalls.length === 1, "history request held in flight");
    c.send({ t: "pane.lastmessage", session: S, pane: "w1:p1", instance: "inst-1" });
    const lm = await c.waitFor((x) => x.t === "pane.lastmessage" || x.t === "error", "lastmessage reply");
    assert.equal(lm.t, "pane.lastmessage", "lastmessage must not hit the shared limit while a feed read is in flight");
    assert.equal(c.frames.some((x) => x.t === "error" && x.code === "limit"), false, "no limit frame on the same connection");
  } finally {
    relHist();
    openGate();
  }
  await c.waitFor((x) => x.t === "pane.history", "history settles");
  const feedReply = await c.waitFor((x) => x.t === "team.messages", "feed settles");
  assert.ok(Array.isArray(feedReply.entries));
});

test("pane.thread KEEPS the shared historyInFlight slot: 2 held conversation reads make a cache-miss thread limit", async () => {
  const r = {
    convCalls: [] as string[],
    convHold: undefined as Promise<void> | undefined,
    async read(path: string): Promise<ConversationResult> {
      r.convCalls.push(path);
      if (r.convHold !== undefined) await r.convHold;
      return { ok: true, text: "c", truncated: false, version: "a".repeat(32), cached: false };
    },
    async lastMessage(): Promise<LastMessageResult> { return { ok: true, text: "last", truncated: false }; },
    async tail(): Promise<TailResult> { return { ok: true, lines: [], cut: false, key: "K" }; },
    async readFrom() { return { ok: false }; },
  };
  const thread = createThreadService({ reader: r as unknown as ThreadReader, root: "/root", now: () => 1_000_000 });
  const f = await start({ conversation: { reader: r as unknown as ConversationReader, root: "/root", thread } });
  f.hubF.agentSessionPath = "/fake/p1.jsonl";
  const c = await wsOpen(f);
  let rel!: () => void;
  r.convHold = new Promise<void>((res) => { rel = res; });
  c.send({ t: "pane.conversation", session: S, pane: "w1:p1", instance: "inst-1" });
  c.send({ t: "pane.conversation", session: S, pane: "w1:p2", instance: "inst-1" });
  await until(() => r.convCalls.length === 2, "two conversation reads held");
  c.send({ t: "pane.thread", session: S, pane: "w1:p3", instance: "inst-1" });
  const err = await c.waitFor((x) => x.t === "error", "thread limit");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, `thread:${S}/w1:p3`);
  rel();
  await c.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p1", "conversation settles");
});
