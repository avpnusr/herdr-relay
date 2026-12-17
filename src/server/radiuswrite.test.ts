// Unit tests of the Radius usage-file writer. Everything in temp dirs (never
// ~/.cache/herdr-webui). The writer must never throw, must write mode 0600 with the
// documented fields only, and must leave no temp file behind.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRadiusUsage } from "./radiuswrite.ts";
import { parseRadiusUsageFile, type RadiusFile } from "../shared/usage.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-rw-");
  dirs.push(d);
  return d;
};
const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");

const READING: RadiusFile = {
  checkedAt: Date.parse("2026-12-12T12:00:00Z"), periodEnd: Date.parse("2027-01-12T09:05:14.876Z"),
  allowance: 114, used: 3.5, overflow: false, available: 0,
  tierModels: ["claude-opus-5-5", "claude-sonnet-5-5", "glm-5.3", "glm-5.3-flash"],
};

test("writeRadiusUsage: true, the documented fields only, 0600, a trailing newline, no temp left", () => {
  const dir = tmp();
  const file = join(dir, "radius-usage.json");
  assert.equal(writeRadiusUsage(file, READING), true);
  const text = readFileSync(file, "utf8");
  assert.ok(text.endsWith("\n"), "a trailing newline, like every usage file here");
  assert.deepEqual(JSON.parse(text), READING, "exactly the documented fields, nothing else");
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["allowance", "available", "checkedAt", "overflow", "periodEnd", "tierModels", "used"]);
  assert.equal(statSync(file).mode & 0o777, 0o600, "written private");
  assert.deepEqual(readdirSync(dir), ["radius-usage.json"], "no temp file left behind");
  // round-trips through the strict parser
  assert.deepEqual(parseRadiusUsageFile(JSON.parse(text)), READING);
});

test("writeRadiusUsage: a missing directory is created (0700), an existing file is replaced", () => {
  const dir = tmp();
  const file = join(dir, "sub", "radius-usage.json");
  assert.equal(writeRadiusUsage(file, READING), true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(writeRadiusUsage(file, { ...READING, used: 4 }), true, "a rewrite");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).used, 4);
  // a loose-mode existing file is rewritten as 0600
  chmodSync(file, 0o666);
  assert.equal(writeRadiusUsage(file, READING), true);
  assert.equal(statSync(file).mode & 0o777, 0o600, "rewritten private");
});

test("writeRadiusUsage: an unsafe target is refused, never thrown at, and never written through", () => {
  const dir = tmp();
  // (a) a symlink at the path: false, the link stays a link, the target is untouched
  const target = join(dir, "real.json");
  writeFileSync(target, "{}\n");
  const targetSha = sha(target);
  const link = join(dir, "link.json");
  symlinkSync(target, link);
  assert.equal(writeRadiusUsage(link, READING), false);
  assert.ok(lstatSync(link).isSymbolicLink(), "still a symlink");
  assert.equal(sha(target), targetSha, "the target's bytes are unchanged");
  // (b) the parent is a regular file (ENOTDIR): false, no throw
  const parent = join(dir, "parent.json");
  writeFileSync(parent, "{}\n");
  assert.equal(writeRadiusUsage(join(parent, "x.json"), READING), false);
  // (c) a directory at the path: false, no throw
  const d = join(dir, "dir.json");
  mkdirSync(d);
  assert.equal(writeRadiusUsage(d, READING), false);
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temp file left behind in any refusal");
});

test("[lc42 fix] writeRadiusUsage: a too-large existing OWN file self-heals; a foreign owner stays refused", () => {
  const dir = tmp();
  const file = join(dir, "radius-usage.json");
  // over the writer's own 8 KiB pre-check, but still a regular file owned by us: replaced
  writeFileSync(file, `${"x".repeat(8 * 1024 + 1)}\n`, { mode: 0o600 });
  assert.equal(writeRadiusUsage(file, READING), true, "a too-large own regular file is replaced (the writer un-wedges)");
  assert.deepEqual(parseRadiusUsageFile(JSON.parse(readFileSync(file, "utf8"))), READING, "exactly the new reading");
  assert.equal(statSync(file).mode & 0o777, 0o600, "written private");
  // a foreign owner (the uid injected): never renamed over, the bytes stay
  const before = readFileSync(file, "utf8");
  assert.equal(writeRadiusUsage(file, READING, { uid: process.getuid!() + 1 }), false, "a foreign owner is refused");
  assert.equal(readFileSync(file, "utf8"), before, "the bytes are unchanged");
});