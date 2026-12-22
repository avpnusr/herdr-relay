// lc64 R2-B fix 6: thread version salted with THREAD_PARSER_VERSION.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createThreadService } from "./threadservice.ts";
import { THREAD_PARSER_VERSION } from "../shared/teamfeed.ts";
import type { ThreadReader, TailResult } from "./conversation.ts";
import type { ThreadEntry } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 32);
const fakeReader = (key: string): ThreadReader => ({
  async tail(): Promise<TailResult> {
    return { ok: true, lines: [JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: [{ type: "text", text: "hi" }] } })], cut: false, key };
  },
  async readFrom() { return { ok: false }; },
});

test("thread version hashes THREAD_PARSER_VERSION + visible entries + more, stable for the same key", async () => {
  assert.equal(THREAD_PARSER_VERSION, "p3");
  const reader = fakeReader("K1");
  const svc = createThreadService({ reader, root: "/root", now: () => 1_000_000 });
  const r = await svc.get("/fake/x.jsonl");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const kept: ThreadEntry[] = [{ k: "you", at: Date.parse(TS), text: "hi" }];
  assert.equal(r.version, sha(`${THREAD_PARSER_VERSION}|${JSON.stringify(kept)}|false|${JSON.stringify({ used: null, home: null })}`));
  assert.notEqual(r.version, sha("K1"), "not the bare-key hash");
  const svc2 = createThreadService({ reader, root: "/root", now: () => 1_000_000 });
  const r2 = await svc2.get("/fake/x.jsonl");
  assert.equal(r2.ok, true);
  if (r2.ok) assert.equal(r2.version, r.version, "stable for the same key");
});
