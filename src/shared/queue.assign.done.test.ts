// lc67 B1a: optional extras on add and done events (parse + encode + round trip).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeQueueEvent, parseQueueLine, type QueueEvent } from "./queue.ts";

type Add = Extract<QueueEvent, { t: "add" }>;
type Done = Extract<QueueEvent, { t: "done" }>;
const add = (over: Partial<Add> = {}): Add => ({
  t: "add", id: "aaaaaa01", worker: "backend", brief: "/home/k/proj/.herdr-team/briefs/lc67-x.md",
  task: "lc67-x", dir: "/home/k/proj", by: "lead", ts: 1765950000000, ...over,
});
const done = (over: Partial<Done> = {}): Done =>
  ({ t: "done", task: "lc67-x", worker: "backend", by: "worker", ts: 1765950000002, ...over });
const rawAdd = (over: Record<string, unknown> = {}): QueueEvent | undefined =>
  parseQueueLine(JSON.stringify({ ...add(), ...over }));
const rawDone = (over: Record<string, unknown> = {}): QueueEvent | undefined =>
  parseQueueLine(JSON.stringify({ ...done(), ...over }));

test("add without extras is unchanged (parse and encode byte-identical)", () => {
  assert.equal(
    encodeQueueEvent(add()),
    '{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/home/k/proj/.herdr-team/briefs/lc67-x.md","task":"lc67-x","dir":"/home/k/proj","by":"lead","ts":1765950000000}\n',
  );
  assert.deepEqual(rawAdd(), add());
  const parsed = rawAdd() as Record<string, unknown>;
  for (const k of ["title", "summary", "kind", "dependsOn"]) assert.equal(k in parsed, false, `no ${k} key`);
  assert.deepEqual(parseQueueLine(JSON.stringify({ ...add(), junk: 1 })), add(), "unknown keys dropped");
});

test("add extras: title required; valid combos round trip; extras encoded after existing keys in order", () => {
  const titled = add({ title: "Do thing" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(titled)), titled);
  const full = add({ title: "Do thing", summary: "S", kind: "review", dependsOn: ["d1", "d2"] });
  assert.equal(
    encodeQueueEvent(full),
    '{"t":"add","id":"aaaaaa01","worker":"backend","brief":"/home/k/proj/.herdr-team/briefs/lc67-x.md","task":"lc67-x","dir":"/home/k/proj","by":"lead","ts":1765950000000,"title":"Do thing","summary":"S","kind":"review","dependsOn":["d1","d2"]}\n',
  );
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  for (const e of [add({ title: "T", summary: "S" }), add({ title: "T", kind: "task" }), add({ title: "T", dependsOn: ["a"] })]) {
    assert.deepEqual(parseQueueLine(encodeQueueEvent(e)), e, JSON.stringify(e));
  }
  const parsed = parseQueueLine(encodeQueueEvent(titled)) as Record<string, unknown>;
  for (const k of ["summary", "kind", "dependsOn"]) assert.equal(k in parsed, false, `no ${k} key when absent`);
});

test("add extras: all-or-nothing and present-but-invalid values refuse the WHOLE line", () => {
  for (const over of [
    { summary: "S" }, { kind: "task" }, { kind: "review" }, { dependsOn: ["a"] },
    { summary: "S", dependsOn: ["a"] }, { title: null, summary: "S" },
    { title: "" }, { title: "a\nb" }, { title: "a\tb" }, { title: "a\0b" }, { title: "<x>" }, { title: "a`b" }, { title: "a$b" },
    { title: "a".repeat(81) }, { title: 5 },
    { title: "T", summary: "s".repeat(201) }, { title: "T", summary: "s\nx" }, { title: "T", summary: "s\tx" }, { title: "T", summary: null },
    { title: "T", kind: "x" }, { title: "T", kind: null },
    { title: "T", dependsOn: [] }, { title: "T", dependsOn: ["a", "a"] }, { title: "T", dependsOn: ["bad task"] },
    { title: "T", dependsOn: ["a", "b", "c", "d", "e", "f"] }, { title: "T", dependsOn: null },
  ]) {
    assert.equal(rawAdd(over), undefined, JSON.stringify(over));
  }
});

test("done without extras is unchanged (parse and encode byte-identical)", () => {
  assert.equal(
    encodeQueueEvent(done()),
    '{"t":"done","task":"lc67-x","worker":"backend","by":"worker","ts":1765950000002}\n',
  );
  assert.deepEqual(rawDone(), done());
  const parsed = rawDone() as Record<string, unknown>;
  for (const k of ["summary", "report", "verdict"]) assert.equal(k in parsed, false, `no ${k} key`);
  assert.deepEqual(parseQueueLine(JSON.stringify({ ...done(), junk: 1 })), done(), "unknown keys dropped");
});

test("done extras: valid summary/report/verdict round trip and encode after existing keys", () => {
  const full = done({ summary: "Done well", report: "lc67-b1a-report.md", verdict: "approved" });
  assert.equal(
    encodeQueueEvent(full),
    '{"t":"done","task":"lc67-x","worker":"backend","by":"worker","ts":1765950000002,"summary":"Done well","report":"lc67-b1a-report.md","verdict":"approved"}\n',
  );
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  for (const e of [
    done({ summary: "S" }), done({ report: "r.md" }), done({ verdict: "changes" }),
    done({ summary: "S", verdict: "changes" }), done({ report: "r.md", verdict: "approved" }),
  ]) {
    assert.deepEqual(parseQueueLine(encodeQueueEvent(e)), e, JSON.stringify(e));
  }
  const parsed = parseQueueLine(encodeQueueEvent(done({ summary: "S" }))) as Record<string, unknown>;
  for (const k of ["report", "verdict"]) assert.equal(k in parsed, false, `no ${k} key when absent`);
});

test("done extras: present-but-invalid values refuse the WHOLE line", () => {
  for (const over of [
    { summary: "s".repeat(201) }, { summary: "s\nx" }, { summary: "s\tx" }, { summary: "s\0x" },
    { summary: "<x>" }, { summary: "s`x" }, { summary: "s$x" }, { summary: null }, { summary: 5 },
    { report: "../x.md" }, { report: "x" }, { report: "x.txt" }, { report: "a".repeat(121) + ".md" },
    { report: "r.md\n" }, { report: null },
    { verdict: "x" }, { verdict: "Approved" }, { verdict: "" }, { verdict: null }, { verdict: 1 },
  ]) {
    assert.equal(rawDone(over), undefined, JSON.stringify(over));
  }
});
