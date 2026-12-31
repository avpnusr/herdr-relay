// lc98-w6: the Activity journal - queue and work log LINES in, events out; filters; one page.
import { journalOf, journalPage, filterJournal, type JournalEntry } from "./journal.ts";
import { encodeQueueEvent, type QueueEvent } from "./queue.ts";
import { encodeWorkEvent, type WorkEvent } from "./work.ts";
import { parseWorkServerMsg, WORK_ANSWER_MAX_BYTES, type WorkJournalEvent } from "./workproto.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const DIR = "/srv/shop";
const OP = "0123456789abcdef";
const names: Record<string, string> = { owner: "You", lead: "Milo", backend: "Kit", frontend: "Ada", reviewer: "Remy" };
const nameOf = (k: string): string | undefined => names[k];
const q = (...e: QueueEvent[]): string => e.map(encodeQueueEvent).join("");
const w = (...e: WorkEvent[]): string => e.map(encodeWorkEvent).join("");
const assign = (id: string, task: string, worker: string, ts: number, more: Record<string, unknown> = {}): QueueEvent =>
  ({ t: "assign", id, task, worker, from: "lead", by: "lead", kind: "task", title: `Title ${task}`, dir: DIR, ts, ...more }) as QueueEvent;
const add = (id: string, task: string, worker: string, ts: number, more: Record<string, unknown> = {}): QueueEvent =>
  ({ t: "add", id, worker, brief: `${DIR}/.herdr-team/briefs/${task}.md`, task, dir: DIR, by: "lead", ts, ...more }) as QueueEvent;
const done = (task: string, worker: string, ts: number, more: Record<string, unknown> = {}): QueueEvent =>
  ({ t: "done", task, worker, by: "worker", ts, ...more }) as QueueEvent;
const progress = (task: string, worker: string, ts: number): QueueEvent => ({ t: "progress", task, worker, label: "step", ts });

/** journalOf + the check every caller relies on: the page is a valid work.journal answer. */
function read(queue: string[], work = ""): { entries: JournalEntry[]; skipped: number } {
  const r = journalOf({ queue, work, nameOf });
  const events = r.entries.map((e) => e.event);
  const parsed = parseWorkServerMsg(JSON.stringify({ t: "work.journal", session: "shop", events }));
  assert.ok(parsed && parsed.t === "work.journal", "answer parses");
  assert.deepEqual(parsed.events, events, "nothing lost or changed by the parser");
  return r;
}
const events = (queue: string[], work = ""): WorkJournalEvent[] => read(queue, work).entries.map((e) => e.event).reverse(); // oldest first

const A = "aaaaaaaa", B = "bbbbbbbb", C = "cccccccc", D = "dddddddd";

test("journal: assigned, started (first progress only), completed; newest first; names resolved", () => {
  const log = q(
    add(A, "t1", "backend", 10, { title: "Order API", owner: true }),
    { t: "sent", id: A, ts: 20 },
    progress("t1", "backend", 30),
    progress("t1", "backend", 40),
    done("t1", "backend", 50, { summary: "Six routes" }),
  );
  const work = w({ t: "request", ts: 9, op: OP, hash: "0".repeat(64), planned: [A] });
  assert.deepEqual(read([log], work).entries.map((e) => e.event), [
    { ts: 50, kind: "completed", actor: "Kit", assignment: A, text: "Six routes" },
    { ts: 30, kind: "started", actor: "Kit", assignment: A, text: "Order API" },
    { ts: 10, kind: "assigned", actor: "You", to: "Kit", assignment: A, sentAt: 20, text: "Order API" },
  ]);
  const [first] = read([log], work).entries;
  assert.deepEqual({ by: first!.by, title: first!.title, task: first!.task }, { by: "backend", title: "Order API", task: "t1" });
});

test("journal: a delivered task with no progress is not 'started'", () => {
  assert.deepEqual(events([q(add(A, "t1", "backend", 10, { title: "T" }), { t: "sent", id: A, ts: 20 })]).map((e) => e.kind), ["assigned"]);
});

