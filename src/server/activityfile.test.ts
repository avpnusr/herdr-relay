// The activity log file (activity feed spec, T2): the ideas-file rules for
// <home>/.local/share/herdr-webui/activity/events.jsonl. Sync fs only (a source row pins it);
// nothing is created by a read; the dir check runs WITHOUT mkdir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { activityDir, appendActivityLine, readActivityTail, rewriteActivity } from "./activityfile.ts";
import { ideasDir } from "./ideasfile.ts";
import { encodeActivityLine, type ActivityEvent } from "../shared/activity.ts";

const homes: string[] = [];
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-actfile-"));
  homes.push(d);
  return d;
};
const ev = (seq: number): ActivityEvent => ({ v: 1, seq, ts: 1_700_000_000_000 + seq, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" }) as ActivityEvent;
const line = (seq: number): string => encodeActivityLine(ev(seq))!;
const fileOf = (dir: string): string => join(dir, "events.jsonl");

test("activityDir: the ideas dir's parent, one canonicalisation", () => {
  const h = home();
  assert.equal(activityDir(h), join(dirname(ideasDir(h)), "activity"));
  assert.equal(activityDir(`${h}/`), activityDir(h), "a trailing slash");
  assert.equal(activityDir(`${h}/x/..`), activityDir(h), "a dot component");
  const real = mkdtempSync(join(tmpdir(), "hw-actfile-real-"));
  const link = mkdtempSync(join(tmpdir(), "hw-actfile-link-"));
  rmSync(link, { recursive: true, force: true });
  symlinkSync(real, link);
  assert.equal(activityDir(link), activityDir(real), "a symlinked home resolves like ideasDir");
});

test("readActivityTail: a missing dir or file is 'missing' and NOTHING is created", () => {
  const h = home();
  const r = readActivityTail(activityDir(h));
  assert.deepEqual(r, { state: "missing", events: [] });
  assert.ok(!existsSync(activityDir(h)), "no directory was created by the read");
});

test("readActivityTail: a symlinked, loose or unreadable dir gives 'bad', empty, nothing created", () => {
  // the dir replaced by a symlink
  const h1 = home();
  const outside = mkdtempSync(join(tmpdir(), "hw-actfile-out-"));
  mkdirSync(activityDir(h1), { recursive: true, mode: 0o700 });
  rmSync(activityDir(h1), { recursive: true, force: true });
  symlinkSync(outside, activityDir(h1));
  assert.deepEqual(readActivityTail(activityDir(h1)), { state: "bad", events: [] });
  // a loose dir
  const h2 = home();
  mkdirSync(activityDir(h2), { recursive: true, mode: 0o700 });
  chmodSync(activityDir(h2), 0o755);
  assert.equal(readActivityTail(activityDir(h2)).state, "bad");
  // the FILE replaced by a symlink
  const h3 = home();
  mkdirSync(activityDir(h3), { recursive: true, mode: 0o700 });
  writeFileSync(join(h3, "outside"), "x");
  symlinkSync(join(h3, "outside"), fileOf(activityDir(h3)));
  assert.equal(readActivityTail(activityDir(h3)).state, "bad");
  // a FIFO named events.jsonl: no hang, bad (fstat isFile FIRST, O_NONBLOCK)
  const h4 = home();
  mkdirSync(activityDir(h4), { recursive: true, mode: 0o700 });
  assert.equal(spawnSync("mkfifo", [fileOf(activityDir(h4))]).status, 0, "mkfifo available");
  assert.equal(readActivityTail(activityDir(h4)).state, "bad");
  assert.ok(!existsSync(join(activityDir(h1), "created-by-read")), "nothing created");
});

test("readActivityTail: a valid file folds; a torn last line reports its seq", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(dir), [line(1), line(2), line(3)].join("\n") + "\n", { mode: 0o600 });
  const ok = readActivityTail(dir);
  assert.equal(ok.state, "ok");
  assert.deepEqual(ok.events.map((e) => e.seq), [1, 2, 3]);
  // a torn last line: the valid ones load, the torn seq is reported so it is never reused
  writeFileSync(fileOf(dir), [line(1), line(2), line(3), '{"v":1,"seq":4,"ts":1,"kind":"blocked","outcome":"pushed","session":"s'].join("\n"), { mode: 0o600 });
  const torn = readActivityTail(dir);
  assert.equal(torn.state, "ok");
  assert.deepEqual(torn.events.map((e) => e.seq), [1, 2, 3]);
  assert.equal(torn.tornSeq, 4, "the torn line's seq is recovered, never reused");
});

