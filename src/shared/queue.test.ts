// The shared queue model (lc56 Q1): events, strict parse, fold, goText. Pure tests: no
// fs, no process, no timers - the model under test must stay browser-safe.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRIEF_MAX_BYTES, ENTRY_ID_RE, GO_BRIEF_RE, PROJECT_DIR_RE, QUEUE_LINE_MAX, QUEUE_PER_SESSION,
  QUEUE_PER_WORKER, QUEUE_READ_ONLY_ROLES, QUEUE_WORKERS, ROLE_RE, TASK_RE, BRIEF_NAME_RE,
  encodeQueueEvent, foldQueue, goText, isHeld, lastSent, openEntries, parseQueueLine,
  type QueueEvent,
} from "./queue.ts";

const add = (over: Partial<Extract<QueueEvent, { t: "add" }>> = {}): QueueEvent =>
  { return { t: "add", id: "aaaaaa01", worker: "backend", brief: "/home/k/proj/.herdr-team/briefs/lc56-x.md", task: "lc56-x", dir: "/home/k/proj", by: "lead", ts: 1765950000000, ...over }; };

// --- constants pin the fixed interface --------------------------------------------------

test("constants: workers, read-only roles, caps, regexes", () => {
  assert.deepEqual(QUEUE_WORKERS, ["backend", "frontend", "tests", "debugger"]);
  assert.deepEqual(QUEUE_READ_ONLY_ROLES, ["architect", "planner", "explorer", "reviewer", "secrev"]);
  assert.equal(QUEUE_PER_WORKER, 20);
  assert.equal(QUEUE_PER_SESSION, 200);
  assert.equal(QUEUE_LINE_MAX, 4096);
  assert.equal(BRIEF_MAX_BYTES, 256 * 1024);
  assert.ok(ROLE_RE.test("herdr-relay.backend") && !ROLE_RE.test("-x") && !ROLE_RE.test("a b") && !ROLE_RE.test(""));
  assert.ok(TASK_RE.test("lc56-q1.model") && !TASK_RE.test("") && !TASK_RE.test("a b"));
  assert.ok(BRIEF_NAME_RE.test("lc56-q1-model.md") && !BRIEF_NAME_RE.test("x.txt") && !BRIEF_NAME_RE.test(""));
  assert.ok(PROJECT_DIR_RE.test("/home/k/proj") && !PROJECT_DIR_RE.test("home/k") && !PROJECT_DIR_RE.test("/a b"));
  assert.ok(ENTRY_ID_RE.test("deadbeef") && !ENTRY_ID_RE.test("DEADBEEF") && !ENTRY_ID_RE.test("abc"));
});

test("constants: TASK_RE and BRIEF_NAME_RE refuse a leading '-' or '.' (secrev P2-3)", () => {
  for (const t of ["-x", "--session", ".x", ".."]) assert.ok(!TASK_RE.test(t), `task ${t}`);
  for (const n of ["-x.md", "--session.md", ".x.md"]) assert.ok(!BRIEF_NAME_RE.test(n), `name ${n}`);
  assert.ok(TASK_RE.test("a".repeat(60)) && !TASK_RE.test("a".repeat(61)), "the task cap is still 60");
  assert.ok(BRIEF_NAME_RE.test(`${"a".repeat(120)}.md`) && !BRIEF_NAME_RE.test(`${"a".repeat(121)}.md`), "the name cap is still a 120-char base");
});

test("GO_BRIEF_RE is exported and allows every HT_PATH char, nothing else", () => {
  assert.ok(GO_BRIEF_RE.test("/p/a+b:c=d,e@f_g-h.md"));
  for (const b of ["/p/a b.md", "/p/a\nb.md", "/p/a!b.md", "/p/\u202Eb.md"]) assert.ok(!GO_BRIEF_RE.test(b), JSON.stringify(b));
});

