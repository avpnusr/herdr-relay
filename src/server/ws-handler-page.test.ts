// lc74: pane.thread.page ws case end to end with a fake reader + real thread service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client } from "./http-fixture.ts";
import { createThreadService, type ThreadService } from "./threadservice.ts";
import { threadPageFrame, THREAD_PAGE_TAIL_BYTES, type ThreadEntry } from "../shared/teamfeed.ts";
import type { ConversationReader, ConversationResult, LastMessageResult, TailResult, ThreadReader } from "./conversation.ts";

const msgLine = (at: number, text: string) =>
  JSON.stringify({ type: "message", timestamp: String(at), message: { role: "user", content: [{ type: "text", text }] } });

const fake = (lines: string[] = [msgLine(1000, "a"), msgLine(2000, "b"), msgLine(2000, "c")]) => {
  const r = {
    tailCalls: [] as { path: string; bytes: number; prevKey?: string }[],
    convCalls: [] as string[],
    tailHold: undefined as Promise<void> | undefined,
    convHold: undefined as Promise<void> | undefined,
    tailResult: { ok: true, lines, cut: false, key: "K1" } as TailResult,
    async tail(path: string, _root: string, bytes: number, prevKey?: string): Promise<TailResult> {
      r.tailCalls.push({ path, bytes, ...(prevKey !== undefined ? { prevKey } : {}) });
      if (r.tailHold !== undefined) await r.tailHold;
      return r.tailResult;
    },
    async read(path: string): Promise<ConversationResult> {
      r.convCalls.push(path);
      if (r.convHold !== undefined) await r.convHold;
      return { ok: true, text: "conv", truncated: false, version: "a".repeat(32), cached: false };
    },
    async lastMessage(path: string): Promise<LastMessageResult> {
      r.convCalls.push(path);
      return { ok: true, text: "last", truncated: false };
    },
    async readFrom(): Promise<{ ok: false }> { return { ok: false }; },
  };
  return r;
};
const startFake = async (r: ReturnType<typeof fake>, thread?: ThreadService) => {
  const t = thread ?? createThreadService({ reader: r as unknown as ThreadReader, root: "/root", now: () => 1_000_000 });
  return start({ conversation: { reader: r as unknown as ConversationReader, root: "/root", thread: t } });
};
const pageReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.thread.page", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", before: 2000, skip: 1, ...over });
const threadReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.thread", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });
const convReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });

test("ok answer: exact threadPageFrame shape, 16 MiB read, instance passed, nothing audited or path leaked", async () => {
  const r = fake();
  const f = await startFake(r);
  f.hubF.agentSessionPath = "/fake/path.jsonl";
  const c = await wsOpen(f);
  pageReq(c, { before: 2000, skip: 2 });
  const fr = await c.waitFor((x) => x.t === "pane.thread.page", "page answer");
  const entries: ThreadEntry[] = [{ k: "you", at: 1000, text: "a" }];
  assert.deepEqual(fr, threadPageFrame("webui-test-1", "w1:p1", 2000, { entries, more: false }));
  assert.deepEqual(f.hubF.agentSessionPathCalls, [["webui-test-1", "w1:p1", "inst-1"]]);
  assert.equal(r.tailCalls.length, 1);
  assert.equal(r.tailCalls[0]!.bytes, THREAD_PAGE_TAIL_BYTES);
  assert.equal(r.tailCalls[0]!.path, "/fake/path.jsonl");
  const all = JSON.stringify(c.frames);
  assert.equal(all.includes("/fake/path.jsonl"), false, "no path in frames");
  assert.equal(f.auditLines.join("\n").includes("thread"), false, "never audited");
});

