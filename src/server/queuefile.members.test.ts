// [lc94-p6] The worker queue accepts added members: the record decides who is queueable, listed and delivered.
// tmpDir() only; the queue dir is <root>/queue, so the record is <root>/teams/<session>/record.json.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OTHER_PROJECT_RECORD, UNUSABLE_RECORD, addEntry, appendQueue, ensureQueueDir, otherProjectWhy, queueWorkers, readRecord } from "./queuefile.ts";
import { createQueueView } from "./queueview.ts";
import { createWorkerQueue, decide, type QueueHub } from "./workerqueue.ts";
import { fitNotice, noticeText } from "./workernotice.ts";
import { paneGen } from "./hub.ts";
import { foldQueue } from "../shared/queue.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import { parseQueueAnswer } from "../shared/queueview.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const FOUR = ["backend", "frontend", "tests", "debugger"];
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
});

const ROLE_PANES: Record<string, string> = { backend: "w1:p5", tests: "w1:p7", frontend2: "w1:p6", docs: "w1:p8", architect: "w1:p9" };

/** A project with a team (old and added keys), a queue dir, and writers for the record and a brief. */
const mk = () => {
  const root = realpathSync(tmpDir("qm-"));
  roots.push(root);
  const dir = join(root, "queue");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const roles = Object.fromEntries(Object.entries(ROLE_PANES).map(([r, pane]) => [r, { pane, terminal: `term_${r}` }]));
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  assert.equal(ensureQueueDir(dir), "ok");
  const recDir = join(root, "teams", "s1");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  const file = join(recDir, "record.json");
  const rec = (members: Member[], over: Record<string, unknown> = {}): TeamRecord => {
    const r = {
      v: 1, session: "s1", dir: proj, prefix: "team", rev: 1, order: members.map((m) => m.key), sort: "manual",
      lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true }, members, former: [], history: [], ...over,
    } as unknown as TeamRecord;
    assert.notEqual(parseRecord(JSON.parse(JSON.stringify(r))), null, "the fixture record is valid");
    writeFileSync(file, JSON.stringify(r), { mode: 0o600 });
    return r;
  };
  const brief = (name: string): string => {
    const p = join(proj, ".herdr-team", "briefs", `${name}.md`);
    writeFileSync(p, "# brief\n");
    return p;
  };
  const add = (worker: string, task = "a") => addEntry({ dir, session: "s1", worker, briefPath: brief(task), pane: "w1:p1", by: "lead", now: NOW });
  return { root, dir, proj, recDir, file, rec, brief, add };
};

const refused = (why: string) => ({ ok: false, why, code: "refused" });
const RO = "read-only roles cannot run herdr-queue done";
const LEAVING = "this member is leaving: assign nothing new";

test("[P2-8] readRecord: a valid record, a MISSING record (null), or an UNUSABLE one", () => {
  const f = mk();
  assert.equal(readRecord(f.dir, "s1", f.proj), null, "no record");
  const r = f.rec([member("frontend2")]);
  assert.deepEqual(readRecord(f.dir, "s1", f.proj), r);
  assert.equal(readRecord(f.dir, "s2", f.proj), null, "another session has no record");
  assert.equal(readRecord(f.dir, "s1", `${f.proj}2`), OTHER_PROJECT_RECORD, "a record of another project dir has its own result");
  assert.equal(readRecord(f.dir, "../s1", f.proj), UNUSABLE_RECORD, "a bad session name never reaches a path");
  f.rec([member("frontend2")], { session: "s2" });
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "the record says another session");
});

test("[P2-8] readRecord: corrupt, writable by others, too large or behind a symlink = unusable", () => {
  const f = mk();
  writeFileSync(f.file, "{ not json", { mode: 0o600 });
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "corrupt");
  f.rec([member("frontend2")]);
  chmodSync(f.file, 0o620);
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "group-writable file");
  chmodSync(f.file, 0o600);
  chmodSync(f.recDir, 0o770);
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "group-writable dir");
  chmodSync(f.recDir, 0o700);
  assert.equal(readRecord(f.dir, "s1", f.proj, (process.getuid?.() ?? 0) + 1), UNUSABLE_RECORD, "not owned by this user");
  writeFileSync(f.file, " ".repeat(256 * 1024 + 1), { mode: 0o600 });
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "over the size cap");
  f.rec([member("frontend2")]);
  renameSync(f.file, `${f.file}.real`);
  symlinkSync(`${f.file}.real`, f.file);
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "symlinked file");
  renameSync(`${f.file}.real`, f.file);
  renameSync(f.recDir, `${f.recDir}.real`);
  symlinkSync(`${f.recDir}.real`, f.recDir);
  assert.equal(readRecord(f.dir, "s1", f.proj), UNUSABLE_RECORD, "symlinked team dir");
});

