// lc64 F3c: team.messages sharing/cache-hit/counters and release on success + rejection (fakes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client } from "./http-fixture.ts";
import type { FeedResult, FeedService } from "./feedservice.ts";
import type { ThreadService } from "./threadservice.ts";
import type { ConversationReader, ConversationResult, LastMessageResult } from "./conversation.ts";
import { feedFrame } from "../shared/teamfeed.ts";

const S = "webui-test-1";
const fakeFeed = () => {
  const r = {
    calls: [] as string[],
    hold: undefined as Promise<void> | undefined,
    peekResult: undefined as FeedResult | undefined,
    result: { entries: [], version: "a".repeat(32) } as FeedResult | undefined,
    reject: false,
    async get(session: string): Promise<FeedResult | undefined> {
      r.calls.push(session);
      if (r.hold !== undefined) await r.hold;
      if (r.reject) throw new Error("boom");
      return r.result;
    },
    peek(_session: string): FeedResult | undefined {
      return r.peekResult;
    },
  };
  return r as unknown as FeedService & { calls: string[]; hold?: Promise<void>; peekResult?: FeedResult; result?: FeedResult; reject: boolean };
};
const fakeThread = () => {
  const r = {
    calls: [] as string[],
    hold: undefined as Promise<void> | undefined,
    peek: () => undefined,
    async get(path: string) {
      r.calls.push(path);
      if (r.hold !== undefined) await r.hold;
      return { ok: true as const, entries: [], more: false, version: "b".repeat(32) };
    },
  };
  return r as unknown as ThreadService & { calls: string[]; hold?: Promise<void> };
};
const fakeReader = () => {
  const r = {
    convCalls: [] as string[],
    lastCalls: [] as string[],
    convHold: undefined as Promise<void> | undefined,
    async read(path: string): Promise<ConversationResult> {
      r.convCalls.push(path);
      if (r.convHold !== undefined) await r.convHold;
      return { ok: true, text: "conv", truncated: false, version: "c".repeat(32), cached: false };
    },
    async lastMessage(path: string): Promise<LastMessageResult> {
      r.lastCalls.push(path);
      return { ok: true, text: "last", truncated: false };
    },
  };
  return r as unknown as ConversationReader & { convCalls: string[]; lastCalls: string[]; convHold?: Promise<void> };
};
const feedReq = (c: Client, over: Record<string, unknown> = {}): void => c.send({ t: "team.messages", session: S, ...over });
const convReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.conversation", session: S, pane: "w1:p1", instance: "inst-1", ...over });
const lastReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.lastmessage", session: S, pane: "w1:p1", instance: "inst-1", ...over });
const threadReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.thread", session: S, pane: "w1:p1", instance: "inst-1", ...over });
const startFakes = async (feed: ReturnType<typeof fakeFeed>, reader = fakeReader(), thread = fakeThread()) => {
  const f = await start({ conversation: { reader, root: "/tmp/root", thread, feed } });
  f.hubF.agentSessionPath = "/x.jsonl";
  return { f, reader, thread };
};

test("a cache hit takes no slot: historyInFlight saturated by two held conversation reads still lets team.messages answer", async () => {
  const feed = fakeFeed();
  const cached: FeedResult = {
    entries: [{ id: "M1", at: 1000, from: "herdr-relay.lead", to: "herdr-relay.backend", text: "cached", state: "confirmed" }],
    leadPane: "w1:p1", version: "d".repeat(32),
  };
  feed.peekResult = cached;
  const { f, reader } = await startFakes(feed);
  const c = await wsOpen(f);
  let release!: () => void;
  reader.convHold = new Promise<void>((r) => { release = r; });
  convReq(c, { pane: "w1:p1" });
  convReq(c, { pane: "w1:p2" });
  await until(() => reader.convCalls.length === 2, "two conversation reads held");
  feedReq(c);
  const fr = await c.waitFor((x) => x.t === "team.messages", "cache hit answers");
  assert.deepEqual(fr, feedFrame(S, { entries: cached.entries, leadPane: "w1:p1", version: cached.version }));
  assert.equal(c.frames.some((x) => x.t === "error" && x.code === "limit"), false, "no limit on a cache hit");
  assert.equal(feed.calls.length, 0, "peek answered without calling get");
  release();
  await c.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p1", "conversation settles");
});

