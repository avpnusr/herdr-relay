// lc76-progress: CLI progress command (caller rules, validation, rate limit, log budget) on tmpDir fixtures.
import { tmpDir } from "../../src/server/testtmp.ts";
import { appendQueue, ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { parseQueueLine, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { run } from "./herdr-queue.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW = 1765950000000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const mk = () => {
  const home = realpathSync(tmpDir("hqp-home-"));
  const projRoot = realpathSync(tmpDir("hqp-proj-"));
  roots.push(home, projRoot);
  const dir = join(home, "queue");
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# a\n", { mode: 0o600 });
  const roles: Record<string, { pane: string; terminal: string }> = {};
  for (const [r, p] of [["backend", "w1:p5"], ["frontend", "w1:p6"], ["tests", "w1:p7"], ["architect", "w1:p9"], ["reviewer", "w1:p12"]]) {
    roles[r] = { pane: p, terminal: `term_${r}` };
  }
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  return { home, dir, proj };
};
const addProj = (f: ReturnType<typeof mk>, name: string): ReturnType<typeof mk> => {
  const root = realpathSync(tmpDir("hqp-proj-"));
  roots.push(root);
  const proj = join(root, name);
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# a\n", { mode: 0o600 });
  const roles: Record<string, { pane: string; terminal: string }> = {
    backend: { pane: "w1:p5", terminal: "term_backend" },
    frontend: { pane: "w1:p6", terminal: "term_frontend" },
  };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  return { ...f, proj };
};
const envOf = (pane: string | null): NodeJS.ProcessEnv =>
  ({ HERDR_SESSION: "s1", ...(pane === null ? {} : { HERDR_PANE_ID: pane }) });
const runQ = (argv: string[], f: ReturnType<typeof mk>, pane: string | null, now = NOW) =>
  run(argv, envOf(pane), { dir: f.dir, cwd: f.proj, home: f.home, uid: process.getuid?.() ?? 0, now });
const q = (dir: string): QueueState => {
  const r = readQueue(dir, "s1");
  assert.ok(r && r.state === "ok");
  return r.q;
};
const lines = (dir: string): string[] => {
  try { return readFileSync(join(dir, "s1.jsonl"), "utf8").split("\n").filter((l) => l !== ""); } catch { return []; }
};
const lastEvent = (dir: string): QueueEvent | undefined => parseQueueLine(lines(dir).at(-1) ?? "");
let seq = 0;
const seed = (f: ReturnType<typeof mk>, over: Partial<Extract<QueueEvent, { t: "assign" }>> = {}): string => {
  const id = (++seq).toString(16).padStart(8, "0");
  const ev: Extract<QueueEvent, { t: "assign" }> = {
    t: "assign", id, task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task",
    title: "Title", dir: f.proj, ts: NOW - 1000, ...over,
  };
  assert.equal(appendQueue(f.dir, "s1", ev), "ok");
  return id;
};
const deny = (f: ReturnType<typeof mk>, argv: string[], pane: string, re: RegExp): void => {
  const before = lines(f.dir).length;
  const r = runQ(argv, f, pane);
  assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.out}${r.err}`);
  assert.match(r.err, re);
  assert.equal(r.err.includes(f.proj) || r.err.includes(f.home) || r.err.includes(f.dir), false, `err leaks path: ${r.err}`);
  assert.equal(r.out.includes(f.proj) || r.out.includes(f.home), false, `out leaks path: ${r.out}`);
  assert.equal(lines(f.dir).length, before, "no event on refusal");
};

test("worker reports progress on its own open assignment", () => {
  const f = mk();
  seed(f, { task: "lc76-x" });
  const r = runQ(["progress", "lc76-x", "3/10", "Tests"], f, "w1:p5");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.includes("3/10"), true);
  const ev = lastEvent(f.dir);
  assert.deepEqual(ev, { t: "progress", task: "lc76-x", worker: "backend", done: 3, total: 10, label: "Tests", ts: NOW });
  assert.deepEqual(q(f.dir).assigns[0]!.progress, { done: 3, total: 10, label: "Tests", at: NOW });
});

test("lead reports its own task (without --for and with --for lead) and for a worker with --for", () => {
  const f = mk();
  seed(f, { task: "lead1", worker: "lead", from: "lead", by: "lead" });
  const a = runQ(["progress", "lead1", "2/4", "Reading"], f, "w1:p1");
  assert.equal(a.code, 0, a.err);
  assert.deepEqual(lastEvent(f.dir), { t: "progress", task: "lead1", worker: "lead", done: 2, total: 4, label: "Reading", ts: NOW });
  assert.equal(runQ(["progress", "lead1", "3/4", "--for", "lead", "Writing"], f, "w1:p1", NOW + 31_000).code, 0);
  const b = runQ(["progress", "lead1", "4/4", "Done", "--for", "lead"], f, "w1:p1", NOW + 62_000);
  assert.equal(b.code, 0, b.err);
  seed(f, { task: "w1", worker: "backend" });
  const c = runQ(["progress", "w1", "1/2", "Half", "--for", "backend"], f, "w1:p1");
  assert.equal(c.code, 0, c.err);
  assert.equal((lastEvent(f.dir) as Extract<QueueEvent, { t: "progress" }>).worker, "backend");
  assert.equal(q(f.dir).assigns.find((x) => x.task === "w1")!.progress?.done, 1);
});

test("caller rules: own task only for a worker, --for lead-only, unknown role, ambiguous refused", () => {
  const f = mk();
  seed(f, { task: "own", worker: "backend" });
  deny(f, ["progress", "own", "1/2", "x"], "w1:p6", /not found/);
  deny(f, ["progress", "own", "1/2", "x", "--for", "backend"], "w1:p5", /only the lead may name another role/);
  deny(f, ["progress", "own", "1/2", "x", "--for", "nobody"], "w1:p1", /unknown role/);
  deny(f, ["progress", "nope", "1/2", "x"], "w1:p1", /not found/);
  deny(f, ["progress", "own", "1/2", "x"], "w1:p99", /not allowed: this pane is not part of the team of this session/);
});

test("ambiguous task: two workers open, --for picks one; lead own + worker open needs --for lead", () => {
  const f = mk();
  seed(f, { task: "dup", worker: "backend" });
  seed(f, { task: "dup", worker: "frontend" });
  deny(f, ["progress", "dup", "1/2", "x"], "w1:p1", /several roles have this task: pass --for <role>/);
  const ok = runQ(["progress", "dup", "1/2", "x", "--for", "frontend"], f, "w1:p1");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(q(f.dir).assigns.find((a) => a.worker === "frontend")!.progress?.done, 1);
  assert.equal(q(f.dir).assigns.find((a) => a.worker === "backend")!.progress, undefined);
  const f2 = mk();
  seed(f2, { task: "mix", worker: "backend" });
  seed(f2, { task: "mix", worker: "lead", from: "lead", by: "lead" });
  deny(f2, ["progress", "mix", "1/2", "x"], "w1:p1", /several roles have this task: pass --for <role>/);
  const self = runQ(["progress", "mix", "1/2", "x", "--for", "lead"], f2, "w1:p1");
  assert.equal(self.code, 0, self.err);
  assert.equal(q(f2.dir).assigns.find((a) => a.worker === "lead")!.progress?.done, 1);
  assert.equal(q(f2.dir).assigns.find((a) => a.worker === "backend")!.progress, undefined);
});

test("queued (unsent) assignment refuses progress until sent", () => {
  const f = mk();
  const add = runQ(["add", "backend", ".herdr-team/briefs/a.md", "--title", "Queued task"], f, "w1:p1");
  assert.equal(add.code, 0, add.err);
  const id = /^added ([0-9a-f]{8})\n$/.exec(add.out)![1]!;
  deny(f, ["progress", "a", "1/2", "x"], "w1:p5", /not found/);
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id, ts: NOW - 100 }), "ok");
  const ok = runQ(["progress", "a", "1/2", "x"], f, "w1:p5");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(q(f.dir).assigns[0]!.progress?.done, 1);
});

test("input validation: usage, fraction, label, task, pane required; no write on refusal", () => {
  const f = mk();
  seed(f, { task: "t1" });
  deny(f, ["progress", "t1", "1/2"], "w1:p5", /usage: herdr-queue/);
  deny(f, ["progress", "t1", "1/2", "x", "extra"], "w1:p5", /usage: herdr-queue/);
  deny(f, ["progress", "-bad", "1/2", "x"], "w1:p5", /usage: herdr-queue/);
  deny(f, ["progress", "t1", "1/2", "x", "--bogus", "1"], "w1:p5", /usage: herdr-queue/);
  for (const frac of ["1", "1/", "/2", "1/2/3", "1/0", "0/0", "5/4", "1000001/1000001", "1.5/2", "a/b", "12345678/2", "00000001/2", "1/00000002", "1/1000001"]) {
    deny(f, ["progress", "t1", frac, "x"], "w1:p5", /progress must be done\/total/);
  }
  for (const label of ["", " ", "!!!", "a".repeat(61), " x", "x ", "a\nb", "a<b"]) {
    deny(f, ["progress", "t1", "1/2", label], "w1:p5", /label must be 1 to 60 plain characters/);
  }
  const noPane = runQ(["progress", "t1", "1/2", "x"], f, null);
  assert.equal(noPane.code, 1);
  assert.match(noPane.err, /run this inside a herdr pane/);
  assert.equal(q(f.dir).assigns[0]!.progress, undefined);
});

test("rate limit: one write per assignment per 30 s, first done==total excepted; alternating 399/400 and 400/400", () => {
  const f = mk();
  seed(f, { task: "r", ts: NOW - 1000 });
  const r1 = runQ(["progress", "r", "399/400", "Tests"], f, "w1:p5", NOW);
  assert.equal(r1.code, 0, r1.err);
  assert.equal(lines(f.dir).length, 2);
  const r2 = runQ(["progress", "r", "400/400", "Tests"], f, "w1:p5", NOW + 1000);
  assert.equal(r2.code, 0, r2.err);
  assert.equal(lastEvent(f.dir)?.t, "progress", "first done==total writes inside 30 s");
  assert.equal(lines(f.dir).length, 3);
  for (const [frac, at] of [["399/400", NOW + 2000], ["400/400", NOW + 3000]] as Array<[string, number]>) {
    const s = runQ(["progress", "r", frac, "Tests"], f, "w1:p5", at);
    assert.deepEqual(s, { out: "skipped\n", code: 0, err: "" }, `${frac} is rate-limited`);
    assert.equal(lines(f.dir).length, 3);
  }
  const late = runQ(["progress", "r", "399/400", "Tests"], f, "w1:p5", NOW + 31_000);
  assert.equal(late.code, 0, late.err);
  assert.equal(lines(f.dir).length, 4, "a write after 30 s is allowed");
  const again = runQ(["progress", "r", "400/400", "Tests"], f, "w1:p5", NOW + 31_500);
  assert.deepEqual(again, { out: "skipped\n", code: 0, err: "" });
  const later = runQ(["progress", "r", "400/400", "Tests"], f, "w1:p5", NOW + 61_000);
  assert.equal(later.code, 0, later.err);
  assert.equal(lines(f.dir).length, 5);
});

test("log budget: over 512 KiB progress skips (exit 0, skipped, file unchanged), done and add still work", () => {
  const f = mk();
  seed(f, { task: "big", ts: NOW - 1000 });
  const p = join(f.dir, "s1.jsonl");
  const filler = '{"t":"release","worker":"*"}\n'.repeat(20_000); // ~580 KB
  writeFileSync(p, readFileSync(p, "utf8") + filler, { mode: 0o600 });
  assert.ok(statSync(p).size > 512 * 1024);
  const before = readFileSync(p);
  const r = runQ(["progress", "big", "1/2", "Stage"], f, "w1:p5");
  assert.deepEqual(r, { out: "skipped (log budget used)\n", code: 0, err: "" });
  assert.deepEqual(readFileSync(p), before, "log unchanged on skipped progress");
  const done = runQ(["done", "big"], f, "w1:p5");
  assert.equal(done.code, 0, done.err);
  assert.equal(q(f.dir).assigns.find((a) => a.task === "big")!.doneAt, NOW);
  const add = runQ(["add", "backend", ".herdr-team/briefs/a.md"], f, "w1:p1");
  assert.equal(add.code, 0, add.err);
  assert.equal(q(f.dir).entries.some((e) => e.task === "a"), true);
});

test("clock guard: now before assign.ts skips (exit 0, skipped), nothing appended", () => {
  const f = mk();
  seed(f, { task: "c1", ts: NOW });
  const before = lines(f.dir).length;
  const r = runQ(["progress", "c1", "1/2", "Stage"], f, "w1:p5", NOW - 1);
  assert.deepEqual(r, { out: "skipped\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, before, "no event before assign.ts");
  const ok = runQ(["progress", "c1", "1/2", "Stage"], f, "w1:p5", NOW);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(lines(f.dir).length, before + 1);
});

test("clock guard: now before previous progress.at skips, nothing appended", () => {
  const f = mk();
  seed(f, { task: "c2", ts: NOW - 1000 });
  const first = runQ(["progress", "c2", "1/2", "Stage"], f, "w1:p5", NOW);
  assert.equal(first.code, 0, first.err);
  const before = lines(f.dir).length;
  const r = runQ(["progress", "c2", "2/2", "Stage"], f, "w1:p5", NOW - 1);
  assert.deepEqual(r, { out: "skipped\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, before, "no event before progress.at");
  assert.equal(q(f.dir).assigns[0]!.progress?.done, 1);
});

test("project check: two projects, same role and task id; progress from the other project -> not found", () => {
  const f = mk();
  const b = addProj(f, "projB");
  seed(f, { task: "shared", worker: "backend", dir: f.proj, title: "A" });
  const before = lines(f.dir).length;
  const denied = runQ(["progress", "shared", "1/2", "Stage"], b, "w1:p5");
  assert.equal(denied.code, 1, denied.out);
  assert.match(denied.err, /not found/);
  assert.equal(lines(f.dir).length, before, "other project's assignment gets no progress");
  assert.equal(q(f.dir).assigns[0]!.progress, undefined);
  const ok = runQ(["progress", "shared", "1/2", "Stage"], f, "w1:p5");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(q(f.dir).assigns[0]!.progress?.done, 1);
});

// ---------------------------------------------------------------- lc85-a1: structured progress CLI
test("lc85: count-less '-' report, stages, failed and next are stored; by=lead only when lead reports for a worker", () => {
  const f = mk();
  seed(f, { task: "s1", worker: "backend" });
  const r = runQ(["progress", "s1", "-", "Implementing the phone sheet"], f, "w1:p5");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "ok s1 backend\n");
  assert.deepEqual(lastEvent(f.dir), { t: "progress", task: "s1", worker: "backend", label: "Implementing the phone sheet", ts: NOW });
  assert.equal("done" in q(f.dir).assigns[0]!.progress!, false);

  const st = runQ(["progress", "s1", "2/5", "Unit tests", "--failed", "1", "--stages", "Build=ok,Unit tests=now,Report", "--next", "Fix one test"], f, "w1:p5", NOW + 31_000);
  assert.equal(st.code, 0, st.err);
  assert.deepEqual(lastEvent(f.dir), {
    t: "progress", task: "s1", worker: "backend", label: "Unit tests", ts: NOW + 31_000,
    done: 2, total: 5, failed: 1,
    stages: [{ name: "Build", state: "ok" }, { name: "Unit tests", state: "now" }, { name: "Report", state: "todo" }],
    next: "Fix one test",
  });
  // lead reports for a worker: by "lead"
  const lead = runQ(["progress", "s1", "-", "Checking", "--for", "backend"], f, "w1:p1", NOW + 62_000);
  assert.equal(lead.code, 0, lead.err);
  assert.equal((lastEvent(f.dir) as Extract<QueueEvent, { t: "progress" }>).by, "lead");
  // worker itself: no by
  assert.equal("by" in (lastEvent(f.dir) as Extract<QueueEvent, { t: "progress" }>), true, "precondition");
  const own = runQ(["progress", "s1", "-", "Checking again"], f, "w1:p5", NOW + 93_000);
  assert.equal(own.code, 0, own.err);
  assert.equal("by" in (lastEvent(f.dir) as Extract<QueueEvent, { t: "progress" }>), false);
  // lead's own task: never by
  const f2 = mk();
  seed(f2, { task: "lead1", worker: "lead", from: "lead", by: "lead" });
  const self = runQ(["progress", "lead1", "-", "Reading"], f2, "w1:p1");
  assert.equal(self.code, 0, self.err);
  assert.equal("by" in (lastEvent(f2.dir) as Extract<QueueEvent, { t: "progress" }>), false);
});

test("lc85: a count-less report inside 30 s is skipped (undefined === undefined is not done == total); a stage change does not bypass", () => {
  const f = mk();
  seed(f, { task: "r1", ts: NOW - 1000 });
  const first = runQ(["progress", "r1", "-", "Start"], f, "w1:p5", NOW);
  assert.equal(first.code, 0, first.err);
  const n = lines(f.dir).length;
  const quick = runQ(["progress", "r1", "-", "Next thing"], f, "w1:p5", NOW + 1000);
  assert.deepEqual(quick, { out: "skipped\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, n, "count-less report inside 30 s skipped");
  const st1 = runQ(["progress", "r1", "-", "Build", "--stages", "Build=now,Tests"], f, "w1:p5", NOW + 31_000);
  assert.equal(st1.code, 0, st1.err);
  const st2 = runQ(["progress", "r1", "-", "Tests", "--stages", "Build=ok,Tests=now"], f, "w1:p5", NOW + 32_000);
  assert.deepEqual(st2, { out: "skipped\n", code: 0, err: "" }, "a stage change does not bypass the 30 s");
  // first done==total still passes inside 30 s
  const c = runQ(["progress", "r1", "2/2", "Done"], f, "w1:p5", NOW + 33_000);
  assert.equal(c.code, 0, c.err);
});

test("lc85: bad stages/failed/next refused, no write", () => {
  const f = mk();
  seed(f, { task: "v1" });
  const long = (n: number) => (Array.from({ length: 13 }, (_, i) => `S${i}=todo`).slice(0, n).join(","));
  deny(f, ["progress", "v1", "1/2", "x", "--stages", long(1)], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", long(13)], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "-", "x", "--stages", "A=now,B=now"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", "A=ok,B=todo"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", "A=ok,A=now"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", "A,b=ok,C=todo"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", "A\u202Eb=ok,C=todo"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--stages", "A=done,C=todo"], "w1:p5", /stages/);
  deny(f, ["progress", "v1", "1/2", "x", "--failed", "3"], "w1:p5", /failed/);
  deny(f, ["progress", "v1", "1/2", "x", "--failed", "-1"], "w1:p5", /failed/);
  deny(f, ["progress", "v1", "-", "x", "--failed", "0"], "w1:p5", /failed/);
  deny(f, ["progress", "v1", "1/2", "x", "--next", "x".repeat(61)], "w1:p5", /next/);
});

test("lc85: a progress line over 1024 bytes is refused by the CLI, log unchanged", () => {
  const f = mk();
  seed(f, { task: "sz" });
  const names = Array.from({ length: 12 }, (_, i) => "é".repeat(39) + "abcdefghijkl"[i]);
  const list = names.map((n) => `${n}=todo`).join(",");
  const before = readFileSync(join(f.dir, "s1.jsonl"));
  const r = runQ(["progress", "sz", "-", "Big", "--stages", list], f, "w1:p5");
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /too long/);
  assert.deepEqual(readFileSync(join(f.dir, "s1.jsonl")), before, "log unchanged");
});
