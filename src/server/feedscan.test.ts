// lc64 F3b1: feedscan incremental reads and per-path state (real reader, tmp fixtures).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner, type ScanFile } from "./feedscan.ts";
import type { ThreadEntry } from "../shared/teamfeed.ts";
import type { ReadFromOpts } from "./conversation.ts";

const base = realpathSync(tmpDir("feedscan-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const P1 = "w1:p1", P2 = "w1:p2";
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });
const filler = (text: string, at: number): string =>
  JSON.stringify({ type: "message", timestamp: String(at), message: { role: "toolResult", content: [{ type: "text", text }] } });
const outEntry = (id: string, to: string, text: string, at: number) => ({ k: "msg-out", id, to, text, at });
const live = (...panes: string[]): Set<string> => new Set(panes);
const ids = (entries: ThreadEntry[]): string[] => entries.map((e) => (e.k === "msg-in" || e.k === "msg-out" ? e.id : ""));
const makeScanner = (over: Partial<{ wrapSeam: ReadFromOpts["wrapSeam"]; budget: number; first: number; chunk: number }> = {}) =>
  createFeedScanner({ reader: createConversationReader({ home: base }), root, ...over });
const counter = () => {
  const c = {
    reads: 0, positions: [] as number[],
    seam: (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
      read: async (fd: number, buf: Buffer, pos: number, len: number) => {
        c.reads++;
        c.positions.push(pos);
        return s.read(fd, buf, pos, len);
      },
    }),
  };
  return c;
};

test("first scan finds a message followed by ~20 MiB of filler lines (default first)", async () => {
  const fillerLine = filler("x".repeat(100 * 1024), NOW);
  const content = sentLine("S1", "herdr-relay.backend", "hello", NOW - 1000) + "\n" + (fillerLine + "\n").repeat(210);
  assert.ok(Buffer.byteLength(content) > 20 * 1024 * 1024);
  const path = newFile("big.jsonl", content);
  const s = makeScanner();
  const r = await s.scan("s1", [{ pane: P1, path }], live(P1), NOW);
  assert.equal(r.budgetHit, false);
  assert.equal(r.files.length, 1);
  assert.equal(r.files[0]!.pane, P1);
  assert.match(r.files[0]!.fileKey, /^\d+:\d+$/);
  assert.deepEqual(r.files[0]!.entries, [outEntry("S1", "herdr-relay.backend", "hello", NOW - 1000)]);
  assert.equal(JSON.stringify(r).includes(path), false, "no path in output");
});

test("small first: message outside the first-read window is not found; a newer one inside is", async () => {
  const oldLine = sentLine("OLD", "herdr-relay.backend", "old", NOW - 10_000);
  const newLine = sentLine("NEW", "herdr-relay.backend", "new", NOW - 5_000);
  const fillerBlock = (filler("y".repeat(100 * 1024), NOW) + "\n").repeat(20); // ~2 MiB
  const path = newFile("window.jsonl", oldLine + "\n" + fillerBlock + newLine + "\n");
  const s = makeScanner({ first: 1024 * 1024 });
  const r = await s.scan("s1", [{ pane: P1, path }], live(P1), NOW);
  assert.deepEqual(r.files[0]!.entries, [outEntry("NEW", "herdr-relay.backend", "new", NOW - 5_000)]);
});

test("a message arriving after the first scan is found by the next scan however large the filler after it", async () => {
  const path = newFile("arrive.jsonl", sentLine("M1", "herdr-relay.backend", "one", NOW - 2000) + "\n");
  const s = makeScanner();
  const files: ScanFile[] = [{ pane: P1, path }];
  const r1 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(ids(r1.files[0]!.entries), ["M1"]);
  const block = (filler("z".repeat(100 * 1024), NOW) + "\n").repeat(50); // ~5 MiB
  appendFileSync(path, sentLine("M2", "herdr-relay.backend", "two", NOW - 500) + "\n" + block);
  const r2 = await s.scan("s1", files, live(P1), NOW);
  assert.equal(r2.budgetHit, false);
  assert.deepEqual(r2.files[0]!.entries, [
    outEntry("M1", "herdr-relay.backend", "one", NOW - 2000),
    outEntry("M2", "herdr-relay.backend", "two", NOW - 500),
  ]);
});

