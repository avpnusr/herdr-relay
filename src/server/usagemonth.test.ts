// [lc55 T1] the monthly spend scanner: pi session files into per-name sums, the name from the
// herdr-session marker the pi extension writes. The worktimeline skeleton (one scan in flight,
// 5 s cache, dev:ino states, rotating start, byte budget) with the usagetoday cost rules.
// Real temp dirs, an injected clock, invented names; never the real home.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync, appendFileSync, unlinkSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { realReadSeams, type ReadSeams } from "./pisessionread.ts";
import { createMonthScanner } from "./usagemonth.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 86_400_000;
const NOW = new Date(2026, 5, 15, 12, 0).getTime(); // fixed local noon, 2026-06-15
const MST = new Date(2026, 5, 1).getTime(); // the June month start
const iso = (t: number): string => new Date(t).toISOString();

const makeRoot = (): string => tmpDir("pi-umonth-");
const clean = (root: string): void => { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); };
const put = (root: string, rel: string, content: string): string => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
};

const headerLine = (cwd: string, t: number, parent?: string): string =>
  JSON.stringify({ type: "session", timestamp: iso(t), cwd, ...(parent !== undefined ? { parentSession: parent } : {}) }) + "\n";
const markerLine = (name: string, t: number): string =>
  JSON.stringify({ type: "custom", customType: "herdr-session", timestamp: iso(t), data: { name } }) + "\n";
const replyLine = (t: number, usd = 0.25): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "assistant", stopReason: "stop", model: "vendor/m", usage: { cost: { total: usd } } } }) + "\n";
const piMessageLine = (role: string, t: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "message", id: "11111111-1111-1111-1111-111111111111", parentId: null, timestamp: iso(t), message: { role, ...extra } }) + "\n";

const mk = (root: string, o?: { seams?: ReadSeams; byteBudget?: number; chunk?: number; now?: number }) =>
  createMonthScanner({
    root,
    ...(o?.seams !== undefined ? { seams: o.seams } : {}),
    ...(o?.byteBudget !== undefined ? { byteBudget: o.byteBudget } : {}),
    ...(o?.chunk !== undefined ? { chunk: o.chunk } : {}),
    now: () => o?.now ?? clock.t,
  });

const clock = { t: NOW };

const spendOf = (r: { spend: Map<string, number> }, name: string): number => r.spend.get(name) ?? 0;

test("a reply after a marker is summed under that name", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR) + replyLine(NOW - 30 * MIN));
    const r = await mk(root).scan();
    assert.equal(r.month, "2026-06");
    assert.equal(spendOf(r, "shop"), 0.5);
    assert.equal(r.partial, false);
    assert.equal(r.reading, false);
  } finally { clean(root); }
});

test("a reply before any marker counts nowhere", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + replyLine(NOW - HOUR) + markerLine("shop", NOW - MIN) + replyLine(NOW));
    const r = await mk(root).scan();
    // the FIRST reply is unattributed (no marker yet); the second belongs to shop
    assert.equal(spendOf(r, "shop"), 0.25);
    assert.equal(r.spend.size, 1, "no empty-string bucket for the unattributed reply");
  } finally { clean(root); }
});

test("a later marker switches the name", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl",
      headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - 3 * HOUR) +
      markerLine("blog", NOW - 2 * HOUR) + replyLine(NOW - HOUR));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.25, "the first reply belongs to the first marker");
    assert.equal(spendOf(r, "blog"), 0.25, "the reply after the switch belongs to the new marker");
  } finally { clean(root); }
});

test("a fork copy (marker and replies older than the header time) is ignored and the fork's own marker counts", async () => {
  const root = makeRoot();
  try {
    // the fork's header is NOW - HOUR; its copied history (marker + reply before that) is ignored;
    // the fork's OWN marker (after the header) counts
    put(root, "s/f.jsonl",
      headerLine("/w", NOW - HOUR, "parent-1") +
      markerLine("original", NOW - 3 * HOUR) + replyLine(NOW - 2 * HOUR) +
      markerLine("forkling", NOW - 30 * MIN) + replyLine(NOW - 20 * MIN));
    const r = await mk(root).scan();
    assert.equal(r.spend.has("original"), false, "the copied marker never lands");
    assert.equal(spendOf(r, "forkling"), 0.25, "the fork's own replies count");
  } finally { clean(root); }
});

