// lc56 Q0: the bounded, symlink-safe log read (readLogText) split out of readIdeas.
// Temp dirs only, never the real home.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// Node 22 has no fs.mkfifoSync: the FIFO row makes one with the mkfifo(1) tool
const mkfifo = (p: string): void => { const r = spawnSync("mkfifo", ["-m", "0600", p]); if (r.status !== 0) throw new Error(`mkfifo: ${r.stderr}`); };
import { IDEAS_READ_CAP } from "../shared/ideas.ts";
import { readLogText } from "./ideasfile.ts";

const tmp = (): string => tmpDir("logtext-"); // mkdtempSync: the dir is created 0700, like the ideas tests

test("readLogText: an existing file -> ok with the text and the fstat size", () => {
  const dir = tmp();
  const f = join(dir, "s1.jsonl");
  writeFileSync(f, "{\"op\":\"add\"}\n{\"op\":\"drop\"}\n");
  const r = readLogText(dir, "s1");
  assert.ok(r && r.state === "ok");
  if (r.state === "ok") {
    assert.equal(r.text, "{\"op\":\"add\"}\n{\"op\":\"drop\"}\n");
    assert.equal(r.size, r.text.length);
  }
});

test("readLogText: a missing file -> ok, empty text, size 0", () => {
  const dir = tmp();
  const r = readLogText(dir, "gone");
  assert.deepEqual(r, { state: "ok", text: "", size: 0 });
});

test("readLogText: a symlink at the path -> undefined", () => {
  const dir = tmp();
  const target = join(dir, "target");
  writeFileSync(target, "secret\n");
  symlinkSync(target, join(dir, "s1.jsonl"));
  assert.equal(readLogText(dir, "s1"), undefined);
});

test("readLogText: a FIFO at the path -> undefined and it must not hang", () => {
  const dir = tmp();
  mkfifo(join(dir, "s1.jsonl"));
  assert.equal(readLogText(dir, "s1"), undefined);
});

test("readLogText: a directory at the path -> undefined", () => {
  const dir = tmp();
  mkdirSync(join(dir, "s1.jsonl"), { mode: 0o700 });
  assert.equal(readLogText(dir, "s1"), undefined);
});

test("readLogText: a bad session name ('../x', '') -> undefined", () => {
  const dir = tmp();
  assert.equal(readLogText(dir, "../x"), undefined);
  assert.equal(readLogText(dir, ""), undefined);
});

test("readLogText: over IDEAS_READ_CAP -> too_large with the size", () => {
  const dir = tmp();
  writeFileSync(join(dir, "big.jsonl"), "a".repeat(IDEAS_READ_CAP + 1));
  const r = readLogText(dir, "big");
  assert.deepEqual(r, { state: "too_large", size: IDEAS_READ_CAP + 1 });
});

test("readLogText: the tail in flight is not applied - afterStat appends bytes, the text keeps the fstat-time size", () => {
  const dir = tmp();
  const f = join(dir, "s1.jsonl");
  writeFileSync(f, "first");
  const r = readLogText(dir, "s1", { afterStat: () => { writeFileSync(f, "firstTAIL"); } });
  assert.ok(r && r.state === "ok");
  if (r.state === "ok") {
    assert.equal(r.text, "first");
    assert.equal(r.size, 5);
  }
});
