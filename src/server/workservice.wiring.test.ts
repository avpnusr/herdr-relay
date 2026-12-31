// [lc98-w4e] source checks for the running-server wiring of the work service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
const http = readFileSync(new URL("./http.ts", import.meta.url), "utf8");
const ws = readFileSync(new URL("./ws-handler.ts", import.meta.url), "utf8");

test("main.ts builds one work service over the live+history queue, work store and team record", () => {
  assert.match(main, /import \{ createWorkService \} from "\.\/workservice\.ts";/);
  assert.match(main, /const workStore = createWorkStore\(\{ dir: workDir\(homedir\(\)\) \}\)/);
  assert.match(main, /const queueHistory = createQueueHistory\(\{ dir: queueDir\(homedir\(\)\) \}\)/);
  const w = main.slice(main.indexOf("const works = createWorkService({"));
  const body = w.slice(0, w.indexOf("});"));
  for (const dep of ["dir: queueDir(homedir())", "workDir: workDir(homedir())", "work: workStore", "history: queueHistory",
    "...agentWorkHooks(() => agentRuntime)", "record:", "isContainer:", "paused:", "pausedSessions:", "promptLimiter: workPromptLimiter", "waitingOf:", "ideas:", "now: Date.now", "audit:"]) {
    assert.ok(body.includes(dep), `work service dep ${dep}`);
  }
});

test("main.ts hands briefCheck and the tick hook to the worker queue, and works/artifacts to the server", () => {
  const q = main.slice(main.indexOf("const workerQueue = createWorkerQueue({"));
  const qb = q.slice(0, q.indexOf("});"));
  assert.match(qb, /briefCheck: \(session, entry\) => works\.briefCheck\(session, entry\)/);
  assert.match(qb, /onTick: \(live\) => \{\s*works\.tick\(live\);\s*agentRuntime\?\.tick\(\);/);
  assert.match(main, /server = createServer\(\{[^}]*\bworks,/);
  assert.match(main, /artifacts: \{ workDir: workDir\(homedir\(\)\), lookup: \(s, a, rev, idx\) => works\.artifactLookup\(s, a, rev, idx\) \}/);
  assert.match(main, /promptLimiter: workPromptLimiter/);
});

test("http.ts creates one work write limiter from WORK_WRITES_PER_* and passes works + limiter to every connection", () => {
  assert.match(http, /createSettingsLimiter\(\{ now, perSec: WORK_WRITES_PER_SEC, perMin: WORK_WRITES_PER_MIN \}\)/);
  assert.match(http, /workWritesLimiter/);
  assert.match(http, /deps\.works/);
  assert.match(ws, /ctx\.workWritesLimiter\.take\(ctx\.browserFp\)/);
  assert.match(ws, /ctx\.works\.recordDecision\(m\.session, a\.id, a\.text/);
});

test("[lc113-a1] main.ts wires queueView decided to works.decided, not owner input or lead work", () => {
  const q = main.slice(main.indexOf("const queueView = createQueueView({"));
  const body = q.slice(0, q.indexOf("});"));
  assert.match(body, /decided: \(s\) => works\.decided\(s\)/);
  assert.equal(body.includes("inputAt"), false, "owner input no longer clears questions");
  assert.equal(body.includes("startedAt"), false);
});


test("[lc113-a2] main.ts wires decisionAlerts to the push service, quiet gate, views, budget, ignore list and notifier", () => {
  assert.match(main, /import \{ createDecisionAlerts \} from "\.\/decisionalerts\.ts";/);
  const a = main.slice(main.indexOf("decisionAlerts = createDecisionAlerts({"));
  const ab = a.slice(0, a.indexOf("});"));
  for (const dep of ["settings", "quietReason", "budget: pushBudget", "views", "deliver: (a) => { push.deliverDecision(a); }",
    "questionPushed: (session, askedAt) => notifier?.questionPushed(session, askedAt)", "now: Date.now", "watch:"]) {
    assert.ok(ab.includes(dep), `decision alerts dep ${dep}`);
  }
  assert.match(ab, /watch: \(n\) => !cfg\.alertIgnoreSessions\.some\(\(p\) => n\.startsWith\(p\)\)/);
  assert.match(main, /decisionAlerts !== undefined \? \{ decisionAlerts \} : \{\}/);
});

test("[lc130-n] main passes hideSessions into the work service; ws-handler subscribes needs.sub and cleans it on close and logout", () => {
  const w = main.slice(main.indexOf("const works = createWorkService({"));
  const body = w.slice(0, w.indexOf("});"));
  assert.match(body, /hideSessions: cfg\.hideSessions/);
  assert.match(ws, /case "needs\.sub":/);
  assert.match(ws, /ctx\.works\.subscribeNeeds\(/);
});
