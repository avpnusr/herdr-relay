// lc98-x5: queue log rotation on the existing worker-queue tick.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, writeSync, constants as fsConst } from "node:fs";
import { join } from "node:path";
import { appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { ROTATE_AT, ROTATE_MIN_GAIN, archiveDir, rotateQueue, type RotateResult } from "./queuerotate.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { readQueue } from "./queuefile.ts";
import { paneGen } from "./hub.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
});

function mk() {
  const root = realpathSync(tmpDir("x5-rot-"));
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "t1.md"), "# t1\n", { mode: 0o600 });
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" } },
  }), { mode: 0o600 });
  const members = [member("backend"), member("frontend")];
  const rec = {
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend", "frontend"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [],
  } as unknown as TeamRecord;
  assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null, "fixture record valid");
  const mkRecord = (session: string): void => {
    const dir = join(root, "teams", session);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "record.json"), JSON.stringify({ ...rec, session }), { mode: 0o600 });
  };
  mkRecord("shop");
  const pane = (id: string, agentName: string, terminal: string): PaneNode => ({
    paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName, status: "idle",
    gen: paneGen(terminal), since: NOW - 120_000, cwd: proj, title: id,
  });
  const tree: SessionTree = {
    name: "shop", instance: "I1", workspaces: [],
    panes: { "w1:p1": pane("w1:p1", "lead", "term_lead"), "w1:p5": pane("w1:p5", "backend", "term_b") },
  };
  const fx = {
    root, qdir, proj, now: NOW, mkRecord, tree,
    sessions: [{ name: "shop", state: "running" }] as { name: string; state: string }[],
    prompts: [] as string[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    rotateCalls: [] as string[],
    rotate: undefined as ((dir: string, session: string) => RotateResult) | undefined,
  };
  const logPath = join(qdir, "shop.jsonl");
  assert.equal(appendQueue(qdir, "shop", {
    t: "add", id: "aaaa0001", worker: "backend", brief: join(proj, ".herdr-team", "briefs", "t1.md"),
    task: "t1", dir: proj, by: "lead", ts: NOW, title: "Task t1",
  }), "ok");
  return Object.assign(fx, { logPath });
}
type Fx = ReturnType<typeof mk>;

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => ({
  dir: fx.qdir,
  hub: {
    sessions: () => fx.sessions,
    tree: (name) => name === "shop" ? fx.tree : undefined,
    screen: async () => "──────────\n\n──────────",
    prompt: async (_name, _pane, _i, _g, text) => { fx.prompts.push(text); },
  } satisfies QueueHub,
  now: () => fx.now,
  isContainer: () => false,
  pausedSessions: () => new Set<string>(),
  audit: (event, fields) => fx.audits.push({ event, fields }),
  rotate: (dir, session) => {
    fx.rotateCalls.push(session);
    return fx.rotate === undefined ? { result: "below" } : fx.rotate(dir, session);
  },
  ...over,
});

test("[lc98-x5][af2] tick rotates every running session whose record is missing or usable; busy retries on the next tick with no audit", async () => {
  const fx = mk();
  fx.mkRecord("stopped");
  mkdirSync(join(fx.root, "teams", "broken"), { recursive: true, mode: 0o700 });
  writeFileSync(join(fx.root, "teams", "broken", "record.json"), "not a record", { mode: 0o600 });
  fx.sessions = [{ name: "shop", state: "running" }, { name: "other", state: "running" }, { name: "broken", state: "running" }, { name: "stopped", state: "stopped" }];
  let busy = true;
  fx.rotate = () => busy ? { result: "busy" } : { result: "below" };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.deepEqual(fx.rotateCalls, ["other", "shop"], "a session without a team record grows a log too; an unusable record stops it");
  assert.equal(JSON.stringify(fx.audits).includes("queue_rotate"), false, "busy is normal, not audited");
  await q.tick();
  assert.deepEqual(fx.rotateCalls, ["other", "shop", "other", "shop"], "busy is retried on the next tick");
  busy = false;
  await q.tick();
  assert.deepEqual(fx.rotateCalls, ["other", "shop", "other", "shop", "other", "shop"]);
  assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 0);
});

test("[lc98-x5] no_gain is not retried until the live log has grown by ROTATE_MIN_GAIN", async () => {
  const fx = mk();
  fx.rotate = () => ({ result: "no_gain" });
  // paused: no delivery writes, so the log size changes only by the test's appends (rotation still runs before the pause check)
  const q = createWorkerQueue(depsOf(fx, { pausedSessions: () => new Set(["shop"]) }));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.rotateCalls.length, 1);
  const sizeAfterFail = readFileSync(fx.logPath).length;
  await q.tick();
  assert.equal(fx.rotateCalls.length, 1, "no retry while the size did not grow");
  appendFileSync(fx.logPath, "x".repeat(ROTATE_MIN_GAIN - 1));
  await q.tick();
  assert.equal(fx.rotateCalls.length, 1, "growth below the min gain is not enough");
  assert.equal(readFileSync(fx.logPath).length, sizeAfterFail + ROTATE_MIN_GAIN - 1);
  appendFileSync(fx.logPath, "x");
  await q.tick();
  assert.equal(fx.rotateCalls.length, 2, "growth by ROTATE_MIN_GAIN retries");
  await q.tick();
  assert.equal(fx.rotateCalls.length, 2, "the new no_gain blocks again");
  assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 0);
});

