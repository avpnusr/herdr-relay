// pane.lastmessage ws tests [lc61]: through the real fixture; temp sessions dir only, never ~/.pi.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, until, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader, type ConversationReader, type ConversationResult, type LastMessageResult } from "./conversation.ts";

const base = realpathSync(tmpDir("lastmsg-ws-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const userLine = (text: string): string => JSON.stringify({ type: "message", message: { role: "user", content: text } });
const assistantLine = (text: string, ts?: string): string =>
  JSON.stringify({
    type: "message",
    ...(ts !== undefined ? { timestamp: ts } : {}),
    message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
  });
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};

const fakeReader = (): ConversationReader & {
  calls: Array<{ path: string; root: string }>;
  convCalls: Array<{ path: string; root: string }>;
  hold?: Promise<void>;
  convHold?: Promise<void>;
  result: LastMessageResult;
  convResult: ConversationResult;
} => {
  const r = {
    calls: [] as Array<{ path: string; root: string }>,
    convCalls: [] as Array<{ path: string; root: string }>,
    hold: undefined as Promise<void> | undefined,
    convHold: undefined as Promise<void> | undefined,
    result: { ok: true, text: "last text", at: 1700000000000, truncated: false } as LastMessageResult,
    convResult: { ok: true, text: "conv text", truncated: false, version: "a".repeat(32), cached: false } as ConversationResult,
    read(path: string, rootDir: string): Promise<ConversationResult> {
      r.convCalls.push({ path, root: rootDir });
      const hold = r.convHold;
      const result = r.convResult;
      return (hold ? hold.then(() => result) : Promise.resolve(result)) as Promise<ConversationResult>;
    },
    lastMessage(path: string, rootDir: string): Promise<LastMessageResult> {
      r.calls.push({ path, root: rootDir });
      const hold = r.hold;
      const result = r.result;
      return (hold ? hold.then(() => result) : Promise.resolve(result)) as Promise<LastMessageResult>;
    },
  };
  return r;
};

const lastReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });
const convReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });

test("pane.lastmessage: real reader answer shape, 4000-char cap and no path in the frame", async () => {
  const ts = "2026-12-18T10:00:00.000Z";
  const file = newFile("s1.jsonl", `${userLine("hello")}\n${assistantLine("the answer", ts)}\n`);
  const huge = "HEAD-MARK" + "a".repeat(19983) + "END-MARK";
  assert.equal(huge.length, 20000);
  const file2 = newFile("s2.jsonl", `${userLine("hello again")}\n${assistantLine(huge)}\n`);
  const f = await start({ conversation: { reader: createConversationReader({ home: base }), root } });
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  lastReq(c, { pane: "w1:p1" });
  const fr = await c.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p1", "first answer");
  assert.deepEqual(fr, { t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1", text: "the answer", at: Date.parse(ts), truncated: false });
  assert.deepEqual(Object.keys(fr).sort(), ["at", "pane", "session", "t", "text", "truncated"]);
  assert.ok(!JSON.stringify(fr).includes(file), "no file path in the frame");
  assert.ok(!JSON.stringify(fr).includes("jsonl"), "no path fragment in the frame");

  f.hubF.agentSessionPath = file2;
  lastReq(c, { pane: "w1:p2" });
  const fr2 = await c.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p2", "capped answer");
  assert.equal(fr2.text.length, 4000);
  assert.ok(fr2.text.endsWith("END-MARK"));
  assert.equal(fr2.truncated, true);
  assert.equal("at" in fr2, false);
  assert.ok(!JSON.stringify(fr2).includes(file2), "no file path in the capped frame");
  assert.ok(!JSON.stringify(fr2).includes("jsonl"), "no path fragment in the capped frame");
});

test("pane.lastmessage: 1 s cooldown per session+pane; the clock frees it and another pane is not blocked", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  const countOf = (pane: string): number => c.frames.filter((x) => x.t === "pane.lastmessage" && x.pane === pane).length;
  lastReq(c, { pane: "w1:p1" });
  await c.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p1", "first read");
  lastReq(c, { pane: "w1:p1" });
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "lastmessage:webui-test-1/w1:p1", "same pane inside 1 s -> limit");
  lastReq(c, { pane: "w1:p2" });
  await c.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p2", "another pane is not blocked");
  f.clock.t += 1000;
  lastReq(c, { pane: "w1:p1" });
  await until(() => countOf("w1:p1") === 2, "the same pane is answered after 1 s");
});

test("pane.lastmessage: missing/user-only files give no_conversation; a rejected read gives failed and frees the slots", async () => {
  const f = await start({ conversation: { reader: createConversationReader({ home: base }), root } });
  f.hubF.agentSessionPath = join(root, "missing.jsonl");
  const c = await wsOpen(f);
  lastReq(c, { pane: "w1:p1" });
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "lastmessage:webui-test-1/w1:p1", "missing file -> no_conversation");
  const userOnly = newFile("user-only.jsonl", `${userLine("only the user")}\n`);
  f.hubF.agentSessionPath = userOnly;
  lastReq(c, { pane: "w1:p2" });
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "lastmessage:webui-test-1/w1:p2", "user-only -> no_conversation");

  const fm = fakeReader();
  let rejected = false;
  const baseLast = fm.lastMessage.bind(fm);
  fm.lastMessage = (path: string, rootDir: string): Promise<LastMessageResult> => {
    if (!rejected) {
      rejected = true;
      fm.calls.push({ path, root: rootDir });
      return Promise.reject(new Error("boom"));
    }
    return baseLast(path, rootDir);
  };
  const f2 = await start({ conversation: { reader: fm, root: "/tmp/fixture-root" } });
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c1 = await wsOpen(f2);
  lastReq(c1, { pane: "w1:p1" });
  await c1.waitFor((x) => x.t === "error" && x.code === "failed" && x.ref === "lastmessage:webui-test-1/w1:p1", "rejected read -> failed");
  let release!: () => void;
  fm.hold = new Promise<void>((r) => (release = r));
  const c2 = await wsOpen(f2);
  lastReq(c1, { pane: "w1:p2" });
  lastReq(c1, { pane: "w1:p3" });
  lastReq(c2, { pane: "w1:p4" });
  lastReq(c2, { pane: "w1:p5" });
  await until(() => fm.calls.length === 5, "four held reads accepted after the rejected one (slots released)");
  release();
  await c1.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p3", "first connection settles");
  await c2.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p5", "second connection settles");
});

