// lc98-w1a: queue log format additions (keys on add/assign, drop/askclear ts+by, amend/cancel/deliver, fold).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  QUEUE_LINE_MAX, encodeQueueEvent, foldQueue, goOutsideText, isClosed, lastSent, openEntries, parseQueueLine,
  type Assign, type QueueEvent,
} from "./queue.ts";
import { decide } from "../server/workerqueue.ts";

type Add = Extract<QueueEvent, { t: "add" }>;
type AssignEv = Extract<QueueEvent, { t: "assign" }>;
type Done = Extract<QueueEvent, { t: "done" }>;
type Amend = Extract<QueueEvent, { t: "amend" }>;
type Cancel = Extract<QueueEvent, { t: "cancel" }>;
type Deliver = Extract<QueueEvent, { t: "deliver" }>;

const add = (over: Partial<Add> = {}): Add => ({
  t: "add", id: "aaaaaa01", worker: "backend", brief: "/home/k/proj/.herdr-team/briefs/t1.md",
  task: "t1", dir: "/home/k/proj", by: "lead", ts: 1765950000000, ...over,
});
const assign = (over: Partial<AssignEv> = {}): AssignEv => ({
  t: "assign", id: "bbbbbb01", task: "t1", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Do the thing", dir: "/home/k/proj", ts: 1765950000000, ...over,
});
const done = (over: Partial<Done> = {}): Done => ({ t: "done", task: "t1", worker: "backend", by: "worker", ts: 1765950000001, ...over });
const amend = (over: Partial<Amend> = {}): Amend => ({ t: "amend", id: "aaaaaa01", ts: 1765950000002, ...over });
const cancel = (over: Partial<Cancel> = {}): Cancel => ({ t: "cancel", id: "aaaaaa01", ts: 1765950000003, ...over });
const sha = (c: string): string => c.repeat(64).slice(0, 64);
const deliver = (over: Partial<Deliver> = {}): Deliver => ({
  t: "deliver", id: "cccccc01", task: "t1", worker: "backend", a: "bbbbbb01",
  files: [{ name: "report.md", sha: sha("a"), size: 42 }], by: "worker", dir: "/home/k/proj", ts: 1765950000004, ...over,
});
const raw = (base: Record<string, unknown>, over: Record<string, unknown> = {}): QueueEvent | undefined =>
  parseQueueLine(JSON.stringify({ ...base, ...over }));
const fold = (...es: QueueEvent[]) => foldQueue(es.map(encodeQueueEvent).join(""));
const line = (base: Record<string, unknown>, over: Record<string, unknown> = {}): string => JSON.stringify({ ...base, ...over }) + "\n";

