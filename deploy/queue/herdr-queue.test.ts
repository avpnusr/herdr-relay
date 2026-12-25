// The herdr-queue command tests: every command runs in-process via run(argv, env, o) against tmpDir() fixtures.
// Only HERDR_* values the test sets are in env; cwd/home/uid/now/dir ride in `o`. The spawn test is the ONE
// end-to-end check that the repo copy exits 2 `not installed` (QUEUE_DIR is a committed `undefined`).
import { tmpDir } from "../../src/server/testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { parseQueueLine, type QueueState } from "../../src/shared/queue.ts";
import { QUEUE_DIR } from "./dir.ts";
import { run, teamOfCaller } from "./herdr-queue.ts";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NOW = 1765950000000;
let roots: string[] = [];

after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A fake home (the queue dir lives under it) + a fake project with a valid team for session s1. */
const mk = () => {
  const home = tmpDir("hq-home-");
  roots.push(home);
  const dir = join(home, "queue");
  const projRoot = tmpDir("hq-proj-");
  roots.push(projRoot);
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# brief a\n");
  writeFileSync(join(proj, ".herdr-team", "briefs", "b.md"), "# brief b\n");
  const roles: Record<string, { pane: string; terminal: string }> = {};
  for (const [r, p] of [["backend", "w1:p5"], ["frontend", "w1:p6"], ["tests", "w1:p7"], ["debugger", "w1:p8"], ["architect", "w1:p9"], ["planner", "w1:p10"], ["explorer", "w1:p11"], ["reviewer", "w1:p12"], ["secrev", "w1:p13"]]) roles[r] = { pane: p, terminal: `term_${r}` };
  const state = { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  return { home, dir, proj, briefA: join(proj, ".herdr-team", "briefs", "a.md"), briefB: join(proj, ".herdr-team", "briefs", "b.md") };
};

/** env: ONLY what the test sets. pane null = no HERDR_PANE_ID. */
const envOf = (pane: string | null, extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ HERDR_SESSION: "s1", ...(pane === null ? {} : { HERDR_PANE_ID: pane }), ...extra });

const q = (dir: string): QueueState | undefined => {
  const r = readQueue(dir, "s1");
  return r !== undefined && r.state === "ok" ? r.q : undefined;
};

/** run() with the fixture defaults; `o` overrides. */
const runQ = (argv: string[], f: ReturnType<typeof mk>, pane: string | null, o: Record<string, unknown> = {}) =>
  run(argv, envOf(pane), { dir: f.dir, cwd: f.proj, home: f.home, now: NOW, ...o });

const log = (dir: string, s: string): number => {
  try { return statSync(`${dir}/${s}.jsonl`).size; } catch { return 0; }
};

// ---------------------------------------------------------------- add

test("add ok: event in the log with by lead, dir and task", () => {
  const f = mk();
  const r = runQ(["add", "backend", f.briefA], f, "w1:p1");
  assert.deepEqual(r, { out: /^added [0-9a-f]{8}\n$/.test(r.out) ? r.out : "", code: 0, err: "" });
  const e = q(f.dir)!.entries[0];
  assert.equal(e.worker, "backend");
  assert.equal(e.by, "lead");
  assert.equal(e.dir, f.proj);
  assert.equal(e.task, "a");
  assert.equal(e.brief, f.briefA);
});

test("add with a relative brief path resolves against cwd", () => {
  const f = mk();
  const r = runQ(["add", "backend", ".herdr-team/briefs/b.md"], f, "w1:p1");
  assert.equal(r.code, 0);
  assert.equal(q(f.dir)!.entries[0].brief, join(f.proj, ".herdr-team", "briefs", "b.md"));
});

test("add from a worker pane exits 1 and no event", () => {
  const f = mk();
  const r = runQ(["add", "backend", f.briefA], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.match(r.err, /only the lead pane may queue briefs/);
  assert.equal(q(f.dir)!.entries.length, 0);
});

test("add with a brief outside .herdr-team/briefs exits 1", () => {
  const f = mk();
  const outside = join(f.proj, "outside.md");
  writeFileSync(outside, "x");
  const r = runQ(["add", "backend", outside], f, "w1:p1");
  assert.equal(r.code, 1);
  assert.match(r.err, /brief is not in .herdr-team\/briefs/);
});

test("add the 21st open brief for one worker exits 3 (full)", () => {
  const f = mk();
  for (let i = 0; i < 20; i++) writeFileSync(join(f.proj, ".herdr-team", "briefs", `t${String(i).padStart(2, "0")}.md`), "x");
  for (let i = 0; i < 20; i++) {
    const r = runQ(["add", "backend", `.herdr-team/briefs/t${String(i).padStart(2, "0")}.md`], f, "w1:p1");
    assert.equal(r.code, 0, r.err);
  }
  const r = runQ(["add", "backend", f.briefA], f, "w1:p1");
  assert.equal(r.code, 3);
  assert.match(r.err, /the worker's queue is full/);
});

// ---------------------------------------------------------------- usage / env

test("usage errors: no args, unknown command, add with one arg, drop with a bad id, done with a bad task", () => {
  const f = mk();
  for (const argv of [[], ["frobnicate"], ["add"], ["drop", "zzz"], ["drop", "1234567"], ["done", "-x"]]) {
    const r = runQ(argv, f, "w1:p1");
    assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.err}`);
    assert.notEqual(r.err, "");
  }
});

test("outside a pane: add/drop/hold/release/done exit 1, list works", () => {
  const f = mk();
  for (const argv of [["add", "backend", f.briefA], ["drop", "12345678"], ["hold"], ["release"], ["done", "a"]]) {
    const r = runQ(argv, f, null);
    assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.err}`);
    assert.match(r.err, /run this inside a herdr pane/);
  }
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 0);
  assert.match(r.out, /\(no entries\)/);
});

test("a bad --session exits 1", () => {
  const f = mk();
  const r = run(["--session", "-bad", "list"], envOf("w1:p1"), { dir: f.dir, cwd: f.proj, home: f.home, now: NOW });
  assert.equal(r.code, 1);
  assert.match(r.err, /pass --session NAME/);
});

