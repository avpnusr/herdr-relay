// [lc54 B5a] The incremental scanner state of the work timeline: pi session files into
// per-file folded state, lanes() assembly in the snapshot. Real temp dirs, never the real
// home; counting/fake seams only where the test names them. No answer assembly here (B5b).
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { realReadSeams, type ReadSeams } from "./pisessionread.ts";
import { createTimelineScanner, type LaneData, type ScanSnapshot } from "./worktimeline.ts";

const MIN = 60_000;
const clock = { t: Date.now() };
const iso = (t: number): string => new Date(t).toISOString();
const T0 = Date.now() - 2 * 24 * 3_600_000; // 2 days ago: inside the 31-day prune window (an older T0 made pruneFold eat closed periods)

const makeRoot = (): string => tmpDir("pi-wtl-");
const clean = (root: string): void => { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); };
const put = (root: string, rel: string, content: string): string => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
};

const headerLine = (cwd: string, t: number, parent?: string): string =>
  JSON.stringify({ type: "session", timestamp: iso(t), cwd, ...(parent !== undefined ? { parentSession: parent } : {}) }) + "\n";
const userLine = (t: number): string => JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "user", text: "hi" } }) + "\n";
const stopLine = (t: number, usd = 0.1): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "assistant", stopReason: "stop", model: "vendor/m", usage: { cost: { total: usd } } } }) + "\n";
const sentLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom", customType: "intercom_sent", timestamp: iso(t), data: { to: "x", messageId: id } }) + "\n";
const recvLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom_message", customType: "intercom_message", timestamp: iso(t), details: { from: { name: "u" }, message: { id } } }) + "\n";
const nameLine = (name: string, t: number): string => JSON.stringify({ type: "session_info", name, timestamp: iso(t) }) + "\n";
const piMessageLine = (role: "user" | "toolResult" | "assistant", t: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "message", id: "11111111-1111-1111-1111-111111111111", parentId: null, timestamp: iso(t), message: { role, ...extra } }) + "\n";
const piAssistant = (t: number, usd: number, text?: string): string =>
  piMessageLine("assistant", t, { provider: "p", model: "vendor/m", stopReason: "stop", usage: { cost: { total: usd } }, ...(text !== undefined ? { content: [{ type: "text", text }] } : {}) });

const counterSeam = (): { s: ReadSeams; bytes: () => number; readdirs: () => number } => {
  let readBytes = 0;
  let readdirs = 0;
  const real = realReadSeams();
  const s: ReadSeams = {
    ...real,
    readdir: async (d) => { readdirs++; return real.readdir(d); },
    read: async (fd, buf, pos, len) => { const r = await real.read(fd, buf, pos, len); readBytes += r.bytes; return r; },
  };
  return { s, bytes: () => readBytes, readdirs: () => readdirs };
};

const mk = (root: string, o?: { seams?: ReadSeams; byteBudget?: number; chunk?: number; periodsMax?: number; statesMax?: number }) =>
  createTimelineScanner({ root, seams: o?.seams ?? realReadSeams(), now: () => clock.t, ...(o?.byteBudget !== undefined ? { byteBudget: o.byteBudget } : {}), ...(o?.chunk !== undefined ? { chunk: o.chunk } : {}), ...(o?.periodsMax !== undefined ? { periodsMax: o.periodsMax } : {}), ...(o?.statesMax !== undefined ? { statesMax: o.statesMax } : {}) });

const laneOf = (snap: ScanSnapshot, role: string): LaneData | undefined =>
  snap.lanes.find((l) => l.id.role === role);

