// [lc59 F3] The queue page: the pure sentences (pageView) and source-text checks of QueuePage.tsx / app.css (tsx cannot load under node; the repo has no DOM render harness).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { EntryView, QueueAnswer, QueueWorkerView } from "../../src/shared/queueview.ts";
import { stripComments } from "./colortest.ts";
import { pageView } from "./queuepage.ts";

const MIN = 60_000;
const NOW = 10_000_000_000;
const ent = (id: string, task: string, o: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 5 * MIN, ...o });
const worker = (o: Partial<QueueWorkerView> = {}): QueueWorkerView => ({ worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...o });
const ans = (workers: QueueWorkerView[], o: Partial<QueueAnswer> = {}): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers, ...o });
const one = (o: Partial<QueueWorkerView> = {}, a: Partial<QueueAnswer> = {}) => pageView(ans([worker(o)], a), "idle", NOW).blocks[0]!;

test("no answer yet: Loading... while waiting or idle, 'No answer from the server.' for noanswer; never blocks", () => {
  assert.deepEqual(pageView(undefined, "waiting", NOW), { notes: [], blocks: [], message: "Loading..." });
  assert.equal(pageView(undefined, "idle", NOW).message, "Loading...");
  assert.deepEqual(pageView(undefined, "noanswer", NOW), { notes: [], blocks: [], message: "No answer from the server." });
});

test("the answer states and an empty list have their own sentence and no blocks", () => {
  const m = (state: QueueAnswer["state"]) => pageView(ans([], { state }), "idle", NOW);
  assert.equal(m("container").message, "The queue is not available for container sessions.");
  assert.equal(m("unknown").message, "This session is not running, so there is no queue to show.");
  assert.equal(m("none").message, "No queue yet.");
  assert.equal(m("too_large").message, "The queue log is too large to show.");
  assert.equal(m("ok").message, "No queue yet.", "ok with no workers");
  for (const s of ["container", "unknown", "none", "too_large", "ok"] as const) assert.deepEqual(m(s).blocks, [], s);
  assert.equal(pageView(ans([worker()]), "idle", NOW).message, undefined, "workers shown: no message");
});

test("notes: skipped and holdAll (for ok and none), literal line(s)", () => {
  assert.deepEqual(pageView(ans([worker()], { skipped: 3, holdAll: true }), "idle", NOW).notes, ["3 unreadable line(s) in the queue log were skipped.", "All workers are held."]);
  assert.deepEqual(pageView(ans([worker()]), "idle", NOW).notes, []);
  assert.deepEqual(pageView(ans([], { state: "none", skipped: 1 }), "idle", NOW).notes, ["1 unreadable line(s) in the queue log were skipped."]);
  assert.deepEqual(pageView(ans([], { state: "none", holdAll: true }), "idle", NOW).notes, ["All workers are held."]);
});

test("noanswer with an answer on screen: the stale note comes FIRST, blocks unchanged; waiting and idle never add it", () => {
  const STALE = "No answer from the server; showing the last answer.";
  const a = ans([worker()], { skipped: 2, holdAll: true });
  const stale = pageView(a, "noanswer", NOW);
  assert.deepEqual(stale.notes, [STALE, "2 unreadable line(s) in the queue log were skipped.", "All workers are held."]);
  assert.deepEqual(stale.blocks, pageView(a, "idle", NOW).blocks);
  assert.equal(stale.message, undefined);
  for (const st of ["waiting", "idle"] as const) assert.ok(!pageView(a, st, NOW).notes.includes(STALE), st);
  assert.deepEqual(pageView(ans([worker()]), "noanswer", NOW).notes, [STALE]);
  assert.deepEqual(pageView(ans([], { state: "none" }), "noanswer", NOW), { notes: [STALE], blocks: [], message: "No queue yet." }, "the state sentence stays under the note");
});

test("the pane sentence and the status word (only with pane ok); the held flag", () => {
  assert.deepEqual(one({ pane: "ok", status: "working" }), { worker: "backend", held: false, pane: "agent running", status: "working", warnings: [], queued: [] });
  assert.equal(one({ pane: "ok" }).status, undefined);
  assert.equal(one({ pane: "absent" }).pane, "agent not running");
  assert.equal(one({ pane: "duplicate" }).pane, "two agent panes");
  assert.equal(one({ pane: "unknown" }).pane, "agent unknown");
  assert.equal(one({ pane: "absent", status: "idle" }).status, undefined, "never a status without an ok pane");
  assert.equal(one({ held: true }).held, true);
});

test("running: 'sent N min ago, waiting for done', 'just now' under a minute, dropped, hours", () => {
  assert.deepEqual(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 12 * MIN }) }).running, { task: "t1", text: "sent 12 min ago, waiting for done" });
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 20_000 }) }).running?.text, "sent just now, waiting for done");
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 125 * MIN }) }).running?.text, "sent 2 h 5 min ago, waiting for done");
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - MIN, dropped: true }) }).running?.text, "dropped; the worker may still have it");
});

