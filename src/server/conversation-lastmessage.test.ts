// lastMessage reader tests [lc61]: real temp directories only, never the real ~/.pi.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader, LAST_TAIL_BYTES } from "./conversation.ts";

const base = realpathSync(tmpDir("lastmsg-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const userLine = (text: string): string => JSON.stringify({ type: "message", message: { role: "user", content: text } });
const assistantEntry = (text: string, o?: { ts?: string; stopReason?: string }): string =>
  JSON.stringify({
    type: "message",
    ...(o?.ts !== undefined ? { timestamp: o.ts } : {}),
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      ...(o?.stopReason !== undefined ? { stopReason: o.stopReason } : {}),
    },
  });
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const noPath = (r: unknown, p: string): void => {
  const j = JSON.stringify(r);
  assert.ok(!j.includes(p), `the result must not contain the path: ${j}`);
  assert.ok(!j.includes("jsonl"), `the result must not carry a path fragment: ${j}`);
};

test("a normal file returns the last assistant text, at, truncated false and exactly the result keys", async () => {
  const ts = "2026-12-18T10:00:00.000Z";
  const p = newFile("a.jsonl", `${userLine("question")}\n${assistantEntry("the answer", { ts })}\n`);
  const r = await createConversationReader({ home: base }).lastMessage(p, root);
  assert.deepEqual(r, { ok: true, text: "the answer", at: Date.parse(ts), truncated: false });
  assert.deepEqual(Object.keys(r).sort(), ["at", "ok", "text", "truncated"]);
  noPath(r, p);
});

test("a file larger than 1 MiB answers from the tail", async () => {
  const ts = "2026-12-18T10:00:00.000Z";
  const filler = userLine("OLD-FILLER " + "f".repeat(1000));
  const content = `${(filler + "\n").repeat(1200)}${userLine("final question")}\n${assistantEntry("FRESH-END", { ts })}\n`;
  assert.ok(Buffer.byteLength(content) > LAST_TAIL_BYTES, "fixture must exceed 1 MiB");
  const p = newFile("big.jsonl", content);
  const r = await createConversationReader({ home: base }).lastMessage(p, root);
  assert.deepEqual(r, { ok: true, text: "FRESH-END", at: Date.parse(ts), truncated: false });
  noPath(r, p);
});

test("a last line larger than 1 MiB gives { ok: false }", async () => {
  const huge = JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "z".repeat(LAST_TAIL_BYTES + 100) }] } });
  const p = newFile("hugeline.jsonl", `${huge}\n`);
  const r = await createConversationReader({ home: base }).lastMessage(p, root);
  assert.deepEqual(r, { ok: false });
  noPath(r, p);
});

test("a file with no spoken text (user only) gives { ok: false }", async () => {
  const p = newFile("user-only.jsonl", `${userLine("nothing said")}\n`);
  const r = await createConversationReader({ home: base }).lastMessage(p, root);
  assert.deepEqual(r, { ok: false });
  noPath(r, p);
});

test("a turn that ended in an error without text gives { ok: false }", async () => {
  const content = `${userLine("question")}\n${assistantEntry("let me check", { ts: "2026-12-18T10:00:00.000Z" })}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [], stopReason: "error" } })}\n`;
  const p = newFile("error.jsonl", content);
  const r = await createConversationReader({ home: base }).lastMessage(p, root);
  assert.deepEqual(r, { ok: false });
  noPath(r, p);
});

test("a second call after the file grew returns the NEW text (no cache)", async () => {
  const p = newFile("grow.jsonl", `${userLine("q1")}\n${assistantEntry("first")}\n`);
  const reader = createConversationReader({ home: base });
  const r1 = await reader.lastMessage(p, root);
  assert.deepEqual(r1, { ok: true, text: "first", truncated: false });
  appendFileSync(p, `${userLine("q2")}\n${assistantEntry("second")}\n`);
  const r2 = await reader.lastMessage(p, root);
  assert.deepEqual(r2, { ok: true, text: "second", truncated: false });
  noPath(r1, p);
  noPath(r2, p);
});

test("the JSON of every result does not contain the path", async () => {
  const p = newFile("leak-secretname.jsonl", `${userLine("q")}\n${assistantEntry("secret answer")}\n`);
  const reader = createConversationReader({ home: base });
  const ok = await reader.lastMessage(p, root);
  assert.equal(ok.ok, true);
  noPath(ok, p);
  const missing = await reader.lastMessage(join(root, "missing-secretname.jsonl"), root);
  assert.deepEqual(missing, { ok: false });
  assert.ok(!JSON.stringify(missing).includes("secretname"), "no path fragment in the failure");
});