test("journal: an unknown name stays the role key; a hostile name or text is cleaned, not dropped", () => {
  const log = q(assign(A, "t1", "tests", 10));
  assert.equal(events([log])[0]!.to, "tests");
  const r = journalOf({ queue: [log], work: "", nameOf: (k) => (k === "lead" ? "Mi‮lo\n<b>" : "x".repeat(200)) });
  assert.deepEqual([r.entries[0]!.event.actor, r.entries[0]!.event.to], ["Milo <b>", "x".repeat(64)]);
  assert.equal(journalOf({ queue: [log], work: "", nameOf: () => "‮" }).entries[0]!.event.to, "tests", "nothing left of the name");
});

test("journal: an assignment recorded twice is assigned once; titleless briefs use the task name", () => {
  const log = q(
    add(A, "t1", "backend", 10, { title: "Order API" }),
    assign(B, "t1", "backend", 11),
    add(C, "t2", "frontend", 12),
    { t: "sent", id: C, ts: 13 },
    done("t2", "frontend", 14),
  );
  assert.deepEqual(events([log]), [
    { ts: 10, kind: "assigned", actor: "Milo", to: "Kit", assignment: A, text: "Order API" },
    { ts: 12, kind: "assigned", actor: "Milo", to: "Ada", text: "t2" },
    { ts: 14, kind: "completed", actor: "Ada" },
  ]);
  assert.equal(read([log]).entries[0]!.title, "t2");
});

test("journal: replayed lines (archive segment and live log) appear once", () => {
  const lines: QueueEvent[] = [
    add(A, "t1", "backend", 10, { title: "T" }),
    { t: "sent", id: A, ts: 20 },
    { t: "unsent", id: A },
    { t: "sent", id: A, ts: 30 },
    { t: "ask", id: B, text: "Which one?", dir: DIR, ts: 35 },
    progress("t1", "backend", 40),
    done("t1", "backend", 50),
    add(C, "t1", "backend", 60, { title: "Again" }),
  ];
  const once = events([q(...lines)]);
  assert.deepEqual(events([q(...lines.slice(0, 6)), q(...lines)]), once);
  assert.equal(once.filter((e) => e.kind === "completed").length, 1);
});

test("journal: bad lines are counted, an unterminated last line is neither read nor counted, nothing throws", () => {
  const good = q(assign(A, "t1", "backend", 10));
  const r = read([`nonsense\n{"t":"zzz"}\n${good}{"t":"ass`], "nope\n[1]\n");
  assert.equal(r.skipped, 4);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(journalOf({ queue: [], work: "", nameOf }), { entries: [], skipped: 0 });
});

test("journal: files handed in, then done", () => {
  const files = [{ name: "report.md", sha: "1".repeat(64), size: 3 }, { name: "shot.png", sha: "2".repeat(64), size: 4 }];
  const log = q(assign(A, "t1", "backend", 10), { t: "deliver", id: D, task: "t1", worker: "backend", a: A, files, by: "lead", dir: DIR, ts: 20 }, done("t1", "backend", 20));
  assert.deepEqual(events([log]).slice(1), [
    { ts: 20, kind: "handed_in", actor: "Kit", assignment: A, text: "report.md, shot.png" },
    { ts: 20, kind: "completed", actor: "Kit", assignment: A },
  ]);
});

test("[lc98-x11 7] at the same time the journal keeps the later line first", () => {
  const files = [{ name: "report.md", sha: "1".repeat(64), size: 3 }];
  for (const order of ["deliver-first", "done-first"] as const) {
    const log = order === "deliver-first"
      ? q(assign(A, "t1", "backend", 10), { t: "deliver", id: D, task: "t1", worker: "backend", a: A, files, by: "lead", dir: DIR, ts: 20 }, done("t1", "backend", 20))
      : q(assign(A, "t1", "backend", 10), done("t1", "backend", 20), { t: "deliver", id: D, task: "t1", worker: "backend", a: A, files, by: "lead", dir: DIR, ts: 20 });
    assert.deepEqual(read([log]).entries.map((e) => e.event.kind), order === "deliver-first" ? ["completed", "handed_in", "assigned"] : ["handed_in", "completed", "assigned"], order);
  }
});

