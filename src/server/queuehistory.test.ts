import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeQueueEvent, foldQueue, type Assign, type QueueEvent } from "../shared/queue.ts";
import { archiveDir, rotateQueue } from "./queuerotate.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { randomLog, tmpQueue } from "./queuerotate.testhelp.ts";

const NOW = { threshold: 1, minGain: -Infinity };
const logOf = (dir: string): string => join(dir, "shop.jsonl");
const enc = (e: QueueEvent): string => encodeQueueEvent(e);
const byId = (a: Assign[]): Assign[] => [...a].sort((x, y) => (x.id < y.id ? -1 : 1));
const rec = (i: number): QueueEvent =>
  ({ t: "assign", id: i.toString(16).padStart(8, "0"), task: `d${i}`, worker: "tests", from: "lead", by: "lead", kind: "task", title: "One", dir: "/p", ts: i * 10 });
const done = (i: number): QueueEvent => ({ t: "done", task: `d${i}`, worker: "tests", by: "worker", ts: i * 10 + 1 });
const range = (a: number, b: number): string => Array.from({ length: b - a }, (_, i) => enc(rec(a + i)) + enc(done(a + i))).join("");

test("[lc98-w2] history after rotation equals the fold of the whole log, past the 400 cap", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), range(1, 600), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), range(600, 700));
  rotateQueue(dir, "shop", NOW);
  const h = await createQueueHistory({ dir })("shop");
  assert.equal(h.incomplete, false);
  assert.deepEqual(h.assigns, foldQueue(range(1, 700), null).assigns);
});

test("[lc98-w2] random logs: history holds every assignment as the unrotated fold does", async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const dir = tmpQueue();
    const text = randomLog(seed, 300).map(enc).join("");
    writeFileSync(logOf(dir), text, { mode: 0o600 });
    assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
    const h = await createQueueHistory({ dir })("shop");
    assert.deepEqual(byId(h.assigns), byId(foldQueue(text, null).assigns), `seed ${seed}`);
  }
});

test("[lc98-w2] amends, late files and cancels written after archiving are applied in order, once", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  const file = (size: number) => ({ name: "r.md", sha: "b".repeat(64), size });
  const late = (id: string, size: number, ts: number): QueueEvent =>
    ({ t: "deliver", id, task: "d1", worker: "tests", a: "00000001", files: [file(size)], by: "worker", dir: "/p", ts, late: true });
  appendFileSync(logOf(dir), enc({ t: "amend", id: "00000001", ts: 1, title: "First", mission: "alpha" }) + enc(late("000000aa", 1, 2)) + enc(late("000000aa", 1, 2)));
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), enc({ t: "amend", id: "00000001", ts: 3, title: "Second" }) + enc(late("000000bb", 2, 4)));
  const a = (await createQueueHistory({ dir })("shop")).assigns.find((x) => x.id === "00000001")!;
  assert.equal(a.title, "Second");
  assert.equal(a.mission, "alpha");
  assert.deepEqual(a.files, [file(2)]);
  assert.deepEqual(a.deliveries?.map((d) => d.ts), [2, 4], "the replayed line counts once");
});

test("[lc98-w2] a late file line repeated into the next log counts once for an archived assignment", async () => {
  const dir = tmpQueue();
  const line = enc({ t: "deliver", id: "000000aa", task: "d1", worker: "tests", a: "00000001", files: [{ name: "r.md", sha: "b".repeat(64), size: 1 }], by: "worker", dir: "/p", ts: 2 });
  writeFileSync(logOf(dir), range(1, 40) + line, { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), line); // the writer's repeat after the rename
  const a = (await createQueueHistory({ dir })("shop")).assigns.find((x) => x.id === "00000001")!;
  assert.equal(a.deliveries?.length, 1);
});

test("[lc98-x2] random logs: history still equals the unrotated fold after several rotations", async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const dir = tmpQueue();
    const read = createQueueHistory({ dir }); // one reader, so its cache lives across rotations
    let all: QueueEvent[] = [];
    for (let round = 0; round < 4; round++) {
      const next = randomLog(seed * 10 + round, 120, all);
      appendFileSync(logOf(dir), next.slice(all.length).map(enc).join(""), { mode: 0o600 });
      all = next;
      assert.equal(rotateQueue(dir, "shop", NOW).result, "rotated");
      const want = foldQueue(all.map(enc).join(""), null).assigns;
      assert.deepEqual(byId((await read("shop")).assigns), byId(want), `seed ${seed} round ${round}`);
    }
  }
});

test("[lc98-x2] a cancel written after archiving counts only for work that was not done", async () => {
  const dir = tmpQueue();
  const dropped = [
    enc({ t: "add", id: "000000d1", worker: "tests", task: "gone", brief: "/p/.herdr-team/briefs/gone.md", dir: "/p", by: "lead", ts: 1, title: "Gone" }),
    enc({ t: "drop", id: "000000d1" }),
    // the latest entry is kept in the live log; this one makes "gone" archived
    enc({ t: "add", id: "000000d2", worker: "tests", task: "next", brief: "/p/.herdr-team/briefs/next.md", dir: "/p", by: "lead", ts: 2 }),
  ].join("");
  writeFileSync(logOf(dir), dropped + range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  assert.doesNotMatch(readFileSync(logOf(dir), "utf8"), /gone|"d1"/, "both targets are archived");
  appendFileSync(logOf(dir), enc({ t: "cancel", id: "00000001", ts: 9000, final: true }) + enc({ t: "cancel", id: "000000d1", ts: 9001 }));
  const all = (await createQueueHistory({ dir })("shop")).assigns;
  const done1 = all.find((x) => x.id === "00000001")!;
  assert.equal(done1.cancelTs, undefined);
  assert.equal(done1.cancelFinal, undefined);
  assert.equal(all.find((x) => x.id === "000000d1")!.cancelTs, 9001);
});

test("[lc98-x2] unreadable lines in a segment are counted and make the history incomplete", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), "garbage\n" + range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), '{"t":"from-a-newer-version"}\n' + range(40, 80));
  rotateQueue(dir, "shop", NOW);
  const h = await createQueueHistory({ dir })("shop");
  assert.equal(h.skipped, 2);
  assert.equal(h.incomplete, true);
  assert.equal(h.assigns.length, 79);
});