test("handoff: a lead and a backend file of group g give two lanes, the sent id on one and the recv id on the other", async () => {
  const root = makeRoot();
  try {
    put(root, "s/lead.jsonl", headerLine("/g", T0) + nameLine("g.lead", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + sentLine(T0 + 3 * MIN, "hand-1"));
    put(root, "s/backend.jsonl", headerLine("/g", T0) + nameLine("g.backend", T0) + recvLine(T0 + 4 * MIN, "hand-1") + userLine(T0 + 5 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 2);
    assert.equal(snap.partial, false);
    assert.equal(snap.reading, false);
    const lead = laneOf(snap, "lead");
    const backend = laneOf(snap, "backend");
    assert.ok(lead && backend);
    assert.deepEqual(lead.sent.get("hand-1"), T0 + 3 * MIN);
    assert.equal(lead.recv.size, 0);
    assert.deepEqual(backend.recv.get("hand-1"), T0 + 4 * MIN);
    assert.equal(backend.sent.size, 0);
    assert.ok(lead.periods.length >= 1 && lead.periods[0].n >= 1, "the lead folded its reply");
  } finally { clean(root); }
});

test("the same name in two files merges into ONE lane", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    put(root, "s/b.jsonl", headerLine("/g", T0) + nameLine("t.a", T0 + 10 * MIN) + userLine(T0 + 20 * MIN) + stopLine(T0 + 21 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 1);
    assert.deepEqual(snap.lanes[0].id, { group: "t", role: "a" });
    assert.equal(snap.lanes[0].periods.length, 2, "both files' periods are in the lane");
  } finally { clean(root); }
});

test("an unnamed file and a team file with the same group label stay TWO lanes", async () => {
  const root = makeRoot();
  try {
    put(root, "s/plain.jsonl", headerLine("/x/scan-group", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    put(root, "s/team.jsonl", headerLine("/g", T0) + nameLine("scan-group.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 2);
    const plain = snap.lanes.find((l) => l.id.plain === true);
    const team = snap.lanes.find((l) => l.id.plain === undefined);
    assert.ok(plain && team);
    assert.deepEqual(plain.id, { group: "scan-group", role: "pi", plain: true });
    assert.deepEqual(team.id, { group: "scan-group", role: "a" });
  } finally { clean(root); }
});

test("the LAST session_info name wins", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("old.a", T0) + userLine(T0 + MIN) + nameLine("new.b", T0 + 2 * MIN) + stopLine(T0 + 3 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 1);
    assert.deepEqual(snap.lanes[0].id, { group: "new", role: "b" });
  } finally { clean(root); }
});

test("incremental: an append reads only the new bytes and the periods extend", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN));
    const cs = counterSeam();
    const sc = mk(root, { seams: cs.s });
    const r1 = await sc.scan();
    const after1 = cs.bytes();
    assert.ok(after1 > 0, "positive control: the first scan read bytes");
    const append = stopLine(T0 + 2 * MIN);
    appendFileSync(p, append);
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.ok(cs.bytes() - after1 <= append.length + 16, `only the appended bytes were read (${cs.bytes() - after1})`);
    const before = r1.lanes[0].periods;
    const after = r2.lanes[0].periods;
    assert.equal(after[after.length - 1].n, before[before.length - 1].n + 1, "the new reply is folded in");
    assert.ok(after[after.length - 1].e > before[before.length - 1].e, "the period extended");
  } finally { clean(root); }
});

test("a smaller file restarts from scratch: the old periods are gone", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + stopLine(T0 + 3 * MIN));
    const sc = mk(root);
    const r1 = await sc.scan();
    assert.equal(r1.lanes[0].periods[0].n, 2);
    writeFileSync(p, headerLine("/g", T0) + nameLine("t.a", T0) + stopLine(T0 + 2 * MIN)); // shrank + rewritten
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.equal(r2.lanes[0].periods[0].n, 1, "the restart forgot the old sums");
  } finally { clean(root); }
});

test("a dead header is remembered: not re-read on the next scan", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", "zzz\n" + userLine(T0));
    const cs = counterSeam();
    const sc = mk(root, { seams: cs.s });
    const r1 = await sc.scan();
    assert.equal(r1.lanes.length, 0);
    const after1 = cs.bytes();
    assert.ok(after1 > 0);
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.equal(cs.bytes() - after1, 0, "the dead file is skipped, not re-read");
    assert.equal(r2.lanes.length, 0);
    assert.equal(r2.partial, false, "a dead header is a skip, not a degradation");
  } finally { clean(root); }
});