test("[P2-8] queueWorkers: an unusable record delivers nothing; a missing one keeps today's four", () => {
  assert.deepEqual(queueWorkers(null), FOUR);
  assert.deepEqual(queueWorkers(UNUSABLE_RECORD), []);
  assert.deepEqual(queueWorkers(OTHER_PROJECT_RECORD), []);
});

test("queueWorkers: the old four unless the record overrules them, then write members in record order", () => {
  const f = mk();
  assert.deepEqual(queueWorkers(null), FOUR);
  const r = f.rec(
    [member("docs", { access: "read" }), member("frontend2"), member("backend", { access: "read" }), member("tests", { state: "leaving" }), member("qa")],
    { order: ["qa", "frontend2"], former: [{ key: "debugger", name: "Old", avatar: "kit", role: "Dev", leftAt: 5 }] },
  );
  // tests is leaving: what was queued before is still delivered and shown; only add/assign refuse it
  assert.deepEqual(queueWorkers(r), ["frontend", "tests", "qa", "frontend2"]);
});

test("queueWorkers: at most 24", () => {
  const f = mk();
  const r = f.rec(Array.from({ length: 24 }, (_, i) => member(`m${i}`)));
  const names = queueWorkers(r);
  assert.equal(names.length, 24);
  assert.deepEqual(names.slice(0, 5), [...FOUR, "m0"]);
  assert.deepEqual(f.add("m23"), refused("unknown role"), "past the cap it would never be delivered, so it is not accepted");
});

test("addEntry: an added write member is queueable; read-only, leaving, former and unknown are not", () => {
  const f = mk();
  assert.deepEqual(f.add("frontend2"), refused("unknown role"), "no record: today's four");
  f.rec(
    [member("frontend2"), member("docs", { access: "read" }), member("tests", { state: "leaving" })],
    { former: [{ key: "old", name: "Old", avatar: "kit", role: "Dev", leftAt: 5 }] },
  );
  assert.equal(f.add("frontend2").ok, true);
  assert.equal(f.add("backend").ok, true, "an old worker the record does not know stays queueable");
  assert.deepEqual(f.add("docs"), refused(RO));
  assert.deepEqual(f.add("tests"), refused(LEAVING));
  assert.deepEqual(f.add("old"), refused("unknown role"));
  assert.deepEqual(f.add("nope"), refused("unknown role"));
  assert.deepEqual(f.add("architect"), refused(RO), "a read-only key the record does not know stays refused");
  assert.deepEqual(f.add("lead"), refused("lead cannot be queued"));
});

test("[B27] a foreign member is never queueable, whatever its access says", () => {
  const f = mk();
  const r = f.rec([member("frontend2", { foreign: true }), member("qa"), member("tests", { foreign: true })]);
  assert.deepEqual(queueWorkers(r), ["backend", "frontend", "debugger", "qa"]);
  assert.deepEqual(f.add("frontend2"), refused("unknown role"));
  assert.deepEqual(f.add("tests"), refused("unknown role"), "a built-in key too");
});

test("addEntry: a record entry wins over the built-in role lists", () => {
  const f = mk();
  f.rec([member("backend", { access: "read" }), member("architect")]);
  assert.deepEqual(f.add("backend"), refused(RO));
  assert.equal(f.add("architect").ok, true);
});

test("[P2-8] addEntry: an unusable record refuses everything and delivers nothing", () => {
  const f = mk();
  writeFileSync(f.file, "[]", { mode: 0o600 });
  assert.deepEqual(f.add("frontend2"), refused("team record unusable"));
  assert.deepEqual(f.add("backend"), refused("team record unusable"));
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "a", worker: "backend", by: "worker", ts: NOW }), "ok");
  const other = `record belongs to another project: move ${f.recDir} aside`;
  f.rec([member("frontend2"), member("backend", { access: "read" })], { dir: `${f.proj}2` });
  assert.equal(otherProjectWhy(f.dir, "s1"), other);
  assert.deepEqual(f.add("frontend2"), refused(other));
  assert.deepEqual(f.add("backend"), refused(other));
  assert.equal(other.includes(f.proj), false, "the refusal names only the teams dir/session to move");
});

