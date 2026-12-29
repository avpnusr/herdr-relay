// lc64 F1a: parseThread plain cases (message + intercom_message entries). Pure: strings in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseThread } from "./threadparse.ts";
import { isThreadEntry, THREAD_BUBBLE_MAX, THREAD_ENTRY_MAX } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
const msg = (role: string, content: unknown, o: { ts?: unknown; innerTs?: unknown; omitTs?: boolean } = {}) =>
  JSON.stringify({
    type: "message",
    ...(o.omitTs === true ? {} : { timestamp: o.ts !== undefined ? o.ts : TS }),
    message: { role, content, ...(o.innerTs !== undefined ? { timestamp: o.innerTs } : {}) },
  });
const intercom = (o: { display?: unknown; omitDisplay?: boolean; customType?: string; ts?: unknown; omitTs?: boolean; details?: unknown; fromName?: unknown; id?: unknown; text?: unknown; innerTs?: unknown } = {}) => {
  const details = o.details !== undefined ? o.details : {
    from: { name: o.fromName !== undefined ? o.fromName : "herdr-relay.lead" },
    message: {
      id: o.id !== undefined ? o.id : "m1",
      content: { text: o.text !== undefined ? o.text : "hello" },
      ...(o.innerTs !== undefined ? { timestamp: o.innerTs } : {}),
    },
  };
  return JSON.stringify({
    type: "custom_message",
    ...(o.omitTs === true ? {} : { timestamp: o.ts !== undefined ? o.ts : TS }),
    customType: o.customType ?? "intercom_message",
    ...(o.omitDisplay === true ? {} : { display: o.display !== undefined ? o.display : true }),
    details,
  });
};

test("user string content -> you", () => {
  const out = parseThread([msg("user", "hello")]);
  assert.deepEqual(out, [{ k: "you", at: AT, text: "hello" }]);
  assert.ok(out.every(isThreadEntry));
});

test("user blocks: only text blocks, joined with newline", () => {
  const out = parseThread([msg("user", [{ type: "text", text: "a" }, { type: "thinking", thinking: "no" }, { type: "text", text: "b" }])]);
  assert.deepEqual(out, [{ k: "you", at: AT, text: "a\nb" }]);
});

test("assistant with thinking + text -> only the text; thinking-only skipped; toolCall-only yields its tool entry", () => {
  const out = parseThread([
    msg("assistant", [{ type: "thinking", thinking: "secret" }, { type: "text", text: "answer" }]),
    msg("assistant", [{ type: "thinking", thinking: "only thoughts" }]),
    msg("assistant", [{ type: "toolCall", name: "bash", arguments: {} }]),
  ]);
  assert.deepEqual(out, [
    { k: "assistant", at: AT, text: "answer" },
    { k: "tool", at: AT, name: "bash" },
  ]);
  assert.deepEqual(parseThread([msg("assistant", [])]), []);
});

test("a toolResult message line gives no entry", () => {
  assert.deepEqual(parseThread([msg("toolResult", [{ type: "text", text: "tool output" }])]), []);
});

test("intercom custom_message with display:true -> msg-in with from/id/text/at", () => {
  const out = parseThread([intercom({ fromName: "herdr-relay.backend", id: "m-42", text: "done" })]);
  assert.deepEqual(out, [{ k: "msg-in", at: AT, id: "m-42", from: "herdr-relay.backend", text: "done" }]);
  assert.ok(out.every(isThreadEntry));
});

test("intercom display false, string 'true' or missing -> skipped; other customType skipped", () => {
  const lines = [
    intercom({ display: false }),
    intercom({ display: "true" }),
    intercom({ omitDisplay: true }),
    intercom({ customType: "other" }),
  ];
  assert.deepEqual(parseThread(lines), []);
});

