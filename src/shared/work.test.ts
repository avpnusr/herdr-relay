// lc98-w1b: work log types/parser/fold and chain/revision helpers (pure shared code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeQueueEvent, foldQueue, type Assign, type QueueEvent } from "./queue.ts";
import {
  WORK_ASSIGN_ID_RE, WORK_ID_RE, WORK_LINE_MAX, WORK_OP_RE, WORK_SHA_RE,
  chainsOf, encodeWorkEvent, foldWork, parseWorkLine, revisionDigestInput, revisionsOf,
  type WorkEvent, type WorkRevision,
} from "./work.ts";

const sha = (c: string): string => c.repeat(64).slice(0, 64);
const base = { ts: 1765950000000, op: "0123456789abcdef" };
const raw = (o: Record<string, unknown>): WorkEvent | undefined => parseWorkLine(JSON.stringify(o));

test("[lc98-w1b] work constants pin the mission id, op, sha and 32 KiB line cap", () => {
  assert.equal(WORK_LINE_MAX, 32 * 1024);
  assert.ok(WORK_ID_RE.test("m-1a2b3c4d") && !WORK_ID_RE.test("m-1A2B3C4D") && !WORK_ID_RE.test("m-1a2b"));
  assert.ok(WORK_OP_RE.test("0123456789abcdef") && !WORK_OP_RE.test("0123456789abcde"));
  assert.ok(WORK_SHA_RE.test("a".repeat(64)) && !WORK_SHA_RE.test("A".repeat(64)));
  assert.ok(WORK_ASSIGN_ID_RE.test("aaaaaa01"));
});

test("[lc98-w1b] work events round-trip: mission create/edit/state, request, brief, review, decision", () => {
  const events: WorkEvent[] = [
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "Ship it", objective: "Make the release", criteria: ["Tests pass", "Docs written"], ideas: ["aaaaaaaa"], labels: ["Old label"] },
    { t: "mission.create", ...base, id: "m-1a2b3c4e", title: "Minimal", objective: "Only the required fields" },
    { t: "mission.edit", ...base, id: "m-1a2b3c4d", rev: 1, title: "Ship it now", criteria: [], labels: [] },
    { t: "mission.state", ...base, id: "m-1a2b3c4d", to: "completed", criteria: ["Tests pass"] },
    { t: "mission.state", ...base, id: "m-1a2b3c4d", to: "archived" },
    { t: "request", ...base, hash: sha("a"), planned: ["aaaaaa01", "bbbbbb02"] },
    { t: "brief", ...base, a: "aaaaaa01", sha: sha("b") },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("c"), verdict: "approved" },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("c"), verdict: "changes", note: "Fix the tests" },
    { t: "decision", ...base, ask: "dddddd01", task: "t1", text: "Yes, do it" },
    { t: "decision", ...base, ask: "dddddd02", text: "Session answer" },
  ];
  for (const e of events) {
    const line = encodeWorkEvent(e);
    assert.ok(line.endsWith("\n") && line.slice(0, -1).split("\n").length === 1, "one line");
    assert.deepEqual(parseWorkLine(line), e, `round trip ${e.t}`);
  }
});

