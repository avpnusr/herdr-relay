// w114e39fb-b5: automatic reviews of outside work keep the origin and ext (A25; design 1.5).
import { requiredActionOf } from "./agentapi/views.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir, readQueue, readTeam } from "./queuefile.ts";
import { createWorkService, type WorkServiceDeps } from "./workservice.ts";
import { createWorkWrites, type WorkWritesDeps } from "./workwrites.ts";
import { createWorkStore } from "./workstore.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { putBytes } from "./blobstore.ts";
import { briefText } from "./workbrief.ts";
import { createWorkerQueue, type OutsideGate, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { paneGen } from "./hub.ts";
import { goOutsideText } from "../shared/queue.ts";
import { revisionDigestInput, revisionsOf } from "../shared/work.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const REQ = "req_A2345678901234567890_-";
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

const member = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
});

const mkFx = () => {
  const root = realpathSync(tmpDir("b5-auto-"));
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(proj, ".herdr-team", "reports"), { recursive: true, mode: 0o700 });
  const members = [member("backend"), member("frontend"), member("docs", { access: "read" })];
  const rec = {
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: members.map((m) => m.key), sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [],
  } as unknown as TeamRecord;
  assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null);
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: {
      backend: { pane: "w1:p5", terminal: "term_b" },
      frontend: { pane: "w1:p6", terminal: "term_f" },
      docs: { pane: "w1:p9", terminal: "term_d" },
    },
  }), { mode: 0o600 });
  const recDir = join(root, "teams", "shop");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(recDir, "record.json"), JSON.stringify(rec), { mode: 0o600 });
  const workDir = join(root, "work");
  const work = createWorkStore({ dir: workDir });
  const history = createQueueHistory({ dir: qdir });
  const pane = (id: string, name: string | undefined, terminal: string): PaneNode => ({
    paneId: id, tabId: "t", workspaceId: "w1", agent: "pi",
    ...(name !== undefined ? { agentName: name } : {}),
    status: "idle", gen: paneGen(terminal), since: NOW - 130_000, cwd: proj, title: id,
  });
  const tree: SessionTree = {
    name: "shop", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead"),
      "w1:p5": pane("w1:p5", "backend", "term_b"),
      "w1:p6": pane("w1:p6", "frontend", "term_f"),
      "w1:p9": pane("w1:p9", "docs", "term_d"),
    },
  };
  const fx = {
    root, qdir, proj, workDir, work, history, rec, tree,
    sessions: [{ name: "shop", state: "running" }] as { name: string; state: string }[],
    pausedSet: new Set<string>() as Set<string> | undefined,
    prompts: [] as { session: string; pane: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number>; login?: string }[],
    now: NOW,
    allowReview: true as boolean | ((session: string, requestId: string) => boolean),
    reviewThrows: false,
    reviewCalls: [] as { session: string; requestId: string }[],
  };
  const gate: OutsideGate = {
    ready: () => true,
    commit: () => ({ ok: true }),
    stillAllowed: () => true,
    outcome: () => {},
    dropped: () => {},
    reviewAllowed(session, requestId) {
      fx.reviewCalls.push({ session, requestId });
      if (fx.reviewThrows) throw new Error("review boom");
      return typeof fx.allowReview === "function" ? fx.allowReview(session, requestId) : fx.allowReview;
    },
  };
  const deps: WorkServiceDeps = {
    gate,
    dir: fx.qdir, workDir: fx.workDir, work: fx.work, history: fx.history,
    hub: {
      sessions: () => fx.sessions,
      tree: (s) => s === "shop" ? fx.tree : undefined,
      workedAt: () => undefined,
      prompt: async (session, pane, _i, _g, text) => { fx.prompts.push({ session, pane, text }); },
    },
    record: (s) => s === "shop" ? fx.rec : null,
    isContainer: () => false,
    paused: () => false,
    pausedSessions: () => fx.pausedSet,
    promptLimiter: { takeLogin: () => true, takeGlobal: () => true },
    now: () => fx.now,
    audit: (event, fields, login) => fx.audits.push({ event, fields, ...(login !== undefined ? { login } : {}) }),
  };
  return Object.assign(fx, { deps });
};
type Fx = ReturnType<typeof mkFx>;

