// lc64 F3c: team.messages ws case end to end with the REAL reader + scanner + feed service.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import { feedFrame, type FeedEntry } from "../shared/teamfeed.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const base = realpathSync(tmpDir("feed-ws-"));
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
const treeOf = (...panes: PaneNode[]): SessionTree => ({
  name: S, instance: "inst-1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const leadPane = pane("w1:p1", { agent: "pi" });
const backendPane = pane("w1:p2", { agent: "pi", agentName: "backend" });
const testsPane = pane("w1:p3", { agent: "pi", agentName: "tests" });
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
const feedReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "team.messages", session: S, ...over });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const startFed = async (clock: { t: number }, scannerOver: Partial<Parameters<typeof createFeedScanner>[0]> = {}) => {
  const reader = createConversationReader({ home: base });
  const scanner = createFeedScanner({ reader, root, ...scannerOver });
  let f!: Awaited<ReturnType<typeof start>>;
  const hubProxy = {
    tree: (name: string) => f.hubF.hub.tree(name),
    agentSessionPath: (name: string, p: string, i: string) => f.hubF.hub.agentSessionPath(name, p, i),
  };
  const feed = createFeedService({ scanner, hub: hubProxy, now: () => clock.t });
  f = await start({ conversation: { reader, root, feed } });
  f.hubF.trees[S] = treeOf(leadPane, backendPane);
  return { f, reader, scanner };
};

test("real two-file pair: confirmed answer, frame shape, cooldown, same version after 2.1 s, stale version, no path", async () => {
  const leadFile = newFile("lead.jsonl", sentLine("M1", `${S}.backend`, "lead text", NOW - 1000) + "\n");
  const backendFile = newFile("backend.jsonl", recvLine("M1", `${S}.lead`, "backend view", NOW - 500) + "\n");
  const clock = { t: NOW };
  const { f } = await startFed(clock);
  f.hubF.agentSessionPaths = { "w1:p1": leadFile, "w1:p2": backendFile };
  const c = await wsOpen(f);
  feedReq(c);
  const fr = await c.waitFor((x) => x.t === "team.messages", "answer");
  const entry: FeedEntry = { id: "M1", at: NOW - 1000, from: `${S}.lead`, to: `${S}.backend`, fromPane: "w1:p1", toPane: "w1:p2", text: "lead text", state: "confirmed" };
  assert.deepEqual(fr.entries, [entry]);
  assert.equal(fr.leadPane, "w1:p1");
  assert.match(fr.version, /^[0-9a-f]{32}$/);
  assert.deepEqual(fr, feedFrame(S, { entries: [entry], leadPane: "w1:p1", version: fr.version }));
  assert.equal(fr.t, "team.messages");
  assert.equal("same" in fr, false);

  // cooldown 2 s on the same connection+session
  feedReq(c, { version: fr.version });
  const err = await c.waitFor((x) => x.t === "error", "cooldown limit");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, `feed:${S}`);

  await sleep(2100); // ONE real wait in the file
  f.clock.t += 2100;
  clock.t += 2100;
  feedReq(c, { version: fr.version });
  const same = await c.waitFor((x) => x.t === "team.messages" && x.same === true, "same frame");
  assert.deepEqual(same, feedFrame(S, { same: true, version: fr.version }));
  assert.equal("entries" in same, false);
  assert.equal("leadPane" in same, false);

  f.clock.t += 2500;
  feedReq(c, { version: "deadbeef" });
  const stale = await c.waitFor((x) => x.t === "team.messages" && x.same !== true && x.session === S && Array.isArray(x.entries), "stale full frame");
  assert.deepEqual(stale.entries, [entry]);

  const all = JSON.stringify(c.frames);
  assert.equal(all.includes(base), false, "no temp dir in any frame");
  assert.equal(all.includes("lead.jsonl") || all.includes("backend.jsonl"), false, "no file names");
  assert.equal(all.includes("ENOENT") || all.includes("EACCES"), false, "no errno reason");
});