test("[lc98-w1b] work parser is strict: unknown types, extra keys, bad values refuse the whole line", () => {
  assert.equal(raw({ ...base, t: "nudge" }), undefined);
  assert.equal(raw({ ...base, t: "mission.state", id: "m-1a2b3c4d", to: "completed", extra: 1 }), undefined);
  assert.equal(raw({ ...base, t: "brief", a: "aaaaaa01", sha: sha("a"), junk: true }), undefined);
  const bad: Array<Record<string, unknown>> = [
    { t: "mission.create", ts: -1, op: base.op, id: "m-1a2b3c4d", title: "T", objective: "O" },
    { t: "mission.create", ts: base.ts, op: "XYZ", id: "m-1a2b3c4d", title: "T", objective: "O" },
    { t: "mission.create", ...base, id: "m-1a2b", title: "T", objective: "O" },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "", objective: "O" },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "a".repeat(81), objective: "O" },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "o".repeat(2001) },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", criteria: Array(11).fill("c") },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", criteria: ["c".repeat(201)] },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", criteria: "c" },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", ideas: Array(25).fill("aaaaaaaa") },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", ideas: ["XYZ"] },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", labels: Array(25).fill("Label") },
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "O", labels: ["a  b"] },
    { t: "mission.edit", ...base, id: "m-1a2b3c4d", rev: 1 },
    { t: "mission.edit", ...base, id: "m-1a2b3c4d", rev: 0, title: "T" },
    { t: "mission.edit", ...base, id: "m-1a2b3c4d", rev: 1, title: "" },
    { t: "mission.state", ...base, id: "m-1a2b3c4d", to: "done" },
    { t: "mission.state", ...base, id: "m-1a2b3c4d" },
    { t: "request", ...base, hash: "abc", planned: ["aaaaaa01"] },
    { t: "request", ...base, hash: sha("a"), planned: [] },
    { t: "request", ...base, hash: sha("a"), planned: ["XYZ"] },
    { t: "request", ...base, hash: sha("a"), planned: ["aaaaaa01", "aaaaaa01"] },
    { t: "brief", ...base, a: "XYZ", sha: sha("a") },
    { t: "brief", ...base, a: "aaaaaa01", sha: "a".repeat(63) },
    { t: "review", ...base, a: "aaaaaa01", rev: 0, digest: sha("a"), verdict: "approved" },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: "bad", verdict: "approved" },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("a"), verdict: "ok" },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("a"), verdict: "changes" },
    { t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("a"), verdict: "changes", note: "n".repeat(4001) },
    { t: "decision", ...base, ask: "XYZ", text: "yes" },
    { t: "decision", ...base, ask: "dddddd01", text: "" },
    { t: "decision", ...base, ask: "dddddd01", text: "x".repeat(201) },
    { t: "decision", ...base, ask: "dddddd01", task: "bad task", text: "yes" },
  ];
  for (const o of bad) assert.equal(raw(o), undefined, JSON.stringify(o).slice(0, 120));
  const line = JSON.stringify({ t: "mission.create", ...base, id: "m-1a2b3c4d", title: "T", objective: "o".repeat(WORK_LINE_MAX) });
  assert.ok(Buffer.byteLength(line) > WORK_LINE_MAX);
  assert.equal(parseWorkLine(line), undefined, "over 8 KiB is refused");
});

test("[lc98-w1b] work fold: missions, revisions, state, requests, briefs, reviews, decisions, skipped", () => {
  const es: WorkEvent[] = [
    { t: "mission.create", ...base, id: "m-1a2b3c4d", title: "Ship it", objective: "Make the release", criteria: ["Tests pass"] },
    { t: "mission.create", ...base, ts: base.ts + 1, op: "0123456789abcde1", id: "m-1a2b3c4d", title: "Duplicate", objective: "Ignored" },
    { t: "mission.edit", ...base, ts: base.ts + 2, op: "0123456789abcde2", id: "m-1a2b3c4d", rev: 1, title: "Ship it now", ideas: ["aaaaaaaa"], labels: ["Old label"] },
    { t: "mission.edit", ...base, ts: base.ts + 3, op: "0123456789abcde3", id: "m-1a2b3c4d", rev: 1, title: "Stale edit ignored" },
    { t: "mission.state", ...base, ts: base.ts + 4, op: "0123456789abcde4", id: "m-1a2b3c4d", to: "completed", criteria: ["Tests pass"] },
    { t: "request", ...base, ts: base.ts + 5, op: "0123456789abcde5", hash: sha("a"), planned: ["aaaaaa01"] },
    { t: "brief", ...base, ts: base.ts + 6, op: "0123456789abcde6", a: "aaaaaa01", sha: sha("b") },
    { t: "review", ...base, ts: base.ts + 7, op: "0123456789abcde7", a: "aaaaaa01", rev: 1, digest: sha("c"), verdict: "changes", note: "Fix it" },
    { t: "decision", ...base, ts: base.ts + 8, op: "0123456789abcde8", ask: "dddddd01", task: "t1", text: "Yes" },
  ];
  const clean = es.map(encodeWorkEvent).join("");
  const text = clean + "{\"t\":\"bad\"}\n" + encodeWorkEvent(es[0]!).trimEnd();
  const w = foldWork(text);
  assert.equal(w.skipped, 1, "only the bad terminated line is skipped");
  assert.equal(w.missions.length, 1);
  const m = w.missions[0]!;
  assert.equal(m.title, "Ship it now");
  assert.equal(m.objective, "Make the release");
  assert.deepEqual(m.criteria, ["Tests pass"]);
  assert.deepEqual(m.ideas, ["aaaaaaaa"]);
  assert.deepEqual(m.labels, ["Old label"]);
  assert.equal(m.rev, 2, "create rev 1; the stale edit ignored; only the matching edit bumps");
  assert.equal(m.state, "completed");
  assert.equal(m.createdAt, base.ts);
  assert.equal(w.requests.length, 1);
  assert.deepEqual(w.requests[0]!.planned, ["aaaaaa01"]);
  assert.equal(w.briefs[0]!.sha, sha("b"));
  assert.equal(w.reviews[0]!.verdict, "changes");
  assert.equal(w.reviews[0]!.note, "Fix it");
  assert.equal(w.decisions[0]!.text, "Yes");
  const reopen = foldWork(clean + encodeWorkEvent({ ...es[4]!, ts: base.ts + 9, op: "0123456789abcde9", to: "active" } as WorkEvent));
  assert.equal(reopen.missions[0]!.state, "active");
});