test("a malformed pane.thread.page frame gets bad_request with the bare fixed ref thread-page", async () => {
  const f = await startFake(fake());
  f.hubF.agentSessionPath = "/fake/path.jsonl";
  const base = { t: "pane.thread.page", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", before: 2000, skip: 1 };
  const badFrames: unknown[] = [
    { ...base, extra: 1 },
    { ...base, skip: 0 },
    { ...base, skip: 257 },
    { ...base, before: -1 },
    { ...base, before: 1.5 },
  ];
  for (const m of badFrames) {
    const c = await wsOpen(f);
    c.send(JSON.stringify(m));
    const fr = await c.waitFor((x) => x.t === "error", "bad_request");
    assert.equal(fr.code, "bad_request", JSON.stringify(m));
    assert.equal(fr.ref, "thread-page", JSON.stringify(m));
  }
});

test("wrong instance -> no_conversation with the thread-page ref; the right instance answers", async () => {
  const r = fake();
  const f = await startFake(r);
  const file = "/fake/path.jsonl";
  // the real hub gates on the instance; the fixture's fake hub returns the canned path, so mimic the gate here
  f.hubF.hub.agentSessionPath = (name: string, pane: string, instance: string) => {
    f.hubF.agentSessionPathCalls.push([name, pane, instance]);
    const t = f.hubF.trees[name];
    return t !== undefined && t.instance === instance && pane in t.panes ? file : undefined;
  };
  const c = await wsOpen(f);
  pageReq(c, { instance: "wrong-inst" });
  const err = await c.waitFor((x) => x.t === "error", "wrong instance error");
  assert.equal(err.code, "no_conversation");
  assert.equal(err.ref, "thread-page:webui-test-1/w1:p1");
  assert.equal(r.tailCalls.length, 0, "the reader was never called");
  pageReq(c, { instance: "inst-1" });
  const fr = await c.waitFor((x) => x.t === "pane.thread.page", "answer");
  assert.equal(fr.before, 2000);
  assert.deepEqual(f.hubF.agentSessionPathCalls, [["webui-test-1", "w1:p1", "wrong-inst"], ["webui-test-1", "w1:p1", "inst-1"]]);
});

test("second page within 1 s -> limit with the thread-page ref, while a normal pane.thread still works independently", async () => {
  const r = fake();
  const f = await startFake(r);
  f.hubF.agentSessionPath = "/fake/path.jsonl";
  const c = await wsOpen(f);
  pageReq(c);
  await c.waitFor((x) => x.t === "pane.thread.page", "first page");
  pageReq(c);
  const err = await c.waitFor((x) => x.t === "error", "limit");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, "thread-page:webui-test-1/w1:p1");
  assert.equal(r.tailCalls.length, 1, "the second page never reached the reader");

  // the two cooldown maps are independent: pane.thread is not blocked by the page cooldown
  const c2 = await wsOpen(f);
  threadReq(c2);
  await c2.waitFor((x) => x.t === "pane.thread", "thread answer");
  const tailCallsBefore = r.tailCalls.length;
  pageReq(c2);
  const err2 = await c2.waitFor((x) => x.t === "error", "page on the same pane from another connection");
  assert.equal(err2.code, "limit");
  assert.equal(err2.ref, "thread-page:webui-test-1/w1:p1");
  assert.equal(r.tailCalls.length, tailCallsBefore, "the server-wide cooldown never reaches the reader");
  f.clock.t += 1001;
  pageReq(c);
  await until(() => c.frames.filter((y) => y.t === "pane.thread.page").length >= 2, "page after the cooldown");
});

test("missing conversation or thread dep -> no_conversation with the thread-page ref", async () => {
  const reader = fake() as unknown as ConversationReader;
  const f1 = await start({ conversation: { reader, root: "/root" } });
  f1.hubF.agentSessionPath = "/fake/path.jsonl";
  const c1 = await wsOpen(f1);
  pageReq(c1);
  const e1 = await c1.waitFor((x) => x.t === "error", "no thread dep");
  assert.equal(e1.code, "no_conversation");
  assert.equal(e1.ref, "thread-page:webui-test-1/w1:p1");
  const f2 = await start();
  f2.hubF.agentSessionPath = "/fake/path.jsonl";
  const c2 = await wsOpen(f2);
  pageReq(c2);
  const e2 = await c2.waitFor((x) => x.t === "error", "no conversation dep");
  assert.equal(e2.code, "no_conversation");
  assert.equal(e2.ref, "thread-page:webui-test-1/w1:p1");
});

