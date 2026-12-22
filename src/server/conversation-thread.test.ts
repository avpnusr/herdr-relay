// lc64 F2a-1: ThreadReader.tail on the guarded conversation reader. Temp dirs only.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, linkSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createConversationReader, type TailResult } from "./conversation.ts";

const base = realpathSync(tmpDir("conv-thread-"));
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

const okLines = (r: TailResult) => {
  if (!r.ok || r.unchanged === true) throw new Error("expected a lines answer");
  return r;
};

test("tail of a small file: all lines, cut false, key has 4 numeric parts", async () => {
  const p = newFile("small.jsonl", "one\ntwo\nthree\n");
  const r = okLines(await createConversationReader({ home: base }).tail(p, root, 1024));
  assert.equal(Object.hasOwn(r, "unchanged"), false);
  assert.deepEqual(r.lines, ["one", "two", "three"]);
  assert.equal(r.cut, false);
  const parts = r.key.split(":");
  assert.equal(parts.length, 4, r.key);
  for (const part of parts) assert.ok(part !== "" && Number.isFinite(Number(part)), part);
});

test("tail with bytes smaller than the file drops the partial first line, cut true, keeps the last line", async () => {
  const p = newFile("cut.jsonl", "line1\nline2\nline3\nline4\nline5\n");
  const r = okLines(await createConversationReader({ home: base }).tail(p, root, 20));
  assert.equal(r.cut, true);
  assert.deepEqual(r.lines, ["line3", "line4", "line5"]);
  assert.equal(r.lines.at(-1), "line5");
});

test("tail prevKey equal to the current key answers unchanged with NO lines property; append returns lines and a new key", async () => {
  const p = newFile("grow.jsonl", "one\ntwo\n");
  const reader = createConversationReader({ home: base });
  const t1 = okLines(await reader.tail(p, root, 1024));
  assert.deepEqual(t1.lines, ["one", "two"]);
  const same = await reader.tail(p, root, 1024, t1.key);
  assert.deepEqual(same, { ok: true, unchanged: true, key: t1.key });
  assert.equal("lines" in same, false, "an unchanged answer has no lines property");
  const other = okLines(await reader.tail(p, root, 1024, "0:0:0:0"));
  assert.equal(other.unchanged, undefined);
  assert.equal("lines" in other, true);
  appendFileSync(p, "three\n");
  const grown = okLines(await reader.tail(p, root, 1024, t1.key));
  assert.equal(grown.unchanged, undefined);
  assert.deepEqual(grown.lines, ["one", "two", "three"]);
  assert.notEqual(grown.key, t1.key);
});

test("a single line larger than bytes at the END gives ok, lines [], cut true", async () => {
  const p = newFile("huge-end.jsonl", "small\n" + "a".repeat(3072) + "\n");
  const r = okLines(await createConversationReader({ home: base }).tail(p, root, 1024));
  assert.deepEqual(r.lines, []);
  assert.equal(r.cut, true);
});

test("invalid bytes values are exactly {ok:false}; the 64 MiB maximum is accepted", async () => {
  const p = newFile("bytes.jsonl", "ok\n");
  const reader = createConversationReader({ home: base });
  for (const bytes of [0, -1, 1.5, NaN, Infinity, 65 * 1024 * 1024]) {
    const r = await reader.tail(p, root, bytes);
    assert.deepEqual(r, { ok: false }, String(bytes));
  }
  const max = okLines(await reader.tail(p, root, 64 * 1024 * 1024));
  assert.deepEqual(max.lines, ["ok"]);
});

test("every guard case is {ok:false} with no path leak (symlinks, outside, modes, hard link, FIFO, dir, name, empty, missing)", async () => {
  const outsideDir = join(base, ".pi", "other");
  mkdirSync(outsideDir);
  chmodSync(outsideDir, 0o700);
  const outsideFile = join(outsideDir, "out.jsonl");
  writeFileSync(outsideFile, "outside\n");
  chmodSync(outsideFile, 0o600);
  const plain = newFile("plain.txt", "plain\n");
  const good = newFile("good.jsonl", "good\n");
  symlinkSync(outsideFile, join(root, "x.jsonl"));
  symlinkSync(plain, join(root, "y.jsonl"));
  newDir("realdir");
  symlinkSync(join(root, "realdir"), join(root, "sdir.jsonl"));
  linkSync(outsideFile, join(root, "h.jsonl"));
  newDir("d.jsonl");
  execFileSync("mkfifo", [join(root, "f.jsonl")]);
  newFile("empty.jsonl", "");
  const modeFile = newFile("mode.jsonl", "mode\n");
  const rej = async (p: string, o?: { home?: string; root?: string }): Promise<void> => {
    const r = await createConversationReader({ home: o?.home ?? base }).tail(p, o?.root ?? root, 1024);
    assert.deepEqual(r, { ok: false }, p.replace(base, "<base>"));
    assert.equal(JSON.stringify(r).includes(base), false, "no temp path in the failure");
    assert.equal(JSON.stringify(r).includes("jsonl"), false, "no path fragment in the failure");
  };
  assert.ok((await createConversationReader({ home: base }).tail(good, root, 1024)).ok, "positive control");
  await rej("relative.jsonl");
  await rej(join(root, "plain.txt"));
  await rej(join(root, "a\u0000.jsonl"));
  await rej(`/${"a".repeat(4090)}.jsonl`);
  await rej(outsideFile);
  await rej(join(root, "x.jsonl")); // symlink to outside
  await rej(join(root, "y.jsonl")); // symlink to a non-.jsonl file inside root
  await rej(join(root, "sdir.jsonl")); // symlink to a directory inside root
  await rej(join(root, "h.jsonl")); // hard link: nlink 2
  await rej(join(root, "d.jsonl")); // directory named .jsonl
  await rej(join(root, "empty.jsonl")); // size 0
  await rej(join(root, "missing.jsonl")); // nonexistent
  chmodSync(modeFile, 0o666);
  await rej(modeFile); // world-writable file
  chmodSync(modeFile, 0o600);
  try {
    chmodSync(root, 0o777);
    await rej(good); // world-writable root
  } finally {
    chmodSync(root, 0o700);
  }
});

test("tail does not touch the read cache: read then tail then read still hits cached:true", async () => {
  const p = newFile("cache.jsonl", "cache line\n");
  const reader = createConversationReader({ home: base });
  const r1 = await reader.read(p, root);
  assert.ok(r1.ok);
  assert.equal(r1.cached, false);
  const t = await reader.tail(p, root, 1024);
  assert.ok(t.ok);
  const r2 = await reader.read(p, root);
  assert.ok(r2.ok);
  assert.equal(r2.cached, true);
  assert.equal(r2.version, r1.version);
});