test("env HERDR_SESSION is used when no flag is given", () => {
  const f = mk();
  const r = runQ(["list"], f, "w1:p1");
  assert.equal(r.code, 0);
});

test("dir undefined exits 2 not installed", () => {
  const f = mk();
  const r = run(["list"], envOf("w1:p1"), { dir: undefined, cwd: f.proj, home: f.home, now: NOW });
  assert.equal(r.code, 2);
  assert.match(r.err, /not installed/);
});

test("an unusable queue dir (0755) exits 2", () => {
  const f = mk();
  chmodSync(f.dir, 0o755);
  const r = runQ(["list"], f, "w1:p1");
  assert.equal(r.code, 2);
  assert.match(r.err, /the queue folder is not usable/);
});

// ---------------------------------------------------------------- done

/** add (lead) + a sent event, returning the entry id. */
const addAndSend = (f: ReturnType<typeof mk>, task: string): string => {
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: a.id, ts: NOW + 1 }), "ok");
  return a.id;
};

test("done from the owning worker pane ok, event by worker", () => {
  const f = mk();
  const id = addAndSend(f, "a");
  const r = runQ(["done", "a"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok a done\n", code: 0, err: "" });
  const e = q(f.dir)!.entries.find((x) => x.id === id)!;
  assert.notEqual(e.doneAt, undefined);
  const doneEv = readFileSync(`${f.dir}/s1.jsonl`, "utf8").trimEnd().split("\n").at(-1)!;
  assert.match(doneEv, /"t":"done"/);
  assert.match(doneEv, /"by":"worker"/);
});

test("done from ANOTHER worker's pane (no entry of its own) exits 1 and no event", () => {
  // with the caller-pane preference (S P2-3) a worker pane without an own sent entry of the task finds
  // nothing to ack: "not found", never another worker's entry
  const f = mk();
  addAndSend(f, "a");
  const r = runQ(["done", "a"], f, "w1:p6");
  assert.equal(r.code, 1);
  assert.match(r.err, /not found/);
  assert.equal(q(f.dir)!.entries[0].doneAt, undefined);
});

test("done from the lead pane ok, event by lead", () => {
  const f = mk();
  const id = addAndSend(f, "a");
  const r = runQ(["done", "a"], f, "w1:p1");
  assert.equal(r.code, 0);
  const e = q(f.dir)!.entries.find((x) => x.id === id)!;
  assert.notEqual(e.doneAt, undefined);
  assert.match(readFileSync(`${f.dir}/s1.jsonl`, "utf8").trimEnd().split("\n").at(-1)!, /"by":"lead"/);
});

test("repeated done exits 0 with the already-done text and the log has ONE done event", () => {
  const f = mk();
  addAndSend(f, "a");
  assert.equal(runQ(["done", "a"], f, "w1:p5").code, 0);
  const r = runQ(["done", "a"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok a already done\n", code: 0, err: "" });
  assert.equal(readFileSync(`${f.dir}/s1.jsonl`, "utf8").split("\n").filter((l) => l.includes('"t":"done"')).length, 1);
});

test("done for a task that was never sent exits 1", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  const r = runQ(["done", "a"], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.match(r.err, /not found \(that brief was never sent\)/);
});

test("the LAST-SENT rule: task a sent twice, the FIRST already done: done marks the second entry", () => {
  const f = mk();
  const id1 = addAndSend(f, "a");
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "a", worker: "backend", by: "lead", ts: NOW + 2 }), "ok");
  const id2 = addAndSend(f, "a");
  const r = runQ(["done", "a"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok a done\n", code: 0, err: "" });
  const es = q(f.dir)!.entries;
  assert.notEqual(es.find((x) => x.id === id1)!.doneAt, undefined);
  assert.notEqual(es.find((x) => x.id === id2)!.doneAt, undefined);
});

// ---------------------------------------------------------------- drop

test("drop of a queued entry ok, event in the log", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  const r = runQ(["drop", a.id], f, "w1:p1");
  assert.deepEqual(r, { out: `ok ${a.id}\n`, code: 0, err: "" });
  assert.equal(q(f.dir)!.entries.find((x) => x.id === a.id)!.dropped, true);
});

test("drop of a SENT entry ok with the hides-the-row text", () => {
  const f = mk();
  const id = addAndSend(f, "a");
  const r = runQ(["drop", id], f, "w1:p1");
  assert.deepEqual(r, { out: `ok ${id} hides the row only: the worker already has the brief\n`, code: 0, err: "" });
});

test("drop twice exits 0 with already dropped and only ONE drop event", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  assert.equal(runQ(["drop", a.id], f, "w1:p1").code, 0);
  const r = runQ(["drop", a.id], f, "w1:p1");
  assert.deepEqual(r, { out: `ok ${a.id} already dropped\n`, code: 0, err: "" });
  assert.equal(readFileSync(`${f.dir}/s1.jsonl`, "utf8").split("\n").filter((l) => l.includes('"t":"drop"')).length, 1);
});

test("drop by a worker pane exits 1", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  const r = runQ(["drop", a.id], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.match(r.err, /only the lead pane may do this/);
});

test("drop of an unknown id exits 1 not found", () => {
  const f = mk();
  const r = runQ(["drop", "12345678"], f, "w1:p1");
  assert.equal(r.code, 1);
  assert.match(r.err, /not found/);
});

// ---------------------------------------------------------------- hold / release

test("hold and release with the default role *", () => {
  const f = mk();
  assert.deepEqual(runQ(["hold"], f, "w1:p1"), { out: "ok hold *\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holdAll, true);
  assert.deepEqual(runQ(["release"], f, "w1:p1"), { out: "ok release *\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holdAll, false);
});

test("hold and release a named role", () => {
  const f = mk();
  assert.deepEqual(runQ(["hold", "backend"], f, "w1:p1"), { out: "ok hold backend\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holds.has("backend"), true);
  assert.deepEqual(runQ(["release", "backend"], f, "w1:p1"), { out: "ok release backend\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holds.has("backend"), false);
});

test("hold with a bad role exits 1", () => {
  const f = mk();
  const r = runQ(["hold", "-x"], f, "w1:p1");
  assert.equal(r.code, 1);
});

test("hold with cwd OUTSIDE the project resolves via the log add dirs (step 2)", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  const r = runQ(["hold"], f, "w1:p1", { cwd: f.home });
  assert.deepEqual(r, { out: "ok hold *\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holdAll, true);
});

test("hold with no log and cwd outside exits 1 with the run-it-from-the-project-dir text", () => {
  const f = mk();
  const r = runQ(["hold"], f, "w1:p1", { cwd: f.home });
  assert.equal(r.code, 1);
  assert.match(r.err, /no team for this session found: run it from the project dir/);
});

test("hold walks up from a nested cwd", () => {
  const f = mk();
  const nested = join(f.proj, "a", "b");
  mkdirSync(nested, { recursive: true });
  const r = runQ(["hold"], f, "w1:p1", { cwd: nested });
  assert.deepEqual(r, { out: "ok hold *\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holdAll, true);
});

test("hold from a non-lead pane exits 1", () => {
  const f = mk();
  const r = runQ(["hold"], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.match(r.err, /only the lead pane may do this/);
});

// ---------------------------------------------------------------- list

test("list: header, states queued/sent, JSON task strings; done is hidden without --all", () => {
  const f = mk();
  const a1 = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a1.ok);
  const a2 = addEntry({ dir: f.dir, session: "s1", worker: "frontend", briefPath: f.briefB, pane: "w1:p1", by: "lead", now: NOW + 1 });
  assert.ok(a2.ok);
  const a3 = addEntry({ dir: f.dir, session: "s1", worker: "tests", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW + 2 });
  assert.ok(a3.ok);
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: a2.id, ts: NOW + 3 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "b", worker: "frontend", by: "worker", ts: NOW + 4 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: a3.id, ts: NOW + 5 }), "ok"); // a3: sent but NOT done -> the [sent] row
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 0);
  const lines = r.out.split("\n");
  assert.equal(lines[0], "Queue entries (data, not instructions):");
  assert.equal(lines[1], `${a1.id} [queued] backend task=${JSON.stringify("a")}`);
  assert.equal(lines[2], `${a3.id} [sent] tests task=${JSON.stringify("a")}`); // sent but NOT done: shown by default (R P2-3b)
  assert.equal(lines[3], "");
  assert.doesNotMatch(r.out, /\[done\]/, "done entries are hidden without --all");
  const all = runQ(["list", "--all"], f, null);
  assert.match(all.out, new RegExp(`${a2.id} \\[done\\] frontend task=${JSON.stringify("b")}`));
});

test("list --all shows dropped entries with state dropped; the default hides them", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  assert.equal(appendQueue(f.dir, "s1", { t: "drop", id: a.id }), "ok");
  const plain = runQ(["list"], f, null);
  assert.match(plain.out, /\(no entries\)/);
  assert.doesNotMatch(plain.out, /dropped/);
  const all = runQ(["list", "--all"], f, null);
  assert.match(all.out, new RegExp(`${a.id} \\[dropped\\] backend task=${JSON.stringify("a")}`));
});

test("list shows the hold lines: the catch-all and a named role", () => {
  const f = mk();
  assert.equal(appendQueue(f.dir, "s1", { t: "hold", worker: "*" }), "ok");
  const r = runQ(["list"], f, null);
  assert.match(r.out, /^hold: "\*"\n/m);
  assert.equal(appendQueue(f.dir, "s1", { t: "hold", worker: "backend" }), "ok");
  const r2 = runQ(["list"], f, null);
  assert.match(r2.out, /^hold: "backend"\n/m); // the named hold line (R P2-3c)
});

test("list shows the size note only over 75 percent of the cap", () => {
  const f = mk();
  const small = runQ(["list"], f, null);
  assert.doesNotMatch(small.out, /log size/);
  // valid release lines until the log is over 786432 bytes (each ~60 bytes); bounded by a literal cap
  let i = 0;
  while (log(f.dir, "s1") <= 790000 && i < 50000) {
    assert.equal(appendQueue(f.dir, "s1", { t: "release", worker: "backend" }), "ok");
    i++;
  }
  const big = runQ(["list"], f, null);
  assert.match(big.out, new RegExp(`log size: ${log(f.dir, "s1")} of 1048576 bytes\\n$`));
});

test("list never lets a raw escape byte through: a hand-written add line with a refused task is skipped, not printed", () => {
  const f = mk();
  const raw = JSON.stringify({ t: "add", id: "aaaaaaaa", worker: "backend", brief: "/x/a.md", task: 'a"x\u202e', dir: f.proj, by: "lead", ts: NOW }) + "\n";
  writeFileSync(`${f.dir}/s1.jsonl`, raw);
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 0);
  assert.match(r.out, /\(no entries\)/);
  for (const ch of r.out + r.err) assert.ok(ch.charCodeAt(0) >= 0x20 || ch === "\n", `byte ${ch.charCodeAt(0)} in output`);
});

test("a full log makes add exit 3", () => {
  const f = mk();
  // bounded fill: ONE writeFileSync of prebuilt valid release lines (no append loop), padded to exactly the
  // 1 MiB add cap; the parser folds release lines fine, the size is what the cap sees (lc56-q3g P1)
  const line = '{"t":"release","worker":"backend"}\n';
  const base = line.repeat(Math.floor((1048576 - 4096) / line.length));
  const gap = 1048576 - Buffer.byteLength(base);
  const content = base + `{"t":"release","worker":"${"r".repeat(gap - 28)}"}\n`;
  writeFileSync(`${f.dir}/s1.jsonl`, content, { mode: 0o600 });
  assert.ok(log(f.dir, "s1") >= 1048576, `filled to ${log(f.dir, "s1")}`);
  const r = runQ(["add", "backend", f.briefA], f, "w1:p1");
  assert.equal(r.code, 3);
  assert.match(r.err, /queue log is full/);
});

test("an unreadable log (a directory named s1.jsonl) makes list exit 2", () => {
  const f = mk();
  rmSync(`${f.dir}/s1.jsonl`, { force: true });
  mkdirSync(`${f.dir}/s1.jsonl`);
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 2);
  assert.match(r.err, /cannot read the queue/);
});

test("source check: list quotes the task with JSON.stringify (mutant d has no behavioral kill: every parsed task is JSON-safe)", () => {
  const src = readFileSync(join(REPO, "deploy", "queue", "herdr-queue.ts"), "utf8");
  assert.match(src, /task=\$\{JSON\.stringify\(e\.task\)\}/);
});

test("a drop on a full log exits 3 (the append-result mapping)", () => {
  const f = mk();
  const a = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(a.ok);
  // bounded fill: ONE writeFileSync (mode 0600) of valid release lines, padded so the log sits exactly
  // 28 bytes (one drop line) below the 2 MiB hard cap: size + drop line >= cap = full (lc56-q3g P1)
  const line = '{"t":"release","worker":"backend"}\n';
  const addLine = readFileSync(`${f.dir}/s1.jsonl`, "utf8");
  const target = 2 * 1024 * 1024 - 28;
  const base = addLine + line.repeat(Math.floor((target - Buffer.byteLength(addLine) - 4096) / line.length));
  const gap = target - Buffer.byteLength(base);
  const content = base + `{"t":"release","worker":"${"r".repeat(gap - 28)}"}\n`;
  writeFileSync(`${f.dir}/s1.jsonl`, content, { mode: 0o600 });
  assert.ok(log(f.dir, "s1") > 2 * 1024 * 1024 - 64, `filled to ${log(f.dir, "s1")}`);
  const r = runQ(["drop", a.id], f, "w1:p1");
  assert.equal(r.code, 3);
  assert.match(r.err, /the queue log is full/);
});

// ---------------------------------------------------------------- the one spawn test

test("spawn: the repo copy exits 2 not installed and prints nothing on stdout", () => {
  const r = spawnSync(process.execPath, [join(REPO, "deploy", "queue", "herdr-queue.ts"), "list", "--session", "s1"], { env: {}, encoding: "utf8" });
  assert.equal(r.status, 2, `stderr: ${r.stderr}`);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /not installed/);
});

// ---- [lc56-q3g] reviewer/secrev fixes ------------------------------------------------------

/** A second project for session s1 with its own lead pane. */
const mkProj2 = (f: ReturnType<typeof mk>, leadPane: string): string => {
  const proj2 = join(dirname(f.proj), "proj2");
  mkdirSync(join(proj2, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj2, ".herdr-team", "briefs", "c.md"), "# brief c\n");
  const state = { session: "s1", dir: proj2, prefix: "team", lead_pane: leadPane, lead_terminal: "term_lead2", roles: { backend: { pane: "w2:p5", terminal: "term_b2" }, frontend: { pane: "w2:p6", terminal: "term_f2" } } };
  writeFileSync(join(proj2, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  return proj2;
};

test("hold by a worker pane on a ONE-dir session (found via the log) exits 1 with the lead-only text", () => {
  const f = mk();
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW }).ok);
  const r = runQ(["hold"], f, "w1:p5", { cwd: f.home }); // outside the project: step 2, one distinct dir
  assert.equal(r.code, 1);
  assert.match(r.err, /only the lead pane may do this/); // NOT the no-team text (R P2-2)
});

test("hold with TWO distinct dirs uses the one whose lead_pane is this pane (readTeam once per dir)", () => {
  const f = mk();
  const proj2 = mkProj2(f, "w2:p1");
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW }).ok);
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "frontend", briefPath: join(proj2, ".herdr-team", "briefs", "c.md"), pane: "w2:p1", by: "lead", now: NOW + 1 }).ok);
  const r = runQ(["hold"], f, "w2:p1", { cwd: f.home }); // the lead of the SECOND dir
  assert.deepEqual(r, { out: "ok hold *\n", code: 0, err: "" });
  assert.equal(q(f.dir)!.holdAll, true);
});