test("an append of one message costs ONE bounded read, never from offset 0", async () => {
  const path = newFile("bounded.jsonl", sentLine("B1", "herdr-relay.backend", "first", NOW - 2000) + "\n");
  const c = counter();
  const s = makeScanner({ chunk: 1024, wrapSeam: c.seam });
  const files: ScanFile[] = [{ pane: P1, path }];
  await s.scan("s1", files, live(P1), NOW);
  const oldSize = Buffer.byteLength(sentLine("B1", "herdr-relay.backend", "first", NOW - 2000) + "\n");
  const before = c.reads;
  c.positions.length = 0;
  const appended = sentLine("B2", "herdr-relay.backend", "second", NOW - 1000) + "\n";
  appendFileSync(path, appended);
  const r = await s.scan("s1", files, live(P1), NOW);
  const delta = c.reads - before;
  assert.ok(delta >= 1 && delta <= Math.ceil(Buffer.byteLength(appended) / 1024) + 1, `reads delta ${delta}`);
  assert.ok(c.positions.every((p) => p >= oldSize && p > 0), "never reads from offset 0");
  assert.deepEqual(ids(r.files[0]!.entries), ["B1", "B2"]);
});

test("unchanged files cost no read call", async () => {
  const path = newFile("same.jsonl", sentLine("U1", "herdr-relay.backend", "same", NOW - 1000) + "\n");
  const c = counter();
  const s = makeScanner({ wrapSeam: c.seam });
  const files: ScanFile[] = [{ pane: P1, path }];
  const r1 = await s.scan("s1", files, live(P1), NOW);
  const reads = c.reads;
  const r2 = await s.scan("s1", files, live(P1), NOW);
  assert.equal(c.reads, reads, "no read call on an unchanged file");
  assert.deepEqual(r2.files[0]!.entries, r1.files[0]!.entries);
});

test("truncate/regrow same inode and replacement by a new inode both reset (old entries gone, no duplicates)", async () => {
  const oldLine = sentLine("T1", "herdr-relay.backend", "old", NOW - 3000);
  const path = newFile("reset.jsonl", oldLine + "\n" + filler("q".repeat(2000), NOW) + "\n");
  const s = makeScanner();
  const files: ScanFile[] = [{ pane: P1, path }];
  assert.deepEqual(ids((await s.scan("s1", files, live(P1), NOW)).files[0]!.entries), ["T1"]);

  const regrown = sentLine("T2", "herdr-relay.backend", "regrown", NOW - 2000) + "\n" + filler("r".repeat(4000), NOW) + "\n";
  truncateSync(path, 0);
  writeFileSync(path, regrown);
  const r2 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(r2.files[0]!.entries, [outEntry("T2", "herdr-relay.backend", "regrown", NOW - 2000)]);

  const fresh = join(root, "fresh-replace.jsonl");
  writeFileSync(fresh, sentLine("T3", "herdr-relay.backend", "new inode", NOW - 1000) + "\n");
  chmodSync(fresh, 0o600);
  renameSync(fresh, path);
  const r3 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(r3.files[0]!.entries, [outEntry("T3", "herdr-relay.backend", "new inode", NOW - 1000)]);
});

test("partial last line is withheld until its LF arrives, then delivered once", async () => {
  const m1 = sentLine("W1", "herdr-relay.backend", "one", NOW - 2000);
  const m2 = sentLine("W2", "herdr-relay.backend", "two", NOW - 1000);
  const path = newFile("partial.jsonl", m1 + "\n" + m2); // no trailing newline on m2
  const s = makeScanner();
  const files: ScanFile[] = [{ pane: P1, path }];
  assert.deepEqual(ids((await s.scan("s1", files, live(P1), NOW)).files[0]!.entries), ["W1"]);
  appendFileSync(path, "\n");
  const r = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(ids(r.files[0]!.entries), ["W1", "W2"]);
  const again = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(ids(again.files[0]!.entries), ["W1", "W2"], "delivered once");
});

