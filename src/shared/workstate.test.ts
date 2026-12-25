// lc98-w1b: one state function (design 2.5), group state (C5), mission status/progress (4.2/4.3), blocker (G9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldQueue } from "./queue.ts";
import { createHash } from "node:crypto";
import type { Assign } from "./queue.ts";
import { revisionDigestInput, revisionsOf, type WorkReview, type WorkRequest, type MissionRecord } from "./work.ts";
import {
  NO_RESULT_MS, WORK_STATES, blockerOf, groupState, missionProgress, missionStatus, objectiveGroupOf, workState,
  type QueueReason, type WorkStateName,
} from "./workstate.ts";

const NOW = 2_000_000_000_000;
const sha = (c: string): string => c.repeat(64).slice(0, 64);
const a = (over: Partial<Assign> = {}): Assign => ({
  id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T",
  dependsOn: [], dir: "/p", ts: NOW - 100_000, ...over,
});
const review = (over: Partial<WorkReview> = {}): WorkReview =>
  ({ ts: NOW, op: "0123456789abcdef", a: "aaaaaa01", rev: 1, digest: sha("a"), verdict: "approved", ...over });
const digestOf = (chain: readonly Assign[]): string => {
  const revs = revisionsOf(chain as Assign[]);
  return createHash("sha256").update(revisionDigestInput(revs[revs.length - 1]!)).digest("hex");
};

test("[lc98-w1b] the state list is closed and ordered", () => {
  assert.deepEqual(WORK_STATES, ["queued", "open", "delivered", "working", "no_result", "stopping", "in_review", "ready_for_review", "changes_requested", "done", "cancelled"]);
});

test("[lc98-w1b] state: queued carries the reason, with every reason value", () => {
  for (const reason of ["busy", "previous", "hold", "draft", "offline", "budget", "no_editor"] as QueueReason[]) {
    const r = workState({ assignment: a({ entryId: "aaaaaa01" }), sent: false, queueReason: reason, now: NOW });
    assert.equal(r.state, "queued", reason);
    assert.equal(r.reason, reason, reason);
    assert.equal(r.owner, false);
  }
  const noReason = workState({ assignment: a({ entryId: "aaaaaa01" }), now: NOW });
  assert.equal(noReason.state, "queued");
  assert.equal("reason" in noReason, false);
});

test("[lc98-w1b] state: open is the base for an assignment without a queue entry", () => {
  assert.equal(workState({ assignment: a(), now: NOW }).state, "open");
  assert.equal(workState({ assignment: a(), status: "idle", now: NOW }).state, "open", "idle is not working");
});

test("[lc98-w1b] state: working on progress, workedAt or status working", () => {
  assert.equal(workState({ assignment: a(), workedAt: NOW - 1000, now: NOW }).state, "working");
  assert.equal(workState({ assignment: a(), progress: { label: "x", at: NOW - 1000 }, now: NOW }).state, "working");
  const sent = a({ entryId: "aaaaaa01", sentAt: NOW - 5000 });
  assert.equal(workState({ assignment: sent, workedAt: NOW - 4000, now: NOW }).state, "working");
  assert.equal(workState({ assignment: sent, progress: { label: "x", at: NOW - 4000 }, now: NOW }).state, "working");
  assert.equal(workState({ assignment: sent, status: "working", now: NOW }).state, "working");
  assert.equal(workState({ assignment: sent, progress: { label: "x", at: NOW - 6000 }, now: NOW }).state, "delivered", "progress before sent does not count as working");
});

test("[lc98-w1b] state: delivered is sent and nothing seen after it", () => {
  assert.equal(workState({ assignment: a({ entryId: "aaaaaa01", sentAt: NOW - 5000 }), now: NOW }).state, "delivered");
  assert.equal(workState({ assignment: a(), sent: true, now: NOW }).state, "delivered", "observed sent is enough");
  assert.equal(workState({ assignment: a({ entryId: "aaaaaa01", sentAt: NOW - 5000 }), status: "idle", now: NOW }).state, "delivered");
});