test("parseQueueLine: an add with an unsafe brief (ESC, U+202E, space) is refused (secrev P2-4)", () => {
  const base = { t: "add", id: "aaaaaa01", worker: "backend", task: "x", dir: "/p", by: "lead", ts: 1 } as const;
  for (const brief of ["/p/\x1bb.md", "/p/\u202Eb.md", "/p/a b.md"]) {
    assert.equal(parseQueueLine(JSON.stringify({ ...base, brief })), undefined, JSON.stringify(brief));
  }
  assert.ok(parseQueueLine(JSON.stringify({ ...base, brief: "/p/a+b,c.md" })), "every HT_PATH char still parses");
});

test("foldQueue: an unsafe-brief add line is skipped and counted", () => {
  const s = foldQueue('{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/p/a b.md","task":"x","dir":"/p","by":"lead","ts":1}\n');
  assert.equal(s.entries.length, 0);
  assert.equal(s.skipped, 1);
});

test("goText still accepts every HT_PATH char in the brief", () => {
  assert.doesNotThrow(() => goText({ task: "x", brief: "/p/a+b:c=d,e@f_g-h.md", prefix: "team" }));
});

// --- round trip: encode then parse equals the input, for every event type ----------------

test("round trip: every event type survives encode -> parse unchanged", () => {
  const events: QueueEvent[] = [
    add(),
    add({ id: "aaaaaa02", by: "worker" }),
    { t: "sent", id: "aaaaaa01", ts: 1765950000001 },
    { t: "unsent", id: "aaaaaa01" },
    { t: "done", task: "lc56-x", worker: "backend", by: "worker", ts: 1765950000002 },
    { t: "drop", id: "aaaaaa02" },
    { t: "hold", worker: "*" },
    { t: "hold", worker: "backend" },
    { t: "release", worker: "*" },
    { t: "release", worker: "frontend" },
  ];
  for (const e of events) {
    const line = encodeQueueEvent(e);
    assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"), "one line with a trailing LF");
    assert.deepEqual(parseQueueLine(line), e, `round trip of ${e.t}`);
  }
});

test("encodeQueueEvent: the key order is fixed (add)", () => {
  assert.equal(
    encodeQueueEvent(add()),
    '{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/home/k/proj/.herdr-team/briefs/lc56-x.md","task":"lc56-x","dir":"/home/k/proj","by":"lead","ts":1765950000000}\n',
  );
});

// --- parseQueueLine refusals, one test each ----------------------------------------------

test("parseQueueLine: a line over QUEUE_LINE_MAX (in bytes) is refused", () => {
  assert.equal(parseQueueLine("x".repeat(QUEUE_LINE_MAX + 1)), undefined);
  assert.ok(parseQueueLine(encodeQueueEvent({ t: "drop", id: "aaaaaa01" })) !== undefined); // just under is fine
});

test("parseQueueLine: bad JSON refused", () => {
  assert.equal(parseQueueLine("{nope"), undefined);
});

test("parseQueueLine: a JSON array refused", () => {
  assert.equal(parseQueueLine("[]"), undefined);
});

test("parseQueueLine: an unknown t refused", () => {
  assert.equal(parseQueueLine('{"t":"nudge","id":"aaaaaa01"}'), undefined);
});

test("parseQueueLine: a wrong field type refused (ts as string)", () => {
  assert.equal(parseQueueLine('{"t":"sent","id":"aaaaaa01","ts":"now"}'), undefined);
  assert.equal(parseQueueLine('{"t":"hold","worker":5}'), undefined);
});

test("parseQueueLine: negative, float ts refused (NaN is not expressible in JSON: covered by -1/1.5)", () => {
  assert.equal(parseQueueLine('{"t":"sent","id":"aaaaaa01","ts":-1}'), undefined);
  assert.equal(parseQueueLine('{"t":"sent","id":"aaaaaa01","ts":1.5}'), undefined);
});

test("parseQueueLine: bad id refused", () => {
  assert.equal(parseQueueLine('{"t":"sent","id":"XYZ","ts":1}'), undefined);
  assert.equal(parseQueueLine('{"t":"sent","id":"AAAAAAAA","ts":1}'), undefined); // uppercase is not 8-hex
});

