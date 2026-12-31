// lc98-w4c: the read model behind the missions, assignment, deliverables and teammate screens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeQueueEvent, type Assign, type Ask } from "../shared/queue.ts";
import { ASK_MAX_AGE_MS } from "../shared/queueview.ts";
import { encodeWorkEvent, foldWork, revisionDigestInput, revisionsOf, type WorkEvent, type WorkFoldResult } from "../shared/work.ts";
import { parseWorkClientMsg, parseWorkServerMsg, WORK_ANSWER_MAX_BYTES, type WorkServerMsg } from "../shared/workproto.ts";
import {
  workAssignment, workDeliverables, workMembers, workMission, workMissionCounts, workMissions, workDecisionCandidates, workDecisions, workNeeds,
  type WorkObserved, type WorkTeamInput, type WorkViewsInput,
} from "./workviews.ts";
import { briefText } from "./workbrief.ts";
import { reviewItems } from "../../web/src/room/roomwork.ts";

const NOW = 2_000_000_000_000;
const S = "shop";
const MID = "m-1a2b3c4d";
const MID2 = "m-2b3c4d5e";
const sha = (c: string): string => c.repeat(64).slice(0, 64);
const hash = (s: string): string => createHash("sha256").update(s).digest("hex");

const team = (over: Partial<WorkTeamInput> = {}): WorkTeamInput => ({
  lead: { name: "Milo", avatar: "milo", working: false },
  members: [
    { key: "backend", name: "Kit", role: "Backend developer", avatar: "kit", access: "write", state: "active", availability: "free" },
    { key: "frontend", name: "Ada", role: "Frontend developer", avatar: "ada", access: "write", state: "active", availability: "busy" },
    { key: "reviewer", name: "Remy", role: "Reviewer", avatar: "sky", access: "read", state: "active", availability: "offline" },
  ],
  former: [{ key: "docs", name: "Dee", role: "Writer", avatar: "pearl" }],
  ...over,
});

const assign = (over: Partial<Assign> = {}): Assign => ({
  id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "First task",
  dependsOn: [], dir: "/p", ts: NOW - 10_000, ...over,
});

const asks = (...list: Ask[]): Map<string, Ask> => new Map(list.map((a) => [a.task ?? "", a]));

const fold = (assigns: Assign[] = [], askList: Ask[] = [], workText = ""): Pick<WorkViewsInput, "fold" | "work"> => ({
  fold: { assigns, asks: asks(...askList) },
  work: foldWork(workText),
});

const input = (over: Partial<WorkViewsInput> = {}): WorkViewsInput => ({
  session: S, now: NOW, team: team(), incomplete: false, observed: {}, hash, ...fold(), ...over,
});

const wire = <T extends WorkServerMsg["t"]>(raw: string, t: T): Extract<WorkServerMsg, { t: T }> => {
  const m = parseWorkServerMsg(raw);
  assert.ok(m, `answer must parse as a work server message (${t})`);
  assert.equal(m.t, t);
  assert.ok(Buffer.byteLength(raw) <= WORK_ANSWER_MAX_BYTES, "answer under 512 KiB");
  return m as Extract<WorkServerMsg, { t: T }>;
};

const op = (n: number): string => n.toString(16).padStart(16, "0");
const workLog = (...events: WorkEvent[]): string => events.map(encodeWorkEvent).join("");
const missionCreate = (id = MID, over: Partial<Extract<WorkEvent, { t: "mission.create" }>> = {}): WorkEvent => ({
  t: "mission.create", ts: NOW - 9_000, op: op(1), id, title: "Ship checkout", objective: "Guests can pay.", criteria: ["Tests pass"], ...over,
});
const asked = (over: Partial<Ask> = {}): Ask => ({
  id: "dddddd01", text: "Which card?", options: ["Visa", "Invoice"], task: "w1a2b3c4d-backend", dir: "/p", ts: NOW - 2_000, ...over,
});

test("[lc98-w4c] 1: empty recorded data gives parseable empty answers", () => {
  const m = workMissions(input());
  const parsed = wire(JSON.stringify(m), "work.missions");
  assert.deepEqual(parsed.missions, []);
  assert.deepEqual(parsed.assignments, []);
  const d = wire(JSON.stringify(workDeliverables(input())), "work.deliverables");
  assert.deepEqual(d.items, []);
  const mem = wire(JSON.stringify(workMembers(input())), "work.members");
  assert.ok(Array.isArray(mem.members));
  assert.equal(workMission(input(), MID), undefined);
  assert.equal(workAssignment(input(), "aaaaaaaa"), undefined);
});