test("bad from.name (space or 65 chars) -> from unknown; bad id (space or 65 chars) -> skipped", () => {
  const out = parseThread([
    intercom({ fromName: "bad name" }),
    intercom({ fromName: "a".repeat(65), text: "second" }),
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.k === "msg-in" && out[0]!.from, "unknown");
  assert.equal(out[1]!.k === "msg-in" && out[1]!.from, "unknown");
  assert.deepEqual(parseThread([intercom({ id: "bad id" })]), []);
  assert.deepEqual(parseThread([intercom({ id: "a".repeat(65) })]), []);
});

test("missing outer timestamp -> skipped; epoch-ms string accepted", () => {
  assert.deepEqual(parseThread([msg("user", "no timestamp", { omitTs: true })]), []);
  assert.deepEqual(parseThread([intercom({ omitTs: true })]), []);
  const out = parseThread([msg("user", "epoch", { ts: "1765950000000" })]);
  assert.deepEqual(out, [{ k: "you", at: 1765950000000, text: "epoch" }]);
});

test("outer timestamp is used even when details.message.timestamp differs", () => {
  const out = parseThread([intercom({ ts: TS, innerTs: "2020-01-01T00:00:00.000Z" })]);
  assert.deepEqual(out, [{ k: "msg-in", at: AT, id: "m1", from: "herdr-relay.lead", text: "hello" }]);
});

test("[lc74] you/assistant text exactly THREAD_BUBBLE_MAX has no truncated key; one more keeps the START, truncated true", () => {
  const exact = "x".repeat(THREAD_BUBBLE_MAX);
  const out1 = parseThread([msg("user", exact)]);
  assert.equal(out1.length, 1);
  assert.equal(out1[0]!.k === "you" && out1[0]!.text, exact);
  assert.equal(Object.hasOwn(out1[0]!, "truncated"), false);
  const start = "START-MARK";
  const end = "END-MARK";
  const long = start + "a".repeat(THREAD_BUBBLE_MAX + 1 - start.length - end.length) + end;
  assert.equal(long.length, THREAD_BUBBLE_MAX + 1);
  const out2 = parseThread([msg("assistant", long)]);
  const e = out2[0]!;
  assert.equal(e.k, "assistant");
  assert.equal(e.k === "assistant" && e.text.length, THREAD_BUBBLE_MAX);
  assert.ok(e.k === "assistant" && e.text.startsWith(start), "START kept");
  assert.ok(e.k === "assistant" && !e.text.includes(end), "END cut");
  assert.equal(e.k === "assistant" && e.truncated, true);
});

test("[lc74] intercom msg-in still cuts at THREAD_ENTRY_MAX (4000), not THREAD_BUBBLE_MAX", () => {
  const exact = "x".repeat(THREAD_ENTRY_MAX);
  const out1 = parseThread([intercom({ text: exact })]);
  assert.equal(out1.length, 1);
  assert.equal(out1[0]!.k === "msg-in" && out1[0]!.text, exact);
  assert.equal(Object.hasOwn(out1[0]!, "truncated"), false);
  const long = "START" + "a".repeat(THREAD_ENTRY_MAX - 4) + "END";
  const out2 = parseThread([intercom({ text: long })]);
  const e = out2[0]!;
  assert.equal(e.k, "msg-in");
  if (e.k !== "msg-in") return;
  assert.equal(e.truncated, true);
  assert.equal(e.text.length, THREAD_ENTRY_MAX);
  assert.ok(e.text.startsWith("START"));
  assert.equal(e.text.includes("END"), false);
  assert.ok(isThreadEntry(e));
});

test("order preserved across mixed lines; every output passes isThreadEntry", () => {
  const lines = [
    msg("user", "one"),
    "garbage",
    intercom({ text: "two" }),
    msg("assistant", [{ type: "text", text: "three" }]),
    msg("toolResult", [{ type: "text", text: "skip" }]),
  ];
  const out = parseThread(lines);
  assert.deepEqual(out.map((e) => e.k), ["you", "msg-in", "assistant"]);
  assert.deepEqual(out.map((e) => ("text" in e ? e.text : "")), ["one", "two", "three"]);
  assert.ok(out.every(isThreadEntry));
});

test("[lc89-s1] an error reply with no text gets an assistant row marked error and never carries errorMessage", () => {
  const line = JSON.stringify({
    type: "message", timestamp: TS,
    message: { role: "assistant", stopReason: "error", content: [], errorMessage: "SECRET sk-12345" },
  });
  const out = parseThread([line]);
  assert.deepEqual(out, [{ k: "assistant", at: AT, text: "", error: true }]);
  assert.ok(out.every(isThreadEntry));
  assert.equal(JSON.stringify(out).includes("SECRET"), false);
  assert.equal(JSON.stringify(out).includes("sk-12345"), false);
});

test("[lc89-s1] an error reply with text is still marked error; normal replies have no error key", () => {
  const err = JSON.stringify({
    type: "message", timestamp: TS,
    message: { role: "assistant", stopReason: "error", content: [{ type: "text", text: "partial answer" }], errorMessage: "SECRET" },
  });
  const out = parseThread([err]);
  assert.deepEqual(out, [{ k: "assistant", at: AT, text: "partial answer", error: true }]);
  assert.ok(out.every(isThreadEntry));
  assert.equal(JSON.stringify(out).includes("SECRET"), false);
  const normal = JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] } });
  const okOut = parseThread([normal]);
  assert.deepEqual(okOut, [{ k: "assistant", at: AT, text: "ok" }]);
  assert.equal("error" in okOut[0]!, false);
  assert.deepEqual(parseThread([JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", stopReason: "error", content: [] } })]), [{ k: "assistant", at: AT, text: "", error: true }], "empty content with error still gets a row");
  assert.deepEqual(parseThread([JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", stopReason: "error", content: [{ type: "toolCall", name: "read", arguments: { path: "/a" } }] } })]), [
    { k: "assistant", at: AT, text: "", error: true },
    { k: "tool", at: AT, name: "read", gist: "/a" },
  ]);
});

// [lc130-f4] the errorMessage texts pi 1.12.0 really wrote (measured against a fake server on 127.0.0.1), and the one word each becomes
const failedWith = (errorMessage: unknown) => JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", stopReason: "error", content: [], errorMessage } });
test("[lc130-f4] a failed reply carries one fixed word from pi's error, and nothing of the error text", () => {
  const cases: [string, string | undefined][] = [
    ["Connection error.: connect ECONNREFUSED 127.0.0.1:21047", "offline"],
    ["Connection error.: getaddrinfo ENOTFOUND no-such-host.invalid", "offline"],
    ["Connection error.", "offline"],
    ["terminated: other side closed (UND_ERR_SOCKET)", "offline"],
    ['401: {"message":"Incorrect API key provided: sk-SEN****.","type":"invalid_request_error","code":"invalid_api_key"}', "login"],
    ['resp API error (401): {"message":"Incorrect API key provided: sk-SEN****.","code":"invalid_api_key"}', "login"],
    ['401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', "login"],
    ['403: {"message":"You do not have access to this resource","type":"permission_error","code":null}', "login"],
    ["OAuth refresh failed for anthropic", "login"],
    ['404: {"message":"The model `o404` does not exist or you do not have access to it.","type":"invalid_request_error","code":"model_not_found"}', "model_missing"],
    ["404 \"model 'olm404' not found\"", "model_missing"],
    ['404 {"type":"error","error":{"type":"not_found_error","message":"model: a404"}}', "model_missing"],
    ['402: {"message":"Insufficient credits. Add more using https://openrouter.ai/credits","type":"insufficient_quota","code":402}', "no_credit"],
    ['429: {"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota"}', "no_credit"],
    ['400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}', "no_credit"],
    ['429: {"message":"Quota exceeded for quota metric \'Generate Content API requests per minute\' and limit \'10\' per minute","type":"rate_limit_exceeded"}', "rate_limited"],
    ['429: {"message":"You exceeded your current quota. Please retry in 30s.","type":"rate_limit_exceeded"}', "rate_limited"],
    ['429: {"message":"Rate limit reached for requests per minute.","type":"requests","code":"rate_limit_exceeded"}', "rate_limited"],
    ['429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed the rate limit for your organization"}}', "rate_limited"],
    ['500: {"message":"The server had an error while processing your request.","type":"server_error","code":null}', undefined],
    ['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', undefined],
    ["400 this model does not support tools", undefined], // the test calls have this word; a reply in the room does not
    ["something odd", undefined],
  ];
  for (const [message, want] of cases) {
    const out = parseThread([failedWith(message)]);
    assert.deepEqual(out, [{ k: "assistant", at: AT, text: "", error: true, ...(want !== undefined ? { why: want } : {}) }], message);
  }
});
test("[lc130-f4] a hostile errorMessage or a reply that did not fail gets no word; only the start of a long text is read", () => {
  for (const bad of [undefined, null, 7, ["Connection error."], { message: "Connection error." }, " ".repeat(5000) + "Connection error."]) {
    assert.deepEqual(parseThread([failedWith(bad)]), [{ k: "assistant", at: AT, text: "", error: true }]);
  }
  const fine = JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }], errorMessage: "Connection error." } });
  assert.deepEqual(parseThread([fine]), [{ k: "assistant", at: AT, text: "ok" }]);
});
