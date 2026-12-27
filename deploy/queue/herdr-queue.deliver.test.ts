// lc98-w3b: `deliver`, `done --report`, `--parent` and closed-by-cancel - real run() on temp dirs.
import { tmpDir } from "../../src/server/testtmp.ts";
import { appendQueue, ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { readBlob } from "../../src/server/blobstore.ts";
import { type Assign, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { run } from "./herdr-queue.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW = 1765950000000;
const LEAD = "w1:p1", BACK = "w1:p5", FRONT = "w1:p6";
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

function fx() {
  const home = realpathSync(tmpDir("hqv-home-"));
  const proj = join(realpathSync(tmpDir("hqv-proj-")), "shop");
  const dir = join(home, "queue");
  const work = join(home, "work");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(proj, ".herdr-team", "reports"), { recursive: true, mode: 0o700 });
  const put = (rel: string, text = "x\n"): string => {
    const p = join(proj, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text, { mode: 0o600 });
    return p;
  };
  const roles = Object.fromEntries([["backend", BACK], ["frontend", FRONT]].map(([r, p]) => [r, { pane: p, terminal: `term_${r}` }]));
  put(".herdr-team/state.json", JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: LEAD, lead_terminal: "term_lead", roles }));
  assert.equal(ensureQueueDir(dir), "ok");
  const q = (pane: string, argv: string[], o: { cwd?: string; now?: number } = {}) =>
    run(argv, { HERDR_SESSION: "s1", HERDR_PANE_ID: pane }, { dir, cwd: o.cwd ?? proj, home, now: o.now ?? NOW });
  const ok = (pane: string, argv: string[], o: { cwd?: string } = {}): string => {
    const r = q(pane, argv, o);
    assert.equal(r.code, 0, `${argv.join(" ")}: ${r.err}`);
    return r.out;
  };
  const state = (): QueueState => {
    const r = readQueue(dir, "s1");
    assert.ok(r && r.state === "ok");
    assert.equal(r.q.skipped, 0, "no line the fold refuses");
    return r.q;
  };
  const assignOf = (task: string, worker = "backend"): Assign => state().assigns.filter((a) => a.task === task && a.worker === worker).at(-1)!;
  const events = (t: string): any[] => {
    let text = "";
    try { text = readFileSync(join(dir, "s1.jsonl"), "utf8"); } catch { /* none */ }
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.t === t);
  };
  const add = (e: QueueEvent): void => assert.equal(appendQueue(dir, "s1", e), "ok");
  const assign = (task: string, worker = "backend", more: string[] = []): void => void ok(LEAD, ["assign", worker, task, "--title", `T ${task}`, ...more]);
  return { home, proj, dir, work, put, q, ok, state, assignOf, events, add, assign };
}
/** Refused: the code, the reason, no path in the text, nothing recorded. */
function no(f: ReturnType<typeof fx>, pane: string, argv: string[], re: RegExp, code = 1, o: { cwd?: string } = {}): void {
  const before = f.events("deliver").length + f.events("done").length + f.events("assign").length;
  const r = f.q(pane, argv, o);
  assert.equal(r.code, code, `${argv.join(" ")}: ${r.out}${r.err}`);
  assert.match(r.err, re);
  assert.ok(!r.err.includes(f.proj) && !r.err.includes(f.home), r.err);
  assert.equal(f.events("deliver").length + f.events("done").length + f.events("assign").length, before, "nothing recorded");
}

test("[lc98-w3b] deliver stores the files and writes ONE event on the caller's own assignment", () => {
  const f = fx();
  f.assign("t1");
  f.put("a.md", "one");
  f.put("docs/b.md", "two");
  assert.equal(f.ok(BACK, ["deliver", "t1", "a.md", "docs/b.md"]), "ok t1 2 files handed in backend\n");
  const [e, ...rest] = f.events("deliver");
  assert.deepEqual(rest, []);
  const a = f.assignOf("t1");
  assert.match(e.id, /^[0-9a-f]{8}$/);
  assert.deepEqual({ ...e, id: "x" }, { t: "deliver", id: "x", task: "t1", worker: "backend", a: a.id, files: [{ name: "a.md", sha: sha("one"), size: 3 }, { name: "b.md", sha: sha("two"), size: 3 }], by: "worker", dir: f.proj, ts: NOW });
  assert.deepEqual(a.files, e.files);
  assert.deepEqual(readBlob(f.work, "s1", sha("one")), { ok: true, data: Buffer.from("one") });
  // paths are read from the cwd the command runs in
  assert.equal(f.ok(BACK, ["deliver", "t1", "b.md"], { cwd: join(f.proj, "docs") }), "ok t1 unchanged\n");
  assert.equal(f.events("deliver").length, 1, "the same files again write nothing");
});

