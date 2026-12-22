// lc64 F2a-2: readFrom option validation and every guard case (own fixtures, temp dirs only).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createConversationReader, type ReadFromOpts } from "./conversation.ts";

const base = realpathSync(tmpDir("conv-readfrom-guards-"));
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
const OPTS = { chunk: 4096, lineMax: 8192, budget: Infinity };
const reader = () => createConversationReader({ home: base });

test("invalid opts are exactly {ok:false}; every guard case is {ok:false} with no path leak", async () => {
  const good = newFile("good.jsonl", "good\n");
  const rdr = reader();
  for (const o of [
    { ...OPTS, first: 1024, chunk: 0, onLine: () => {} },
    { ...OPTS, first: -1, chunk: 4096, onLine: () => {} },
    { ...OPTS, first: 1024, chunk: 4096, lineMax: 1.5, onLine: () => {} },
    { ...OPTS, first: 1024, chunk: 4096, budget: NaN, onLine: () => {} },
    { ...OPTS, first: 1024, chunk: 4 * 1024 * 1024 + 1, onLine: () => {} },
    { ...OPTS, first: 256 * 1024 * 1024 + 1, chunk: 4096, onLine: () => {} },
    { ...OPTS, first: 1024, chunk: 4096, lineMax: 8 * 1024 * 1024 + 1, onLine: () => {} },
  ]) {
    assert.deepEqual(await rdr.readFrom(good, root, undefined, o as ReadFromOpts), { ok: false });
  }

  const outsideDir = join(base, ".pi", "other");
  mkdirSync(outsideDir);
  chmodSync(outsideDir, 0o700);
  const outsideFile = join(outsideDir, "out.jsonl");
  writeFileSync(outsideFile, "outside\n");
  chmodSync(outsideFile, 0o600);
  const plain = newFile("plain.txt", "plain\n");
  symlinkSync(outsideFile, join(root, "x.jsonl"));
  symlinkSync(plain, join(root, "y.jsonl"));
  newDir("realdir");
  symlinkSync(join(root, "realdir"), join(root, "sdir.jsonl"));
  linkSync(outsideFile, join(root, "h.jsonl"));
  newDir("d.jsonl");
  execFileSync("mkfifo", [join(root, "f.jsonl")]);
  newFile("empty.jsonl", "");
  const modeFile = newFile("mode.jsonl", "mode\n");
  const baseOpts = { first: 1024, ...OPTS, onLine: () => {} };
  const rej = async (p: string): Promise<void> => {
    const r = await reader().readFrom(p, root, undefined, baseOpts);
    assert.deepEqual(r, { ok: false }, p.replace(base, "<base>"));
    assert.equal(JSON.stringify(r).includes(base), false, "no temp path");
    assert.equal(JSON.stringify(r).includes("jsonl"), false, "no path fragment");
  };
  const positive = await reader().readFrom(good, root, undefined, baseOpts);
  assert.equal(positive.ok, true, "positive control");
  await rej("relative.jsonl");
  await rej(join(root, "plain.txt"));
  await rej(join(root, "a\u0000.jsonl"));
  await rej(`/${"a".repeat(4090)}.jsonl`);
  await rej(outsideFile);
  await rej(join(root, "x.jsonl"));
  await rej(join(root, "y.jsonl"));
  await rej(join(root, "sdir.jsonl"));
  await rej(join(root, "h.jsonl"));
  await rej(join(root, "d.jsonl"));
  await rej(join(root, "f.jsonl"));
  await rej(join(root, "empty.jsonl"));
  await rej(join(root, "missing.jsonl"));
  chmodSync(modeFile, 0o666);
  await rej(modeFile);
  chmodSync(modeFile, 0o600);
  try {
    chmodSync(root, 0o777);
    await rej(good);
  } finally {
    chmodSync(root, 0o700);
  }
});