test("a fork file ignores copied history (entries before the header timestamp)", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/g", T0 + 10 * MIN, "parent-xyz") + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + userLine(T0 + 11 * MIN) + stopLine(T0 + 12 * MIN));
    const snap = await mk(root).scan();
    const ps = snap.lanes[0].periods;
    const n = ps.reduce((a, p) => a + p.n, 0);
    assert.equal(n, 1, "only the reply after the fork timestamp counts");
    assert.ok(ps.every((p) => p.s >= T0 + 10 * MIN), "no period starts before the fork");
  } finally { clean(root); }
});

test("a giant line is counted in skipped and partial stays false", async () => {
  const root = makeRoot();
  try {
    const giant = JSON.stringify({ type: "message", timestamp: iso(T0 + MIN), message: { role: "user", pad: "x".repeat(1100 * 1024) } }) + "\n";
    put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0) + giant + stopLine(T0 + 2 * MIN));
    const snap = await mk(root).scan();
    assert.ok(snap.skipped >= 1, "the giant line was counted");
    assert.equal(snap.partial, false, "one skipped line never sets partial");
    assert.equal(snap.lanes[0].periods[0].n, 1, "the good lines still folded");
  } finally { clean(root); }
});

test("the walk cap sets partial", async () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 1001; i++) put(root, `many/f${String(i).padStart(4, "0")}.jsonl`, headerLine(`/dir${i}`, T0) + nameLine(`d${i}.a`, T0));
    const snap = await mk(root).scan();
    assert.equal(snap.partial, true, "1001 files > 1000: partial");
    assert.equal(snap.lanes.length, 1000, "the counted part is still returned");
  } finally { clean(root); }
});

test("[lc109] the total retained periods cap drops the oldest periods across files and sets partial", async () => {
  const root = makeRoot();
  try {
    const exch = (t: number): string => userLine(t) + stopLine(t + MIN);
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + exch(T0 + MIN) + exch(T0 + 20 * MIN));
    put(root, "s/b.jsonl", headerLine("/h", T0) + nameLine("h.b", T0) + exch(T0 + 40 * MIN) + exch(T0 + 60 * MIN));
    const sc = mk(root, { periodsMax: 3 });
    const snap = await sc.scan();
    assert.equal(snap.partial, true, "the cap cut periods");
    const a = laneOf(snap, "a");
    const b = laneOf(snap, "b");
    assert.ok(a && b);
    assert.equal(a.periods.length, 1, "a lost its oldest period");
    assert.equal(a.periods[0]!.s, T0 + 20 * MIN, "a kept the newer period");
    assert.equal(b.periods.length, 2, "b's newer periods stay");
    assert.equal(a.periods.length + b.periods.length, 3, "total retained periods <= cap");
    clock.t += 6_000;
    assert.equal((await sc.scan()).partial, true, "the cut stays partial on the unchanged repeat");
  } finally { clean(root); }
});

test("[lc109] the tracked-file-state cap bounds states, keeps within the cap and sets partial", async () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 3; i++) put(root, `s/f${i}.jsonl`, headerLine(`/d${i}`, T0) + nameLine(`d${i}.a`, T0) + userLine(T0 + MIN));
    const snap = await mk(root, { statesMax: 2 }).scan();
    assert.equal(snap.partial, true, "states over the cap set partial");
    assert.equal(snap.lanes.length, 2, "only statesMax file states are tracked");
  } finally { clean(root); }
});

test("[lc109] the state cap still bounds states when the walk was partial", async () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 1001; i++) put(root, `many/f${String(i).padStart(4, "0")}.jsonl`, headerLine(`/dir${i}`, T0) + nameLine(`d${i}.a`, T0) + userLine(T0 + MIN));
    const snap = await mk(root, { statesMax: 2 }).scan();
    assert.equal(snap.partial, true, "partial walk and state cap");
    assert.equal(snap.lanes.length, 2, "states are still bounded");
  } finally { clean(root); }
});

test("[lc109 2b] default retained period cap is 300_000", () => {
  const src = readFileSync(new URL("./worktimeline.ts", import.meta.url), "utf8");
  assert.match(src, /const PERIODS_MAX = 300_000;/, "a 1.5M-period cap does not fit the 1G service");
});

