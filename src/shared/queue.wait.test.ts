// Wait/resume queue events [lc62 W1.1]: parser, encoder and the pure fold. No fs, no process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WAIT_TEXT_RE, encodeQueueEvent, foldQueue, parseQueueLine, type QueueEvent } from "./queue.ts";

type Wait = Extract<QueueEvent, { t: "wait" }>;
type Resume = Extract<QueueEvent, { t: "resume" }>;

const wait = (over: Partial<Wait> = {}): Wait =>
  ({ t: "wait", worker: "tests", on: "backend", text: "the order API", dir: "/home/k/proj", by: "worker", ts: 1765950000000, ...over });
const resume = (over: Partial<Resume> = {}): Resume => ({ t: "resume", worker: "tests", ...over });
const add = (over: Partial<Extract<QueueEvent, { t: "add" }>> = {}): QueueEvent =>
  ({ t: "add", id: "aaaaaa01", worker: "tests", brief: "/p/brief.md", task: "lc56-x", dir: "/p", by: "lead", ts: 1765950000000, ...over });
const rawWait = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ t: "wait", worker: "tests", on: "backend", text: "ok", dir: "/home/k/proj", by: "worker", ts: 1765950000000, ...over });
const log = (...es: QueueEvent[]): string => es.map(encodeQueueEvent).join("");

// --- parseQueueLine accepts and encodes ------------------------------------------------

test("valid wait and resume round-trip; the encoded key order is fixed", () => {
  const w = wait();
  const wline = encodeQueueEvent(w);
  assert.equal(wline, '{"t":"wait","worker":"tests","on":"backend","text":"the order API","dir":"/home/k/proj","by":"worker","ts":1765950000000}\n');
  assert.deepEqual(parseQueueLine(wline), w);
  const r = resume();
  const rline = encodeQueueEvent(r);
  assert.equal(rline, '{"t":"resume","worker":"tests"}\n');
  assert.deepEqual(parseQueueLine(rline), r);
});

test("wait is refused for every bad text", () => {
  const badTexts = ["", "a".repeat(81), "a\nb", "a\u001bb", "<b>", 'a"b', "a`b", "a$b", "ok\n"];
  for (const text of badTexts) assert.equal(parseQueueLine(rawWait({ text })), undefined, JSON.stringify(text));
});

test("WAIT_TEXT_RE refuses a trailing newline and enforces the 1..80 cap", () => {
  assert.equal(WAIT_TEXT_RE.test("ok\n"), false);
  assert.equal(WAIT_TEXT_RE.test(""), false);
  assert.equal(WAIT_TEXT_RE.test("a".repeat(80)), true);
  assert.equal(WAIT_TEXT_RE.test("a".repeat(81)), false);
});

test("wait is refused for bad worker/on, equal roles and stars", () => {
  assert.equal(parseQueueLine(rawWait({ on: "tests" })), undefined); // on === worker
  assert.equal(parseQueueLine(rawWait({ worker: "a b" })), undefined); // ROLE_RE
  assert.equal(parseQueueLine(rawWait({ on: "-backend" })), undefined); // ROLE_RE
  assert.equal(parseQueueLine(rawWait({ worker: "*" })), undefined);
  assert.equal(parseQueueLine(rawWait({ on: "*" })), undefined);
});

test("wait is refused for bad or missing dir, by and ts", () => {
  assert.equal(parseQueueLine(JSON.stringify({ t: "wait", worker: "tests", on: "backend", text: "ok", by: "worker", ts: 1 })), undefined); // dir missing
  assert.equal(parseQueueLine(rawWait({ dir: "relative" })), undefined);
  assert.equal(parseQueueLine(rawWait({ dir: "/home/k/my proj" })), undefined);
  assert.equal(parseQueueLine(rawWait({ by: "server" })), undefined);
  assert.equal(parseQueueLine(rawWait({ ts: -1 })), undefined);
  assert.equal(parseQueueLine(rawWait({ ts: 1.5 })), undefined);
});

test("wait accepts exactly 80 chars and every allowed punctuation char", () => {
  const eighty = "a".repeat(80);
  assert.deepEqual(parseQueueLine(rawWait({ text: eighty })), wait({ text: eighty }));
  const punct = ".,:;'()/+_- space";
  assert.deepEqual(parseQueueLine(rawWait({ text: punct })), wait({ text: punct }));
});

