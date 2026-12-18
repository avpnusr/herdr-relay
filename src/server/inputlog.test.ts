import { test } from "node:test";
import assert from "node:assert/strict";
import { createInputLog, INPUTLOG_MAX } from "./inputlog.ts";

test("never seen is -Infinity; touch records the fake clock; a second touch updates it", () => {
  let t = 1000;
  const log = createInputLog(() => t);
  assert.equal(log.at("s", "w1:p1"), -Infinity);
  log.touch("s", "w1:p1");
  assert.equal(log.at("s", "w1:p1"), 1000);
  t = 2500;
  log.touch("s", "w1:p1");
  assert.equal(log.at("s", "w1:p1"), 2500);
});

test("keys are separate per (session, pane)", () => {
  let t = 10;
  const log = createInputLog(() => t);
  log.touch("s1", "w1:p1");
  t = 20;
  log.touch("s2", "w1:p1");
  t = 30;
  log.touch("s1", "w1:p2");
  assert.equal(log.at("s1", "w1:p1"), 10);
  assert.equal(log.at("s2", "w1:p1"), 20);
  assert.equal(log.at("s1", "w1:p2"), 30);
});

test("INPUTLOG_MAX is 512 and the 513th distinct key evicts the oldest", () => {
  assert.equal(INPUTLOG_MAX, 512);
  let t = 0;
  const log = createInputLog(() => ++t);
  for (let i = 0; i < 512; i++) log.touch("s", "p" + i);
  assert.equal(log.at("s", "p0"), 1);
  log.touch("s", "p512");
  assert.equal(log.at("s", "p512"), 513);
  assert.equal(log.at("s", "p0"), -Infinity, "the oldest key was evicted");
  assert.equal(log.at("s", "p1"), 2, "the next oldest survives");
  assert.equal(log.at("s", "p511"), 512);
});

test("a re-touched key becomes youngest and survives the eviction", () => {
  let t = 0;
  const log = createInputLog(() => ++t);
  for (let i = 0; i < 512; i++) log.touch("s", "p" + i);
  t = 100000;
  log.touch("s", "p0"); // youngest again
  log.touch("s", "p512"); // 513th distinct: evicts p1, not p0
  assert.equal(log.at("s", "p0"), 100001);
  assert.equal(log.at("s", "p1"), -Infinity);
  assert.equal(log.at("s", "p512"), 100002);
});