test("a small byteBudget: scan 1 reads, repeated scans reach reading false with the same lanes as a one-shot scan", async () => {
  const root = makeRoot();
  try {
    let body = headerLine("/g", T0) + nameLine("t.a", T0);
    for (let i = 1; i <= 12; i++) body += userLine(T0 + i * MIN) + stopLine(T0 + i * MIN + 30_000);
    put(root, "s/f.jsonl", body);
    const slow = mk(root, { byteBudget: 300, chunk: 64 }); // a small chunk: only then can the budget stop mid-file
    let snap: ScanSnapshot | undefined;
    for (let i = 0; i < 30; i++) {
      snap = await slow.scan();
      if (!snap.reading) break;
      clock.t += 6_000; // past the cache
    }
    assert.ok(snap !== undefined);
    assert.equal(snap.reading, false, "the repeated scans caught up");
    assert.ok(snap.lanes[0].periods[0].n >= 1);
    // the one-shot comparison
    clock.t += 6_000;
    const root2 = makeRoot();
    try {
      put(root2, "s/f.jsonl", body);
      const big = await mk(root2).scan();
      assert.deepEqual(JSON.parse(JSON.stringify(snap.lanes)), JSON.parse(JSON.stringify(big.lanes)), "the same lanes, budget or not");
    } finally { clean(root2); }
  } finally { clean(root); }
});

test("a deleted file leaves the state (and the lanes) after a completed scan", async () => {
  const root = makeRoot();
  try {
    const p = put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const sc = mk(root);
    const r1 = await sc.scan();
    assert.equal(r1.lanes.length, 1);
    unlinkSync(p);
    clock.t += 6_000;
    const r2 = await sc.scan();
    assert.equal(r2.lanes.length, 0, "the lane is gone with the file");
  } finally { clean(root); }
});

test("a foreign uid (fake seam) and a symlink are ignored", async () => {
  const root = makeRoot();
  try {
    const real = put(root, "s/real.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    symlinkSync(real, join(root, "s/link.jsonl"));
    const realSeams = realReadSeams();
    const foreign: ReadSeams = {
      ...realSeams,
      lstat: async (p2) => p2.endsWith("real.jsonl") ? { ...(await realSeams.lstat(p2)), uid: 999_999 } : realSeams.lstat(p2),
    };
    const snap = await mk(root, { seams: foreign }).scan();
    assert.equal(snap.lanes.length, 0, "a foreign-uid file is not ours to read");
    assert.equal(snap.partial, false, "a skipped foreign file is no degradation");
  } finally { clean(root); }
});

test("no snapshot field contains the temp dir path", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/x/somewhere", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + sentLine(T0 + 3 * MIN, "id-1"));
    const snap = await mk(root).scan();
    const flat = JSON.stringify(snap, (_k, v) => v instanceof Map ? Object.fromEntries(v) : v);
    assert.equal(flat.includes(root), false, "no path in the snapshot");
    assert.equal(flat.includes(tmpdir()), false, "not even a prefix of it");
  } finally { clean(root); }
});

test("a duplicate intercom id is first-wins", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + sentLine(T0 + MIN, "dup-1") + sentLine(T0 + 2 * MIN, "dup-1"));
    const snap = await mk(root).scan();
    assert.deepEqual(snap.lanes[0].sent.get("dup-1"), T0 + MIN);
    assert.equal(snap.lanes[0].sent.size, 1);
  } finally { clean(root); }
});

