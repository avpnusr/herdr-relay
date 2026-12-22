// E2E of the queue WAITS on the wire [lc62 W1.6] (plan docs/superpowers/plans/2026-12-18-team-room.md, task W1.6).
// The answer is read through the REAL websocket (`queue.get` -> `{t:"queue", ...}`), not through a page: the waits are a wire feature.
// The fixture, the planted log and the ws helpers are COPIED from tests/e2e/queuepage.test.ts (that file is not edited).
// The app runs with HOME = h.home (a TEMP dir), so its queue dir is <h.home>/.local/share/herdr-webui/queue and NOTHING of the real home is touched (asserted in after()).
// The queue log is PLANTED: <queue dir>/<session>.jsonl with the real line format (src/shared/queue.ts).
// A wait line: {"t":"wait","worker":...,"on":...,"text":...,"dir":<project dir>,"by":"lead"|"worker","ts":<ms>}; a resume line: {"t":"resume","worker":...}.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanEnv, rawClient, sleep, startHarness, throwawayName, waitUntil, type Harness, type RawClient } from "./harness.ts";
import { appendQueue } from "../../src/server/queuefile.ts";
import { encodeQueueEvent, type QueueBy } from "../../src/shared/queue.ts";
import { parseQueueAnswer } from "../../src/shared/queueview.ts";

const MIN = 60_000;
const REAL_QUEUE_DIR = join(homedir(), ".local", "share", "herdr-webui", "queue");
const realQueueDirBefore = existsSync(REAL_QUEUE_DIR);

let h: Harness;
let ctl: RawClient; // the app's own connection: it asks the queue view and reads the answers
const sessionNames: string[] = [];
let f: Fixture; // the session of the cases (with the worker pane)

before(async () => {
  h = await startHarness();
  ctl = await rawClient(h);
  f = await createFixture("qw");
});
after(async () => {
  ctl?.close();
  await h?.stop();
  // nothing was written outside the harness home: the REAL queue dir is exactly as before
  assert.equal(existsSync(REAL_QUEUE_DIR), realQueueDirBefore, "the real home was touched");
  const files = existsSync(REAL_QUEUE_DIR) ? readdirSync(REAL_QUEUE_DIR) : [];
  for (const n of sessionNames) assert.equal(files.includes(`${n}.jsonl`), false, "the real queue dir was touched");
});

// ---- the fixture (copied from queuepage.test.ts) ---------------------------------------------------------------------------------

interface Fixture {
  name: string; // the herdr session (the app created it)
  proj: string; // the realpath of the project dir (the team dir of state.json)
  leadPane: string; leadTerminal: string; // the lead pane (the stub pi)
  pane: string; terminal: string; // the worker pane (a pi agent named "backend")
  brief: (task: string) => string; // a brief path that does NOT exist
}

/** The queue dir of the app (its HOME is the harness home): 0700, real path. */
const queueDir = (): string => {
  const d = join(realpathSync(h.home), ".local", "share", "herdr-webui", "queue");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};

