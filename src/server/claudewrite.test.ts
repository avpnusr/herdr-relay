// Unit tests of the Claude usage-file writer. Everything happens in temp dirs (never
// ~/.cache/herdr-webui). The writer must never throw, must leave an unsafe target untouched
// (writePrivateFile renames over anything, so the pre-check is the protection), and its temp
// names must never collide with the pi extension's in-flight temps.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeClaudeUsage } from "./claudewrite.ts";

const NOW_S = 1767174000;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-cw-");
  dirs.push(d);
  return d;
};
const put = (file: string, v: unknown, mode = 0o600): void => {
  writeFileSync(file, typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
  chmodSync(file, mode); // exact, umask-proof
};
const readJson = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");
const noTmp = (dir: string): void => {
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temp file left behind");
};

test("fresh windows get readAt = now; a missing file is written new", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  assert.equal(writeClaudeUsage(file, { windows: { "5h": { utilization: 0.42, resetsAt: NOW_S + 3000 } } }, NOW_S), "written");
  const w = readJson(file);
  assert.deepEqual(w, { updatedAt: NOW_S, windows: { "5h": { utilization: 0.42, resetsAt: NOW_S + 3000, readAt: NOW_S } } }, "no status keys at all");
  assert.equal(statSync(file).mode & 0o777, 0o600, "written private");
  noTmp(dir);
});

test("a window the reading lacks is carried with its own readAt; expired and reset-less ones are dropped", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  put(file, { updatedAt: NOW_S - 60, windows: {
    "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 600 },
    "5h": { utilization: 0.5, resetsAt: NOW_S - 1, readAt: NOW_S - 700 }, // reset in the past: dropped
  } });
  assert.equal(writeClaudeUsage(file, { windows: { "5h": { utilization: 0.3, resetsAt: NOW_S + 3000 } } }, NOW_S), "written");
  const w = readJson(file);
  assert.deepEqual(w.windows["7d"], { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 600 }, "carried untouched, its own readAt kept");
  assert.deepEqual(w.windows["5h"], { utilization: 0.3, resetsAt: NOW_S + 3000, readAt: NOW_S });
  // a prev window without resetsAt is dropped (the merge keeps nothing without a reset)
  const f2 = join(dir, "second.json");
  put(f2, { updatedAt: NOW_S - 60, windows: { "5h": { utilization: 0.5, readAt: NOW_S - 700 } } });
  assert.equal(writeClaudeUsage(f2, { windows: { "7d": { utilization: 0.2, resetsAt: NOW_S + 86_400 } } }, NOW_S), "written");
  assert.deepEqual(Object.keys(readJson(f2).windows), ["7d"]);
});