test("[lc98-x5] failed and late audit once, never every tick; a changed log retries; audit fields carry no text", async () => {
  for (const why of ["self_check", "late"] as const) {
    const fx = mk();
    fx.rotate = () => ({ result: "failed", why });
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    await q.tick();
    await q.tick();
    assert.equal(fx.rotateCalls.length, 1, `${why}: no retry every tick`);
    const lines = fx.audits.filter((a) => a.event === "queue_rotate");
    assert.equal(lines.length, 1, `${why}: one audit line`);
    assert.deepEqual(lines[0]!.fields, { session: "shop", result: "failed", why });
    const text = JSON.stringify(lines[0]!.fields);
    assert.equal(text.includes("Task t1"), false, "no task or log text in the audit");
    assert.equal(text.includes("t1.md"), false, "no brief path in the audit");
    appendFileSync(fx.logPath, "x".repeat(ROTATE_MIN_GAIN));
    await q.tick();
    assert.equal(fx.rotateCalls.length, 2, `${why}: enough growth is tried again`);
    assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 2);
  }
});

test("[lc98-x5] a throwing rotate never stops delivery and is not retried every tick", async () => {
  const fx = mk();
  fx.rotate = () => { throw new Error("boom"); };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 1, "the queue entry is still delivered");
  assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 1, "the failure is audited once");
  await q.tick();
  assert.equal(fx.rotateCalls.length, 1, "no retry every tick");
  assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 1);
});


test("[lc98-x6 r10 gap] the real rotateQueue runs through the tick and delivery continues", async () => {
  const fx = mk();
  const line = JSON.stringify({ t: "progress", task: "t1", worker: "backend", label: "working", ts: NOW }) + "\n";
  appendFileSync(fx.logPath, line.repeat(Math.ceil(ROTATE_AT / Buffer.byteLength(line)) + 10));
  assert.ok(readFileSync(fx.logPath).length >= ROTATE_AT);
  const q = createWorkerQueue(depsOf(fx, { rotate: undefined }));
  await q.tick();
  assert.equal(fx.rotateCalls.length, 0, "the real rotateQueue is used, not a stub");
  assert.ok(readFileSync(fx.logPath).length < ROTATE_AT, "the live log was rotated");
  assert.ok(readdirSync(join(fx.qdir, "archive", "shop")).includes("000001.jsonl"), "the old log is archive segment 000001");
  assert.equal(fx.prompts.length, 1, "the queue entry is still delivered after rotation");
  assert.equal(fx.audits.filter((a) => a.event === "queue_rotate").length, 0);
});

test("[lc98-x6 r10 gap] an old-style writer that writes after the rename lands only in the archive segment", () => {
  const fx = mk();
  let oldFd: number | undefined;
  const oldLine = JSON.stringify({
    t: "add", id: "dddd6001", worker: "backend", brief: join(fx.proj, ".herdr-team", "briefs", "t1.md"),
    task: "tlateold", dir: fx.proj, by: "lead", ts: NOW + 50, title: "Late old writer",
  }) + "\n";
  const res = rotateQueue(fx.qdir, "shop", {
    threshold: 1, minGain: -Infinity,
    step: (done) => {
      if (done === "link") oldFd = openSync(fx.logPath, fsConst.O_WRONLY | fsConst.O_APPEND | fsConst.O_NOFOLLOW);
      if (done === "rename" && oldFd !== undefined) { writeSync(oldFd, oldLine); closeSync(oldFd); oldFd = undefined; }
    },
  });
  assert.equal(res.result, "rotated");
  const archive = readFileSync(join(archiveDir(fx.qdir, "shop"), "000001.jsonl"), "utf8");
  assert.equal(archive.includes("dddd6001"), true, "the old-style line went into the archived inode");
  assert.equal(readFileSync(fx.logPath, "utf8").includes("dddd6001"), false, "the live log does not have it");
  const live = readQueue(fx.qdir, "shop");
  assert.ok(live !== undefined && live.state === "ok");
  assert.equal(live.q.entries.some((e) => e.id === "dddd6001"), false, "delivery reads only the live log, so the add is ignored");
  const hist = createQueueHistory({ dir: fx.qdir }).readSync("shop");
  assert.equal(hist.assigns.some((a) => a.id === "dddd6001"), true, "the history reader still sees it in the archive segment");
});
