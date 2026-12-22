// lc64 F2a-2: ThreadReader.readFrom incremental reader over the guarded conversation reader.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, linkSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createConversationReader, type ReadFromOpts, type ScanState } from "./conversation.ts";

const base = realpathSync(tmpDir("conv-readfrom-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const newDir = (name: string): string => {
  const p = join(root, name);
  mkdirSync(p);
  chmodSync(p, 0o700);
  return p;
};
const reader = () => createConversationReader({ home: base });
const OPTS = { chunk: 4096, lineMax: 8192, budget: Infinity };
const go = async (p: string, state: ScanState | undefined, over: Partial<ReadFromOpts> = {}) => {
  const lines: string[] = [];
  const r = await reader().readFrom(p, root, state, { first: 1024, ...OPTS, onLine: (l) => { lines.push(l); }, ...over });
  return { r, lines };
};
const okOf = <T extends { ok: boolean }>(r: T) => {
  assert.ok(r.ok);
  return r as Extract<T, { ok: true }>;
};

test("first call with first bigger than the file: all lines in order, reset true, pos = file size", async () => {
  const expected = Array.from({ length: 10 }, (_, i) => `line-${i}`);
  const content = expected.join("\n") + "\n";
  const p = newFile("ten.jsonl", content);
  const { r, lines } = await go(p, undefined);
  const ok = okOf(r);
  assert.equal(ok.reset, true);
  assert.deepEqual(lines, expected);
  assert.equal(ok.state.pos, Buffer.byteLength(content));
  assert.equal(ok.state.skipping, false);
  assert.equal(ok.budgetHit, false);
  assert.equal(ok.failed, false);
  assert.equal(ok.skipped, 0);
});

test("first call with first smaller than the file starts mid-file: partial first line dropped, last line delivered", async () => {
  const content = Array.from({ length: 10 }, (_, i) => `000${i}`).join("\n") + "\n"; // 10 x 5 bytes
  const p = newFile("mid.jsonl", content);
  const { r, lines } = await go(p, undefined, { first: 17 });
  const ok = okOf(r);
  assert.equal(ok.reset, true);
  assert.deepEqual(lines, ["0007", "0008", "0009"]);
  assert.equal(lines.at(-1), "0009");
  assert.ok(lines.every((l) => /^\d{4}$/.test(l)), "no partial line delivered");
  assert.equal(ok.state.pos, Buffer.byteLength(content));
});

test("append 2 lines with the previous state delivers ONLY the 2 new lines, reset false", async () => {
  const p = newFile("grow.jsonl", "a\nb\nc\n");
  const first = await go(p, undefined);
  const st = okOf(first.r).state;
  appendFileSync(p, "d\ne\n");
  const second = await go(p, st);
  const ok = okOf(second.r);
  assert.equal(ok.reset, false);
  assert.deepEqual(second.lines, ["d", "e"]);
  assert.equal(ok.state.pos, Buffer.byteLength("a\nb\nc\nd\ne\n"));
});

test("unchanged file (same state): zero lines, reset false, counting seam saw ZERO reads", async () => {
  const p = newFile("same.jsonl", "one\ntwo\n");
  const st = okOf((await go(p, undefined)).r).state;
  let reads = 0;
  const wrapSeam = (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
    read: async (fd: number, buf: Buffer, pos: number, len: number) => { reads++; return s.read(fd, buf, pos, len); },
  });
  const { r, lines } = await go(p, st, { wrapSeam });
  const ok = okOf(r);
  assert.equal(ok.reset, false);
  assert.deepEqual(lines, []);
  assert.equal(reads, 0, "no read at all on an unchanged file (no 1-byte check either)");
  assert.equal(ok.state.pos, st.pos);
});

test("partial last line is withheld and delivered exactly once when terminated", async () => {
  const p = newFile("partial.jsonl", "one\ntwo\n");
  const st = okOf((await go(p, undefined)).r).state;
  appendFileSync(p, '{"a":1');
  const step1 = await go(p, st);
  const ok1 = okOf(step1.r);
  assert.equal(ok1.reset, false);
  assert.deepEqual(step1.lines, [], "unterminated line not delivered");
  assert.equal(ok1.state.pos, st.pos, "pos stays before the partial line");
  appendFileSync(p, "}\n");
  const step2 = await go(p, ok1.state);
  assert.deepEqual(step2.lines, ['{"a":1}']);
  assert.equal(okOf(step2.r).state.pos, Buffer.byteLength('one\ntwo\n{"a":1}\n'));
});

test("the partial-line rule also holds right after a reset", async () => {
  const content = "a\nb\npartial";
  const p = newFile("partial-reset.jsonl", content);
  const first = await go(p, undefined);
  const ok = okOf(first.r);
  assert.equal(ok.reset, true);
  assert.deepEqual(first.lines, ["a", "b"]);
  assert.equal(ok.state.pos, Buffer.byteLength("a\nb\n"));
  appendFileSync(p, "\n");
  const second = await go(p, ok.state);
  assert.deepEqual(second.lines, ["partial"]);
});

