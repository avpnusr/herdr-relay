// lc67 B3a: assignEntry caller matrix, validations, and pure pickAssign.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { foldQueue, encodeQueueEvent, type Assign, type QueueEvent, type QueueState } from "../shared/queue.ts";
import type { Team } from "./queuefile.ts";
import { readQueue } from "./queuefile.ts";
import { assignEntry, pickAssign, type AssignArgs } from "./assignfile.ts";

const uid = (): number => process.getuid?.() ?? 0;
const gid = (): number => process.getgid?.() ?? 0;
const ROLES: Team["roles"] = {
  backend: { pane: "w1:p2", terminal: "t1" }, frontend: { pane: "w1:p3", terminal: "t2" },
  tests: { pane: "w1:p4", terminal: "t3" }, architect: { pane: "w1:p6", terminal: "t5" },
};
const TEAM: Team = { leadPane: "w1:p1", leadTerminal: "term_lead", prefix: "team", roles: ROLES };
const ROOT = realpathSync(tmpDir("afc-"));
const proj = join(ROOT, "proj");
mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
let n = 0;
const qdir = () => join(ROOT, `queue${n++}`);
const base = (over: Partial<AssignArgs> = {}): AssignArgs => ({
  dir: qdir(), session: "s1", team: TEAM, projectDir: proj, pane: "w1:p1", worker: "backend",
  task: "lc67-x", title: "Secret title", now: 1765950000000, uid: uid(), gid: gid(), ...over,
});
const deny = (over: Partial<AssignArgs>, why: string): void => {
  const args = base(over);
  const r = assignEntry(args);
  assert.equal(r.ok, false, JSON.stringify(over));
  if (r.ok) return;
  assert.equal(r.code, "refused");
  assert.equal(r.why, why, JSON.stringify(over));
  assert.equal(r.why.includes(ROOT), false, `why leaks path: ${r.why}`);
  assert.equal(r.why.includes(args.title), false, `why leaks title: ${r.why}`);
  assert.equal(r.why.includes(args.task), false, `why leaks task: ${r.why}`);
};

test("caller matrix: lead, lead forRole, role caller, and every caller refusal", () => {
  assert.ok(assignEntry(base()).ok, "lead assigns");
  assert.ok(assignEntry(base({ forRole: "architect" })).ok, "lead forRole");
  assert.ok(assignEntry(base({ pane: "w1:p2", worker: "frontend" })).ok, "role caller assigns another");
  deny({ pane: "w1:p9" }, "not allowed: this pane is not part of the team");
  deny({ pane: "w1:p2", forRole: "frontend", worker: "tests" }, "only the lead may record for another role");
  deny({ forRole: "ghost" }, "unknown role");
  deny({ forRole: "__proto__" }, "unknown role");
  deny({ worker: "lead", forRole: "architect" }, "unknown role");
  deny({ pane: "w1:p2", worker: "lead" }, "only the lead may record its own task");
  deny({ worker: "ghost" }, "unknown role");
  deny({ worker: "__proto__" }, "unknown role");
  deny({ worker: "constructor" }, "unknown role");
  deny({ pane: "w1:p2", worker: "backend" }, "a role cannot assign to itself");
  deny({ forRole: "backend", worker: "backend" }, "a role cannot assign to itself");
});

