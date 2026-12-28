import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeQueueEvent, foldQueue, type Assign, type QueueEvent } from "../shared/queue.ts";
import { archiveDir, rotateQueue } from "./queuerotate.ts";
import { bareHistory, buildProgressMap, createQueueHistory, withLive } from "./queuehistory.ts";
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
  const flags = async (session: string) => {
    const h = await createQueueHistory({ dir: tmpQueue() })(session);
    return { assigns: h.assigns, incomplete: h.incomplete, skipped: h.skipped, readFailed: h.readFailed };
  };
  assert.deepEqual(await flags("shop"), { assigns: [], incomplete: false, skipped: 0, readFailed: false });
  assert.deepEqual(await flags("../x"), { assigns: [], incomplete: true, skipped: 0, readFailed: true });
});

test("[lc98-w4e] readSync matches the async history; only textsSync hands out raw text (segments + live)", async () => {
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
  assert.equal("texts" in sync, false, "[af1] segment text is not kept in the result");
  const { texts } = reader.textsSync("shop");
  assert.ok(texts.length >= 2);
  assert.equal(texts[0], text1);
  assert.equal(texts.join("").includes(text1) && texts.join("").includes(text2), true);
  assert.equal(reader.readSync("ghost").assigns.length, 0);
  assert.equal(reader.textsSync("ghost").texts.join(""), "");
});

test("[af1] one cached reader answers as a fresh one, the unrotated fold and the whole-text progress map, after every append and rotation", () => {
  for (let seed = 1; seed <= 15; seed++) {
    const dir = tmpQueue();
    const reader = createQueueHistory({ dir });
    let log: QueueEvent[] = [];
    let text = "";
    writeFileSync(logOf(dir), "", { mode: 0o600 });
    for (let step = 0; step < 8; step++) {
      const next = randomLog(seed, 60, log);
      const more = next.slice(log.length).map(enc).join("");
      log = next;
      text += more;
      appendFileSync(logOf(dir), more);
      if (step % 3 === 1) rotateQueue(dir, "shop", NOW);
      const h = reader.readSync("shop");
      const where = `seed ${seed} step ${step}`;
      const fresh = createQueueHistory({ dir }).readSync("shop");
      assert.deepEqual(h.assigns, fresh.assigns, where);
      assert.deepEqual(byId(h.assigns), byId(foldQueue(text, null).assigns), where);
      const whole = buildProgressMap([text]);
      for (const a of h.assigns) {
        const key = `${a.worker}\0${a.task}`;
        assert.deepEqual(h.progress.get(key), whole.get(key), `${where} ${key}`);
      }
      for (const a of h.changed.values()) assert.equal(h.assigns.find((x) => x.id === a.id), a, where);
      for (const a of h.assigns) if (!h.changed.has(a.id)) assert.equal(a, h.old.list[h.old.pos.get(a.id)!], where);
    }
  }
});

test("[af1] the queue file's version wins in the history's place; one the history lacks goes to the end", () => {
  const a = foldQueue(range(1, 3), null).assigns;
  const newer = { ...a[0]!, title: "Newer" };
  const extra = { ...a[0]!, id: "0000000f" };
  const h = withLive(bareHistory(a, false), [extra, newer]);
  assert.deepEqual(h.assigns, [newer, a[1], extra]);
  assert.deepEqual([...h.changed.values()].map((x) => x.title).sort(), ["Newer", "One", "One"]);
});

// The live log means the same as one more segment (that is how it was read before [af1]), also when ids collide:
// assigns, adds and the lines that target them draw from one tiny id space, at random times and in random order.
test("[af1] laying the live log over the segments equals merging it as a segment, with colliding ids", () => {
  let s = 1;
  const rnd = (k: number): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * k); };
  const id = (): string => (rnd(14) + 1).toString(16).padStart(8, "0");
  const line = (): QueueEvent => {
    const task = `t${rnd(4)}`, worker = ["backend", "docs"][rnd(2)]!, ts = 1000 + rnd(200);
    switch (rnd(9)) {
      case 0: return { t: "assign", id: id(), task, worker, from: "lead", by: "lead", kind: "task", title: `A${rnd(9)}`, dir: "/p", ts };
      case 1: case 2: return { t: "add", id: id(), worker, task, brief: `/p/.herdr-team/briefs/${task}.md`, dir: "/p", by: "lead", ts, ...(rnd(3) ? { title: "Q" } : {}) };
      case 3: return { t: "done", task, worker, by: "worker", ts };
      case 4: return { t: "progress", task, worker, label: `s${rnd(5)}`, ts };
      case 5: return { t: "amend", id: id(), ts, title: `M${rnd(9)}` };
      case 6: return { t: "cancel", id: id(), ts, final: true };
      case 7: return { t: "sent", id: id(), ts };
      default: return { t: "deliver", id: id(), task, worker, a: id(), files: [{ name: `f${rnd(3)}.md`, sha: "a".repeat(64), size: rnd(9) }], by: "worker", dir: "/p", ts };
    }
  };
  const read = (parts: string[], live: string) => {
    const dir = tmpQueue();
    const folder = join(dir, "archive", "shop");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(join(dir, "archive"), 0o700);
    parts.forEach((text, i) => writeFileSync(join(folder, `${String(i + 1).padStart(6, "0")}.jsonl`), text, { mode: 0o600 }));
    writeFileSync(logOf(dir), live, { mode: 0o600 });
    return createQueueHistory({ dir }).readSync("shop");
  };
  for (let seed = 1; seed <= 300; seed++) {
    s = seed * 7919;
    const chunk = (): string => Array.from({ length: 5 + rnd(30) }, () => enc(line())).join("");
    const segments = Array.from({ length: 1 + rnd(3) }, chunk);
    const live = chunk();
    const got = read(segments, live), want = read([...segments, live], "");
    assert.deepEqual(got.assigns, want.assigns, `seed ${seed}`);
    for (const a of want.assigns) assert.deepEqual(got.progress.get(`${a.worker}\0${a.task}`), want.progress.get(`${a.worker}\0${a.task}`), `seed ${seed}`);
  }
});

test("[af1] the live log is laid over the segments without touching what is cached from them", () => {
  const dir = tmpQueue();
  writeFileSync(logOf(dir), range(1, 40), { mode: 0o600 });
  rotateQueue(dir, "shop", NOW);
  const reader = createQueueHistory({ dir });
  const before = reader.readSync("shop");
  const old = before.assigns.find((x) => x.id === "00000001")!;
  const other = before.assigns.find((x) => x.id === "00000002")!;
  const title = old.title;
  appendFileSync(logOf(dir), enc({ t: "amend", id: "00000001", ts: 500, title: "Renamed" }));
  const after = reader.readSync("shop");
  assert.equal(after.old, before.old);
  assert.equal(after.assigns.find((x) => x.id === "00000002"), other, "not copied again");
  assert.equal(after.assigns.find((x) => x.id === "00000001")!.title, "Renamed");
  assert.equal(old.title, title);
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