test("journal: a review's done is a verdict, not a completion; the owner's review comes from the work log", () => {
  const log = q(
    assign(A, "t1", "backend", 10),
    done("t1", "backend", 20),
    assign(B, "t1-rev1", "reviewer", 30, { kind: "review", title: "Review T" }),
    done("t1-rev1", "reviewer", 40, { verdict: "changes", summary: "Two bugs" }),
  );
  const work = w(
    { t: "review", ts: 50, op: OP, a: A, rev: 1, digest: "3".repeat(64), verdict: "changes", note: "Add a test" },
    { t: "review", ts: 60, op: "1123456789abcdef", a: A, rev: 2, digest: "3".repeat(64), verdict: "approved" },
  );
  assert.deepEqual(events([log], work).slice(3), [
    { ts: 40, kind: "verdict", actor: "Remy", assignment: B, text: "Changes requested: Two bugs" },
    { ts: 50, kind: "owner_review", actor: "You", to: "Kit", assignment: A, text: "Changes requested: Add a test" },
    { ts: 60, kind: "owner_review", actor: "You", to: "Kit", assignment: A, text: "Approved" },
  ]);
});

test("journal: a note longer than the wire allows is clipped, never split inside a character", () => {
  const work = w({ t: "review", ts: 1, op: OP, a: A, rev: 1, digest: "3".repeat(64), verdict: "changes", note: "😀".repeat(2000) });
  const text = events([], work)[0]!.text!;
  assert.ok(text.length <= 4000 && text.length > 3990);
  assert.ok(!/[\ud800-\udbff]$/.test(text));
});

test("journal: asked from ask lines, decided from the work log; a cleared ask without a decision stays unanswered", () => {
  const log = q(
    assign(A, "obj", "lead", 5),
    { t: "ask", id: B, text: "Which payment?", task: "obj", dir: DIR, ts: 10 },
    { t: "ask", id: C, text: "Ship today?", dir: DIR, ts: 11 },
    { t: "askclear", task: "obj", ts: 20 },
  );
  const work = w({ t: "decision", ts: 30, op: OP, ask: B, text: "Card only" });
  assert.deepEqual(events([log], work).slice(1), [
    { ts: 10, kind: "asked", actor: "Milo", to: "You", assignment: A, text: "Which payment?" },
    { ts: 11, kind: "asked", actor: "Milo", to: "You", text: "Ship today?" },
    { ts: 30, kind: "decided", actor: "You", to: "Milo", assignment: A, text: "Card only" },
  ]);
});

test("journal: cancelled - dropped before sent, final cancel, cancel then done; not a move, not a stop in flight, not after done", () => {
  const log = q(
    add(A, "dropped", "backend", 1, { title: "a" }),
    { t: "drop", id: A, ts: 2 },
    add(B, "moved", "backend", 3, { title: "b" }),
    add(C, "moved", "frontend", 4, { title: "b", replaces: B }),
    { t: "drop", id: B, ts: 5 },
    assign(D, "final", "backend", 6),
    { t: "cancel", id: D, ts: 7, final: true },
    { t: "cancel", id: D, ts: 8, final: true },
    assign("eeeeeeee", "stopped", "backend", 9),
    { t: "cancel", id: "eeeeeeee", ts: 10 },
    done("stopped", "backend", 11, { summary: "left as is" }),
    assign("ffffffff", "stopping", "backend", 12),
    { t: "cancel", id: "ffffffff", ts: 13 },
    assign("abababab", "finished", "backend", 14),
    done("finished", "backend", 15),
    { t: "cancel", id: "abababab", ts: 16, final: true },
    add("cdcdcdcd", "plain", "backend", 17),
    { t: "drop", id: "cdcdcdcd", ts: 18 },
  );
  assert.deepEqual(events([log]).filter((e) => e.kind === "cancelled" || e.kind === "completed").map((e) => [e.ts, e.kind, e.assignment, e.text]), [
    [2, "cancelled", A, "a"],
    [7, "cancelled", D, "Title final"],
    [11, "cancelled", "eeeeeeee", "Title stopped"],
    [15, "completed", "abababab", undefined],
    [18, "cancelled", undefined, "plain"],
  ]);
});