test("[lc98-w1b] state: no_result after 10 min idle, never done from idle or a finished turn", () => {
  const sent = a({ entryId: "aaaaaa01", sentAt: NOW - 600_000 });
  const exactly = workState({ assignment: sent, status: "idle", idleSince: NOW - NO_RESULT_MS, now: NOW });
  assert.equal(exactly.state, "no_result");
  const oneMsLess = workState({ assignment: sent, status: "idle", idleSince: NOW - NO_RESULT_MS + 1, now: NOW });
  assert.equal(oneMsLess.state, "delivered");
  const worked = workState({ assignment: a({ entryId: "aaaaaa01", sentAt: NOW - 600_000 }), workedAt: NOW - 599_000, status: "idle", idleSince: NOW - NO_RESULT_MS, now: NOW });
  assert.equal(worked.state, "no_result");
  const hours = workState({ assignment: sent, status: "done", idleSince: NOW - 5 * 3_600_000, now: NOW });
  assert.equal(hours.state, "no_result", "hours idle without done is never done");
  const noIdleSince = workState({ assignment: sent, status: "idle", now: NOW });
  assert.equal(noIdleSince.state, "delivered", "unknown idle-since cannot prove 10 idle minutes");
  const unknownStatus = workState({ assignment: sent, status: "unknown", idleSince: NOW - NO_RESULT_MS, now: NOW });
  assert.equal(unknownStatus.state, "delivered", "unknown status never invents no_result");
});

test("[lc98-w1b] state: stopping is cancel recorded without done", () => {
  const sent = a({ entryId: "aaaaaa01", sentAt: NOW - 5000 });
  assert.equal(workState({ assignment: { ...sent, cancelTs: NOW - 1000 }, now: NOW }).state, "stopping");
});

test("[lc98-x1] 4: cancel then done is cancelled, done then cancel stays done (order kept by the fold)", () => {
  const sent = a({ entryId: "aaaaaa01", sentAt: NOW - 5000 });
  assert.equal(workState({ assignment: { ...sent, cancelTs: NOW - 1000, doneAt: NOW - 500, doneSummary: "stopped" }, now: NOW }).state, "cancelled", "the Stop text asks the agent to run done: that is a stopped task");
  assert.equal(workState({ assignment: { ...sent, cancelFinal: true }, now: NOW }).state, "cancelled");
  assert.equal(workState({ assignment: { ...a({ entryId: "aaaaaa01" }), dropped: true }, now: NOW }).state, "cancelled", "drop before sent is cancelled");
  const add = { t: "add", id: "aaaaaa01", worker: "backend", task: "t1", title: "T", brief: "/p/.herdr-team/briefs/t1.md", dir: "/p", by: "lead", ts: 1 } as const;
  const run = (...after: ("cancel" | "done")[]) => {
    const events: object[] = [add, { t: "sent", id: "aaaaaa01", ts: 2 }];
    after.forEach((k, n) => events.push(k === "cancel" ? { t: "cancel", id: "aaaaaa01", ts: 3 + n } : { t: "done", task: "t1", worker: "backend", summary: "s", by: "worker", ts: 3 + n }));
    const q = foldQueue(events.map((e) => JSON.stringify(e)).join("\n") + "\n", null);
    return workState({ assignment: q.assigns[0]!, now: NOW }).state;
  };
  assert.equal(run("cancel", "done"), "cancelled");
  assert.equal(run("done", "cancel"), "done");
});

const doneA = (over: Partial<Assign> = {}): Assign =>
  a({ entryId: "aaaaaa01", sentAt: NOW - 5000, doneAt: NOW - 1000, doneSummary: "Done", ...over });

test("[lc98-x1] 2: done with approval counts only a review whose digest equals newestDigest", () => {
  const done = doneA({ approval: true });
  const d = digestOf([done]);
  assert.equal(workState({ assignment: doneA(), now: NOW }).state, "done");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "approved", digest: d })], newestDigest: d, now: NOW }).state, "done");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "approved", digest: sha("a") })], newestDigest: d, now: NOW }).state, "ready_for_review", "a review with another digest is ignored");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "approved", digest: d })], now: NOW }).state, "ready_for_review", "missing newestDigest means the review does not count");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "changes", note: "x", digest: d })], newestDigest: d, now: NOW }).state, "changes_requested");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "changes", note: "x", digest: sha("a") })], newestDigest: d, now: NOW }).state, "ready_for_review", "an owner changes with another digest does not count either");
});

