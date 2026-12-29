// Self-test for the fake local OpenAI-compatible server (tests/e2e/fakeserver.ts): loopback only, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeServer } from "./fakeserver.ts";

const SENTINEL = "sk-SENTINEL-lc130-fakeserver";

test("fakeserver: models, auth, chat, tool call, streaming, errors, offline/restart and a key-free request log", async () => {
  const srv = await startFakeServer({ models: ["local-a", "llama-3.1:8b"], reply: "hello from local", key: SENTINEL });
  try {
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);

    const noKey = await fetch(`${srv.url}/models`);
    assert.equal(noKey.status, 401, "a configured key is required");
    assert.equal((await noKey.json()).error.message, "invalid api key");

    const models = await fetch(`${srv.url}/models`, { headers: { Authorization: `Bearer ${SENTINEL}` } });
    assert.equal(models.status, 200);
    const listed = await models.json();
    assert.deepEqual(listed.data.map((m: { id: string }) => m.id), ["local-a", "llama-3.1:8b"]);

    const chatBody = { model: "local-a", messages: [{ role: "user", content: "hi" }] };
    const chat = await fetch(`${srv.url}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SENTINEL}`, "Content-Type": "application/json" },
      body: JSON.stringify(chatBody),
    });
    assert.equal(chat.status, 200);
    const answer = await chat.json();
    assert.equal(answer.choices[0].message.content, "hello from local");
    assert.equal(answer.choices[0].finish_reason, "stop");

    const tools = [{ type: "function", function: { name: "relay_check", parameters: { type: "object" } } }];
    const toolCall = await fetch(`${srv.url}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SENTINEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "local-a", messages: [{ role: "user", content: "use your tool" }], tools }),
    });
    const toolAnswer = await toolCall.json();
    assert.equal(toolAnswer.choices[0].finish_reason, "tool_calls");
    assert.equal(toolAnswer.choices[0].message.tool_calls[0].function.name, "relay_check");

    const afterTool = await fetch(`${srv.url}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SENTINEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "local-a", messages: [{ role: "user", content: "use your tool" }, { role: "tool", content: "ok" }], tools }),
    });
    const toolReply = await afterTool.json();
    assert.equal(toolReply.choices[0].message.content, "hello from local", "after a tool result the next call answers in text");

    const streamed = await fetch(`${srv.url}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SENTINEL}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "local-a", stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(streamed.status, 200);
    assert.match(streamed.headers.get("content-type") ?? "", /text\/event-stream/);
    const sse = await streamed.text();
    assert.match(sse, /"content":"hello from local"/);
    assert.match(sse, /data: \[DONE\]/);

    srv.configure({ status: 500 });
    const broken = await fetch(`${srv.url}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SENTINEL}`, "Content-Type": "application/json" },
      body: JSON.stringify(chatBody),
    });
    assert.equal(broken.status, 500);
    srv.configure({ status: undefined });

    const seen = srv.requests();
    assert.equal(seen.length, 7);
    assert.equal(seen[0].authorized, false);
    assert.equal(seen[1].authorized, true);
    assert.equal(seen[2].model, "local-a");
    assert.equal(seen[3].toolResult, false);
    assert.equal(seen[4].toolResult, true);
    assert.equal(seen[5].stream, true);
    assert.equal(seen[6].authorized, true);
    assert.equal(JSON.stringify(seen).includes(SENTINEL), false, "the request log never stores the key or header value");
    assert.equal(seen[0].path, "/v1/models");

    const beforeStop = srv.url;
    await srv.stop();
    await assert.rejects(() => fetch(`${srv.url}/models`, { headers: { Authorization: `Bearer ${SENTINEL}` }, signal: AbortSignal.timeout(1000) }));
    await srv.start();
    assert.equal(srv.url, beforeStop, "restart keeps the same loopback URL");
    const back = await fetch(`${srv.url}/models`, { headers: { Authorization: `Bearer ${SENTINEL}` } });
    assert.equal(back.status, 200);
  } finally {
    await srv.close();
  }
});