test("[lc74] server-wide page cap 1: a second page on another connection while one is held -> limit, released after settle; pane.thread still works; same pane within 1 s from another connection -> limit", async () => {
  const r = fake();
  let releaseTail!: () => void;
  r.tailHold = new Promise<void>((res) => { releaseTail = res; });
  const f = await startFake(r);
  f.hubF.hub.agentSessionPath = (_name: string, pane: string) => `/fake/${pane}.jsonl`;
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  const c = await wsOpen(f);
  pageReq(a, { pane: "w1:p1" });
  await until(() => r.tailCalls.length === 1, "one page read held");
  pageReq(b, { pane: "w1:p2" }); // another connection, another pane: still blocked by the server-wide page cap
  const err = await b.waitFor((x) => x.t === "error", "second page on another connection limited");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, "thread-page:webui-test-1/w1:p2");
  assert.equal(r.tailCalls.length, 1, "the second page never reached the reader");

  // a normal pane.thread is not limited by the page cap while the page is held
  threadReq(c, { pane: "w1:p9" });
  await until(() => r.tailCalls.length === 2, "normal pane.thread accepted while a page is held");
  assert.equal(c.frames.some((x) => x.t === "error"), false, "pane.thread not limited by the page cap");

  releaseTail();
  await a.waitFor((x) => x.t === "pane.thread.page" && x.pane === "w1:p1", "held page answers");
  await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p9", "thread answers");
  await new Promise((res) => setTimeout(res, 30));

  // after it settles the cap is released: a page on a fresh pane answers at once
  pageReq(b, { pane: "w1:p3" });
  await b.waitFor((x) => x.t === "pane.thread.page" && x.pane === "w1:p3", "page allowed after the first settles");

  // the page cooldown is server wide: the same pane within 1 s from another connection -> limit
  const before = r.tailCalls.length;
  pageReq(c, { pane: "w1:p3" });
  const err2 = await c.waitFor((x) => x.t === "error", "same pane cooldown from another connection");
  assert.equal(err2.code, "limit");
  assert.equal(err2.ref, "thread-page:webui-test-1/w1:p3");
  assert.equal(r.tailCalls.length, before, "the cooldown never reached the reader");
  f.clock.t += 1001;
  pageReq(c, { pane: "w1:p3" });
  await c.waitFor((x) => x.t === "pane.thread.page" && x.pane === "w1:p3", "same pane allowed after 1 s");
});

test("the shared thread counter still limits a page when 4 pane.thread reads are held", async () => {
  const r = fake();
  let releaseTail!: () => void;
  r.tailHold = new Promise<void>((res) => { releaseTail = res; });
  const f = await startFake(r);
  f.hubF.hub.agentSessionPath = (_name: string, pane: string) => `/fake/${pane}.jsonl`;
  const conns = await Promise.all([wsOpen(f), wsOpen(f), wsOpen(f), wsOpen(f)]);
  for (let i = 0; i < 4; i++) threadReq(conns[i]!, { pane: `w1:p${i + 1}` });
  await until(() => r.tailCalls.length === 4, "four thread reads held");
  const c5 = await wsOpen(f);
  pageReq(c5, { pane: "w1:p5" });
  const err = await c5.waitFor((x) => x.t === "error", "shared thread counter limit");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, "thread-page:webui-test-1/w1:p5");
  assert.equal(r.tailCalls.length, 4, "no page read while threadReads is full");
  releaseTail();
  await Promise.all(conns.map((c, i) => c.waitFor((x) => x.t === "pane.thread" && x.pane === `w1:p${i + 1}`, "thread settles")));
  await new Promise((res) => setTimeout(res, 30));
  f.clock.t += 1001;
  pageReq(c5, { pane: "w1:p6", before: 1000, skip: 1 });
  await c5.waitFor((x) => x.t === "pane.thread.page" && x.pane === "w1:p6", "page allowed after the thread reads settle");
});

test("the shared historyInFlight slot: two held conversation reads on one connection block the page", async () => {
  const r2 = fake();
  let releaseConv!: () => void;
  r2.convHold = new Promise<void>((res) => { releaseConv = res; });
  const f2 = await startFake(r2);
  f2.hubF.agentSessionPath = "/fake/path.jsonl";
  const c = await wsOpen(f2);
  convReq(c, { pane: "w1:p1" });
  convReq(c, { pane: "w1:p2" });
  await until(() => r2.convCalls.length === 2, "two conversation reads held");
  pageReq(c, { pane: "w1:p3" });
  const err2 = await c.waitFor((x) => x.t === "error" && x.ref?.startsWith("thread-page:"), "history slot limit");
  assert.equal(err2.code, "limit");
  assert.equal(err2.ref, "thread-page:webui-test-1/w1:p3");
  assert.equal(r2.tailCalls.length, 0, "no page read while historyInFlight is full");
  releaseConv();
});

test("a rejecting page resolves to failed with the thread-page ref and still releases its slots", async () => {
  const r = fake();
  const real = createThreadService({ reader: r as unknown as ThreadReader, root: "/root", now: () => 1_000_000 });
  let calls = 0;
  const thread: ThreadService = {
    ...real,
    page: () => {
      calls++;
      return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve({ ok: true as const, entries: [], more: false });
    },
  };
  const f = await startFake(r, thread);
  f.hubF.agentSessionPath = "/fake/path.jsonl";
  const c = await wsOpen(f);
  pageReq(c);
  const err = await c.waitFor((x) => x.t === "error", "failed");
  assert.equal(err.code, "failed");
  assert.equal(err.ref, "thread-page:webui-test-1/w1:p1");
  f.clock.t += 1001;
  pageReq(c);
  await c.waitFor((x) => x.t === "pane.thread.page", "second page answers after the failure released its slot");
});