test("[lc98-w1b] state: in_review is done with review requested and no agent verdict", () => {
  const done = doneA({ review: "reviewer" });
  assert.equal(workState({ assignment: done, now: NOW }).state, "in_review");
  // [lc98-x6 r10-1/r10-3] the owner's approval of the newest digest always ends "In review"
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "approved", digest: digestOf([done]) })], newestDigest: digestOf([done]), now: NOW }).state, "done", "an owner approval of the newest digest ends in_review");
  const rev = a({ id: "bbbbbb02", kind: "review", task: "t1-rev1", worker: "reviewer", doneAt: NOW - 500, verdict: "approved", ts: done.doneAt! + 1 });
  assert.equal(workState({ assignment: done, chain: [done, rev], now: NOW }).state, "done", "an agent review approved verdict satisfies the requested review");
});

test("[lc98-x6 r10-1/r10-3] approved, late deliver, owner approves the newest digest = done", () => {
  const root = doneA({ review: "reviewer", doneAt: NOW - 3000, ts: NOW - 4000 });
  const agentOk = a({ id: "bbbbbb02", kind: "review", worker: "reviewer", task: "t1-rev1", ts: NOW - 2800, doneAt: NOW - 2700, verdict: "approved" });
  const late = a({ ...root, deliveries: [{ ts: NOW - 2000, by: "worker", files: [{ name: "report.md", sha: sha("f"), size: 1 }] }] });
  const nd = digestOf([late]);
  assert.equal(workState({ assignment: late, chain: [late, agentOk], now: NOW }).state, "in_review", "the earlier approval is not for the late revision");
  assert.equal(workState({
    assignment: late, chain: [late, agentOk],
    reviews: [review({ rev: 2, verdict: "approved", digest: nd, ts: NOW - 500 })], newestDigest: nd, now: NOW,
  }).state, "done", "the owner's approval of the newest digest ends in_review");
});

test("[lc98-w1b] state: ready_for_review is done with approval required and no owner review of the newest revision", () => {
  const done = doneA({ approval: true });
  const d = digestOf([done]);
  assert.equal(workState({ assignment: done, now: NOW }).state, "ready_for_review");
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "approved", rev: 1, digest: d })], newestDigest: d, now: NOW }).state, "done");
  const late = a({ ...done, deliveries: [{ ts: NOW - 900, by: "worker", files: [{ name: "report.md", sha: sha("b"), size: 1 }] }] });
  assert.equal(workState({ assignment: late, reviews: [review({ rev: 1, verdict: "approved", digest: d })], newestDigest: digestOf([late]), now: NOW }).state, "ready_for_review", "an old verdict is bound to its revision");
});

test("[lc98-w1b] state: changes_requested when the newest verdict is changes; an agent changes verdict counts", () => {
  const done = doneA({ approval: true });
  const d = digestOf([done]);
  assert.equal(workState({ assignment: done, reviews: [review({ verdict: "changes", note: "Fix it", digest: d })], newestDigest: d, now: NOW }).state, "changes_requested");
  const r = doneA({ review: "reviewer" });
  const rd = digestOf([r]);
  assert.equal(workState({ assignment: r, reviews: [review({ verdict: "changes", note: "Fix it", digest: rd })], newestDigest: rd, now: NOW }).state, "changes_requested");
  const revBad = a({ id: "bbbbbb02", kind: "review", task: "t1-rev1", worker: "reviewer", doneAt: NOW - 500, verdict: "changes", ts: r.doneAt! + 1 });
  assert.equal(workState({ assignment: r, chain: [r, revBad], now: NOW }).state, "changes_requested");
  const okDone = doneA({ approval: true });
  const revOk = a({ id: "bbbbbb02", kind: "review", task: "t1-rev1", worker: "reviewer", doneAt: NOW - 500, verdict: "approved", ts: okDone.doneAt! + 1 });
  assert.equal(workState({ assignment: okDone, chain: [okDone, revOk], reviews: [review({ rev: 1, verdict: "approved", digest: digestOf([okDone]) })], newestDigest: digestOf([okDone]), now: NOW }).state, "done", "a review assignment in the list adds no revision");
});

