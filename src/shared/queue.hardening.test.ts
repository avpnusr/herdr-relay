// lc67 b6b: log/parser/title hardening tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeQueueEvent, foldQueue, parseQueueLine, type QueueEvent } from "./queue.ts";
import { SUMMARY_RE, TITLE_RE, isAssignFrom, isSummary, isTitle } from "./queueassign.ts";
import { buildAssignments } from "./assignview.ts";
import { buildWorkers, parseQueueAnswer } from "./queueview.ts";

test("hand-written add for worker lead with title builds the entry but NO assign; answer stays parseable", () => {
  const raw = '{"t":"add","id":"0000000a","worker":"lead","brief":"/p/.herdr-team/briefs/a.md","task":"a","dir":"/p","by":"lead","ts":1,"title":"x"}';
  const q = foldQueue(raw + "\n");
  assert.equal(q.entries.length, 1);
  assert.equal(q.entries[0]!.worker, "lead");
  assert.deepEqual(q.assigns, []);
  assert.deepEqual(buildAssignments(q), []);
  const answer = { state: "ok" as const, holdAll: false, skipped: 0, workers: buildWorkers(q, {}) };
  assert.notEqual(parseQueueAnswer(JSON.parse(JSON.stringify(answer))), undefined);
});

test("isTs capped at the JS Date range 8.64e15 on add/assign/done/wait/sent", () => {
  const MAX = 8_640_000_000_000_000;
  const events: Array<Extract<QueueEvent, { ts: number }>> = [
    { t: "add", id: "0000000a", worker: "backend", brief: "/p/.herdr-team/briefs/a.md", task: "a", dir: "/p", by: "lead", ts: 0 },
    { t: "assign", id: "0000000b", task: "a", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir: "/p", ts: 0 },
    { t: "done", task: "a", worker: "backend", by: "worker", ts: 0 },
    { t: "wait", worker: "backend", on: "tests", text: "x", dir: "/p", by: "worker", ts: 0 },
    { t: "sent", id: "0000000a", ts: 0 },
  ];
  for (const e of events) {
    assert.equal(parseQueueLine(encodeQueueEvent({ ...e, ts: 9_000_000_000_000_000 })), undefined, `${e.t} 9e15`);
    assert.equal(parseQueueLine(encodeQueueEvent({ ...e, ts: MAX + 1 })), undefined, `${e.t} max+1`);
    assert.deepEqual(parseQueueLine(encodeQueueEvent({ ...e, ts: MAX })), { ...e, ts: MAX }, `${e.t} max`);
  }
});

test("invisible fill characters refused in TITLE_RE / SUMMARY_RE; café and Hangul/Han titles accepted", () => {
  const fills = ["\u115F", "\u1160", "\u3164", "\uFFA0"];
  for (const ch of fills) {
    assert.equal(TITLE_RE.test(ch), false, `TITLE alone U+${ch.codePointAt(0)!.toString(16)}`);
    assert.equal(TITLE_RE.test(`a${ch}b`), false);
    assert.equal(isTitle(ch), false);
    assert.equal(isTitle(`Fix ${ch} it`), false);
    assert.equal(SUMMARY_RE.test(ch), false);
    assert.equal(SUMMARY_RE.test(`sum ${ch} mary`), false);
    assert.equal(isSummary(ch), false);
  }
  for (const ok of ["Fix café", "고쳐 주세요", "漢字のタスク"]) {
    assert.equal(isTitle(ok), true, ok);
    assert.equal(isSummary(ok), true, ok);
  }
});

test("isAssignFrom matches the parser predicate (lead or lowercase ROLE_RE)", () => {
  for (const ok of ["lead", "backend", "herdr-relay.backend", "architect"]) assert.equal(isAssignFrom(ok), true, ok);
  for (const bad of ["Lead", "BACKEND", "Backend", "a b", "", "__proto__", null, 5]) assert.equal(isAssignFrom(bad), false, String(bad));
});
