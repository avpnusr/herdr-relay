// The shared hardened walk (lc54 B1): parameterised extraction of the usagetoday walk rules.
// Real temp dirs, real symlinks, fake seams only where the brief names them; never the real home.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { readNewLines, piMessageHead, realReadSeams, walkJsonl, type ReadSeams } from "./pisessionread.ts";
import { join } from "node:path";

const REAL_PATH = process.env.PATH ?? "/usr/bin:/bin";
const makeRoot = (): string => {
  const root = tmpDir("pi-walk-");
  return root;
};
const clean = (root: string): void => { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); };
const put = (root: string, rel: string, content = "{}\n"): string => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, content);
  return p;
};
const MYUID = typeof process.getuid === "function" ? process.getuid() : -1;

const opts = (root: string, o: Partial<{ maxFileDepth: number; minMtimeMs: number; filesMax: number; entriesMax: number }> = {}) => ({
  root, maxFileDepth: o.maxFileDepth ?? 5, minMtimeMs: o.minMtimeMs ?? 0, filesMax: o.filesMax ?? 300, entriesMax: o.entriesMax ?? 20_000,
});

test("depth 2: root/a/x.jsonl found, root/a/run-1/y.jsonl not; found with maxFileDepth 3; non-jsonl ignored", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    put(root, "a/run-1/y.jsonl");
    put(root, "a/readme.md");
    const r2 = await walkJsonl(realReadSeams(), opts(root, { maxFileDepth: 2 }));
    assert.deepEqual(r2.files.map((f) => f.path), [join(root, "a/x.jsonl")]);
    assert.equal(r2.partial, false);
    const r3 = await walkJsonl(realReadSeams(), opts(root, { maxFileDepth: 3 }));
    assert.deepEqual([...r3.files.map((f) => f.path)].sort(), [join(root, "a/run-1/y.jsonl"), join(root, "a/x.jsonl")]);
  } finally { clean(root); }
});

test("[lc105] walk depth 8 finds deep files and skips pi transcripts without partial", async () => {
  const root = makeRoot();
  try {
    put(root, "a/b/c/d/e/f/g/deep.jsonl");
    put(root, "a/subagent-artifacts/abc_transcript.jsonl");
    put(root, "subagent-artifacts/one_transcript.jsonl");
    put(root, "a/not-a-transcript.jsonl");
    put(root, "a/other_transcript.jsonl");
    const r = await walkJsonl(realReadSeams(), opts(root, { maxFileDepth: 8 }));
    assert.deepEqual([...r.files.map((f) => f.path)].sort(), [join(root, "a/b/c/d/e/f/g/deep.jsonl"), join(root, "a/not-a-transcript.jsonl"), join(root, "a/other_transcript.jsonl")].sort());
    assert.equal(r.partial, false);
  } finally { clean(root); }
});

test("symlinks (file and dir) are never followed, never listed", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    const outside = makeRoot();
    try {
      put(outside, "secret.jsonl", "topsecret\n");
      mkdirSync(join(root, "a/run-1"));
      symlinkSync(join(outside, "secret.jsonl"), join(root, "a/linked.jsonl")); // a symlinked FILE
      symlinkSync(outside, join(root, "a/linkeddir")); // a symlinked DIR (points outside, but even inside ones count)
      const r = await walkJsonl(realReadSeams(), opts(root, { maxFileDepth: 3 }));
      assert.deepEqual(r.files.map((f) => f.path), [join(root, "a/x.jsonl")], "the link is not a candidate and not traversed");
      assert.equal(r.partial, false);
    } finally { clean(outside); }
  } finally { clean(root); }
});