const assign = (over: Partial<Assign> = {}): Assign => ({
  id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task",
  title: "T", dependsOn: [], dir: "/p", ts: 1000, ...over,
});
const add = (over: Partial<Extract<QueueEvent, { t: "add" }>> = {}): QueueEvent => ({
  t: "add", id: "aaaaaa01", worker: "backend", brief: "/p/.herdr-team/briefs/t1.md", task: "t1", dir: "/p", by: "lead", ts: 1000, ...over,
});
const deliver = (over: Partial<Extract<QueueEvent, { t: "deliver" }>> = {}): Extract<QueueEvent, { t: "deliver" }> => ({
  t: "deliver", id: "cccccc01", task: "t1", worker: "backend", a: "aaaaaa01",
  files: [{ name: "report.md", sha: sha("a"), size: 1 }], by: "worker", dir: "/p", ts: 1500, ...over,
});
const foldQ = (...es: QueueEvent[]) => foldQueue(es.map(encodeQueueEvent).join(""));

test("[lc98-w1b] chainsOf groups an assignment plus every revises descendant under the root id", () => {
  const a = assign({ id: "aaaaaa01", task: "t1" });
  const b = assign({ id: "bbbbbb02", task: "t1-r1", revises: "aaaaaa01", ts: 1100 });
  const c = assign({ id: "cccccc03", task: "t1-r2", revises: "bbbbbb02", ts: 1200 });
  const other = assign({ id: "dddddd04", task: "t2" });
  const chains = chainsOf([a, b, other, c]);
  assert.equal(chains.length, 2);
  assert.equal(chains[0]!.root, "aaaaaa01");
  assert.deepEqual(chains[0]!.assignments.map((x) => x.id), ["aaaaaa01", "bbbbbb02", "cccccc03"]);
  assert.equal(chains[1]!.root, "dddddd04");
  const orphan = assign({ id: "eeeeee05", task: "t9", revises: "ffffffff" });
  assert.equal(chainsOf([orphan])[0]!.root, "ffffffff", "an unknown parent is still the root id");
  const cycle = chainsOf([assign({ id: "11111111", revises: "22222222" }), assign({ id: "22222222", revises: "11111111" })]);
  assert.equal(cycle.length, 1, "a revises cycle terminates");
});

test("[lc98-w1b] revisionsOf seals revisions at done, late files replace same names, done without files is zero files", () => {
  const open = foldQ({ t: "assign", id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: "/p", ts: 1000 }, { t: "sent", id: "aaaaaa01", ts: 1100 }, deliver());
  assert.deepEqual(revisionsOf(chainsOf(open.assigns)[0]!), [], "an open assignment has no sealed revision");

  const noFiles = foldQ({ t: "assign", id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: "/p", ts: 1000 }, { t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000, summary: "Done with words" });
  const r0 = revisionsOf(chainsOf(noFiles.assigns)[0]!);
  assert.equal(r0.length, 1);
  assert.equal(r0[0]!.rev, 1);
  assert.equal(r0[0]!.root, "aaaaaa01");
  assert.deepEqual(r0[0]!.files, []);
  assert.equal(r0[0]!.doneSummary, "Done with words");
  assert.equal(r0[0]!.at, 2000, "a done-sealed revision's at is doneAt");

  const late = foldQ(
    { t: "assign", id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: "/p", ts: 1000 },
    deliver({ ts: 1500, files: [{ name: "report.md", sha: sha("a"), size: 1 }, { name: "shot.png", sha: sha("b"), size: 2 }] }),
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000, summary: "First" },
    deliver({ id: "cccccc02", ts: 2500, files: [{ name: "report.md", sha: sha("c"), size: 3 }, { name: "diff.patch", sha: sha("d"), size: 4 }] }),
  );
  const r = revisionsOf(chainsOf(late.assigns)[0]!);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0]!.files, [{ name: "report.md", sha: sha("a"), size: 1 }, { name: "shot.png", sha: sha("b"), size: 2 }]);
  assert.equal(r[0]!.doneSummary, "First");
  assert.equal(r[0]!.at, 2000);
  assert.equal(r[1]!.rev, 2);
  assert.equal(r[1]!.at, 2500, "a late hand-in revision's at is the delivery ts");
  assert.deepEqual(r[1]!.files, [
    { name: "report.md", sha: sha("c"), size: 3 },
    { name: "shot.png", sha: sha("b"), size: 2 },
    { name: "diff.patch", sha: sha("d"), size: 4 },
  ]);

  const chain = foldQ(
    { t: "assign", id: "aaaaaa01", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: "/p", ts: 1000 },
    deliver({ ts: 1500, files: [{ name: "report.md", sha: sha("a"), size: 1 }] }),
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000, summary: "First" },
    { t: "assign", id: "bbbbbb02", task: "t1-r1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Revise", revises: "aaaaaa01", dir: "/p", ts: 2100 },
    deliver({ id: "cccccc02", a: "bbbbbb02", ts: 2500, files: [{ name: "report.md", sha: sha("e"), size: 5 }, { name: "new.md", sha: sha("f"), size: 6 }] }),
    { t: "done", task: "t1-r1", worker: "backend", by: "worker", ts: 3000, summary: "Second" },
  );
  const rr = revisionsOf(chainsOf(chain.assigns)[0]!);
  assert.equal(rr.length, 2);
  assert.equal(rr[1]!.rev, 2);
  assert.equal(rr[1]!.at, 3000);
  assert.equal(rr[1]!.doneSummary, "Second");
  assert.deepEqual(rr[1]!.files, [
    { name: "report.md", sha: sha("e"), size: 5 },
    { name: "new.md", sha: sha("f"), size: 6 },
  ]);
});