test("lead own task: the lead pane records worker lead, from lead, by lead; nothing else changes", () => {
  const dir = qdir();
  const r = assignEntry(base({ dir, worker: "lead", task: "lc76-lead", title: "Running the team" }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const rr = readQueue(dir, "s1");
  assert.ok(rr !== undefined && rr.state === "ok");
  if (rr === undefined || rr.state !== "ok") return;
  assert.equal(rr.q.assigns.length, 1);
  const a = rr.q.assigns[0]!;
  assert.equal(a.id, r.id);
  assert.equal(a.worker, "lead");
  assert.equal(a.from, "lead");
  assert.equal(a.by, "lead");
  assert.equal(a.title, "Running the team");
  assert.equal(a.kind, "task");
  assert.equal(a.task, "lc76-lead");
});

test("validation whys are fixed and distinct for task/title/summary/kind/dependsOn/self-dependency", () => {
  const cases: Array<[Partial<AssignArgs>, string]> = [
    [{ task: "Task Secret!" }, "bad task id"],
    [{ title: "bad\ntitle" }, "bad title"],
    [{ summary: "bad\nsummary" }, "bad summary"],
    [{ kind: "weird" as never }, "bad kind"],
    [{ dependsOn: ["a", "b", "c", "d", "e", "f"] }, "bad dependencies"],
    [{ dependsOn: ["lc67-x"] }, "a task cannot depend on itself"],
  ];
  const whys = new Set<string>();
  for (const [over, why] of cases) {
    deny(over, why);
    whys.add(why);
  }
  assert.equal(whys.size, cases.length, "every validation category has its own why");
  assert.ok(assignEntry(base({ summary: "A good summary", dependsOn: ["a", "b"], kind: "review" })).ok);
});

const popen = (a: Partial<Assign> = {}): Assign => ({
  id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task",
  title: "Title", dependsOn: [], dir: "/p", ts: 1000, ...a,
});
const qstate = (assigns: Assign[]): QueueState =>
  ({ entries: [], assigns, holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 });

const pid = (r: Assign | "ambiguous" | undefined): string | "ambiguous" | undefined =>
  typeof r === "object" && r !== null ? r.id : r;
test("pickAssign: last open wins, done/dropped skipped, none undefined", () => {
  const q = qstate([
    popen({ id: "0a000001", doneAt: 100 }),
    popen({ id: "0a000002" }),
    popen({ id: "0a000003" }),
    popen({ id: "0a000004", dropped: true }),
  ]);
  assert.equal(pid(pickAssign(q, "t1", { who: "lead" })), "0a000003");
  assert.equal(pickAssign(qstate([popen({ doneAt: 5 }), popen({ dropped: true })]), "t1", { who: "lead" }), undefined);
  assert.equal(pickAssign(qstate([]), "t1", { who: "lead" }), undefined);
});
test("pickAssign: forRole filter, role caller restricted to itself, lead ambiguity across workers", () => {
  const q = qstate([
    popen({ id: "0a000001", worker: "backend" }),
    popen({ id: "0a000002", worker: "frontend" }),
    popen({ id: "0a000003", worker: "frontend", task: "t2" }),
  ]);
  assert.equal(pickAssign(q, "t1", { who: "lead" }), "ambiguous");
  assert.equal(pid(pickAssign(q, "t1", { who: "lead" }, "frontend")), "0a000002");
  assert.equal(pickAssign(q, "t1", { who: "lead" }, "tests"), undefined);
  assert.equal(pid(pickAssign(q, "t1", { who: "role", role: "backend" })), "0a000001");
  assert.equal(pickAssign(q, "t1", { who: "role", role: "tests" }), undefined);
  assert.equal(pid(pickAssign(q, "t1", { who: "role", role: "backend" }, "frontend")), "0a000001", "role caller ignores forRole");
  assert.equal(pid(pickAssign(q, "t2", { who: "lead" })), "0a000003");
});

test("uppercase role keys refused as from/forRole (same predicate as the log parser); nothing written", () => {
  const upper: Team = { ...TEAM, roles: { ...ROLES, Backend: { pane: "w1:p9", terminal: "t9" } } };
  const qd1 = join(ROOT, "upper-queue-1");
  const r1 = assignEntry({ ...base({ team: upper, forRole: "Backend", worker: "frontend" }), dir: qd1 });
  assert.equal(r1.ok, false);
  if (!r1.ok) { assert.equal(r1.code, "refused"); assert.equal(r1.why, "unknown role"); }
  assert.equal(existsSync(qd1), false, "nothing written for uppercase --for");
  const qd2 = join(ROOT, "upper-queue-2");
  const r2 = assignEntry({ ...base({ team: upper, pane: "w1:p9", worker: "frontend" }), dir: qd2 });
  assert.equal(r2.ok, false);
  if (!r2.ok) { assert.equal(r2.code, "refused"); assert.equal(r2.why, "unknown role"); }
  assert.equal(existsSync(qd2), false, "nothing written for uppercase caller from");
});