test("journal: missions - created, completed, and the mission of each event (id, or a label a mission adopted)", () => {
  const log = q(
    assign(A, "t1", "backend", 10, { mission: "m-0000000a" }),
    assign(B, "t2", "backend", 11, { mission: "Launch" }),
    assign(C, "t3", "backend", 12, { mission: "Old label" }),
    assign(D, "t4", "backend", 13, { mission: "m-0000000a" }),
    { t: "amend", id: D, ts: 14, mission: "" },
    { t: "amend", id: A, ts: 15, title: "Renamed" },
  );
  const work = w(
    { t: "mission.create", ts: 1, op: OP, id: "m-0000000a", title: "Checkout", objective: "Ship it", labels: ["Launch"] },
    { t: "mission.state", ts: 20, op: "1123456789abcdef", id: "m-0000000a", to: "completed" },
    { t: "mission.state", ts: 21, op: "2123456789abcdef", id: "m-0000000a", to: "active" },
  );
  assert.deepEqual(events([log], work).map((e) => [e.ts, e.kind, e.mission, e.text]), [
    [1, "mission_created", "m-0000000a", "Checkout"],
    [10, "assigned", "m-0000000a", "Renamed"],
    [11, "assigned", "m-0000000a", "Title t2"],
    [12, "assigned", undefined, "Title t3"],
    [13, "assigned", undefined, "Title t4"],
    [20, "mission_completed", "m-0000000a", "Checkout"],
  ]);
});

test("journal: a handoff only with proof - a recorded sender that is not the lead", () => {
  const log = q(
    assign(A, "t1", "frontend", 10, { from: "backend" }),
    assign(B, "t2", "frontend", 11),
    add(C, "t3", "frontend", 12, { title: "o", owner: true }),
    assign(D, "t4", "frontend", 13, { from: "frontend", by: "worker" }),
    assign("eeeeeeee", "t5", "frontend", 14, { dependsOn: ["t1"] }),
  );
  const handoffs = filterJournal(read([log]).entries, { category: "handoffs" });
  assert.deepEqual(handoffs.map((e) => [e.event.actor, e.event.to, e.event.assignment]), [["Kit", "Ada", A]]);
});

test("journal filters: range, before, mission, assignment, member, kind, category, q", () => {
  const log = q(
    assign(A, "t1", "backend", 10, { mission: "m-0000000a" }),
    assign(B, "t2", "frontend", 20, { title: "Checkout form" }),
    done("t2", "frontend", 30, { summary: "Six states" }),
    { t: "ask", id: C, text: "Ship today?", dir: DIR, ts: 40 },
  );
  const all = read([log]).entries;
  const ts = (f: Parameters<typeof filterJournal>[1]) => filterJournal(all, f).map((e) => e.event.ts);
  assert.deepEqual(ts({}), [40, 30, 20, 10]);
  assert.deepEqual(ts({ from: 20, to: 30 }), [30, 20]);
  assert.deepEqual(ts({ before: 30 }), [20, 10]);
  assert.deepEqual(ts({ mission: "m-0000000a" }), [10]);
  assert.deepEqual(ts({ assignment: B }), [30, 20]);
  assert.deepEqual(ts({ member: "frontend" }), [30, 20]);
  assert.deepEqual(ts({ member: "lead" }), [40, 20, 10]);
  assert.deepEqual(ts({ kind: "asked" }), [40]);
  assert.deepEqual(ts({ category: "results" }), [30]);
  assert.deepEqual(ts({ category: "decisions" }), [40]);
  assert.deepEqual(ts({ category: "all" }), [40, 30, 20, 10]);
  assert.deepEqual(ts({ q: "checkout" }), [30, 20], "title, also on the event that shows the summary");
  assert.deepEqual(ts({ q: "SIX STATES" }), [30]);
  assert.deepEqual(ts({ q: "ada" }), [30, 20]);
  assert.deepEqual(ts({ q: "backend" }), [], "keys are not shown text");
});