test("old mtime is ignored (utimesSync), a fresh one passes", async () => {
  const root = makeRoot();
  try {
    const old = put(root, "a/old.jsonl");
    const fresh = put(root, "a/fresh.jsonl");
    const now = Date.now();
    utimesSync(old, new Date(now - 90 * 86_400_000), new Date(now - 90 * 86_400_000)); // Dates: numbers are SECONDS
    const r = await walkJsonl(realReadSeams(), opts(root, { minMtimeMs: now - 31 * 86_400_000 }));
    assert.deepEqual(r.files.map((f) => f.path), [fresh]);
  } finally { clean(root); }
});

test("a foreign uid is ignored (fake uid seam), our own passes", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    const real = realReadSeams();
    const foreign: ReadSeams = { ...real, uid: () => (MYUID === 0 ? 1 : MYUID + 1) };
    const rf = await walkJsonl(foreign, opts(root));
    assert.deepEqual(rf.files, [], "foreign uid: nothing is a candidate");
    const ours = await walkJsonl(real, opts(root));
    assert.equal(ours.files.length, 1, "positive control: the real uid finds it");
  } finally { clean(root); }
});

test("a real path outside the real root is skipped (fake realpath), inside passes", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    const outside = makeRoot();
    try {
      put(outside, "b/y.jsonl");
      const real = realReadSeams();
      const lying: ReadSeams = { ...real, realpath: async (p: string) => (p.endsWith("x.jsonl") ? join(outside, "b/y.jsonl") : real.realpath(p)) };
      const r = await walkJsonl(lying, opts(root));
      assert.deepEqual(r.files, [], "outside realpath: not a candidate");
      const honest = await walkJsonl(real, opts(root));
      assert.equal(honest.files.length, 1, "positive control");
    } finally { clean(outside); }
  } finally { clean(root); }
});

test("filesMax cut: partial true, exactly filesMax kept", async () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 5; i++) put(root, `d${i}/x.jsonl`);
    const r = await walkJsonl(realReadSeams(), opts(root, { filesMax: 3 }));
    assert.equal(r.files.length, 3);
    assert.equal(r.partial, true);
    const calm = await walkJsonl(realReadSeams(), opts(root, { filesMax: 5 }));
    assert.equal(calm.files.length, 5, "positive control: at the cap exactly, not partial");
    assert.equal(calm.partial, false);
  } finally { clean(root); }
});

test("entriesMax cut: partial true, the walk stops", async () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 4; i++) put(root, `d${i}/x.jsonl`);
    const r = await walkJsonl(realReadSeams(), opts(root, { entriesMax: 2 }));
    assert.equal(r.partial, true, "the cap says incomplete");
    assert.ok(r.files.length < 4, "the walk stopped early");
    const calm = await walkJsonl(realReadSeams(), opts(root, { entriesMax: 20_000 }));
    assert.equal(calm.partial, false, "positive control");
  } finally { clean(root); }
});

test("an unreadable root sets partial; an unreadable subfolder yields nothing and is not partial; a root whose realpath fails returns empty, NOT partial; never throws", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    const real = realReadSeams();
    const deadRoot: ReadSeams = { ...real, readdir: async (d: string) => { if (d === root) throw new Error("EACCES"); return real.readdir(d); } };
    const rDead = await walkJsonl(deadRoot, opts(root));
    assert.deepEqual(rDead.files, []);
    assert.equal(rDead.partial, true, "the root is unreadable: incomplete");
    const deadSub: ReadSeams = { ...real, readdir: async (d: string) => { if (d.endsWith("/a")) throw new Error("EACCES"); return real.readdir(d); } };
    const rSub = await walkJsonl(deadSub, opts(root));
    assert.deepEqual(rSub.files, []);
    assert.equal(rSub.partial, false, "a dead subfolder is not degradation");
    const noReal: ReadSeams = { ...real, realpath: async () => { throw new Error("EACCES"); } };
    const rReal = await walkJsonl(noReal, opts(root));
    assert.deepEqual(rReal, { files: [], partial: false }, "realpath(root) failed: empty answer, not partial");
  } finally { clean(root); }
});