test("status words are carried only while statusResetsAt > now", () => {
  const dir = tmp();
  const a = join(dir, "a.json");
  put(a, { updatedAt: NOW_S - 60, status: "rejected", overageStatus: "rejected", statusResetsAt: NOW_S + 100, windows: {} });
  assert.equal(writeClaudeUsage(a, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S), "written");
  const wa = readJson(a);
  assert.equal(wa.status, "rejected");
  assert.equal(wa.overageStatus, "rejected");
  assert.equal(wa.statusResetsAt, NOW_S + 100);
  assert.equal(wa.updatedAt, NOW_S);
  const b = join(dir, "b.json");
  put(b, { updatedAt: NOW_S - 60, status: "rejected", overageStatus: "rejected", statusResetsAt: NOW_S - 1, windows: {} });
  writeClaudeUsage(b, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
  const wb = readJson(b);
  assert.ok(!("status" in wb) && !("overageStatus" in wb) && !("statusResetsAt" in wb), "an expired status reset carries nothing");
  const c = join(dir, "c.json");
  put(c, { updatedAt: NOW_S - 60, status: "rejected", windows: {} });
  writeClaudeUsage(c, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
  const wc = readJson(c);
  assert.ok(!("status" in wc) && !("overageStatus" in wc) && !("statusResetsAt" in wc), "a status without statusResetsAt carries nothing");
  // the cap: the guard ignores a status reset beyond its own cap, so the carry must too
  const far = join(dir, "far.json");
  put(far, { updatedAt: NOW_S - 60, status: "rejected", overageStatus: "rejected", statusResetsAt: NOW_S + 8 * 86_400 + 1, windows: {} });
  writeClaudeUsage(far, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
  const wf = readJson(far);
  assert.ok(!("status" in wf) && !("overageStatus" in wf) && !("statusResetsAt" in wf), "nowS + 8 d + 1 s: beyond the cap, nothing carried");
  const edge = join(dir, "edge.json");
  put(edge, { updatedAt: NOW_S - 60, status: "rejected", overageStatus: "rejected", statusResetsAt: NOW_S + 8 * 86_400, windows: {} });
  writeClaudeUsage(edge, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
  const we = readJson(edge);
  assert.equal(we.status, "rejected");
  assert.equal(we.statusResetsAt, NOW_S + 8 * 86_400, "exactly at the cap: carried");
  // exactly now: nothing carried (kills a >= mutation)
  const eq = join(dir, "eq.json");
  put(eq, { updatedAt: NOW_S - 60, status: "rejected", overageStatus: "rejected", statusResetsAt: NOW_S, windows: {} });
  writeClaudeUsage(eq, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
  const wq = readJson(eq);
  assert.ok(!("status" in wq) && !("overageStatus" in wq) && !("statusResetsAt" in wq), "statusResetsAt === now: nothing carried");
});

test("a missing, corrupt or wrong-shape file is rewritten fresh", () => {
  const dir = tmp();
  const rows = ["not json", "{}", JSON.stringify({ updatedAt: "x" }), ""];
  for (const [i, row] of rows.entries()) {
    const file = join(dir, `bad-${i}.json`);
    put(file, row);
    assert.equal(writeClaudeUsage(file, { windows: { "7d": { utilization: 0.2, resetsAt: NOW_S + 86_400 } } }, NOW_S), "written", row.slice(0, 20));
    const w = readJson(file);
    assert.deepEqual(Object.keys(w), ["updatedAt", "windows"], "the old content is gone, windows only");
    assert.deepEqual(w.windows["7d"], { utilization: 0.2, resetsAt: NOW_S + 86_400, readAt: NOW_S });
  }
  noTmp(dir);
});

test("a loose-mode usage file (0666) is merged and rewritten as 0600", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  put(file, { updatedAt: NOW_S - 60, status: "rejected", statusResetsAt: NOW_S + 100, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 600 } } }, 0o666);
  assert.equal(writeClaudeUsage(file, { windows: { "5h": { utilization: 0.3, resetsAt: NOW_S + 3000 } } }, NOW_S), "written");
  const w = readJson(file);
  assert.equal(w.status, "rejected", "merged, not replaced");
  assert.deepEqual(w.windows["7d"], { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 600 });
  assert.equal(statSync(file).mode & 0o777, 0o600, "rewritten private");
});

test("an unsafe usage file is never written", () => {
  const dir = tmp();
  const realUid = process.getuid?.() ?? 0;
  const reading = { windows: { "5h": { utilization: 0.3, resetsAt: NOW_S + 3000 } } };
  // (a) a symlink: skipped, the link stays a link, the target is untouched
  const target = join(dir, "real.json");
  put(target, { updatedAt: NOW_S - 60, windows: {} });
  const targetSha = sha(target);
  const link = join(dir, "link.json");
  symlinkSync(target, link);
  assert.equal(writeClaudeUsage(link, reading, NOW_S), "skipped");
  assert.ok(lstatSync(link).isSymbolicLink(), "still a symlink");
  assert.equal(sha(target), targetSha, "the target's bytes are unchanged");
  // (b) a FIFO: refused without hanging (the 3 s timeout cannot fire if O_NONBLOCK were dropped;
  //     the O_NONBLOCK inside readPrivateFile is the real protection)
  const fifo = join(dir, "fifo.json");
  execFileSync("mkfifo", [fifo]);
  assert.equal(writeClaudeUsage(fifo, reading, NOW_S), "skipped");
  // (c) a directory at the path
  const d = join(dir, "dir.json");
  mkdirSync(d);
  assert.equal(writeClaudeUsage(d, reading, NOW_S), "skipped");
  // (d) [af2] an own oversize file (9 KiB > the 8 KiB read cap) is replaced, or it could never be written again
  const big = join(dir, "big.json");
  put(big, `${JSON.stringify({ updatedAt: NOW_S - 60, windows: {} })}${" ".repeat(9 * 1024)}`);
  assert.equal(writeClaudeUsage(big, reading, NOW_S), "written");
  assert.equal(readJson(big).updatedAt, NOW_S);
  // a foreign oversize file stays refused
  put(big, " ".repeat(9 * 1024));
  const bigSha = sha(big);
  assert.equal(writeClaudeUsage(big, reading, NOW_S, { uid: realUid + 1 }), "skipped");
  assert.equal(sha(big), bigSha, "bytes identical");
  // (e) a foreign owner: bytes identical
  const foreign = join(dir, "foreign.json");
  put(foreign, { updatedAt: NOW_S - 60, windows: {} });
  const foreignSha = sha(foreign);
  assert.equal(writeClaudeUsage(foreign, reading, NOW_S, { uid: realUid + 1 }), "skipped");
  assert.equal(sha(foreign), foreignSha, "bytes identical");
  // (f) the parent is a regular file (ENOTDIR): skipped, no throw
  const parent = join(dir, "parent.json");
  put(parent, "{}");
  assert.equal(writeClaudeUsage(join(parent, "x.json"), reading, NOW_S), "skipped");
  noTmp(dir);
});

test("the temp name differs from the extension's", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  writeFileSync(join(dir, ".claude-usage.deadbeefcafe.tmp"), "x"); // the extension's in-flight temp style
  writeFileSync(join(dir, ".claude-usage.json.deadbeefcafe.tmp"), "x"); // our own stale style
  assert.ok(!/^\.claude-usage\.json\.[0-9a-f]+\.tmp$/.test(".claude-usage.deadbeefcafe.tmp"), "the extension's pattern does not match our temp");
  assert.equal(writeClaudeUsage(file, { windows: { "5h": { utilization: 0.5, resetsAt: NOW_S + 3600 } } }, NOW_S), "written");
  const names = readdirSync(dir);
  assert.ok(names.includes(".claude-usage.deadbeefcafe.tmp"), "the extension's in-flight temp is untouched");
  assert.ok(!names.includes(".claude-usage.json.deadbeefcafe.tmp"), "our own stale temp is swept");
  assert.deepEqual(names.filter((n) => n.endsWith(".tmp")), [".claude-usage.deadbeefcafe.tmp"], "no other temp left");
});
