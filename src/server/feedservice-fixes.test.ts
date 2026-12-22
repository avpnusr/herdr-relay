// lc64 R2-B fix 1: all files refused by the real reader -> service undefined, ws no_conversation.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feedservice-fixes-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const S = "webui-test-1";
const NOW = Date.now();
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: paneId, ...over });
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });

test("all files refused (0666) -> service returns undefined, ws answers no_conversation ref feed:<s>", async () => {
  const bad = join(root, "bad-mode.jsonl");
  writeFileSync(bad, sentLine("M1", "herdr-relay.backend", "secret", NOW - 1000) + "\n");
  chmodSync(bad, 0o666); // world-writable: the real reader refuses
  const reader = createConversationReader({ home: base });
  const scanner = createFeedScanner({ reader, root });
  let f!: Awaited<ReturnType<typeof start>>;
  const hub = {
    tree: (name: string) => f.hubF.hub.tree(name),
    agentSessionPath: (name: string, p: string, i: string) => f.hubF.hub.agentSessionPath(name, p, i),
  };
  const feed = createFeedService({ scanner, hub, now: () => NOW });
  f = await start({ conversation: { reader, root, feed } });
  const tree: SessionTree = {
    name: S, instance: "inst-1", workspaces: [],
    panes: { "w1:p1": pane("w1:p1", { agent: "pi" }) },
  };
  f.hubF.trees[S] = tree;
  f.hubF.agentSessionPath = bad;

  assert.equal(await feed.get(S), undefined, "all refused -> no empty feed result");
  assert.equal(feed.peek(S), undefined, "nothing cached");

  const c: Client = await wsOpen(f);
  c.send({ t: "team.messages", session: S });
  const err = await c.waitFor((x) => x.t === "error", "no_conversation answer");
  assert.equal(err.code, "no_conversation");
  assert.equal(err.ref, `feed:${S}`);
  assert.equal(c.frames.some((x) => x.t === "team.messages"), false, "never an empty feed frame");
  assert.equal(f.auditLines.join("\n").includes("bad-mode"), false, "no path audited");
});