test("two panes claiming the SAME path: one read pass, two outputs with the same fileKey/entries", async () => {
  const path = newFile("shared.jsonl", sentLine("D1", "herdr-relay.backend", "dup", NOW - 1000) + "\n");
  const single = counter();
  const s1 = makeScanner({ wrapSeam: single.seam });
  await s1.scan("s1", [{ pane: P1, path }], live(P1), NOW);
  const double = counter();
  const s2 = makeScanner({ wrapSeam: double.seam });
  const r = await s2.scan("s1", [{ pane: P1, path }, { pane: P2, path }], live(P1, P2), NOW);
  assert.equal(double.reads, single.reads, "same read count as the single-pane scan");
  assert.equal(r.files.length, 2);
  assert.deepEqual(r.files.map((f) => f.pane), [P1, P2]);
  assert.equal(r.files[0]!.fileKey, r.files[1]!.fileKey);
  assert.deepEqual(r.files[0]!.entries, r.files[1]!.entries);
});

test("dropped claim keeps entries (retired fileKey) while the pane is live; gone when the pane leaves or entries age out", async () => {
  const a = newFile("A.jsonl", sentLine("A1", "herdr-relay.backend", "a", NOW - 1000) + "\n");
  const b = newFile("B.jsonl", sentLine("B1", "herdr-relay.backend", "b", NOW - 500) + "\n");
  const s = makeScanner();
  await s.scan("s1", [{ pane: P1, path: a }], live(P1), NOW);
  const r2 = await s.scan("s1", [{ pane: P1, path: b }], live(P1), NOW);
  const retired = r2.files.find((f) => f.fileKey.startsWith("retired:"))!;
  assert.ok(retired, "retired rec emitted");
  assert.equal(retired.pane, P1);
  assert.match(retired.fileKey, /^retired:\d+:\d+$/);
  assert.deepEqual(retired.entries, [outEntry("A1", "herdr-relay.backend", "a", NOW - 1000)]);
  const gone = await s.scan("s1", [], new Set<string>(), NOW);
  assert.deepEqual(gone.files, [], "livePanes loses the pane -> retired recs deleted");

  const s2 = makeScanner();
  await s2.scan("s1", [{ pane: P1, path: a }], live(P1), NOW);
  const expired = await s2.scan("s1", [], live(P1), NOW + 25 * 3600_000);
  assert.deepEqual(expired.files, [], "entries older than 24 h prune the rec away");
});

test("[w8869-b3] a repeated model_change across two reads does not turn a confirmed model back into set", async () => {
  const B = "glm-5.3";
  const mc = (at: number) => JSON.stringify({ type: "model_change", timestamp: new Date(at).toISOString(), provider: "radius", modelId: B });
  const reply = JSON.stringify({ type: "message", timestamp: new Date(NOW - 2000).toISOString(), message: { role: "assistant", provider: "radius", model: B, content: [{ type: "text", text: "ok" }] } });
  const path = newFile("repeat-mc.jsonl", mc(NOW - 3000) + "\n" + reply + "\n");
  const s = makeScanner();
  const files: ScanFile[] = [{ pane: P1, path }];
  const r1 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(r1.files[0]!.marks?.used, { provider: "radius", model: B }, "the reply settles the model");
  appendFileSync(path, mc(NOW - 1000) + "\n");
  const r2 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(r2.files[0]!.marks?.used, { provider: "radius", model: B }, "the repeated change keeps it confirmed");
  assert.equal(r2.files[0]!.marks?.changeAt, NOW - 1000, "changeAt is still updated");
});
