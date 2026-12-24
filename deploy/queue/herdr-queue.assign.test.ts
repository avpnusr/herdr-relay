// lc67 B3b1: CLI assign + add --title extras (real run() against tmpDir fixtures).
import { tmpDir } from "../../src/server/testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir, readQueue } from "../../src/server/queuefile.ts";
import { encodeQueueEvent, parseQueueLine, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { run } from "./herdr-queue.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW = 1765950000000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const mk = () => {
  const home = realpathSync(tmpDir("hqa-home-"));
  const projRoot = realpathSync(tmpDir("hqa-proj-"));
  roots.push(home, projRoot);
  const dir = join(home, "queue");
  const proj = join(projRoot, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# a\n", { mode: 0o600 });
  const roles: Record<string, { pane: string; terminal: string }> = {};
  for (const [r, p] of [["backend", "w1:p5"], ["frontend", "w1:p6"], ["tests", "w1:p7"], ["architect", "w1:p9"]]) {
    roles[r] = { pane: p, terminal: `term_${r}` };
  }
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  return { home, dir, proj, briefDir: join(proj, ".herdr-team", "briefs") };
};
const envOf = (pane: string | null): NodeJS.ProcessEnv =>
  ({ HERDR_SESSION: "s1", ...(pane === null ? {} : { HERDR_PANE_ID: pane }) });
const runQ = (argv: string[], f: ReturnType<typeof mk>, pane: string, o: Record<string, unknown> = {}) =>
  run(argv, envOf(pane), { dir: f.dir, cwd: f.proj, home: f.home, uid: process.getuid?.() ?? 0, now: NOW, ...o });
const q = (dir: string): QueueState | undefined => {
  const r = readQueue(dir, "s1");
  return r !== undefined && r.state === "ok" ? r.q : undefined;
};
const lastEvent = (dir: string): QueueEvent | undefined => {
  try {
    const lines = readFileSync(join(dir, "s1.jsonl"), "utf8").trimEnd().split("\n");
    return parseQueueLine(lines.at(-1)!);
  } catch { return undefined; }
};
const deny = (f: ReturnType<typeof mk>, argv: string[], pane: string, re: RegExp, title?: string): void => {
  const r = runQ(argv, f, pane);
  assert.equal(r.code, 1, `${JSON.stringify(argv)}: ${r.err}`);
  assert.match(r.err, re);
  assert.equal(r.err.includes(f.proj) || r.err.includes(f.home) || r.err.includes(f.dir), false, `stderr leaks path: ${r.err}`);
  if (title !== undefined) assert.equal(r.err.includes(title), false, `stderr leaks title: ${r.err}`);
  assert.equal(r.out, "");
  assert.equal(q(f.dir)?.assigns.length ?? 0, 0, "nothing appended on refusal");
};

test("add --title...: extras land in the add line, parse, and fold into an assign", () => {
  const f = mk();
  const r = runQ(["add", "backend", "a.md", "--title", "Added task", "--summary", "Do it", "--kind", "review", "--depends-on", "t1,t2"], f, "w1:p1", { cwd: join(f.proj, ".herdr-team", "briefs") });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.match(r.out, /^added [0-9a-f]{8}\n$/);
  const ev = lastEvent(f.dir);
  assert.ok(ev && ev.t === "add");
  if (!ev || ev.t !== "add") return;
  assert.equal(ev.title, "Added task");
  assert.equal(ev.summary, "Do it");
  assert.equal(ev.kind, "review");
  assert.deepEqual(ev.dependsOn, ["t1", "t2"]);
  const a = q(f.dir)!.assigns[0]!;
  assert.equal(a.from, "lead");
  assert.equal(a.entryId, ev.id);
  assert.equal(a.kind, "review");
  assert.deepEqual(a.dependsOn, ["t1", "t2"]);
});

test("add flags: bad flag/missing title/depends-on usage errors; extra without title refused by addEntry", () => {
  const f = mk();
  deny(f, ["add", "backend", "a.md", "--bogus", "x"], "w1:p1", /usage: herdr-queue/);
  deny(f, ["add", "backend", "a.md", "--depends-on", "t1,,t2", "--title", "T"], "w1:p1", /usage: herdr-queue/);
  deny(f, ["add", "backend", "a.md", "--depends-on", "t1, t2", "--title", "T"], "w1:p1", /usage: herdr-queue/);
  deny(f, ["add", "backend", "a.md", "--depends-on", "t1", "--title"], "w1:p1", /usage: herdr-queue/);
  const f2 = mk();
  const r = runQ(["add", "backend", "a.md", "--summary", "S"], f2, "w1:p1", { cwd: join(f2.proj, ".herdr-team", "briefs") });
  assert.equal(r.code, 1);
  assert.match(r.err, /a title is required/);
});

test("assign by lead: exact two lines, event passes parseQueueLine, fold has the assign", () => {
  const f = mk();
  const r = runQ(["assign", "backend", "lc67-x", "--title", "Secret title"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const lines = r.out.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "BRIEF lc67-x: Secret title");
  const m = /^ok assigned ([0-9a-f]{8}) backend$/.exec(lines[1]!);
  assert.ok(m, lines[1]);
  assert.equal(lines[2], "");
  const ev = lastEvent(f.dir);
  assert.deepEqual(ev, {
    t: "assign", id: m![1], task: "lc67-x", worker: "backend", from: "lead", by: "lead",
    kind: "task", title: "Secret title", dir: f.proj, ts: NOW,
  });
  const a = q(f.dir)!.assigns[0]!;
  assert.equal(a.id, m![1]);
  assert.equal(a.title, "Secret title");
  assert.equal(a.from, "lead");
});

test("assign --for by lead and by worker: from/by recorded correctly; worker --for refused", () => {
  const f = mk();
  const leadFor = runQ(["assign", "--for", "architect", "backend", "lc67-y", "--title", "Review it"], f, "w1:p1");
  assert.equal(leadFor.code, 0, leadFor.err);
  assert.match(leadFor.out, /^BRIEF lc67-y: Review it\nok assigned [0-9a-f]{8} backend\n$/);
  assert.equal(q(f.dir)!.assigns[0]!.from, "architect");
  assert.equal(q(f.dir)!.assigns[0]!.by, "lead");
  const worker = runQ(["assign", "frontend", "lc67-w", "--title", "Worker assign"], f, "w1:p5");
  assert.equal(worker.code, 0, worker.err);
  assert.equal(q(f.dir)!.assigns[1]!.from, "backend");
  assert.equal(q(f.dir)!.assigns[1]!.by, "worker");
  const f2 = mk();
  deny(f2, ["assign", "--for", "frontend", "tests", "lc67-z", "--title", "T"], "w1:p5", /only the lead may record for another role/);
});

test("assign refusals: stranger, missing --title, unknown worker, worker assigns lead, bad flag; no path/title leak", () => {
  const f = mk();
  deny(f, ["assign", "backend", "lc67-x", "--title", "Secret title"], "w1:p99", /not allowed: this pane is not part of the team of this session/, "Secret title");
  deny(f, ["assign", "backend", "lc67-x"], "w1:p1", /usage: herdr-queue/);
  deny(f, ["assign", "ghost", "lc67-x", "--title", "Secret title"], "w1:p1", /unknown role/, "Secret title");
  deny(f, ["assign", "lead", "lc67-x", "--title", "Secret title"], "w1:p5", /only the lead may record its own task/, "Secret title");
  deny(f, ["assign", "backend", "lc67-x", "--title", "Secret title", "--bogus", "1"], "w1:p1", /usage: herdr-queue/);
  deny(f, ["assign", "backend", "lc67-x", "--title", "Bad\nTitle"], "w1:p1", /bad title/, "Bad\nTitle");
});

test("assign lead from the lead pane: the lead's own task; done closes it; worker refused", () => {
  const f = mk();
  const r = runQ(["assign", "lead", "lc76-lead", "--title", "Running the team"], f, "w1:p1");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const m = /^BRIEF lc76-lead: Running the team\nok assigned ([0-9a-f]{8}) lead\n$/.exec(r.out);
  assert.ok(m, r.out);
  const ev = lastEvent(f.dir);
  assert.deepEqual(ev, {
    t: "assign", id: m![1], task: "lc76-lead", worker: "lead", from: "lead", by: "lead",
    kind: "task", title: "Running the team", dir: f.proj, ts: NOW,
  });
  const open = q(f.dir)!.assigns[0]!;
  assert.equal(open.worker, "lead");
  assert.equal(open.from, "lead");
  assert.equal(open.by, "lead");
  assert.equal(open.doneAt, undefined);
  const ls = runQ(["list"], f, "w1:p1");
  assert.equal(ls.code, 0, ls.err);
  assert.ok(ls.out.includes(`assign ${m![1]} [open] lead->lead task="lc76-lead" kind=task title="Running the team"`), ls.out);
  // a worker pane cannot close the lead's own task
  const refusedDone = runQ(["done", "lc76-lead"], f, "w1:p5");
  assert.equal(refusedDone.code, 1);
  assert.match(refusedDone.err, /not found \(that brief was never sent\)/);
  assert.equal(q(f.dir)!.assigns[0]!.doneAt, undefined);
  // the lead pane closes it with done
  const done = runQ(["done", "lc76-lead"], f, "w1:p1");
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(done.out, "ok lc76-lead done\n");
  const closed = q(f.dir)!.assigns[0]!;
  assert.equal(closed.doneAt, NOW);
  const evDone = lastEvent(f.dir);
  assert.equal(evDone?.t, "done");
  if (evDone?.t === "done") {
    assert.equal(evDone.worker, "lead");
    assert.equal(evDone.by, "lead");
  }
});

test("assign --brief stores the NAME; missing brief refused; --depends-on parse and validation", () => {
  const f = mk();
  writeFileSync(join(f.briefDir, "lc67-x.md"), "# brief\n", { mode: 0o600 });
  const ok = runQ(["assign", "backend", "lc67-x", "--title", "T", "--brief", "lc67-x.md", "--depends-on", "t2,t3", "--summary", "Sum", "--kind", "review"], f, "w1:p1");
  assert.equal(ok.code, 0, ok.err);
  const a = q(f.dir)!.assigns[0]!;
  assert.equal(a.brief, "lc67-x.md");
  assert.deepEqual(a.dependsOn, ["t2", "t3"]);
  assert.equal(a.summary, "Sum");
  assert.equal(a.kind, "review");
  assert.equal(readFileSync(join(f.dir, "s1.jsonl"), "utf8").includes(`${f.proj}/.herdr-team/briefs/lc67-x.md`), false);
  const f2 = mk();
  deny(f2, ["assign", "backend", "lc67-x", "--title", "T", "--brief", "missing.md"], "w1:p1", /brief unreadable/);
  deny(f2, ["assign", "backend", "lc67-x", "--title", "T", "--brief", "../x.md"], "w1:p1", /bad brief name/);
  deny(f2, ["assign", "backend", "lc67-x", "--title", "T", "--depends-on", "lc67-x"], "w1:p1", /a task cannot depend on itself/);
});

test("assign exit codes: full -> 3 (21st open), failed -> 2 (bad queue dir)", () => {
  const f = mk();
  for (let i = 0; i < 20; i++) {
    const e: QueueEvent = { t: "assign", id: (i + 1).toString(16).padStart(8, "0"), task: `seed${i}`, worker: "backend", from: "lead", by: "lead", kind: "task", title: `Seed ${i}`, dir: f.proj, ts: 1000 + i };
    assert.equal(appendQueue(f.dir, "s1", e), "ok");
  }
  const full = runQ(["assign", "backend", "lc67-21", "--title", "T"], f, "w1:p1");
  assert.equal(full.code, 3);
  assert.match(full.err, /the worker has too many open assignments/);
  const f2 = mk();
  chmodSync(f2.dir, 0o755);
  const failed = runQ(["assign", "backend", "lc67-x", "--title", "T"], f2, "w1:p1");
  assert.equal(failed.code, 2);
  assert.match(failed.err, /the queue folder is not usable/);
});

test("add without extras stays byte-identical and succeeds", () => {
  const f = mk();
  const r = runQ(["add", "backend", "a.md"], f, "w1:p1", { cwd: join(f.proj, ".herdr-team", "briefs") });
  assert.equal(r.code, 0, r.err);
  const raw = readFileSync(join(f.dir, "s1.jsonl"), "utf8");
  const ev = lastEvent(f.dir);
  assert.ok(ev && ev.t === "add");
  if (ev && ev.t === "add") {
    assert.deepEqual(ev, { t: "add", id: ev.id, worker: "backend", brief: join(f.briefDir, "a.md"), task: "a", dir: f.proj, by: "lead", ts: NOW });
    assert.equal(raw, encodeQueueEvent(ev));
  }
  assert.equal(q(f.dir)!.assigns.length, 0, "no title -> no assign");
});

test("lc85-f2 CLI: assign and add accept --mission; bad mission is refused; old calls leave no mission", () => {
  const f = mk();
  const a = runQ(["assign", "backend", "a", "--title", "Do the thing", "--mission", "Ship release"], f, "w1:p1");
  assert.equal(a.code, 0, a.err);
  assert.equal(q(f.dir)!.assigns[0]!.mission, "Ship release");
  const b = runQ(["add", "backend", "a.md", "--title", "Queued", "--mission", "Ship release"], f, "w1:p1", { cwd: join(f.proj, ".herdr-team", "briefs") });
  assert.equal(b.code, 0, b.err);
  const queued = q(f.dir)!.assigns.find((x) => x.entryId !== undefined)!;
  assert.equal(queued.mission, "Ship release");
  const bad = runQ(["assign", "backend", "b", "--title", "Do", "--mission", "a".repeat(61)], f, "w1:p1");
  assert.equal(bad.code, 1);
  assert.match(bad.err, /bad mission/);
  const badAdd = runQ(["add", "backend", "a.md", "--title", "Queued", "--mission", "<bad>"], f, "w1:p1", { cwd: join(f.proj, ".herdr-team", "briefs") });
  assert.equal(badAdd.code, 1);
  const plain = runQ(["assign", "backend", "c", "--title", "Plain"], f, "w1:p1");
  assert.equal(plain.code, 0, plain.err);
  const old = q(f.dir)!.assigns.find((x) => x.task === "c")!;
  assert.equal("mission" in old, false, "old calls leave mission absent");
});

test("[lc94] assign to a leaving member is refused; read-only and active members are not", () => {
  const f = mk();
  const member = (key: string, over: Record<string, unknown> = {}) => ({
    key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
  });
  const recDir = join(f.home, "teams", "s1"); // the sibling of the queue dir
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(recDir, "record.json"), JSON.stringify({
    v: 1, session: "s1", dir: f.proj, prefix: "team", rev: 1, order: [], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
    members: [member("tests", { state: "leaving" }), member("frontend", { access: "read" })], former: [], history: [],
  }), { mode: 0o600 });
  deny(f, ["assign", "tests", "t1", "--title", "New work"], "w1:p1", /this member is leaving: assign nothing new/, "New work");
  deny(f, ["assign", "tests", "t1", "--title", "New work"], "w1:p5", /this member is leaving/);
  assert.equal(runQ(["assign", "frontend", "t2", "--title", "Review"], f, "w1:p1").code, 0, "read-only roles take assignments as before");
  assert.equal(runQ(["assign", "backend", "t3", "--title", "Build"], f, "w1:p1").code, 0);
});

test("[lc94-r5fix P1-2] add and assign refuse another project's record with the move hint and no other path", () => {
  const f = mk();
  const recDir = join(f.home, "teams", "s1");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(recDir, "record.json"), JSON.stringify({
    v: 1, session: "s1", dir: `${f.proj}2`, prefix: "team", rev: 1, order: [], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true }, members: [], former: [], history: [],
  }), { mode: 0o600 });
  const msg = `record belongs to another project: move ${recDir} aside`;
  for (const argv of [["add", "backend", "a.md"], ["assign", "backend", "t1", "--title", "T"]]) {
    const r = runQ(argv, f, "w1:p1", { cwd: join(f.proj, ".herdr-team", "briefs") });
    assert.equal(r.code, 1, JSON.stringify(argv));
    assert.equal(r.out, "");
    assert.equal(r.err, `herdr-queue: ${msg}\n`, JSON.stringify(argv));
    assert.equal(r.err.includes(f.proj) || r.err.includes(f.dir), false, "no project or queue path in stderr");
    assert.equal(q(f.dir)?.assigns.length ?? 0, 0, "nothing appended");
  }
});