test("parseQueueLine: bad worker refused", () => {
  assert.equal(parseQueueLine('{"t":"hold","worker":"-lead"}'), undefined);
  assert.equal(parseQueueLine('{"t":"hold","worker":""}'), undefined);
  assert.equal(parseQueueLine('{"t":"hold","worker":"a b"}'), undefined);
});

test('parseQueueLine: "*" is allowed for hold/release and refused for add/done', () => {
  assert.deepEqual(parseQueueLine('{"t":"hold","worker":"*"}'), { t: "hold", worker: "*" });
  assert.deepEqual(parseQueueLine('{"t":"release","worker":"*"}'), { t: "release", worker: "*" });
  assert.equal(parseQueueLine(encodeQueueEvent(add({ worker: "*" }))), undefined);
  assert.equal(parseQueueLine('{"t":"done","task":"x","worker":"*","by":"lead","ts":1}'), undefined);
});

test("parseQueueLine: bad task refused (space, empty)", () => {
  assert.equal(parseQueueLine('{"t":"done","task":"a b","worker":"backend","by":"worker","ts":1}'), undefined);
  assert.equal(parseQueueLine('{"t":"done","task":"","worker":"backend","by":"worker","ts":1}'), undefined);
});

test("parseQueueLine: a relative brief refused", () => {
  assert.equal(parseQueueLine(encodeQueueEvent(add({ brief: "rel/brief.md" }))), undefined);
});

test("parseQueueLine: a brief with a newline refused", () => {
  assert.equal(parseQueueLine(encodeQueueEvent(add({ brief: "/x/\ny.md" }))), undefined);
});

test("parseQueueLine: a dir with a space refused", () => {
  assert.equal(parseQueueLine(encodeQueueEvent(add({ dir: "/home/k/my proj" }))), undefined);
});

test('parseQueueLine: by "server" refused (v2.1: only lead|worker)', () => {
  assert.equal(parseQueueLine(encodeQueueEvent(add({ by: "server" as never }))), undefined);
  assert.equal(parseQueueLine('{"t":"done","task":"x","worker":"backend","by":"server","ts":1}'), undefined);
});

test("parseQueueLine: extra keys are dropped, the parsed event has only the known keys", () => {
  assert.deepEqual(parseQueueLine('{"t":"drop","id":"aaaaaa01","junk":1,"evil":"x"}'), { t: "drop", id: "aaaaaa01" });
});

// --- foldQueue, one test per rule ---------------------------------------------------------

const log = (...es: QueueEvent[]): string => es.map(encodeQueueEvent).join("");

test("foldQueue: a duplicate add (same id) is ignored", () => {
  const s = foldQueue(log(add(), add(), add({ id: "aaaaaa01" })));
  assert.equal(s.entries.length, 1);
  assert.equal(s.skipped, 0);
});

test("foldQueue: a second sent keeps the FIRST sentAt", () => {
  const s = foldQueue(log(add(), { t: "sent", id: "aaaaaa01", ts: 5 }, { t: "sent", id: "aaaaaa01", ts: 9 }));
  assert.equal(s.entries[0]!.sentAt, 5);
});

test("foldQueue: unsent clears sentAt (the entry is open again)", () => {
  const s = foldQueue(log(add(), { t: "sent", id: "aaaaaa01", ts: 5 }, { t: "unsent", id: "aaaaaa01" }));
  assert.equal(s.entries[0]!.sentAt, undefined);
  assert.equal(openEntries(s, "backend").length, 1, "unsent makes the entry open again");
});

test("foldQueue: drop of a SENT entry keeps sentAt and sets dropped", () => {
  const s = foldQueue(log(add(), { t: "sent", id: "aaaaaa01", ts: 5 }, { t: "drop", id: "aaaaaa01" }));
  assert.equal(s.entries[0]!.sentAt, 5);
  assert.equal(s.entries[0]!.dropped, true);
  assert.equal(lastSent(s, "backend")?.id, "aaaaaa01", "the drop only hides the row, the ack stays");
});