test("[lc98-w2] segments are parsed once, one per turn; the cached ones are not changed by a read", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), range(40, 80));
  rotateQueue(dir, "shop", NOW);
  let turns = 0;
  const read = createQueueHistory({ dir, turn: async () => { turns++; } });
  const first = await read("shop");
  assert.equal(turns, 2);
  first.assigns[0]!.title = "changed by the caller";
  appendFileSync(logOf(dir), enc({ t: "amend", id: "00000001", ts: 1, mission: "alpha" }));
  assert.equal((await read("shop")).assigns[0]!.mission, "alpha");
  assert.equal(turns, 2);
  const last = await createQueueHistory({ dir })("shop");
  assert.equal(last.assigns[0]!.title, "One");
});

test("[lc98-w2] an unreadable segment or folder says incomplete and keeps the rest", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), range(40, 80));
  rotateQueue(dir, "shop", NOW);
  const read = createQueueHistory({ dir });
  const seg = join(archiveDir(dir, "shop"), "000001.jsonl");
  rmSync(seg);
  symlinkSync(logOf(dir), seg);
  const h = await read("shop");
  assert.equal(h.incomplete, true);
  assert.ok(h.assigns.length >= 40);
  rmSync(seg);
  mkdirSync(seg);
  assert.equal((await read("shop")).incomplete, true);
  chmodSync(archiveDir(dir, "shop"), 0o755);
  const loose = await read("shop");
  assert.equal(loose.incomplete, true);
  assert.equal(loose.assigns.length, 20, "the live log still answers");
});

test("[lc98-w2] a segment that is still the live file (crash) is not applied twice", async () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), enc(rec(1)) + enc({ t: "deliver", id: "000000aa", task: "d1", worker: "tests", a: "00000001", files: [{ name: "r.md", sha: "b".repeat(64), size: 1 }], by: "worker", dir: "/p", ts: 2 }), { mode: 0o600 });
  rotateQueue(dir, "shop", { ...NOW, step: (s) => { if (s === "link") throw new Error("crash"); } });
  assert.equal(statSync(join(archiveDir(dir, "shop"), "000001.jsonl")).ino, statSync(logOf(dir)).ino);
  const h = await createQueueHistory({ dir })("shop");
  assert.equal(h.incomplete, false);
  assert.equal(h.assigns[0]!.deliveries?.length, 1);
});

test("[lc98-w2] no archive and no log is an empty, complete history", async () => {
  assert.deepEqual(await createQueueHistory({ dir: tmpQueue() })("shop"), { assigns: [], incomplete: false, skipped: 0, readFailed: false, texts: [] });
  assert.deepEqual(await createQueueHistory({ dir: tmpQueue() })("../x"), { assigns: [], incomplete: true, skipped: 0, readFailed: true, texts: [] });
});

test("[lc98-w4e] readSync matches the async history and texts holds every raw line (segments + live)", async () => {
  const dir = tmpQueue();
  const text1 = range(1, 10);
  writeFileSync(logOf(dir), text1, { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  const text2 = range(10, 40);
  appendFileSync(logOf(dir), text2, { mode: 0o600 });
  const reader = createQueueHistory({ dir });
  const sync = reader.readSync("shop");
  const asyncH = await reader("shop");
  assert.deepEqual(sync.assigns.map((a) => a.id), asyncH.assigns.map((a) => a.id));
  assert.equal(sync.skipped, 0);
  assert.equal(sync.incomplete, false);
  assert.ok(sync.texts.length >= 2);
  assert.equal(sync.texts[0], text1);
  assert.ok(sync.texts.some((t) => t.includes(text2.slice(0, 200))));
  assert.equal(sync.texts.join("").includes(text1) && sync.texts.join("").includes(text2), true);
  assert.equal(reader.readSync("ghost").texts.join(""), "");
});

test("[lc98-x7 R55] an amend pri:null after rotation clears the priority of an archived assignment", async () => {
  const dir = tmpQueue();
  const line = (e: QueueEvent): string => enc(e) + "\n";
  const a1: QueueEvent = { ...(rec(1) as Extract<QueueEvent, { t: "assign" }>), pri: "high" };
  writeFileSync(logOf(dir), line(a1) + range(2, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  appendFileSync(logOf(dir), line({ t: "amend", id: "00000001", ts: 500, pri: null }));
  const row = (await createQueueHistory({ dir })("shop")).assigns.find((x) => x.id === "00000001")!;
  assert.equal(row.pri, undefined);
  assert.equal("pri" in row, false);
});

test("[lc98-x8 r12-8] readSync reports a read failure even when the log also has a skipped line", () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), "not json\n", { mode: 0o600 });
  const folder = join(dir, "archive", "shop");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o000);
  try {
    const h = createQueueHistory({ dir }).readSync("shop");
    assert.equal(h.skipped, 1);
    assert.equal(h.incomplete, true);
    assert.equal(h.readFailed, true, "an unreadable archive is a read failure, not just skipped lines");
  } finally {
    chmodSync(folder, 0o700);
  }
  const clean = createQueueHistory({ dir: tmpQueue() }).readSync("shop");
  assert.equal(clean.readFailed, false);
});