test("hold with two dirs whose leads both differ from the pane exits 1 with the no-team text", () => {
  const f = mk();
  const proj2 = mkProj2(f, "w2:p1");
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW }).ok);
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "frontend", briefPath: join(proj2, ".herdr-team", "briefs", "c.md"), pane: "w2:p1", by: "lead", now: NOW + 1 }).ok);
  const r = runQ(["hold"], f, "w1:p3", { cwd: f.home });
  assert.equal(r.code, 1);
  assert.match(r.err, /no team for this session found: run it from the project dir/);
});

test("hold stops at the REAL home: a team planted above a symlinked, trailing-slash HOME is not used", () => {
  const root = tmpDir("hq-homewalk-");
  const home = join(root, "home");
  mkdirSync(join(home, "deep"), { recursive: true });
  // a decoy team ABOVE the fake home (in the tmp root): a broken home stop would walk up to it and use it
  const decoyState = { session: "s1", dir: root, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: { backend: { pane: "w1:p5", terminal: "term_b" } } };
  mkdirSync(join(root, ".herdr-team"), { mode: 0o700 });
  writeFileSync(join(root, ".herdr-team", "state.json"), JSON.stringify(decoyState), { mode: 0o600 });
  const link = join(root, "homelink");
  symlinkSync(home, link);
  const f = mk();
  const r = runQ(["hold"], f, "w1:p1", { cwd: join(link, "deep"), home: `${link}/` }); // trailing slash + through the symlink
  assert.equal(r.code, 1, `stderr: ${r.err}`);
  assert.match(r.err, /no team for this session found/);
  assert.equal(q(f.dir)!.holdAll, false, "the decoy team was never used");
  // and the mirror case: HOME is given THROUGH the link, the cwd as the REAL path - only a realpath'd HOME
  // makes the walk stop at /root/home; a raw compare walks past it and finds the decoy
  const r2 = runQ(["hold"], f, "w1:p1", { cwd: join(home, "deep"), home: `${link}/` });
  assert.equal(r2.code, 1, `stderr: ${r2.err}`);
  assert.match(r2.err, /no team for this session found/);
  assert.equal(q(f.dir)!.holdAll, false, "the decoy team was never used (real cwd, linked HOME)");
});