test("readActivityTail: a file over the cap loads only from its tail", () => {
  const h = home();
  const dir = activityDir(h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines: string[] = [];
  for (let i = 1; i <= 12_000; i++) lines.push(line(i));
  const text = lines.join("\n") + "\n";
  assert.ok(text.length > 1024 * 1024, "the file passes the cap");
  writeFileSync(fileOf(dir), text, { mode: 0o600 });
  const r = readActivityTail(dir);
  assert.equal(r.state, "ok");
  assert.ok(r.events.length <= 500, "the fold keeps at most 500");
  assert.equal(r.events[r.events.length - 1]!.seq, 12_000, "the newest survives");
  assert.ok(r.events[0]!.seq > 1, "the head was cut by the tail read");
  assert.equal(r.lines, undefined, "the full line count is unknown after a tail read");
  // the full file below the cap reports its line count
  writeFileSync(fileOf(dir), [line(1), line(2)].join("\n") + "\n", { mode: 0o600 });
  assert.equal(readActivityTail(dir).lines, 2);
});

test("appendActivityLine: creates the dir 0700 and the file 0600, one line per append, the LF-prefix rule", () => {
  const h = home();
  const dir = activityDir(h);
  const oldUmask = process.umask(0o000);
  try {
    assert.equal(appendActivityLine(dir, line(1)), "ok");
    assert.equal(appendActivityLine(dir, line(2)), "ok");
    assert.equal(lstatSync(dir).mode & 0o777, 0o700, "dir 0700");
    assert.equal(lstatSync(fileOf(dir)).mode & 0o777, 0o600, "file 0600");
    assert.equal(readFileSync(fileOf(dir), "utf8"), `${line(1)}\n${line(2)}\n`);
    // a crashed partial line gets the LF prefix, so it can never swallow this line
    writeFileSync(fileOf(dir), '{"v":1,"seq"', { flag: "a", mode: 0o600 });
    assert.equal(appendActivityLine(dir, line(3)), "ok");
    const text = readFileSync(fileOf(dir), "utf8");
    assert.ok(text.includes(`{"v":1,"seq"\n${line(3)}\n`), "the unterminated line got an LF prefix");
    assert.deepEqual(readActivityTail(dir).events.map((e) => e.seq), [1, 2, 3], "the fragment is dropped by the fold");
  } finally {
    process.umask(oldUmask);
  }
});

test("appendActivityLine: refusals never hang and never create anything", () => {
  const h = home();
  const dir = activityDir(h);
  // the FILE is a symlink: O_NOFOLLOW refuses it
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(h, "outside"), "x");
  symlinkSync(join(h, "outside"), fileOf(dir));
  assert.equal(appendActivityLine(dir, line(1)), "failed");
  assert.equal(readFileSync(join(h, "outside"), "utf8"), "x", "the target is untouched");
  // a FIFO at the name: O_RDWR|O_NONBLOCK|O_CREAT fails at once, no hang
  const h2 = home();
  const dir2 = activityDir(h2);
  mkdirSync(dir2, { recursive: true, mode: 0o700 });
  assert.equal(spawnSync("mkfifo", [fileOf(dir2)]).status, 0);
  assert.equal(appendActivityLine(dir2, line(1)), "failed");
  // a DIRECTORY at the name: open fails
  const h3 = home();
  const dir3 = activityDir(h3);
  mkdirSync(dir3, { recursive: true, mode: 0o700 });
  mkdirSync(fileOf(dir3));
  assert.equal(appendActivityLine(dir3, line(1)), "failed");
  // a loose dir: ensureIdeasDir refuses before anything is opened
  const h4 = home();
  const dir4 = activityDir(h4);
  mkdirSync(dir4, { recursive: true, mode: 0o700 });
  chmodSync(dir4, 0o755);
  assert.equal(appendActivityLine(dir4, line(1)), "failed");
});

test("rewriteActivity: atomic temp + fsync + rename, 0600, the temp removed on failure", () => {
  const h = home();
  const dir = activityDir(h);
  const oldUmask = process.umask(0o000);
  try {
    assert.equal(rewriteActivity(dir, [line(2), line(3)]), "ok");
    assert.equal(readFileSync(fileOf(dir), "utf8"), `${line(2)}\n${line(3)}\n`);
    assert.equal(lstatSync(fileOf(dir)).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temp left");
    // a rename over a DIRECTORY fails: the temp is removed, the answer is failed
    const h2 = home();
    const dir2 = activityDir(h2);
    mkdirSync(dir2, { recursive: true, mode: 0o700 });
    mkdirSync(fileOf(dir2));
    assert.equal(rewriteActivity(dir2, [line(1)]), "failed");
    assert.deepEqual(readdirSync(dir2).filter((n) => n.endsWith(".tmp")), [], "the failed temp was removed");
  } finally {
    process.umask(oldUmask);
  }
});

test("activityfile.ts is fully synchronous (source pin)", () => {
  const src = readFileSync(new URL("./activityfile.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bawait\b/.test(code), "no await");
  assert.ok(!/\basync\b/.test(code), "no async");
  assert.ok(!/fs\/promises/.test(code), "no promise fs");
});