test("[lc98-w1b] owner: an entry counts as the owner's only when its id is in a request event", () => {
  const owned = a({ owner: true });
  const req: WorkRequest = { ts: NOW - 1000, op: "0123456789abcdef", hash: sha("a"), planned: ["aaaaaa01"] };
  assert.equal(workState({ assignment: owned, requests: [req], now: NOW }).owner, true);
  assert.equal(workState({ assignment: owned, requests: [], now: NOW }).owner, false, "owner:true alone proves nothing");
  assert.equal(workState({ assignment: owned, requests: [{ ...req, planned: ["bbbbbb02"] }], now: NOW }).owner, false);
  assert.equal(workState({ assignment: a({ id: "bbbbbb02", entryId: "aaaaaaaa", owner: true }), requests: [{ ...req, planned: ["aaaaaaaa"] }], now: NOW }).owner, true, "the entry id counts too");
});

test("[lc98-w1b] group state (C5): counted once, done only when all members are done", () => {
  assert.equal(objectiveGroupOf("w3f9a2c1d"), "w3f9a2c1d");
  assert.equal(objectiveGroupOf("w3f9a2c1d-backend"), "w3f9a2c1d");
  assert.equal(objectiveGroupOf("t1"), undefined);
  assert.equal(groupState(["done", "done"]), "done");
  assert.equal(groupState(["done", "working"]), "working", "one member not done means not done");
  assert.equal(groupState(["done", "queued"]), "queued");
  assert.equal(groupState(["changes_requested", "working"]), "changes_requested");
  assert.equal(groupState(["done", "cancelled"]), "done", "finding 8: cancelled members are ignored unless all are cancelled");
  assert.equal(groupState(["working", "cancelled"]), "working");
  assert.equal(groupState(["cancelled", "cancelled"]), "cancelled", "all cancelled stays cancelled");
  assert.equal(groupState([{ state: "done", owner: false }, { state: "done", owner: false }]), "done");
});

const item = (assignment: Assign, state: WorkStateName, queuedSince?: number) => ({ assignment, state, ...(queuedSince !== undefined ? { queuedSince } : {}) });
const mission = (state: MissionRecord["state"] = "active"): Pick<MissionRecord, "id" | "state"> => ({ id: "m-1a2b3c4d", state });

test("[lc98-w1b] mission status (4.2): archived, completed, needs attention, active, first match wins", () => {
  const base = { mission: mission(), items: [], now: NOW };
  assert.equal(missionStatus({ ...base, mission: mission("archived") }), "archived");
  assert.equal(missionStatus({ ...base, mission: mission("completed"), items: [item(a(), "ready_for_review")] }), "completed", "completed wins over needs attention");
  assert.equal(missionStatus(base), "active", "no assignments is active");
  for (const s of ["ready_for_review", "changes_requested", "no_result"] as WorkStateName[]) {
    assert.equal(missionStatus({ ...base, items: [item(a(), s)] }), "needs_attention", s);
  }
  assert.equal(missionStatus({ ...base, items: [item(a(), "working")] }), "active");
  assert.equal(missionStatus({ ...base, items: [item(a(), "queued", NOW - 120_001)], asks: [{ task: "t1" }] }), "needs_attention", "an open ask on a mission task needs attention");
  assert.equal(missionStatus({ ...base, items: [item(a({ task: "other" }), "working")], asks: [{ task: "t1" }] }), "active", "an ask for another task does not");
  assert.equal(missionStatus({ ...base, items: [item(a(), "queued", NOW - 120_000)] }), "active", "under 2 min is not shown as stuck");
  assert.equal(missionStatus({ ...base, items: [item(a(), "queued", NOW - 120_000)], ...{ now: NOW } }), "active");
  assert.equal(missionStatus({ ...base, items: [item(a(), "queued", NOW - 120_000)], now: NOW + 1 }), "needs_attention", "2 min without a busy reason needs attention");
  assert.equal(missionStatus({ ...base, items: [item(a(), "queued", NOW - 120_000)], ...{
    // exactly 2 min is not "more than 2 min"
  } }), "active");
});