test("journalPage: at most 400 events and 512 KiB, never cutting inside one millisecond", () => {
  const many = Array.from({ length: 402 }, (_, i) => assign((0x10000000 + i).toString(16), `t${i}`, "backend", 1000 - Math.min(i, 399)));
  const all = journalOf({ queue: [q(...many)], work: "", nameOf }).entries;
  const p = journalPage(all);
  assert.equal(p.more, true);
  assert.equal(p.events.length, 399, "the three events of the same millisecond go to the next page");
  assert.deepEqual(journalPage(all.slice(0, 5)), {
    events: all.slice(0, 5).map((e) => ({ ...e.event, ...(e.title !== undefined ? { title: e.title } : {}) })),
  });
  assert.equal(journalPage(all.slice(0, 5)).events[0]!.title, "Title t0", "journalPage carries the queue title");
  assert.equal(journalPage(journalOf({ queue: [q(add(A, "t1", "backend", 10, { title: "Order API", owner: true }))], work: "", nameOf }).entries).events[0]!.title, "Order API");
  const work = w(...Array.from({ length: 200 }, (_, i): WorkEvent => ({ t: "review", ts: i, op: i.toString(16).padStart(16, "0"), a: A, rev: 1, digest: "3".repeat(64), verdict: "changes", note: "€".repeat(4000) })));
  const big = journalPage(journalOf({ queue: [], work, nameOf }).entries);
  assert.equal(big.more, true);
  const raw = JSON.stringify({ t: "work.journal", session: "s".repeat(64), events: big.events, more: true });
  assert.ok(Buffer.byteLength(raw) <= WORK_ANSWER_MAX_BYTES && big.events.length > 30);
});

test("journal: a titleless brief dropped after it was sent is not cancelled - the worker may have it", () => {
  const log = q(add(A, "plain", "backend", 1), { t: "sent", id: A, ts: 2 }, { t: "drop", id: A, ts: 3 });
  assert.deepEqual(events([log]).map((e) => e.kind), ["assigned"]);
});

test("journal: every failed send counts - a brief unsent twice and then dropped was never sent", () => {
  const log = q(add(A, "t1", "backend", 1, { title: "a" }), { t: "sent", id: A, ts: 2 }, { t: "unsent", id: A }, { t: "sent", id: A, ts: 3 }, { t: "unsent", id: A }, { t: "drop", id: A, ts: 4 });
  assert.deepEqual(events([log]).map((e) => e.kind), ["assigned", "cancelled"]);
  assert.deepEqual(events([log, log]).map((e) => e.kind), ["assigned", "cancelled"], "and replayed");
});

test("journal: a verdict on an ordinary task is a completion", () => {
  assert.deepEqual(events([q(assign(A, "t1", "backend", 1), done("t1", "backend", 2, { verdict: "approved" }))]).map((e) => e.kind), ["assigned", "completed"]);
});

test("journal: a question about an objective belongs to the lead's assignment, not to a part with the same task", () => {
  const log = q(assign(A, "obj", "lead", 1), assign(B, "obj", "backend", 2), { t: "ask", id: C, text: "Why?", task: "obj", dir: DIR, ts: 3 });
  assert.equal(events([log])[2]!.assignment, A);
});

// ---------- lc98-x3 (Remy 10, 11) ----------

test("journal: a cancelled brief that is assigned again keeps its cancellation; a move still cancels nothing", () => {
  const log = q(
    add(A, "t1", "backend", 10, { title: "T" }),
    { t: "drop", id: A, ts: 11 },
    add(B, "t1-again", "backend", 12, { title: "Again", replaces: A }),
    add(C, "t2", "backend", 13, { title: "Move me" }),
    add(D, "t2", "frontend", 14, { title: "Move me", replaces: C }),
    { t: "drop", id: C, ts: 14 },
  );
  assert.deepEqual(events([log]).filter((e) => e.kind === "cancelled").map((e) => [e.ts, e.assignment]), [[11, A]]);
});