const missionFixture = () => {
  const wl = workLog(missionCreate());
  const assigns = [
    assign({ id: "aaaaaa01", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID, ts: NOW - 8_000, entryId: "aaaaaa01" }),
    assign({ id: "bbbbbb02", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Payment form", mission: MID, ts: NOW - 7_000, entryId: "bbbbbb02" }),
    assign({ id: "cccccc03", task: "t3", worker: "docs", title: "Old task", mission: MID, ts: NOW - 6_000, doneAt: NOW - 5_000, doneSummary: "Wrote it" }),
  ];
  const observed: Record<string, WorkObserved> = {
    aaaaaa01: { sent: true, progress: { label: "Coding", at: NOW - 1_000 } },
    bbbbbb02: { sent: true, progress: { label: "Coding", at: NOW - 1_000 } },
  };
  return input({ ...fold(assigns, [asked()], wl), observed });
};

test("[lc98-w4c] 2: missions group objective rows (C5), derive states, progress, status, asks and participants", () => {
  const i = missionFixture();
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.equal(m.missions.length, 1);
  const card = m.missions[0]!;
  assert.equal(card.id, MID);
  assert.equal(card.title, "Ship checkout");
  assert.equal(card.status, "needs_attention", "an open ask on a task of the mission needs attention");
  assert.deepEqual(card.lead, { name: "Milo", avatar: "milo" });
  assert.deepEqual(card.progress, { completed: 1, total: 2 }, "the objective group counts once and the finished legacy task once");
  assert.equal(card.decisions, 1);
  assert.equal(card.deliverables, 0);
  assert.deepEqual(card.blockers, []);
  assert.deepEqual(card.update, { text: "Coding", ts: NOW - 1_000 });
  assert.deepEqual(card.participants.map((p) => p.name), ["Kit", "Ada", "Dee"]);
  assert.deepEqual(m.assignments.map((r) => [r.title, r.state, r.parts.length]), [["Payment API", "working", 2], ["Old task", "done", 1]]);
  const group = m.assignments[0]!;
  assert.equal(group.id, "aaaaaa01");
  assert.equal(group.root, "aaaaaa01");
  assert.deepEqual(group.parts.map((p) => [p.id, p.task, p.member.name, p.state]), [
    ["aaaaaa01", "w1a2b3c4d-backend", "Kit", "working"], ["bbbbbb02", "w1a2b3c4d-frontend", "Ada", "working"],
  ]);
  assert.equal(group.fileCount, 0);
  assert.ok(group.historyHref !== undefined);

  const d = wire(JSON.stringify(workMission(i, MID)), "work.mission");
  assert.equal(d.mission.id, MID);
  assert.equal(d.mission.status, card.status);
  assert.deepEqual(d.mission.progress, card.progress);
  assert.deepEqual(d.mission.criteria, ["Tests pass"]);
  assert.deepEqual(d.mission.asks, [{ id: "dddddd01", text: "Which card?", options: ["Visa", "Invoice"], ts: NOW - 2_000 }]);
  assert.deepEqual(d.mission.assignments, m.assignments);
  assert.deepEqual(d.mission.participants!.map((p) => [p.name, p.role, p.former === true]), [["Kit", "Backend developer", false], ["Ada", "Frontend developer", false], ["Dee", "Writer", true]]);
  assert.equal(workMission(i, MID2), undefined);
});

test("[lc98-w4c] 2: blockers, busy is not a blocker, no_result and stuck queued make needs_attention", () => {
  const wl = workLog(missionCreate());
  const hold = assign({ id: "aaaaaa01", task: "t1", title: "Held task", mission: MID, ts: NOW - 5_000, entryId: "aaaaaa01" });
  const held = workMissions(input({ ...fold([hold], [], wl), observed: { aaaaaa01: { sent: false, queueReason: "hold" } } }));
  const hm = wire(JSON.stringify(held), "work.missions");
  assert.deepEqual(hm.missions[0]!.blockers, [{ id: "aaaaaa01", title: "Held task", kind: "hold" }]);
  assert.equal(hm.missions[0]!.status, "active", "queued briefly is not stuck");

  const stuck = workMissions(input({ ...fold([{ ...hold, ts: NOW - 200_000 }], [], wl), observed: { aaaaaa01: { sent: false, queueReason: "hold" } } }));
  assert.equal(wire(JSON.stringify(stuck), "work.missions").missions[0]!.status, "needs_attention");

  const busy = workMissions(input({ ...fold([{ ...hold, ts: NOW - 200_000 }], [], wl), observed: { aaaaaa01: { sent: false, queueReason: "busy" } } }));
  const bm = wire(JSON.stringify(busy), "work.missions");
  assert.deepEqual(bm.missions[0]!.blockers, []);
  assert.equal(bm.missions[0]!.status, "active", "busy queued is never a blocker or stuck");

  const noResult = assign({ id: "bbbbbb02", task: "t2", title: "Silent task", mission: MID, ts: NOW - 800_000, entryId: "bbbbbb02", sentAt: NOW - 700_000 });
  const nr = workMissions(input({ ...fold([noResult], [], wl), observed: { bbbbbb02: { sent: true, status: "idle", idleSince: NOW - 650_000 } } }));
  const nrm = wire(JSON.stringify(nr), "work.missions");
  assert.equal(nrm.assignments[0]!.state, "no_result");
  assert.deepEqual(nrm.missions[0]!.blockers, [{ id: "bbbbbb02", title: "Silent task", kind: "no_result" }]);
  assert.equal(nrm.missions[0]!.status, "needs_attention");
});

test("[lc98-w4c] 2: incomplete history says at least; a finished lead container wraps", () => {
  const wl = workLog(missionCreate());
  const lead = assign({ id: "aaaaaa01", task: "w1a2b3c4d", worker: "lead", title: "Ship checkout", mission: MID, ts: NOW - 9_000, entryId: "aaaaaa01", sentAt: NOW - 8_000 });
  const part = assign({ id: "bbbbbb02", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID, parent: "w1a2b3c4d", ts: NOW - 7_000, doneAt: NOW - 6_000, doneSummary: "Done" });
  const i = input({ ...fold([lead, part], [], wl), incomplete: true, observed: { aaaaaa01: { progress: { label: "Coordinating", at: NOW - 1_000 } } } });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.deepEqual(m.missions[0]!.progress, { completed: 1, total: 1, incomplete: true });
  const d = wire(JSON.stringify(workMission(i, MID)), "work.mission");
  assert.deepEqual(d.mission.progress, { completed: 1, total: 1, incomplete: true });
  assert.equal(d.mission.wrapping, true, "all parts are done and the lead objective is still open");
});

test("[lc98-w4c] 2: hostile titles stay safe text and 500 assignments are cut under 512 KiB", () => {
  const wl = workLog(missionCreate(MID, { title: "<img src=x onerror=1>", objective: "Do <b>it</b> & report" }));
  const hostile = assign({ id: "aaaaaa01", task: "t1", title: "Fix <script>alert(1)</script> \u0000 now", mission: MID, ts: NOW - 1_000 });
  const hm = wire(JSON.stringify(workMissions(input({ ...fold([hostile], [], wl) }))), "work.missions");
  assert.equal(hm.missions[0]!.title, "<img src=x onerror=1>");
  assert.equal(hm.assignments[0]!.title.includes("<"), false, "a queue title is filtered to the queue title set");
  const hd = wire(JSON.stringify(workMission(input({ ...fold([hostile], [], wl) }), MID)), "work.mission");
  assert.equal(hd.mission.objective, "Do <b>it</b> & report");

  const many = Array.from({ length: 500 }, (_, n) => assign({
    id: (n + 1).toString(16).padStart(8, "0"), task: `t${n}`, title: `Task ${n}`, mission: MID, ts: NOW - 50_000 + n,
  }));
  const mi = input({ ...fold(many, [], wl) });
  const mm = workMissions(mi);
  const pm = wire(JSON.stringify(mm), "work.missions");
  assert.equal(pm.more, true);
  assert.ok(pm.assignments.length <= 400 && pm.assignments.length > 0);
  assert.equal(pm.missions.length, 1);
  const dm = workMission(mi, MID);
  assert.ok(dm !== undefined);
  const pd = wire(JSON.stringify(dm), "work.mission");
  assert.equal(pd.more, true);
  assert.ok(pd.mission.assignments.length <= 400);
});

const chainFixture = () => {
  const f1 = { name: "report.md", sha: sha("a"), size: 10 };
  const f2 = { name: "report.md", sha: sha("b"), size: 12 };
  const f3 = { name: "shot.png", sha: sha("c"), size: 20 };
  const root = assign({
    id: "aaaaaa01", task: "t1", title: "First task", ts: NOW - 8_000, entryId: "aaaaaa01", sentAt: NOW - 7_000,
    deliveries: [{ ts: NOW - 6_000, by: "worker", files: [f1] }], doneAt: NOW - 5_000, doneSummary: "First pass",
  });
  const rework = assign({
    id: "bbbbbb02", task: "t1-r1", title: "First task", revises: "aaaaaa01", ts: NOW - 4_000, entryId: "bbbbbb02", sentAt: NOW - 3_900,
    review: "reviewer", deliveries: [{ ts: NOW - 3_000, by: "worker", files: [f2, f3] }], doneAt: NOW - 2_000, doneSummary: "Second pass",
  });
  const rev = assign({
    id: "cccccc03", kind: "review", task: "t1-rev1", worker: "reviewer", from: "lead", parent: "t1", title: "Review first task",
    ts: NOW - 1_800, entryId: "cccccc03", sentAt: NOW - 1_700, doneAt: NOW - 1_000, doneSummary: "Good", verdict: "approved",
  });
  const rr = revisionsOf([root, rework]);
  const wl = workLog(
    { t: "review", ts: NOW - 4_800, op: op(2), a: "aaaaaa01", rev: 1, digest: hash(revisionDigestInput(rr[0]!)), verdict: "approved", note: "Looks good" },
    { t: "review", ts: NOW - 1_500, op: op(3), a: "aaaaaa01", rev: 2, digest: hash(revisionDigestInput(rr[1]!)), verdict: "approved" },
  );
  const i = input({ ...fold([root, rework, rev], [], wl) });
  return { i, root, rework, rev, rr, f1, f2, f3 };
};

test("[lc98-w4c] 3: work.assignment returns the chain, revisions with digests, owner reviews, history and the passed brief", () => {
  const { i, rr, f2, f3 } = chainFixture();
  const brief = "# Brief\n\nDo it <b>now</b>.\n";
  const a = wire(JSON.stringify(workAssignment(i, "bbbbbb02", { brief })), "work.assignment");
  assert.equal(a.id, "bbbbbb02");
  assert.equal(a.root, "aaaaaa01");
  assert.equal(a.brief, brief, "the brief passed in is carried as text");
  assert.equal(a.assignment.id, "aaaaaa01");
  assert.equal(a.assignment.root, "aaaaaa01");
  assert.equal(a.assignment.state, "done", "the agent approved the newest revision");
  assert.equal(a.assignment.title, "First task");
  assert.deepEqual(a.assignment.parts.map((p) => [p.id, p.state]), [["bbbbbb02", "done"]]);
  assert.ok(a.assignment.reviews.some((r) => r.includes("Remy approved")), "the review assignment appears as a review sentence");
  assert.deepEqual(a.chain.map((c) => [c.id, c.kind]), [["aaaaaa01", "task"], ["bbbbbb02", "task"], ["cccccc03", "review"]]);
  assert.equal(a.chain[1]!.revises, "aaaaaa01");
  assert.equal(a.chain[2]!.parent, "t1");
  assert.equal(a.chain[2]!.verdict, "approved");
  assert.deepEqual(a.revisions.map((r) => [r.rev, r.digest, r.doneSummary, r.files.map((f) => [f.name, f.sha])]), [
    [1, hash(revisionDigestInput(rr[0]!)), "First pass", [["report.md", sha("a")]]],
    [2, hash(revisionDigestInput(rr[1]!)), "Second pass", [["report.md", f2.sha], ["shot.png", f3.sha]]],
  ]);
  assert.ok(a.revisions.every((r) => r.doneAt !== undefined));
  assert.deepEqual(a.reviews.map((r) => [r.a, r.rev, r.verdict]), [["aaaaaa01", 1, "approved"], ["aaaaaa01", 2, "approved"]]);
  assert.equal(a.history.some((h) => h.kind === "deliver"), true);
  assert.equal(a.history.some((h) => h.kind === "done"), true);
  assert.equal(a.more, undefined);
});

test("[lc98-w4c] 3: cancel and reassign history, brief safety and injected hasher", () => {
  const old = assign({ id: "eeeeee05", task: "t2", title: "Old task", ts: NOW - 5_000, entryId: "eeeeee05", dropped: true });
  const neu = assign({
    id: "ffffffff", task: "t2", title: "New task", ts: NOW - 4_000, entryId: "ffffffff", replaces: "eeeeee05", sentAt: NOW - 3_900,
    doneAt: NOW - 3_000, doneSummary: "Done", deliveries: [{ ts: NOW - 3_100, by: "worker", files: [{ name: "out.md", sha: sha("z"), size: 3 }] }],
  });
  const canceled = assign({ id: "11111111", task: "t3", title: "Canceled task", ts: NOW - 3_500, entryId: "11111111", sentAt: NOW - 3_400, cancelTs: NOW - 3_200, cancelFinal: true });
  const i = input({ ...fold([old, neu, canceled]) });
  const rn = wire(JSON.stringify(workAssignment(i, "ffffffff")), "work.assignment");
  assert.equal(rn.history.some((h) => h.kind === "reassign" && h.replaces === "eeeeee05"), true);
  const ro = wire(JSON.stringify(workAssignment(i, "eeeeee05")), "work.assignment");
  assert.equal(ro.assignment.state, "cancelled");
  assert.equal(ro.history.some((h) => h.kind === "drop" && h.ts === neu.ts), true, "the replacement's timestamp is when the old one was reassigned");
  const rc = wire(JSON.stringify(workAssignment(i, "11111111")), "work.assignment");
  assert.equal(rc.assignment.state, "cancelled");
  assert.equal(rc.history.some((h) => h.kind === "cancel" && h.final === true), true);

  const badBrief = "x\u0000y";
  const rbad = wire(JSON.stringify(workAssignment(i, "ffffffff", { brief: badBrief })), "work.assignment");
  assert.equal(rbad.brief, undefined, "a brief the wire cannot carry is omitted, never fails the answer");

  let called = 0;
  const hi = input({ ...fold([old, neu, canceled]), hash: (s) => { called++; return hash(s); } });
  const hr = wire(JSON.stringify(workAssignment(hi, "ffffffff")), "work.assignment");
  assert.ok(called > 0);
  assert.equal(hr.revisions[0]!.digest, hash(revisionDigestInput(revisionsOf([neu])[0]!)));
});

test("[lc98-x6 r10-4/U3] a page cut near the answer limit leaves room for file classification", () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ name: `report-${String(i).padStart(3, "0")}.md`, sha: sha("a"), size: i + 1 }));
  const list: Assign[] = [];
  let prev: string | undefined;
  for (let n = 0; n < 35; n++) {
    const id = (0x10000000 + n).toString(16).padStart(8, "0");
    list.push(assign({
      id, task: `t0${n}`, title: `Task ${n}`, ...(prev !== undefined ? { revises: prev } : {}),
      ts: NOW - 10_000 + n * 10, entryId: id, sentAt: NOW - 10_000 + n * 10 + 1,
      doneAt: NOW - 10_000 + n * 10 + 5, doneSummary: `Done ${n}`,
      deliveries: [{ ts: NOW - 10_000 + n * 10 + 4, by: "worker", files }],
    }));
    prev = id;
  }
  const lastId = list.at(-1)!.id;
  const meta = (f: { size: number }) => ({ type: "markdown" as const, available: f.size % 2 === 0 ? false : true });
  const answer = workAssignment(input({ ...fold(list), fileMeta: meta }), lastId, { brief: "a" });
  assert.ok(answer !== undefined);
  const raw = JSON.stringify(answer);
  assert.equal(answer.more, true, "the file overhead is reserved before fit stops");
  assert.ok(Buffer.byteLength(raw) <= WORK_ANSWER_MAX_BYTES, "answer stays under 512 KiB after classification");
  const parsed = wire(raw, "work.assignment");
  assert.equal(parsed.more, true);
  assert.ok(parsed.revisions.length > 0 && parsed.revisions.length < 35, "fit trimmed revisions to make room for the file fields");
});

test("[lc98-w4c] 3: 120 revisions are cut with more:true under 512 KiB", () => {
  const list: Assign[] = [];
  let prev = "";
  for (let n = 0; n < 120; n++) {
    const id = (0x10000000 + n).toString(16).padStart(8, "0");
    const a = assign({
      id, task: `t0${n === 0 ? "" : `-r${n}`}`, title: `Task ${n}`, revises: prev === "" ? undefined : prev,
      ts: NOW - 10_000 + n * 10, entryId: id, sentAt: NOW - 10_000 + n * 10 + 1, doneAt: NOW - 10_000 + n * 10 + 5,
      doneSummary: `Done ${n}`, deliveries: [{ ts: NOW - 10_000 + n * 10 + 4, by: "worker", files: [{ name: "report.md", sha: hash(`f${n}`), size: n + 1 }] }],
    });
    list.push(a);
    prev = id;
  }
  const last = list.at(-1)!;
  const d = workAssignment(input({ ...fold(list) }), last.id);
  assert.ok(d !== undefined);
  const p = wire(JSON.stringify(d), "work.assignment");
  assert.equal(p.more, true);
  assert.equal(p.revisions.length, 100);
  assert.ok(p.chain.length <= 100);
  assert.equal(p.revisions.at(-1)!.rev, 120);
});

const deliverablesFixture = () => {
  const file = (name: string, tag: string, size = 10) => ({ name, sha: sha(tag), size });
  const rootA = assign({
    id: "aaaaaa01", task: "t1", title: "Payment API", mission: MID, ts: NOW - 9_000, entryId: "aaaaaa01", sentAt: NOW - 8_000,
    doneAt: NOW - 5_000, doneSummary: "First pass", deliveries: [{ ts: NOW - 5_100, by: "worker", files: [file("report.md", "a")] }],
  });
  const reworkA = assign({
    id: "bbbbbb02", task: "t1-r1", title: "Payment API", mission: MID, revises: "aaaaaa01", ts: NOW - 4_000, entryId: "bbbbbb02", sentAt: NOW - 3_900,
    doneAt: NOW - 2_000, doneSummary: "Second pass",
    deliveries: [{ ts: NOW - 2_100, by: "worker", files: [file("report.md", "b"), file("shot.png", "c", 20)] }],
  });
  const rootB = assign({
    id: "cccccc03", task: "t2", title: "Frontend polish", worker: "frontend", mission: MID2, ts: NOW - 7_000, entryId: "cccccc03", sentAt: NOW - 6_900,
    doneAt: NOW - 4_000, doneSummary: "Polish done", approval: true,
    deliveries: [{ ts: NOW - 4_100, by: "worker", files: [file("index.html", "d")] }],
  });
  const rootC = assign({
    id: "dddddd04", task: "t3", title: "Ready review", mission: MID, ts: NOW - 3_000, entryId: "dddddd04", sentAt: NOW - 2_900,
    doneAt: NOW - 1_000, doneSummary: "Ready", approval: true,
    deliveries: [{ ts: NOW - 1_100, by: "worker", files: [file("ready.md", "e")] }],
  });
  const rootD = assign({
    id: "eeeeee05", task: "t4", title: "No files", mission: MID, ts: NOW - 2_500, entryId: "eeeeee05", sentAt: NOW - 2_400,
    doneAt: NOW - 1_500, doneSummary: "Nothing attached",
  });
  const rr = revisionsOf([rootA, reworkA]);
  const wl = workLog(
    missionCreate(),
    missionCreate(MID2, { ts: NOW - 8_000, op: op(4), title: "After launch", objective: "Later work." }),
    { t: "review", ts: NOW - 3_900, op: op(3), a: "cccccc03", rev: 1, digest: hash(revisionDigestInput(revisionsOf([rootB])[0]!)), verdict: "changes", note: "Fix" },
    { t: "review", ts: NOW - 1_900, op: op(2), a: "aaaaaa01", rev: 2, digest: hash(revisionDigestInput(rr[1]!)), verdict: "approved", note: "Good" },
  );
  return { i: input({ ...fold([rootA, reworkA, rootB, rootC, rootD], [], wl) }), rr };
};

