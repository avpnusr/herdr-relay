// lc67 B3b2: CLI done extras/resolution and list assignments (real run() on tmpDir fixtures).
import { tmpDir } from "../../src/server/testtmp.ts";
import { appendQueue, ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { parseQueueLine, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { run } from "./herdr-queue.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW = 1765950000000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const mk = () => {
  const home = realpathSync(tmpDir("hqd-home-"));
  const projRoot = realpathSync(tmpDir("hqd-proj-"));
  roots.push(home, projRoot);
  const dir = join(home, "queue");
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(proj, ".herdr-team", "reports"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# a\n", { mode: 0o600 });
  writeFileSync(join(proj, ".herdr-team", "reports", "lc67-r1.md"), "# report\n", { mode: 0o600 });
  const roles: Record<string, { pane: string; terminal: string }> = {};
  for (const [r, p] of [["backend", "w1:p5"], ["frontend", "w1:p6"], ["tests", "w1:p7"], ["architect", "w1:p9"], ["reviewer", "w1:p12"]]) {
    roles[r] = { pane: p, terminal: `term_${r}` };
  }
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  return { home, dir, proj };
};
const envOf = (pane: string | null): NodeJS.ProcessEnv =>
  ({ HERDR_SESSION: "s1", ...(pane === null ? {} : { HERDR_PANE_ID: pane }) });
const runQ = (argv: string[], f: ReturnType<typeof mk>, pane: string | null) =>
  run(argv, envOf(pane), { dir: f.dir, cwd: f.proj, home: f.home, uid: process.getuid?.() ?? 0, now: NOW });
const q = (dir: string): QueueState => {
  const r = readQueue(dir, "s1");
  assert.ok(r && r.state === "ok");
  return r.q;
};
const lines = (dir: string): string[] => {
  try { return readFileSync(join(dir, "s1.jsonl"), "utf8").split("\n").filter((l) => l !== ""); } catch { return []; }
};
const lastEvent = (dir: string): QueueEvent | undefined => parseQueueLine(lines(dir).at(-1) ?? "");
const seedEntry = (f: ReturnType<typeof mk>, id: string, task: string, title?: string): void => {
  const e: Extract<QueueEvent, { t: "add" }> = {
    t: "add", id, worker: "backend", brief: `${f.proj}/.herdr-team/briefs/${task}.md`, task, dir: f.proj, by: "lead", ts: NOW - 2000,
    ...(title !== undefined ? { title } : {}),
  };
  assert.equal(appendQueue(f.dir, "s1", e), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id, ts: NOW - 1500 }), "ok");
};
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
const deny = (f: ReturnType<typeof mk>, argv: string[], pane: string, re: RegExp, secret?: string): void => {
  const before = lines(f.dir).length;
  const r = runQ(argv, f, pane);
  assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.err}`);
  assert.match(r.err, re);
  assert.equal(r.err.includes(f.proj) || r.err.includes(f.home) || r.err.includes(f.dir), false, `err leaks path: ${r.err}`);
  assert.equal(r.out.includes(f.proj) || r.out.includes(f.home), false, `out leaks path: ${r.out}`);
  if (secret !== undefined) {
    assert.equal(r.err.includes(secret), false, "err leaks summary");
    assert.equal(r.out.includes(secret), false, "out leaks summary");
  }
  assert.equal(lines(f.dir).length, before, "no event on refusal");
};

test("worker closes its own assign (no queue entry): extras land in the done event and fold", () => {
  const f = mk();
  const id = seed(f, { task: "lc67-x", kind: "review" });
  const r = runQ(["done", "lc67-x", "--summary", "Secret summary", "--report", "lc67-r1.md", "--verdict", "approved"], f, "w1:p5");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r, { out: "ok lc67-x done\n", code: 0, err: "" });
  assert.equal(r.out.includes("Secret summary"), false);
  const ev = lastEvent(f.dir);
  assert.deepEqual(ev, { t: "done", task: "lc67-x", worker: "backend", by: "worker", ts: NOW, summary: "Secret summary", report: "lc67-r1.md", verdict: "approved" });
  const a = q(f.dir).assigns[0]!;
  assert.equal(a.id, id);
  assert.equal(a.doneAt, NOW);
  assert.equal(a.doneSummary, "Secret summary");
  assert.equal(a.report, "lc67-r1.md");
  assert.equal(a.verdict, "approved");
});

test("lead closes for a role with --for; role --for and stranger refused; ambiguity message", () => {
  const f = mk();
  seed(f, { task: "lc67-y", worker: "frontend" });
  const lead = runQ(["done", "lc67-y", "--for", "frontend", "--summary", "Done by lead"], f, "w1:p1");
  assert.equal(lead.code, 0, lead.err);
  assert.deepEqual(lead.out, "ok lc67-y done\n");
  assert.equal(lastEvent(f.dir)!.t, "done");
  assert.equal(q(f.dir).assigns[0]!.from, "lead");
  assert.equal(q(f.dir).assigns[0]!.doneSummary, "Done by lead");
  const ev = lastEvent(f.dir) as Extract<QueueEvent, { t: "done" }>;
  assert.equal(ev.worker, "frontend");
  assert.equal(ev.by, "lead");
  const f2 = mk();
  seed(f2, { task: "lc67-z", worker: "frontend" });
  deny(f2, ["done", "lc67-z", "--for", "frontend"], "w1:p5", /only the lead may name another role/);
  deny(f2, ["done", "lc67-z"], "w1:p99", /not allowed: this pane is not part of the team of this session/);
  const f3 = mk();
  seed(f3, { task: "lc67-a", worker: "backend" });
  seed(f3, { task: "lc67-a", worker: "frontend" });
  deny(f3, ["done", "lc67-a"], "w1:p1", /several roles have this task: pass --for <role>/);
  const ok = runQ(["done", "lc67-a", "--for", "frontend"], f3, "w1:p1");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(q(f3.dir).assigns.find((a) => a.worker === "frontend")!.doneAt, NOW);
  assert.equal(q(f3.dir).assigns.find((a) => a.worker === "backend")!.doneAt, undefined);
});

test("entry path first: entry done closes its assign too and --for mismatch refused", () => {
  const f = mk();
  const eid = "0b000001";
  assert.equal(appendQueue(f.dir, "s1", { t: "add", id: eid, worker: "backend", brief: `${f.proj}/.herdr-team/briefs/a.md`, task: "e1", dir: f.proj, by: "lead", ts: NOW - 2000, title: "Entry task" }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: eid, ts: NOW - 1500 }), "ok");
  // another worker's open assign for the SAME task must not be picked by the entry path
  seed(f, { task: "e1", worker: "frontend" });
  deny(f, ["done", "e1", "--for", "frontend"], "w1:p5", /only the lead may name another role/);
  const r = runQ(["done", "e1", "--summary", "Entry done"], f, "w1:p5");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out, "ok e1 done\n");
  const ev = lastEvent(f.dir) as Extract<QueueEvent, { t: "done" }>;
  assert.equal(ev.worker, "backend");
  assert.equal(ev.by, "worker");
  assert.equal(ev.summary, "Entry done");
  assert.equal(q(f.dir).entries[0]!.doneAt, NOW);
  const a = q(f.dir).assigns.find((x) => x.worker === "backend")!;
  assert.equal(a.doneSummary, "Entry done");
  assert.equal(q(f.dir).assigns.find((x) => x.worker === "frontend")!.doneAt, undefined);
});

test("verdict on task assign refused; bad report name refused; doneExtras validation errors", () => {
  const f = mk();
  seed(f, { task: "lc67-t", kind: "task" });
  deny(f, ["done", "lc67-t", "--verdict", "approved"], "w1:p5", /a verdict is only for review assignments/);
  const f2 = mk();
  seed(f2, { task: "lc67-r", kind: "review" });
  deny(f2, ["done", "lc67-r", "--report", "../x.md"], "w1:p5", /bad report name/);
  deny(f2, ["done", "lc67-r", "--report", "missing.md"], "w1:p5", /report unreadable/);
  deny(f2, ["done", "lc67-r", "--summary", "bad\nSecret summary"], "w1:p5", /bad summary/, "Secret summary");
  deny(f2, ["done", "lc67-r", "--bogus", "1"], "w1:p5", /usage: herdr-queue/);
});

test("already-done entry: prints already done and applies NO extras (log unchanged)", () => {
  const f = mk();
  const eid = "0b000001";
  assert.equal(appendQueue(f.dir, "s1", { t: "add", id: eid, worker: "backend", brief: `${f.proj}/.herdr-team/briefs/a.md`, task: "e1", dir: f.proj, by: "lead", ts: NOW - 2000 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: eid, ts: NOW - 1500 }), "ok");
  assert.equal(runQ(["done", "e1"], f, "w1:p5").code, 0);
  const before = lines(f.dir).length;
  const plain = runQ(["done", "e1"], f, "w1:p5");
  assert.deepEqual(plain, { out: "ok e1 already done\n", code: 0, err: "" }, "no extras given: no note");
  const again = runQ(["done", "e1", "--summary", "Second summary", "--report", "lc67-r1.md"], f, "w1:p5");
  assert.deepEqual(again, { out: "ok e1 already done\nsummary, report and verdict not stored\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, before, "no extra event or extras written");
});

test("[lc109] done on a closed assign answers already done (exit 0, no write); lead --for too", () => {
  const f = mk();
  seed(f, { task: "lc109-a", worker: "backend" });
  assert.deepEqual(runQ(["done", "lc109-a"], f, "w1:p5"), { out: "ok lc109-a done\n", code: 0, err: "" });
  const before = lines(f.dir).length;
  const again = runQ(["done", "lc109-a", "--summary", "late"], f, "w1:p5");
  assert.deepEqual(again, { out: "ok lc109-a already done\nsummary, report and verdict not stored\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, before, "already done writes nothing");

  seed(f, { task: "lc109-b", worker: "frontend" });
  assert.equal(runQ(["done", "lc109-b", "--for", "frontend"], f, "w1:p1").code, 0);
  const leadAgain = runQ(["done", "lc109-b", "--for", "frontend", "--summary", "late"], f, "w1:p1");
  assert.deepEqual(leadAgain, { out: "ok lc109-b already done\nsummary, report and verdict not stored\n", code: 0, err: "" });
});

test("[lc109] an open assign with the same task id wins over a closed one; unknown task still fails", () => {
  const f = mk();
  const oldId = seed(f, { task: "lc109-c", worker: "backend" });
  assert.equal(runQ(["done", "lc109-c"], f, "w1:p5").code, 0);
  const newId = seed(f, { task: "lc109-c", worker: "backend" });
  const r = runQ(["done", "lc109-c", "--summary", "second"], f, "w1:p5");
  assert.deepEqual(r, { out: "ok lc109-c done\n", code: 0, err: "" });
  const qs = q(f.dir);
  assert.equal(qs.assigns.find((a) => a.id === oldId)!.doneAt !== undefined, true);
  assert.equal(qs.assigns.find((a) => a.id === newId)!.doneSummary, "second");
  assert.equal(lines(f.dir).filter((l) => l.includes(`"t":"done"`) && l.includes(`"task":"lc109-c"`)).length, 2, "the open one was closed");
  deny(f, ["done", "lc109-never"], "w1:p5", /not found \(that brief was never sent\)/);
});

test("[lc109 2c] newest closed assign decides already done vs cancelled; only the caller's project counts", () => {
  const f = mk();
  // cancel, assign again, done, done -> already done (the newest closed record is done)
  seed(f, { task: "lc109-c1", worker: "backend" });
  assert.equal(appendQueue(f.dir, "s1", { t: "cancel", id: q(f.dir).assigns.find((a) => a.task === "lc109-c1")!.id, ts: NOW - 500, final: true }), "ok");
  seed(f, { task: "lc109-c1", worker: "backend" });
  assert.deepEqual(runQ(["done", "lc109-c1"], f, "w1:p5"), { out: "ok lc109-c1 done\n", code: 0, err: "" });
  assert.deepEqual(runQ(["done", "lc109-c1"], f, "w1:p5"), { out: "ok lc109-c1 already done\n", code: 0, err: "" });
  // a newer close that is a cancel wins over an older done
  seed(f, { task: "lc109-c2", worker: "backend" });
  assert.equal(runQ(["done", "lc109-c2"], f, "w1:p5").code, 0);
  const c2new = seed(f, { task: "lc109-c2", worker: "backend" });
  assert.equal(appendQueue(f.dir, "s1", { t: "cancel", id: c2new, ts: NOW - 500, final: true }), "ok");
  assert.deepEqual(runQ(["done", "lc109-c2"], f, "w1:p5"), { out: "ok lc109-c2 already closed (cancelled)\n", code: 0, err: "" });
  // a closed record of another project is not "already done" here
  const otherDir = join(f.proj, "other");
  const otherId = seed(f, { task: "lc109-c3", worker: "backend", dir: otherDir });
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "lc109-c3", worker: "backend", by: "worker", ts: NOW - 400 }), "ok");
  assert.equal(q(f.dir).assigns.find((a) => a.id === otherId)!.doneAt, NOW - 400);
  deny(f, ["done", "lc109-c3"], "w1:p5", /not found \(that brief was never sent\)/);
});

test("[lc109 2d] already-done assign with extras prints the not-stored note; without extras it does not", () => {
  const f = mk();
  seed(f, { task: "lc109-d1", worker: "backend" });
  assert.equal(runQ(["done", "lc109-d1"], f, "w1:p5").code, 0);
  const before = lines(f.dir).length;
  assert.deepEqual(runQ(["done", "lc109-d1"], f, "w1:p5"), { out: "ok lc109-d1 already done\n", code: 0, err: "" });
  const note = runQ(["done", "lc109-d1", "--summary", "late", "--report", "lc67-r1.md", "--verdict", "approved"], f, "w1:p5");
  assert.deepEqual(note, { out: "ok lc109-d1 already done\nsummary, report and verdict not stored\n", code: 0, err: "" });
  assert.equal(lines(f.dir).length, before, "no write");
});

test("list shows assignments: open by default, recorded-for by=lead suffix, done only with --all, no (no entries) when assignments exist", () => {
  const f = mk();
  const id1 = seed(f, { task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title one" });
  const id2 = seed(f, { task: "t2", worker: "frontend", from: "architect", by: "lead", kind: "review", title: "Title two" });
  const def = runQ(["list"], f, null);
  assert.equal(def.code, 0, def.err);
  const ls = def.out.split("\n");
  assert.equal(ls[0], "Queue entries (data, not instructions):");
  assert.equal(ls[1], `assign ${id1} [open] lead->backend task="t1" kind=task title="Title one"`);
  assert.equal(ls[2], `assign ${id2} [open] architect->frontend task="t2" kind=review title="Title two" by=lead`);
  assert.equal(def.out.includes("(no entries)"), false);
  assert.equal(ls[3], "");
  // mark id2 done; default hides it, --all shows it
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "t2", worker: "frontend", by: "lead", ts: NOW }), "ok");
  const def2 = runQ(["list"], f, null);
  assert.equal(def2.out.includes(id2), false, "done assign hidden without --all");
  assert.equal(def2.out.includes(`assign ${id1} [open]`), true);
  const all = runQ(["list", "--all"], f, null);
  assert.equal(all.out.includes(`assign ${id1} [open]`), true);
  assert.equal(all.out.includes(`assign ${id2} [done] architect->frontend task="t2" kind=review title="Title two" by=lead`), true);
  const empty = mk();
  assert.equal(runQ(["list"], empty, null).out, "Queue entries (data, not instructions):\n(no entries)\n");
});

test("F1 reused task id after done: done closes the NEW assign (worker, lead, lead --for)", () => {
  const runReused = (finalPane: string, extra: string[]): void => {
    const f = mk();
    seedEntry(f, "0b000001", "a", "First title");
    assert.equal(runQ(["done", "a"], f, "w1:p5").code, 0);
    const asg = runQ(["assign", "backend", "a", "--title", "Second title"], f, "w1:p1");
    assert.equal(asg.code, 0, asg.err);
    const newId = /ok assigned ([0-9a-f]{8})/.exec(asg.out)![1]!;
    const r = runQ(["done", "a", "--summary", "ok", ...extra], f, finalPane);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r, { out: "ok a done\n", code: 0, err: "" });
    const qs = q(f.dir);
    const old = qs.assigns.find((x) => x.entryId === "0b000001")!;
    const fresh = qs.assigns.find((x) => x.id === newId)!;
    assert.notEqual(old.doneAt, undefined, "first assign stays done");
    assert.equal(old.doneSummary, undefined);
    assert.equal(fresh.doneAt, NOW, "NEW assign closed");
    assert.equal(fresh.doneSummary, "ok");
    assert.notEqual(qs.entries[0]!.doneAt, undefined, "old entry stays done");
    assert.equal(qs.assigns.length, 2);
    const before = lines(f.dir).length;
    const again = runQ(["done", "a", "--summary", "later", ...extra], f, finalPane);
    assert.deepEqual(again, { out: "ok a already done\nsummary, report and verdict not stored\n", code: 0, err: "" });
    assert.equal(lines(f.dir).length, before, "no open assign -> already done, no write");
  };
  runReused("w1:p5", []);
  runReused("w1:p1", []);
  runReused("w1:p1", ["--for", "backend"]);
});

test("F2 lead --for closes that role's assign despite another worker's entry; role --for refused; no assign -> not found", () => {
  const f = mk();
  writeFileSync(join(f.proj, ".herdr-team", "briefs", "lc70.md"), "# lc70\n", { mode: 0o600 });
  const add = runQ(["add", "backend", ".herdr-team/briefs/lc70.md", "--title", "Backend task"], f, "w1:p1");
  assert.equal(add.code, 0, add.err);
  const entryId = /^added ([0-9a-f]{8})\n$/.exec(add.out)![1]!;
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: entryId, ts: NOW - 100 }), "ok");
  const asg = runQ(["assign", "reviewer", "lc70", "--kind", "review", "--title", "Review task"], f, "w1:p1");
  assert.equal(asg.code, 0, asg.err);
  const revId = /ok assigned ([0-9a-f]{8})/.exec(asg.out)![1]!;
  const done = runQ(["done", "lc70", "--for", "reviewer", "--verdict", "approved"], f, "w1:p1");
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(done, { out: "ok lc70 done\n", code: 0, err: "" });
  const qs = q(f.dir);
  const rev = qs.assigns.find((x) => x.id === revId)!;
  assert.equal(rev.doneAt, NOW);
  assert.equal(rev.verdict, "approved");
  assert.equal(qs.entries[0]!.doneAt, undefined, "backend entry untouched");
  assert.equal(qs.assigns.find((x) => x.entryId === entryId)!.doneAt, undefined, "backend assign untouched");
  const before = lines(f.dir).length;
  const roleFor = runQ(["done", "lc70", "--for", "reviewer"], f, "w1:p5");
  assert.equal(roleFor.code, 1);
  assert.match(roleFor.err, /only the lead may name another role/);
  assert.equal(lines(f.dir).length, before);
  assert.equal(roleFor.err.includes(f.proj), false);
  const f2 = mk();
  const none = runQ(["done", "lc70", "--for", "reviewer"], f2, "w1:p1");
  assert.equal(none.code, 1);
  assert.match(none.err, /not found \(that brief was never sent\)/);
  assert.equal(lines(f2.dir).length, 0);
});

test("lead done without --for: own task + worker brief/open assign with the same id -> several roles; --for lead closes own", () => {
  const f = mk();
  seedEntry(f, "0c000001", "dup", "Worker brief");
  const leadId = seed(f, { task: "dup", worker: "lead", from: "lead", by: "lead", title: "Lead task" });
  deny(f, ["done", "dup"], "w1:p1", /several roles have this task: pass --for <role>/);
  deny(f, ["done", "dup", "--for", "lead"], "w1:p5", /only the lead may name another role/);
  assert.equal(q(f.dir).assigns.find((a) => a.id === leadId)!.doneAt, undefined);
  assert.equal(q(f.dir).assigns.find((a) => a.worker === "backend")!.doneAt, undefined);
  assert.equal(q(f.dir).entries[0]!.doneAt, undefined);
  const r = runQ(["done", "dup", "--for", "lead", "--summary", "Lead done"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r, { out: "ok dup done\n", code: 0, err: "" });
  const qs = q(f.dir);
  assert.equal(qs.assigns.find((a) => a.id === leadId)!.doneAt, NOW);
  assert.equal(qs.assigns.find((a) => a.id === leadId)!.doneSummary, "Lead done");
  assert.equal(qs.assigns.find((a) => a.worker === "backend")!.doneAt, undefined);
  assert.equal(qs.entries[0]!.doneAt, undefined);
  const ev = lastEvent(f.dir) as Extract<QueueEvent, { t: "done" }>;
  assert.equal(ev.worker, "lead");
  assert.equal(ev.by, "lead");
  assert.equal(ev.summary, "Lead done");
});

test("lead done without --for: own task + worker open assign with the same id -> several roles", () => {
  const f = mk();
  seed(f, { task: "dup2", worker: "backend" });
  const leadId = seed(f, { task: "dup2", worker: "lead", from: "lead", by: "lead", title: "Lead task" });
  deny(f, ["done", "dup2"], "w1:p1", /several roles have this task: pass --for <role>/);
  assert.equal(q(f.dir).assigns.find((a) => a.id === leadId)!.doneAt, undefined);
});

test("lead done without --for: own task + a worker's sent brief with no title/assign -> several roles", () => {
  const f = mk();
  const eid = "0c000021";
  assert.equal(appendQueue(f.dir, "s1", { t: "add", id: eid, worker: "backend", brief: `${f.proj}/.herdr-team/briefs/dup.md`, task: "dup", dir: f.proj, by: "lead", ts: NOW - 2000 }), "ok");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: eid, ts: NOW - 1500 }), "ok");
  const leadId = seed(f, { task: "dup", worker: "lead", from: "lead", by: "lead", title: "Lead task" });
  deny(f, ["done", "dup"], "w1:p1", /several roles have this task: pass --for <role>/);
  assert.equal(q(f.dir).assigns.find((a) => a.id === leadId)!.doneAt, undefined);
  assert.equal(q(f.dir).entries[0]!.doneAt, undefined);
});

test("lead done without --for: only the lead's own open task closes, also beside a worker task that is already done", () => {
  const f = mk();
  seedEntry(f, "0c000011", "onlylead", "Worker brief");
  const leadId = seed(f, { task: "onlylead", worker: "lead", from: "lead", by: "lead", title: "Lead task" });
  assert.equal(runQ(["done", "onlylead"], f, "w1:p5").code, 0, "worker closes its own first");
  const r = runQ(["done", "onlylead"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r, { out: "ok onlylead done\n", code: 0, err: "" });
  const qs = q(f.dir);
  assert.equal(qs.assigns.find((a) => a.id === leadId)!.doneAt, NOW);
  assert.equal(qs.assigns.find((a) => a.worker === "backend")!.doneAt, NOW, "worker assign stays done from its own done");
  const ev = lastEvent(f.dir) as Extract<QueueEvent, { t: "done" }>;
  assert.equal(ev.worker, "lead");
  assert.equal(ev.by, "lead");
});

test("F3 done on an unsent add --title entry -> not found; after sent it closes entry+assign", () => {
  const f = mk();
  const add = runQ(["add", "backend", ".herdr-team/briefs/a.md", "--title", "Queued task"], f, "w1:p1");
  assert.equal(add.code, 0, add.err);
  const addEv = lastEvent(f.dir) as Extract<QueueEvent, { t: "add" }>;
  const before = lines(f.dir).length;
  const early = runQ(["done", "a"], f, "w1:p5");
  assert.equal(early.code, 1);
  assert.match(early.err, /not found \(that brief was never sent\)/);
  assert.equal(lines(f.dir).length, before, "log unchanged");
  assert.equal(q(f.dir).assigns[0]!.doneAt, undefined, "assign stays open");
  assert.equal(appendQueue(f.dir, "s1", { t: "sent", id: addEv.id, ts: NOW - 100 }), "ok");
  const ok = runQ(["done", "a", "--summary", "now sent"], f, "w1:p5");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(q(f.dir).assigns[0]!.doneAt, NOW);
  assert.equal(q(f.dir).assigns[0]!.doneSummary, "now sent");
});

test("lead done without --for from OUTSIDE the project dir: own open task + a worker's sent brief with the same id -> several roles", () => {
  const f = mk();
  seedEntry(f, "0c000031", "dup3", "Worker brief");
  seed(f, { task: "dup3", worker: "lead", from: "lead", by: "lead", title: "Lead task" });
  const before = lines(f.dir).length;
  const r = run(["done", "dup3"], envOf("w1:p1"), { dir: f.dir, cwd: f.home, home: f.home, uid: process.getuid?.() ?? 0, now: NOW });
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /several roles have this task: pass --for <role>/);
  assert.equal(lines(f.dir).length, before);
  assert.equal(q(f.dir).entries[0]!.doneAt, undefined);
});