test("foldQueue: done marks the LAST sent entry of that worker+task", () => {
  const s = foldQueue(log(
    add({ id: "aaaaaa01" }), { t: "sent", id: "aaaaaa01", ts: 1 },
    add({ id: "aaaaaa02" }), { t: "sent", id: "aaaaaa02", ts: 2 },
    { t: "done", task: "lc56-x", worker: "backend", by: "worker", ts: 3 },
  ));
  assert.equal(s.entries[0]!.doneAt, undefined);
  assert.equal(s.entries[1]!.doneAt, 3);
});

test("foldQueue: a done with NO sent entry is ignored", () => {
  const s = foldQueue(log(add(), { t: "done", task: "lc56-x", worker: "backend", by: "worker", ts: 3 }));
  assert.equal(s.entries[0]!.doneAt, undefined);
});

test("foldQueue: a done for ANOTHER worker is ignored", () => {
  const s = foldQueue(log(add(), { t: "sent", id: "aaaaaa01", ts: 1 }, { t: "done", task: "lc56-x", worker: "tests", by: "worker", ts: 3 }));
  assert.equal(s.entries[0]!.doneAt, undefined);
});

test("foldQueue: hold/release scoping - release w does not lift hold *, release * does not lift hold w", () => {
  const s1 = foldQueue(log({ t: "hold", worker: "*" }, { t: "release", worker: "backend" }));
  assert.equal(s1.holdAll, true);
  assert.ok(isHeld(s1, "backend"), "hold * still holds backend");
  const s2 = foldQueue(log({ t: "hold", worker: "backend" }, { t: "release", worker: "*" }));
  assert.equal(s2.holdAll, false);
  assert.ok(isHeld(s2, "backend"), "hold backend still holds backend");
  const s3 = foldQueue(log({ t: "hold", worker: "backend" }, { t: "release", worker: "frontend" }));
  assert.ok(isHeld(s3, "backend") && !isHeld(s3, "frontend"));
  const s4 = foldQueue(log({ t: "hold", worker: "*" }, { t: "release", worker: "*" }));
  assert.ok(!isHeld(s4, "backend"));
});

test("foldQueue: openEntries is FIFO (file order), sent and dropped rows excluded", () => {
  const s = foldQueue(log(
    add({ id: "aaaaaa01" }),
    add({ id: "aaaaaa02", worker: "backend" }),
    add({ id: "aaaaaa03", worker: "backend" }),
    add({ id: "aaaaaa04", worker: "tests" }),
    { t: "sent", id: "aaaaaa02", ts: 1 },
    { t: "drop", id: "aaaaaa03" },
  ));
  assert.deepEqual(openEntries(s, "backend").map((e) => e.id), ["aaaaaa01"]);
  assert.deepEqual(openEntries(s, "tests").map((e) => e.id), ["aaaaaa04"]);
});

test("foldQueue: skipped counts invalid lines, empty lines are ignored, an unterminated tail is a write in flight", () => {
  const s = foldQueue(log(add()) + "garbage\n\n{\"t\":\"nope\"}\n" + encodeQueueEvent(add({ id: "aaaaaa02" })).trimEnd()); // last line unterminated
  assert.equal(s.entries.length, 1, "the unterminated add is NOT applied");
  assert.equal(s.skipped, 2, "garbage and the unknown type are counted, the empty line is not");
});

test("foldQueue: a repeated done leaves the first doneAt and does not throw", () => {
  const s = foldQueue(log(
    add(), { t: "sent", id: "aaaaaa01", ts: 1 },
    { t: "done", task: "lc56-x", worker: "backend", by: "worker", ts: 3 },
    { t: "done", task: "lc56-x", worker: "backend", by: "worker", ts: 9 },
  ));
  assert.equal(s.entries[0]!.doneAt, 3);
  assert.equal(s.skipped, 0);
});

