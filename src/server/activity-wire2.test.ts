// lc65 A3b2: team.activity counter cap, and real service+scanner on a planted 0600 session file.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, until, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { createActivityScanner } from "./activityscan.ts";
import { createActivityService } from "./activityservice.ts";
import { activityFrame, type ActivityItem } from "../shared/teamactivity.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("activity-wire2-"));
const root = join(base, "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const S = "webui-test-1";
const NOW = 1_700_000_000_000;
const pane = (paneId: string, over: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: paneId, ...over });
const treeOf = (...panes: PaneNode[]): SessionTree => ({
  name: S, instance: "inst-1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const req = (c: Client, session = S, over: Record<string, unknown> = {}): void =>
  c.send({ t: "team.activity", session, ...over });

test("server-wide counter 2: third parallel request gets limit ref teamactivity:<s>", async () => {
  const calls: string[] = [];
  const holds: Array<(r: { items: []; version: string }) => void> = [];
  const svc = {
    peek: () => undefined,
    get: (session: string) => {
      calls.push(session);
      return new Promise<{ items: []; version: string }>((res) => { holds.push(res); });
    },
  };
  const f = await start({ conversation: { reader: createConversationReader({ home: base }), root, activity: svc } });
  const c = await wsOpen(f);
  req(c, "webui-test-1");
  req(c, "webui-test-2");
  await until(() => calls.length === 2, "two in-flight gets");
  req(c, "webui-test-3");
  const err = await c.waitFor((x) => x.t === "error" && x.code === "limit", "third parallel limit");
  assert.equal(err.ref, "teamactivity:webui-test-3");
  assert.equal(calls.length, 2, "third request took no slot");
  for (const release of holds) release({ items: [], version: "v" });
  await until(() => c.frames.filter((x) => x.t === "team.activity").length === 2, "two answers settle");
  const ans = c.frames.filter((x) => x.t === "team.activity");
  for (const a of ans) assert.equal(a.t, "team.activity");
});

test("real service + scanner on a planted 0600 session file answers items for the pane", async () => {
  const file = join(root, "real.jsonl");
  const line = (at: number, message: Record<string, unknown>): string =>
    JSON.stringify({ type: "message", timestamp: String(at), message });
  writeFileSync(file, [
    line(NOW - 3000, { role: "user", content: "hello" }),
    line(NOW - 2000, { role: "assistant", content: [{ type: "text", text: "ok" }] }),
    line(NOW - 1000, { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "/home/x/a.ts" } }] }),
  ].join("\n") + "\n");
  chmodSync(file, 0o600);
  const reader = createConversationReader({ home: base });
  const scanner = createActivityScanner({ reader, root });
  let f!: Awaited<ReturnType<typeof start>>;
  const hub = {
    tree: (n: string) => f.hubF.hub.tree(n),
    agentSessionPath: (n: string, p: string, i: string) => f.hubF.hub.agentSessionPath(n, p, i),
  };
  const activity = createActivityService({ scanner, hub, now: () => NOW });
  f = await start({ conversation: { reader, root, activity } });
  f.hubF.trees[S] = treeOf(pane("w1:p1", { agent: "pi" }));
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  req(c);
  const raw = await c.waitFor((x) => x.t === "team.activity", "real activity answer");
  assert.equal("same" in raw, false, "full frame, not same");
  const fr = raw as { t: "team.activity"; session: string; items: ActivityItem[]; version: string };
  assert.deepEqual(fr, activityFrame(S, { items: fr.items, version: fr.version }));
  assert.equal(fr.items.length, 1);
  const it = fr.items[0]!;
  assert.equal(it.pane, "w1:p1");
  assert.deepEqual(it.counts, { tools: 1, replies: 1, prompts: 1, msgIn: 0, msgOut: 0 });
  assert.equal(it.last!.summary, "Read once");
  assert.match(fr.version, /^[0-9a-f]{16}$/);
});