test("decide: the worker list is an argument, in its order", () => {
  const q = foldQueue(
    `{"t":"add","id":"aaaaaaaa","worker":"frontend2","brief":"/p/.herdr-team/briefs/a.md","task":"a","dir":"/p","by":"lead","ts":1}\n` +
    `{"t":"add","id":"bbbbbbbb","worker":"backend","brief":"/p/.herdr-team/briefs/b.md","task":"b","dir":"/p","by":"lead","ts":2}\n`,
  );
  const free = { panes: 1, status: "idle" as const, idleMs: 120_000 };
  const i = { queue: q, roles: ["backend", "frontend2"], workers: { backend: free, frontend2: free }, container: false, budgetPaused: false };
  assert.deepEqual(decide(i).deliveries.map((d) => d.worker), ["backend"], "default: today's four");
  assert.deepEqual(decide({ ...i, names: ["frontend2", "backend"] }).deliveries.map((d) => d.worker), ["frontend2", "backend"]);
});

test("notice text: an added member is named only when the list holds it", () => {
  const items = [{ worker: "frontend2", kind: "down" as const, key: "frontend2|down" }];
  assert.throws(() => noticeText(items));
  assert.match(noticeText(items, ["backend", "frontend2"]), /^\[queue\] frontend2: not running or duplicated\./);
  assert.equal(fitNotice(items, ["frontend2"]).used.length, 1);
});

const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
  paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName, status: "idle", gen: paneGen(terminal),
  since: NOW - 600_000, cwd: "/x", title: paneId,
});
const treeOf = (): SessionTree => ({
  name: "s1", instance: "I1", workspaces: [],
  panes: { "w1:p1": pane("w1:p1", "lead", "term_lead"), "w1:p6": pane("w1:p6", "frontend2", "term_frontend2") },
});

test("service: an added member gets its brief and is named in the lead notice", async () => {
  const f = mk();
  f.rec([member("frontend2")]);
  assert.equal(f.add("frontend2").ok, true);
  const tree = treeOf();
  const prompts: { pane: string; text: string }[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: () => tree,
    screen: async () => "──────────\n\n──────────",
    prompt: async (_n, p, _i, _g, text) => { prompts.push({ pane: p, text }); },
  };
  const q = createWorkerQueue({
    dir: f.dir, hub, now: () => NOW, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: () => {}, inputLog: { at: () => -Infinity },
  });
  await q.tick();
  assert.deepEqual(prompts.map((p) => p.pane), ["w1:p6"]);
  assert.equal(appendQueue(f.dir, "s1", { t: "done", task: "a", worker: "frontend2", by: "worker", ts: NOW }), "ok");
  await q.tick();
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1]!.pane, "w1:p1");
  assert.match(prompts[1]!.text, /^\[queue\] frontend2: free, queue empty\./);
});

test("view: an added member's queue is listed, gets role facts and passes the client parser", () => {
  const f = mk();
  f.rec([member("frontend2")]);
  assert.equal(f.add("frontend2").ok, true);
  const view = createQueueView({ dir: f.dir, hub: { sessions: () => [{ name: "s1", state: "running" }], tree: () => treeOf() }, isContainer: () => false, now: () => NOW });
  const a = view("s1");
  assert.deepEqual(a.workers.map((w) => [w.worker, w.pane, w.queuedCount]), [["frontend2", "ok", 1]]);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
});

test("[P2-8] service: an unusable record delivers nothing and says so in ONE audit line", async () => {
  const f = mk();
  f.rec([member("frontend2")]);
  assert.equal(f.add("frontend2").ok, true);
  writeFileSync(f.file, "{ not json", { mode: 0o600 });
  const audits: [string, Record<string, string | number>][] = [];
  const prompts: string[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: () => treeOf(),
    screen: async () => "──────────\n\n──────────",
    prompt: async (_n, p) => { prompts.push(p); },
  };
  const q = createWorkerQueue({
    dir: f.dir, hub, now: () => NOW, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: (event, fields) => { audits.push([event, fields]); }, inputLog: { at: () => -Infinity },
  });
  await q.tick();
  await q.tick();
  assert.deepEqual(prompts, []);
  assert.deepEqual(audits, [["queue_skipped", { session: "s1", reason: "record" }]]);
});

test("[lc94-r5fix P1-2] service: a record of another project delivers nothing and audits its own reason once", async () => {
  const f = mk();
  f.rec([member("frontend2")]);
  assert.equal(f.add("frontend2").ok, true);
  f.rec([member("frontend2")], { dir: `${f.proj}2` });
  const audits: [string, Record<string, string | number>][] = [];
  const prompts: string[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: () => treeOf(),
    screen: async () => "──────────\n\n──────────",
    prompt: async (_n, p) => { prompts.push(p); },
  };
  const q = createWorkerQueue({
    dir: f.dir, hub, now: () => NOW, isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: (event, fields) => { audits.push([event, fields]); }, inputLog: { at: () => -Infinity },
  });
  await q.tick();
  await q.tick();
  assert.deepEqual(prompts, []);
  assert.deepEqual(audits, [["queue_skipped", { session: "s1", reason: `record belongs to another project: move ${f.recDir} aside` }]]);
});