test("[lc98-w1b] revisionDigestInput is the canonical JSON array [root, rev, sorted [name, sha] pairs, done summary]", () => {
  const r: WorkRevision = {
    root: "aaaaaa01", rev: 2, assignmentId: "aaaaaa01", doneSummary: "Ready", at: 3000,
    files: [
      { name: "z.txt", sha: sha("b"), size: 2 },
      { name: "a.md", sha: sha("a"), size: 1 },
      { name: "a.md", sha: sha("0"), size: 0 },
    ],
  };
  assert.equal(
    revisionDigestInput(r),
    '["aaaaaa01",2,[["a.md","' + sha("0") + '"],["a.md","' + sha("a") + '"],["z.txt","' + sha("b") + '"]],"Ready"]',
    "pairs are sorted by name then sha; the summary is the fourth element",
  );
  assert.equal(
    revisionDigestInput({ ...r, rev: 1, files: [], doneSummary: "" }),
    '["aaaaaa01",1,[],""]',
    "a zero-file revision has an empty pair array",
  );
});

test("[lc98-x1] 9: 32 KiB cap round-trips a maximal note and a maximal mission in 3-byte characters", () => {
  const cjk = "\u4e2d";
  const note = cjk.repeat(4000);
  const review: WorkEvent = {
    t: "review", ...base, a: "aaaaaa01", rev: 1, digest: sha("a"), verdict: "changes", note,
  };
  const rline = encodeWorkEvent(review);
  assert.ok(Buffer.byteLength(rline) > 8 * 1024 && Buffer.byteLength(rline) <= WORK_LINE_MAX, "over the old 8 KiB cap and under 32 KiB");
  assert.deepEqual(parseWorkLine(rline), review, "a maximal 3-byte note round-trips");
  const mission: WorkEvent = {
    t: "mission.create", ...base, id: "m-1a2b3c4d",
    title: cjk.repeat(80), objective: cjk.repeat(2000), criteria: Array.from({ length: 10 }, () => cjk.repeat(200)),
    labels: Array.from({ length: 24 }, (_, i) => `${cjk.repeat(56)}${String(i).padStart(4, "0")}`),
  };
  const mline = encodeWorkEvent(mission);
  assert.ok(Buffer.byteLength(mline) > 8 * 1024 && Buffer.byteLength(mline) <= WORK_LINE_MAX, "a full mission in 3-byte characters fits 32 KiB");
  assert.deepEqual(parseWorkLine(mline), mission, "a full 3-byte mission round-trips");
  const tooBig = JSON.stringify({ ...mission, title: "T", objective: "\u4e2d".repeat(WORK_LINE_MAX) });
  assert.ok(Buffer.byteLength(tooBig) > WORK_LINE_MAX);
  assert.equal(parseWorkLine(tooBig), undefined, "over 32 KiB is still refused");
});


test("[lc109] the closed work event encodes and parses; the fold ignores it without skipping", () => {
  const ev: WorkEvent = { t: "closed", ts: 500, op: "0123456789abcdef", a: "abcdef12" };
  const line = encodeWorkEvent(ev);
  assert.deepEqual(parseWorkLine(line), ev);
  const f = foldWork(line);
  assert.equal(f.skipped, 0);
  assert.equal(f.decisions.length, 0);
});