test("replies before the 1st of the month are ignored, also in a file that spans the change", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl",
      headerLine("/w", MST - DAY) + markerLine("shop", MST - DAY + MIN) +
      replyLine(MST - HOUR, 9.99) + replyLine(NOW - HOUR, 0.5));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.5, "only the June replies count");
    assert.equal(r.month, "2026-06");
  } finally { clean(root); }
});

test("a month change resets the totals and re-reads the files", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "s/a.jsonl", headerLine("/w", MST - DAY) + markerLine("shop", NOW - DAY) + replyLine(NOW - HOUR, 0.5));
    let readBytes = 0;
    const real = realReadSeams();
    const counter: ReadSeams = { ...real, read: async (fd, buf, pos, len) => { const x = await real.read(fd, buf, pos, len); readBytes += x.bytes; return x; } };
    const sc = mk(root, { seams: counter });
    const june = await sc.scan();
    assert.equal(spendOf(june, "shop"), 0.5);
    const afterJune = readBytes;
    clock.t = new Date(2026, 6, 15, 12, 0).getTime(); // July 15: the month changed
    const july = await sc.scan();
    assert.equal(july.month, "2026-07");
    assert.equal(july.spend.size, 0, "the June totals are gone");
    assert.ok(readBytes > afterJune, "the files were re-read from byte 0");
    // a July reply counts under the July month
    appendFileSync(p, replyLine(new Date(2026, 6, 15, 11, 0).getTime(), 0.75));
    clock.t += 6_000; // past the cache
    const july2 = await sc.scan();
    assert.equal(spendOf(july2, "shop"), 0.75, "the July reply counts in July");
  } finally { clock.t = NOW; clean(root); } // the clock is module-level: restore it for the later tests
});

test("a line over 1 MiB sets partial and the rest of the file still counts", async () => {
  const root = makeRoot();
  try {
    const giant = JSON.stringify({ type: "message", timestamp: iso(NOW - HOUR), message: { role: "assistant", text: "x".repeat(1024 * 1024 + 10) } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + giant + replyLine(NOW - HOUR));
    const r = await mk(root).scan();
    assert.equal(r.partial, true, "the file lost content");
    assert.equal(spendOf(r, "shop"), 0.25, "the reply after the giant line still counts");
  } finally { clean(root); }
});

test("an exhausted byte budget sets reading and a later scan continues and finishes", async () => {
  const root = makeRoot();
  try {
    const pad = (n: number): string => Array.from({ length: n }, (_, i) => replyLine(NOW - 3 * HOUR + i * MIN, 0.01)).join("");
    const f1 = put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + pad(40));
    put(root, "s/b.jsonl", headerLine("/h", NOW - DAY) + markerLine("other", NOW - DAY + MIN) + pad(5));
    const size1 = statSync(f1).size;
    const sc = mk(root, { byteBudget: size1 - 500, chunk: 512 });
    const r1 = await sc.scan();
    assert.equal(r1.reading, true, "file a did not catch up");
    assert.ok(spendOf(r1, "shop") > 0, "a partial spend still arrives (an under-count, never an over-count)");
    assert.ok(spendOf(r1, "other") === 0 || spendOf(r1, "other") > 0, "b may or may not have been reached");
    clock.t += 6_000;
    const r2 = await sc.scan();
    clock.t += 6_000;
    const r3 = await sc.scan();
    assert.equal(r3.reading, false, "the scans finished");
    assert.equal(Math.round((spendOf(r3, "shop") + spendOf(r3, "other")) * 100) / 100, 0.45, "all replies counted exactly once across scans");
  } finally { clean(root); }
});

