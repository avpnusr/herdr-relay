import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPrivateBuffer, readPrivateFile, writePrivateFile } from "./privatefile.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-privfile-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("missing file", () => {
  assert.deepEqual(readPrivateFile(join(tmp(), "nope"), 100), { ok: false, reason: "missing" });
});

test("reads a regular file", () => {
  const d = tmp();
  writeFileSync(join(d, "f"), "hello");
  assert.deepEqual(readPrivateFile(join(d, "f"), 100), { ok: true, text: "hello" });
});

test("a symlink is refused even when it points at a regular file", () => {
  const d = tmp();
  writeFileSync(join(d, "real"), "hello");
  symlinkSync(join(d, "real"), join(d, "link"));
  assert.deepEqual(readPrivateFile(join(d, "link"), 100), { ok: false, reason: "not a regular file" });
});

test("a FIFO is refused without blocking", () => {
  const d = tmp();
  assert.equal(spawnSync("mkfifo", [join(d, "fifo")]).status, 0);
  assert.deepEqual(readPrivateFile(join(d, "fifo"), 100), { ok: false, reason: "not a regular file" });
});

test("a directory is refused", () => {
  const d = tmp();
  mkdirSync(join(d, "sub"));
  assert.equal(readPrivateFile(join(d, "sub"), 100).ok, false);
});

test("129 KiB against a 128 KiB cap is too large; exactly the cap is fine", () => {
  const d = tmp();
  writeFileSync(join(d, "big"), "x".repeat(129 * 1024));
  assert.deepEqual(readPrivateFile(join(d, "big"), 128 * 1024), { ok: false, reason: "too large" });
  writeFileSync(join(d, "edge"), "x".repeat(128 * 1024));
  assert.equal(readPrivateFile(join(d, "edge"), 128 * 1024).ok, true);
});

test("write creates the dir 0700 and the file 0600 and reads back", () => {
  const d = join(tmp(), "a", "b");
  writePrivateFile(d, "x.json", '{"a":1}');
  assert.equal(statSync(d).mode & 0o777, 0o700);
  assert.equal(statSync(join(d, "x.json")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(d, "x.json"), "utf8"), '{"a":1}');
  assert.deepEqual(readdirSync(d), ["x.json"]);
});

test("write replaces an existing file atomically (no temp left)", () => {
  const d = tmp();
  writePrivateFile(d, "x.json", "one");
  writePrivateFile(d, "x.json", "two");
  assert.equal(readFileSync(join(d, "x.json"), "utf8"), "two");
  assert.deepEqual(readdirSync(d), ["x.json"]);
});

test("the temp file is removed when rename fails (target is a directory)", () => {
  const d = tmp();
  mkdirSync(join(d, "x.json"));
  assert.throws(() => writePrivateFile(d, "x.json", "data"));
  assert.deepEqual(readdirSync(d), ["x.json"]);
});

test("stale temp files are cleaned; a symlink named like a temp is not followed", () => {
  const d = tmp();
  const victim = join(tmp(), "victim");
  writeFileSync(victim, "keep");
  writeFileSync(join(d, ".x.json.abcdef.tmp"), "stale");
  symlinkSync(victim, join(d, ".x.json.123456.tmp"));
  writeFileSync(join(d, ".other.json.abcdef.tmp"), "not ours");
  writePrivateFile(d, "x.json", "data");
  assert.equal(existsSync(join(d, ".x.json.abcdef.tmp")), false);
  assert.equal(readFileSync(victim, "utf8"), "keep");
  assert.equal(existsSync(join(d, ".other.json.abcdef.tmp")), true);
});

test("the final file content equals the text, multi-byte and large", () => {
  const d = tmp();
  const text = "é€😀".repeat(50_000);
  writePrivateFile(d, "big.json", text);
  assert.equal(readFileSync(join(d, "big.json"), "utf8"), text);
  assert.equal(statSync(join(d, "big.json")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(d), ["big.json"]);
});

test("an existing file keeps its old content when the temp cannot be created", () => {
  const d = tmp();
  writePrivateFile(d, "x.json", "old");
  // a directory squatting on every possible temp name is impossible; make the dir read-only instead
  chmodSync(d, 0o500);
  try {
    if (process.getuid?.() !== 0) assert.throws(() => writePrivateFile(d, "x.json", "new"));
  } finally {
    chmodSync(d, 0o700);
  }
  assert.equal(readFileSync(join(d, "x.json"), "utf8"), "old");
});

test("readPrivateBuffer returns the bytes unchanged (non-UTF-8 included)", () => {
  const d = tmp();
  const raw = Buffer.from([0x68, 0x69, 0xff, 0x00, 0x80, 0xfe, 0x0a]);
  writeFileSync(join(d, "bin"), raw);
  const r = readPrivateBuffer(join(d, "bin"), 100);
  assert.ok(r.ok);
  assert.ok(r.data.equals(raw));
});

test("readPrivateBuffer refuses a symlink", () => {
  const d = tmp();
  writeFileSync(join(d, "real"), "hello");
  symlinkSync(join(d, "real"), join(d, "link"));
  assert.deepEqual(readPrivateBuffer(join(d, "link"), 100), { ok: false, reason: "not a regular file" });
});

test("readPrivateBuffer refuses a too large file", () => {
  const d = tmp();
  writeFileSync(join(d, "big"), "x".repeat(11));
  assert.deepEqual(readPrivateBuffer(join(d, "big"), 10), { ok: false, reason: "too large" });
});