test("[lc98-w1b] mission status: a queued item that cannot start >2 min for a non-busy reason needs attention; busy does not", () => {
  const q = workState({ assignment: a({ entryId: "aaaaaa01" }), sent: false, queueReason: "draft", now: NOW });
  assert.equal(q.state, "queued");
  assert.equal(missionStatus({ mission: mission(), items: [{ assignment: a({ entryId: "aaaaaa01" }), state: q, queuedSince: NOW - 120_001 }], now: NOW }), "needs_attention");
  assert.equal(missionStatus({ mission: mission(), items: [{ assignment: a({ entryId: "aaaaaa01" }), state: q, queuedSince: NOW - 119_999 }], now: NOW }), "active");
  const busy = workState({ assignment: a({ entryId: "aaaaaa01" }), sent: false, queueReason: "busy", now: NOW });
  assert.equal(missionStatus({ mission: mission(), items: [{ assignment: a({ entryId: "aaaaaa01" }), state: busy, queuedSince: NOW - 600_000 }], now: NOW }), "active");
});

test("[lc98-w1b] mission progress (4.3): task chains, cancelled dropped, reviews and objective containers not counted, groups counted once", () => {
  const m = "m-1a2b3c4d";
  const assigns: Assign[] = [
    a({ id: "11111111", task: "t1", mission: m }),
    a({ id: "22222222", task: "t2", mission: m }),
    a({ id: "33333333", task: "t3", mission: m }),
    a({ id: "44444444", task: "t4", worker: "reviewer", kind: "review", mission: m }),
    a({ id: "55555555", task: "w3f9a2c1d", worker: "lead", mission: m }),
    a({ id: "66666666", task: "w3f9a2c1d-backend", parent: "w3f9a2c1d", mission: m }),
    a({ id: "77777777", task: "w3f9a2c1d-tests", parent: "w3f9a2c1d", mission: m }),
    a({ id: "88888888", task: "other", mission: "m-deadbeef" }),
  ];
  const states = new Map<string, WorkStateName>([
    ["11111111", "done"], ["22222222", "done"], ["33333333", "cancelled"], ["44444444", "done"],
    ["55555555", "working"], ["66666666", "done"], ["77777777", "working"], ["88888888", "done"],
  ]);
  const p = missionProgress({ missionId: m, assigns, states });
  // units: t1 done, t2 done, t3 cancelled dropped, review t4 dropped, container w3f9a2c1d dropped; group w3f9a2c1d counts once and is not done (one member working)
  assert.equal(p.total, 3);
  assert.equal(p.completed, 2);
  const allDone = new Map(states);
  allDone.set("77777777", "done");
  const p2 = missionProgress({ missionId: m, assigns, states: allDone });
  assert.equal(p2.total, 3);
  assert.equal(p2.completed, 3, "the objective group is done only when every member is done");
  const incomplete = missionProgress({ missionId: m, assigns, states: allDone, incomplete: true });
  assert.equal(incomplete.incomplete, true);
});

test("[lc98-w1b] blocker (G9): wait, hold, cannot start, no result; nothing else", () => {
  const q = (reason: QueueReason): { state: "queued"; reason: QueueReason; owner: boolean } => ({ state: "queued", reason, owner: false });
  assert.equal(blockerOf({ state: q("busy") }), undefined, "finding 9: busy is NOT a blocker");
  assert.equal(blockerOf({ state: q("previous") }), "cannot_start");
  assert.equal(blockerOf({ state: q("offline") }), "cannot_start");
  assert.equal(blockerOf({ state: q("budget") }), "cannot_start");
  assert.equal(blockerOf({ state: q("draft") }), "cannot_start");
  assert.equal(blockerOf({ state: q("hold") }), "hold");
  assert.equal(blockerOf({ state: q("busy"), held: true }), "hold");
  assert.equal(blockerOf({ state: q("busy"), wait: true }), "wait");
  assert.equal(blockerOf({ state: { state: "no_result", owner: false } }), "no_result");
  for (const s of ["done", "working", "delivered", "ready_for_review", "cancelled", "open"] as WorkStateName[]) {
    assert.equal(blockerOf({ state: s }), undefined, s);
  }
});