test("a symlink, a foreign-uid file (fake uid seam) and a FIFO are not read", async () => {
  const root = makeRoot();
  try {
    const target = put(root, "s/real.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR));
    symlinkSync(target, join(root, "s/link.jsonl"));
    put(root, "s/foreign.jsonl", headerLine("/w", NOW - DAY) + markerLine("foreign", NOW - DAY + MIN) + replyLine(NOW - HOUR));
    assert.equal(spawnSync("mkfifo", [join(root, "s/pipe.jsonl")], { timeout: 2000 }).status, 0, "mkfifo made the fixture");
    const MYUID = typeof process.getuid === "function" ? process.getuid() : -1;
    const real = realReadSeams();
    const sc = mk(root, { seams: { ...real, uid: () => MYUID + 1 } }); // every file looks foreign
    const r = await sc.scan();
    assert.equal(r.spend.size, 0, "nothing was read");
    unlinkSync(join(root, "s/pipe.jsonl"));
  } finally { clean(root); }
});

test("a cost of NaN, -1, 1001 and a string is no spend and counts as unpriced", async () => {
  const root = makeRoot();
  try {
    const weird = (v: unknown): string => JSON.stringify({ type: "message", timestamp: iso(NOW - HOUR), message: { role: "assistant", usage: { cost: { total: v } } } }) + "\n";
    put(root, "s/a.jsonl",
      headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) +
      weird(Number.NaN) + weird(-1) + weird(1001) + weird("0.5") + replyLine(NOW - 30 * MIN, 0.1));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.1, "only the valid cost counted");
    assert.equal(r.unpricedReplies, 4, "the four bad prices are unpriced replies");
    assert.equal(r.partial, false, "a hostile cost is not a degradation");
  } finally { clean(root); }
});

test("[lc130-b2] error and aborted replies without tokens are not unpriced or spend", async () => {
  const root = makeRoot();
  try {
    const errNoTokens = JSON.stringify({ type: "message", timestamp: iso(NOW - 40 * MIN), message: { role: "assistant", stopReason: "error", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } } }) + "\n";
    const abortNoUsage = JSON.stringify({ type: "message", timestamp: iso(NOW - 35 * MIN), message: { role: "assistant", stopReason: "aborted" } }) + "\n";
    const abortWithTokens = JSON.stringify({ type: "message", timestamp: iso(NOW - 30 * MIN), message: { role: "assistant", stopReason: "aborted", usage: { output: 5, totalTokens: 5, cost: { total: 0 } } } }) + "\n";
    const errWithTokens = JSON.stringify({ type: "message", timestamp: iso(NOW - 25 * MIN), message: { role: "assistant", stopReason: "error", usage: { input: 3, output: 2, totalTokens: 5, cost: { total: 0.2 } } } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + errNoTokens + abortNoUsage + abortWithTokens + errWithTokens);
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.2, "only the priced reply is money");
    assert.equal(r.unpricedReplies, 1, "the aborted reply with tokens counts; token-less error and aborted replies do not");
    assert.equal(r.partial, false);
  } finally { clean(root); }
});

test("[lc130-b1] unpriced replies count after the marker, never as spend", async () => {
  const root = makeRoot();
  try {
    const noUsage = JSON.stringify({ type: "message", timestamp: iso(NOW - 40 * MIN), message: { role: "assistant" } }) + "\n";
    const noCost = JSON.stringify({ type: "message", timestamp: iso(NOW - 35 * MIN), message: { role: "assistant", usage: {} } }) + "\n";
    const zero = replyLine(NOW - 30 * MIN, 0);
    const bad = JSON.stringify({ type: "message", timestamp: iso(NOW - 25 * MIN), message: { role: "assistant", usage: { cost: { total: null } } } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) +
      replyLine(NOW - 2 * HOUR, 0.25) + noUsage + noCost + zero + bad + replyLine(MST - HOUR, 0) + // before the month: not counted
      JSON.stringify({ type: "message", timestamp: iso(NOW - 20 * MIN), message: { role: "tool", usage: { cost: { total: 0 } } } }) + "\n"); // wrong role
    put(root, "s/b.jsonl", headerLine("/w", NOW - DAY) + replyLine(NOW - 10 * MIN, 0)); // no marker at all
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.25, "only the priced reply is money");
    assert.equal(r.unpricedReplies, 4, "zero, missing usage, missing cost and bad price count; unattributed and old replies do not");
    assert.equal(r.partial, false);
  } finally { clean(root); }
});

test("a custom duplicate carrying role+usage strings is not counted", async () => {
  const root = makeRoot();
  try {
    const dup = JSON.stringify({ type: "custom", customType: "tps", timestamp: iso(NOW - HOUR), message: { role: "assistant", usage: { cost: { total: 0.5 } } } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + dup + replyLine(NOW - 30 * MIN, 0.2));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.2, "the custom duplicate is not counted");
  } finally { clean(root); }
});