test("[lc98-w4c] 4: work.deliverables filters, search, before paging and only revisions with files", () => {
  const { i } = deliverablesFixture();
  const ids = (q: Parameters<typeof workDeliverables>[1] = {}) => {
    const a = wire(JSON.stringify(workDeliverables(i, q)), "work.deliverables");
    return a.items.map((x) => `${x.id}:${x.rev}`).sort();
  };
  const all = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  assert.deepEqual(all.items.map((x) => `${x.id}:${x.rev}`), ["dddddd04:1", "aaaaaa01:2", "cccccc03:1", "aaaaaa01:1"], "newest first");
  assert.equal(all.items.some((x) => x.id === "eeeeee05"), false, "a revision without files is not a deliverable");
  assert.equal(all.items.length, 4);
  const approved = all.items.find((x) => x.id === "aaaaaa01" && x.rev === 2)!;
  assert.equal(approved.worker, "backend");
  assert.equal(approved.workerName, "Kit");
  assert.equal(approved.workerRole, "Backend developer");
  assert.equal(approved.mission, MID);
  assert.equal(approved.newest, 2);
  assert.equal(approved.fileCount, 2);
  assert.deepEqual(approved.files.map((f) => f.name), ["report.md", "shot.png"]);
  assert.equal(approved.history.some((h) => h.verdict === "approved" && h.rev === 2), true);

  assert.deepEqual(ids({ mission: MID }), ["aaaaaa01:1", "aaaaaa01:2", "dddddd04:1"]);
  // [lc98-t8] the mission card counts what the library lists: one per assignment, not per version
  assert.equal(workMissions(i).missions.find((m) => m.id === MID)!.deliverables, 2);
  assert.deepEqual(ids({ assignment: "aaaaaa01" }), ["aaaaaa01:1", "aaaaaa01:2"]);
  assert.deepEqual(ids({ assignment: "bbbbbb02" }), ["aaaaaa01:1", "aaaaaa01:2"]);
  assert.deepEqual(ids({ member: "backend" }), ["aaaaaa01:1", "aaaaaa01:2", "dddddd04:1"]);
  assert.deepEqual(ids({ member: "frontend" }), ["cccccc03:1"]);
  assert.deepEqual(ids({ state: "all" }), ["aaaaaa01:1", "aaaaaa01:2", "cccccc03:1", "dddddd04:1"]);
  assert.deepEqual(ids({ state: "approved" }), ["aaaaaa01:2"]);
  assert.deepEqual(ids({ state: "changes" }), ["cccccc03:1"]);
  assert.deepEqual(ids({ state: "ready" }), ["dddddd04:1"]);
  assert.deepEqual(ids({ state: "none" }), ["aaaaaa01:1"]);
  assert.deepEqual(ids({ state: "working" }), []);
  assert.deepEqual(ids({ q: "payment" }), ["aaaaaa01:1", "aaaaaa01:2"]);
  assert.deepEqual(ids({ q: "shot.png" }), ["aaaaaa01:2"]);
  assert.deepEqual(ids({ q: "frontend polish" }), ["cccccc03:1"]);
  assert.deepEqual(ids({ q: "frontend developer" }), ["cccccc03:1"]);
  assert.deepEqual(ids({ q: "ship checkout" }), ["aaaaaa01:1", "aaaaaa01:2", "dddddd04:1"]);
  assert.deepEqual(ids({ q: "second pass" }), ["aaaaaa01:2"]);
  assert.deepEqual(ids({ q: "zzz" }), []);
  assert.deepEqual(ids({ mission: MID, member: "backend", state: "approved", q: "report" }), ["aaaaaa01:2"]);
  assert.deepEqual(ids({ before: NOW - 2_000 }), ["aaaaaa01:1", "cccccc03:1"], "before is exclusive");
  assert.deepEqual(ids({ mission: MID, before: NOW - 2_000 }), ["aaaaaa01:1"]);
  const partial = wire(JSON.stringify(workDeliverables(input({ ...fold([], []), incomplete: true }))), "work.deliverables");
  assert.ok(partial.notice !== undefined);

  const many: Assign[] = [];
  for (let n = 0; n < 205; n++) {
    const id = (0x20000000 + n).toString(16).padStart(8, "0");
    many.push(assign({
      id, task: `d${n}`, title: `Delivery ${n}`, ts: NOW - 30_000 - n * 10, entryId: id, sentAt: NOW - 30_000 - n * 10 + 1,
      doneAt: NOW - n * 10, doneSummary: `Done ${n}`,
      deliveries: [{ ts: NOW - n * 10 - 1, by: "worker", files: [{ name: "out.txt", sha: hash(`m${n}`), size: 1 }] }],
    }));
  }
  const bigI = input({ ...fold(many) });
  const page1 = wire(JSON.stringify(workDeliverables(bigI)), "work.deliverables");
  assert.equal(page1.items.length, 200);
  assert.equal(page1.more, true);
  const cursor = page1.items.at(-1)!.ts;
  assert.equal(cursor, NOW - 1990);
  const page2 = wire(JSON.stringify(workDeliverables(bigI, { before: cursor })), "work.deliverables");
  assert.equal(page2.items.length, 5);
  assert.equal(page2.more, undefined);
  assert.ok(page2.items.every((x) => x.ts < cursor));
  const combined = [...page1.items, ...page2.items];
  assert.equal(new Set(combined.map((x) => `${x.id}:${x.rev}`)).size, 205);
});

test("[lc98-w4c] 5: work.members says who can be assigned, busy/offline as text, read-only note and disabled reasons", () => {
  const t = team({ members: [
    { key: "backend", name: "Kit", role: "Backend developer", avatar: "kit", access: "write", state: "active", availability: "free" },
    { key: "frontend", name: "Ada", role: "Frontend developer", avatar: "ada", access: "write", state: "active", busy: true },
    { key: "reviewer", name: "Remy", role: "Reviewer", avatar: "sky", access: "read", state: "active", offline: true },
    { key: "tests", name: "Pip", role: "Tester", avatar: "pip", access: "write", state: "joining" },
    { key: "leaving", name: "Lou", role: "Writer", avatar: "pearl", access: "write", state: "leaving" },
    { key: "gate", name: "Vera", role: "Gate", avatar: "sky", access: "write", state: "active", foreign: true },
  ] });
  const m = wire(JSON.stringify(workMembers(input({ team: t }))), "work.members");
  const by = Object.fromEntries(m.members.map((x) => [x.key, x]));
  assert.equal(m.lead?.name, "Milo");
  assert.equal(m.lead?.avatar, "milo");
  assert.equal(m.lead?.working, false);
  assert.deepEqual(by.backend, { key: "backend", name: "Kit", role: "Backend developer", avatar: "kit", availability: "Free" });
  assert.equal(by.frontend!.availability, "Busy: starts when Ada is free");
  assert.equal(by.frontend!.disabled, undefined, "busy is never disabled");
  assert.equal(by.reviewer!.availability, "Offline: waits until Remy is back");
  assert.equal(by.reviewer!.disabled, undefined, "offline is never disabled");
  assert.equal(by.reviewer!.note, "Milo records the result", "read-only members can be assigned; the lead records the result");
  assert.equal(by.tests!.disabled, "That teammate is still joining. Try again in a moment.");
  assert.equal(by.leaving!.disabled, "That teammate is leaving the team.");
  assert.equal(by.gate!.disabled, "That agent is not managed by the team script.");
  assert.equal(by.tests!.note, undefined);
  assert.equal(m.why, undefined);

  const leadWorking = wire(JSON.stringify(workMembers(input({ team: team({ lead: { name: "Nova", avatar: "rose", working: true }, members: [team().members![2]!] }) }))), "work.members");
  assert.equal(leadWorking.lead?.working, true);
  assert.equal(leadWorking.members[0]!.note, "Nova records the result");

  const noTeam = wire(JSON.stringify(workMembers(input({ team: undefined }))), "work.members");
  assert.deepEqual(noTeam.members, []);
  assert.equal(noTeam.lead, undefined);
  assert.equal(noTeam.why, "This session has no team folder, so nothing can be assigned.");
  const noTeamNull = wire(JSON.stringify(workMembers(input({ team: null }))), "work.members");
  assert.equal(noTeamNull.why, noTeam.why);

  const container = wire(JSON.stringify(workMembers(input({ team: team({ container: true }) }))), "work.members");
  assert.deepEqual(container.members, []);
  assert.equal(container.why, "Assignments are not available in a container session.");
  assert.equal(container.lead?.name, "Milo");

  const avail = (extra: Partial<NonNullable<WorkTeamInput["members"]>[number]>) => {
    const a = wire(JSON.stringify(workMembers(input({ team: team({ members: [{ ...team().members![0]!, ...extra }] }) }))), "work.members");
    return a.members[0]!;
  };
  assert.equal(avail({ availability: "busy" }).availability, "Busy: starts when Kit is free");
  assert.equal(avail({ offline: true }).availability, "Offline: waits until Kit is back");
  assert.equal(avail({ availability: "free" }).disabled, undefined);
  assert.equal(avail({ availability: "unknown" }).disabled, undefined);
  assert.ok(avail({ availability: "unknown" }).availability.length > 0);

  const messy = team({
    lead: { name: "  Milo  ", avatar: "milo", working: false },
    members: [
      team().members![0]!,
      team().members![0]!,
      { key: "bad key", name: "Bad", role: "Bad", avatar: "kit", access: "write", state: "active" },
      { key: "badname", name: "<script>", role: "Bad", avatar: "kit", access: "write", state: "active" },
      ...Array.from({ length: 30 }, (_, n): NonNullable<WorkTeamInput["members"]>[number] => ({
        key: `m${n}`, name: `Member ${n}`, role: "Tester", avatar: "pip", access: "write", state: "active",
      })),
    ],
  });
  const mm = wire(JSON.stringify(workMembers(input({ team: messy }))), "work.members");
  assert.ok(mm.members.length <= 24);
  assert.equal(new Set(mm.members.map((x) => x.key)).size, mm.members.length);
  assert.equal(mm.members.some((x) => x.key === "bad key" || x.name === "<script>"), false);
  assert.equal(mm.lead?.name, "Milo");
});

test("[lc98-w4e] fileMeta sets the server content type/availability and workDeliverables filters by type", () => {
  const root = assign({ id: "aaaaaa01", task: "t1", worker: "backend", files: [
    { name: "report.md", sha: sha("a"), size: 10 },
    { name: "shot.bin", sha: sha("b"), size: 20 },
  ], doneAt: NOW - 1_000 });
  const i = input({ ...fold([root], [], workLog()), fileMeta: (f) => f.name === "report.md" ? { type: "markdown" } : { type: "image", available: false } });
  const all = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  assert.deepEqual(all.items[0]!.files, [
    { name: "report.md", sha: sha("a"), size: 10, type: "markdown" },
    { name: "shot.bin", sha: sha("b"), size: 20, type: "image", available: false },
  ]);
  const md = wire(JSON.stringify(workDeliverables(i, { type: "markdown" })), "work.deliverables");
  assert.equal(md.items.length, 1);
  const img = wire(JSON.stringify(workDeliverables(i, { type: "image" })), "work.deliverables");
  assert.equal(img.items.length, 1);
  const code = wire(JSON.stringify(workDeliverables(i, { type: "code" })), "work.deliverables");
  assert.equal(code.items.length, 0);
  // no injected meta: the name decides the filter fallback
  const plain = input({ ...fold([root], [], workLog()) });
  const d = wire(JSON.stringify(workDeliverables(plain, { type: "markdown" })), "work.deliverables");
  assert.equal(d.items.length, 1);
});