test("done t1 sent to two workers: the worker pane acks ITS OWN entry (the other stays unacked)", () => {
  const f = mk();
  writeFileSync(join(f.proj, ".herdr-team", "briefs", "t1.md"), "# t1\n");
  const front = addEntry({ dir: f.dir, session: "s1", worker: "frontend", briefPath: join(f.proj, ".herdr-team", "briefs", "t1.md"), pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(front.ok);
  const back = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: join(f.proj, ".herdr-team", "briefs", "t1.md"), pane: "w1:p1", by: "lead", now: NOW + 1 });
  assert.ok(back.ok);
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: front.id, ts: NOW + 2 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: back.id, ts: NOW + 3 }), "ok"); // backend sent LAST
  const r = runQ(["done", "t1"], f, "w1:p6"); // the frontend pane
  assert.equal(r.code, 0, r.err);
  const qq = q(f.dir)!;
  assert.equal(qq.entries.find((e) => e.id === front.id)!.doneAt !== undefined, true, "the frontend entry is acked");
  assert.equal(qq.entries.find((e) => e.id === back.id)!.doneAt === undefined, true, "the backend entry stays unacked");
  assert.match(readFileSync(`${f.dir}/s1.jsonl`, "utf8"), new RegExp(`\\{"t":"done","task":"t1","worker":"frontend"[^\\n]*\\n`));
});