test("[lc98-w3b] deliver: who may hand in for whom", () => {
  const f = fx();
  f.assign("t1", "backend");
  f.put("a.md");
  no(f, FRONT, ["deliver", "t1", "a.md"], /not found/);
  no(f, FRONT, ["deliver", "t1", "a.md", "--for", "backend"], /only the lead may name another role/);
  no(f, "w9:p9", ["deliver", "t1", "a.md"], /not part of the team/);
  no(f, LEAD, ["deliver", "t1", "a.md", "--for", "nobody"], /unknown role/);
  no(f, LEAD, ["deliver", "nope", "a.md"], /not found/);
  no(f, BACK, ["deliver", "t1"], /usage/);
  assert.equal(f.ok(LEAD, ["deliver", "t1", "a.md", "--for", "backend"]), "ok t1 1 file handed in backend\n");
  assert.equal(f.events("deliver")[0].by, "lead");
  f.assign("t1", "frontend");
  no(f, LEAD, ["deliver", "t1", "a.md"], /several roles have this task/);
});

test("[lc98-w3b] deliver: the project comes from the team, never from the log or a cwd outside it", () => {
  const f = fx();
  f.put("a.md");
  const other = join(f.home, "other");
  mkdirSync(other);
  writeFileSync(join(other, "a.md"), "elsewhere");
  // an assignment recorded for another project dir is not ours, whatever its line says
  f.add({ t: "assign", id: "aaaaaaaa", task: "t9", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: other, ts: NOW });
  no(f, BACK, ["deliver", "t9", join(other, "a.md")], /not found/);
  f.add({ t: "done", task: "t9", worker: "backend", by: "worker", ts: NOW });
  no(f, BACK, ["deliver", "t9", "a.md"], /not found/); // done there is not ours either
  f.assign("t1");
  no(f, BACK, ["deliver", "t1", join(f.proj, "a.md")], /not part of the team/, 1, { cwd: other });
  no(f, BACK, ["deliver", "t1", join(other, "a.md")], /file 1: not inside the project folder/);
});

test("[lc98-w3b] deliver: one refused file and nothing is recorded; the reason says which", () => {
  const f = fx();
  f.assign("t1");
  f.put("a.md");
  f.put(".superpowers/shot.png");
  f.put("web/a.md");
  no(f, BACK, ["deliver", "t1", "a.md", ".superpowers/shot.png"], /file 2: .*starts with a dot.*\.herdr-team\/reports/);
  no(f, BACK, ["deliver", "t1", "gone.md"], /file 1: file not found/);
  no(f, BACK, ["deliver", "t1", "a.md", "web/a.md"], /two files have the same name/);
  no(f, BACK, ["deliver", "t1", ...Array.from({ length: 21 }, (_, i) => `n${i}`)], /at most 20 files/);
});

test("[lc98-w3b] deliver: at most 20 files in a task's revision, across calls; a replaced name does not count twice", () => {
  const f = fx();
  f.assign("t1");
  const names = Array.from({ length: 20 }, (_, i) => `${i}.md`);
  for (const n of [...names, "x.md"]) f.put(n, n);
  f.ok(BACK, ["deliver", "t1", ...names]);
  no(f, BACK, ["deliver", "t1", "x.md"], /at most 20 files/);
  f.put("3.md", "newer");
  f.ok(BACK, ["deliver", "t1", "3.md"]);
});

test("[lc98-w3b] deliver: a hand-in too long for one log line is refused, not written and skipped", () => {
  const f = fx();
  f.assign("t1");
  const names = Array.from({ length: 20 }, (_, i) => f.put(`${String(i).padStart(2, "0")}${"é".repeat(100)}`, `${i}`));
  no(f, BACK, ["deliver", "t1", ...names], /too many or too long/);
  f.ok(BACK, ["deliver", "t1", ...names.slice(0, 5)]);
});