// ---------------------------------------------------------------- lc98-x4: r7-3, r8 server fields

test("[lc98-x4 r8] buildsOnIds carries the dependency chain root ids beside the titles", () => {
  const dep = assign({ id: "bbbb0001", task: "t1", worker: "backend", title: "Base work", doneAt: NOW - 1000, doneSummary: "ok" });
  const child = assign({ id: "cccc0001", task: "t2", worker: "frontend", title: "Next work", dependsOn: ["t1"] });
  const m = wire(JSON.stringify(workMissions(input({ ...fold([dep, child]) }))), "work.missions");
  const row = m.assignments.find((a) => a.id === "cccc0001")!;
  assert.deepEqual(row.buildsOn, ["Base work"]);
  assert.deepEqual(row.buildsOnIds, ["bbbb0001"]);
});

test("[lc98-x4 r7-3] a late copy file is dated by the assignment doneAt and carries the copy ts in late", () => {
  const f = { name: "report.md", sha: sha("a"), size: 10 };
  const a = assign({
    id: "aaaa0001", task: "t1", doneAt: NOW - 2000, doneSummary: "done",
    deliveries: [{ ts: NOW - 1000, by: "worker", late: true, files: [f] }],
  });
  const i = input({ ...fold([a]) });
  const d = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  const item = d.items.find((x) => x.files.some((y) => y.name === "report.md"))!;
  assert.equal(item.ts, NOW - 2000, "library date is the assignment's doneAt");
  const file = item.files.find((y) => y.name === "report.md")!;
  assert.equal(file.late, NOW - 1000, "file view carries the copy ts");
  const det = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  const rev = det.revisions.find((r) => r.files.some((y) => y.name === "report.md"))!;
  assert.equal(rev.at, NOW - 2000, "late revision is dated by doneAt");
  assert.equal(rev.files.find((y) => y.name === "report.md")!.late, NOW - 1000);
  const lateHist = det.history.find((h) => h.kind === "deliver" && h.late === true)!;
  assert.equal(lateHist.ts, NOW - 2000);
  assert.equal(lateHist.files!.find((y) => y.name === "report.md")!.late, NOW - 1000);
});


// ---------------------------------------------------------------- lc98-x7: audit gaps

test("[lc98-x7] R103/R140/R108/R229: a revision awaiting approval is listed and linked with 0 files", () => {
  const a = assign({
    id: "aaaa0001", task: "t1", title: "No attachments", approval: true, ts: NOW - 5_000,
    sentAt: NOW - 4_000, doneAt: NOW - 1_000, doneSummary: "Finished without files",
  });
  const i = input({ ...fold([a]) });
  const d = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  const item = d.items.find((x) => x.id === "aaaa0001")!;
  assert.ok(item !== undefined);
  assert.equal(item.state, "ready_for_review");
  assert.deepEqual(item.files, []);
  assert.equal(item.fileCount, 0);
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  const row = m.assignments.find((x) => x.id === "aaaa0001")!;
  assert.ok(row.deliverables.some((x) => x.href === "#/s/shop/deliverables/aaaa0001"), "row links to the deliverable viewer");
  const det = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  assert.ok(det.assignment.deliverables.some((x) => x.href === "#/s/shop/deliverables/aaaa0001"));
  assert.equal(det.revisions[0]!.files.length, 0);

  // still not listed when a finished revision has neither files nor an awaiting approval
  const plain = assign({ id: "bbbb0002", task: "t2", title: "Plain", ts: NOW - 3_000, sentAt: NOW - 2_500, doneAt: NOW - 1_500 });
  const pd = wire(JSON.stringify(workDeliverables(input({ ...fold([plain]) }))), "work.deliverables");
  assert.equal(pd.items.some((x) => x.id === "bbbb0002"), false);
});

test("[lc98-x7] R37/N3: a later revision without a review is marked notReviewed until a review is requested", () => {
  const f = { name: "report.md", sha: sha("a"), size: 10 };
  const root = assign({
    id: "aaaa0001", task: "shop-backend", title: "Build it", worker: "backend", review: "frontend",
    ts: NOW - 6_000, sentAt: NOW - 5_500, doneAt: NOW - 1_000, doneSummary: "Done",
    deliveries: [{ ts: NOW - 1_500, by: "worker", files: [f] }],
  });
  const i = input({ ...fold([root]) });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  const row = m.assignments[0]!;
  assert.equal(row.notReviewed, true);
  assert.equal(row.parts[0]!.notReviewed, true);
  const d = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  assert.equal(d.items[0]!.notReviewed, true);
  const det = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  assert.equal(det.assignment.notReviewed, true);

  const rev = assign({
    id: "bbbb0002", kind: "review", task: "shop-backend-rev1", worker: "frontend", from: "lead",
    parent: "shop-backend", title: "Review Build it", ts: NOW - 900, entryId: "bbbb0002", sentAt: NOW - 800,
  });
  const j = input({ ...fold([root, rev]) });
  const jm = wire(JSON.stringify(workMissions(j)), "work.missions");
  assert.equal(jm.assignments[0]!.notReviewed, undefined);
  assert.equal(jm.assignments[0]!.parts[0]!.notReviewed, undefined);
  const jd = wire(JSON.stringify(workDeliverables(j)), "work.deliverables");
  assert.equal(jd.items[0]!.notReviewed, undefined);
});

test("[lc98-x7] R54/R58/R92/R93: row and assignment carry brief text, expected outcome, extra instructions, responsibility and versions", () => {
  const a = assign({ id: "aaaa0001", task: "shop-backend", worker: "backend", title: "Build it", entryId: "aaaa0001" });
  const brief = "# Build it\n\n## Objective\n\n> Build the API\n> with tests\n\n## Expected outcome\n\n> All tests pass\n\n## Additional instructions\n\n> Keep it small\n\n## Your responsibility\n\n> The API layer\n";
  const old = brief.replace("Build the API", "Old API");
  const bi = input({ ...fold([a]), briefOf: (id) => id === "aaaa0001" ? brief : undefined });
  const m = wire(JSON.stringify(workMissions(bi)), "work.missions");
  const row = m.assignments[0]!;
  assert.equal(row.text, undefined, "list answers carry no brief texts");
  assert.equal(row.expect, undefined);
  assert.equal(row.extra, undefined);
  assert.equal(row.parts[0]!.responsibility, "The API layer");
  const det = wire(JSON.stringify(workAssignment(bi, "aaaa0001", {
    brief, briefs: [{ sha: sha("b"), ts: NOW - 100, text: old }, { sha: sha("c"), ts: NOW - 50, text: brief }],
  })), "work.assignment");
  assert.equal(det.assignment.text, "Build the API\nwith tests");
  assert.equal(det.assignment.expect, "All tests pass");
  assert.equal(det.assignment.extra, "Keep it small");
  assert.equal(det.assignment.parts[0]!.responsibility, "The API layer");
  assert.equal(det.briefs!.length, 2);
  assert.match(det.briefs![0]!.text, /Old API/);
  assert.match(det.briefs![1]!.text, /Build the API/);
});

test("[lc98-x7] R190: progress events become history rows with label, stages and next", () => {
  const a = assign({ id: "aaaa0001", task: "t1", worker: "backend", ts: NOW - 10_000, sentAt: NOW - 9_000, doneAt: NOW - 1_000, doneSummary: "Done" });
  const queueTexts = [
    encodeQueueEvent({ t: "progress", task: "t1", worker: "backend", ts: NOW - 4_000, label: "Build", done: 1, total: 3, next: "Tests" }),
    encodeQueueEvent({ t: "progress", task: "t1", worker: "backend", ts: NOW - 3_000, label: "Tests", stages: [{ name: "Build", state: "ok" }, { name: "Tests", state: "now" }] }),
  ];
  const det = wire(JSON.stringify(workAssignment(input({ ...fold([a]), queueTexts }), "aaaa0001")), "work.assignment");
  const rows = det.history.filter((h) => h.kind === "progress");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.ts, r.worker, r.progress!.label]), [[NOW - 4_000, "backend", "Build"], [NOW - 3_000, "backend", "Tests"]]);
  assert.equal(rows[0]!.progress!.done, 1);
  assert.equal(rows[0]!.progress!.next, "Tests");
  assert.deepEqual(rows[1]!.progress!.stages, [{ name: "Build", state: "ok" }, { name: "Tests", state: "now" }]);
});

test("[lc109] a progress line copied by rotation into another queue text is one history row", () => {
  const a = assign({ id: "aaaa0001", task: "t1", worker: "backend", ts: NOW - 10_000, sentAt: NOW - 9_000, doneAt: NOW - 1_000, doneSummary: "Done" });
  const line = encodeQueueEvent({ t: "progress", task: "t1", worker: "backend", ts: NOW - 4_000, label: "Build", done: 1, total: 2 });
  const det = wire(JSON.stringify(workAssignment(input({ ...fold([a]), queueTexts: [line, line] }), "aaaa0001")), "work.assignment");
  const rows = det.history.filter((h) => h.kind === "progress");
  assert.equal(rows.length, 1, "the copied repeat is dropped");
  assert.equal(rows[0]!.progress!.label, "Build");
});

test("[lc98-x7/x8] R97/R65: messages only in work.assignment; list has none; old work links conversations", () => {
  const open = assign({ id: "aaaa0001", task: "t1", worker: "backend", ts: NOW - 3_700_000, sentAt: NOW - 3_600_000, doneSummary: undefined });
  const feed = [
    { id: "m1", at: NOW - 1_000, from: "shop.backend", to: "shop.lead", text: "API is ready", state: "confirmed" as const },
    { id: "m2", at: NOW - 900, from: "Kit", to: "Milo", fromPane: "w1:p5", toPane: "w1:p1", text: "Testing now", state: "confirmed" as const },
    { id: "m3", at: NOW - 800, from: "shop.frontend", to: "shop.lead", text: "Other work", state: "confirmed" as const },
    { id: "m4", at: NOW - 25 * 3600_000, from: "shop.backend", to: "shop.lead", text: "Too old", state: "confirmed" as const },
  ];
  const paneKey = (p: string) => p === "w1:p5" ? "backend" : p === "w1:p1" ? "lead" : undefined;
  const i = input({
    ...fold([open]), feed, paneKey,
    conversationHref: (k) => `#/s/shop/t/t/p/${k}`,
  });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  const row = m.assignments[0]!;
  assert.deepEqual(row.messages, [], "list answers carry no messages");
  const d = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  assert.deepEqual(d.assignment.messages.map((x) => [x.from, x.to, x.text]), [
    ["Kit", "Milo", "API is ready"],
    ["Kit", "Milo", "Testing now"],
  ]);
  assert.deepEqual(d.assignment.conversations, []);

  // an old finished assignment ignores the feed and links to the workers' conversations instead
  const file = { name: "report.md", sha: sha("a"), size: 10 };
  const old = assign({
    id: "bbbb0002", task: "t2", worker: "backend", ts: NOW - 48 * 3600_000, sentAt: NOW - 47 * 3600_000,
    doneAt: NOW - 46 * 3600_000, doneSummary: "Done",
    deliveries: [{ ts: NOW - 46 * 3600_000 - 10, by: "worker", files: [file] }],
  });
  const oi = input({
    ...fold([old]),
    feed: [{ id: "m5", at: NOW - 1_000, from: "shop.backend", to: "shop.lead", text: "Recent chatter", state: "confirmed" }],
    conversationHref: (k) => k === "backend" ? "#/s/shop/t/t/p/w1%3Ap5" : undefined,
  });
  const od = wire(JSON.stringify(workAssignment(oi, "bbbb0002")), "work.assignment");
  assert.deepEqual(od.assignment.messages, []);
  assert.deepEqual(od.assignment.conversations, [{ name: "Kit", href: "#/s/shop/t/t/p/w1%3Ap5" }]);
});