test("feed counter is its own: two held feeds limit the third while lastmessage and thread still get slots; release on success", async () => {
  const feed = fakeFeed();
  let release!: () => void;
  feed.hold = new Promise<void>((r) => { release = r; });
  const { f, reader } = await startFakes(feed);
  const c1 = await wsOpen(f);
  const c2 = await wsOpen(f);
  feedReq(c1);
  feedReq(c2);
  await until(() => feed.calls.length === 2, "two feed reads held");
  const c3 = await wsOpen(f);
  feedReq(c3);
  const err = await c3.waitFor((x) => x.t === "error", "own feed counter limit");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, `feed:${S}`);
  assert.equal(feed.calls.length, 2, "the third never reached the feed service");

  // lastmessage and thread have their own counters
  lastReq(c3, { pane: "w1:p3" });
  const lm = await c3.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p3", "lastmessage slot");
  assert.equal(lm.text, "last");
  threadReq(c3, { pane: "w1:p3" });
  const th = await c3.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p3", "thread slot");
  assert.equal(th.session, S);

  release();
  await c1.waitFor((x) => x.t === "team.messages", "c1 answer");
  await c2.waitFor((x) => x.t === "team.messages", "c2 answer");
  assert.equal(feed.calls.length, 2);

  // historyInFlight released on c1: two conversation reads on c1 are both accepted
  let convRelease!: () => void;
  reader.convHold = new Promise<void>((r) => { convRelease = r; });
  convReq(c1, { pane: "w1:p4" });
  convReq(c1, { pane: "w1:p5" });
  await until(() => reader.convCalls.length === 2, "both conversation reads accepted after the feed success");
  convRelease();

  // feedReads released: two fresh connections are both accepted
  const c4 = await wsOpen(f);
  const c5 = await wsOpen(f);
  feedReq(c4);
  feedReq(c5);
  await Promise.all([
    c4.waitFor((x) => x.t === "team.messages", "c4 accepted"),
    c5.waitFor((x) => x.t === "team.messages", "c5 accepted"),
  ]);
  assert.equal(feed.calls.length, 4);
});

test("a rejecting feed releases BOTH slots (historyInFlight and feedReads)", async () => {
  const feed = fakeFeed();
  feed.reject = true;
  const { f, reader } = await startFakes(feed);
  const c1 = await wsOpen(f);
  feedReq(c1);
  const err = await c1.waitFor((x) => x.t === "error" && x.code === "failed", "rejected service -> failed");
  assert.equal(err.ref, `feed:${S}`);

  // historyInFlight released: two conversation reads on c1 both fit
  let convRelease!: () => void;
  reader.convHold = new Promise<void>((r) => { convRelease = r; });
  convReq(c1, { pane: "w1:p6" });
  convReq(c1, { pane: "w1:p7" });
  await until(() => reader.convCalls.length === 2, "both conversation reads accepted after the feed rejection");
  convRelease();

  // feedReads released: two concurrent fresh reads both fit (cap 2)
  feed.reject = false;
  let release!: () => void;
  feed.hold = new Promise<void>((r) => { release = r; });
  const c2 = await wsOpen(f);
  const c3 = await wsOpen(f);
  feedReq(c2);
  feedReq(c3);
  await until(() => feed.calls.length === 3, "two fresh feed reads accepted after the rejection");
  release();
  await c2.waitFor((x) => x.t === "team.messages", "c2 answer");
  await c3.waitFor((x) => x.t === "team.messages", "c3 answer");
  assert.equal(feed.calls.length, 3);
});

test("a saturated thread counter (4 held) does not block team.messages (feed counter is separate both ways)", async () => {
  const feed = fakeFeed();
  const thread = fakeThread();
  let release!: () => void;
  thread.hold = new Promise<void>((r) => { release = r; });
  const { f } = await startFakes(feed, fakeReader(), thread);
  const conns = await Promise.all([wsOpen(f), wsOpen(f), wsOpen(f), wsOpen(f)]);
  for (let i = 0; i < 4; i++) threadReq(conns[i]!, { pane: `w1:p${i + 1}` });
  await until(() => thread.calls.length === 4, "four thread reads held");
  const cf = await wsOpen(f);
  feedReq(cf);
  const fr = await cf.waitFor((x) => x.t === "team.messages", "feed accepted while the thread cap is full");
  assert.ok(Array.isArray(fr.entries));
  assert.equal(feed.calls.length, 1);
  release();
  await conns[0]!.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "thread reads settle");
});