test("the key is dev:ino from the walk's lstat", async () => {
  const root = makeRoot();
  try {
    put(root, "a/x.jsonl");
    const r = await walkJsonl(realReadSeams(), opts(root));
    assert.equal(r.files.length, 1);
    assert.match(r.files[0]!.key, /^\d+:\d+$/);
  } finally { clean(root); }
});

// --- [lc54 B2] the shared incremental line reader --------------------------------------------------

import { appendFileSync } from "node:fs";

/** Opens the file via the REAL seams and hands fd + size to the callback. */
const withFd = async (path: string, fn: (fd: number, size: number, s: ReadSeams) => Promise<unknown>): Promise<unknown> => {
  const s = realReadSeams();
  const fd = await s.open(path);
  const size = (await s.stat(fd)).size;
  try { return await fn(fd, size, s); } finally { await s.close(fd); }
};
const file = (root: string, name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  return p;
};

test("B2: chunk 7 delivers the same lines in order as a big chunk; first only at offset 0; empty lines skipped", async () => {
  const root = makeRoot();
  try {
    const content = 'l1:aaaaaaaa\nl2:bbbbbbbb\nl3\n\nl5:cccccccc\n';
    const p = file(root, "t.jsonl", content);
    const run = async (chunk: number): Promise<{ got: Array<[string, boolean]>; res: Awaited<ReturnType<typeof readNewLines>> }> => {
      const got: Array<[string, boolean]> = [];
      const res = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk, lineMax: 1024, maxBytes: Infinity }, (line, first) => { got.push([line, first]); })) as Awaited<ReturnType<typeof readNewLines>>;
      return { got, res };
    };
    const small = await run(7);
    const big = await run(65536);
    assert.deepEqual(small.got, big.got);
    assert.deepEqual(small.got.map((g) => g[0]), ["l1:aaaaaaaa", "l2:bbbbbbbb", "l3", "l5:cccccccc"], "empty lines never delivered");
    assert.deepEqual(small.got.map((g) => g[1]), [true, false, false, false], "first only for the offset-0 line");
    assert.equal(small.res.stopped, false);
    assert.equal(small.res.skipped, 0);
    assert.equal(small.res.budgetHit, false);
    assert.equal(small.res.failed, false);
  } finally { clean(root); }
});

test("B2: resume from state.pos delivers only appended lines", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "one\n");
    const got1: string[] = [];
    const r1 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got1.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got1, ["one"]);
    appendFileSync(p, "two\nthree\n");
    const got2: string[] = [];
    const r2 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, r1.state, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got2.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got2, ["two", "three"]);
    assert.equal(r2.state.pos, r1.state.pos + Buffer.byteLength("two\nthree\n"));
  } finally { clean(root); }
});

test("B2: an unterminated tail waits; it completes after the append", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "whole\nhalf-writte");
    const got: string[] = [];
    const r1 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["whole"]);
    assert.equal(r1.state.pos, Buffer.byteLength("whole\n"), "the tail is NOT consumed");
    assert.equal(r1.skipped, 0);
    appendFileSync(p, "n\nmore\n");
    const r2 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, r1.state, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["whole", "half-written", "more"]);
    assert.equal(r2.state.pos, Buffer.byteLength("whole\nhalf-written\nmore\n"));
  } finally { clean(root); }
});

test("B2: a multi-byte utf8 char split across a chunk boundary decodes correctly", async () => {
  const root = makeRoot();
  try {
    const line = 'e' + "ä".repeat(5) + '\n'; // "ä" = 0xC3 0xA4: an odd chunk length splits it
    const p = file(root, "t.jsonl", `x\n${line}`);
    const got: string[] = [];
    await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 4, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); }));
    assert.deepEqual(got, ["x", "e" + "ä".repeat(5)], "no replacement chars anywhere");
  } finally { clean(root); }
});