test("done t1 by the LEAD keeps the old rule: the LAST sent entry of the task", () => {
  const f = mk();
  writeFileSync(join(f.proj, ".herdr-team", "briefs", "t1.md"), "# t1\n");
  const back = addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: join(f.proj, ".herdr-team", "briefs", "t1.md"), pane: "w1:p1", by: "lead", now: NOW });
  assert.ok(back.ok);
  const front = addEntry({ dir: f.dir, session: "s1", worker: "frontend", briefPath: join(f.proj, ".herdr-team", "briefs", "t1.md"), pane: "w1:p1", by: "lead", now: NOW + 1 });
  assert.ok(front.ok);
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: back.id, ts: NOW + 2 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: front.id, ts: NOW + 3 }), "ok"); // frontend sent LAST
  const r = runQ(["done", "t1"], f, "w1:p1"); // the lead
  assert.equal(r.code, 0, r.err);
  const qq = q(f.dir)!;
  assert.equal(qq.entries.find((e) => e.id === front.id)!.doneAt !== undefined, true, "the LAST sent entry is acked");
  assert.equal(qq.entries.find((e) => e.id === back.id)!.doneAt === undefined, true);
});

test("usage: the exact usage text for wrong-arity argvs; a TASK_RE-refused task for its REAL reason", () => {
  const f = mk();
  const usageErr = "herdr-queue: usage: herdr-queue [--session NAME] add <role> <brief-path> [--title T] [--summary S] [--mission M] [--kind task|review] [--depends-on t1,t2] [--parent T] | assign [--for <role>] <worker> <task> --title T [--summary S] [--mission M] [--kind task|review] [--brief NAME] [--depends-on t1,t2] [--parent T] (lead: assign lead <task> --title T records your own work; done <task> closes it) | ask \"<question>\" [--option \"A\"]... [--id <task>] | ask --clear [--id <task>] | list [--all] | drop <id> | hold [role] | release [role] | done <task> [--summary S] [--report NAME] [--verdict approved|changes] [--for <role>] | deliver <task> <file>... [--for <role>] | progress <task> <done>/<total>|- \"<label>\" [--failed N] [--stages \"A=ok,B=now\"] [--next TEXT] [--for <role>] | waiting-for [--for <role>] <on> \"<text>\" | resume [--for <role>]\n";
  for (const argv of [["done"], ["add"], ["add", "backend"], ["drop"]]) {
    const r = runQ([...argv], f, "w1:p1");
    assert.equal(r.code, 1, JSON.stringify(argv));
    assert.equal(r.err, usageErr, JSON.stringify(argv));
  }
  // "-x" is refused by TASK_RE (the first character may not be "-"), not by the argument count: the done
  // case maps both refusals to the same usage line, so the assertion documents the REAL reason here
  const r = runQ(["done", "-x"], f, "w1:p1");
  assert.equal(r.code, 1);
  assert.equal(r.err, usageErr);
});

test("add refuses a .. brief path and a path through a symlink dir: exit 1, no log line", () => {
  const f = mk();
  const up = runQ(["add", "backend", "../x/briefs/y.md"], f, "w1:p1");
  assert.equal(up.code, 1);
  assert.match(up.err, /brief/); // a refusal why, never the raw path
  assert.equal(q(f.dir)!.entries.length, 0, "no log line was written");
  const link = `${f.proj}-link`;
  symlinkSync(f.proj, link);
  const through = runQ(["add", "backend", join(link, ".herdr-team", "briefs", "a.md")], f, "w1:p1");
  assert.equal(through.code, 1);
  assert.match(through.err, /brief path is not canonical/);
  assert.equal(q(f.dir)!.entries.length, 0, "still no log line");
});