test("[lc98-x8 V1] only own-session names or validated panes prove a participant; unconfirmed entries are dropped", () => {
  const open = assign({ id: "aaaa0001", task: "t1", worker: "backend", ts: NOW - 3_700_000, sentAt: NOW - 3_600_000 });
  const feed = [
    { id: "a", at: NOW - 2_000, from: "shop.backend", to: "shop.lead", text: "own", state: "confirmed" as const },
    { id: "b", at: NOW - 1_900, from: "other-team.backend", to: "other-team.lead", text: "foreign", state: "confirmed" as const },
    { id: "c", at: NOW - 1_800, from: "other-team.lead", to: "shop.backend", text: "foreign two", state: "confirmed" as const },
    { id: "d", at: NOW - 1_700, from: "backend", to: "lead", text: "bare key", state: "confirmed" as const },
    { id: "e", at: NOW - 1_600, from: "Kit", to: "Milo", text: "display name", state: "confirmed" as const },
    { id: "f", at: NOW - 1_500, from: "shop.backend", to: "shop.lead", text: "claimed", state: "unconfirmed" as const },
  ];
  const paneKey = (p: string) => p === "w1:p5" ? "backend" : p === "w1:p1" ? "lead" : undefined;
  const i = input({ ...fold([open]), feed, paneKey, conversationHref: (k) => `#/s/shop/t/t/p/${k}` });
  const d = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  assert.deepEqual(d.assignment.messages.map((m) => m.text), ["own"]);
});

test("[lc98-x8 r12-3] a zero-file revision with changes requested is listed and linked", () => {
  const rev = revisionsOf([assign({ id: "aaaa0001", task: "t1", doneAt: NOW - 1000, approval: true, deliveries: [] })])[0]!;
  const wl = workLog({ t: "review", ts: NOW - 500, op: op(2), a: "aaaa0001", rev: 1, digest: hash(revisionDigestInput(rev)), verdict: "changes", note: "Fix" });
  const i = input({ ...fold([assign({ id: "aaaa0001", task: "t1", doneAt: NOW - 1000, approval: true })], [], wl) });
  const dl = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  assert.equal(dl.items.length, 1);
  assert.deepEqual(dl.items[0]!.files, []);
  assert.equal(dl.items[0]!.state, "changes_requested");
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.ok(m.assignments[0]!.deliverables.some((x) => x.href.includes("/deliverables/aaaa0001")));
});

test("[lc98-x8 r12-9] old brief versions and messages are cut before the handed-in result", () => {
  const file = { name: "report.md", sha: sha("a"), size: 10 };
  const done = assign({
    id: "aaaa0001", task: "t1", ts: NOW - 10_000, sentAt: NOW - 9_000, doneAt: NOW - 8_000, doneSummary: "Done",
    deliveries: [{ ts: NOW - 8_100, by: "worker", files: [file] }],
  });
  const briefs = Array.from({ length: 50 }, (_, i) => ({ sha: sha("a"), ts: NOW - 100 + i, text: "x".repeat(20_000) }));
  const feed = [{ id: "m", at: NOW - 1000, from: "shop.backend", to: "shop.lead", text: "m".repeat(4000), state: "confirmed" as const }];
  const i = input({ ...fold([done]), feed, briefOf: () => "## Objective\n\nDo it", conversationHref: (k) => `#/s/shop/t/t/p/${k}` });
  const a = workAssignment(i, "aaaa0001", { brief: "y".repeat(30_000), briefs });
  assert.ok(a !== undefined);
  const raw = JSON.stringify(a);
  assert.ok(Buffer.byteLength(raw) <= WORK_ANSWER_MAX_BYTES);
  const p = wire(raw, "work.assignment");
  assert.equal(p.more, true);
  assert.ok(p.revisions.length > 0, "the handed-in revision survives");
  assert.ok(p.history.some((h) => h.kind === "deliver"), "the delivery row survives");
  assert.ok(p.briefs === undefined || p.briefs.length < 50, "old brief versions are cut first");
  assert.ok(p.assignment.messages.length <= 1, "messages are cut before the result");
  assert.ok(p.chain.length > 0 && p.reviews.length >= 0);
});

test("[lc98-x8 r12-10] progress history keeps the newest 500 lines, not the oldest", () => {
  const done = assign({ id: "aaaa0001", task: "t1", ts: NOW - 10_000, sentAt: NOW - 9_000, doneAt: NOW - 8_000, doneSummary: "Done" });
  const lines = Array.from({ length: 510 }, (_, i) => JSON.stringify({
    t: "progress", task: "t1", worker: "backend", ts: NOW - 9_000 + i, label: `p${i}`, done: 1, total: 2,
  })).join("\n") + "\n";
  const i = input({ ...fold([done]), queueTexts: [lines] });
  const a = workAssignment(i, "aaaa0001");
  assert.ok(a !== undefined);
  const p = wire(JSON.stringify(a), "work.assignment");
  const labels = p.history.filter((h) => h.kind === "progress").map((h) => h.progress!.label);
  assert.equal(labels.at(-1), "p509", "the newest progress line survives");
  assert.ok(labels.length >= 399 && labels.length <= 400, "history page cap 400, all newest");
  assert.notEqual(labels[0], "p10", "the oldest 10 of 510 were dropped from the map");
});

test("[lc98-x8/f10] work.assignment on one part of a split assignment carries the group's messages", () => {
  const backend = assign({ id: "a1000001", task: "w1a2b3c4d-backend", worker: "backend", ts: NOW - 10_000, sentAt: NOW - 9_000 });
  const tests = assign({ id: "a1000002", task: "w1a2b3c4d-tests", worker: "tests", ts: NOW - 10_000, sentAt: NOW - 9_000 });
  const feed = [
    { id: "m1", at: NOW - 1_000, from: "shop.backend", to: "shop.tests", text: "API is ready for tests", state: "confirmed" as const },
    { id: "m2", at: NOW - 900, from: "shop.tests", to: "shop.lead", text: "Tests are running", state: "confirmed" as const },
  ];
  const i = input({
    ...fold([backend, tests]), feed,
    team: team({
      members: [
        ...team().members!,
        { key: "tests", name: "Pip", role: "Tester", avatar: "kit", access: "write", state: "active", availability: "free" },
      ],
    }),
  });
  const b = wire(JSON.stringify(workAssignment(i, "a1000001")), "work.assignment");
  assert.deepEqual(b.assignment.messages.map((m) => m.text), ["API is ready for tests", "Tests are running"]);
  const t = wire(JSON.stringify(workAssignment(i, "a1000002")), "work.assignment");
  assert.deepEqual(t.assignment.messages.map((m) => m.text), ["API is ready for tests", "Tests are running"]);
});