test("B2: a complete over-lineMax line in the middle is skipped and counted, its neighbours delivered", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "before\n" + "x".repeat(2000) + "\nafter\n");
    const got: string[] = [];
    const r = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["before", "after"]);
    assert.equal(r.skipped, 1);
  } finally { clean(root); }
});

test("B2: an over-long UNTERMINATED run sets skipping, counts once, resumes after the next newline (across chunks and calls)", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "start\n" + "y".repeat(3000));
    const got: string[] = [];
    const r1 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 512, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["start"]);
    assert.equal(r1.skipped, 1, "the oversized tail counted once");
    assert.equal(r1.state.skipping, true);
    assert.equal(r1.state.pos, Buffer.byteLength("start\n") + 3000, "the dropped bytes are consumed");
    appendFileSync(p, "\nfinally\n");
    const r2 = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, r1.state, { chunk: 512, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["start", "finally"]);
    assert.equal(r2.state.skipping, false);
    assert.equal(r2.skipped, 0, "the line was counted on the FIRST call, never twice");
    assert.equal(r2.state.pos, Buffer.byteLength("start\n") + 3000 + Buffer.byteLength("\nfinally\n"));
  } finally { clean(root); }
});

test("B2: skipping survives a budget stop and a second call", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "a\n" + "z".repeat(2500) + "\nend\n");
    const got: string[] = [];
    const s = realReadSeams();
    const fd = await s.open(p);
    const size = (await s.stat(fd)).size;
    let state = { pos: 0, skipping: false };
    try {
      let skipped = 0;
      for (let call = 0; call < 5; call++) {
        const r = await readNewLines(s, fd, size, state, { chunk: 256, lineMax: 1024, maxBytes: 700 }, (l) => { got.push(l); });
        state = r.state;
        skipped += r.skipped;
        if (!r.budgetHit && !r.stopped) break;
      }
      assert.deepEqual(got, ["a", "end"]);
      assert.equal(skipped, 1, "the huge line counted exactly once across calls");
      assert.equal(state.skipping, false, "skipping ended cleanly");
    } finally { await s.close(fd); }
  } finally { clean(root); }
});

test("B2: onLine false stops with pos just after that line", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "a\nb\nc\n");
    const got: string[] = [];
    const r = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 65536, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); return l === "b" ? false : undefined; })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["a", "b"]);
    assert.equal(r.stopped, true);
    assert.equal(r.state.pos, Buffer.byteLength("a\nb\n"));
  } finally { clean(root); }
});

test("B2: a small maxBytes over three calls delivers every line exactly once", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", Array.from({ length: 20 }, (_, i) => `line-${String(i).padStart(2, "0")}`).join("\n") + "\n");
    const all: string[] = [];
    const s = realReadSeams();
    const fd = await s.open(p);
    const size = (await s.stat(fd)).size;
    let state = { pos: 0, skipping: false };
    let budgetCalls = 0;
    try {
      for (let call = 0; call < 6; call++) {
        const r = await readNewLines(s, fd, size, state, { chunk: 16, lineMax: 1024, maxBytes: 40 }, (l) => { all.push(l); });
        state = r.state;
        if (r.budgetHit) budgetCalls++;
        if (!r.budgetHit) break;
      }
      assert.deepEqual(all, Array.from({ length: 20 }, (_, i) => `line-${String(i).padStart(2, "0")}`), "each line exactly once");
      assert.ok(budgetCalls >= 2, `the budget really bit (${budgetCalls} hits)`);
      assert.equal(state.pos, size);
    } finally { await s.close(fd); }
  } finally { clean(root); }
});