test("the 5 s cache and one scan in flight", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const cs = counterSeam();
    const sc = mk(root, { seams: cs.s });
    const r1 = await sc.scan();
    const walks1 = cs.readdirs();
    const r2 = await sc.scan(); // within the cache window
    assert.equal(cs.readdirs(), walks1, "the cache answered, no second walk");
    assert.equal(r2, r1, "the cached snapshot object");
    clock.t += 6_000;
    // one in flight: a blocking read seam holds scan 1; scan 2 gets the SAME promise
    let gate: (() => void) | undefined;
    let blocked = false;
    const real = realReadSeams(); // handles are per instance: proxy ONE instance
    const blocking: ReadSeams = {
      ...real,
      read: async (fd, buf, pos, len) => {
        if (!blocked) { blocked = true; await new Promise<void>((r) => { gate = r; }); } // the FIRST read blocks
        return real.read(fd, buf, pos, len);
      },
    };
    const sc2 = mk(root, { seams: blocking });
    const p1 = sc2.scan();
    const p2 = sc2.scan();
    assert.equal(p2, p1, "the same in-flight promise");
    const deadline = Date.now() + 2_000;
    while (!blocked && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5)); // wait until the scan is inside the read seam
    assert.ok(blocked, "positive control: the scan really blocks in the read seam");
    gate?.();
    await p1;
  } finally { clean(root); }
});