/** A new session through the app (its own PATH holds the stub pi) + a worker pane with a pi agent named "backend". */
async function createFixture(tag: string): Promise<Fixture> {
  const name = throwawayName(tag);
  sessionNames.push(name);
  const proj = realpathSync(h.mkdir(`proj-${tag}`));
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  ctl.send({ t: "session.new", name, cwd: proj });
  await waitUntil(`the session ${name} to be created`, () => ctl.msgs.some((m) => m.t === "session.progress" && m.name === name && m.step === "done"), 120_000);
  await waitUntil(`${name} to run`, () => h.sessionList()[name]?.running === true, 30_000);
  const panes = (JSON.parse(h.herdr(name, "pane", "list")) as { result: { panes: { pane_id: string; terminal_id: string }[] } }).result.panes;
  const lead = panes[0]!;
  const brief = (task: string): string => join(proj, ".herdr-team", "briefs", `${task}.md`);
  const pane = (JSON.parse(h.herdr(name, "pane", "split", lead.pane_id, "--direction", "right", "--no-focus")) as { result: { pane: { pane_id: string } } }).result.pane.pane_id;
  await waitUntil("the shell prompt of the new pane", () => /[$#] ?$/m.test(h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "6")), 30_000);
  const r = spawnSync(h.bin, ["--session", name, "agent", "start", "backend", "--kind", "pi", "--pane", pane, "--timeout", "30000"], { env: cleanEnv(), encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, `the worker agent did not start: ${r.stderr}${r.stdout}`);
  const agents = (JSON.parse(h.herdr(name, "agent", "list")) as { result: { agents: { name: string; pane_id: string; terminal_id: string }[] } }).result.agents;
  const agent = agents.find((a) => a.name === "backend");
  assert.ok(agent !== undefined, "herdr knows the worker agent backend");
  return { name, proj, leadPane: lead.pane_id, leadTerminal: lead.terminal_id, pane: agent.pane_id, terminal: agent.terminal_id, brief };
}

/** The state.json of the team: the panes, the terminal ids and the start time of the worker (the "relaunched" flag). */
function writeState(fx: Fixture, started?: number): void {
  const role: Record<string, unknown> = { pane: fx.pane, terminal: fx.terminal };
  if (started !== undefined) role.started = started;
  const p = join(fx.proj, ".herdr-team", "state.json");
  writeFileSync(p, JSON.stringify({ session: fx.name, dir: fx.proj, prefix: "lead", lead_pane: fx.leadPane, lead_terminal: fx.leadTerminal, roles: { backend: role } }, null, 2));
  chmodSync(p, 0o600);
}

// ---- the planted log ------------------------------------------------------------------------------------------------------------

const waitLine = (worker: string, on: string, text: string, dir: string, ts: number, by: QueueBy = "lead"): string =>
  encodeQueueEvent({ t: "wait", worker, on, text, dir, by, ts });
const addLine = (fx: Fixture, id: string, task: string, ts: number): string =>
  encodeQueueEvent({ t: "add", id, worker: "backend", brief: fx.brief(task), task, dir: fx.proj, by: "lead", ts });

/** Writes the queue log of the session (0600): the planted lines are the whole log. */
function plantLog(fx: Fixture, text: string): void {
  const p = join(queueDir(), `${fx.name}.jsonl`);
  writeFileSync(p, text, { mode: 0o600 });
  chmodSync(p, 0o600);
}

// ---- the answer over the wire ---------------------------------------------------------------------------------------------------

interface WaitView { worker: string; on: string; text: string; by: string; since: number }
interface Answer { t: string; session: string; state: string; holdAll: boolean; skipped: number; workers: unknown[]; waits?: WaitView[] }

/** Asks the queue view over the real websocket and returns the answer frame. */
async function ask(session = f.name): Promise<Answer> {
  const before = ctl.msgs.length;
  ctl.send({ t: "queue.get", session });
  await waitUntil("the queue answer", () => ctl.msgs.slice(before).some((m) => m.t === "queue" && m.session === session), 15_000);
  await sleep(300); // the 4/s window of queue.get: the next ask is not refused
  return ctl.msgs.slice(before).find((m) => m.t === "queue" && m.session === session) as unknown as Answer;
}

/** The answer without the frame keys (the client's strict parser sees only these). */
const body = (a: Answer): unknown => ({ state: a.state, holdAll: a.holdAll, skipped: a.skipped, workers: a.workers, ...(a.waits !== undefined ? { waits: a.waits } : {}) });

// ---- the cases -------------------------------------------------------------------------------------------------------------------

test("waits (a): a log with only a wait line answers ok with that wait and without any path, pane or terminal id", async () => {
  const ts = Date.now();
  writeState(f);
  plantLog(f, waitLine("reviewer", "backend", "need the api shape", f.proj, ts));
  const a = await ask();
  assert.equal(a.state, "ok", "a wait makes the answer ok");
  assert.deepEqual(a.waits, [{ worker: "reviewer", on: "backend", text: "need the api shape", by: "lead", since: ts }], "exactly the one wait");
  const frame = JSON.stringify(a);
  assert.equal(frame.includes(f.proj), false, "the project dir is not in the frame");
  assert.equal(frame.includes(f.pane), false, "the pane id is not in the frame");
  assert.equal(frame.includes(f.terminal), false, "the terminal id is not in the frame");
  assert.notEqual(parseQueueAnswer(body(a)), undefined, "the client accepts the answer");
});

test("waits (b): a resume line clears the wait: the answer has no waits key and the state is none again", async () => {
  const ts = Date.now();
  writeState(f);
  plantLog(f, waitLine("reviewer", "backend", "need the api shape", f.proj, ts));
  const first = await ask();
  assert.equal(first.waits?.length, 1, "the wait is there");
  assert.equal(appendQueue(queueDir(), f.name, { t: "resume", worker: "reviewer" }), "ok", "the resume line was written");
  const second = await ask();
  assert.equal("waits" in second, false, `the answer has no waits key: ${JSON.stringify(second)}`);
  assert.equal(second.state, "none", "the state is back to none");
  assert.equal(second.skipped, 0, "the resume line is a valid line");
});

test("waits (c): a wait of the worker is dropped when the worker was started after it, and kept when it was started before", async () => {
  const ts = Date.now() - 10 * MIN; // the wait is old
  const entry = addLine(f, "cccc0001", "old-one", ts - MIN);
  // the worker was started AFTER the wait: the wait is dropped (the relaunch rule)
  writeState(f, ts + MIN);
  plantLog(f, entry + waitLine("backend", "frontend", "need the api shape", f.proj, ts));
  const dropped = await ask();
  assert.equal(dropped.state, "ok", "the log has an entry");
  assert.equal(dropped.waits, undefined, `the wait is dropped: ${JSON.stringify(dropped.waits)}`);
  // the worker was started BEFORE the wait: the wait is live
  writeState(f, ts - MIN);
  plantLog(f, entry + waitLine("backend", "frontend", "need the api shape", f.proj, ts));
  const kept = await ask();
  assert.deepEqual(kept.waits, [{ worker: "backend", on: "frontend", text: "need the api shape", by: "lead", since: ts }], "the wait is kept");
});

test("waits (d): the hostile wait lines are skipped and counted, the valid wait stays", async () => {
  const ts = Date.now();
  writeState(f);
  const hostile = [
    waitLine("reviewer", "backend", "<b>x</b>", f.proj, ts),
    waitLine("reviewer", "backend", "\u001b[31m", f.proj, ts),
    waitLine("reviewer", "backend", "x".repeat(10_000), f.proj, ts),
    waitLine("reviewer", "backend", "line one\nline two", f.proj, ts),
  ];
  plantLog(f, hostile.join("") + waitLine("reviewer", "backend", "a real reason", f.proj, ts));
  const a = await ask();
  assert.equal(a.skipped, 4, "the four hostile lines are counted as skipped");
  assert.deepEqual(a.waits, [{ worker: "reviewer", on: "backend", text: "a real reason", by: "lead", since: ts }], "only the valid wait is reported");
  assert.notEqual(parseQueueAnswer(body(a)), undefined, "the answer stays valid");
});

test("waits (e): an old-format log (entries only) answers without a waits key", async () => {
  writeState(f);
  plantLog(f, addLine(f, "dddd0001", "old-one", Date.now()));
  const a = await ask();
  assert.equal(a.state, "ok", "the entry makes the answer ok");
  assert.deepEqual(Object.keys(a).sort(), ["holdAll", "session", "skipped", "state", "t", "workers"], "no waits key in the frame");
});

test("waits (f): 17 waits: at most 16 in the answer, sorted by worker", async () => {
  const ts = Date.now();
  const roles = Array.from({ length: 17 }, (_, i) => `w${String(i + 1).padStart(2, "0")}`);
  plantLog(f, roles.map((r) => waitLine(r, "backend", "need the api shape", f.proj, ts)).join(""));
  const a = await ask();
  assert.equal(a.waits?.length, 16, "the cap is 16 waits");
  const workers = a.waits!.map((w) => w.worker);
  assert.deepEqual(workers, [...workers].sort(), "the waits are sorted by worker");
  assert.deepEqual(workers, roles.slice(0, 16), "the first 16 by name");
});

test("waits (g): a wait whose team file is missing is still reported (no throw, the state is ok)", async () => {
  const ts = Date.now();
  const dir = realpathSync(h.mkdir("no-team"));
  plantLog(f, waitLine("reviewer", "backend", "need the api shape", dir, ts));
  const a = await ask();
  assert.equal(a.state, "ok", "the answer is ok");
  assert.deepEqual(a.waits, [{ worker: "reviewer", on: "backend", text: "need the api shape", by: "lead", since: ts }], "the wait is reported without a team file");
});

test("waits (h): the queue.get has its own 4/s window: a burst is refused, after a pause it answers again", async () => {
  const c = await rawClient(h); // a connection of its own: the window is per connection
  try {
    for (let i = 0; i < 20; i++) c.send({ t: "queue.get", session: f.name });
    await waitUntil("the limit error", () => c.msgs.some((m) => m.t === "error" && m.code === "limit" && m.ref === "queue.get"), 15_000);
    const answers = c.msgs.filter((m) => m.t === "queue").length;
    assert.ok(answers < 20, `the window refused the extra asks (${answers} answers of 20)`);
    await sleep(1200); // the window is over
    const before = c.msgs.length;
    c.send({ t: "queue.get", session: f.name });
    await waitUntil("the answer after the window", () => c.msgs.slice(before).some((m) => m.t === "queue"), 15_000);
  } finally {
    c.close();
  }
});
