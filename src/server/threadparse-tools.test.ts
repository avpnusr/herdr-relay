// lc64 F1b: assistant toolCall entries and intercom_sent msg-out markers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseThread } from "./threadparse.ts";
import { isThreadEntry } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
const msg = (content: unknown, role = "assistant", ts: unknown = TS) =>
  JSON.stringify({ type: "message", timestamp: ts, message: { role, content } });
const toolCall = (name: string, args: unknown) => ({ type: "toolCall", name, arguments: args });
const sent = (o: { messageId?: unknown; to?: unknown; text?: unknown; innerTs?: unknown; rawData?: string } = {}) => {
  if (o.rawData !== undefined) {
    return `{"type":"custom","timestamp":"${TS}","customType":"intercom_sent","data":${o.rawData}}`;
  }
  return JSON.stringify({
    type: "custom",
    timestamp: TS,
    customType: "intercom_sent",
    data: {
      messageId: o.messageId !== undefined ? o.messageId : "m-9",
      to: o.to !== undefined ? o.to : "herdr-relay.backend",
      message: { text: o.text !== undefined ? o.text : "done" },
      ...(o.innerTs !== undefined ? { timestamp: o.innerTs } : {}),
    },
  });
};

test("assistant text + 2 toolCalls: text entry first, then tools in block order, all with the outer at", () => {
  const out = parseThread([msg([
    { type: "text", text: "answer" },
    toolCall("read", { path: "/a.ts" }),
    toolCall("bash", { command: "ls -la" }),
  ])]);
  assert.deepEqual(out, [
    { k: "assistant", at: AT, text: "answer" },
    { k: "tool", at: AT, name: "read", gist: "/a.ts" },
    { k: "tool", at: AT, name: "bash", gist: "ls -la" },
  ]);
  assert.ok(out.every(isThreadEntry));
});

test("toolCall-only assistant yields only its tool entries; empty/thinking preceding does not add text", () => {
  const out = parseThread([
    msg([{ type: "thinking", thinking: "hmm" }, toolCall("read", { path: "/a.ts" })]),
    msg([toolCall("write", { path: "/b.ts", content: "SECRET" })]),
  ]);
  assert.deepEqual(out, [
    { k: "tool", at: AT, name: "read", gist: "/a.ts" },
    { k: "tool", at: AT, name: "write", gist: "/b.ts" },
  ]);
  assert.equal(JSON.stringify(out).includes("SECRET"), false);
  assert.ok(out.every(isThreadEntry));
});

test("300 toolCall blocks: at most the first 256 are examined", () => {
  const blocks = Array.from({ length: 300 }, (_, i) => toolCall("read", { path: `/p${i}` }));
  const out = parseThread([msg(blocks)]);
  assert.equal(out.length, 256);
  assert.equal(out[255]!.k === "tool" && out[255]!.gist, "/p255");
  assert.equal(out.some((e) => e.k === "tool" && e.gist === "/p256"), false);
  assert.ok(out.every(isThreadEntry));
});

test("an intercom toolCall yields no tool entry", () => {
  assert.deepEqual(parseThread([msg([toolCall("intercom", { to: "x" })])]), []);
});

test("valid intercom_sent -> msg-out from the OUTER timestamp and data fields", () => {
  const out = parseThread([sent({ innerTs: "2020-01-01T00:00:00.000Z" })]);
  assert.deepEqual(out, [{ k: "msg-out", at: AT, id: "m-9", to: "herdr-relay.backend", text: "done" }]);
  assert.ok(out.every(isThreadEntry));
});

test("intercom_sent refusals: bad id skipped, bad to -> unknown, empty text skipped", () => {
  assert.deepEqual(parseThread([sent({ messageId: "bad id" })]), []);
  assert.deepEqual(parseThread([sent({ messageId: "a".repeat(65) })]), []);
  const badTo = parseThread([sent({ to: "bad name" })]);
  assert.equal(badTo.length, 1);
  assert.equal(badTo[0]!.k === "msg-out" && badTo[0]!.to, "unknown");
  assert.deepEqual(parseThread([sent({ text: "" })]), []);
  assert.deepEqual(parseThread([sent({ text: "   " })]), []);
});

test("intercom_sent text over 4000: truncated, START kept", () => {
  const start = "START-MARK";
  const end = "END-MARK";
  const text = start + "a".repeat(4001 - start.length - end.length) + end;
  const out = parseThread([sent({ text })]);
  const e = out[0]!;
  assert.equal(e.k, "msg-out");
  if (e.k !== "msg-out") return;
  assert.equal(e.truncated, true);
  assert.equal(e.text.length, 4000);
  assert.ok(e.text.startsWith(start));
  assert.equal(e.text.includes(end), false);
  assert.ok(isThreadEntry(e));
});

test("intercom_sent data with an own __proto__ -> no prototype read", () => {
  const line = sent({ rawData: '{"__proto__":{"messageId":"EVIL","to":"EVIL","message":{"text":"EVIL"}},"messageId":"m1","to":"herdr-relay.backend","message":{"text":"good"}}' });
  const out = parseThread([line]);
  assert.equal(out.length, 1);
  const e = out[0]!;
  assert.equal(e.k, "msg-out");
  if (e.k !== "msg-out") return;
  assert.equal(e.id, "m1");
  assert.equal(e.to, "herdr-relay.backend");
  assert.equal(e.text, "good");
  assert.equal(JSON.stringify(e).includes("EVIL"), false);
  const onlyProto = sent({ rawData: '{"__proto__":{"messageId":"m1","to":"herdr-relay.backend","message":{"text":"x"}}}' });
  assert.deepEqual(parseThread([onlyProto]), [], "no own fields -> skipped");
});

test("a toolResult line is still never parsed (JSON.parse is not called)", () => {
  const toolLine = msg([toolCall("read", { path: "/x" })], "toolResult");
  assert.ok(toolLine.includes('"role":"toolResult"'));
  const real = JSON.parse;
  let count = 0;
  JSON.parse = ((...a: unknown[]) => {
    count++;
    return (real as (...x: unknown[]) => unknown)(...a);
  }) as typeof JSON.parse;
  try {
    assert.deepEqual(parseThread([toolLine]), []);
    assert.equal(count, 0);
  } finally {
    JSON.parse = real;
  }
});