test("replay planted in another file -> unconfirmed (never confirmed)", async () => {
  const leadFile = newFile("replay-lead.jsonl", sentLine("M2", `${S}.backend`, "lead text", NOW - 1000) + "\n");
  const testsFile = newFile("replay-tests.jsonl", recvLine("M2", `${S}.lead`, "forged text", NOW - 500) + "\n");
  const clock = { t: NOW };
  const { f } = await startFed(clock);
  f.hubF.trees[S] = treeOf(leadPane, backendPane, testsPane);
  f.hubF.agentSessionPaths = { "w1:p1": leadFile, "w1:p3": testsFile };
  const c = await wsOpen(f);
  feedReq(c);
  const fr = await c.waitFor((x) => x.t === "team.messages", "answer");
  assert.equal(fr.entries.some((e: { state: string }) => e.state === "confirmed"), false);
  const un = fr.entries.find((e: { state: string }) => e.state === "unconfirmed");
  assert.deepEqual(un, { id: "M2#w1:p3", at: NOW - 500, from: `${S}.lead`, toPane: "w1:p3", text: "forged text", state: "unconfirmed" });
  assert.equal("fromPane" in un!, false, "unconfirmed carries NO fromPane");
  const sent = fr.entries.find((e: { state: string }) => e.state === "sent");
  assert.deepEqual(sent, { id: "M2", at: NOW - 1000, from: `${S}.lead`, to: `${S}.backend`, fromPane: "w1:p1", toPane: "w1:p2", text: "lead text", state: "sent" });
});

test("unknown session, missing feed dep and malformed frame each answer their feed ref", async () => {
  const clock = { t: NOW };
  const { f } = await startFed(clock);
  const c = await wsOpen(f);
  feedReq(c, { session: "nope" });
  const err = await c.waitFor((x) => x.t === "error" && x.session === undefined && x.code === "no_conversation", "unknown session");
  assert.equal(err.ref, "feed:nope");

  const reader = createConversationReader({ home: base });
  const f2 = await start({ conversation: { reader, root } }); // no feed dep
  const c2 = await wsOpen(f2);
  feedReq(c2);
  const err2 = await c2.waitFor((x) => x.t === "error" && x.code === "no_conversation", "no feed dep");
  assert.equal(err2.ref, `feed:${S}`);

  c2.send(JSON.stringify({ t: "team.messages" })); // malformed (missing session)
  const err3 = await c2.waitFor((x) => x.t === "error" && x.code === "bad_request", "bad request");
  assert.equal(err3.ref, "feed");
});

test("two connections share ONE scan (counting wrapSeam: read count equals a single scan's)", async () => {
  const leadFile = newFile("shared-lead.jsonl", sentLine("M3", `${S}.backend`, "shared text", NOW - 1000) + "\n");
  const backendFile = newFile("shared-backend.jsonl", recvLine("M3", `${S}.lead`, "recv", NOW - 500) + "\n");
  const files = [{ pane: "w1:p1", path: leadFile }, { pane: "w1:p2", path: backendFile }];
  const live = new Set(["w1:p1", "w1:p2"]);
  // probe: how many reads ONE scan of these two files makes
  let probeReads = 0;
  const probe = createFeedScanner({
    reader: createConversationReader({ home: base }), root,
    wrapSeam: (s) => ({ read: async (...a: Parameters<typeof s.read>) => { probeReads++; return s.read(...a); } }),
  });
  await probe.scan(S, files, live, NOW);
  assert.ok(probeReads >= 1);

  let reads = 0;
  const clock = { t: NOW };
  const { f } = await startFed(clock, {
    wrapSeam: (s) => ({
      read: async (...a: Parameters<typeof s.read>) => {
        reads++;
        await sleep(40); // hold the scan so the second connection arrives while it is in flight
        return s.read(...a);
      },
    }),
  });
  f.hubF.agentSessionPaths = { "w1:p1": leadFile, "w1:p2": backendFile };
  const [c1, c2] = [await wsOpen(f), await wsOpen(f)];
  feedReq(c1);
  feedReq(c2);
  const [f1, f2] = await Promise.all([
    c1.waitFor((x) => x.t === "team.messages", "first answer"),
    c2.waitFor((x) => x.t === "team.messages", "second answer"),
  ]);
  assert.equal(reads, probeReads, `two connections must share one scan (${reads} vs one scan ${probeReads})`);
  assert.deepEqual(f1.entries, f2.entries);
});

test("[lc76] models reach the client, from a fresh read and from the cache", async () => {
  const used = { provider: "radius", model: "glm-5.3" };
  const file = newFile("models.jsonl", JSON.stringify({ type: "message", timestamp: String(NOW), message: { role: "assistant", content: [], ...used } }) + "\n");
  const clock = { t: NOW };
  const { f } = await startFed(clock);
  f.hubF.agentSessionPaths = { "w1:p1": file };
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  feedReq(a);
  const first = await a.waitFor((x) => x.t === "team.messages", "fresh read");
  assert.deepEqual(first.models, [{ pane: "w1:p1", used }]);
  feedReq(b);
  const cached = await b.waitFor((x) => x.t === "team.messages", "cache hit");
  assert.deepEqual(cached.models, [{ pane: "w1:p1", used }]);
});
