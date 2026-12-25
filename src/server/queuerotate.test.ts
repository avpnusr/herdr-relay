import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { encodeQueueEvent, foldQueue, isClosed, lastSent, openEntries, type QueueEvent, type QueueState } from "../shared/queue.ts";
import { appendIdeaLine } from "./ideasfile.ts";
import { appendQueue } from "./queuefile.ts";
import { archiveDir, rotateQueue } from "./queuerotate.ts";
import { add, randomLog, tmpQueue, WORKERS } from "./queuerotate.testhelp.ts";

const NOW = { threshold: 1, minGain: -Infinity }; // rotate whatever the size
const enc = (e: QueueEvent): string => encodeQueueEvent(e);
const logOf = (dir: string): string => join(dir, "shop.jsonl");
const put = (dir: string, events: QueueEvent[]): void => writeFileSync(logOf(dir), events.map(enc).join(""), { mode: 0o600 });
const fold = (dir: string): QueueState => foldQueue(readFileSync(logOf(dir), "utf8"), null);
const segments = (dir: string): string[] => (existsSync(archiveDir(dir, "shop")) ? readdirSync(archiveDir(dir, "shop")).sort() : []);

/** What delivery and the views decide from: it must be the same before and after. */
const openWork = (q: QueueState) => ({
  workers: WORKERS.map((w) => ({ open: openEntries(q, w), last: lastSent(q, w) })),
  assigns: q.assigns.filter((a) => !isClosed(a) && !a.dropped),
  holdAll: q.holdAll, holds: [...q.holds].sort(), waits: [...q.waits].sort(), asks: [...q.asks],
});

test("[lc98-w2] an append that lands in a file rotated away is written again into the live one", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const line = enc({ t: "hold", worker: "backend" });
  const res = appendIdeaLine(dir, "shop", line, "other", {
    follow: true,
    write: (fd, data) => { // the server rotates between our open and our write
      if (!existsSync(join(dir, "old"))) { renameSync(logOf(dir), join(dir, "old")); writeFileSync(logOf(dir), "", { mode: 0o600 }); }
      return writeSync(fd, data);
    },
  });
  assert.equal(res, "ok");
  assert.equal(readFileSync(logOf(dir), "utf8"), line);
});

test("[lc98-x2] a real rotation between the queue append's open and write loses nothing", (t) => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const real = fs.writeSync;
  let res: unknown;
  const mocked = t.mock.method(fs, "writeSync", ((...args: Parameters<typeof real>) => {
    if (res === undefined) { res = null; res = rotateQueue(dir, "shop", NOW); } // the server, right now
    return real(...args);
  }) as typeof real);
  syncBuiltinESMExports(); // named imports of node:fs follow the mock
  try {
    assert.equal(appendQueue(dir, "shop", add("00000002", "tests", "late", 2)), "ok");
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((res as { result: string }).result, "rotated");
  assert.deepEqual(openEntries(fold(dir), "tests").map((e) => e.task), ["late"]);
});

test("[lc98-w2] without follow (the ideas log) the append stays where it was opened", () => {
  const dir = tmpQueue();
  put(dir, []);
  appendIdeaLine(dir, "shop", "x\n", "other", { write: (fd, data) => { renameSync(logOf(dir), join(dir, "old")); writeFileSync(logOf(dir), "", { mode: 0o600 }); return writeSync(fd, data); } });
  assert.equal(readFileSync(logOf(dir), "utf8"), "");
});

