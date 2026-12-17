// readBounded: the shared bounded reader of the exporter and the guard. Fixtures are 0600 via chmod (umask-proof).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBounded } from "./readbounded.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-rb-");
  dirs.push(d);
  return d;
};
const put = (file: string, text: string, mode = 0o600): string => {
  writeFileSync(file, text);
  chmodSync(file, mode);
  return file;
};
const me = process.getuid!();

test("a private regular file is read, with the default uid and with an explicit one", () => {
  const f = put(join(tmp(), "a.json"), '{"a":1}\n');
  assert.equal(readBounded(f, 8192), '{"a":1}\n');
  assert.equal(readBounded(f, 8192, me), '{"a":1}\n');
  assert.equal(readBounded(put(join(tmp(), "e"), ""), 10), "", "an empty file is an empty string");
  assert.equal(readBounded(put(join(tmp(), "u"), "äö€"), 100), "äö€");
});

test("the size cap is exact", () => {
  const dir = tmp();
  assert.equal(readBounded(put(join(dir, "ok"), "x".repeat(8192)), 8192)?.length, 8192);
  assert.equal(readBounded(put(join(dir, "big"), "x".repeat(8193)), 8192), undefined);
  assert.equal(readBounded(put(join(dir, "zero"), "x"), 0), undefined);
});

test("a missing file, a directory, a symlink and a FIFO give undefined without blocking", () => {
  const dir = tmp();
  assert.equal(readBounded(join(dir, "missing"), 100), undefined);
  mkdirSync(join(dir, "d"));
  assert.equal(readBounded(join(dir, "d"), 100), undefined);
  const real = put(join(dir, "real"), "x");
  symlinkSync(real, join(dir, "link"));
  assert.equal(readBounded(join(dir, "link"), 100), undefined, "a symlink is never followed");
  execFileSync("mkfifo", [join(dir, "fifo")]);
  assert.equal(readBounded(join(dir, "fifo"), 100), undefined, "a FIFO neither blocks nor reads");
});

test("a foreign owner and a group/world writable mode are refused (umask-proof)", () => {
  const dir = tmp();
  const f = put(join(dir, "a"), "x");
  assert.equal(readBounded(f, 100, me + 1), undefined, "owner is not the given uid");
  assert.equal(readBounded(f, 100, me), "x");
  for (const mode of [0o666, 0o620, 0o602, 0o660, 0o606]) {
    assert.equal(readBounded(put(join(dir, `m${mode.toString(8)}`), "x", mode), 100), undefined, `mode ${mode.toString(8)}`);
  }
  for (const mode of [0o600, 0o640, 0o644, 0o400]) {
    assert.equal(readBounded(put(join(dir, `ok${mode.toString(8)}`), "x", mode), 100), "x", `mode ${mode.toString(8)}`);
  }
});

test("it never throws on odd arguments", () => {
  assert.equal(readBounded("", 100), undefined);
  assert.equal(readBounded("a\0b", 100), undefined);
  assert.equal(readBounded(undefined as unknown as string, 100), undefined);
  assert.equal(readBounded(null as unknown as string, 100), undefined);
  assert.equal(readBounded(join(tmp(), "x"), Number.NaN), undefined);
  assert.equal(readBounded(join(tmp(), "x"), -1), undefined);
  assert.equal(readBounded(join(tmp(), "x"), 1.5), undefined);
});

test("the module imports only node:fs", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./readbounded.ts", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["node:fs"]);
});

// [lc55 T6] the optional modeMask: the budget guard demands an EXACTLY owner-only state file (0o077),
// the quota guard and the exporter keep today's behaviour with the default mask (group/world WRITABLE refused).
test("modeMask 0o077 refuses 0640 and 0644 and accepts 0600", () => {
  const d = tmp();
  assert.equal(readBounded(put(join(d, "a"), "x", 0o640), 10, me, 0o077), undefined);
  assert.equal(readBounded(put(join(d, "b"), "x", 0o644), 10, me, 0o077), undefined);
  assert.equal(readBounded(put(join(d, "c"), "x", 0o600), 10, me, 0o077), "x");
});

test("the default mask keeps today's behaviour: 0644 is read, a group-writable 0664 is refused", () => {
  const d = tmp();
  assert.equal(readBounded(put(join(d, "a"), "x", 0o644), 10, me), "x");
  assert.equal(readBounded(put(join(d, "b"), "x", 0o664), 10, me), undefined);
});
