// lc64-g1 step 1: stable cap of scanned files at SCAN_FILES_MAX (no thrash/reset above 32).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner, type ScanFile } from "./feedscan.ts";
import { SCAN_FILES_MAX } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("feedscan-g1-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const sentLine = (id: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to: "herdr-relay.backend", message: { text: "m" } } });
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};

test("40 claimed files: capped stably to 32 in natural pane order; scans 2 and 3 read 0 bytes", async () => {
  let reads = 0;
  const scanner = createFeedScanner({
    reader: createConversationReader({ home: base }), root,
    wrapSeam: (s) => ({
      read: async (...a: Parameters<typeof s.read>) => { reads++; return s.read(...a); },
    }),
  });
  const panes = Array.from({ length: 40 }, (_, i) => `w1:p${i + 1}`);
  const files: ScanFile[] = panes.map((pane, i) => ({
    pane, path: newFile(`f-${i + 1}.jsonl`, sentLine(`S${i + 1}`, NOW - 1000) + "\n"),
  }));
  const live = new Set(panes);
  const r1 = await scanner.scan("s1", files, live, NOW);
  assert.equal(r1.budgetHit, false);
  assert.equal(r1.files.length, SCAN_FILES_MAX, "only the capped 32 files are scanned");
  assert.equal(reads > 0, true, "first scan read bytes");
  const seen = new Set(r1.files.map((f) => f.pane));
  for (let i = 1; i <= SCAN_FILES_MAX; i++) assert.equal(seen.has(`w1:p${i}`), true, `natural order keeps w1:p${i}`);
  assert.equal(seen.has("w1:p33"), false);
  assert.equal(seen.has("w1:p40"), false);
  assert.equal(seen.has("w1:p2") && seen.has("w1:p10"), true, "natural order not lexical (w1:p2 < w1:p10)");
  assert.deepEqual(scanner.stats(), { sessions: 1, files: SCAN_FILES_MAX });

  const reads1 = reads;
  const r2 = await scanner.scan("s1", files, live, NOW);
  assert.equal(reads, reads1, "scan 2 read 0 bytes for unchanged files");
  assert.equal(r2.files.length, SCAN_FILES_MAX);
  const r3 = await scanner.scan("s1", files, live, NOW);
  assert.equal(reads, reads1, "scan 3 read 0 bytes for unchanged files");
  assert.equal(r3.files.length, SCAN_FILES_MAX);
  assert.equal(scanner.stats().files, SCAN_FILES_MAX);
});