test("lastSent: the LAST entry with sentAt set (file order)", () => {
  const s = foldQueue(log(
    add({ id: "aaaaaa01" }), { t: "sent", id: "aaaaaa01", ts: 1 },
    add({ id: "aaaaaa02" }), { t: "sent", id: "aaaaaa02", ts: 2 },
  ));
  assert.equal(lastSent(s, "backend")?.id, "aaaaaa02");
  assert.equal(lastSent(s, "tests"), undefined);
});

// --- goText --------------------------------------------------------------------------------

test("goText: the exact delivery line for a normal input", () => {
  assert.equal(
    goText({ task: "lc56-q1", brief: "/home/k/proj/.herdr-team/briefs/lc56-q1-model.md", prefix: "herdr-relay" }),
    "GO lc56-q1: read /home/k/proj/.herdr-team/briefs/lc56-q1-model.md and follow it. When it is DONE (not blocked), run herdr-queue done lc56-q1, then send DONE lc56-q1 to herdr-relay.lead with intercom send.",
  );
});

test("goText: throws for a task with a space, an empty task, a prefix with /", () => {
  const ok = { task: "x", brief: "/b.md", prefix: "team" };
  assert.throws(() => goText({ ...ok, task: "a b" }), /bad goText input/);
  assert.throws(() => goText({ ...ok, task: "" }), /bad goText input/);
  assert.throws(() => goText({ ...ok, prefix: "team/backend" }), /bad goText input/);
});

test("goText: throws for a brief with a space, a newline, a relative brief, '!x'", () => {
  const ok = { task: "x", brief: "/b.md", prefix: "team" };
  assert.throws(() => goText({ ...ok, brief: "/my brief.md" }), /bad goText input/);
  assert.throws(() => goText({ ...ok, brief: "/b\n.md" }), /bad goText input/);
  assert.throws(() => goText({ ...ok, brief: "rel/b.md" }), /bad goText input/);
  assert.throws(() => goText({ ...ok, brief: "!x" }), /bad goText input/);
  assert.doesNotThrow(() => goText({ ...ok, brief: "/x/.herdr-team/briefs/a!x.md".replace("!", "") }), "no '!' anywhere is fine");
  assert.throws(() => goText({ ...ok, brief: "/x/a!b.md" }), "a '!' inside the path throws too");
});

// ---- [lc98-w3a] openEntries order: now, high, normal, low, file order ------------------------
test("[lc98-w3a] openEntries: now first, then high/normal/low, then file order (one order for delivery and lists)", () => {
  const add = (id: string, o: Record<string, unknown> = {}) => encodeQueueEvent({
    t: "add", id, worker: "backend", brief: `/p/.herdr-team/briefs/${id}.md`, task: id,
    dir: "/p", by: "lead", ts: 1000, title: `T ${id}`, ...o,
  } as never);
  const q = foldQueue([
    add("00000001"), // normal, first in file
    add("00000002", { pri: "low" }),
    add("00000003", { pri: "high" }),
    add("00000004", { now: true }),
    add("00000005", { pri: "high" }),
    add("00000006", { now: true, pri: "high" }),
    add("00000007", { now: true, pri: "low" }),
  ].join(""));
  assert.deepEqual(openEntries(q, "backend").map((e) => e.id), [
    "00000006", "00000004", "00000007", // now: high, normal, low
    "00000003", "00000005", "00000001", "00000002", // high (file order), normal, low
  ]);
  // old logs (no now/pri) keep plain file order
  const old = foldQueue([add("0000000a"), add("0000000b"), add("0000000c")].join(""));
  assert.deepEqual(openEntries(old, "backend").map((e) => e.id), ["0000000a", "0000000b", "0000000c"]);
});