const mkWW = (fx: Fx) => createWorkWrites({
  dir: fx.qdir, work: fx.work, workDir: fx.workDir,
  record: (s) => s === "shop" ? fx.rec : null,
  team: (s) => readTeam(fx.proj, s),
  tree: () => fx.tree,
  assigns: (s) => {
    const h = fx.history.readSync(s);
    return { assigns: h.assigns, incomplete: h.incomplete };
  },
  sessions: () => fx.sessions,
  prompt: fx.deps.hub.prompt,
  paused: () => false, pausedSessions: () => fx.pausedSet,
  promptLimiter: fx.deps.promptLimiter,
  now: () => fx.now,
  audit: (event, fields) => fx.audits.push({ event, fields }),
} satisfies WorkWritesDeps);

const queueOf = (fx: Fx) => {
  const r = readQueue(fx.qdir, "shop");
  assert.equal(r?.state, "ok");
  return (r as Extract<typeof r, { state: "ok" }>).q;
};

/** Queue an outside lead assignment with its stored origin brief, no owner proof, then mark it done. */
const seedOutsideDone = (fx: Fx, o: { id: string; task: string; approval?: boolean; review?: string; ext?: boolean; sent?: boolean; done?: boolean }): string => {
  const text = briefText({
    kind: "task", task: o.task, prefix: "team", title: "Outside work", text: "Do the outside thing.", expect: "It works",
    to: "lead", origin: { label: "My assistant", requestId: REQ },
  });
  const bpath = join(fx.proj, ".herdr-team", "briefs", `${o.task}.md`);
  writeFileSync(bpath, text, { mode: 0o600 });
  const stored = putBytes(fx.workDir, "shop", Buffer.from(text));
  assert.equal(stored.ok, true);
  assert.equal(fx.work.append("shop", { t: "brief", ts: fx.now, op: sha(`op:${o.id}`).slice(0, 16), a: o.id, sha: stored.sha }), "ok");
  const addArgs = {
    dir: fx.qdir, session: "shop", worker: "lead", briefPath: bpath, by: "lead" as const, now: fx.now,
    title: "Outside work", rand: () => o.id,
    ...(o.approval === true ? { approval: true as const } : {}),
    ...(o.review !== undefined ? { review: o.review } : {}),
  };
  const r = o.ext === false
    ? addEntry({ ...addArgs, caller: { owner: true } } as never)
    : addEntry({ ...addArgs, caller: { outside: REQ } } as never);
  if (!r.ok) throw new Error(`${r.code}:${r.why}`);
  assert.equal(r.id, o.id);
  if (o.sent !== false) assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: o.id, ts: fx.now }), "ok");
  if (o.done !== false) assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: o.task, worker: "lead", by: "lead", ts: fx.now + 1, summary: "Built it" }), "ok");
  return r.id;
};

test("[w114e39fb-b5] automatic review of an approved outside entry gets the origin section and ext on the review line", () => {
  const fx = mkFx();
  const src = seedOutsideDone(fx, { id: "e0000001", task: "wext0001", approval: true, review: "frontend" });
  const svc = createWorkService(fx.deps);
  svc.tick(["shop"]);
  const q = queueOf(fx);
  const review = q.assigns.find((a) => a.kind === "review");
  assert.ok(review !== undefined, "an automatic review was queued");
  assert.equal(review.worker, "frontend");
  assert.equal(review.task, "wext0001-rev1");
  assert.equal(review.parent, "wext0001");
  const entry = q.entries.find((e) => e.id === review.id)!;
  assert.equal(entry.ext, REQ, "ext on the review queue line");
  assert.equal(entry.owner, true);
  assert.equal(fx.work.isOwnerEntry("shop", review.id), true, "the automatic review has owner proof");
  assert.notEqual(fx.work.isOwnerEntry("shop", src), true, "the outside source has no owner proof");
  const brief = readFileSync(join(fx.proj, ".herdr-team", "briefs", "wext0001-rev1.md"), "utf8");
  assert.match(brief, /## Request origin/);
  assert.ok(brief.includes(`External request ${REQ} from the connected assistant "My assistant".`), "origin label reused from the stored source brief");
  assert.ok(!brief.includes("unknown assistant"), "the lookup found the stored origin, not the fallback label");
  assert.ok(brief.includes("## Objective") === false || brief.indexOf("## Request origin") < brief.indexOf("## Objective"));
  assert.ok(fx.audits.some((a) => a.event === "work_auto" && a.fields.kind === "review" && a.fields.ids === review.id));
});

test("[w114e39fb-b5] an outside rework keeps ext and origin, and the tick really types the outside GO text", async () => {
  const fx = mkFx();
  const src = seedOutsideDone(fx, { id: "e0000002", task: "wext0002", approval: true, review: "frontend" });
  const q0 = queueOf(fx);
  const rev = revisionsOf(q0.assigns).at(-1)!;
  const ww = mkWW(fx);
  const res = await ww.handle({
    t: "review.changes", session: "shop", op: "f000000000000001", a: src, rev: rev.rev,
    digest: sha(revisionDigestInput(rev)), note: "Please fix it",
  });
  assert.equal(res!.ok, true, JSON.stringify(res));
  const reworkId = res!.ids![0]!;
  const q1 = queueOf(fx);
  const rework = q1.entries.find((e) => e.id === reworkId)!;
  assert.equal(rework.ext, REQ, "the rework keeps ext");
  assert.equal(rework.worker, "lead");
  assert.equal(fx.work.isOwnerEntry("shop", reworkId), true, "the owner-ordered rework has owner proof");
  assert.match(readFileSync(rework.brief, "utf8"), /## Request origin/);

  const svc = createWorkService(fx.deps);
  assert.equal(svc.briefCheck("shop", rework), undefined, "owner proof and matching brief");
  const prompts: { name: string; pane: string; text: string }[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "shop", state: "running" }],
    tree: () => fx.tree,
    screen: async () => "──────────\n\n──────────",
    prompt: async (name, pane, _instance, _gen, text) => { prompts.push({ name, pane, text }); },
  };
  const wq = createWorkerQueue({
    dir: fx.qdir, hub, now: () => fx.now, isContainer: () => false,
    pausedSessions: () => new Set<string>(), audit: (event, fields) => fx.audits.push({ event, fields }),
    briefCheck: (session, e) => svc.briefCheck(session, e),
  } satisfies WorkerQueueDeps);
  await wq.tick();
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]!.pane, "w1:p1");
  assert.equal(prompts[0]!.text, goOutsideText({ task: rework.task, brief: rework.brief }));
  assert.match(prompts[0]!.text, /a connected assistant asked for this and the owner approved it/);
  assert.doesNotMatch(prompts[0]!.text, /the owner gave you an objective/);
});