test("[lc98-x1] 1: an agent verdict counts only for the revision it names and the requested worker", () => {
  const root = doneA({ id: "aaaaaa01", review: "reviewer", doneAt: NOW - 3000, ts: NOW - 4000 });
  const oldOk = a({ id: "bbbbbb02", kind: "review", worker: "reviewer", task: "t1-rev1", ts: NOW - 2800, doneAt: NOW - 2700, verdict: "approved" });
  const r1 = a({ id: "cccccc03", task: "t1-r1", revises: "aaaaaa01", review: "reviewer", ts: NOW - 2500, doneAt: NOW - 2000 });
  assert.equal(workState({ assignment: r1, chain: [root, oldOk, r1], now: NOW }).state, "in_review", "an approval of rev 1 does not approve r1 (rev 2)");
  const oldBad = a({ ...oldOk, id: "dddddd04", doneAt: NOW - 2700, verdict: "changes" });
  assert.equal(workState({ assignment: r1, chain: [root, oldBad, r1], now: NOW }).state, "in_review", "an old changes does not hold a corrected r1");
  const newOk = a({ id: "eeeeee05", kind: "review", worker: "reviewer", task: "t1-rev2", ts: r1.doneAt! + 1, doneAt: r1.doneAt! + 100, verdict: "approved" });
  assert.equal(workState({ assignment: r1, chain: [root, oldBad, r1, newOk], now: NOW }).state, "done", "a review created after newest revision's at approves it");
  const wrongWorker = a({ ...newOk, id: "ffffffff", worker: "architect" });
  assert.equal(workState({ assignment: r1, chain: [root, r1, wrongWorker], now: NOW }).state, "in_review", "a verdict from another worker does not count when cur.review is set");
  const lateRoot = a({ ...root, id: "11111111", task: "t9", doneAt: NOW - 5000 });
  const lateReview = a({ id: "22222222", kind: "review", worker: "reviewer", task: "t9-rev1", ts: NOW - 4500, doneAt: NOW - 4400, verdict: "approved" });
  const lateWithFiles = a({ ...lateRoot, deliveries: [{ ts: NOW - 4000, by: "worker", files: [{ name: "r.md", sha: sha("f"), size: 1 }] }] });
  assert.equal(workState({ assignment: lateWithFiles, chain: [lateWithFiles, lateReview], now: NOW }).state, "in_review", "a late hand-in makes a new revision; the earlier approval is not for it");
});

test("[lc98-x1] 5: missionProgress derives a missing state with workState, never done from doneAt alone", () => {
  const m = "m-1a2b3c4d";
  const gated = a({ id: "11111111", task: "t1", mission: m, doneAt: NOW - 1000, doneSummary: "Ready", approval: true });
  const plain = a({ id: "22222222", task: "t2", mission: m, doneAt: NOW - 1000, doneSummary: "Done" });
  const reviewed = a({ id: "33333333", task: "t3", mission: m, doneAt: NOW - 1000, doneSummary: "Review me", review: "reviewer" });
  const states = new Map<string, WorkStateName>();
  const p1 = missionProgress({ missionId: m, assigns: [gated], states, now: NOW });
  assert.equal(p1.completed, 0, "an approval-gated done is ready_for_review, not completed");
  assert.equal(p1.total, 1);
  const p2 = missionProgress({ missionId: m, assigns: [plain], states, now: NOW });
  assert.equal(p2.completed, 1, "a plain done is completed");
  const p3 = missionProgress({ missionId: m, assigns: [reviewed], states, now: NOW });
  assert.equal(p3.completed, 0, "a review-requested done is in_review, not completed");
  const p4 = missionProgress({ missionId: m, assigns: [plain], states: new Map([["22222222", "ready_for_review"]]), now: NOW });
  assert.equal(p4.completed, 0, "an explicit state entry still wins");
});

test("[lc98-x1] 6: a review assignment never takes its own verdict", () => {
  const rev = a({ id: "bbbbbb02", kind: "review", worker: "reviewer", task: "t1-rev1", doneAt: NOW - 1000, verdict: "changes" });
  assert.equal(workState({ assignment: rev, now: NOW }).state, "done", "a finished review with changes is done, not changes_requested");
  const revOk = a({ id: "bbbbbb02", kind: "review", worker: "reviewer", task: "t1-rev1", doneAt: NOW - 1000, verdict: "approved" });
  assert.equal(workState({ assignment: revOk, chain: [revOk], now: NOW }).state, "done");
  assert.equal(missionStatus({ mission: mission(), items: [{ assignment: rev, state: workState({ assignment: rev, now: NOW }) }], now: NOW }), "active", "a finished review does not keep a mission on needs_attention");
});