test("[lc98-w1a] add: new optional keys round-trip, old add byte-identical, title required with any extra", () => {
  const full = add({ title: "Owner work", owner: true, parent: "t0", revises: "dddddd01", replaces: "dddddd02", pri: "high", now: true, approval: true, review: "lead" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  assert.deepEqual(parseQueueLine(encodeQueueEvent(add({ title: "Planned", review: "reviewer", pri: "low" }))), add({ title: "Planned", review: "reviewer", pri: "low" }));
  assert.equal(
    encodeQueueEvent(add()),
    '{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/home/k/proj/.herdr-team/briefs/t1.md","task":"t1","dir":"/home/k/proj","by":"lead","ts":1765950000000}\n',
  );
  for (const extra of [{ owner: true }, { parent: "t0" }, { revises: "dddddd01" }, { replaces: "dddddd02" }, { pri: "high" }, { now: true }, { approval: true }, { review: "lead" }]) {
    assert.equal(raw(add(), extra), undefined, `title required with ${JSON.stringify(extra)}`);
  }
  const withTitle = { title: "T" };
  for (const [k, v] of Object.entries({
    owner: false, parent: "a b", revises: "XYZ", replaces: "AAAAAAAA", pri: "medium", now: false, approval: 1, review: "a b",
  })) {
    assert.equal(raw(add(), { ...withTitle, [k]: v }), undefined, `${k}=${JSON.stringify(v)}`);
  }
  for (const bad of [{ owner: "true" }, { parent: 5 }, { revises: null }, { pri: null }, { now: 1 }, { approval: null }, { review: null }]) {
    assert.equal(raw(add(), { ...withTitle, ...bad }), undefined, JSON.stringify(bad));
  }
});

test("[lc98-w1a] assign: new optional keys round-trip and bad values refuse the line", () => {
  const full = assign({ summary: "S", mission: "Ship release", owner: true, parent: "t0", revises: "dddddd01", replaces: "dddddd02", pri: "low", now: true, approval: true, review: "reviewer" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  const withoutNew = parseQueueLine(encodeQueueEvent(assign())) as Record<string, unknown>;
  for (const k of ["owner", "parent", "revises", "replaces", "pri", "now", "approval", "review"]) assert.equal(k in withoutNew, false, `no ${k}`);
  for (const [k, v] of Object.entries({
    owner: false, parent: "a b", revises: "XYZ", replaces: "AAAAAAAA", pri: "medium", now: false, approval: 1, review: "a b",
  })) {
    assert.equal(raw(assign(), { [k]: v }), undefined, `${k}=${JSON.stringify(v)}`);
  }
  for (const bad of [{ owner: "true" }, { parent: null }, { revises: 5 }, { replaces: [] }, { pri: null }, { now: "true" }, { approval: 0 }, { review: null }]) {
    assert.equal(raw(assign(), bad), undefined, JSON.stringify(bad));
  }
});

test("[lc98-w1a] fold keeps the new add/assign keys on entries and assignments", () => {
  const s = fold(add({ title: "Owner work", summary: "S", mission: "Ship release", owner: true, parent: "t0", revises: "dddddd01", replaces: "dddddd02", pri: "high", now: true, approval: true, review: "lead" }));
  const e = s.entries[0]!;
  const a = s.assigns[0]!;
  for (const x of [e, a] as unknown as Array<Record<string, unknown>>) {
    assert.equal(x.title, "Owner work");
    assert.equal(x.summary, "S");
    assert.equal(x.mission, "Ship release");
    assert.equal(x.owner, true);
    assert.equal(x.parent, "t0");
    assert.equal(x.revises, "dddddd01");
    assert.equal(x.replaces, "dddddd02");
    assert.equal(x.pri, "high");
    assert.equal(x.now, true);
    assert.equal(x.approval, true);
    assert.equal(x.review, "lead");
  }
  const s2 = fold(assign({ owner: true, parent: "t0", pri: "low", review: "lead" }));
  const a2 = s2.assigns[0]!;
  assert.equal(a2.owner, true);
  assert.equal(a2.parent, "t0");
  assert.equal(a2.pri, "low");
  assert.equal(a2.review, "lead");
  assert.equal("owner" in fold(assign()).assigns[0]!, false, "old lines add no new keys");
});

test("[lc98-w1a] drop and askclear: optional ts/by round-trip; old lines stay identical; bad values refused", () => {
  assert.deepEqual(parseQueueLine(encodeQueueEvent({ t: "drop", id: "aaaaaa01", ts: 5, by: "lead" })), { t: "drop", id: "aaaaaa01", ts: 5, by: "lead" });
  assert.equal(encodeQueueEvent({ t: "drop", id: "aaaaaa01" }), '{"t":"drop","id":"aaaaaa01"}\n');
  for (const bad of [{ ts: "5" }, { ts: -1 }, { ts: 1.5 }, { by: "server" }, { by: null }]) assert.equal(raw({ t: "drop", id: "aaaaaa01" }, bad), undefined, JSON.stringify(bad));
  assert.deepEqual(parseQueueLine(encodeQueueEvent({ t: "askclear", task: "t1", ts: 6, by: "worker" })), { t: "askclear", task: "t1", ts: 6, by: "worker" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent({ t: "askclear", ts: 6 })), { t: "askclear", ts: 6 });
  assert.equal(encodeQueueEvent({ t: "askclear" }), '{"t":"askclear"}\n');
  for (const bad of [{ task: 5 }, { task: "a b" }, { ts: "6" }, { ts: -1 }, { by: "lead " }, { by: 1 }]) assert.equal(raw({ t: "askclear" }, bad), undefined, JSON.stringify(bad));
});

test("[lc98-w1a] fold keeps done's by as doneBy on the assignment", () => {
  const s = fold(assign(), done({ by: "lead", ts: 2000 }));
  const a: Assign = s.assigns[0]!;
  assert.equal(a.doneAt, 2000);
  assert.equal(a.doneBy, "lead");
  const w = fold(assign(), done({ by: "worker", ts: 2001 }));
  assert.equal(w.assigns[0]!.doneBy, "worker");
  assert.equal("doneBy" in fold(assign()).assigns[0]!, false, "no doneBy before done");
});

test("[lc98-w1a] amend: round-trip, mission '' unlinks, bad values refused", () => {
  const full = amend({ title: "New title", summary: "New summary", mission: "Ship release", pri: "high" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  assert.deepEqual(parseQueueLine(encodeQueueEvent(amend({ mission: "" }))), amend({ mission: "" }));
  assert.deepEqual(parseQueueLine(encodeQueueEvent(amend())), amend());
  const cleared = amend({ pri: null });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(cleared)), cleared);
  for (const bad of [{ id: "XYZ" }, { id: null }, { ts: -1 }, { ts: "1" }, { title: "" }, { title: "a\nb" }, { summary: "a<b" }, { mission: "a  b" }, { mission: 5 }, { pri: "medium" }]) {
    assert.equal(raw(amend(), bad), undefined, JSON.stringify(bad));
  }
});

test("[lc98-x7 R55] amend with pri:null clears a priority back to Normal", () => {
  const s = fold(add({ title: "T", pri: "high" }), amend({ id: "aaaaaa01", pri: null }));
  assert.equal(s.entries[0]!.pri, undefined);
  assert.equal("pri" in s.entries[0]!, false);
  const a = fold(assign({ pri: "low" }), amend({ id: "bbbbbb01", pri: null }));
  assert.equal(a.assigns[0]!.pri, undefined);
  const keep = fold(assign({ pri: "low" }), amend({ id: "bbbbbb01", title: "Renamed" }));
  assert.equal(keep.assigns[0]!.pri, "low");
});

test("[lc98-w1a] cancel: round-trip and bad values refused", () => {
  assert.deepEqual(parseQueueLine(encodeQueueEvent(cancel())), cancel());
  assert.deepEqual(parseQueueLine(encodeQueueEvent(cancel({ final: true }))), cancel({ final: true }));
  for (const bad of [{ id: "XYZ" }, { id: null }, { ts: -1 }, { ts: 1.5 }, { final: false }, { final: 1 }, { final: "true" }]) {
    assert.equal(raw(cancel(), bad), undefined, JSON.stringify(bad));
  }
});

test("[lc98-w1a] deliver: round-trip, file validation, line cap", () => {
  const full = deliver({ files: [{ name: "report.md", sha: sha("a"), size: 0 }, { name: "a".repeat(120), sha: sha("b"), size: Number.MAX_SAFE_INTEGER }], late: true });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  const plain = deliver();
  assert.equal(
    encodeQueueEvent(plain),
    '{"t":"deliver","id":"cccccc01","task":"t1","worker":"backend","a":"bbbbbb01","files":[{"name":"report.md","sha":"' + sha("a") + '","size":42}],"by":"worker","dir":"/home/k/proj","ts":1765950000004}\n',
  );
  const base = JSON.parse(encodeQueueEvent(plain));
  for (const [k, v] of Object.entries({ id: "XYZ", task: "a b", worker: "*", a: "XYZ", by: "server", dir: "rel", ts: -1, late: false })) {
    assert.equal(raw(base, { [k]: v }), undefined, `${k}=${JSON.stringify(v)}`);
  }
  const badName = ["", "a".repeat(121), "a\nb", "a\x00b", "a\u202Eb", "a\u2066b", "a\u200Bb", "a\u2028b", "a/b", ".."];
  for (const name of badName) assert.equal(raw(base, { files: [{ name, sha: sha("a"), size: 1 }] }), undefined, `name ${JSON.stringify(name)}`);
  for (const badFiles of [[], "x", null, [null], [{}], [{ name: "a", sha: sha("a") }], [{ name: "a", sha: sha("a"), size: 1, junk: 1 }], [{ name: "a", sha: sha("A"), size: 1 }], [{ name: "a", sha: "a".repeat(63), size: 1 }], [{ name: "a", sha: "g".repeat(64), size: 1 }], [{ name: "a", sha: sha("a"), size: -1 }], [{ name: "a", sha: sha("a"), size: 1.5 }], [{ name: "a", sha: sha("a"), size: Number.MAX_SAFE_INTEGER + 1 }]]) {
    assert.equal(raw(base, { files: badFiles }), undefined, `files ${JSON.stringify(badFiles)}`);
  }
  const huge = deliver({ files: Array.from({ length: 60 }, (_, i) => ({ name: `file-${i}-${"x".repeat(80)}.md`, sha: sha("a"), size: 1 })) });
  assert.ok(Buffer.byteLength(encodeQueueEvent(huge)) > QUEUE_LINE_MAX);
  assert.equal(parseQueueLine(encodeQueueEvent(huge)), undefined, "over the line cap is refused");
});

test("[lc98-w1a] fold amend changes the entry and assignment by id, including an assignment linked by entryId", () => {
  const s = fold(
    add({ title: "Old", summary: "Keep", mission: "Ship release", pri: "low" }),
    amend({ title: "New", mission: "", pri: "high" }),
  );
  const e = s.entries[0]!;
  const a = s.assigns[0]!;
  for (const x of [e, a] as unknown as Array<Record<string, unknown>>) {
    assert.equal(x.title, "New");
    assert.equal(x.summary, "Keep");
    assert.equal(x.pri, "high");
    assert.equal("mission" in x, false, "mission '' unlinks");
  }
  const linked = fold(
    assign({ id: "bbbbbb01", task: "t1", worker: "backend" }),
    add({ id: "aaaaaa01", title: "Added" }),
    amend({ id: "aaaaaa01", title: "Renamed", summary: "Filled" }),
  );
  assert.equal(linked.assigns.length, 1);
  assert.equal(linked.assigns[0]!.id, "bbbbbb01");
  assert.equal(linked.assigns[0]!.entryId, "aaaaaa01");
  assert.equal(linked.assigns[0]!.title, "Renamed");
  assert.equal(linked.assigns[0]!.summary, "Filled");
  const standalone = fold(assign({ id: "bbbbbb01", title: "First" }), amend({ id: "bbbbbb01", title: "Second" }));
  assert.equal(standalone.assigns[0]!.title, "Second");
  assert.equal(fold(assign(), amend({ id: "deadbeef", title: "No such" })).assigns[0]!.title, "Do the thing");
});

test("[lc98-w1a] fold cancel records cancelTs/cancelFinal; a final cancel is closed for delivery", () => {
  const normal = fold(add(), cancel({ ts: 100 }));
  assert.equal(normal.entries[0]!.cancelTs, 100);
  assert.equal("cancelFinal" in normal.entries[0]!, false);
  assert.equal(openEntries(normal, "backend").length, 1, "a normal cancel keeps queued work deliverable");
  const fin = fold(add(), cancel({ ts: 101, final: true }));
  assert.equal(fin.entries[0]!.cancelTs, 101);
  assert.equal(fin.entries[0]!.cancelFinal, true);
  assert.equal(openEntries(fin, "backend").length, 0, "final cancel is not delivered");
  assert.equal(isClosed(fin.entries[0]!), true);
  const sentFin = fold(add(), { t: "sent", id: "aaaaaa01", ts: 1 }, cancel({ ts: 2, final: true }));
  assert.equal(lastSent(sentFin, "backend")?.id, "aaaaaa01", "lastSent still returns the last sent entry");
  assert.equal(isClosed(lastSent(sentFin, "backend")!), true, "but it counts as closed for delivery");
  const sentDone = fold(add(), { t: "sent", id: "aaaaaa01", ts: 1 }, done({ ts: 2 }));
  assert.equal(isClosed(lastSent(sentDone, "backend")!), true, "done is closed");
  const sentOpen = fold(add(), { t: "sent", id: "aaaaaa01", ts: 1 });
  assert.equal(isClosed(lastSent(sentOpen, "backend")!), false, "an open sent entry is not closed");
  assert.equal(isClosed(normal.entries[0]!), false, "a normal cancel is not closed");
  const withAssign = fold(add({ title: "T" }), cancel({ ts: 3, final: true }));
  assert.equal(withAssign.assigns[0]!.cancelTs, 3);
  assert.equal(withAssign.assigns[0]!.cancelFinal, true);
  const byAssignId = fold(add(), assign({ id: "bbbbbb01", task: "t1", worker: "backend" }), cancel({ id: "bbbbbb01", ts: 4 }));
  assert.equal(byAssignId.assigns[0]!.cancelTs, 4);
  assert.equal(byAssignId.entries[0]!.cancelTs, undefined, "cancelling the assign does not cancel the entry");
  const twice = fold(add(), cancel({ ts: 5 }), cancel({ ts: 9, final: true }));
  assert.equal(twice.entries[0]!.cancelTs, 5, "first cancelTs stays");
  assert.equal(twice.entries[0]!.cancelFinal, true, "a later final cancel sets final");
});

test("[lc98-w1a] fold deliver collects files on its assignment, replacing the same name", () => {
  const first = deliver({ files: [{ name: "report.md", sha: sha("a"), size: 1 }, { name: "shot.png", sha: sha("b"), size: 2 }] });
  const second = deliver({ id: "cccccc02", ts: 1765950000005, files: [{ name: "report.md", sha: sha("c"), size: 3 }, { name: "diff.patch", sha: sha("d"), size: 4 }] });
  const s = fold(assign(), first, second);
  assert.deepEqual(s.assigns[0]!.files, [
    { name: "report.md", sha: sha("c"), size: 3 },
    { name: "shot.png", sha: sha("b"), size: 2 },
    { name: "diff.patch", sha: sha("d"), size: 4 },
  ]);
  const none = fold(assign(), deliver({ a: "deadbeef" }));
  assert.equal("files" in none.assigns[0]!, false, "a deliver for another assignment changes nothing");
  const afterDone = fold(assign(), done({ ts: 2000 }), first);
  assert.equal(afterDone.assigns[0]!.files?.length, 2, "a late deliver still collects on its done assignment");
});

test("[lc98-w1b] 1a: each hand-in stays as deliveries {ts, by, late?, files} on the assignment", () => {
  const first = deliver({ files: [{ name: "report.md", sha: sha("a"), size: 1 }] });
  const second = deliver({ id: "cccccc02", ts: 1765950000005, by: "lead", late: true, files: [{ name: "report.md", sha: sha("b"), size: 2 }, { name: "shot.png", sha: sha("c"), size: 3 }] });
  const s = fold(assign(), first, second);
  assert.deepEqual(s.assigns[0]!.deliveries, [
    { ts: 1765950000004, by: "worker", files: [{ name: "report.md", sha: sha("a"), size: 1 }] },
    { ts: 1765950000005, by: "lead", late: true, files: [{ name: "report.md", sha: sha("b"), size: 2 }, { name: "shot.png", sha: sha("c"), size: 3 }] },
  ]);
  assert.equal("late" in s.assigns[0]!.deliveries![0]!, false, "a normal delivery has no late key");
  assert.equal("deliveries" in fold(assign()).assigns[0]!, false, "no deliveries before any deliver");
});

test("[lc98-w1b] 1b: lead add creates an assignment only with owner:true", () => {
  const leadAdd = (over: Partial<Add> = {}): Add => add({ worker: "lead", title: "Objective", ...over });
  const plain = fold(leadAdd());
  assert.equal(plain.entries.length, 1);
  assert.equal(plain.assigns.length, 0, "a lead add without owner keeps today's behaviour");
  const owned = fold(leadAdd({ owner: true, now: true, pri: "high" }));
  assert.equal(owned.entries.length, 1);
  assert.equal(owned.assigns.length, 1);
  const a = owned.assigns[0]!;
  assert.equal(a.worker, "lead");
  assert.equal(a.from, "lead");
  assert.equal(a.by, "lead");
  assert.equal(a.title, "Objective");
  assert.equal(a.owner, true);
  assert.equal(a.now, true);
  assert.equal(a.pri, "high");
  assert.equal(a.entryId, "aaaaaa01");
  assert.equal(owned.entries[0]!.owner, true);
});

test("[lc98-w1a] foldQueue assignment cap is a parameter, default 400, null/Infinity fold without cap", () => {
  const id = (n: number): string => n.toString(16).padStart(8, "0");
  const es: QueueEvent[] = [assign({ id: id(1), task: "t1" }), assign({ id: id(2), task: "t2" }), assign({ id: id(3), task: "t3" })];
  const log = encodeQueueEvent(es[0]!) + encodeQueueEvent(es[1]!) + encodeQueueEvent(es[2]!) + encodeQueueEvent(done({ task: "t1", ts: 2000 }));
  assert.equal(foldQueue(log).assigns.length, 3);
  assert.equal(foldQueue(log, 2).assigns.length, 2);
  assert.deepEqual(foldQueue(log, 2).assigns.map((a) => a.task), ["t2", "t3"]);
  assert.equal(foldQueue(log, null).assigns.length, 3, "null disables the cap");
  assert.equal(foldQueue(log, Number.POSITIVE_INFINITY).assigns.length, 3, "Infinity disables the cap");
  const many: QueueEvent[] = [];
  for (let i = 1; i <= 405; i++) many.push(assign({ id: id(1000 + i), task: `m${i}` }));
  for (let i = 1; i <= 5; i++) many.push(done({ task: `m${i}`, ts: 2000 + i }));
  const manyLog = many.map(encodeQueueEvent).join("");
  assert.equal(foldQueue(manyLog).assigns.length, 400, "default remains 400");
  assert.equal(foldQueue(manyLog, null).assigns.length, 405, "without cap all 405 assignments stay");
});

test("[lc98-w1b] a final-cancelled assignment is closed: add/assign start a new one, done and progress skip it", () => {
  const final = cancel({ id: "bbbbbb01", ts: 1765950000004, final: true });
  const reopened = fold(assign(), final, add({ title: "Try again" }));
  assert.equal(reopened.assigns.length, 2, "the add must not merge into the final-cancelled assignment");
  assert.equal(reopened.assigns[0]!.id, "bbbbbb01");
  assert.equal(reopened.assigns[0]!.cancelFinal, true);
  assert.equal(reopened.assigns[0]!.entryId, undefined, "the cancelled assignment does not take the new entry");
  assert.equal(reopened.assigns[0]!.title, "Do the thing");
  assert.equal(reopened.assigns[1]!.id, "aaaaaa01");
  assert.equal(reopened.assigns[1]!.entryId, "aaaaaa01");
  assert.equal(reopened.assigns[1]!.title, "Try again");
  const assignedAgain = fold(assign(), final, assign({ id: "bbbbbb02", title: "Retry assign" }));
  assert.equal(assignedAgain.assigns.length, 2, "a new assign does not merge into a closed one");
  assert.equal(assignedAgain.assigns[0]!.title, "Do the thing");
  assert.equal(assignedAgain.assigns[1]!.id, "bbbbbb02");

  const afterDone = fold(assign(), final, done({ ts: 1765950000010 }));
  assert.equal(afterDone.assigns[0]!.doneAt, undefined, "done does not close a final-cancelled assignment");
  assert.equal(afterDone.assigns[0]!.cancelFinal, true);
  const afterProgress = fold(assign(), final, {
    t: "progress", task: "t1", worker: "backend", label: "Working", done: 1, total: 2, ts: 1765950000010,
  });
  assert.equal(afterProgress.assigns[0]!.progress, undefined, "progress does not land on a final-cancelled assignment");
});

test("[lc98-w1b] a replayed deliver line (same event id) is applied once", () => {
  const d = deliver({ id: "cccccc01" });
  const one = encodeQueueEvent(assign()) + encodeQueueEvent(d);
  const twice = one + encodeQueueEvent(d);
  const s = foldQueue(twice);
  assert.equal(s.assigns[0]!.deliveries?.length, 1, "the replay adds no second delivery");
  assert.equal(s.assigns[0]!.files?.length, 1);
  const other = foldQueue(one + encodeQueueEvent(deliver({ id: "cccccc02", ts: 1765950000005 })));
  assert.equal(other.assigns[0]!.deliveries?.length, 2, "a different deliver id still applies");
  const unknown = foldQueue(encodeQueueEvent(assign()) + encodeQueueEvent(deliver({ id: "cccccc09", a: "deadbeef" })) + encodeQueueEvent(deliver({ id: "cccccc09", a: "deadbeef" })));
  assert.equal(unknown.assigns[0]!.deliveries, undefined, "a deliver for another assignment changes nothing");
});

test("[lc98-x1] 4: a cancel after done is ignored on the entry and on the assignment", () => {
  const withAssign = fold(
    add({ title: "Work" }),
    { t: "sent", id: "aaaaaa01", ts: 1765950000002 },
    done({ ts: 1765950000003 }),
    cancel({ id: "aaaaaa01", ts: 1765950000004, final: true }),
  );
  assert.equal(withAssign.entries[0]!.doneAt, 1765950000003);
  assert.equal(withAssign.entries[0]!.cancelTs, undefined, "a done entry takes no cancelTs");
  assert.equal(withAssign.entries[0]!.cancelFinal, undefined);
  assert.equal(withAssign.assigns[0]!.doneAt, 1765950000003);
  assert.equal(withAssign.assigns[0]!.cancelTs, undefined, "a done assignment takes no cancelTs");
  assert.equal(withAssign.assigns[0]!.cancelFinal, undefined);
  const normalCancel = fold(add({ title: "Work" }), done({ ts: 1765950000003 }), cancel({ id: "aaaaaa01", ts: 1765950000004 }));
  assert.equal(normalCancel.assigns[0]!.cancelTs, undefined, "even a normal cancel after done is ignored");
  const byAssign = fold(assign(), done({ ts: 1765950000003 }), cancel({ id: "bbbbbb01", ts: 1765950000004, final: true }));
  assert.equal(byAssign.assigns[0]!.doneAt, 1765950000003);
  assert.equal(byAssign.assigns[0]!.cancelTs, undefined);
  assert.equal(byAssign.assigns[0]!.cancelFinal, undefined);
  const queued = fold(add({ title: "Work" }), cancel({ id: "aaaaaa01", ts: 1765950000004, final: true }));
  assert.equal(queued.entries[0]!.cancelFinal, true, "cancel still applies before done");
});

// ---------- lc98-x3 (Remy 1): delivery no longer follows file order ----------

test("[lc98-x3] lastSent is the newest send, so one brief at a time holds when `now` overtakes", () => {
  const extras = (id: string, task: string, over: Partial<Add> = {}): Add => add({ id, task, title: task, brief: `/home/k/proj/.herdr-team/briefs/${task}.md`, ...over });
  const log = [
    extras("aaaaaa01", "a"), extras("aaaaaa02", "b", { now: true }), extras("aaaaaa03", "c"),
    { t: "sent", id: "aaaaaa02", ts: 10 } as QueueEvent, done({ task: "b", ts: 11 }),
    { t: "sent", id: "aaaaaa01", ts: 20 } as QueueEvent,
  ];
  const q = fold(...log);
  assert.equal(lastSent(q, "backend")?.id, "aaaaaa01", "A was sent last, though B stands later in the file");
  const free = { panes: 1, status: "idle" as const, idleMs: 1e9 };
  const tick = (s: typeof q) => decide({ queue: s, roles: ["backend"], workers: { backend: free }, container: false, budgetPaused: false }).deliveries;
  assert.deepEqual(tick(q), [], "A has no done: C waits");
  assert.deepEqual(tick(fold(...log, done({ task: "a", ts: 21 }))).map((d) => d.entry.task), ["c"], "the control: after A's done C goes out");
  // the same millisecond: the later line is the later send
  const tie = fold(extras("aaaaaa01", "a"), extras("aaaaaa02", "b"), { t: "sent", id: "aaaaaa02", ts: 5 }, { t: "sent", id: "aaaaaa01", ts: 5 });
  assert.equal(lastSent(tie, "backend")?.id, "aaaaaa02", "tie: the later entry");
});

// ---------- w114e39fb-b4: outside work keeps its own origin ----------

const REQ = "req_0123456789abcdefABCDEF";

test("[w114e39fb-b4] ext round-trips on add and assign, is refused when malformed, and old lines stay byte-identical", () => {
  const fullAdd = add({ title: "Outside", owner: true, ext: REQ });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(fullAdd)), fullAdd);
  const fullAssign = assign({ owner: true, ext: REQ });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(fullAssign)), fullAssign);
  assert.equal(encodeQueueEvent(add()), '{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/home/k/proj/.herdr-team/briefs/t1.md","task":"t1","dir":"/home/k/proj","by":"lead","ts":1765950000000}\n');
  assert.equal(encodeQueueEvent(assign()), '{"t":"assign","id":"bbbbbb01","task":"t1","worker":"backend","from":"lead","by":"lead","kind":"task","title":"Do the thing","dir":"/home/k/proj","ts":1765950000000}\n');
  for (const k of ["owner", "parent", "revises", "replaces", "pri", "now", "approval", "review", "ext"]) assert.equal(k in (parseQueueLine(encodeQueueEvent(assign())) as object), false, `no ${k}`);
  assert.equal(raw(add(), { ext: REQ }), undefined, "ext is an extra: a title is required with it");
  for (const bad of ["req_short", "req_0123456789abcdefABCDE", "req_0123456789abcdefABCDEFG", "ses_0123456789abcdefABCDEF", "req_0123456789abcdefABCDE!", " req_0123456789abcdefABCDEF", 5, null]) {
    assert.equal(raw(add(), { title: "T", ext: bad }), undefined, `add ext=${JSON.stringify(bad)}`);
    assert.equal(raw(assign(), { ext: bad }), undefined, `assign ext=${JSON.stringify(bad)}`);
  }
});

