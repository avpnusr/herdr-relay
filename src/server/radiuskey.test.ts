// Unit tests of the Radius key-file reader. Everything in temp dirs; the key in every
// fixture is the FAKE value below. The reader must never log, never write, never cache
// beyond the call, and every failure result is a fixed word that never carries content.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRadiusKey } from "./radiuskey.ts";

const FAKE_KEY = "FAKE-RADIUS-KEY-do-not-use-0123456789";
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-rk-");
  dirs.push(d);
  return d;
};
const put = (file: string, text: string, mode = 0o600): void => {
  writeFileSync(file, text);
  chmodSync(file, mode); // exact, umask-proof
};

test("readRadiusKey: the key (and only the key) from a 0600 regular file, trimmed", () => {
  const dir = tmp();
  const f = join(dir, "radius.key");
  put(f, `${FAKE_KEY}\n`);
  assert.deepEqual(readRadiusKey(f), { ok: true, key: FAKE_KEY });
  put(f, `  ${FAKE_KEY}  \n`);
  assert.deepEqual(readRadiusKey(f), { ok: true, key: FAKE_KEY }, "surrounding whitespace is trimmed");
  put(f, FAKE_KEY);
  assert.deepEqual(readRadiusKey(f), { ok: true, key: FAKE_KEY }, "no trailing newline is fine too");
});

test("readRadiusKey: a missing file is 'missing', a foreign owner is 'unsafe'", () => {
  const dir = tmp();
  assert.deepEqual(readRadiusKey(join(dir, "nope.key")), { ok: false, reason: "missing" });
  const f = join(dir, "radius.key");
  put(f, FAKE_KEY);
  const realUid = process.getuid?.() ?? 0;
  assert.deepEqual(readRadiusKey(f, { uid: realUid + 1 }), { ok: false, reason: "unsafe" }, "cannot prove ownership: refuse");
});

test("readRadiusKey: a loose mode (0644/0601), a symlink, a FIFO and a directory are 'unsafe'", () => {
  const dir = tmp();
  for (const mode of [0o644, 0o600 as const, 0o601, 0o400]) {
    if (mode === 0o600) continue;
    const f = join(dir, `m${mode.toString(8)}.key`);
    put(f, FAKE_KEY, mode);
    assert.deepEqual(readRadiusKey(f), { ok: false, reason: "unsafe" }, `mode ${mode.toString(8)}`);
  }
  const target = join(dir, "real.key");
  put(target, FAKE_KEY);
  const link = join(dir, "link.key");
  symlinkSync(target, link);
  assert.deepEqual(readRadiusKey(link), { ok: false, reason: "unsafe" }, "a symlink is never followed");
  const fifo = join(dir, "fifo.key");
  execFileSync("mkfifo", [fifo]);
  assert.deepEqual(readRadiusKey(fifo), { ok: false, reason: "unsafe" }, "a FIFO refuses instead of hanging");
  assert.deepEqual(readRadiusKey(dir), { ok: false, reason: "unsafe" }, "a directory is not a key file");
});

test("readRadiusKey: over 4 KiB is 'too large'; empty, blank, embedded whitespace and non-ASCII are 'not a usable key'", () => {
  const dir = tmp();
  const big = join(dir, "big.key");
  put(big, `x`.repeat(4097));
  assert.deepEqual(readRadiusKey(big), { ok: false, reason: "too large" });
  const edge = join(dir, "edge.key");
  put(edge, `x`.repeat(4096));
  assert.deepEqual(readRadiusKey(edge), { ok: true, key: "x".repeat(4096) }, "exactly 4 KiB is fine");
  for (const [name, text] of [
    ["empty", ""],
    ["blank", "   \n"],
    ["whitespace inside", `abc def`],
    ["a newline inside", `abc\ndef`],
    ["non-ASCII", `k€y`],
    ["a control char", "abc\x01d"],
  ] as const) {
    const f = join(dir, `bad-${name.replace(/[^a-z]/g, "")}.key`);
    put(f, text);
    assert.deepEqual(readRadiusKey(f), { ok: false, reason: "not a usable key" }, name);
  }
});

test("readRadiusKey: nothing is written and the file's mode is untouched", () => {
  const dir = tmp();
  const f = join(dir, "radius.key");
  put(f, FAKE_KEY, 0o600);
  readRadiusKey(f);
  readRadiusKey(join(dir, "missing.key"));
  assert.equal(statSync(f).mode & 0o777, 0o600, "the mode is untouched");
});

test("[lc42 fix] readRadiusKey: a compact JSON blob is not a key; an sk-...-style token and the charset edges are", () => {
  const dir = tmp();
  const blob = join(dir, "blob.key");
  put(blob, JSON.stringify({ radius: "k", note: "not a key" }));
  assert.deepEqual(readRadiusKey(blob), { ok: false, reason: "not a usable key" }, "a compact JSON blob is refused");
  const tok = join(dir, "tok.key");
  put(tok, "sk-radius-FAKE-0123456789abcdef\n");
  assert.deepEqual(readRadiusKey(tok), { ok: true, key: "sk-radius-FAKE-0123456789abcdef" }, "a normal sk-... token is a key");
  // the charset edges: url-safe base64, a padded value, path-ish ids
  for (const k of ["abc=/+", "a.b~c-d_e", "/v1/k="]) {
    const f = join(dir, `edge-${k.replace(/[^a-zA-Z0-9]/g, "")}.key`);
    put(f, k);
    assert.deepEqual(readRadiusKey(f), { ok: true, key: k }, `charset edge ${k}`);
  }
  // the braces, brackets and quotes of a quoted/list-shaped file are refused
  for (const k of ['"just a quoted string"', "[a,b,c]", "{a:1}"]) {
    const f = join(dir, `bad-${k.replace(/[^a-zA-Z0-9]/g, "")}.key`);
    put(f, k);
    assert.deepEqual(readRadiusKey(f), { ok: false, reason: "not a usable key" }, `refused ${JSON.stringify(k)}`);
  }
});