test("[lc98-x1] 7: no_result needs 10 min from max(idleSince, since)", () => {
  const sentRecent = a({ entryId: "aaaaaa01", sentAt: NOW - 1000 });
  assert.equal(workState({ assignment: sentRecent, status: "idle", idleSince: NOW - 600_000, now: NOW }).state, "delivered", "old idleSince before sent does not trigger at once");
  const sentOld = a({ entryId: "aaaaaa01", sentAt: NOW - 600_000 });
  assert.equal(workState({ assignment: sentOld, status: "idle", idleSince: NOW - 700_000, now: NOW }).state, "no_result", "10 min after sent with old idleSince");
  assert.equal(workState({ assignment: sentOld, status: "idle", idleSince: NOW - 1000, now: NOW }).state, "delivered", "a recent idleSince resets the clock");
  const workedOldIdle = a({ entryId: "aaaaaa01", sentAt: NOW - 600_000 });
  assert.equal(workState({ assignment: workedOldIdle, workedAt: NOW - 500_000, status: "idle", idleSince: NOW - 600_001, now: NOW }).state, "no_result");
});

test("[lc98-x8 r12-4] the owner's approval of the newest digest beats a later agent changes", () => {
  const done = doneA({ review: "reviewer" });
  const d = digestOf([done]);
  const ownerOk = review({ verdict: "approved", digest: d, ts: NOW - 400 });
  const lateAgent = a({ id: "bbbbbb02", kind: "review", task: "t1-rev1", worker: "reviewer", doneAt: NOW - 200, ts: NOW - 300, verdict: "changes" });
  assert.equal(workState({ assignment: done, chain: [done, lateAgent], reviews: [ownerOk], newestDigest: d, now: NOW }).state, "done");
  const ownerChanges = review({ verdict: "changes", digest: d, ts: NOW - 100 });
  assert.equal(workState({ assignment: done, chain: [done, lateAgent], reviews: [ownerOk, ownerChanges], newestDigest: d, now: NOW }).state, "changes_requested", "a newer owner changes still counts");
});


test("[lc98-x9 W2] a substitute reviewer chosen by review.request counts when its assignment id is in a request", () => {
  const done = doneA({ review: "frontend", doneAt: NOW - 3000, ts: NOW - 4000 });
  const leadOk = a({ id: "bbbbbb02", kind: "review", task: "t1-rev1", worker: "lead", ts: NOW - 2800, doneAt: NOW - 2700, verdict: "approved" });
  const req: WorkRequest = { ts: NOW - 2900, op: "0123456789abcdef", hash: sha("a"), planned: ["bbbbbb02"] };
  assert.equal(workState({ assignment: done, chain: [done, leadOk], requests: [req], now: NOW }).state, "done", "the requested substitute's approval counts");
  const leadChanges = { ...leadOk, verdict: "changes" as const };
  assert.equal(workState({ assignment: done, chain: [done, leadChanges], requests: [req], now: NOW }).state, "changes_requested", "the requested substitute's changes counts");
  // an agent-written review that no request planned still does not count
  assert.equal(workState({ assignment: done, chain: [done, leadOk], requests: [], now: NOW }).state, "in_review");
});

test("[lc98-x13 2] sent and offline is no_result; queued and open are not", () => {
  const sent = a({ entryId: "aaaaaa01", sentAt: NOW - 600_000 });
  assert.equal(workState({ assignment: sent, offline: true, now: NOW }).state, "no_result");
  assert.equal(workState({ assignment: a(), offline: true, now: NOW }).state, "open");
  assert.equal(workState({ assignment: a({ entryId: "aaaaaa01" }), sent: false, offline: true, now: NOW }).state, "queued");
});

test("[lc98-x13 7] no_editor is its own waiting reason, never a hold", () => {
  const r = workState({ assignment: a({ entryId: "aaaaaa01" }), sent: false, queueReason: "no_editor" as QueueReason, now: NOW });
  assert.equal(r.state, "queued");
  assert.equal(r.reason, "no_editor");
  assert.equal(blockerOf({ state: r }), "cannot_start");
});