test("wait extra keys are dropped; the parsed event has exactly the 7 known keys", () => {
  const got = parseQueueLine(rawWait({ extra: 1, junk: "x" }));
  assert.deepEqual(got, wait({ text: "ok" }));
  assert.deepEqual(Object.keys(got!).sort(), ["by", "dir", "on", "t", "text", "ts", "worker"]);
});

test("resume is refused for star, missing worker and a bad role", () => {
  assert.equal(parseQueueLine(JSON.stringify({ t: "resume", worker: "*" })), undefined);
  assert.equal(parseQueueLine(JSON.stringify({ t: "resume" })), undefined);
  assert.equal(parseQueueLine(JSON.stringify({ t: "resume", worker: "a b" })), undefined);
});

// --- foldQueue -------------------------------------------------------------------------

test("foldQueue: last wait per worker wins (keyed by worker)", () => {
  const s = foldQueue(log(wait({ text: "first", ts: 2 }), wait({ text: "second", ts: 3 })));
  assert.deepEqual([...s.waits], [["tests", { on: "backend", text: "second", dir: "/home/k/proj", by: "worker", ts: 3 }]]);
});

test("foldQueue: resume clears that worker's wait", () => {
  const s = foldQueue(log(wait(), resume()));
  assert.equal(s.waits.size, 0);
});

test("foldQueue: an applied sent of that worker's entry clears the wait", () => {
  const s = foldQueue(log(add({ id: "aaaaaa01", worker: "tests" }), wait(), { t: "sent", id: "aaaaaa01", ts: 10 }));
  assert.equal(s.waits.size, 0);
  assert.equal(s.entries[0]!.sentAt, 10);
});

test("foldQueue: a sent with an unknown id does NOT clear the wait", () => {
  const s = foldQueue(log(wait(), { t: "sent", id: "bbbbbb02", ts: 10 }));
  assert.equal(s.waits.has("tests"), true);
});

test("foldQueue: a second sent of the same id does not clear a newer wait", () => {
  const s = foldQueue(log(
    add({ id: "aaaaaa01", worker: "tests" }),
    { t: "sent", id: "aaaaaa01", ts: 1 },
    wait({ text: "new wait", ts: 2 }),
    { t: "sent", id: "aaaaaa01", ts: 3 },
  ));
  assert.equal(s.entries[0]!.sentAt, 1);
  assert.equal(s.waits.get("tests")?.text, "new wait");
});

test("foldQueue: done of that worker clears the wait even with no matching entry", () => {
  const s = foldQueue(log(wait(), { t: "done", task: "nomatch", worker: "tests", by: "worker", ts: 5 }));
  assert.equal(s.waits.size, 0);
});

test("foldQueue: a wait of worker B does not clear A's", () => {
  const s = foldQueue(log(wait({ worker: "tests", on: "backend", text: "A waits" }), wait({ worker: "backend", on: "tests", text: "B waits" })));
  assert.equal(s.waits.get("tests")?.text, "A waits");
  assert.equal(s.waits.get("backend")?.text, "B waits");
});

test("foldQueue: a log without waits gives an empty map and unchanged skipped", () => {
  const s = foldQueue(log(add()));
  assert.equal(s.waits.size, 0);
  assert.equal(s.skipped, 0);
});

test("foldQueue: a bad wait line adds 1 to skipped; a bad resume line counts too", () => {
  const s = foldQueue(rawWait({ text: "<bad>" }) + "\n");
  assert.equal(s.skipped, 1);
  assert.equal(s.waits.size, 0);
  const r = foldQueue(JSON.stringify({ t: "resume", worker: "*" }) + "\n");
  assert.equal(r.skipped, 1);
});

test("foldQueue: an unterminated last wait line is ignored and not counted", () => {
  const s = foldQueue(rawWait({ text: "in flight" }).trimEnd()); // no trailing newline
  assert.equal(s.waits.size, 0);
  assert.equal(s.skipped, 0);
  const s2 = foldQueue(rawWait({ text: "applied" }) + "\n" + rawWait({ text: "in flight" }).trimEnd());
  assert.equal(s2.waits.get("tests")?.text, "applied");
  assert.equal(s2.skipped, 0);
});