test("[af1] folding a long history costs per line, not per line times assignments", () => {
  let log = "";
  for (let i = 0; i < 60_000; i++) {
    const id = (i + 1).toString(16).padStart(8, "0"), task = `h${i}`;
    log += encodeQueueEvent({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "One", dir: "/p", ts: i * 10 });
    if (i % 10 === 0) log += encodeQueueEvent({ t: "amend", id, ts: i * 10 + 1, title: "Two" });
    log += encodeQueueEvent({ t: "done", task, worker: "backend", by: "worker", ts: i * 10 + 2 });
  }
  const from = performance.now();
  const q = foldQueue(log, null);
  assert.equal(q.assigns.length, 60_000);
  assert.ok(performance.now() - from < 5000, `took ${Math.round(performance.now() - from)} ms`);
});

test("[af1] a line naming a merged add id finds its assignment; a capped-out assignment takes no deliver", () => {
  const assign = (id: string, task: string, ts: number): string =>
    encodeQueueEvent({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "Recorded", dir: "/p", ts });
  const add = encodeQueueEvent({ t: "add", id: "000000a2", worker: "backend", task: "a", brief: "/p/.herdr-team/briefs/a.md", dir: "/p", by: "lead", ts: 2, title: "Queued" });
  const merged = foldQueue(assign("000000a1", "a", 1) + add + encodeQueueEvent({ t: "sent", id: "000000a2", ts: 3 })
    + encodeQueueEvent({ t: "amend", id: "000000a2", ts: 4, title: "Renamed" }), null);
  assert.deepEqual(merged.assigns.map((a) => [a.id, a.entryId, a.sentAt, a.title]), [["000000a1", "000000a2", 3, "Renamed"]]);
  const deliver = (a: string): string => encodeQueueEvent({
    t: "deliver", id: "000000d1", task: "a", worker: "backend", a, files: [{ name: "r.md", sha: "a".repeat(64), size: 1 }], by: "worker", dir: "/p", ts: 9,
  });
  // the cap of 1 removes the closed first one; the same deliver id then still counts for the second
  const capped = foldQueue(assign("000000b1", "a", 1) + encodeQueueEvent({ t: "done", task: "a", worker: "backend", by: "worker", ts: 2 })
    + assign("000000b2", "b", 3) + deliver("000000b1") + deliver("000000b2"), 1);
  assert.deepEqual(capped.assigns.map((a) => [a.id, a.files?.length]), [["000000b2", 1]]);
});

test("[af1] the same id from an assign and an add, and a repeated worker and task: every one the line names changes, the newest open one closes", () => {
  const assign = (id: string, task: string, ts: number): string =>
    encodeQueueEvent({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "Recorded", dir: "/p", ts });
  const add = (id: string, task: string, ts: number): string =>
    encodeQueueEvent({ t: "add", id, worker: "backend", task, brief: `/p/.herdr-team/briefs/${task}.md`, dir: "/p", by: "lead", ts, title: "Queued" });
  const done = (task: string, ts: number): string => encodeQueueEvent({ t: "done", task, worker: "backend", by: "worker", ts });
  const q = foldQueue(assign("000000aa", "a", 1) + add("000000aa", "b", 2) + encodeQueueEvent({ t: "amend", id: "000000aa", ts: 3, title: "Both" })
    + done("a", 4) + assign("000000bb", "a", 5) + add("000000cc", "a", 6) + done("a", 7)
    + encodeQueueEvent({ t: "deliver", id: "000000d1", task: "a", worker: "backend", a: "000000aa", files: [{ name: "r.md", sha: "a".repeat(64), size: 1 }], by: "worker", dir: "/p", ts: 8 }), null);
  assert.deepEqual(q.assigns.map((a) => a.files?.length), [1, 1, undefined], "a deliver reaches both of that id");
  assert.deepEqual(q.assigns.map((a) => [a.id, a.task, a.title, a.entryId, a.doneAt]), [
    ["000000aa", "a", "Both", undefined, 4],
    ["000000aa", "b", "Both", "000000aa", undefined],
    ["000000bb", "a", "Recorded", "000000cc", 7],
  ]);
});