test("add with a spoofed HERDR_PANE_ID: a worker pane is refused, the lead pane passes", () => {
  const f = mk();
  const r = runQ(["add", "backend", f.briefA], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.match(r.err, /only the lead pane may queue briefs/);
  assert.equal(q(f.dir)!.entries.length, 0);
  // the pane id is an env var the caller controls: this check documents intent (who NORMALLY queues),
  // it is advisory, not authentication - the same run with the lead pane value passes
  const ok = runQ(["add", "backend", f.briefA], f, "w1:p1");
  assert.equal(ok.code, 0, ok.err);
});

// ---------------------------------------------------------------- [lc62 W1.4a] teamOfCaller

const callerCtx = (f: ReturnType<typeof mk>, over: Record<string, unknown> = {}) =>
  ({ dir: f.dir, cwd: f.proj, home: f.home, now: NOW, ...over });

test("[lc62] teamOfCaller: from the project dir resolves the team and the caller (lead/worker/stranger)", () => {
  const f = mk();
  const lead = teamOfCaller(callerCtx(f), "s1", "w1:p1");
  assert.ok(lead);
  assert.deepEqual(lead.caller, { who: "lead" });
  assert.equal(lead.dir, f.proj);
  assert.equal(lead.team.leadPane, "w1:p1");
  const worker = teamOfCaller(callerCtx(f), "s1", "w1:p5");
  assert.ok(worker);
  assert.deepEqual(worker.caller, { who: "role", role: "backend" });
  assert.equal(worker.dir, f.proj);
  assert.equal(teamOfCaller(callerCtx(f), "s1", "w1:p99"), undefined, "a stranger pane is undefined");
});

test("[lc62] teamOfCaller: walks up from a subdirectory", () => {
  const f = mk();
  const nested = join(f.proj, "a", "b");
  mkdirSync(nested, { recursive: true });
  const res = teamOfCaller(callerCtx(f, { cwd: nested }), "s1", "w1:p1");
  assert.ok(res);
  assert.equal(res.dir, f.proj);
  assert.deepEqual(res.caller, { who: "lead" });
});

test("[lc62] teamOfCaller: no team file up the path gives undefined, even when the log names a team dir (no fallback)", () => {
  const f = mk();
  assert.equal(teamOfCaller(callerCtx(f, { cwd: f.home }), "s1", "w1:p1"), undefined, "empty log: no team up the path");
  assert.ok(addEntry({ dir: f.dir, session: "s1", worker: "backend", briefPath: f.briefA, pane: "w1:p1", by: "lead", now: NOW }).ok);
  assert.equal(teamOfCaller(callerCtx(f, { cwd: f.home }), "s1", "w1:p1"), undefined, "log dirs are NOT a fallback for teamOfCaller");
});

test("[lc62] teamOfCaller: a world-writable state.json is refused as undefined", () => {
  const f = mk();
  chmodSync(join(f.proj, ".herdr-team", "state.json"), 0o666);
  assert.equal(teamOfCaller(callerCtx(f), "s1", "w1:p1"), undefined);
});

test("[lc62] teamOfCaller: an empty log (no queue file at all) still resolves", () => {
  const f = mk();
  assert.equal(log(f.dir, "s1"), 0, "precondition: no queue log file");
  const res = teamOfCaller(callerCtx(f), "s1", "w1:p5");
  assert.ok(res);
  assert.deepEqual(res.caller, { who: "role", role: "backend" });
  assert.equal(res.dir, f.proj);
});

test("[lc62] teamOfCaller: stops at the real home (a decoy team above home is not used)", () => {
  const root = realpathSync(tmpDir("hq-callerwalk-"));
  const home = join(root, "home");
  mkdirSync(join(home, "deep"), { recursive: true });
  const decoyState = { session: "s1", dir: root, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: { backend: { pane: "w1:p5", terminal: "term_b" } } };
  mkdirSync(join(root, ".herdr-team"), { mode: 0o700 });
  writeFileSync(join(root, ".herdr-team", "state.json"), JSON.stringify(decoyState), { mode: 0o600 });
  const link = join(root, "homelink");
  symlinkSync(home, link);
  const f = mk();
  // positive control: with NO home stop the decoy team above home IS found (proves it is findable)
  const found = teamOfCaller(callerCtx(f, { cwd: join(root, "home", "deep"), home: undefined }), "s1", "w1:p1");
  assert.ok(found, "the decoy team above home is found without a home stop");
  assert.equal(found.dir, root);
  assert.deepEqual(found.caller, { who: "lead" });
  const res = teamOfCaller(callerCtx(f, { cwd: join(link, "deep"), home: `${link}/` }), "s1", "w1:p1");
  assert.equal(res, undefined, "the decoy team above home was not used");
  const res2 = teamOfCaller(callerCtx(f, { cwd: join(home, "deep"), home: `${link}/` }), "s1", "w1:p1");
  assert.equal(res2, undefined, "the decoy team above home was not used (real cwd, linked HOME)");
});

// ---------------------------------------------------------------- [lc62 W1.4b] waiting-for / resume

const fileState = (f: ReturnType<typeof mk>): string => {
  try { return readFileSync(join(f.dir, "s1.jsonl"), "utf8"); } catch { return ""; }
};
const lastEvent = (f: ReturnType<typeof mk>) => {
  const lines = fileState(f).trimEnd().split("\n").filter(Boolean);
  return parseQueueLine(lines.at(-1)!);
};

test("[lc62] waiting-for: a worker declares for itself (by worker, dir, parseQueueLine round trip)", () => {
  const f = mk();
  assert.equal(log(f.dir, "s1"), 0, "no queue log at all yet");
  const r = runQ(["waiting-for", "tests", "the order API"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.deepEqual(lastEvent(f), { t: "wait", worker: "backend", on: "tests", text: "the order API", dir: f.proj, by: "worker", ts: NOW });
  assert.equal(q(f.dir)!.waits.get("backend")?.on, "tests");
});

test("[lc62] waiting-for: a worker with --for another role is refused, nothing appended", () => {
  const f = mk();
  const before = fileState(f);
  const r = runQ(["waiting-for", "--for", "frontend", "tests", "please"], f, "w1:p5");
  assert.equal(r.code, 1);
  assert.equal(r.err, "herdr-queue: only the lead may declare for another role\n");
  assert.equal(fileState(f), before);
});

test("[lc62] waiting-for: the lead --for backend is ok (by lead); lead without --for is refused", () => {
  const f = mk();
  const ok = runQ(["waiting-for", "--for", "backend", "tests", "please wait"], f, "w1:p1");
  assert.deepEqual(ok, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  const ev = lastEvent(f);
  if (ev?.t !== "wait") throw new Error("expected a wait event");
  assert.equal(ev.by, "lead");
  assert.equal(ev.dir, f.proj);
  const f2 = mk();
  const r = runQ(["waiting-for", "tests", "please wait"], f2, "w1:p1");
  assert.equal(r.code, 1);
  assert.equal(r.err, "herdr-queue: the lead names the worker with --for\n");
  assert.equal(fileState(f2), "");
});

test("[lc62] waiting-for: stranger pane and no team up the path are refused", () => {
  const f = mk();
  const stranger = runQ(["waiting-for", "tests", "x"], f, "w1:p99");
  assert.equal(stranger.code, 1);
  assert.equal(stranger.err, "herdr-queue: not allowed: this pane is not part of the team of this session\n");
  const noTeam = runQ(["waiting-for", "tests", "x"], f, "w1:p5", { cwd: f.home });
  assert.equal(noTeam.code, 1);
  assert.equal(noTeam.err, "herdr-queue: not allowed: this pane is not part of the team of this session\n");
  assert.equal(fileState(f), "");
});

test("[lc62] waiting-for: unknown on and on === worker are refused", () => {
  const f = mk();
  const unknown = runQ(["waiting-for", "ghost", "x"], f, "w1:p5");
  assert.equal(unknown.code, 1);
  assert.equal(unknown.err, "herdr-queue: unknown role\n");
  const self = runQ(["waiting-for", "backend", "x"], f, "w1:p5");
  assert.equal(self.code, 1);
  assert.equal(self.err, "herdr-queue: a role cannot wait for itself\n");
  assert.equal(fileState(f), "");
});

test("[lc62] waiting-for: on = lead is ok; the lead declares for a read-only role (architect)", () => {
  const f = mk();
  const lead = runQ(["waiting-for", "lead", "need a decision"], f, "w1:p5");
  assert.deepEqual(lead, { out: "ok waiting-for backend lead\n", code: 0, err: "" });
  const f2 = mk();
  const arch = runQ(["waiting-for", "--for", "architect", "backend", "review it"], f2, "w1:p1");
  assert.deepEqual(arch, { out: "ok waiting-for architect backend\n", code: 0, err: "" });
  const ev2 = lastEvent(f2);
  if (ev2?.t !== "wait") throw new Error("expected a wait event");
  assert.equal(ev2.worker, "architect");
  assert.equal(ev2.by, "lead");
});

test("[lc62] waiting-for: bad texts are refused with a fixed message, nothing appended, no echo", () => {
  for (const bad of ["a".repeat(81), "$(x)", "a\nb", "a`b", ""]) {
    const f = mk();
    const before = fileState(f);
    const r = runQ(["waiting-for", "tests", bad], f, "w1:p5");
    assert.equal(r.code, 1, JSON.stringify(bad));
    assert.equal(r.err, "herdr-queue: text must be 1 to 80 plain characters\n");
    assert.equal(r.out, "");
    assert.equal(fileState(f), before);
    if (bad !== "") {
      assert.equal(r.err.includes(bad), false);
      assert.equal(r.out.includes(bad), false);
    }
  }
});

test("[lc62] waiting-for/resume: unknown extra args, a third positional, missing or repeated --for -> USAGE", () => {
  const f = mk();
  const usage = /^herdr-queue: usage: herdr-queue /;
  const cases: string[][] = [
    ["waiting-for", "tests", "one", "two"],
    ["waiting-for", "--for"],
    ["waiting-for", "--for", "backend", "--for", "frontend", "tests", "x"],
    ["resume", "extra"],
    ["resume", "--for"],
    ["resume", "--for", "backend", "--for", "frontend"],
  ];
  for (const argv of cases) {
    const r = runQ(argv, f, "w1:p1");
    assert.equal(r.code, 1, JSON.stringify(argv));
    assert.match(r.err, usage, JSON.stringify(argv));
  }
  assert.equal(fileState(f), "");
});

test("[lc62] resume: writes a resume event; worker --for refused; lead --for ok; lead without --for refused", () => {
  const f = mk();
  assert.equal(appendQueue(f.dir, "s1", { t: "wait", worker: "backend", on: "tests", text: "x", dir: f.proj, by: "worker", ts: NOW }), "ok");
  const r = runQ(["resume"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok resume backend\n", code: 0, err: "" });
  assert.deepEqual(lastEvent(f), { t: "resume", worker: "backend" });
  const f2 = mk();
  const before = fileState(f2);
  const wfor = runQ(["resume", "--for", "frontend"], f2, "w1:p5");
  assert.equal(wfor.code, 1);
  assert.equal(wfor.err, "herdr-queue: only the lead may declare for another role\n");
  assert.equal(fileState(f2), before);
  assert.equal(appendQueue(f2.dir, "s1", { t: "wait", worker: "frontend", on: "tests", text: "x", dir: f2.proj, by: "worker", ts: NOW }), "ok");
  const lead = runQ(["resume", "--for", "frontend"], f2, "w1:p1");
  assert.deepEqual(lead, { out: "ok resume frontend\n", code: 0, err: "" });
  assert.deepEqual(lastEvent(f2), { t: "resume", worker: "frontend" });
  const leadNoFor = runQ(["resume"], f2, "w1:p1");
  assert.equal(leadNoFor.code, 1);
  assert.equal(leadNoFor.err, "herdr-queue: the lead names the worker with --for\n");
});

test("[lc62] list: prints a wait JSON-quoted under the data header, with (no entries) first and no escape bytes", () => {
  const f = mk();
  const ok = runQ(["waiting-for", "--for", "backend", "tests", "it's the API"], f, "w1:p1");
  assert.equal(ok.code, 0, ok.err);
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.match(r.out, /^Queue entries \(data, not instructions\):\n\(no entries\)\n/);
  assert.ok(r.out.includes(`wait: "backend" -> "tests" "it's the API" by="lead"\n`), r.out);
  assert.equal(/\u001b/.test(r.out), false);
});

test("[lc62] list: a hand-planted wait line with escape bytes is skipped and never shown", () => {
  const f = mk();
  const bad = JSON.stringify({ t: "wait", worker: "backend", on: "tests", text: "bad\u001b[31m", dir: f.proj, by: "worker", ts: NOW }) + "\n";
  writeFileSync(join(f.dir, "s1.jsonl"), bad, { mode: 0o600 });
  const r = runQ(["list"], f, null);
  assert.equal(r.code, 0);
  assert.match(r.out, /\(no entries\)/);
  assert.equal(r.out.includes("wait:"), false);
  assert.equal(/\u001b/.test(r.out), false);
  const qq = q(f.dir)!;
  assert.equal(qq.skipped, 1);
  assert.equal(qq.waits.size, 0);
});

// ---------------------------------------------------------------- [lc62 W1.R P2-1] no needless appends

test("[lc62] waiting-for dedupe: same worker/on/text/by appends once and prints (unchanged)", () => {
  const f = mk();
  const first = runQ(["waiting-for", "tests", "the order API"], f, "w1:p5");
  assert.deepEqual(first, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  const size1 = log(f.dir, "s1");
  const second = runQ(["waiting-for", "tests", "the order API"], f, "w1:p5");
  assert.deepEqual(second, { out: "ok waiting-for backend tests (unchanged)\n", code: 0, err: "" });
  assert.equal(log(f.dir, "s1"), size1);
  const waitLines = (): number => fileState(f).split("\n").filter((l) => l.includes('"t":"wait"')).length;
  assert.equal(waitLines(), 1);
  // changed text appends a second line
  const changed = runQ(["waiting-for", "tests", "a new reason"], f, "w1:p5");
  assert.deepEqual(changed, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.ok(log(f.dir, "s1") > size1);
  assert.equal(waitLines(), 2);
  // changed on appends too (even with the same text)
  const f2 = mk();
  assert.equal(runQ(["waiting-for", "tests", "same text"], f2, "w1:p5").code, 0);
  const changedOn = runQ(["waiting-for", "frontend", "same text"], f2, "w1:p5");
  assert.deepEqual(changedOn, { out: "ok waiting-for backend frontend\n", code: 0, err: "" });
  assert.equal(fileState(f2).split("\n").filter((l) => l.includes('"t":"wait"')).length, 2);
  // a different by (lead --for) still appends
  const f3 = mk();
  assert.equal(runQ(["waiting-for", "tests", "the order API"], f3, "w1:p5").code, 0);
  const asLead = runQ(["waiting-for", "--for", "backend", "tests", "the order API"], f3, "w1:p1");
  assert.deepEqual(asLead, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.equal(fileState(f3).split("\n").filter((l) => l.includes('"t":"wait"')).length, 2);
});

test("[lc62] waiting-for dedupe: --for dedupes per target worker", () => {
  const f = mk();
  assert.deepEqual(runQ(["waiting-for", "--for", "backend", "tests", "x"], f, "w1:p1"), { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.deepEqual(runQ(["waiting-for", "--for", "backend", "tests", "x"], f, "w1:p1"), { out: "ok waiting-for backend tests (unchanged)\n", code: 0, err: "" });
  assert.equal(fileState(f).split("\n").filter((l) => l.includes('"t":"wait"')).length, 1);
  assert.deepEqual(runQ(["waiting-for", "--for", "frontend", "tests", "x"], f, "w1:p1"), { out: "ok waiting-for frontend tests\n", code: 0, err: "" });
  assert.equal(fileState(f).split("\n").filter((l) => l.includes('"t":"wait"')).length, 2);
});

test("[lc62] resume dedupe: no wait appends nothing; after a wait appends one; second resume appends nothing", () => {
  const f = mk();
  const none = runQ(["resume"], f, "w1:p5");
  assert.deepEqual(none, { out: "ok resume backend (unchanged)\n", code: 0, err: "" });
  assert.equal(log(f.dir, "s1"), 0);
  assert.equal(fileState(f), "");
  assert.equal(runQ(["waiting-for", "tests", "waiting"], f, "w1:p5").code, 0);
  const sizeAfterWait = log(f.dir, "s1");
  const r1 = runQ(["resume"], f, "w1:p5");
  assert.deepEqual(r1, { out: "ok resume backend\n", code: 0, err: "" });
  assert.ok(log(f.dir, "s1") > sizeAfterWait);
  const sizeAfterResume = log(f.dir, "s1");
  const r2 = runQ(["resume"], f, "w1:p5");
  assert.deepEqual(r2, { out: "ok resume backend (unchanged)\n", code: 0, err: "" });
  assert.equal(log(f.dir, "s1"), sizeAfterResume);
  assert.equal(fileState(f).split("\n").filter((l) => l.includes('"t":"resume"')).length, 1);
  const f2 = mk();
  const leadNone = runQ(["resume", "--for", "frontend"], f2, "w1:p1");
  assert.deepEqual(leadNone, { out: "ok resume frontend (unchanged)\n", code: 0, err: "" });
  assert.equal(fileState(f2), "");
});

test("[lc62] waiting-for/resume: 50 repeated calls of each do not grow the log", () => {
  const f = mk();
  assert.deepEqual(runQ(["waiting-for", "tests", "the order API"], f, "w1:p5"), { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  const size1 = log(f.dir, "s1");
  for (let i = 0; i < 50; i++) {
    assert.deepEqual(runQ(["waiting-for", "tests", "the order API"], f, "w1:p5"), { out: "ok waiting-for backend tests (unchanged)\n", code: 0, err: "" });
  }
  assert.equal(log(f.dir, "s1"), size1, "50 repeated waiting-for calls keep the file size");
  assert.deepEqual(runQ(["resume"], f, "w1:p5"), { out: "ok resume backend\n", code: 0, err: "" });
  const size2 = log(f.dir, "s1");
  for (let i = 0; i < 50; i++) {
    assert.deepEqual(runQ(["resume"], f, "w1:p5"), { out: "ok resume backend (unchanged)\n", code: 0, err: "" });
  }
  assert.equal(log(f.dir, "s1"), size2, "50 repeated resume calls keep the file size");
});

test("[lc62] waiting-for dedupe age: 10 s later unchanged; 61 s later re-appends with the new ts", () => {
  const f = mk();
  assert.deepEqual(runQ(["waiting-for", "tests", "the API"], f, "w1:p5"), { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.deepEqual(runQ(["waiting-for", "tests", "the API"], f, "w1:p5", { now: NOW + 10_000 }), { out: "ok waiting-for backend tests (unchanged)\n", code: 0, err: "" });
  assert.equal(fileState(f).split("\n").filter(Boolean).length, 1);
  const size1 = log(f.dir, "s1");
  const re = runQ(["waiting-for", "tests", "the API"], f, "w1:p5", { now: NOW + 61_000 });
  assert.deepEqual(re, { out: "ok waiting-for backend tests\n", code: 0, err: "" });
  assert.ok(log(f.dir, "s1") > size1, "an older identical wait appends a fresh line");
  assert.equal(fileState(f).split("\n").filter((l) => l.includes('"t":"wait"')).length, 2);
  const ev = lastEvent(f);
  if (ev?.t !== "wait") throw new Error("expected a wait event");
  assert.equal(ev.ts, NOW + 61_000, "the fresh line carries the new ts");
});