test("[lc98-w2] random logs: open work is the same after rotation, over three rounds", () => {
  for (let seed = 1; seed <= 25; seed++) {
    const dir = tmpQueue();
    let all: QueueEvent[] = [];
    let live = "";
    for (let round = 0; round < 3; round++) {
      const next = randomLog(seed * 10 + round, 150, all);
      live += next.slice(all.length).map(enc).join("");
      all = next;
      writeFileSync(logOf(dir), live, { mode: 0o600 });
      const res = rotateQueue(dir, "shop", NOW);
      assert.equal(res.result, "rotated", `seed ${seed} round ${round}: ${JSON.stringify(res)}`);
      live = readFileSync(logOf(dir), "utf8");
      assert.deepEqual(openWork(fold(dir)), openWork(foldQueue(all.map(enc).join(""), null)), `seed ${seed} round ${round}`);
      assert.equal(fold(dir).skipped, 0);
    }
    assert.deepEqual(segments(dir), ["000001.jsonl", "000002.jsonl", "000003.jsonl"]);
  }
});

test("[lc98-w2] a worker whose last brief is done stays free although an older one never was", () => {
  const dir = tmpQueue();
  const events: QueueEvent[] = [
    add("00000001", "backend", "old", 1), { t: "sent", id: "00000001", ts: 2 }, { t: "drop", id: "00000001" },
    add("00000002", "backend", "new", 3), { t: "sent", id: "00000002", ts: 4 },
    { t: "done", task: "new", worker: "backend", by: "worker", ts: 5 },
    add("00000003", "backend", "next", 6),
  ];
  put(dir, events);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
  const q = fold(dir);
  assert.equal(lastSent(q, "backend")?.id, "00000002");
  assert.notEqual(lastSent(q, "backend")?.doneAt, undefined);
  assert.deepEqual(openEntries(q, "backend").map((e) => e.task), ["next"]);
});

test("[lc98-w2] only the newest 20 done assignments and the last progress stay in the live log", () => {
  const dir = tmpQueue();
  const events: QueueEvent[] = [];
  for (let i = 0; i < 30; i++) {
    events.push({ t: "assign", id: (i + 1).toString(16).padStart(8, "0"), task: `d${i}`, worker: "tests", from: "lead", by: "lead", kind: "task", title: "Done one", dir: "/p", ts: i * 10 });
    events.push({ t: "done", task: `d${i}`, worker: "tests", by: "worker", ts: i * 10 + 1 });
  }
  events.push({ t: "assign", id: "000000ff", task: "open", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Open one", dir: "/p", ts: 1000 });
  for (let i = 1; i <= 50; i++) events.push({ t: "progress", task: "open", worker: "backend", label: `step ${i}`, done: i, total: 50, ts: 1000 + i });
  put(dir, events);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
  const q = fold(dir);
  assert.deepEqual(q.assigns.map((a) => a.task), [...Array.from({ length: 20 }, (_, i) => `d${i + 10}`), "open"]);
  assert.equal(q.assigns.at(-1)!.progress?.label, "step 50");
  assert.equal(readFileSync(logOf(dir), "utf8").split("\n").filter((l) => l.includes('"progress"')).length, 1);
});

test("[lc98-w2] a progress report older than the delivery does not block rotation", () => {
  const dir = tmpQueue();
  put(dir, [
    add("00000001", "backend", "a", 1, "A"),
    { t: "progress", task: "a", worker: "backend", label: "queued yet", ts: 900 }, // ignored: not sent
    { t: "sent", id: "00000001", ts: 10 },
    { t: "progress", task: "a", worker: "backend", label: "real", ts: 20 },
  ]);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
  assert.equal(fold(dir).assigns[0]!.progress?.label, "real");
});

test("[lc98-w2] below the threshold, or with nothing to gain, nothing changes", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const before = readFileSync(logOf(dir), "utf8");
  assert.equal(rotateQueue(dir, "shop").result, "below");
  assert.equal(rotateQueue(dir, "shop", { threshold: 1 }).result, "no_gain", "open work only: a segment per tick otherwise");
  assert.equal(readFileSync(logOf(dir), "utf8"), before);
  assert.deepEqual(segments(dir), []);
  assert.equal(rotateQueue(tmpQueue(), "shop", NOW).result, "below", "no log at all");
});

test("[lc98-w2] the defaults rotate a real-size log at 384 KiB into private files", () => {
  const dir = tmpQueue();
  const events: QueueEvent[] = [];
  let size = 0;
  for (let i = 0; size < 390 * 1024; i++) {
    const task = `t${i}`, id = (i + 1).toString(16).padStart(8, "0");
    const three: QueueEvent[] = [add(id, "backend", task, i, "Title"), { t: "sent", id, ts: i }, { t: "done", task, worker: "backend", by: "worker", ts: i }];
    events.push(...three);
    size += three.map(enc).join("").length;
  }
  put(dir, events);
  const res = rotateQueue(dir, "shop");
  assert.equal(res.result, "rotated");
  assert.ok(statSync(logOf(dir)).size < 16 * 1024);
  assert.equal(statSync(logOf(dir)).mode & 0o777, 0o600);
  const seg = join(archiveDir(dir, "shop"), "000001.jsonl");
  assert.equal(statSync(seg).mode & 0o777, 0o600);
  assert.equal(statSync(archiveDir(dir, "shop")).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "archive")).mode & 0o777, 0o700);
  assert.equal(readFileSync(seg, "utf8"), events.map(enc).join(""), "the segment is the old log, byte for byte");
});

