// [lc56-q6a] house source-check style: the server wiring of the worker queue is pinned as text, because starting
// the real server in a test is out of scope. Each assertion names ONE thing that must not silently disappear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");

test("source check: main.ts creates the worker queue from ./workerqueue.ts with queueDir(homedir())", () => {
  assert.match(src, /import \{ createWorkerQueue \} from "\.\/workerqueue\.ts";/);
  assert.match(src, /createWorkerQueue\(/);
  assert.match(src, /dir: queueDir\(homedir\(\)\)/);
});

test("source check: the queue deps read the budget pause and the container reach", () => {
  assert.match(src, /pausedSessions: \(\) => budgetService\.pausedSessions\(\)/);
  assert.match(src, /isContainer: \(n: string\) => containers\?\.reachOf\(n\) !== undefined/);
});

test("source check: the queue service is started right after the budget warm", () => {
  const warmAt = src.indexOf("budgetService.warm()");
  const startAt = src.indexOf("workerQueue.start()");
  assert.ok(warmAt >= 0 && startAt > warmAt, "workerQueue.start() follows budgetService.warm()");
});

test("source check: stop() stops and closes the queue service BEFORE the hub closes", () => {
  const stopBody = src.slice(src.indexOf("const stop = async () =>"));
  assert.match(stopBody, /stopWorkerQueue\(\)/);
  const stopAt = stopBody.indexOf("stopWorkerQueue();");
  const closeAt = stopBody.indexOf("workerQueue.close();");
  const hubAt = stopBody.indexOf("hub.close()");
  assert.ok(stopAt >= 0 && closeAt > stopAt, "stopWorkerQueue() then workerQueue.close()");
  assert.ok(hubAt > closeAt, "the queue closes before the hub");
});

// [lc58-n4] the lead notice input log: one instance, three places
test("source check: ONE input log feeds the stream manager, the ws server and the queue service", () => {
  assert.equal(src.match(/createInputLog\(Date\.now\)/g)?.length, 1);
  assert.match(src, /createStreamManager\(\{[^}]*onInput: \(s, p\) => inputLog\.touch\(s, p\)/);
  assert.match(src, /server = createServer\(\{ inputLog,/);
  const q = src.slice(src.indexOf("createWorkerQueue({"));
  assert.match(q.slice(0, q.indexOf("});")), /\binputLog,/);
});

// [lc59-q6] the read-only queue page view wired into the server
test("source check: main.ts creates the queue view and passes it into createServer", () => {
  assert.match(src, /import \{ createQueueView \} from "\.\/queueview\.ts";/);
  assert.match(src, /createQueueView\(\{[^}]*dir: queueDir\(homedir\(\)\)/);
  assert.match(src, /server = createServer\(\{[^}]*\bqueue: queueView,/);
});