test("warnings: relaunched only when true; absent + running adds the lost warning; neither without a running entry", () => {
  const run = ent("aaaaaaaa", "t1", { sentAt: NOW - MIN });
  const R = "This worker was restarted after this brief was sent; it may not have it.";
  const L = "worker not running; this brief may be lost";
  assert.deepEqual(one({ running: run, relaunched: true }).warnings, [R]);
  assert.deepEqual(one({ running: run, relaunched: false }).warnings, []);
  assert.deepEqual(one({ running: run, pane: "absent" }).warnings, [L]);
  assert.deepEqual(one({ running: run, pane: "absent", relaunched: true }).warnings, [L, R]);
  assert.deepEqual(one({ pane: "absent" }).warnings, [], "absent but nothing running");
  assert.deepEqual(one({ running: run, pane: "duplicate" }).warnings, []);
});

test("queued lines: 'added N min ago' / 'added just now'; more only when queuedCount > shown; no more at equal", () => {
  const q = [ent("aaaaaaaa", "t1", { addedAt: NOW - 5 * MIN }), ent("bbbbbbbb", "t2", { addedAt: NOW - 1000 })];
  assert.deepEqual(one({ queued: q, queuedCount: 2 }).queued, [{ id: "aaaaaaaa", task: "t1", text: "added 5 min ago" }, { id: "bbbbbbbb", task: "t2", text: "added just now" }]);
  assert.equal(one({ queued: q, queuedCount: 2 }).more, undefined);
  assert.equal(one({ queued: q, queuedCount: 1 }).more, undefined);
  const twenty = Array.from({ length: 20 }, (_, i) => ent(`${String(i).padStart(8, "0")}`, `t${i}`));
  assert.equal(one({ queued: twenty, queuedCount: 25 }).more, "and 5 more");
  assert.equal(one({ queued: twenty, queuedCount: 20 }).more, undefined);
});

test("done: nothing at 0; 'finished N' alone without entries; with the newest (first) entry's task and age", () => {
  assert.equal(one({ doneCount: 0 }).done, undefined);
  assert.equal(one({ doneCount: 4 }).done, "finished 4");
  const d = [ent("aaaaaaaa", "newest", { doneAt: NOW - 3 * MIN }), ent("bbbbbbbb", "older", { doneAt: NOW - 90 * MIN })];
  assert.equal(one({ doneCount: 7, done: d }).done, "finished 7, latest: newest, 3 min ago");
  assert.equal(one({ doneCount: 1, done: [ent("aaaaaaaa", "x", { doneAt: NOW - 5 })] }).done, "finished 1, latest: x, just now");
});

test("a valid but odd-looking task id passes through untouched", () => {
  const b = one({ running: ent("aaaaaaaa", "a.b-c_1", { sentAt: NOW }), queued: [ent("bbbbbbbb", "X.9_z")], queuedCount: 1, doneCount: 1, done: [ent("cccccccc", "q-1", { doneAt: NOW })] });
  assert.equal(b.running?.task, "a.b-c_1");
  assert.equal(b.queued[0]?.task, "X.9_z");
  assert.match(b.done!, /latest: q-1,/);
});

test("the answer is not mutated and blocks keep the worker order", () => {
  const a = ans([worker({ worker: "backend" }), worker({ worker: "tests", held: true })]);
  const before = JSON.stringify(a);
  assert.deepEqual(pageView(a, "idle", NOW).blocks.map((b) => b.worker), ["backend", "tests"]);
  assert.equal(JSON.stringify(a), before);
});

// ---- source pins ----
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const page = read("QueuePage.tsx");
const css = stripComments(read("app.css"));

test("QueuePage.tsx: loop in an effect keyed by [session], the session guard, no raw HTML, no style, no button, the test ids", () => {
  assert.match(page, /useEffect\(\(\) => startQueue\(session\), \[session\]\)/);
  assert.match(page, /cur\?\.session === session/);
  assert.doesNotMatch(page, /dangerouslySetInnerHTML|innerHTML/);
  assert.doesNotMatch(page, /\sstyle=/);
  assert.doesNotMatch(page, /<button/);
  assert.doesNotMatch(page, /role="alert"/, "a standing fact on a page the user opened, not an interruption");
  assert.match(page, /role="status"/);
  assert.doesNotMatch(page, /Date\.now/);
  assert.match(page, /nowMs\(\)/);
  for (const id of ['"queue-page"', '"queue-message"']) assert.ok(page.includes(`data-testid=${id}`), id);
  for (const id of ["queue-worker-${", "queue-relaunched-${", "queue-lost-${"]) assert.ok(page.includes(id), id);
  assert.match(page, /<span class="queue-task" dir="auto">\{\w+\.task\}<\/span>/);
});

test("app.css: the queue page rules exist, use existing tokens only, and never define a custom property", () => {
  for (const sel of [".queue-page", ".queue-worker", ".queue-warning", ".queue-held", ".queue-list", ".queue-task", ".queue-age"]) assert.ok(css.includes(`${sel} {`) || css.includes(`${sel}{`), sel);
  assert.match(css, /\.queue-worker\s*{[^}]*border:\s*1px solid var\(--line-strong\)/);
  assert.match(css, /\.queue-task\s*{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.queue-age\s*{[^}]*color:\s*var\(--muted\)/);
  assert.equal((css.match(/^\s*--queue/gm) ?? []).length, 0);
});

test("QueuePage.tsx says so when a worker has nothing running or queued", () => {
  const src = readFileSync(new URL("./QueuePage.tsx", import.meta.url), "utf8");
  assert.match(src, /w\.running === undefined && w\.queued\.length === 0 && <p class="queue-empty">Nothing running or queued\.<\/p>/);
  assert.match(src, /status: \{w\.status\}/);
});