test("journal: 'the owner gave you' needs the owner's request in the work log, not just the flag in the queue line", () => {
  const log = q(
    add(A, "w1", "backend", 10, { title: "Proven", owner: true }),
    add(B, "w2", "backend", 11, { title: "Claimed", owner: true }),
  );
  const work = w({ t: "request", ts: 9, op: OP, hash: "0".repeat(64), planned: [A] });
  assert.deepEqual(events([log], work).map((e) => [e.assignment, e.actor]), [[A, "You"], [B, "Milo"]]);
});

// ---------------------------------------------------------------- lc98-x4: r7-3, T9, r8 server fields

test("[lc98-x4 r7-3/T9] a late deliver is skipped; a normal deliver stays; an automatic review is not 'You'", () => {
  const log = q(
    assign(A, "t1", "backend", 10, { mission: "m-0000000a" }),
    done("t1", "backend", 20, { summary: "done" }),
    { t: "deliver", id: B, task: "t1", worker: "backend", a: A, files: [{ name: "old.md", sha: "a".repeat(64), size: 3 }], by: "worker", dir: DIR, ts: 30, late: true },
    { t: "deliver", id: C, task: "t1", worker: "backend", a: A, files: [{ name: "new.md", sha: "b".repeat(64), size: 3 }], by: "worker", dir: DIR, ts: 40 },
    add(D, "t1-rev1", "reviewer", 50, { kind: "review", owner: true, parent: "t1", title: "Review t1" }),
    { t: "sent", id: D, ts: 60 },
  );
  const work = w({ t: "request", ts: 5, op: OP, hash: "0".repeat(64), planned: [A, D] });
  const list = events([log], work);
  const delivered = list.filter((e) => e.kind === "handed_in").map((e) => e.text);
  assert.deepEqual(delivered, ["new.md"], "late deliver is not shown as a hand-in");
  const review = list.find((e) => e.kind === "assigned" && e.assignment === D)!;
  assert.equal(review.actor, "Milo", "an automatic review (kind review + owner flag) is not shown as You");
  assert.equal(review.sentAt, 60);
});

test("[lc98-x4 r8] journal events carry missionLabel for a legacy label with no mission record, replaces on a moved assigned event, and sentAt", () => {
  const log = q(
    assign(A, "t1", "backend", 10, { mission: "m-0000000a" }),
    assign(B, "t2", "backend", 11, { mission: "Launch" }),
    assign(C, "t3", "backend", 12, { mission: "Old label" }),
    add(D, "t4", "frontend", 13, { title: "Moved", mission: "m-0000000a", replaces: A }),
    { t: "sent", id: D, ts: 14 },
  );
  const work = w({ t: "mission.create", ts: 1, op: OP, id: "m-0000000a", title: "Checkout", objective: "Ship it", labels: ["Launch"] });
  const list = events([log], work);
  const ev = (id: string) => list.find((e) => e.kind === "assigned" && e.assignment === id)!;
  assert.equal(ev(A).mission, "m-0000000a");
  assert.equal(ev(A).missionLabel, undefined);
  assert.equal(ev(B).mission, "m-0000000a", "an adopted label resolves to the mission id");
  assert.equal(ev(B).missionLabel, undefined);
  assert.equal(ev(C).mission, undefined);
  assert.equal(ev(C).missionLabel, "Old label", "an unmatched legacy label stays visible");
  assert.equal(ev(D).replaces, A);
  assert.equal(ev(D).sentAt, 14);
});


test("[lc109] an owner close names You, never the lead/role completed line", () => {
  const log = q(
    assign(A, "t1", "backend", 10),
    { t: "sent", id: A, ts: 20 },
    { t: "done", task: "t1", worker: "backend", by: "lead", ts: 30 },
  );
  const work = w({ t: "closed", ts: 30, op: OP, a: A });
  const e = events([log], work);
  assert.deepEqual(e.filter((x) => x.kind === "completed"), []);
  const closed = e.filter((x) => x.kind === "closed");
  assert.equal(closed.length, 1);
  assert.deepEqual(closed[0], { ts: 30, kind: "closed", actor: "You", to: "Kit", assignment: A });
  // the results filter includes a close; member filter by the role and by owner works
  const r = read([log], work);
  const row = r.entries.find((x) => x.event.kind === "closed")!;
  assert.equal(row.title, "Title t1");
  assert.equal(row.by, "owner");
  assert.equal(row.to, "backend");
  assert.equal(filterJournal(r.entries, { category: "results" }).filter((x) => x.event.kind === "closed").length, 1);
  assert.equal(filterJournal(r.entries, { member: "backend" }).some((x) => x.event.kind === "closed"), true);
});