test("B2: a read error answers failed true with the last consumed state, never throws", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "a\nb\nc\n");
    const got: string[] = [];
    const r = await withFd(p, (fd, size, s) => readNewLines({ ...s, read: async (fd2, buf, pos, len) => { if (pos > 0) throw new Error("EIO"); return s.read(fd2, buf, pos, len); } }, fd, size, { pos: 0, skipping: false }, { chunk: 4, lineMax: 1024, maxBytes: Infinity }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.equal(r.failed, true);
    assert.ok(r.state.pos > 0 && r.state.pos <= Buffer.byteLength("a\nb\nc\n"), "pos sits at a consumed boundary");
    assert.ok(got.length >= 1, "what was read before the error was delivered");
    assert.equal(r.stopped, false);
  } finally { clean(root); }
});

test("B2: the reader yields after every chunk (setImmediate per chunk)", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "0123456\n".repeat(10)); // 80 bytes, chunk 16 -> 5 chunks
    let yields = 0;
    const realSI = setImmediate;
    const spy = (fn: (...a: unknown[]) => void): unknown => { yields++; return realSI(fn as never); };
    const g = globalThis as { setImmediate: typeof setImmediate };
    const orig = g.setImmediate;
    g.setImmediate = spy as unknown as typeof setImmediate;
    try {
      await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 16, lineMax: 1024, maxBytes: Infinity }, () => {}));
    } finally { g.setImmediate = orig; }
    assert.ok(yields >= 4, `one yield per non-final chunk, the last needs none (got ${yields})`);
  } finally { clean(root); }
});

test("B2: a dropped giant UNTERMINATED FIRST line clears the first flag (B3 bugfix)", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "z".repeat(3000) + "\nheader\nnormal\n");
    const got: Array<[string, boolean]> = [];
    const r = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, { chunk: 512, lineMax: 1024, maxBytes: Infinity }, (l, f) => { got.push([l, f]); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got.map((g) => g[0]), ["header", "normal"]);
    assert.deepEqual(got.map((g) => g[1]), [false, false], "no line after the dropped giant first line may claim first");
    assert.equal(r.skipped, 1);
  } finally { clean(root); }
});

// [lc54 B7.1] a throwing onLine must never drop its neighbours or corrupt the stop position
test("B7: a throwing onLine counts one skipped line and the neighbours still deliver", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "a/x.jsonl", "L1\nL2\nL3\n");
    const s = realReadSeams();
    const fd = await s.open(p);
    try {
      const got: string[] = [];
      let throws = 0;
      const res = await readNewLines(s, fd, 9, { pos: 0, skipping: false }, { chunk: 64, lineMax: 1024, maxBytes: Infinity }, (line) => {
        if (line === "L2") { throws++; throw new Error("callback boom"); }
        got.push(line);
      });
      assert.deepEqual(got, ["L1", "L3"], "the neighbours were delivered");
      assert.equal(throws, 1, "the throw happened");
      assert.equal(res.skipped, 1, "the throwing line is counted as skipped");
      assert.equal(res.state.pos, 9, "all lines were consumed");
      assert.equal(res.failed, false, "a callback throw is not a read failure");
    } finally { void await s.close(fd).catch(() => undefined); }
  } finally { clean(root); }
});

// [lc54 B7.7b] the stop position must come from RAW byte offsets: an invalid UTF-8 byte in an
// earlier line must not shift state.pos (Buffer.byteLength of the DECODED text overcounts)
test("B7: a stop after a line with invalid UTF-8 bytes stops at the true byte offset", async () => {
  const root = makeRoot();
  try {
    const bad = Buffer.from([0xff, 0xfe]); // 2 raw bytes -> 2 U+FFFD chars = 6 utf8 bytes when re-encoded
    const content = Buffer.concat([bad, Buffer.from("\n"), Buffer.from("STOPME\n"), Buffer.from("L3\n")]);
    const p = put(root, "a/x.jsonl", "");
    writeFileSync(p, content);
    const s = realReadSeams();
    const fd = await s.open(p);
    try {
      const res = await readNewLines(s, fd, content.length, { pos: 0, skipping: false }, { chunk: 64, lineMax: 1024, maxBytes: Infinity }, (line) => line !== "STOPME");
      assert.equal(res.stopped, true, "the stop happened on STOPME");
      assert.equal(res.state.pos, 3 + 7, "pos = 2 bad bytes + \\n + STOPME\\n = 10 (raw bytes, not decoded length)");
      assert.equal(res.failed, false);
    } finally { void await s.close(fd).catch(() => undefined); }
  } finally { clean(root); }
});

