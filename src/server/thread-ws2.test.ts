// lc64 F2c: pane.thread sharing (single-flight, cache hit no slot) and counters.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client } from "./http-fixture.ts";
import { createThreadService } from "./threadservice.ts";
import type { ConversationReader, ConversationResult, LastMessageResult, TailResult, ThreadReader } from "./conversation.ts";

const TS = "2026-12-19T10:00:00.000Z";
const fake = () => {
  const r = {
    tailCalls: [] as string[],
    convCalls: [] as string[],
    lastCalls: [] as string[],
    tailHold: undefined as Promise<void> | undefined,
    convHold: undefined as Promise<void> | undefined,
    lastHold: undefined as Promise<void> | undefined,
    tailResult: {
      ok: true,
      lines: [JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: [{ type: "text", text: "hello" }] } })],
      cut: false,
      key: "K1",
    } as TailResult,
    async tail(path: string, _root: string, _bytes: number, _prevKey?: string): Promise<TailResult> {
      r.tailCalls.push(path);
      if (r.tailHold !== undefined) await r.tailHold;
      return r.tailResult;
    },
    async read(path: string): Promise<ConversationResult> {
      r.convCalls.push(path);
      if (r.convHold !== undefined) await r.convHold;
      return { ok: true, text: "conv", truncated: false, version: "a".repeat(32), cached: false };
    },
    async lastMessage(path: string): Promise<LastMessageResult> {
      r.lastCalls.push(path);
      if (r.lastHold !== undefined) await r.lastHold;
      return { ok: true, text: "last", truncated: false };
    },
    async readFrom(): Promise<{ ok: false }> { return { ok: false }; },
  };
  return r;
};
const startFake = async (r: ReturnType<typeof fake>) => {
  const thread = createThreadService({ reader: r as unknown as ThreadReader, root: "/root", now: () => 1_000_000 });
  return start({ conversation: { reader: r as unknown as ConversationReader, root: "/root", thread } });
};
const threadReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.thread", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });
const convReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });
const lastReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });

test("two connections on one deps object share ONE reader call (service single-flight per path)", async () => {
  const r = fake();
  let release!: () => void;
  r.tailHold = new Promise<void>((res) => { release = res; });
  const f = await startFake(r);
  f.hubF.agentSessionPath = "/fake/path.jsonl";
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  threadReq(a);
  await until(() => r.tailCalls.length >= 1, "first tail call");
  threadReq(b); // same path, different connection
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(r.tailCalls.length, 1, "a second connection must share the same service/single-flight");
  release();
  const fa = await a.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "A answer");
  const fb = await b.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "B answer");
  assert.ok(Array.isArray(fa.entries) && Array.isArray(fb.entries));
  assert.deepEqual(fa.entries, fb.entries);
});

test("a cache hit takes no slot: historyInFlight saturated by two conversation reads still answers pane.thread", async () => {
  const r = fake();
  const f = await startFake(r);
  f.hubF.agentSessionPath = "/fake/cache.jsonl";
  const fill = await wsOpen(f);
  threadReq(fill, { pane: "w1:p1" });
  await fill.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "cache filled");
  assert.equal(r.tailCalls.length, 1);

  const c = await wsOpen(f);
  let release!: () => void;
  r.convHold = new Promise<void>((res) => { release = res; });
  convReq(c, { pane: "w1:p2" });
  convReq(c, { pane: "w1:p3" });
  await until(() => r.convCalls.length === 2, "two conversation reads held");
  // historyInFlight on this connection is 2 (the shared cap is full)
  threadReq(c, { pane: "w1:p4" });
  const fr = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p4", "cache hit answers without a slot");
  assert.ok(Array.isArray(fr.entries));
  assert.equal(c.frames.some((x) => x.t === "error" && x.code === "limit"), false, "no limit on a cache hit");
  assert.equal(r.tailCalls.length, 1, "the cache hit did not call the reader");
  release();
  await c.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p2", "conversation reads settle");
});

test("the thread counter is its own: 4 held reads make the 5th limit while pane.lastmessage still gets its slot", async () => {
  const r = fake();
  let release!: () => void;
  r.tailHold = new Promise<void>((res) => { release = res; });
  const f = await startFake(r);
  f.hubF.hub.agentSessionPath = (_name: string, pane: string) => `/fake/${pane}.jsonl`;
  const conns = await Promise.all([wsOpen(f), wsOpen(f), wsOpen(f), wsOpen(f)]);
  for (let i = 0; i < 4; i++) threadReq(conns[i]!, { pane: `w1:p${i + 1}` });
  await until(() => r.tailCalls.length === 4, "four thread reads held");
  const c5 = await wsOpen(f);
  threadReq(c5, { pane: "w1:p5" });
  const err = await c5.waitFor((x) => x.t === "error" && x.ref === "thread:webui-test-1/w1:p5", "own thread counter limit");
  assert.equal(err.code, "limit");
  assert.equal(r.tailCalls.length, 4, "the fifth thread read never reached the reader");
  // pane.lastmessage has its own counter (and its own per-connection in-flight slot)
  lastReq(c5, { pane: "w1:p6" });
  const lm = await c5.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p6", "lastmessage answered");
  assert.equal(lm.text, "last");
  release();
  await conns[0]!.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "thread reads settle");
  assert.deepEqual(r.lastCalls.length, 1);
});