test("truncate-and-regrow on the SAME inode resets (byte before pos is not LF); a plain shrink resets too", async () => {
  const p = newFile("regrow.jsonl", "old-line-0\nold-line-1\n"); // 22 bytes
  const st = okOf((await go(p, undefined)).r).state;
  assert.equal(st.pos, 22);
  truncateSync(p, 0);
  const newContent = "NEW-A\nNEW-B\nNEW-C\nNEW-D\nNEW-E\n"; // 30 bytes; byte at 21 is '-' (not LF)
  writeFileSync(p, newContent);
  assert.notEqual(newContent.charCodeAt(21), 0x0a);
  const regrown = await go(p, st, { first: 4096 });
  const ok = okOf(regrown.r);
  assert.equal(ok.reset, true, "same inode regrow detected by the byte before pos");
  assert.deepEqual(regrown.lines, ["NEW-A", "NEW-B", "NEW-C", "NEW-D", "NEW-E"]);
  assert.equal(ok.state.pos, 30);

  const p2 = newFile("shrink.jsonl", "keep1\nkeep2\nkeep3\n"); // 18 bytes
  const st2 = okOf((await go(p2, undefined)).r).state;
  writeFileSync(p2, "short\n"); // 6 bytes < pos
  const shrunk = await go(p2, st2);
  const ok2 = okOf(shrunk.r);
  assert.equal(ok2.reset, true, "size < pos resets");
  assert.deepEqual(shrunk.lines, ["short"]);
});

test("a replaced file (rename over it, new inode) resets", async () => {
  const p = newFile("replace.jsonl", "old1\nold2\n"); // 10 bytes
  const st = okOf((await go(p, undefined)).r).state;
  assert.equal(st.pos, 10);
  const fresh = newFile("fresh.jsonl", "new1\nnew2\nnew3\n"); // 15 bytes, byte at old pos-1 (9) is LF
  assert.equal("new1\nnew2\nnew3\n".charCodeAt(9), 0x0a);
  renameSync(fresh, p);
  const res = await go(p, st, { first: 4096 });
  const ok = okOf(res.r);
  assert.equal(ok.reset, true, "a new inode resets even when the byte before pos is LF");
  assert.deepEqual(res.lines, ["new1", "new2", "new3"]);
});

test("a 3*lineMax line followed by a line: delivered within 3 calls, skipped >= 1, bounded total reads", async () => {
  const lineMax = 8192;
  const chunk = 8192;
  const budget = 4096;
  const content = "x".repeat(3 * lineMax) + "\n" + '{"id":"after"}\n';
  const p = newFile("oversize.jsonl", content);
  const fileSize = Buffer.byteLength(content);
  let bytesRead = 0;
  const wrapSeam = (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
    read: async (fd: number, buf: Buffer, pos: number, len: number) => {
      const r = await s.read(fd, buf, pos, len);
      bytesRead += r.bytes;
      return r;
    },
  });
  const lines: string[] = [];
  let state: ScanState | undefined;
  let skipped = 0;
  let calls = 0;
  let prevPos = 0;
  let prevRead = 0;
  while (calls < 3) {
    calls++;
    const r = await reader().readFrom(p, root, state, { first: fileSize, chunk, lineMax, budget, onLine: (l) => { lines.push(l); }, wrapSeam });
    const ok = okOf(r);
    skipped += ok.skipped;
    state = ok.state;
    if (bytesRead > prevRead) assert.ok(state.pos > prevPos, "pos advances on every call that read bytes");
    prevPos = state.pos;
    prevRead = bytesRead;
    if (lines.includes('{"id":"after"}')) break;
  }
  assert.deepEqual(lines, ['{"id":"after"}'], "the oversized line is never delivered");
  assert.ok(skipped >= 1, "oversized line counted");
  assert.ok(calls <= 3, `calls ${calls}`);
  assert.ok(bytesRead < 2 * fileSize + 3 * chunk, `bytesRead ${bytesRead} < ${2 * fileSize + 3 * chunk}`);
});

test("budget 4096 on a ~100 KiB file: budgetHit true, repeated calls (<=60) deliver every line once in order", async () => {
  const expectedCount = 10000;
  const content = "0123456789\n".repeat(expectedCount);
  const p = newFile("budget.jsonl", content);
  const fileSize = Buffer.byteLength(content);
  let state: ScanState | undefined;
  const all: string[] = [];
  let calls = 0;
  let anyBudgetHit = false;
  while (calls < 60) {
    calls++;
    const got: string[] = [];
    const r = await reader().readFrom(p, root, state, { first: fileSize, chunk: 4096, lineMax: 8192, budget: 4096, onLine: (l) => { got.push(l); } });
    const ok = okOf(r);
    if (calls === 1) {
      assert.equal(ok.budgetHit, true);
      assert.ok(got.length < expectedCount, "first call stops early at the budget");
    }
    if (ok.budgetHit) anyBudgetHit = true;
    all.push(...got);
    state = ok.state;
    if (state.pos === fileSize) break;
  }
  assert.ok(anyBudgetHit);
  assert.ok(calls <= 60, `calls ${calls}`);
  assert.equal(all.length, expectedCount);
  assert.ok(all.every((l) => l === "0123456789"), "all lines exactly once in order");
  assert.equal(state!.pos, fileSize);
});

test("pos comes from the bytes consumed, not st.size (short read via wrapSeam)", async () => {
  const p = newFile("short-read.jsonl", "a\nb\nc\nd\n"); // 8 bytes
  let reads = 0;
  const wrapSeam = (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
    read: async (fd: number, buf: Buffer, pos: number, len: number) => {
      reads++;
      if (reads > 1) return { bytes: 0 };
      return s.read(fd, buf, pos, len);
    },
  });
  const lines: string[] = [];
  const r = await reader().readFrom(p, root, undefined, { first: 1024, chunk: 2, lineMax: 8192, budget: Infinity, onLine: (l) => { lines.push(l); }, wrapSeam });
  const ok = okOf(r);
  assert.deepEqual(lines, ["a"]);
  assert.equal(ok.state.pos, 2, "last consumed line boundary");
  assert.notEqual(ok.state.pos, 8, "not st.size");
  assert.ok(reads >= 2);
});
