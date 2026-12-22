// lc65 A2a: the generic scan core's window/trim still applies to the feed scanner instance.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";

const base = realpathSync(tmpDir("scancore-"));
const root = join(base, "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const sentLine = (id: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to: "herdr-relay.backend", message: { text: "x" } } });

test("feed scanner drops entries older than 24 h at scan time (windowMs), keeping the fresh ones", async () => {
  const p = join(root, "window.jsonl");
  writeFileSync(p, sentLine("OLD", NOW - 25 * 3600_000) + "\n" + sentLine("NEW", NOW - 1000) + "\n");
  chmodSync(p, 0o600);
  const scanner = createFeedScanner({ reader: createConversationReader({ home: base }), root });
  const r = await scanner.scan("s1", [{ pane: "w1:p1", path: p }], new Set(["w1:p1"]), NOW);
  assert.equal(r.files.length, 1);
  assert.deepEqual(r.files[0]!.entries.map((e) => (e.k === "msg-out" ? e.id : "")), ["NEW"]);
  assert.ok(r.files[0]!.entries.every((e) => e.at >= NOW - 24 * 3600_000));
});