test("[lc98-w2] a crash at any step loses nothing and the next run finishes the job", () => {
  for (const at of ["temp", "link", "rename"] as const) {
    const dir = tmpQueue();
    const events = randomLog(7, 200);
    put(dir, events);
    const want = openWork(fold(dir));
    const res = rotateQueue(dir, "shop", { ...NOW, step: (s) => { if (s === at) throw new Error("crash"); } });
    assert.equal(res.result, "failed", at);
    assert.deepEqual(openWork(fold(dir)), want, `after a crash at ${at}`);
    writeFileSync(join(dir, ".shop.rotate.tmp"), "half", { mode: 0o600 }); // what a real kill leaves behind
    assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated", at);
    assert.deepEqual(openWork(fold(dir)), want, `after the next run, ${at}`);
    assert.equal(existsSync(join(dir, ".shop.rotate.tmp")), false);
    const inos = segments(dir).map((n) => statSync(join(archiveDir(dir, "shop"), n)).ino);
    assert.equal(inos.includes(statSync(logOf(dir)).ino), false, "no segment is the live file");
    assert.equal(segments(dir).length, at === "rename" ? 2 : 1, at);
  }
});

test("[lc98-w2] lines written while rotating reach the new live log, also from an old writer", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  appendFileSync(logOf(dir), '{"t":"ho'); // a write in flight at the moment of the read
  const res = rotateQueue(dir, "shop", { ...NOW, step: (s) => {
    if (s === "link") appendFileSync(logOf(dir), 'ld","worker":"backend"}\n' + enc(add("00000002", "tests", "late", 2))); // no inode check: an old CLI
  } });
  assert.equal(res.result, "rotated");
  const q = fold(dir);
  assert.equal(q.holds.has("backend"), true);
  assert.deepEqual(openEntries(q, "tests").map((e) => e.task), ["late"]);
});

test("[lc98-x2] a log that grew since the read is left as it is, for the next run", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const late = enc(add("00000002", "tests", "late", 2));
  const before = readFileSync(logOf(dir), "utf8");
  const res = rotateQueue(dir, "shop", { ...NOW, step: (s) => { if (s === "temp") appendFileSync(logOf(dir), late); } });
  assert.deepEqual(res, { result: "busy" });
  assert.equal(readFileSync(logOf(dir), "utf8"), before + late);
  assert.deepEqual(segments(dir), []);
  assert.equal(existsSync(join(dir, ".shop.rotate.tmp")), false);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
  assert.deepEqual(openEntries(fold(dir), "tests").map((e) => e.task), ["late"]);
});

