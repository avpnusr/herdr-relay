// lc64 F2c: pane.thread ws case end to end with the REAL guarded reader + thread service.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { start, wsOpen, type Client } from "./http-fixture.ts";
import { createConversationReader } from "./conversation.ts";
import { createThreadService } from "./threadservice.ts";
import { threadFrame, THREAD_ANSWER_MAX, THREAD_BUBBLE_MAX, THREAD_PARSER_VERSION, type ThreadEntry } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("thread-ws-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
const msg = (role: string, text: string) =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role, content: [{ type: "text", text }] } });
const userLine = (text: string) => msg("user", text);
const assistantLine = (text: string) => msg("assistant", text);
const toolResultLine = (text: string) => msg("toolResult", text);
const newFile = (name: string, lines: string[]): string => {
  const p = join(root, name);
  writeFileSync(p, lines.join("\n") + "\n");
  chmodSync(p, 0o600);
  return p;
};
const startThread = async () => {
  const reader = createConversationReader({ home: base });
  const thread = createThreadService({ reader, root, now: Date.now });
  return start({ conversation: { reader, root, thread } });
};
const threadReq = (c: Client, over: Record<string, unknown> = {}): void =>
  c.send({ t: "pane.thread", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", ...over });
const versionOf = (entries: ThreadEntry[], more = false, used?: { provider: string; model: string }, home?: { provider: string; model: string; at: number }, switches?: Array<{ at: number; provider: string; model: string; direction?: "fallback" | "home" }>, switchesPartial = false): string => {
  const marker = { used: used ?? null, home: home ?? null, ...(switches !== undefined ? { switches } : {}), ...(switchesPartial ? { switchesPartial: true } : {}) };
  return createHash("sha256").update(`${THREAD_PARSER_VERSION}|${JSON.stringify(entries)}|${more}|${JSON.stringify(marker)}`).digest("hex").slice(0, 32);
};

test("ok answer: entries in order, more false, exact threadFrame shape, nothing audited", async () => {
  const file = newFile("ok.jsonl", [userLine("hello"), assistantLine("world")]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "answer");
  const entries: ThreadEntry[] = [{ k: "you", at: AT, text: "hello" }, { k: "assistant", at: AT, text: "world" }];
  assert.deepEqual(fr, threadFrame("webui-test-1", "w1:p1", { entries, more: false, version: versionOf(entries) }));
  assert.equal("same" in fr, false);
  assert.equal(f.auditLines.join("\n").includes("thread"), false, "never audited");
});

test("same version after > 1.1 s -> same:true frame with no entries; stale version -> full frame", async () => {
  const file = newFile("same.jsonl", [userLine("hello"), assistantLine("world")]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "first answer");
  await new Promise((r) => setTimeout(r, 1100));
  f.clock.t += 1100;
  threadReq(c, { version: fr.version });
  const same = await c.waitFor((x) => x.t === "pane.thread" && x.same === true, "same frame");
  assert.deepEqual(same, threadFrame("webui-test-1", "w1:p1", { same: true, version: fr.version }));
  assert.equal("entries" in same, false);
  assert.equal("more" in same, false);
  threadReq(c, { pane: "w1:p2", version: "deadbeef" });
  const stale = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p2", "stale full frame");
  assert.equal("same" in stale, false);
  assert.deepEqual(stale.entries, fr.entries);
});

test("a 3 MB toolResult line AFTER a user+assistant pair: the pair is still in the answer", async () => {
  const file = newFile("tool3.jsonl", [userLine("pair-u"), assistantLine("pair-a"), toolResultLine("x".repeat(3 * 1024 * 1024))]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.thread", "answer");
  assert.deepEqual(fr.entries, [{ k: "you", at: AT, text: "pair-u" }, { k: "assistant", at: AT, text: "pair-a" }]);
  assert.equal(fr.more, false);
});

test("more than 4 MiB of toolResult lines after the pair: the pair is gone and more is true", async () => {
  const big = Array.from({ length: 5 }, () => toolResultLine("y".repeat(900_000)));
  const file = newFile("tool5.jsonl", [userLine("pair-u"), assistantLine("pair-a"), ...big]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.thread", "answer");
  assert.deepEqual(fr.entries, []);
  assert.equal(fr.more, true);
  assert.equal(JSON.stringify(fr).includes("pair-u"), false);
});

test("large assistant text: parse cap marks truncated and frame JSON stays within the answer cap", async () => {
  // single assistant text over THREAD_BUBBLE_MAX within the tail: truncated:true, small frame
  const fileA = newFile("big-a.jsonl", [userLine("q"), assistantLine("A".repeat(THREAD_BUBBLE_MAX + 1))]);
  const fA = await startThread();
  fA.hubF.agentSessionPath = fileA;
  const cA = await wsOpen(fA);
  threadReq(cA);
  const frA = await cA.waitFor((x) => x.t === "pane.thread", "answer");
  const last = frA.entries.at(-1);
  assert.equal(last.k, "assistant");
  assert.equal(last.truncated, true);
  assert.equal(last.text.length, THREAD_BUBBLE_MAX);
  assert.ok(Buffer.byteLength(JSON.stringify(frA)) <= THREAD_ANSWER_MAX + 1024);

  // a 5 MB single assistant line is bigger than the 4 MiB tail: the frame is bounded and cut
  const fileB = newFile("big-b.jsonl", [assistantLine("B".repeat(5 * 1024 * 1024))]);
  const fB = await startThread();
  fB.hubF.agentSessionPath = fileB;
  const cB = await wsOpen(fB);
  threadReq(cB);
  const frB = await cB.waitFor((x) => x.t === "pane.thread", "answer");
  assert.ok(Buffer.byteLength(JSON.stringify(frB)) <= THREAD_ANSWER_MAX + 1024, "frame bounded <= 192 KiB + overhead");
  assert.equal(frB.more, true);
  assert.deepEqual(frB.entries, [], "a line larger than the 4 MiB tail cannot be delivered");
});

test("cooldown: second request inside 1 s on one connection gets error limit with the thread ref", async () => {
  const file = newFile("cooldown.jsonl", [userLine("x")]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  await c.waitFor((x) => x.t === "pane.thread", "first answer");
  threadReq(c);
  const err = await c.waitFor((x) => x.t === "error", "limit error");
  assert.equal(err.code, "limit");
  assert.equal(err.ref, "thread:webui-test-1/w1:p1");
});

test("undefined agentSessionPath -> no_conversation with the thread ref, no path or errno in any frame", async () => {
  const f = await startThread();
  f.hubF.agentSessionPath = undefined;
  const c = await wsOpen(f);
  threadReq(c);
  const err = await c.waitFor((x) => x.t === "error", "no_conversation error");
  assert.equal(err.code, "no_conversation");
  assert.equal(err.ref, "thread:webui-test-1/w1:p1");
  const all = JSON.stringify(c.frames);
  assert.equal(all.includes(base), false, "no temp dir in frames");
  assert.equal(all.includes("ENOENT") || all.includes("EACCES"), false, "no errno reason in frames");
});

test("no conversation.thread dep (or no conversation dep) -> no_conversation with the thread ref", async () => {
  const reader = createConversationReader({ home: base });
  const f = await start({ conversation: { reader, root } });
  f.hubF.agentSessionPath = "/x.jsonl";
  const c = await wsOpen(f);
  threadReq(c);
  const err = await c.waitFor((x) => x.t === "error", "no thread dep");
  assert.equal(err.code, "no_conversation");
  assert.equal(err.ref, "thread:webui-test-1/w1:p1");
  const f2 = await start();
  f2.hubF.agentSessionPath = "/x.jsonl";
  const c2 = await wsOpen(f2);
  threadReq(c2);
  const err2 = await c2.waitFor((x) => x.t === "error", "no conversation dep");
  assert.equal(err2.code, "no_conversation");
  assert.equal(err2.ref, "thread:webui-test-1/w1:p1");
});

test("a malformed pane.thread frame gets bad_request with the bare fixed ref thread", async () => {
  const f = await startThread();
  const c = await wsOpen(f);
  c.send(JSON.stringify({ t: "pane.thread" }));
  const fr = await c.waitFor((x) => x.t === "error", "bad request");
  assert.equal(fr.code, "bad_request");
  assert.equal(fr.ref, "thread");
});

test("[lc74] full answer carries used/home key by key; cached hit and same answer too; a marker change changes the version", async () => {
  const aTS = "2026-12-19T10:00:00.000Z";
  const at = Date.parse(aTS);
  const user = JSON.stringify({ type: "message", timestamp: aTS, message: { role: "user", content: [{ type: "text", text: "hi" }] } });
  const asst = JSON.stringify({ type: "message", timestamp: aTS, message: { role: "assistant", provider: "claude-bridge", model: "claude-sonnet-5-5", content: [{ type: "text", text: "hello" }] } });
  const home = JSON.stringify({ type: "custom", timestamp: aTS, customType: "quota-guard-home", data: { provider: "radius", modelId: "glm-5.3-flash" } });
  const file = newFile("markers.jsonl", [user, asst, home]);
  const f = await startThread();
  f.hubF.agentSessionPath = file;
  const c = await wsOpen(f);
  threadReq(c);
  const fr = await c.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "answer");
  const entries: ThreadEntry[] = [{ k: "you", at, text: "hi" }, { k: "assistant", at, text: "hello" }];
  const used = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
  const homeObj = { provider: "radius", model: "glm-5.3-flash", at };
  const switches = [{ at, provider: "radius", model: "glm-5.3-flash", direction: "fallback" as const }];
  assert.deepEqual(fr, threadFrame("webui-test-1", "w1:p1", { entries, more: false, version: versionOf(entries, false, used, homeObj, switches), used, home: homeObj, switches }));
  // a second connection inside the 1 s cache: the cache-hit path also carries the markers
  const d = await wsOpen(f);
  threadReq(d);
  const hit = await d.waitFor((x) => x.t === "pane.thread" && x.pane === "w1:p1", "cached answer");
  assert.deepEqual(hit, fr);
  // same answer with the version: no used/home keys
  f.clock.t += 1100;
  threadReq(c, { version: fr.version });
  const same = await c.waitFor((x) => x.t === "pane.thread" && x.same === true, "same frame");
  assert.deepEqual(same, threadFrame("webui-test-1", "w1:p1", { same: true, version: fr.version }));
  assert.equal("used" in same, false);
  assert.equal("home" in same, false);
});