test("[w114e39fb-b5f] an outside review needs a named reviewer and a sent source, not the closing approval", () => {
  // closing approval is NOT required: ext + named reviewer + sent is enough
  {
    const fx = mkFx();
    seedOutsideDone(fx, { id: "e0000003", task: "wext0003", review: "frontend" });
    createWorkService(fx.deps).tick(["shop"]);
    const q = queueOf(fx);
    assert.equal(q.assigns.filter((a) => a.kind === "review").length, 1, "no closing approval still reviews");
    assert.deepEqual(fx.reviewCalls, [{ session: "shop", requestId: REQ }], "the gate was asked synchronously");
  }
  for (const c of [
    { name: "no ext", o: { id: "e0000004", task: "wext0004", approval: true, review: "frontend", ext: false } },
    { name: "no reviewer", o: { id: "e0000005", task: "wext0005", approval: true, ext: true } },
    { name: "no sent line", o: { id: "e0000006", task: "wext0006", review: "frontend", ext: true, sent: false } },
  ]) {
    const fx = mkFx();
    seedOutsideDone(fx, c.o);
    createWorkService(fx.deps).tick(["shop"]);
    const q = queueOf(fx);
    assert.equal(q.assigns.filter((a) => a.kind === "review").length, 0, c.name);
    if (c.name !== "no sent line") assert.deepEqual(fx.reviewCalls, [], `${c.name}: gate not asked`);
  }
});

test("[w114e39fb-b5f] no gate, a refusing gate or a throwing gate means no automatic review of outside work", () => {
  for (const c of [
    { name: "no gate", deps: (fx: Fx) => ({ ...fx.deps, gate: undefined }) },
    { name: "gate says no", deps: (fx: Fx) => { fx.allowReview = false; return fx.deps; } },
    { name: "gate throws", deps: (fx: Fx) => { fx.reviewThrows = true; return fx.deps; } },
  ]) {
    const fx = mkFx();
    seedOutsideDone(fx, { id: "e0000007", task: "wext0007", review: "frontend" });
    createWorkService(c.deps(fx)).tick(["shop"]);
    const q = queueOf(fx);
    assert.equal(q.assigns.filter((a) => a.kind === "review").length, 0, c.name);
  }
});

// ---- w114e39fb-b10 A3: what the agent API asks about one assignment ----------------------------------------------