test("[lc98-r2] a line written during the folder sync: busy, no segment left", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const late = enc(add("00000002", "tests", "late", 2));
  const before = readFileSync(logOf(dir), "utf8");
  const res = rotateQueue(dir, "shop", { ...NOW, step: (s) => { if (s === "synced") appendFileSync(logOf(dir), late); } });
  assert.deepEqual(res, { result: "busy" });
  assert.equal(readFileSync(logOf(dir), "utf8"), before + late);
  assert.deepEqual(segments(dir), []);
  assert.equal(existsSync(join(dir, ".shop.rotate.tmp")), false);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
  assert.deepEqual(openEntries(fold(dir), "tests").map((e) => e.task), ["late"]);
});
test("[lc98-x2] a failure after the rename still has the late lines in the live log and says why: late", () => {
  const dir = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const res = rotateQueue(dir, "shop", { ...NOW, step: (s) => {
    if (s === "link") appendFileSync(logOf(dir), enc(add("00000002", "tests", "late", 2))); // an old CLI, after the size check
    if (s === "rename") throw new Error("crash");
  } });
  assert.deepEqual(res, { result: "failed", why: "late" });
  assert.deepEqual(openEntries(fold(dir), "tests").map((e) => e.task), ["late"]);
});

test("[lc98-w2] symlinks and loose folders are refused, the log is left alone", () => {
  const dir = tmpQueue();
  const elsewhere = tmpQueue();
  put(dir, [add("00000001", "backend", "a", 1)]);
  const before = readFileSync(logOf(dir), "utf8");
  symlinkSync(elsewhere, join(dir, "archive"));
  assert.equal(rotateQueue(dir, "shop", NOW).result, "failed");
  rmSync(join(dir, "archive"));
  mkdirSync(join(dir, "archive"), { mode: 0o700 });
  chmodSync(join(dir, "archive"), 0o755);
  assert.equal(rotateQueue(dir, "shop", NOW).result, "failed");
  assert.equal(readFileSync(logOf(dir), "utf8"), before);
  assert.deepEqual(readdirSync(elsewhere), []);

  const link = tmpQueue();
  writeFileSync(join(elsewhere, "real"), before, { mode: 0o600 });
  symlinkSync(join(elsewhere, "real"), logOf(link));
  assert.equal(rotateQueue(link, "shop", NOW).result, "failed");
  assert.equal(readFileSync(join(elsewhere, "real"), "utf8"), before);

  const foreign = tmpQueue();
  put(foreign, [add("00000001", "backend", "a", 1)]);
  assert.equal(rotateQueue(foreign, "shop", { ...NOW, uid: (process.getuid?.() ?? 0) + 1 }).result, "failed");
  assert.equal(readFileSync(logOf(foreign), "utf8"), before);
});

test("[lc98-w2] a second process appending 1000 lines during rotations loses none", async () => {
  const dir = tmpQueue();
  put(dir, []);
  const script = `
    import { appendQueue } from ${JSON.stringify(new URL("./queuefile.ts", import.meta.url).href)};
    for (let i = 1; i <= 1000; i++) {
      const id = i.toString(16).padStart(8, "0");
      if (appendQueue(${JSON.stringify(dir)}, "shop", { t: "add", id, worker: "backend", task: "t" + i, brief: "/p/.herdr-team/briefs/t.md", dir: "/p", by: "lead", ts: i }) !== "ok") process.exit(2);
      if (i % 20 === 0) await new Promise((r) => setTimeout(r, 100));
    }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "inherit"] });
  let code: number | null | undefined;
  child.on("exit", (c) => { code = c; });
  let rotations = 0;
  while (code === undefined) {
    if (rotateQueue(dir, "shop", NOW).result === "rotated") rotations++;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(code, 0);
  assert.ok(rotations >= 20, `only ${rotations} rotations`);
  assert.equal(new Set(fold(dir).entries.map((e) => e.id)).size, 1000);
});
