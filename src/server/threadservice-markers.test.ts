// lc74-t7: the thread service carries used/home and the version hash includes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createThreadService } from "./threadservice.ts";
import { THREAD_PARSER_VERSION, type ThreadEntry, type ThreadHome, type ThreadUsed } from "../shared/teamfeed.ts";
import type { ThreadReader, TailResult } from "./conversation.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 32);
const versionOf = (entries: ThreadEntry[], more: boolean, used: ThreadUsed | undefined, home: ThreadHome | undefined): string =>
  sha(`${THREAD_PARSER_VERSION}|${JSON.stringify(entries)}|${more}|${JSON.stringify({ used: used ?? null, home: home ?? null })}`);

const userLine = JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: [{ type: "text", text: "hi" }] } });
const assistantLine = (provider = "claude-bridge", model = "claude-sonnet-5-5") =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", provider, model, content: [{ type: "text", text: "hello" }] } });
const homeLine = (data: unknown) => JSON.stringify({ type: "custom", timestamp: TS, customType: "quota-guard-home", data });

const readerOf = (lines: string[]): ThreadReader => ({
  async tail(): Promise<TailResult> { return { ok: true, lines, cut: false, key: "K1" }; },
  async readFrom() { return { ok: false }; },
});
const entries: ThreadEntry[] = [
  { k: "you", at: AT, text: "hi" },
  { k: "assistant", at: AT, text: "hello" },
];

test("[lc74] get returns used/home and hashes them into the version", async () => {
  assert.equal(THREAD_PARSER_VERSION, "p3");
  const used = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
  const home = { provider: "radius", model: "glm-5.3-flash", at: AT };
  const svc = createThreadService({ reader: readerOf([userLine, assistantLine(), homeLine({ provider: "radius", modelId: "glm-5.3-flash" })]), root: "/r", now: () => 1_000 });
  const r = await svc.get("/f.jsonl");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual([r.used, r.home], [used, home]);
  assert.deepEqual(r.entries, entries);
  assert.equal(r.version, versionOf(entries, false, used, home));
  assert.equal(svc.peek("/f.jsonl")?.used?.model, used.model, "cached result carries used");
  assert.equal(svc.peek("/f.jsonl")?.home?.model, home.model, "cached result carries home");
});

test("[lc74] absent markers are absent keys, not undefined/null values", async () => {
  const svc = createThreadService({ reader: readerOf([userLine]), root: "/r", now: () => 1_000 });
  const r = await svc.get("/f.jsonl");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal("used" in r, false);
  assert.equal("home" in r, false);
  assert.equal(r.version, versionOf(entries.slice(0, 1), false, undefined, undefined));
});

test("[lc74] same entries with a changed marker have a different version (same cannot hide it)", async () => {
  const now = { t: 1_000 };
  const svc = createThreadService({ reader: readerOf([userLine, assistantLine(), homeLine({ provider: "radius", modelId: "glm-5.3-flash" })]), root: "/r", now: () => now.t });
  const a = await svc.get("/f.jsonl");
  assert.equal(a.ok, true);
  if (!a.ok) return;
  // after the 1 s cache: home cleared, entries unchanged
  now.t += 2_000;
  const cleared = createThreadService({ reader: readerOf([userLine, assistantLine(), homeLine({ provider: "radius", modelId: "glm-5.3-flash" }), homeLine({ cleared: true })]), root: "/r", now: () => now.t });
  const b = await cleared.get("/f.jsonl");
  assert.equal(b.ok, true);
  if (!b.ok) return;
  assert.equal("home" in b, false);
  assert.notEqual(b.version, a.version, "clearing home changes the version");
  const other = createThreadService({ reader: readerOf([userLine, assistantLine("radius", "glm-5.3-flash"), homeLine({ provider: "radius", modelId: "glm-5.3-flash" })]), root: "/r", now: () => now.t });
  const c = await other.get("/f.jsonl");
  assert.equal(c.ok, true);
  if (!c.ok) return;
  assert.equal(c.used?.provider, "radius");
  assert.notEqual(c.version, a.version, "changing the used model changes the version");
});

test("[lc74] page answers stay entries+more (no used/home) and never hash markers", async () => {
  const svc = createThreadService({ reader: readerOf([userLine, assistantLine(), homeLine({ provider: "radius", modelId: "glm-5.3-flash" })]), root: "/r", now: () => 1_000 });
  const p = await svc.page("/f.jsonl", AT, 1);
  assert.equal(p.ok, true);
  if (!p.ok) return;
  assert.deepEqual(Object.keys(p).sort(), ["entries", "more", "ok"]);
  assert.deepEqual(p.entries, entries.slice(0, 1));
});