test("[lc109] a lead done line without the closed event still names the role (write failed fallback)", () => {
  const log = q(
    assign(A, "t1", "backend", 10),
    { t: "sent", id: A, ts: 20 },
    { t: "done", task: "t1", worker: "backend", by: "lead", ts: 30 },
  );
  assert.deepEqual(events([log]), [
    { ts: 10, kind: "assigned", actor: "Milo", to: "Kit", assignment: A, text: "Title t1" },
    { ts: 30, kind: "completed", actor: "Kit", assignment: A },
  ]);
});


test("[lc109 r2 2] a closed event only counts at the assignment's own done time, not for a later lead done", () => {
  // worker done at 29 with its summary; a later done by lead and closed event at 30 for the same assignment
  const log = q(
    assign(A, "t1", "backend", 10),
    { t: "sent", id: A, ts: 20 },
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 29, summary: "Worker result" },
    { t: "done", task: "t1", worker: "backend", by: "lead", ts: 30 }, // [lc109 fix 7] the owner's close line, too late
  );
  const work = w({ t: "closed", ts: 30, op: OP, a: A });
  const e = events([log], work);
  const comp = e.filter((x) => x.kind === "completed");
  assert.deepEqual(comp, [{ ts: 29, kind: "completed", actor: "Kit", assignment: A, text: "Worker result" }]);
  assert.equal(e.filter((x) => x.kind === "closed").length, 0, "mismatched close time is ignored");
});

test("[lc109 r2 2] same task name with two workers: the close matches only its own assignment and time", () => {
  const log = q(
    assign(A, "t1", "backend", 10),
    { t: "sent", id: A, ts: 20 },
    assign(B, "t1", "frontend", 11),
    { t: "sent", id: B, ts: 21 },
    { t: "done", task: "t1", worker: "backend", by: "lead", ts: 30 },
    { t: "done", task: "t1", worker: "frontend", by: "lead", ts: 30 },
  );
  const work = w({ t: "closed", ts: 30, op: OP, a: A });
  const e = events([log], work);
  const closed = e.filter((x) => x.kind === "closed");
  assert.deepEqual(closed, [{ ts: 30, kind: "closed", actor: "You", to: "Kit", assignment: A }]);
  const comp = e.filter((x) => x.kind === "completed");
  assert.deepEqual(comp, [{ ts: 30, kind: "completed", actor: "Ada", assignment: B }], "the other worker's done line stays a completed line");
});

test("[lc109 fix 7] an unmatched lead done line stays when no close of that worker and task has its time", () => {
  const log = q(
    assign(A, "t1", "backend", 10),
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 29 },
    { t: "done", task: "t1", worker: "backend", by: "lead", ts: 31 }, // another time
    { t: "done", task: "t2", worker: "backend", by: "lead", ts: 30 }, // another task
    { t: "done", task: "t1", worker: "frontend", by: "lead", ts: 30 }, // another worker
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 30 }, // not the lead's line
  );
  const work = w({ t: "closed", ts: 30, op: OP, a: A });
  assert.deepEqual(events([log], work).filter((x) => x.kind === "completed").map((x) => x.ts).sort(), [29, 30, 30, 30, 31]);
});

test("[af1] progress belongs to the newest matching assignment of its worker and task", () => {
  // clocks out of order: both were running at ts 7, the later line is the newer assignment
  const r = read([q(
    assign("000000a1", "t", "backend", 5), done("t", "backend", 10),
    assign("000000a2", "t", "backend", 6), progress("t", "backend", 7),
  )]);
  assert.equal(r.entries.find((e) => e.event.kind === "started")!.event.assignment, "000000a2");
});