test("[w114e39fb-b4] fold keeps ext on entries and assignments, including a merged owner add", () => {
  const s = fold(add({ title: "Outside", owner: true, ext: REQ }));
  assert.equal(s.entries[0]!.ext, REQ);
  assert.equal(s.assigns[0]!.ext, REQ);
  const a = fold(assign({ owner: true }), add({ title: "Merged", owner: true, ext: REQ, parent: "t0" }));
  assert.equal(a.entries[0]!.ext, REQ);
  assert.equal(a.assigns[0]!.parent, "t0");
  assert.equal("ext" in fold(add({ title: "Owner", owner: true })).entries[0]!, false, "old lines add no ext key");
});

test("[w114e39fb-b4] goOutsideText is fixed text, never the owner objective wording, and refuses bad input", () => {
  const brief = "/home/k/proj/.herdr-team/briefs/t1.md";
  assert.equal(goOutsideText({ task: "t1", brief }), "GO t1: a connected assistant asked for this and the owner approved it. Read /home/k/proj/.herdr-team/briefs/t1.md and coordinate it.");
  assert.ok(!goOutsideText({ task: "t1", brief }).includes("owner gave you"));
  for (const bad of [{ task: "bad task", brief }, { task: "t1", brief: "rel/x.md" }, { task: "t1", brief: "/a b/x.md" }]) {
    assert.throws(() => goOutsideText(bad));
  }
});