// a new reader each time: nothing cached from before the test changed a file
const factsOf = (fx: Fx, id: string) => createWorkService({ ...fx.deps, history: createQueueHistory({ dir: fx.qdir }) }).requestFacts("shop", id);
/** Move the live log into an archive segment, as a rotation does with closed work. */
const archive = (fx: Fx): string => {
  const live = join(fx.qdir, "shop.jsonl");
  const folder = join(fx.qdir, "archive", "shop");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const segment = join(folder, "000001.jsonl");
  writeFileSync(segment, readFileSync(live), { mode: 0o600 });
  writeFileSync(live, "", { mode: 0o600 });
  return segment;
};

test("[w114e39fb-b10] request facts: an owner approval counts against the newest version", () => {
  const fx = mkFx();
  const id = seedOutsideDone(fx, { id: "0000f001", task: "w0000f001", approval: true });
  assert.equal(factsOf(fx, id)?.state, "ready_for_review");
  const chain = fx.history.readSync("shop").assigns.filter((a) => a.id === id);
  const rev = revisionsOf(chain).at(-1)!;
  assert.equal(fx.work.append("shop", {
    t: "review", ts: fx.now + 2, op: sha("approve").slice(0, 16), a: id, rev: rev.rev,
    digest: sha(revisionDigestInput(rev)), verdict: "approved",
  }), "ok");
  assert.equal(factsOf(fx, id)?.state, "done");
});

test("[w114e39fb-b10] request facts: archived work is still known; a history that cannot be read is not \"nothing\"", () => {
  const fx = mkFx();
  const id = seedOutsideDone(fx, { id: "0000f002", task: "w0000f002" });
  const segment = archive(fx);
  assert.equal(factsOf(fx, id)?.state, "done");
  assert.deepEqual(factsOf(fx, "0000ffff"), {}, "complete history without the id: nothing recorded");
  chmodSync(segment, 0o000);
  try {
    assert.equal(factsOf(fx, id), undefined);
    assert.equal(factsOf(fx, "0000ffff"), undefined);
  } finally { chmodSync(segment, 0o600); }
});

test("[w114e39fb-b10] request facts: a sent line is no evidence; recorded parts are, and they are counted", () => {
  const fx = mkFx();
  const task = "w0000f003";
  const text = briefText({ kind: "task", task, prefix: "team", title: "Outside work", text: "Do it.", expect: "Done", to: "lead", origin: { label: "My assistant", requestId: REQ } });
  const lead = join(fx.proj, ".herdr-team", "briefs", `${task}.md`);
  writeFileSync(lead, text, { mode: 0o600 });
  const add = addEntry({ dir: fx.qdir, session: "shop", worker: "lead", briefPath: lead, by: "lead", now: fx.now, title: "Outside work", rand: () => "0000f003", caller: { outside: REQ } } as never);
  assert.equal(add.ok, true);
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: "0000f003", ts: fx.now }), "ok");
  const before = factsOf(fx, "0000f003");
  assert.notEqual(before?.state, undefined);
  assert.equal(before?.recorded, undefined, "A8: typed (or maybe typed) is not evidence that the lead has it");
  assert.equal(before?.progress, null);
  const part = join(fx.proj, ".herdr-team", "briefs", "part-backend.md");
  writeFileSync(part, "# part\n", { mode: 0o600 });
  const added = addEntry({ dir: fx.qdir, session: "shop", worker: "backend", briefPath: part, by: "lead", now: fx.now + 1, title: "A part", rand: () => "0000f004", parent: task, caller: { owner: true } } as never);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(factsOf(fx, "0000f003")?.progress, { partsDone: 0, partsTotal: 1 });
  assert.equal(factsOf(fx, "0000f003")?.recorded, true);
  const partTask = fx.history.readSync("shop").assigns.find((a) => a.id === "0000f004")!.task;
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: partTask, worker: "backend", by: "lead", ts: fx.now + 2, summary: "ok" }), "ok");
  assert.deepEqual(factsOf(fx, "0000f003")?.progress, { partsDone: 1, partsTotal: 1 });
});

test("[w114e39fb-b11] request facts: a lead idle for long without a result, or gone, needs the owner", () => {
  const fx = mkFx();
  const id = seedOutsideDone(fx, { id: "0000f0aa", task: "w0000f0aa", done: false });
  assert.equal(factsOf(fx, id)?.state, "delivered", "just sent");
  fx.now += 11 * 60_000;
  const idle = factsOf(fx, id)!;
  assert.equal(idle.state, "no_result");
  assert.equal(requiredActionOf("running", idle, false), "owner_attention");
  fx.sessions = [{ name: "shop", state: "stopped" }];
  fx.now = NOW + 1000;
  assert.equal(factsOf(fx, id)?.state, "no_result", "a stopped session");
});