test("a file at depth 3 is never counted (walk depth 2)", async () => {
  const root = makeRoot();
  try {
    put(root, "s/f.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    put(root, "s/run-1/deep.jsonl", headerLine("/deep", T0) + nameLine("d.e", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 1, "only the depth-2 file counts");
    assert.equal(snap.lanes[0].id.group, "t");
  } finally { clean(root); }
});

test("the byte budget is shared across files: a small budget needs several scans, and every scan makes progress until both files are read", async () => {
  const root = makeRoot();
  try {
    const f1 = headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN);
    put(root, "s/one.jsonl", f1);
    put(root, "s/two.jsonl", headerLine("/g", T0) + nameLine("t.b", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    // the budget stops a file at a line boundary (a live tail is re-read next time), so one scan
    // cannot read both files; the shared decrement means the rest waits for the next scans
    const sc = mk(root, { byteBudget: f1.length - 50, chunk: 64 });
    const snap1 = await sc.scan();
    assert.equal(snap1.reading, true, "the budget bit: something is still waiting");
    let snap = snap1;
    for (let i = 0; i < 10 && snap.reading; i++) {
      clock.t += 6_000;
      snap = await sc.scan();
    }
    assert.equal(snap.reading, false, "later scans catch up");
    assert.equal(snap.lanes.length, 2, "both files were read in the end");
  } finally { clean(root); }
});

test("a read error mid-file keeps the lines already folded and the next scan does not count them twice", async () => {
  const root = makeRoot();
  try {
    const lines = Array.from({ length: 6 }, (_, i) => stopLine(T0 + (i + 1) * 10_000, 1)).join("");
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.lead", T0) + lines);
    const real = realReadSeams();
    let calls = 0;
    let failOn = 8;
    const s: ReadSeams = { ...real, read: async (fd, buf, pos, len) => { if (++calls === failOn) throw new Error("boom"); return real.read(fd, buf, pos, len); } };
    const sc = mk(root, { seams: s, chunk: 100 });
    const r1 = await sc.scan();
    assert.equal(r1.partial, true);
    failOn = -1;
    clock.t += 6_000; // past the 5 s cache
    const r2 = await sc.scan();
    const n = laneOf(r2, "lead")!.periods.reduce((a, p) => a + p.n, 0);
    assert.equal(n, 6, "each reply is counted exactly once");
    assert.equal(r2.partial, false);
  } finally { clean(root); }
});

// ---- [lc54 B7] review + security fixes ----------------------------------------------------------------

test("B7.1: a cost:null line between two good lines folds both, no throw, no partial", async () => {
  const root = makeRoot();
  try {
    const nullCost = JSON.stringify({ type: "message", timestamp: iso(T0 + 90_000), message: { role: "assistant", stopReason: "stop", model: "vendor/m", usage: { cost: null } } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + nullCost + stopLine(T0 + 2 * MIN));
    const snap = await mk(root).scan();
    const lane = laneOf(snap, "a");
    assert.ok(lane, "the lane exists");
    assert.equal(lane.periods.length, 1);
    assert.equal(lane.periods[0].n, 2, "the null-cost line folds too (usd 0); the reply after it still counts");
    assert.ok(Math.abs(lane.periods[0].usd - 0.1) < 1e-9, "only the real stop contributes dollars");
    assert.equal(snap.partial, false, "a hostile money shape is not a degradation");
  } finally { clean(root); }
});

test("B7.2: a fork's copied recv does not become a link endpoint (only the real receiver has it)", async () => {
  const root = makeRoot();
  try {
    // the fork's header carries parentSession; its copied history contains a recv of hand-7
    // copied history sits BEFORE the fork point (the header's timestamp is when the fork was made)
    put(root, "s/fork.jsonl", headerLine("/g", T0, "parent-1") + nameLine("g.forkling", T0) + recvLine(T0 - MIN, "hand-7") + userLine(T0 + 2 * MIN));
    put(root, "s/be.jsonl", headerLine("/g", T0) + nameLine("g.backend", T0) + recvLine(T0 + 3 * MIN, "hand-7") + userLine(T0 + 4 * MIN));
    const snap = await mk(root).scan();
    const fork = laneOf(snap, "forkling");
    const be = laneOf(snap, "backend");
    assert.ok(fork && be);
    assert.equal(fork.recv.size, 0, "the copied recv is cut by the fork rule");
    assert.equal(be.recv.get("hand-7"), T0 + 3 * MIN, "the real receiver keeps it");
  } finally { clean(root); }
});

test("B7.3: one far-future entry does not clamp the later normal entries into one bar", async () => {
  const root = makeRoot();
  try {
    const far = JSON.stringify({ type: "message", timestamp: iso(T0 + 400 * 86_400_000), message: { role: "user", text: "corrupt" } }) + "\n";
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + far + userLine(T0 + 61 * MIN) + stopLine(T0 + 62 * MIN));
    const snap = await mk(root).scan();
    const lane = laneOf(snap, "a");
    assert.ok(lane);
    assert.equal(lane.periods.length, 2, "the two normal exchanges stay two periods");
    for (const p of lane.periods) assert.ok(p.e <= T0 + 62 * MIN + 60_000, "no period reaches into the far future");
  } finally { clean(root); }
});

test("B7.4: old sent/recv ids are purged after a scan; 600 ids keep only the newest 500", async () => {
  const root = makeRoot();
  try {
    const old: string[] = [];
    old.push(sentLine(T0 - 40 * 86_400_000, "old-id")); // far outside the 31-day window
    for (let i = 0; i < 600; i++) old.push(sentLine(T0 + i * 1000, `id-${i}`));
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + old.join(""));
    const snap = await mk(root).scan();
    const lane = laneOf(snap, "a");
    assert.ok(lane);
    assert.equal(lane.sent.size, 500, "the map cap is 500");
    assert.equal(lane.sent.has("old-id"), false, "the out-of-window id is purged");
    assert.equal(lane.sent.has("id-599"), true, "the newest survive");
    assert.equal(lane.sent.has("id-0"), false, "the oldest of 600 went");
  } finally { clean(root); }
});

test("B7.5: a budget-hogging first file does not starve the rest (rotation); a vanished file is purged in a budget-limited scan", async () => {
  const root = makeRoot();
  try {
    // file a grows every scan: it always eats the budget; file b sits behind it
    const bigA = (n: number): string => headerLine("/g", T0) + nameLine("g.a", T0) + Array.from({ length: n }, (_, i) => userLine(T0 + i * MIN) + stopLine(T0 + i * MIN + 30_000)).join("");
    put(root, "s/a.jsonl", bigA(40));
    put(root, "s/b.jsonl", headerLine("/h", T0) + nameLine("h.b", T0) + userLine(T0 + MIN));
    const budget = 1200; // less than file a's size: a alone can eat it
    const sc = mk(root, { byteBudget: budget, chunk: 256 });
    const s1 = await sc.scan();
    assert.equal(s1.partial, false);
    clock.t += 6_000;
    const growA = bigA(80); // a doubles: always bigger than the budget
    const pA = join(root, "s/a.jsonl");
    rmSync(pA); writeFileSync(pA, growA); // same inode: the scanner continues, a is never caught up
    const s2 = await sc.scan();
    const roles = (): string[] => s2.lanes.map((l) => l.id.group + "." + l.id.role).sort();
    assert.ok(roles().some((r) => r === "h.b"), `b is read despite a hogging the budget: ${roles().join(",")}`);
    // the vanished-file purge under a budget-limited scan
    rmSync(join(root, "s/b.jsonl"));
    clock.t += 6_000;
    const pB = growA; // keep growing a so the scan stays budget-limited
    rmSync(pA); writeFileSync(pA, pB + userLine(T0 + 200 * MIN));
    const s3 = await sc.scan();
    assert.equal(s3.lanes.some((l) => l.id.group === "h"), false, "b's state was purged although the scan ended on the budget");
  } finally { clean(root); }
});

test("[lc105] pi transcripts are skipped, not read as sessions", async () => {
  const root = makeRoot();
  try {
    put(root, "subagent-artifacts/abc_transcript.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const snap = await mk(root).scan();
    assert.equal(snap.lanes.length, 0);
    assert.equal(snap.partial, false);
  } finally { clean(root); }
});

test("[lc105 4] the shortcut gives the same timeline rows as full parsing for mixed lines; a role in the text does not hide a reply", async () => {
  const body = [
    headerLine("/g", T0), nameLine("t.a", T0),
    piMessageLine("user", T0 + MIN, { content: [{ type: "text", text: "hi" }] }),
    piMessageLine("toolResult", T0 + MIN + 10_000, { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "out" }], isError: false }),
    piAssistant(T0 + 2 * MIN, 0.4, 'fake {"type":"message","id":"x","parentId":null,"timestamp":"2026-06-15T10:00:00.000Z","message":{"role":"user"}} role user'),
    piAssistant(T0 + 3 * MIN, 0.6),
    userLine(T0 + 4 * MIN), stopLine(T0 + 5 * MIN, 0.2),
  ].join("");
  const run = async (space: boolean, chunk: number): Promise<{ lanes: unknown; partial: boolean; skipped: number }> => {
    const root = makeRoot();
    try {
      const text = space ? body.split("\n").map((l) => (l.startsWith('{"type":"message"') ? " " + l : l)).join("\n") : body;
      put(root, "s/f.jsonl", text);
      const snap = await mk(root, { chunk }).scan();
      return { lanes: JSON.parse(JSON.stringify(snap.lanes)), partial: snap.partial, skipped: snap.skipped };
    } finally { clean(root); }
  };
  const canonical = await run(false, 11);
  const full = await run(true, 65536);
  assert.deepEqual(canonical, full);
  assert.equal(canonical.partial, false);
  assert.equal(canonical.skipped, 0);
  const periods = (canonical.lanes as Array<{ periods: Array<{ n: number; usd: number }> }>)[0]!.periods;
  assert.equal(periods.reduce((a, p) => a + p.n, 0), 3, "both canonical assistant lines plus the noncanonical stop line");
  assert.equal(Math.round(periods.reduce((a, p) => a + p.usd, 0) * 100) / 100, 1.2);
});