test("[af1] the journal of a long history costs per line, not per line times assignments", () => {
  let log = "";
  for (let i = 0; i < 20_000; i++) {
    const id = (i + 1).toString(16).padStart(8, "0"), task = `h${i}`;
    log += encodeQueueEvent({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "One", dir: "/p", ts: i * 10 });
    log += encodeQueueEvent({ t: "progress", task, worker: "backend", label: "half way", ts: i * 10 + 1 });
    log += encodeQueueEvent({ t: "done", task, worker: "backend", by: "worker", ts: i * 10 + 2 });
  }
  const from = performance.now();
  const { entries } = journalOf({ queue: [log], work: "", nameOf: (k) => k });
  assert.equal(entries.length, 60_000);
  assert.ok(performance.now() - from < 5000, `took ${Math.round(performance.now() - from)} ms`);
});

// ---------- w114e39fb-b4: "From <label>" for outside work (A16); b4f actor only on the unproven outside entry ----------

const REQ = "req_0123456789abcdefABCDEF";

test("[w114e39fb-b4f] journal shows the unproven outside entry as From <label>, falls back to the request id; parts keep the lead", () => {
  const log = q(
    add(A, "w12345678", "lead", 10, { title: "Outside task", owner: true, ext: REQ }),
    add(B, "w12345678-backend", "backend", 11, { title: "A part", parent: "w12345678" }),
  );
  const nameOf = (k: string): string | undefined => ({ owner: "You", lead: "Milo", backend: "Kit", [REQ]: "My assistant" })[k];
  const got = journalOf({ queue: [log], work: "", nameOf }).entries.reverse();
  const assigned = got.filter((e) => e.event.kind === "assigned");
  assert.equal(assigned.length, 2);
  assert.equal(assigned[0]!.event.actor, "From My assistant");
  assert.equal(assigned[0]!.event.to, "Milo");
  assert.equal(assigned[0]!.by, REQ);
  assert.equal("handoff" in assigned[0]!, false, "not a team handoff");
  assert.equal(assigned[1]!.event.actor, "Milo", "a part is assigned by the lead, not the assistant");
  assert.equal(assigned[1]!.by, "lead");
  assert.equal(assigned[1]!.event.to, "Kit");
  assert.equal("handoff" in assigned[1]!, false);
  // no label available: the checked request id is shown, never the lead
  const fallback = journalOf({ queue: [log], work: "", nameOf: () => undefined }).entries.find((e) => e.event.kind === "assigned" && e.event.assignment === A)!;
  assert.equal(fallback.event.actor, `From ${REQ}`);
  assert.notEqual(fallback.event.actor, "Milo");
  // an owner-proven rework of outside work keeps its real actor (the owner) and proof
  const work = w({ t: "request", ts: 9, op: OP, hash: "0".repeat(64), planned: [C] });
  const rework = q(add(C, "w12345678-r1", "lead", 20, { title: "Rework", owner: true, ext: REQ }));
  const r = journalOf({ queue: [rework], work, nameOf: (k) => ({ owner: "You", [REQ]: "My assistant" })[k] }).entries.find((e) => e.event.kind === "assigned")!;
  assert.equal(r.event.actor, "You");
  assert.equal(r.by, "owner");
  assert.equal("handoff" in r, false);
});

test("[w114e39fb-b4f] journal keeps member handoffs under an outside parent", () => {
  const log = q(
    add(A, "w12345678", "lead", 10, { title: "Outside task", owner: true, ext: REQ }),
    assign(D, "w12345678-frontend", "frontend", 12, { from: "backend", by: "worker", parent: "w12345678", title: "Part" }),
  );
  const nameOf = (k: string): string | undefined => ({ owner: "You", lead: "Milo", backend: "Kit", frontend: "Ada", [REQ]: "My assistant" })[k];
  const h = journalOf({ queue: [log], work: "", nameOf }).entries.find((e) => e.event.kind === "assigned" && e.event.assignment === D)!;
  assert.equal(h.event.actor, "Kit");
  assert.equal(h.event.to, "Ada");
  assert.equal(h.by, "backend");
  assert.equal(h.handoff, true);
});