test("pane.lastmessage: no conversation dep or undefined agentSessionPath is no_conversation and the reader is NOT called", async () => {
  const reader = fakeReader();
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = undefined;
  const c = await wsOpen(f);
  lastReq(c);
  await c.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "lastmessage:webui-test-1/w1:p1", "no path -> no_conversation");
  assert.equal(reader.calls.length, 0);
  assert.equal(f.hubF.agentSessionPathCalls.length, 1, "the dep gate passed, then the path lookup ran");
  const f2 = await start();
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c2 = await wsOpen(f2);
  lastReq(c2);
  await c2.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "lastmessage:webui-test-1/w1:p1", "no dep -> no_conversation");
  assert.equal(f2.hubF.agentSessionPathCalls.length, 0, "the dep gate refuses before the path lookup");
});

test("pane.lastmessage: own server-wide cap 4, released on {ok:false} and after settle", async () => {
  const reader = fakeReader();
  reader.result = { ok: false };
  const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c0 = await wsOpen(f);
  lastReq(c0, { pane: "w1:p1" });
  await c0.waitFor((x) => x.t === "error" && x.code === "no_conversation" && x.ref === "lastmessage:webui-test-1/w1:p1", "refused read settles");
  assert.equal(reader.calls.length, 1);
  reader.result = { ok: true, text: "last text", truncated: false };
  let release!: () => void;
  reader.hold = new Promise<void>((r) => (release = r));
  const b = await wsOpen(f);
  const c2 = await wsOpen(f);
  lastReq(b, { pane: "w1:p2" });
  lastReq(b, { pane: "w1:p3" });
  lastReq(c2, { pane: "w1:p4" });
  lastReq(c2, { pane: "w1:p5" });
  await until(() => reader.calls.length === 5, "four held reads accepted after a refused one (its slot was released)");
  const c3 = await wsOpen(f);
  lastReq(c3, { pane: "w1:p6" });
  await c3.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "lastmessage:webui-test-1/w1:p6", "own server-wide cap 4");
  assert.equal(reader.calls.length, 5, "the fifth never reached the reader");
  release();
  await b.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p2", "first settles");
  await b.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p3", "second settles");
  await c2.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p4", "third settles");
  await c2.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p5", "fourth settles");
  lastReq(c3, { pane: "w1:p7" });
  const fr = await c3.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p7", "counter is free again");
  assert.equal(fr.text, "last text");
  assert.equal(reader.calls.length, 6);
});

test("pane.lastmessage and pane.conversation counters are independent", async () => {
  // two conversation reads held -> a lastmessage ask is still accepted (other connection: per-connection cap)
  {
    const reader = fakeReader();
    const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
    f.hubF.agentSessionPath = "/x.jsonl";
    let release!: () => void;
    reader.convHold = new Promise<void>((r) => (release = r));
    const c = await wsOpen(f);
    const c2 = await wsOpen(f);
    convReq(c, { pane: "w1:p1" });
    convReq(c, { pane: "w1:p2" });
    await until(() => reader.convCalls.length === 2, "two conversation reads held");
    lastReq(c2, { pane: "w1:p3" });
    const fr = await c2.waitFor((x) => x.t === "pane.lastmessage" && x.pane === "w1:p3", "lastmessage accepted while conversation cap is full");
    assert.equal(fr.text, "last text");
    release();
  }
  // two lastmessage reads held -> a conversation ask is still accepted
  {
    const reader = fakeReader();
    const f = await start({ conversation: { reader, root: "/tmp/fixture-root" } });
    f.hubF.agentSessionPath = "/x.jsonl";
    let release!: () => void;
    reader.hold = new Promise<void>((r) => (release = r));
    const c = await wsOpen(f);
    const c2 = await wsOpen(f);
    lastReq(c, { pane: "w1:p1" });
    lastReq(c, { pane: "w1:p2" });
    await until(() => reader.calls.length === 2, "two lastmessage reads held");
    convReq(c2, { pane: "w1:p3" });
    const fr = await c2.waitFor((x) => x.t === "pane.conversation" && x.pane === "w1:p3", "conversation accepted while lastmessage reads are held");
    assert.equal(fr.text, "conv text");
    release();
  }
});

test("pane.lastmessage: a malformed frame gets bad_request with the bare lastmessage ref", async () => {
  const f = await start({ conversation: { reader: fakeReader(), root: "/tmp/fixture-root" } });
  const c = await wsOpen(f);
  c.send(JSON.stringify({ t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1" })); // missing instance
  const fr = await c.waitFor((x) => x.t === "error" && x.ref === "lastmessage", "malformed ref");
  assert.equal(fr.code, "bad_request");
  c.send(JSON.stringify({ t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", version: "abc" })); // extra key
  await c.waitFor(
    (x) => x.t === "error" && x.ref === "lastmessage" && c.frames.filter((y) => y.t === "error" && y.ref === "lastmessage").length >= 2,
    "extra key refused",
  );
});