test("a second scan within 5 s returns the cached result, after 5 s it reads only the appended bytes", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5));
    let readBytes = 0;
    const real = realReadSeams();
    const counter: ReadSeams = { ...real, read: async (fd, buf, pos, len) => { const x = await real.read(fd, buf, pos, len); readBytes += x.bytes; return x; } };
    const sc = mk(root, { seams: counter });
    const r1 = await sc.scan();
    const afterFirst = readBytes;
    clock.t += 1_000; // inside the 5 s cache
    const r2 = await sc.scan();
    assert.deepEqual([...r2.spend], [...r1.spend], "the cached result");
    assert.equal(readBytes, afterFirst, "nothing was read from the cache");
    const append = replyLine(NOW - 30 * MIN, 0.25) + "\n";
    appendFileSync(p, append);
    clock.t += 6_000; // past the cache
    const r3 = await sc.scan();
    assert.equal(spendOf(r3, "shop"), 0.75, "the appended reply counted once");
    assert.ok(readBytes - afterFirst <= append.length, "only the appended bytes were read");
  } finally { clean(root); }
});

test("a name of 65 characters, with a slash or with '..' is not a marker", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl",
      headerLine("/w", NOW - DAY) +
      markerLine("x".repeat(65), NOW - DAY + MIN) + replyLine(NOW - 3 * HOUR, 0.1) +
      markerLine("a/b", NOW - 2 * HOUR) + replyLine(NOW - 90 * MIN, 0.1) +
      markerLine("a..b", NOW - HOUR) + replyLine(NOW - 30 * MIN, 0.1));
    const r = await mk(root).scan();
    assert.equal(r.spend.size, 0, "no hostile name became a bucket");
  } finally { clean(root); }
});

test("a file that left the walk keeps its spend", async () => {
  const root = makeRoot();
  try {
    // depth 5: root/s/x/deep.jsonl is inside the walk; moving it out of the walk keeps its state
    const deep = put(root, "s/x/deep.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5));
    const shallow = put(root, "s/shallow.jsonl", headerLine("/h", NOW - DAY) + markerLine("other", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.2));
    const sc = mk(root);
    const r1 = await sc.scan();
    assert.equal(spendOf(r1, "shop"), 0.5);
    mkdirSync(join(root, "s", "moved-away"), { recursive: true });
    rmSync(deep); writeFileSync(join(root, "s", "moved-away", "deep.jsonl"), ""); // gone from the walk (the dir remains, empty)
    rmSync(shallow); // a deleted file also keeps its state
    clock.t += 6_000; // past the cache: the walk really runs again
    const r2 = await sc.scan();
    assert.equal(spendOf(r2, "shop"), 0.5, "the departed file's spend stays");
    assert.equal(spendOf(r2, "other"), 0.2, "the deleted file's spend stays");
  } finally { clean(root); }
});

test("a hostile header makes the file dead and it is not re-read", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", "{\"type\":\"nonsense\"}\n" + replyLine(NOW - HOUR));
    let readBytes = 0;
    const real = realReadSeams();
    const counter: ReadSeams = { ...real, read: async (fd, buf, pos, len) => { const x = await real.read(fd, buf, pos, len); readBytes += x.bytes; return x; } };
    const sc = mk(root, { seams: counter });
    const r1 = await sc.scan();
    assert.equal(r1.spend.size, 0, "nothing counted");
    const afterFirst = readBytes;
    clock.t += 6_000;
    await sc.scan();
    assert.equal(readBytes - afterFirst, 0, "the dead file was remembered, not re-read");
  } finally { clean(root); }
});

test("a reply with a future timestamp (+1 h) is ignored", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl",
      headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) +
      replyLine(NOW + HOUR, 9.99) + replyLine(NOW - MIN, 0.1));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.1, "the corrupt future reply was dropped");
  } finally { clean(root); }
});

test("a reply carrying the string \"herdr-session\" as a value is still counted, and a non-marker custom line does not switch the name", async () => {
  const root = makeRoot();
  try {
    const talky = JSON.stringify({ type: "message", timestamp: iso(NOW - HOUR), message: { role: "assistant", model: "herdr-session", usage: { cost: { total: 0.75 } } } }) + "\n";
    const fake = JSON.stringify({ type: "custom", customType: "other", timestamp: iso(NOW - 50 * MIN), data: { name: "evil", note: "herdr-session" } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + talky + fake + replyLine(NOW - 30 * MIN));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 1);
    assert.equal(r.spend.has("evil"), false);
  } finally { clean(root); }
});