test("[lc105 4] timeline: a huge canonical toolResult is head-handled without skipped; a huge assistant still counts skipped", async () => {
  const root = makeRoot();
  try {
    const hugeTool = piMessageLine("toolResult", T0 + MIN, { toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "x".repeat(1024 * 1024 + 100) }], isError: false });
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + hugeTool + piAssistant(T0 + 2 * MIN, 0.1));
    const snap = await mk(root, { chunk: 4096 }).scan();
    assert.equal(snap.skipped, 0, "head-handled lines are not counted skipped");
    assert.equal(laneOf(snap, "a")!.periods.reduce((a, p) => a + p.n, 0), 1);
  } finally { clean(root); }
  const root2 = makeRoot();
  try {
    const hugeAssistant = piAssistant(T0 + MIN, 0.5, "x".repeat(1024 * 1024 + 100));
    put(root2, "s/a.jsonl", headerLine("/g", T0) + nameLine("t.a", T0) + hugeAssistant + piAssistant(T0 + 2 * MIN, 0.1));
    const snap = await mk(root2).scan();
    assert.equal(snap.skipped, 1, "a huge assistant line is still counted skipped");
    assert.equal(laneOf(snap, "a")!.periods.reduce((a, p) => a + p.n, 0), 1, "only the short reply counts");
  } finally { clean(root2); }
});