test("[lc98-x10 8] group rows get meta when all parts agree; handed-in work drops the start text", () => {
  const split = [
    assign({ id: "a1000001", task: "w1a2b3c4d-backend", worker: "backend", title: "Checkout", ts: NOW - 8_000, entryId: "a1000001", now: true, approval: true }),
    assign({ id: "a1000002", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Checkout", ts: NOW - 7_500, entryId: "a1000002", now: true, approval: true }),
  ];
  const live = wire(JSON.stringify(workMissions(input(fold(split)))), "work.missions");
  assert.equal(live.assignments[0]!.meta, "Normal priority · Immediately · Approval required");

  const disagree = [ { ...split[0]!, pri: "high" as const }, split[1]! ];
  assert.equal(workMissions(input(fold(disagree))).assignments[0]!.meta, undefined, "parts that disagree have no shared meta");

  const handed = [assign({ id: "c1000003", task: "w9z8y7x6", title: "Done task", ts: NOW - 5_000, entryId: "c1000003", doneAt: NOW - 1_000, now: true, approval: true })];
  const doneRow = workMissions(input(fold(handed))).assignments[0]!;
  assert.equal(doneRow.state, "ready_for_review");
  assert.equal(doneRow.meta, "Normal priority · Approval required", "handed in: no Immediately and no start text");
});

test("[lc98-x10 1] mission counts: queued and open are not running; queued counts queued only", () => {
  const i = input(fold([
    assign({ id: "a1000001", task: "w1a2b3c4d-backend", mission: MID, ts: NOW - 5_000, entryId: "a1000001" }),
    assign({ id: "b1000002", task: "t2", worker: "frontend", mission: MID, ts: NOW - 4_000, entryId: "b1000002", sentAt: NOW - 3_000 }),
    assign({ id: "c1000003", task: "t3", worker: "backend", mission: MID, ts: NOW - 2_000 }),
  ], [], workLog(missionCreate())));
  const counts = workMissionCounts({ ...i, observed: { b1000002: { sent: true, status: "working" } } }, MID);
  assert.deepEqual(counts, { ready: 0, questions: 0, blockers: 0, running: 1, queued: 1, open: 1 });
});

test("[lc98-x11 6] deliverable filter in_review is separate from ready", () => {
  const wl = workLog(missionCreate());
  const ready = assign({
    id: "a1000001", task: "w1a2b3c4d", title: "Ready", mission: MID, ts: NOW - 5_000, entryId: "a1000001", sentAt: NOW - 4_900,
    doneAt: NOW - 1_000, doneSummary: "Ready", approval: true,
    deliveries: [{ ts: NOW - 1_100, by: "worker", files: [{ name: "ready.md", sha: sha("r"), size: 9 }] }],
  });
  const inRev = assign({
    id: "b1000002", task: "w1a2b3c4d-frontend", worker: "frontend", title: "In review", mission: MID, ts: NOW - 4_000, entryId: "b1000002", sentAt: NOW - 3_900,
    doneAt: NOW - 800, doneSummary: "For review", review: "reviewer",
    deliveries: [{ ts: NOW - 900, by: "worker", files: [{ name: "review.md", sha: sha("v"), size: 9 }] }],
  });
  const i = input(fold([ready, inRev], [], wl));
  const ids = (q: Parameters<typeof workDeliverables>[1] = {}) => {
    const a = wire(JSON.stringify(workDeliverables(i, q)), "work.deliverables");
    return a.items.map((x) => `${x.id}:${x.rev}`).sort();
  };
  assert.deepEqual(ids({ state: "ready" }), ["a1000001:1"]);
  assert.deepEqual(ids({ state: "in_review" }), ["b1000002:1"]);
  const msg = parseWorkClientMsg(JSON.stringify({ t: "work.deliverables", session: S, state: "in_review" }));
  assert.ok(msg !== undefined && msg.t === "work.deliverables" && msg.state === "in_review", "the wire accepts the new filter value");
  assert.equal(workMissionCounts(i, MID)?.ready, 1, "ready count does not include in_review");
});

test("[lc98-x13 1/3] a lead objective with an open part stays Working, reports openParts, and goes no_result once closed", () => {
  const wl = workLog(missionCreate());
  const lead = assign({ id: "aaaa0011", task: "w1a2b3c4d", worker: "lead", title: "Ship checkout", mission: MID, ts: NOW - 900_000, entryId: "aaaa0011", sentAt: NOW - 800_000 });
  const part = assign({ id: "bbbb0022", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID, parent: "w1a2b3c4d", ts: NOW - 790_000, entryId: "bbbb0022", sentAt: NOW - 780_000 });
  const idle = { sent: true, status: "idle", idleSince: NOW - 700_000 };
  const open = input({ ...fold([lead, part], [], wl), observed: { aaaa0011: idle, bbbb0022: { sent: true, progress: { label: "Coding", at: NOW - 1_000 } } } });
  const m = wire(JSON.stringify(workMissions(open)), "work.missions");
  assert.equal(m.missions[0]!.status, "active");
  assert.deepEqual(m.missions[0]!.blockers, []);
  const row = m.assignments[0]!;
  assert.equal(row.state, "working");
  assert.equal(row.parts.find((p) => p.id === "aaaa0011")!.state, "working");
  assert.equal(row.openParts, 1, "open parts of the lead task reach the row");
  const closed = input({ ...fold([lead, { ...part, doneAt: NOW - 500_000, doneSummary: "Done" }], [], wl), observed: { aaaa0011: idle } });
  const cm = wire(JSON.stringify(workMissions(closed)), "work.missions");
  assert.equal(cm.missions[0]!.status, "needs_attention");
  assert.equal(cm.assignments[0]!.state, "no_result");
});

test("[lc98-x13 2] observed offline turns a sent running assignment into no_result", () => {
  const wl = workLog(missionCreate());
  const sent = assign({ id: "aaaa0021", task: "t1", worker: "backend", title: "Gone task", mission: MID, ts: NOW - 800_000, entryId: "aaaa0021", sentAt: NOW - 700_000 });
  const i = input({ ...fold([sent], [], wl), observed: { aaaa0021: { sent: true, progress: { label: "Coding", at: NOW - 1_000 }, offline: true } } });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.equal(m.assignments[0]!.state, "no_result");
  assert.deepEqual(m.missions[0]!.blockers, [{ id: "aaaa0021", title: "Gone task", kind: "no_result" }]);
});

test("[lc98-r18] a gone lead with open parts is no_result, and an unsent part with work goes no_result offline", () => {
  const wl = workLog(missionCreate());
  const lead = assign({ id: "aaaa0011", task: "w1a2b3c4d", worker: "lead", title: "Ship checkout", mission: MID, ts: NOW - 900_000, entryId: "aaaa0011", sentAt: NOW - 800_000 });
  const part = assign({ id: "bbbb0022", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID, parent: "w1a2b3c4d", ts: NOW - 790_000 });
  const i = input({ ...fold([lead, part], [], wl), observed: { aaaa0011: { sent: true, offline: true }, bbbb0022: { workedAt: NOW - 700_000, offline: true } } });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.equal(m.missions[0]!.status, "needs_attention");
  assert.deepEqual(m.assignments[0]!.parts.map((p) => p.state), ["no_result", "no_result"]);
});

test("[lc98-r18] no Close without a result while the idle lead still has open parts", () => {
  const wl = workLog(missionCreate());
  const lead = assign({ id: "aaaa0011", task: "w1a2b3c4d", worker: "lead", title: "Ship checkout", mission: MID, ts: NOW - 900_000, entryId: "aaaa0011", sentAt: NOW - 800_000 });
  const part = assign({ id: "bbbb0022", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID, parent: "w1a2b3c4d", ts: NOW - 790_000, entryId: "bbbb0022", sentAt: NOW - 780_000 });
  const i = input({ ...fold([lead, part], [], wl), observed: { aaaa0011: { sent: true, status: "idle", idleSince: NOW - 700_000 }, bbbb0022: { sent: true } } });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.notEqual(m.assignments[0]!.parts.find((p) => p.id === "aaaa0011")!.idle, true);
});

test("[lc98-x13 9] work.members says why no_cli when the herdr-queue command is missing", () => {
  const m = wire(JSON.stringify(workMembers(input({ hasQueueCli: false }))), "work.members");
  assert.equal(m.why, "no_cli");
  assert.equal(m.members.length, 3, "the team is still listed");
  assert.equal(workMembers(input({ hasQueueCli: true })).why, undefined);
});


test("[lc109 g] a part whose current record is a review carries review: true; a task part does not", () => {
  const task = assign({ id: "aaaaaa01", task: "t1", worker: "backend", title: "First task", ts: NOW - 8_000, entryId: "aaaaaa01", sentAt: NOW - 7_000 });
  const rev = assign({
    id: "cccccc03", kind: "review", task: "t1-rev1", worker: "reviewer", from: "lead",
    title: "Review first task", ts: NOW - 5_000, entryId: "cccccc03", sentAt: NOW - 4_000,
  });
  const tm = wire(JSON.stringify(workMissions(input({ ...fold([task]) }))), "work.missions");
  assert.equal(tm.assignments[0]!.parts[0]!.review, undefined, "a task part has no review flag");
  const rd = wire(JSON.stringify(workAssignment(input({ ...fold([rev]) }), "cccccc03")), "work.assignment");
  assert.equal(rd.assignment.parts[0]!.id, "cccccc03");
  assert.equal(rd.assignment.parts[0]!.review, true, "a review part is flagged for the Mark-as-done confirm");
});


test("[lc109 r2 1] reviewLines says a review closed by the owner has no verdict", () => {
  const task = assign({ id: "aaaa0001", task: "w1task001", worker: "backend", ts: NOW - 5_000, entryId: "aaaa0001", sentAt: NOW - 4_000, doneAt: NOW - 2_000, doneSummary: "Done" });
  const rev = assign({
    id: "bbbb0002", kind: "review", task: "w1task001-rev1", worker: "reviewer", from: "lead", parent: "w1task001",
    ts: NOW - 1_500, entryId: "bbbb0002", sentAt: NOW - 1_400, doneAt: NOW - 1_000, doneBy: "lead",
  });
  const m = wire(JSON.stringify(workMissions(input({ ...fold([task, rev]) }))), "work.missions");
  assert.ok(m.assignments[0]!.reviews.some((r) => r.includes("review was closed without a verdict")), JSON.stringify(m.assignments[0]!.reviews));
  // a worker's review with a verdict keeps the verdict wording, not the closed sentence
  const rev2 = assign({
    id: "cccc0003", kind: "review", task: "w1task001-rev2", worker: "reviewer", from: "lead", parent: "w1task001",
    ts: NOW - 900, entryId: "cccc0003", sentAt: NOW - 800, doneAt: NOW - 700, doneBy: "worker", verdict: "changes",
  });
  const m2 = wire(JSON.stringify(workMissions(input({ ...fold([task, rev2]) }))), "work.missions");
  const lines = m2.assignments[0]!.reviews.join(" | ");
  assert.match(lines, /requested changes/);
  assert.doesNotMatch(lines, /closed without a verdict/);
});

test("[lc109 r2 3] reviewNext is set only for an open task whose chosen reviewer will start; other project dir and reviews do not get it", () => {
  const base = { ts: NOW - 5_000, entryId: "aaaa0001", sentAt: NOW - 4_000 };
  const withReview = assign({ ...base, id: "aaaa0001", task: "wrevnext1", review: "frontend" });
  const noReview = assign({ ...base, id: "bbbb0002", task: "wrevnext2" });
  const doneReview = assign({ ...base, id: "cccc0003", task: "wrevnext3", review: "frontend", doneAt: NOW - 1_000, doneSummary: "Done" });
  const review = assign({ ...base, id: "dddd0004", kind: "review", task: "wrevnext1-rev1", worker: "reviewer", parent: "wrevnext1" });
  const otherDir = assign({ ...base, id: "eeee0005", task: "wrevnext5", review: "frontend", dir: "/other" });
  const t = team({ dir: "/p" } as Partial<WorkTeamInput>);
  const m = wire(JSON.stringify(workMissions(input({ ...fold([withReview, noReview, doneReview, review, otherDir]), team: t }))), "work.missions");
  const part = (id: string) => m.assignments.flatMap((r) => r.parts).find((p) => p.id === id)!;
  assert.equal(part("aaaa0001").reviewNext, true, "open task with a chosen reviewer");
  assert.equal(part("bbbb0002").reviewNext, undefined, "no chosen reviewer");
  assert.equal(part("cccc0003").reviewNext, undefined, "task is done");
  assert.equal(part("eeee0005").reviewNext, undefined, "another project dir: the reviewer will not start");
  // [lc109 fix 8] no automatic review is started from partial history or without a team dir
  const none = (over: Partial<WorkViewsInput>) => wire(JSON.stringify(workMissions(input({ ...fold([withReview]), team: t, ...over }))), "work.missions")
    .assignments.flatMap((r) => r.parts).map((p) => p.reviewNext);
  assert.deepEqual(none({ incomplete: true }), [undefined], "incomplete history");
  assert.deepEqual(none({ team: team() }), [undefined], "no known team dir");
  assert.deepEqual(none({ team: null }), [undefined], "no team");
});


// --- lc113-a2: decision alert candidates -------------------------------------------------------

test("[lc113-a2] workDecisionCandidates: ready_for_review only, root + finished assignment, live asks by the A1 rule", () => {
  const root = assign({ id: "aaaa0001", task: "t1", approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000 });
  const rework = assign({ id: "bbbb0002", task: "t2", revises: "aaaa0001", approval: true, ts: NOW - 1_000, sentAt: NOW - 800, doneAt: NOW - 500 });
  const inReview = assign({ id: "cccc0003", task: "t3", review: "reviewer", ts: NOW - 3_000, sentAt: NOW - 2_500, doneAt: NOW - 1_000 });
  const changes = assign({ id: "dddd0004", task: "t4", approval: true, ts: NOW - 3_500, sentAt: NOW - 3_000, doneAt: NOW - 1_500 });
  const rev = revisionsOf([changes]).at(-1)!;
  const wl = workLog(
    { t: "decision", ts: NOW - 500, op: op(1), ask: "eeee0002", text: "Yes" },
    { t: "review", ts: NOW - 100, op: op(2), a: "dddd0004", rev: rev.rev, digest: hash(revisionDigestInput(rev)), verdict: "changes", note: "Fix it" },
  );
  const askList = [
    asked({ id: "dddd0001", text: "Open?", task: "w11111111" }),
    asked({ id: "eeee0002", text: "Decided?", task: "w22222222", ts: NOW - 3_000 }),
    asked({ id: "ffff0003", text: "Old?", task: "w33333333", ts: NOW - 72 * 3_600_000 - 1 }),
  ];
  const i = input({ ...fold([root, rework, inReview, changes], askList, wl) });
  const c = workDecisionCandidates(i);
  assert.deepEqual(c.results, [{ root: "aaaa0001", assignment: "bbbb0002", at: NOW - 500 }]);
  assert.deepEqual(c.questions, [{ id: "dddd0001", task: "w11111111", text: "Open?", at: NOW - 2_000 }]);
  // when the lead pane does not match the tree, the asks are not live (A1 rule)
  const gated = workDecisionCandidates({ ...i, leadKnown: false });
  assert.deepEqual(gated.questions, []);
});

// ---------------------------------------------------------------- lc114-late: a late copy dates only itself

test("[lc114-late] a normal hand-in after a late copy is dated by its own delivery, not by the earlier copy", () => {
  const T1 = NOW - 15_000;
  const T2 = NOW - 12_000;
  const T3 = NOW - 9_000;
  const T4 = NOW - 5_000;
  const f1 = { name: "first.md", sha: sha("a"), size: 10 };
  const lateF = { name: "report.md", sha: sha("b"), size: 11 };
  const f3 = { name: "second.md", sha: sha("c"), size: 12 };
  const root = assign({
    id: "aaaa0001", task: "t1", title: "First task", approval: true, ts: NOW - 20_000, sentAt: NOW - 19_000,
    doneAt: T1, doneSummary: "First pass",
    deliveries: [
      { ts: NOW - 16_000, by: "worker", files: [f1] },
      { ts: T2, by: "worker", late: true, files: [lateF] },
      { ts: T4, by: "worker", files: [f3] },
    ],
  });
  const rr = revisionsOf([root]);
  assert.equal(rr.length, 3);
  const wl = workLog(
    { t: "review", ts: T3, op: op(2), a: "aaaa0001", rev: 2, digest: hash(revisionDigestInput(rr[1]!)), verdict: "approved", note: "Good copy" },
  );
  const i = input({ ...fold([root], [], wl) });
  const det = wire(JSON.stringify(workAssignment(i, "aaaa0001")), "work.assignment");
  assert.deepEqual(det.revisions.map((r) => [r.rev, r.at, r.doneAt, r.files.map((f) => [f.name, f.late])]), [
    [1, T1, T1, [["first.md", undefined]]],
    [2, T1, undefined, [["first.md", undefined], ["report.md", T2]]],
    [3, T4, undefined, [["first.md", undefined], ["report.md", T2], ["second.md", undefined]]],
  ]);
  assert.notEqual(det.revisions[2]!.at, det.revisions[1]!.at, "version 3 keeps its own hand-in time");
  assert.deepEqual(det.reviews.map((r) => [r.rev, r.verdict]), [[2, "approved"]]);
  const dl = wire(JSON.stringify(workDeliverables(i)), "work.deliverables");
  assert.equal(dl.items.find((x) => x.rev === 3)?.ts, T4, "deliverables list dates the normal hand-in by its own delivery");
});

test("[lc114-late] a late copy arriving after the finished rework stays on the old done; the rework keeps its own done and review", () => {
  const T1 = NOW - 20_000;
  const T2 = NOW - 12_000;
  const T3 = NOW - 8_000;
  const T4 = NOW - 6_000;
  const first = { name: "first.md", sha: sha("a"), size: 10 };
  const report = { name: "report.md", sha: sha("b"), size: 11 };
  const reworkF = { name: "rework.md", sha: sha("c"), size: 12 };
  const root = assign({
    id: "aaaa0001", task: "t1", title: "First task", ts: NOW - 30_000, sentAt: NOW - 29_000,
    doneAt: T1, doneSummary: "First pass",
    deliveries: [
      { ts: NOW - 21_000, by: "worker", files: [first] },
      { ts: T3, by: "worker", late: true, files: [report] },
    ],
  });
  const rework = assign({
    id: "bbbb0002", task: "t1-r1", title: "First task", revises: "aaaa0001", ts: NOW - 19_000, sentAt: NOW - 18_000,
    doneAt: T2, doneSummary: "Rework pass",
    deliveries: [{ ts: NOW - 13_000, by: "worker", files: [reworkF] }],
  });
  const rr = revisionsOf([root, rework]);
  assert.equal(rr.length, 3);
  const wl = workLog(
    { t: "review", ts: T4, op: op(2), a: "aaaa0001", rev: 3, digest: hash(revisionDigestInput(rr[2]!)), verdict: "changes", note: "Still not right" },
  );
  const i = input({ ...fold([root, rework], [], wl) });
  const det = wire(JSON.stringify(workAssignment(i, "bbbb0002")), "work.assignment");
  assert.deepEqual(det.revisions.map((r) => [r.rev, r.assignmentId, r.at, r.doneAt]), [
    [1, "aaaa0001", T1, T1],
    [2, "aaaa0001", T1, undefined],
    [3, "bbbb0002", T2, T2],
  ]);
  assert.equal(det.revisions[2]!.files.find((f) => f.name === "report.md")?.late, T3, "the carried late file keeps its copy time");
  assert.equal(det.revisions[2]!.files.find((f) => f.name === "rework.md")?.late, undefined);
  assert.deepEqual(det.reviews.map((r) => [r.rev, r.verdict]), [[3, "changes"]], "the rework review belongs to revision 3 only");
});

// ---------------------------------------------------------------- lc113-wholefix: mission asks age out

test("[lc113-wholefix] missions skip an unanswered ask older than 72 h; an answered old one stays as history", () => {
  const wl = workLog(missionCreate());
  const a = assign({
    id: "aaaaaa01", task: "w1a2b3c4d-backend", worker: "backend", title: "Payment API", mission: MID,
    ts: NOW - 8_000, entryId: "aaaaaa01", sentAt: NOW - 7_000,
  });
  const b = assign({
    id: "bbbbbb02", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Payment form", mission: MID,
    ts: NOW - 7_500, entryId: "bbbbbb02", sentAt: NOW - 7_000,
  });
  const expired = asked({ id: "dddddd09", task: "w1a2b3c4d-frontend", text: "Still waiting?", ts: NOW - ASK_MAX_AGE_MS - 1 });
  const answered = asked({ id: "dddddd08", task: "w1a2b3c4d-backend", text: "Old answered?", ts: NOW - ASK_MAX_AGE_MS - 100 });
  const decisions = workLog({ t: "decision", ts: NOW - ASK_MAX_AGE_MS, op: op(1), ask: "dddddd08", text: "Yes" });
  const i = input({
    ...fold([a, b], [expired, answered], wl + decisions),
    observed: {
      aaaaaa01: { sent: true, progress: { label: "Coding", at: NOW - 1_000 } },
      bbbbbb02: { sent: true, progress: { label: "Coding", at: NOW - 1_000 } },
    },
  });
  const m = wire(JSON.stringify(workMissions(i)), "work.missions");
  assert.equal(m.missions[0]!.decisions, 0, "the expired unanswered question is not counted");
  assert.equal(m.missions[0]!.status, "active", "the mission is not kept in needs_attention by an expired question");
  const d = wire(JSON.stringify(workMission(i, MID)), "work.mission");
  assert.deepEqual(d.mission.asks.map((x) => [x.id, x.answered]), [["dddddd08", "Yes"]], "only the answered old question stays as history");
});

// ---------------------------------------------------------------- lc116-s2: work.decisions view

test("[lc116-s2] workDecisions: live asks and lead pane when known, counted not listed without a lead, notice on incomplete", () => {
  const a = assign({
    id: "aaaa0001", task: "t1", title: "Ready task", approval: true,
    ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000, doneSummary: "Done",
  });
  const askList = [
    asked({ id: "dddddd01", text: "Young?", task: "w1a2b3c4d-backend", ts: NOW - 2_000 }),
    asked({ id: "dddddd02", text: "Old?", task: "w22222222", ts: NOW - ASK_MAX_AGE_MS - 1 }),
  ];
  const i = input({ ...fold([a], askList) });
  const d = wire(JSON.stringify(workDecisions(i, "w1:p1")), "work.decisions");
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.deepEqual(d.asks, [{ id: "dddddd01", text: "Young?", options: ["Visa", "Invoice"], task: "w1a2b3c4d-backend", since: NOW - 2_000 }]);
  assert.equal(d.unpaired, undefined);
  assert.deepEqual(d.lead, { name: "Milo", avatar: "milo" });
  assert.equal(d.leadPane, "w1:p1");
  assert.deepEqual(d.results, [{ id: "aaaa0001", title: "Ready task", member: { name: "Kit", avatar: "kit" }, at: NOW - 2_000 }]);
  assert.equal(d.more, undefined);
  assert.equal(d.notice, undefined);

  // no present lead: open questions are counted, not listed; leadPane absent; results stay
  const gated = workDecisions({ ...i, leadKnown: false }, "w1:p1");
  assert.equal(gated.t, "work.decisions");
  if (gated.t !== "work.decisions" || gated.state !== "ok") throw new Error("type");
  assert.deepEqual(gated.asks, []);
  assert.equal(gated.unpaired, 1);
  assert.equal(gated.leadPane, undefined);
  assert.deepEqual(gated.results, d.results);

  // no live ask: unpaired is omitted
  const noAsk = workDecisions({ ...input({ ...fold([a]) }), leadKnown: false });
  if (noAsk.t !== "work.decisions" || noAsk.state !== "ok") throw new Error("type");
  assert.equal(noAsk.unpaired, undefined);

  // incomplete gives the same notice as the other reads
  const inc = workDecisions({ ...input({ ...fold([a]) }), incomplete: true });
  if (inc.t !== "work.decisions" || inc.state !== "ok") throw new Error("type");
  assert.equal(inc.notice, "Some older records could not be read.");
});

test("[lc116-s2] workDecisions: questions cap at 8 listed, unpaired counts all live ones; results cap at 50 with more", () => {
  const many = Array.from({ length: 9 }, (_, n) => asked({ id: `dddddd${n + 1}0`, text: `Q${n}?`, task: `t${n}`, ts: NOW - 1_000 - n }));
  // ids must be 8 hex: dddddd10..dddddd90 are valid? 'dddddd90' has 8 chars and hex; build explicitly
  void many;
  const askList = Array.from({ length: 9 }, (_, n) => asked({ id: `dddddd0${n + 1}`, text: `Q${n}?`, task: `t${n}`, ts: NOW - 1_000 - n }));
  const i = input({ ...fold([], askList) });
  const d = workDecisions(i);
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.asks?.length, 8, "listed max 8");
  assert.equal(d.unpaired, undefined);
  const gated = workDecisions({ ...i, leadKnown: false });
  if (gated.t !== "work.decisions" || gated.state !== "ok") throw new Error("type");
  assert.deepEqual(gated.asks, []);
  assert.equal(gated.unpaired, 9, "counted without the display cap");

  const ready51 = Array.from({ length: 51 }, (_, n) => assign({
    id: `aaaa${String(n + 1).padStart(4, "0")}`, task: `t${n}`, worker: "backend", title: `Task ${n}`,
    approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000 - n, doneSummary: "Done",
  }));
  const r = workDecisions(input(fold(ready51)));
  if (r.t !== "work.decisions" || r.state !== "ok") throw new Error("type");
  assert.equal(r.results.length, 50);
  assert.equal(r.more, true);
  assert.equal(r.results[0]!.id, "aaaa0051", "oldest waiting first");
});

test("[lc116-s2] workDecisions results are the same set as the Room reviewItems (single, group, ready and changes)", () => {
  const mk = (over: Partial<Assign> = {}) => assign({
    approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000, doneSummary: "Done", ...over,
  });
  const single = input(fold([mk({ id: "aaaa0001", task: "t1", title: "Single" })]));
  const root = mk({ id: "aaaa0001", task: "t1", title: "Fix me" });
  const rev = revisionsOf([root]).at(-1)!;
  const wl = workLog({ t: "review", ts: NOW - 500, op: op(2), a: "aaaa0001", rev: rev.rev, digest: hash(revisionDigestInput(rev)), verdict: "changes", note: "Fix" });
  const singleChanges = input({ ...fold([root], [], wl) });
  const group = input({
    ...fold([
      mk({ id: "a1000001", task: "w1a2b3c4d-backend", worker: "backend", title: "Checkout" }),
      assign({ id: "a1000002", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Checkout", ts: NOW - 4_500, sentAt: NOW - 4_400 }),
    ]),
    observed: { a1000002: { sent: true, status: "working" } },
  });
  const gRoot = mk({ id: "a1000001", task: "w1a2b3c4d-backend", worker: "backend", title: "Checkout" });
  const gRev = revisionsOf([gRoot]).at(-1)!;
  const gWl = workLog({ t: "review", ts: NOW - 500, op: op(3), a: "a1000001", rev: gRev.rev, digest: hash(revisionDigestInput(gRev)), verdict: "changes", note: "Fix form" });
  const groupChanges = input({
    ...fold([
      gRoot,
      assign({ id: "a1000002", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Checkout", ts: NOW - 4_500, sentAt: NOW - 4_400 }),
    ], [], gWl),
    observed: { a1000002: { sent: true, status: "working" } },
  });
  // [lc116-partfix] a split group whose SECOND part waits: the inbox opens the waiting part, as the Room does
  const split = input(fold([
    assign({ id: "a1000001", task: "w1a2b3c4d-backend", worker: "backend", title: "Checkout", ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 3_000, doneSummary: "Done" }),
    mk({ id: "a1000002", task: "w1a2b3c4d-frontend", worker: "frontend", title: "Checkout", ts: NOW - 4_500, sentAt: NOW - 4_400 }),
  ]));
  const openedId = (href: string): string => href.slice(href.lastIndexOf("/") + 1);
  for (const i of [single, singleChanges, group, groupChanges, split]) {
    const missions = wire(JSON.stringify(workMissions(i)), "work.missions");
    const expected = reviewItems(S, missions).map((x) => x.review!);
    const d = workDecisions(i);
    if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
    assert.deepEqual(d.results.map((r) => ({ id: r.id, title: r.title, member: r.member, ...(r.changes === true ? { changes: true } : {}) })),
      expected.map((r) => ({ id: openedId(r.href), title: r.title, member: r.member, ...(r.changes === true ? { changes: true } : {}) })));
    assert.ok(d.results.every((r) => r.at === NOW - 2_000), "recorded completion time carried");
  }
  const sd = workDecisions(split);
  if (sd.t !== "work.decisions" || sd.state !== "ok") throw new Error("type");
  assert.equal(sd.results[0]!.id, "a1000002", "split group opens the waiting part, not its root");
});

// ---------------------------------------------------------------- lc116-sfix: what the inbox could not show

test("[lc116-sfix] more is set when open questions are cut at 8, and duplicate ids are skipped", () => {
  const askList = Array.from({ length: 9 }, (_, n) => asked({ id: `dddddd0${n + 1}`, text: `Q${n}?`, task: `t${n}`, ts: NOW - 1_000 - n }));
  const d = workDecisions(input({ ...fold([], askList) }));
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.asks.length, 8);
  assert.equal(d.more, true, "questions cut at 8 report more");
  const eight = workDecisions(input({ ...fold([], askList.slice(0, 8)) }));
  if (eight.t !== "work.decisions" || eight.state !== "ok") throw new Error("type");
  assert.equal(eight.more, undefined);
  const gated = workDecisions({ ...input({ ...fold([], askList) }), leadKnown: false });
  if (gated.t !== "work.decisions" || gated.state !== "ok") throw new Error("type");
  assert.equal(gated.unpaired, 9);
  assert.equal(gated.more, undefined, "unpaired counts them, the list is not cut");

  const dup = asked({ id: "dddddd01", task: "t1", text: "New?", ts: NOW - 1_000 });
  const dup2 = asked({ id: "dddddd01", task: "t2", text: "Old?", ts: NOW - 2_000 });
  const duped = input({ ...fold([], [dup, dup2]) });
  const dd = workDecisions(duped);
  if (dd.t !== "work.decisions" || dd.state !== "ok") throw new Error("type");
  assert.equal(dd.asks.length, 1, "duplicate id listed once");
  assert.equal(dd.asks[0]!.text, "New?");
  const dg = workDecisions({ ...duped, leadKnown: false });
  if (dg.t !== "work.decisions" || dg.state !== "ok") throw new Error("type");
  assert.equal(dg.unpaired, 1, "duplicate id counted once");
});

test("[lc116-sfix] more is set when a waiting group is cut at 50 parts", () => {
  const many = Array.from({ length: 51 }, (_, n) => assign({
    id: `b100${String(n + 1).padStart(4, "0")}`, task: `w1a2b3c4d-p${n + 1}`, worker: "backend", title: `Part ${n + 1}`,
    approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000 - n, doneSummary: "Done",
  }));
  const d = workDecisions(input(fold(many)));
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.results.length, 1, "one waiting group row");
  assert.equal(d.results[0]!.id, "b1000001");
  assert.equal(d.more, true, "a cut inside the group row is reported");
});

test("[lc116-sfix] alert candidates do not build inbox rows or read briefs", () => {
  const a = assign({
    id: "aaaa0001", task: "t1", title: "Ready", approval: true,
    ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000, doneSummary: "Done",
  });
  let reads = 0;
  const i = input({ ...fold([a]), briefOf: (id) => { reads++; return undefined; } });
  const c = workDecisionCandidates(i);
  assert.deepEqual(c.results, [{ root: "aaaa0001", assignment: "aaaa0001", at: NOW - 2_000 }]);
  assert.equal(reads, 0, "the alert tick must not build inbox rows or read briefs");
  const d = workDecisions(i);
  assert.equal(d.t, "work.decisions");
  assert.ok(reads > 0, "the inbox read itself builds rows and reads briefs");
});

test("[af2] a long history costs the views per assignment, not per assignment times history", () => {
  const assigns: Assign[] = [];
  const events: WorkEvent[] = [];
  const id = (n: number): string => n.toString(16).padStart(8, "0");
  for (let i = 0; i < 20_000; i++) {
    const kind = i % 10;
    const a = assign({
      id: id(i + 1), task: `t${i}`, ts: NOW - 1_000_000 + i, doneAt: NOW - 500_000 + i, doneSummary: "done",
      worker: kind === 0 ? "lead" : "backend",
      ...(kind === 1 ? { parent: `t${i - 1}` } : {}),
      ...(kind === 2 ? { dependsOn: [`t${i - 1}`] } : {}),
      ...(kind === 3 ? { approval: true as const, files: [{ name: "r.md", sha: sha("a"), size: 1 }] } : {}),
    });
    assigns.push(a);
    if (kind === 3) {
      const rev = revisionsOf([a]).at(-1)!;
      events.push({ t: "request", ts: NOW, op: op(i + 10), hash: sha("b"), planned: [a.id] });
      events.push({ t: "review", ts: NOW, op: op(i + 20_000), a: a.id, rev: rev.rev, digest: hash(revisionDigestInput(rev)), verdict: "approved" });
    }
  }
  const view = input({ ...fold(assigns, [], workLog(...events)) });
  const start = performance.now();
  const missions = workMissions(view);
  const results = workDecisions(view);
  const list = workDeliverables(view);
  const ms = performance.now() - start;
  assert.equal(missions.assignments.length > 0, true);
  assert.equal(results.results.length, 0, "every approval task is approved");
  assert.equal(list.items[0]!.state, "done");
  assert.ok(ms < 8_000, `${ms.toFixed(0)} ms`);
});

// ---------------------------------------------------------------- [lc130-n] workNeeds (Home's needs row)

test("[lc130-n] workNeeds: asks, results, oldest ages, single result id and lead equal the inbox builder; no text", () => {
  const ready = (id: string, at: number) => assign({
    id, task: `t${id}`, worker: "backend", title: "Ready task", approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: at, doneSummary: "Done",
  });
  const askList = [
    asked({ id: "dddddd01", text: "Young?", task: "w1a2b3c4d-backend", ts: NOW - 2_000 }),
    asked({ id: "dddddd02", text: "Older?", task: "w22222222", ts: NOW - 3_000 }),
    asked({ id: "dddddd03", text: "Expired?", task: "w33333333", ts: NOW - ASK_MAX_AGE_MS - 1 }),
  ];
  const a = ready("aaaa0001", NOW - 2_000);
  const i = input({ ...fold([a], askList) });
  const d = workDecisions(i, "w1:p1");
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  const n = workNeeds(i);
  assert.deepEqual(n, {
    session: S, state: "ok", asks: 2, results: 1, askSince: NOW - 3_000, resultSince: NOW - 2_000, resultId: "aaaa0001",
    lead: { name: "Milo", avatar: "milo" },
  });
  assert.equal(n.asks, d.asks.length + (d.unpaired ?? 0), "asks equal the inbox count");
  assert.equal(n.results, d.results.length, "results equal the inbox count");
  assert.deepEqual(n.lead, d.lead);
  // never the question, task or result text
  const wire = JSON.stringify(n);
  for (const secret of ["Young?", "Older?", "Expired?", "Ready task", "Done"]) assert.equal(wire.includes(secret), false, secret);
  assert.deepEqual(Object.keys(n).sort(), ["askSince", "asks", "lead", "resultId", "resultSince", "results", "session", "state"]);
});

test("[lc130-n] workNeeds: unpaired questions counted without a present lead; no result id with several results; more when cut", () => {
  const askList = [asked({ id: "dddddd01", text: "Q?", task: "w1a2b3c4d-backend", ts: NOW - 2_000 })];
  const i = input({ ...fold([], askList) });
  const gated = workDecisions({ ...i, leadKnown: false }, "w1:p1");
  if (gated.t !== "work.decisions" || gated.state !== "ok") throw new Error("type");
  assert.equal(gated.asks.length, 0);
  assert.equal(gated.unpaired, 1);
  const gn = workNeeds({ ...i, leadKnown: false });
  assert.equal(gn.asks, 1, "unpaired questions included");
  assert.equal(gn.asks, gated.asks.length + (gated.unpaired ?? 0));
  assert.equal(gn.askSince, undefined, "unpaired questions have no listed age");

  const two = [assign({ id: "aaaa0001", task: "t1", approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 1_000, doneSummary: "D" }), assign({ id: "aaaa0002", task: "t2", approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000, doneSummary: "D" })];
  const n2 = workNeeds(input(fold(two)));
  assert.equal(n2.results, 2);
  assert.equal(n2.resultSince, NOW - 2_000, "the oldest waiting result's age");
  assert.equal(n2.resultId, undefined, "several results: the client links to the decisions view");

  const ready51 = Array.from({ length: 51 }, (_, k) => assign({
    id: `aaaa${String(k + 1).padStart(4, "0")}`, task: `t${k}`, approval: true, ts: NOW - 5_000, sentAt: NOW - 4_000, doneAt: NOW - 2_000 - k, doneSummary: "D",
  }));
  const dm = workDecisions(input(fold(ready51)));
  if (dm.t !== "work.decisions" || dm.state !== "ok") throw new Error("type");
  const nm = workNeeds(input(fold(ready51)));
  assert.equal(dm.more, true);
  assert.equal(nm.more, true);
  assert.equal(nm.results, dm.results.length);
  assert.equal(nm.results, 50);
});

test("[lc130-r1b] workNeeds: incomplete input sets more (never a false all-clear)", () => {
  const n = workNeeds(input({ incomplete: true }));
  assert.equal(n.state, "ok");
  assert.equal(n.asks, 0);
  assert.equal(n.results, 0);
  assert.equal(n.more, true, "skipped records make the row incomplete");
  assert.equal(workNeeds(input({ incomplete: false })).more, undefined, "complete empty row has no more");
});

test("[lc130-n] workNeeds running: the newest sent open task's title and member display name; absent without one", () => {
  const assigns = [
    assign({ id: "aaaa0001", task: "t1", worker: "frontend", title: "Older task", sentAt: NOW - 4_000 }),
    assign({ id: "aaaa0002", task: "t2", worker: "backend", title: "Build checkout page", sentAt: NOW - 2_000 }),
    assign({ id: "aaaa0003", task: "t3", worker: "backend", title: "Done task", sentAt: NOW - 1_000, doneAt: NOW - 500 }),
    assign({ id: "aaaa0004", task: "t4", worker: "backend", title: "Unsent task", ts: NOW }),
  ];
  const n = workNeeds(input(fold(assigns)));
  assert.deepEqual(n.running, { title: "Build checkout page", member: "Kit" });
  assert.deepEqual(Object.keys(n.running!).sort(), ["member", "title"]);
  assert.equal(workNeeds(input(fold([assigns[2]!, assigns[3]!]))).running, undefined, "no sent open task: no running line");
});

// [w613e382e-f1] the largest free text the server takes, three bytes a character and a line each
const bigText = "€\n".repeat(31_999) + "€€";
const bigBrief = (n: number): string => briefText({ kind: "task", task: `w1a2b3c4d-${n}`, prefix: "shop", title: "Big one", text: bigText, to: "lead" });

test("[w613e382e-f1] one assignment with 64,000 characters: the answer keeps the text and the brief and parses on the client; 64,001 does not", () => {
  const list = [assign({ id: "aaaaaa01", task: "w1a2b3c4d-0", entryId: "aaaaaa01" })];
  const answer = workAssignment(input(fold(list)), "aaaaaa01", { brief: bigBrief(0) });
  assert.ok(answer !== undefined);
  const parsed = wire(JSON.stringify(answer), "work.assignment");
  assert.equal(parsed.assignment.text, bigText);
  assert.ok(parsed.brief!.includes("> €\n> €€"), "the brief is there, to its end");
  const long = { ...parsed, assignment: { ...parsed.assignment, text: `${bigText}x` } };
  assert.equal(parseWorkServerMsg(JSON.stringify(long)), undefined);
});

test("[w613e382e-f1] a mission with many such assignments stays under the answer limit: the list leaves the texts out, not the rows", () => {
  const list = Array.from({ length: 12 }, (_, n) => {
    const id = (0x20000000 + n).toString(16);
    return assign({ id, task: `t2${n}`, title: `Task ${n}`, mission: MID, entryId: id, ts: NOW - 10_000 + n });
  });
  const i = input({ ...fold(list, [], workLog(missionCreate())), briefOf: (id) => bigBrief(Number.parseInt(id, 16) - 0x20000000) });
  const one = workMission(i, MID);
  const all = workMissions(i);
  assert.ok(one !== undefined);
  assert.equal(wire(JSON.stringify(one), "work.mission").mission.assignments.length, 12);
  assert.equal(wire(JSON.stringify(all), "work.missions").assignments.length, 12);
});

test("[w114e39fb-b8b] an outside assignment row carries ext {request,label}", () => {
  const request = `req_${"A".repeat(22)}`;
  const assigns = [assign({ id: "aaaaaa01", task: "w1a2b3c4d", worker: "lead", title: "Outside task", ext: request, entryId: "aaaaaa01" })];
  const m = workMissions(input({ ...fold(assigns), extLabel: (id) => id === request ? "Shop assistant" : undefined }));
  const parsed = wire(JSON.stringify(m), "work.missions");
  assert.deepEqual(parsed.assignments[0]?.ext, { request, label: "Shop assistant" });
  const bad = workMissions(input({ ...fold(assigns), extLabel: () => `hrat_${"a".repeat(16)}_${"A".repeat(43)}` }));
  const parsedBad = wire(JSON.stringify(bad), "work.missions");
  assert.deepEqual(parsedBad.assignments[0]?.ext, { request, label: "Assistant" });
});