test("a file replaced at the same path by a new inode is counted once, not twice", async () => {
  const root = makeRoot();
  try {
    const content = headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5);
    const p = put(root, "s/a.jsonl", content);
    const sc = mk(root);
    assert.equal(spendOf(await sc.scan(), "shop"), 0.5);
    const tmp = join(root, "s", "a.tmp");
    writeFileSync(tmp, content); // the same bytes in a NEW inode, renamed over the original (editor, rsync, restore)
    renameSync(tmp, p);
    clock.t += 6_000; // past the cache
    assert.equal(spendOf(await sc.scan(), "shop"), 0.5, "the old inode's sum is dropped, the new one is read once");
  } finally { clean(root); }
});

// [lc55 secrev] hostile or accidental shapes: copies, name floods, dead headers
const headerWithId = (id: string, cwd = "/w"): string => JSON.stringify({ type: "session", id, timestamp: iso(NOW - DAY), cwd }) + "\n";

test("a copy of a session file at another path (same header id) is counted once; another id is counted too", async () => {
  const root = makeRoot();
  try {
    const body = markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5);
    put(root, "s/a.jsonl", headerWithId("id-1") + body);
    put(root, "s/copy.jsonl", headerWithId("id-1") + body);
    const sc = mk(root);
    assert.equal(spendOf(await sc.scan(), "shop"), 0.5, "one session, one sum");
    put(root, "s/other.jsonl", headerWithId("id-2") + body);
    clock.t += 6_000;
    assert.equal(spendOf(await sc.scan(), "shop"), 1, "a different session id adds up");
  } finally { clean(root); }
});

test("a file with 100 distinct marker names keeps 64 and says partial; over 1000 names in all is capped and partial", async () => {
  const root = makeRoot();
  try {
    let body = headerWithId("id-flood");
    for (let i = 0; i < 100; i++) body += markerLine(`n${i}`, NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.01);
    put(root, "s/flood.jsonl", body);
    const r = await mk(root).scan();
    assert.equal(r.spend.size, 64);
    assert.equal(r.partial, true);
    for (let f = 0; f < 20; f++) {
      let b = headerWithId(`id-f${f}`);
      for (let i = 0; i < 64; i++) b += markerLine(`f${f}n${i}`, NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.01);
      put(root, `s/f${f}.jsonl`, b);
    }
    clock.t += 6_000;
    const r2 = await mk(root).scan();
    assert.ok(r2.spend.size <= 1000, `names stay capped (${r2.spend.size})`);
    assert.equal(r2.partial, true);
  } finally { clean(root); }
});

test("a file whose header is unusable says partial (its spend is not silently gone)", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5));
    put(root, "s/bad.jsonl", JSON.stringify({ type: "session", timestamp: iso(NOW - DAY), cwd: "/w\u0001x" }) + "\n" + replyLine(NOW - HOUR, 9));
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.5);
    assert.equal(r.partial, true);
  } finally { clean(root); }
});

test("with the real uid: a symlink is not followed (counted once) and a FIFO does not block the scan", async () => {
  const root = makeRoot();
  try {
    const target = put(root, "s/real.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.25));
    symlinkSync(target, join(root, "s/link.jsonl"));
    assert.equal(spawnSync("mkfifo", [join(root, "s/pipe.jsonl")], { timeout: 2000 }).status, 0);
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.25, "through the link it would be 0.5");
    unlinkSync(join(root, "s/pipe.jsonl"));
  } finally { clean(root); }
});

test("a month change during a scan returns an incomplete empty result, the next scan re-reads from 0", async () => {
  const root = makeRoot();
  const saved = clock.t;
  try {
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.5));
    const real = realReadSeams();
    let flipped = false;
    const seams: ReadSeams = { ...real, read: async (fd, buf, pos, len) => { if (!flipped) { flipped = true; clock.t = new Date(2026, 6, 1, 0, 5).getTime(); } return real.read(fd, buf, pos, len); } };
    const sc = mk(root, { seams });
    const r1 = await sc.scan();
    assert.equal(r1.partial, true);
    assert.equal(r1.spend.size, 0, "a stale run reports nothing");
    const r2 = await sc.scan(); // now in July: the June reply is old, nothing counts, but it is a clean complete answer
    assert.equal(r2.month, "2026-07");
    assert.equal(r2.partial, false);
    assert.equal(r2.spend.size, 0);
  } finally { clock.t = saved; clean(root); }
});