// [lc54 B7.7a] a budget exactly the file size is the honest end, not a budget stop
test("B7: byteBudget === size answers budgetHit false", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "a/x.jsonl", "L1\nL2\n");
    const s = realReadSeams();
    const fd = await s.open(p);
    try {
      const res = await readNewLines(s, fd, 6, { pos: 0, skipping: false }, { chunk: 64, lineMax: 1024, maxBytes: 6 }, () => undefined);
      assert.equal(res.budgetHit, false, "the whole file was read: no budget stop");
      assert.equal(res.state.pos, 6);
    } finally { void await s.close(fd).catch(() => undefined); }
  } finally { clean(root); }
});

// [lc55] the byte budget bounds ONE file too: a chunk that ends mid-line (a live tail) may stop the call;
// the tail is simply re-read by the next call, and every line is delivered exactly once overall
test("a byte budget stops a single big file even when a chunk ends mid-line, and repeated calls deliver every line once", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "a/x.jsonl", "123456789\n".repeat(1000)); // 10 000 bytes, chunk 64 never ends on a newline
    const s = realReadSeams();
    const fd = await s.open(p);
    try {
      let st = { pos: 0, skipping: false };
      let lines = 0;
      let calls = 0;
      let firstCallLines = 0;
      for (; calls < 200; calls++) {
        const res = await readNewLines(s, fd, 10_000, st, { chunk: 64, lineMax: 1024, maxBytes: 200 }, () => { lines++; });
        if (calls === 0) firstCallLines = lines;
        assert.ok(res.state.pos - st.pos <= 200 + 64, `one call stays near the budget (${res.state.pos - st.pos})`);
        st = res.state;
        if (!res.budgetHit) break;
      }
      assert.ok(firstCallLines < 100, `the first call stopped early (${firstCallLines} lines)`);
      assert.equal(lines, 1000, "every line exactly once");
      assert.equal(st.pos, 10_000);
    } finally { void await s.close(fd).catch(() => undefined); }
  } finally { clean(root); }
});

test("[lc105 3] onHead: true skips a line without skipped even over lineMax; false is today; first line never calls it", async () => {
  const root = makeRoot();
  try {
    const content = "hdr\n" + "A".repeat(1200) + "\n" + "B".repeat(3000) + "\n" + "BOOM\n" + "ok\n";
    const p = file(root, "t.jsonl", content);
    const got: string[] = [];
    const heads: string[] = [];
    const r = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, {
      chunk: 64, lineMax: 256, maxBytes: Infinity,
      onHead: (h) => {
        heads.push(h);
        if (h.startsWith("BOOM")) throw new Error("head boom");
        return h.startsWith("A");
      },
    }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["hdr", "BOOM", "ok"]);
    assert.equal(r.skipped, 1, "the B line is over lineMax and onHead said false");
    assert.equal(r.state.pos, Buffer.byteLength(content));
    assert.equal(heads.some((h) => h.startsWith("hdr")), false, "the header is never passed to onHead");
    assert.equal(heads[0]!.startsWith("AAAAAAAA"), true);
    assert.ok(heads[0]!.length < 1200, "onHead gets only the head of a long line");
    assert.ok(heads[0]!.length <= 512, "the head is a few hundred bytes");
  } finally { clean(root); }
});