test("[lc98-w3b] deliver: a full store is exit 3 with nothing recorded", () => {
  const f = fx();
  f.assign("t1");
  f.put("a.md", "a");
  f.ok(BACK, ["deliver", "t1", "a.md"]);
  const filler = join(f.work, "s1", "blobs", "f".repeat(64));
  writeFileSync(filler, "");
  truncateSync(filler, 512 * 1024 * 1024); // sparse: counts, takes no disk
  f.put("b.md", "b");
  no(f, BACK, ["deliver", "t1", "b.md"], /full/, 3);
});

test("[lc98-w3b] deliver after done adds to the closed assignment (next revision)", () => {
  const f = fx();
  f.assign("t1");
  f.ok(BACK, ["done", "t1"]);
  f.put("late.md");
  assert.equal(f.ok(BACK, ["deliver", "t1", "late.md"]), "ok t1 1 file handed in backend\n");
  assert.equal(f.assignOf("t1").files![0]!.name, "late.md");
});

test("[lc98-w3b] done --report also hands in the report, before the done line", () => {
  const f = fx();
  f.assign("t1");
  f.put(".herdr-team/reports/r1.md", "# r\n");
  assert.equal(f.ok(BACK, ["done", "t1", "--report", "r1.md"]), "ok t1 done\n");
  assert.deepEqual(f.assignOf("t1").files, [{ name: "r1.md", sha: sha("# r\n"), size: 4 }]);
  const lines = readFileSync(join(f.dir, "s1.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).t);
  assert.deepEqual(lines, ["assign", "deliver", "done"]);
});

test("[lc98-w3b] done --report: when the file cannot be stored the task still closes and says why", () => {
  const f = fx();
  const report = (name: string) => f.put(`.herdr-team/reports/${name}`);
  const closes = (task: string, argv: string[], why: RegExp, o: { cwd?: string; pane?: string } = {}) => {
    const out = f.ok(o.pane ?? BACK, ["done", task, ...argv], o);
    assert.match(out, new RegExp(`^ok ${task} done\n`));
    assert.match(out, why);
    assert.ok(!out.includes(f.proj));
  };
  f.assign("t1");
  report("secrets-review.md");
  closes("t1", ["--report", "secrets-review.md"], /report not stored: .*secret/);
  assert.ok(f.assignOf("t1").doneAt !== undefined);
  // the store folder is not private
  f.assign("t2");
  report("r2.md");
  mkdirSync(f.work, { recursive: true });
  chmodSync(f.work, 0o755);
  closes("t2", ["--report", "r2.md"], /report not stored: .*not usable/);
  chmodSync(f.work, 0o700);
  // a queued brief without a title has no assignment to carry a file
  report("r3.md");
  f.add({ t: "add", id: "bbbbbbbb", worker: "backend", brief: `${f.proj}/.herdr-team/briefs/t3.md`, task: "t3", dir: f.proj, by: "lead", ts: NOW });
  f.add({ t: "sent", id: "bbbbbbbb", ts: NOW });
  closes("t3", ["--report", "r3.md"], /report not stored: .*no assignment/);
  // from outside the project the done still works (old behaviour), the file is not taken
  report("r4.md");
  f.add({ t: "add", id: "cccccccc", worker: "backend", brief: `${f.proj}/.herdr-team/briefs/t4.md`, task: "t4", dir: f.proj, by: "lead", ts: NOW, title: "T" });
  f.add({ t: "sent", id: "cccccccc", ts: NOW });
  closes("t4", ["--report", "r4.md"], /report not stored: .*project folder/, { cwd: f.home });
  assert.deepEqual(f.events("deliver"), []);
  // a second done does not hand in again: `deliver` is the way
  assert.equal(f.ok(BACK, ["done", "t4", "--report", "r4.md"]), "ok t4 already done\nsummary, report and verdict not stored\n");
  assert.deepEqual(f.events("deliver"), []);
  // a report that fails the old checks still refuses, as before
  f.assign("t5");
  no(f, BACK, ["done", "t5", "--report", "nope.md"], /report/);
});

test("[lc98-w3b] --parent links a part to the lead's open task and inherits its mission", () => {
  const f = fx();
  f.assign("obj", "lead", ["--mission", "Launch"]);
  f.assign("p1", "backend", ["--parent", "obj"]);
  f.assign("p2", "frontend", ["--parent", "obj", "--mission", "Own"]);
  assert.equal(f.assignOf("p1").parent, "obj");
  assert.equal(f.assignOf("p1").mission, "Launch");
  assert.equal(f.assignOf("p2", "frontend").mission, "Own");
  f.put(".herdr-team/briefs/p3.md");
  f.ok(LEAD, ["add", "backend", ".herdr-team/briefs/p3.md", "--title", "Part 3", "--parent", "obj"]);
  assert.equal(f.assignOf("p3").mission, "Launch");
  no(f, LEAD, ["add", "backend", ".herdr-team/briefs/p3.md", "--parent", "obj"], /a title is required/);
  no(f, LEAD, ["assign", "backend", "p4", "--title", "T", "--parent", "nope"], /--parent/);
  no(f, LEAD, ["assign", "backend", "p4", "--title", "T", "--parent", "p1"], /--parent/);
  no(f, LEAD, ["assign", "lead", "obj", "--title", "T", "--parent", "obj"], /its own parent/);
  no(f, LEAD, ["assign", "backend", "p4", "--title", "T", "--parent", "-x"], /bad parent/);
  f.assign("p5", "lead", ["--parent", "obj"]);
  no(f, LEAD, ["assign", "lead", "obj", "--title", "T", "--parent", "p5"], /--parent/); // parts do not nest: no cycle
});

test("[lc98-w3b] the lead's task cannot be closed while parts are open", () => {
  const f = fx();
  f.assign("obj", "lead");
  f.assign("p1", "backend", ["--parent", "obj"]);
  f.put(".herdr-team/briefs/p2.md");
  const id = f.ok(LEAD, ["add", "frontend", ".herdr-team/briefs/p2.md", "--title", "Part 2", "--parent", "obj"]).split(" ")[1]!.trim();
  assert.equal(f.assignOf("p2", "frontend").parent, "obj");
  no(f, LEAD, ["done", "obj"], /2 parts of this task are still open/);
  no(f, LEAD, ["done", "obj", "--for", "lead"], /2 parts/);
  f.ok(BACK, ["done", "p1"]);
  no(f, LEAD, ["done", "obj", "--report", "nope.md"], /1 part of this task is still open/);
  f.ok(LEAD, ["drop", id]); // a part that never went out
  assert.equal(f.ok(LEAD, ["done", "obj"]), "ok obj done\n");
});

test("[lc98-w3b] the lead's queued objective: parts count, and it closes when they are closed", () => {
  const f = fx();
  f.add({ t: "add", id: "eeeeeeee", worker: "lead", brief: `${f.proj}/.herdr-team/briefs/obj.md`, task: "obj", dir: f.proj, by: "lead", ts: NOW, title: "Goal", owner: true });
  f.add({ t: "sent", id: "eeeeeeee", ts: NOW });
  f.assign("p1", "backend", ["--parent", "obj"]);
  no(f, LEAD, ["done", "obj"], /1 part of this task is still open/);
  f.add({ t: "cancel", id: f.assignOf("p1").id, ts: NOW, final: true });
  f.put(".herdr-team/reports/goal.md");
  assert.equal(f.ok(LEAD, ["done", "obj", "--report", "goal.md"]), "ok obj done\n");
  assert.equal(f.assignOf("obj", "lead").files![0]!.name, "goal.md");
});

test("[lc98-w3b] a stopped (final-cancelled) task is closed for list, done, deliver and new work", () => {
  const f = fx();
  f.assign("t1");
  f.add({ t: "cancel", id: f.assignOf("t1").id, ts: NOW, final: true });
  f.put("a.md");
  assert.ok(!f.ok(LEAD, ["list"]).includes('task="t1"'));
  assert.match(f.ok(LEAD, ["list", "--all"]), /\[cancelled\] lead->backend task="t1"/);
  assert.equal(f.ok(BACK, ["done", "t1"]), "ok t1 already closed (cancelled)\n");
  assert.deepEqual(f.events("done"), []);
  no(f, BACK, ["deliver", "t1", "a.md"], /cancelled/);
  // a queued brief that was sent and then stopped
  f.add({ t: "add", id: "ffffffff", worker: "backend", brief: `${f.proj}/.herdr-team/briefs/t2.md`, task: "t2", dir: f.proj, by: "lead", ts: NOW });
  f.add({ t: "sent", id: "ffffffff", ts: NOW });
  f.add({ t: "cancel", id: "ffffffff", ts: NOW, final: true });
  assert.match(f.ok(LEAD, ["list", "--all"]), /ffffffff \[cancelled\]/);
  assert.equal(f.ok(BACK, ["done", "t2"]), "ok t2 already closed (cancelled)\n");
  // the same id again is a new assignment
  f.assign("t1");
  assert.equal(f.ok(BACK, ["done", "t1"]), "ok t1 done\n");
  // 20 open per worker: stopped ones do not count
  for (let i = 0; i < 20; i++) f.assign(`s${i}`, "frontend");
  no(f, LEAD, ["assign", "frontend", "one-more", "--title", "T"], /too many open/, 3);
  f.add({ t: "cancel", id: f.assignOf("s0", "frontend").id, ts: NOW, final: true });
  f.assign("one-more", "frontend");
  assert.ok(existsSync(f.dir));
});

test("[lc98-w3b] F1: a name handed in again with other content is recorded and said", () => {
  const f = fx();
  f.assign("t1");
  f.put("web/a.md", "web");
  f.put("docs/a.md", "docs");
  f.ok(BACK, ["deliver", "t1", "web/a.md"]);
  assert.equal(f.ok(BACK, ["deliver", "t1", "docs/a.md"]), 'ok t1 1 file handed in backend\nreplaces the earlier "a.md"; rename the file if both are needed\n');
  assert.equal(f.events("deliver").length, 2);
  assert.equal(f.assignOf("t1").files![0]!.sha, sha("docs"));
});

test("[lc98-w3b] F2: the 20-file limit is checked before anything is copied", () => {
  const f = fx();
  f.assign("t1");
  const names = Array.from({ length: 20 }, (_, i) => `${i}.md`);
  for (const n of names) f.put(n, n);
  f.ok(BACK, ["deliver", "t1", ...names]);
  f.put("x.md", "never stored");
  no(f, BACK, ["deliver", "t1", "x.md"], /at most 20 files/);
  assert.ok(!existsSync(join(f.work, "s1", "blobs", sha("never stored"))));
});

test("[lc98-w3b] done --report from one project never takes the file for a task of another", () => {
  const f = fx();
  const other = join(f.home, "other");
  mkdirSync(join(other, ".herdr-team", "reports"), { recursive: true, mode: 0o700 });
  const state = JSON.parse(readFileSync(join(f.proj, ".herdr-team", "state.json"), "utf8"));
  writeFileSync(join(other, ".herdr-team", "state.json"), JSON.stringify({ ...state, dir: other }), { mode: 0o600 });
  writeFileSync(join(other, ".herdr-team", "reports", "r.md"), "other", { mode: 0o600 });
  f.put(".herdr-team/reports/r.md");
  f.add({ t: "add", id: "abababab", worker: "backend", brief: `${other}/.herdr-team/briefs/t1.md`, task: "t1", dir: other, by: "lead", ts: NOW, title: "T" });
  f.add({ t: "sent", id: "abababab", ts: NOW });
  assert.equal(f.ok(BACK, ["done", "t1", "--report", "r.md"]), "ok t1 done\nreport not stored: run this from the project folder\n");
  assert.deepEqual(f.events("deliver"), []);
});

test("[lc98-w3b] a team record of another project stops the hand-in, not the done", () => {
  const f = fx();
  f.assign("t1");
  f.put(".herdr-team/reports/r.md");
  const rec = join(f.home, "teams", "s1");
  mkdirSync(rec, { recursive: true, mode: 0o700 });
  writeFileSync(join(rec, "record.json"), JSON.stringify({
    v: 1, session: "s1", dir: join(f.home, "elsewhere"), prefix: "team", rev: 1, order: [], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: LEAD, rules: true }, members: [], former: [], history: [],
  }), { mode: 0o600 });
  const d = f.q(BACK, ["deliver", "t1", ".herdr-team/reports/r.md"]); // the message names the record's folder, as `assign` does
  assert.equal(d.code, 1);
  assert.match(d.err, /record belongs to another project/);
  assert.match(f.ok(BACK, ["done", "t1", "--report", "r.md"]), /^ok t1 done\nreport not stored: record belongs to another project/);
  assert.deepEqual(f.events("deliver"), []);
});