test("[lc105] depth 8 is counted, depth 9 is not, and pi transcripts are skipped without partial", async () => {
  const root = makeRoot();
  try {
    put(root, "a/b/c/d/e/f/g/deep.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 0.4));
    put(root, "a/b/c/d/e/f/g/h/i/too.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + replyLine(NOW - HOUR, 9));
    put(root, "s/subagent-artifacts/sub_transcript.jsonl", '{"type":"transcript","timestamp":"2026-06-15T11:00:00.000Z"}\n');
    const r = await mk(root).scan();
    assert.equal(spendOf(r, "shop"), 0.4);
    assert.equal(r.partial, false);
  } finally { clean(root); }
});

test("[lc105 4] canonical shortcut: huge toolResult is no longer partial; huge assistant still is; role text never triggers it", async () => {
  const root = makeRoot();
  try {
    const hugeTool = piMessageLine("toolResult", NOW - HOUR, { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "x".repeat(1024 * 1024 + 100) }], isError: false });
    put(root, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + hugeTool + replyLine(NOW - 30 * MIN, 0.25));
    const r = await mk(root, { chunk: 37 }).scan();
    assert.equal(spendOf(r, "shop"), 0.25);
    assert.equal(r.partial, false, "a huge toolResult is head-handled, not lost");
  } finally { clean(root); }
  const root2 = makeRoot();
  try {
    const hugeAssistant = piMessageLine("assistant", NOW - HOUR, { provider: "p", model: "vendor/m", stopReason: "stop", usage: { cost: { total: 0.5 } }, content: [{ type: "text", text: "x".repeat(1024 * 1024 + 100) }] });
    put(root2, "s/a.jsonl", headerLine("/w", NOW - DAY) + markerLine("shop", NOW - DAY + MIN) + hugeAssistant + replyLine(NOW - 30 * MIN, 0.25));
    const r = await mk(root2).scan();
    assert.equal(spendOf(r, "shop"), 0.25, "the huge assistant line was skipped, not counted");
    assert.equal(r.partial, true, "a skipped assistant line is still degradation");
  } finally { clean(root2); }
});

test("[lc105 4] the shortcut gives the same spend as full parsing for mixed lines, and a role in the text does not hide a reply", async () => {
  const body = [
    headerLine("/w", NOW - DAY),
    markerLine("shop", NOW - DAY + MIN),
    piMessageLine("user", NOW - 2 * HOUR, { content: [{ type: "text", text: "hello" }] }),
    piMessageLine("toolResult", NOW - 90 * MIN, { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "result" }], isError: false }),
    piMessageLine("assistant", NOW - HOUR, { provider: "p", model: "vendor/m", stopReason: "stop", usage: { cost: { total: 0.4 } }, content: [{ type: "text", text: 'fake {"type":"message","id":"x","parentId":null,"timestamp":"2026-06-15T10:00:00.000Z","message":{"role":"user"}} role user' }] }),
    piMessageLine("assistant", NOW - 30 * MIN, { provider: "p", model: "vendor/m", stopReason: "stop", usage: { cost: { total: 0.6 } } }),
    JSON.stringify({ type: "message", note: "extra key before id", id: "x", parentId: null, timestamp: iso(NOW - 20 * MIN), message: { role: "assistant", usage: { cost: { total: 0.3 } } } }) + "\n",
  ];
  const run = async (space: boolean, chunk: number): Promise<{ spend: [string, number][]; partial: boolean }> => {
    const root = makeRoot();
    try {
      const text = body.map((l) => (space && l.startsWith('{"type":"message"') ? " " + l : l)).join("");
      put(root, "s/a.jsonl", text);
      const r = await mk(root, { chunk }).scan();
      return { spend: [...r.spend], partial: r.partial };
    } finally { clean(root); }
  };
  const canonical = await run(false, 11);
  const full = await run(true, 4096);
  assert.deepEqual(canonical, full);
  const spend = new Map(canonical.spend);
  assert.equal(spend.get("shop"), 1.3);
  assert.equal(canonical.partial, false);
});