test("[lc105 3] onHead true skips an oversized unterminated tail across chunks and calls without skipped", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "hdr\n" + "T".repeat(3000));
    const got: string[] = [];
    const s = realReadSeams();
    const fd = await s.open(p);
    const size = (await s.stat(fd)).size;
    try {
      const r1 = await readNewLines(s, fd, size, { pos: 0, skipping: false }, {
        chunk: 64, lineMax: 256, maxBytes: 300, onHead: (h) => h.startsWith("T"),
      }, (l) => { got.push(l); });
      assert.equal(r1.skipped, 0, "a head-handled line is never counted skipped");
      assert.equal(r1.state.skipping, true);
      assert.equal(r1.budgetHit, true);
      assert.ok(r1.state.pos > Buffer.byteLength("hdr\n"));
      appendFileSync(p, "\nfinally\n");
      const size2 = (await s.stat(fd)).size;
      const r2 = await readNewLines(s, fd, size2, r1.state, {
        chunk: 64, lineMax: 256, maxBytes: Infinity, onHead: (h) => h.startsWith("T"),
      }, (l) => { got.push(l); });
      assert.deepEqual(got, ["hdr", "finally"]);
      assert.equal(r2.skipped, 0);
      assert.equal(r2.state.skipping, false);
      assert.equal(r2.state.pos, size2);
    } finally { await s.close(fd); }
  } finally { clean(root); }
});

test("[lc105 3] onHead gets a full few-hundred-byte head even when lineMax is smaller", async () => {
  const root = makeRoot();
  try {
    const p = file(root, "t.jsonl", "hdr\n" + "P".repeat(1000) + "\nafter\n");
    const got: string[] = [];
    const r = await withFd(p, (fd, size, s) => readNewLines(s, fd, size, { pos: 0, skipping: false }, {
      chunk: 32, lineMax: 64, maxBytes: Infinity, onHead: (h) => h.startsWith("P".repeat(200)),
    }, (l) => { got.push(l); })) as Awaited<ReturnType<typeof readNewLines>>;
    assert.deepEqual(got, ["hdr", "after"]);
    assert.equal(r.skipped, 0, "the head-handled line is not counted despite being over lineMax");
    assert.equal(r.state.pos, Buffer.byteLength("hdr\n" + "P".repeat(1000) + "\nafter\n"));
  } finally { clean(root); }
});

test("[lc105 r1] a huge toolResult with non-ASCII text in its head is still skipped by the head, not counted", async () => {
  const long = JSON.stringify({ type: "message", id: "abc12345", parentId: null, timestamp: "2026-12-01T00:00:00.000Z", message: { role: "toolResult", content: "✓ Größe → " + "x".repeat(3000) } });
  const data = Buffer.from("hdr\n" + long + "\n");
  const seam = { read: async (_fd: number, buf: Buffer, pos: number, len: number) => ({ bytes: data.copy(buf, 0, pos, pos + len) }) };
  const r = await readNewLines(seam, 0, data.length, { pos: 0, skipping: false }, { chunk: 4096, lineMax: 1024, maxBytes: Infinity, onHead: (h) => piMessageHead(h)?.role === "toolResult" }, () => {});
  assert.equal(r.skipped, 0);
});

test("[lc105 s1] a flood of empty lines yields the event loop and never reaches onHead", async () => {
  const data = Buffer.from("hdr\n" + "\n".repeat(200_000));
  const seam = { read: async (_fd: number, buf: Buffer, pos: number, len: number) => ({ bytes: data.copy(buf, 0, pos, pos + len) }) };
  let ticks = 0, done = false, heads = 0;
  const tick = (): void => { if (!done) { ticks++; setImmediate(tick); } };
  setImmediate(tick);
  await readNewLines(seam, 0, data.length, { pos: 0, skipping: false }, { chunk: 4 * 1024 * 1024, lineMax: 1024, maxBytes: Infinity, onHead: () => { heads++; return false; } }, () => {});
  done = true;
  assert.equal(heads, 0);
  assert.ok(ticks >= 3, `ticks ${ticks}`);
});
