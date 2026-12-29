// lc98-w4e: the work service that joins queue live+history, work store, team record and observed facts.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { ensureQueueDir, appendQueue, queueCliInstalled, readQueue, type Team } from "./queuefile.ts";
import { bareHistory, createQueueHistory } from "./queuehistory.ts";
import { createWorkStore } from "./workstore.ts";
import { putBytes, readBlob } from "./blobstore.ts";
import { rotateQueue } from "./queuerotate.ts";
import { createWorkService, workFileType, type WorkServiceDeps } from "./workservice.ts";
import { createDecisionAlerts, type DecisionAlert } from "./decisionalerts.ts";
import { workDecisionCandidates, workNeeds } from "./workviews.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import { paneGen } from "./hub.ts";
import { parseWorkServerMsg } from "../shared/workproto.ts";
import type { NeedsRow, PaneNode, ServerMsg, SessionTree } from "../shared/protocol.ts";
import { QUEUE_PER_WORKER, encodeQueueEvent, foldQueue, type Assign, type QueueEvent } from "../shared/queue.ts";
import type { WorkEvent } from "../shared/work.ts";
import { revisionDigestInput, revisionsOf } from "../shared/work.ts";
import { ASK_MAX_AGE_MS } from "../shared/queueview.ts";
import { journalOf, journalPage } from "../shared/journal.ts";

const NOW = 1_766_000_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1, ...over,
});

function mkFx() {
  const root = realpathSync(tmpDir("w4e-svc-"));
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
  // the real teams/<session>/record.json (addEntry reads it; the deps record is the same object)
  const recDir = join(root, "teams", "shop");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(recDir, "record.json"), JSON.stringify(rec), { mode: 0o600 });
  const workDir = join(root, "work");
  const work = createWorkStore({ dir: workDir });
  const history = createQueueHistory({ dir: qdir });
  const pane = (id: string, name: string, terminal: string): PaneNode => ({
    paneId: id, tabId: "t", workspaceId: "w1", agent: "pi", agentName: name, status: "idle",
    gen: paneGen(terminal), since: NOW - 130_000, cwd: proj, title: id,
  } as PaneNode);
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
    readCalls: 0,
    briefWrites: 0,
  };
  const deps: WorkServiceDeps = {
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
}
type Fx = ReturnType<typeof mkFx>;

const wire = (m: unknown) => {
  const parsed = parseWorkServerMsg(JSON.stringify(m));
  assert.notEqual(parsed, undefined, "server answer passes the strict wire parser");
  return parsed!;
};

const seedBrief = (fx: Fx, task: string, text: string): { path: string; sha: string } => {
  const path = join(fx.proj, ".herdr-team", "briefs", `${task}.md`);
  writeFileSync(path, text, { mode: 0o600 });
  return { path, sha: createSha(text) };
};
import { createHash } from "node:crypto";
const createSha = (s: string): string => createHash("sha256").update(s).digest("hex");

const addAssign = (fx: Fx, o: {
  id: string; task: string; worker?: string; title?: string; owner?: boolean; mission?: string;
  review?: string; ts?: number; brief?: string; report?: string; done?: boolean; summary?: string; sent?: boolean; dir?: string;
  revises?: string;
}) => {
  const worker = o.worker ?? "backend";
  const owner = o.owner === true;
  const text = o.brief ?? `# ${o.task}\n\n## Objective\n\nDo ${o.task}.\n`;
  const b = seedBrief(fx, o.task, text);
  if (owner) {
    const op = createSha(`op:${o.id}`).slice(0, 16);
    fx.work.append("shop", { t: "request", ts: o.ts ?? NOW, op, hash: createSha(`p:${o.id}`), planned: [o.id] });
    putBytes(fx.workDir, "shop", Buffer.from(text));
    fx.work.append("shop", { t: "brief", ts: o.ts ?? NOW, op, a: o.id, sha: b.sha });
  }
  const ts = o.ts ?? NOW;
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: o.id, worker, brief: b.path, task: o.task, dir: o.dir ?? fx.proj, by: "lead", ts,
    title: o.title ?? `Task ${o.task}`,
    ...(owner ? { owner: true as const } : {}),
    ...(o.mission !== undefined ? { mission: o.mission } : {}),
    ...(o.review !== undefined ? { review: o.review } : {}),
    ...(o.revises !== undefined ? { revises: o.revises } : {}),
  }), "ok");
  if (o.sent) assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: o.id, ts: ts + 1 }), "ok");
  if (o.done) {
    assert.equal(appendQueue(fx.qdir, "shop", {
      t: "done", task: o.task, worker, by: worker === "lead" ? "lead" : "worker", ts: ts + 10,
      ...(o.summary !== undefined ? { summary: o.summary } : {}),
      ...(o.report !== undefined ? { report: o.report } : {}),
    }), "ok");
  }
  return { ...b, id: o.id, task: o.task, worker };
};


const appendWorkApprove = (fx: Fx, a: string, rev: number, digest: string, op = "c0c0c0c0c0c0c0c1"): boolean =>
  fx.work.append("shop", { t: "review", ts: fx.now + 100, op, a, rev, digest, verdict: "approved" }) === "ok";

const addFile = (fx: Fx, sess: string, name: string, text: string) => {
  const r = putBytes(fx.workDir, sess, Buffer.from(text));
  assert.equal(r.ok, true);
  return { name, sha: r.sha, size: r.size };
};

// ---------------------------------------------------------------- step 1: reads

test("[lc98-w4e] unknown session is checked before work.read; known session reads missions/members/mission/assignment/journal", async () => {
  const fx = mkFx();
  const readSpy: { calls: number } = { calls: 0 };
  const baseRead = fx.work.read.bind(fx.work);
  const svc = createWorkService({
    ...fx.deps,
    work: { ...fx.work, read: (s: string) => { readSpy.calls++; return baseRead(s); } },
    record: (s) => s === "shop" ? fx.rec : null,
  });
  const unknown = await svc.read({ t: "work.missions", session: "ghost" });
  assert.deepEqual(unknown, { error: "not_found", ref: "work.missions" });
  assert.equal(readSpy.calls, 0, "work.read was not called for an unknown session");

  const text = "Build the checkout flow.\n";
  const b = seedBrief(fx, "wshop001", `# Checkout\n\nTask: wshop001\n\n## Objective\n\n> ${text.trim()}\n`);
  fx.work.append("shop", { t: "mission.create", ts: NOW, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  fx.work.append("shop", { t: "request", ts: NOW, op: "aaaa111122223333", hash: createSha("payload"), planned: ["aaaa0001"] });
  putBytes(fx.workDir, "shop", Buffer.from(`# Checkout\n\nTask: wshop001\n\n## Objective\n\n> ${text.trim()}\n`));
  fx.work.append("shop", { t: "brief", ts: NOW, op: "aaaa111122223333", a: "aaaa0001", sha: createSha(`# Checkout\n\nTask: wshop001\n\n## Objective\n\n> ${text.trim()}\n`) });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "add", id: "aaaa0001", worker: "backend", brief: b.path, task: "wshop001", dir: fx.proj, by: "lead", ts: NOW, title: "Checkout", owner: true, mission: "m-1111aaaa", approval: true }), "ok");
  const file = addFile(fx, "shop", "report.md", "# Result\n\nAll good.\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd0001", task: "wshop001", worker: "backend", a: "aaaa0001", files: [file], by: "worker", dir: fx.proj, ts: NOW + 5 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wshop001", worker: "backend", by: "worker", ts: NOW + 10, summary: "Checkout works" }), "ok");

  const missions = wire(await svc.read({ t: "work.missions", session: "shop" }));
  assert.equal(missions.t, "work.missions");
  if (missions.t !== "work.missions") throw new Error("type");
  assert.equal(missions.missions.length, 1);
  assert.equal(missions.missions[0]!.title, "Checkout");
  assert.equal(missions.assignments.length, 1);
  assert.equal(missions.assignments[0]!.state, "ready_for_review");

  const mission = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" }));
  if (mission.t !== "work.mission") throw new Error("type");
  assert.match(mission.mission.briefing?.records ?? "", /N backend completed Checkout: Checkout works\./);
  assert.equal(mission.mission.deliverables.length, 1);

  const assignment = wire(await svc.read({ t: "work.assignment", session: "shop", id: "aaaa0001" }));
  if (assignment.t !== "work.assignment") throw new Error("type");
  assert.match(assignment.brief ?? "", /Build the checkout flow\./);
  assert.equal(assignment.revisions.length, 1);
  assert.equal(assignment.revisions[0]!.files[0]!.type, "markdown");

  const members = wire(await svc.read({ t: "work.members", session: "shop" }));
  if (members.t !== "work.members") throw new Error("type");
  assert.equal(members.members.find((m) => m.key === "backend")!.availability, "Free");
  assert.equal(members.lead?.name, "Milo");

  const journal = wire(await svc.read({ t: "work.journal", session: "shop", from: 0, to: NOW + 100 }));
  if (journal.t !== "work.journal") throw new Error("type");
  assert.ok(journal.events.some((e) => e.kind === "assigned"));
  assert.ok(journal.events.some((e) => e.kind === "completed"));

  assert.deepEqual(await svc.read({ t: "work.mission", session: "shop", id: "m-00000000" }), { error: "not_found", ref: "work.mission" });
  assert.ok(readSpy.calls > 0);
});

// ---------------------------------------------------------------- step 2: file type

test("[lc98-w4e] work.deliverables type is the content rule of the download route, not the file name", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa0002", task: "wtype001" });
  // HTML bytes named .md: the content is UTF-8 text, the name makes it markdown; SVG is code
  const html = addFile(fx, "shop", "page.html", "<html><body>x</body></html>");
  const md = addFile(fx, "shop", "report.md", "# Heading\n\nText\n");
  const png = addFile(fx, "shop", "shot.bin", Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1").toString("latin1"));
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const r = putBytes(fx.workDir, "shop", pngBuf); assert.equal(r.ok, true);
  const pngFile = { name: "shot.bin", sha: r.sha, size: r.size };
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd0002", task: "wtype001", worker: "backend", a: "aaaa0002", files: [html, md, pngFile], by: "worker", dir: fx.proj, ts: NOW + 5 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wtype001", worker: "backend", by: "worker", ts: NOW + 10 }), "ok");
  const all = wire(await svc.read({ t: "work.deliverables", session: "shop" }));
  if (all.t !== "work.deliverables") throw new Error("type");
  const files = all.items[0]!.files;
  assert.equal(files.find((f) => f.name === "report.md")!.type, "markdown");
  assert.equal(files.find((f) => f.name === "page.html")!.type, "code");
  assert.equal(files.find((f) => f.name === "shot.bin")!.type, "image");
  const onlyMd = wire(await svc.read({ t: "work.deliverables", session: "shop", type: "markdown" }));
  assert.equal(onlyMd.t, "work.deliverables");
  assert.equal(onlyMd.items.length, 1);
  const onlyPdf = wire(await svc.read({ t: "work.deliverables", session: "shop", type: "pdf" }));
  if (onlyPdf.t !== "work.deliverables") throw new Error("type");
  assert.equal(onlyPdf.items.length, 0);
  // missing blob: available false, never invented
  writeFileSync(join(fx.proj, ".herdr-team", "briefs", "dummy"), "");
  const bad = addFile(fx, "shop", "gone.txt", "still here");
  const old = (readFileSync as unknown as { name: string }).name;
  assert.equal(typeof old, "string");
  rmSync(join(fx.workDir, "shop", "blobs", bad.sha), { force: true });
  // new svc without cache sees the missing blob
  const svc2 = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa0003", task: "wtype002", ts: NOW + 1000 });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd0003", task: "wtype002", worker: "backend", a: "aaaa0003", files: [bad], by: "worker", dir: fx.proj, ts: NOW + 1005 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wtype002", worker: "backend", by: "worker", ts: NOW + 1010 }), "ok");
  const del = wire(await svc2.read({ t: "work.deliverables", session: "shop" }));
  if (del.t !== "work.deliverables") throw new Error("type");
  const item = del.items.find((x) => x.id === "aaaa0003")!;
  assert.equal(item.files[0]!.available, false);
  assert.equal(workFileType("x.md", Buffer.from([0, 1, 2])), "binary");
  assert.equal(workFileType("x.md", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d])), "pdf");
});

// ---------------------------------------------------------------- step 3: rev / head

test("[lc98-w4e] work.sub gets an immediate head; every write and tick size/mtime or queue reason change bumps rev", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const heads: number[] = [];
  const unsub = svc.subscribe("shop", (m) => heads.push(m.rev));
  assert.deepEqual(heads, [0], "immediate head at rev 0");
  svc.bump("shop");
  assert.deepEqual(heads, [0, 1], "a server write bumps at once");

  // prime the tick baseline
  svc.tick(["shop"]);
  assert.equal(heads.length, 2);
  const b = seedBrief(fx, "wtick001", "# Tick\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "add", id: "bbbb0001", worker: "backend", brief: b.path, task: "wtick001", dir: fx.proj, by: "lead", ts: NOW, title: "Tick" }), "ok");
  svc.tick(["shop"]);
  assert.equal(heads.length, 3, "an outside CLI write shows on the next tick");
  assert.equal(heads[2], 2);
  svc.tick(["shop"]);
  assert.equal(heads.length, 3, "no change, no bump");
  // queued reason change (budget pause) bumps even without a file change
  (fx.pausedSet as Set<string>).add("shop");
  svc.tick(["shop"]);
  assert.equal(heads.length, 4, "a queued reason change bumps rev");
  const revBefore = svc.rev("shop");
  unsub();
  const after: number[] = [];
  svc.subscribe("shop", (m) => after.push(m.rev));
  assert.equal(after[0], revBefore, "unsubscribing never resets the head number");
});

// ---------------------------------------------------------------- step 1/5: briefCheck and artifact lookup

test("[lc98-w4e] briefCheck requires owner proof and the newest brief hash; artifactLookup reads the chain revisions only", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const a = addAssign(fx, { id: "aaaa0004", task: "wcheck01", owner: true });
  const q = readQueue(fx.qdir, "shop");
  assert.equal(q?.state, "ok");
  const entry = q!.q.entries.find((e) => e.id === "aaaa0004")!;
  assert.equal(svc.briefCheck("shop", entry), undefined, "owner proof and hash match");
  writeFileSync(a.path, "# changed\n", { mode: 0o600 });
  assert.equal(typeof svc.briefCheck("shop", entry), "string", "changed brief is refused");
  // no request proof
  const b = addAssign(fx, { id: "aaaa0005", task: "wcheck02", owner: false });
  const qb = readQueue(fx.qdir, "shop");
  assert.equal(qb?.state, "ok");
  const entry2 = (qb as Extract<typeof qb, { state: "ok" }>).q.entries.find((e: { id: string }) => e.id === "aaaa0005")!;
  assert.equal(typeof svc.briefCheck("shop", entry2), "string", "non-owner entry is refused");
  // artifact lookup
  const f = addFile(fx, "shop", "report.md", "hello");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd0004", task: "wcheck01", worker: "backend", a: "aaaa0004", files: [f], by: "worker", dir: fx.proj, ts: NOW + 1 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wcheck01", worker: "backend", by: "worker", ts: NOW + 2 }), "ok");
  assert.deepEqual(svc.artifactLookup("shop", "aaaa0004", 1, 0), { name: "report.md", sha: f.sha, size: f.size });
  assert.equal(svc.artifactLookup("shop", "aaaa0004", 2, 0), undefined);
  assert.equal(svc.artifactLookup("shop", "aaaa0004", 1, 5), undefined);
  assert.equal(svc.artifactLookup("ghost", "aaaa0004", 1, 0), undefined);
  assert.equal(b.task, "wcheck02");
});

// ---------------------------------------------------------------- step 4: writes + decision

test("[lc98-w4e] a work write answers work.result, audits without text and bumps rev; recordDecision logs only the ask id", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  const res = await svc.write({
    t: "assign.create", session: "shop", op: "0123456789abcdef", title: "Ship it", text: "The secret objective text",
    to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  }, { login: "fp123456" });
  assert.equal(res.ok, true);
  assert.equal(res.t, "work.result");
  assert.equal(heads.length, 2, "a successful write bumps rev");
  const audit = fx.audits.find((a) => a.event === "work_write")!;
  assert.equal(audit.login, "fp123456");
  assert.equal(JSON.stringify(audit.fields).includes("secret objective"), false, "no text reaches the audit");
  assert.equal(JSON.stringify(audit.fields).includes("Ship it"), false, "no title reaches the audit");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", dir: fx.proj, ts: fx.now }), "ok");
  assert.equal(svc.recordDecision("shop", "1111aaaa", "Option A", { login: "fp123456", pane: "w1:p1" }), true);
  const work = fx.work.read("shop");
  assert.equal(work.ok && work.fold.decisions[0]!.text, "Option A");
  assert.equal(svc.recordDecision("shop", "2222bbbb", "No such ask"), false);
  assert.equal(svc.recordDecision("shop", "1111aaaa", "bad\ud800text", { pane: "w1:p1" }), false);
  const decisionAudit = fx.audits.find((a) => a.fields.event === "pane.decision")!;
  assert.equal(JSON.stringify(decisionAudit.fields).includes("Option A"), false);
  assert.equal(decisionAudit.fields.ids, "1111aaaa");
});

test("[lc113-a1] decided collects the logged decision ids; a failed work read gives an empty set", () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  assert.deepEqual([...svc.decided("shop")], [], "no decisions yet");
  assert.deepEqual([...svc.decided("ghost")], [], "unknown session gives an empty set");
  fx.work.append("shop", { t: "decision", ts: NOW, op: "00000000000000a1", ask: "1111aaaa", text: "Option A" });
  fx.work.append("shop", { t: "decision", ts: NOW + 1, op: "00000000000000a2", ask: "2222bbbb", task: "lc113-a1", text: "Closed" });
  assert.deepEqual([...svc.decided("shop")].sort(), ["1111aaaa", "2222bbbb"]);
  const broken = createWorkService({ ...fx.deps, work: { ...fx.work, read: () => ({ ok: false, code: "corrupt" }) } });
  assert.deepEqual([...broken.decided("shop")], [], "an unreadable work log leaves questions visible (empty set)");
});

// ---------------------------------------------------------------- step 6: late copies + auto review

test("[lc98-w4e] tick copies late reports once (max 5, remember missing), before queueing one automatic review per done", async () => {
  const fx = mkFx();
  fx.deps.lateMax = 5;
  const svc = createWorkService(fx.deps);
  // old record: done with a report name, no deliver event
  addAssign(fx, { id: "aaaa0010", task: "wlate001", done: true, report: "wlate001.md" });
  const reportPath = join(fx.proj, ".herdr-team", "reports", "wlate001.md");
  writeFileSync(reportPath, "# Late report\n", { mode: 0o600 });
  // missing report: remembered, never retried
  addAssign(fx, { id: "aaaa0011", task: "wlate002", done: true, report: "wlate002.md" });
  // automatic review: done with a chosen reviewer
  addAssign(fx, { id: "aaaa0012", task: "wrev0001", worker: "backend", owner: true, review: "frontend", done: true, summary: "Built it" });
  svc.tick(["shop"]);
  const q = readQueue(fx.qdir, "shop");
  assert.equal(q?.state, "ok");
  const qq = (q as Extract<typeof q, { state: "ok" }>).q;
  const late = qq.assigns.find((a) => a.id === "aaaa0010")!;
  assert.equal(late.deliveries?.length, 1);
  assert.equal(late.deliveries![0]!.late, true);
  assert.equal(late.deliveries![0]!.files[0]!.name, "wlate001.md");
  const blob = readBlob(fx.workDir, "shop", late.deliveries![0]!.files[0]!.sha);
  assert.equal(blob.ok, true);
  const missing = qq.assigns.find((a) => a.id === "aaaa0011")!;
  assert.equal(missing.deliveries?.length ?? 0, 0);
  // automatic review entry
  const review = qq.assigns.find((a) => a.kind === "review")!;
  assert.equal(review.worker, "frontend");
  assert.equal(review.task, "wrev0001-rev1");
  assert.equal(review.parent, "wrev0001");
  const revEntry = qq.entries.find((e) => e.id === review.id)!;
  assert.equal(svc.briefCheck("shop", revEntry), undefined, "the automatic review has owner proof and a matching brief");
  const briefPath = join(fx.proj, ".herdr-team", "briefs", "wrev0001-rev1.md");
  assert.match(readFileSync(briefPath, "utf8"), /Review revision 1 of task wrev0001\./);
  // second tick: no duplicate copies or reviews
  svc.tick(["shop"]);
  const q2 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q2.q.assigns.filter((a) => a.kind === "review").length, 1);
  assert.equal(q2.q.assigns.find((a) => a.id === "aaaa0010")!.deliveries?.length, 1);
  // per tick cap
  const fx2 = mkFx();
  fx2.deps.lateMax = 2;
  const svc2 = createWorkService(fx2.deps);
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const task = `wcap00${i}`;
    const id = `aaaa20${i}0`;
    ids.push(id);
    addAssign(fx2, { id, task, done: true, report: `${task}.md`, ts: NOW + i * 100 });
    writeFileSync(join(fx2.proj, ".herdr-team", "reports", `${task}.md`), `report ${i}\n`, { mode: 0o600 });
  }
  svc2.tick(["shop"]);
  const q3 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const copied = q3.q.assigns.filter((a) => ids.includes(a.id) && (a.deliveries?.some((d) => d.late === true) === true)).length;
  assert.equal(copied, 2, "at most lateMax copies per tick");
  svc2.tick(["shop"]);
  const q4 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const copied2 = q4.q.assigns.filter((a) => ids.includes(a.id) && (a.deliveries?.some((d) => d.late === true) === true)).length;
  assert.equal(copied2, 4, "the remaining ones are copied on the next tick");
});

test("[lc98-w4e] tick work fails open when the team record is unusable or absent", async () => {
  const fx = mkFx();
  const svc = createWorkService({ ...fx.deps, record: () => "unusable" });
  addAssign(fx, { id: "aaaa0030", task: "wfail001", done: true, report: "wfail001.md" });
  writeFileSync(join(fx.proj, ".herdr-team", "reports", "wfail001.md"), "x\n", { mode: 0o600 });
  const before = readFileSync(join(fx.qdir, "shop.jsonl"), "utf8");
  svc.tick(["shop"]);
  assert.equal(readFileSync(join(fx.qdir, "shop.jsonl"), "utf8"), before);
});


// ---------------------------------------------------------------- lc98-x4: r6/r7/r8 fixes

test("[lc98-x4 T1/T2/r7-1] automatic review runs once per done, never for cancelled, dropped reviews count, owner proof required, pending copy waits", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa3001", task: "wrevx001", worker: "backend", owner: true, review: "frontend", done: true, summary: "Built it" });
  svc.tick(["shop"]);
  const q1 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const reviews1 = q1.q.assigns.filter((a) => a.kind === "review");
  assert.equal(reviews1.length, 1);
  assert.equal(reviews1[0]!.task, "wrevx001-rev1");
  // later hand-in after done must not start a second paid review
  const f1 = addFile(fx, "shop", "again.md", "second hand-in\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd3001", task: "wrevx001", worker: "backend", a: "aaaa3001", files: [f1], by: "worker", dir: fx.proj, ts: NOW + 50 }), "ok");
  svc.tick(["shop"]);
  const q2 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q2.q.assigns.filter((a) => a.kind === "review").length, 1, "done, deliver, tick = one review");

  // a dropped review still counts: no new review after another late hand-in
  const fx2 = mkFx();
  const svc2 = createWorkService(fx2.deps);
  addAssign(fx2, { id: "aaaa3002", task: "wrevx002", worker: "backend", owner: true, review: "frontend", done: true, summary: "Built it" });
  svc2.tick(["shop"]);
  const q3 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const revEntry = q3.q.entries.find((e) => e.task === "wrevx002-rev1")!;
  assert.equal(appendQueue(fx2.qdir, "shop", { t: "drop", id: revEntry.id, ts: NOW + 20 }), "ok");
  const f2 = addFile(fx2, "shop", "again2.md", "second\n");
  assert.equal(appendQueue(fx2.qdir, "shop", { t: "deliver", id: "dddd3002", task: "wrevx002", worker: "backend", a: "aaaa3002", files: [f2], by: "worker", dir: fx2.proj, ts: NOW + 30 }), "ok");
  svc2.tick(["shop"]);
  const q4 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q4.q.assigns.filter((a) => a.kind === "review").length, 1, "a dropped review still blocks another");

  // stopped work (cancel then done) and non-owner work get no automatic review
  const fx3 = mkFx();
  const svc3 = createWorkService(fx3.deps);
  addAssign(fx3, { id: "aaaa3003", task: "wrevx003", worker: "backend", owner: true, review: "frontend", done: false });
  assert.equal(appendQueue(fx3.qdir, "shop", { t: "cancel", id: "aaaa3003", ts: NOW + 5 }), "ok");
  assert.equal(appendQueue(fx3.qdir, "shop", { t: "done", task: "wrevx003", worker: "backend", by: "worker", ts: NOW + 10 }), "ok");
  addAssign(fx3, { id: "aaaa3004", task: "wrevx004", worker: "backend", owner: false, review: "frontend", done: true });
  svc3.tick(["shop"]);
  const q5 = readQueue(fx3.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q5.q.assigns.filter((a) => a.kind === "review").length, 0, "cancelled and non-owner done stay unreviewed");

  // r7-1: review waits while its report copy is pending, then queues once with the copy
  const fx4 = mkFx();
  fx4.deps.lateMax = 0;
  const svc4 = createWorkService(fx4.deps);
  addAssign(fx4, { id: "aaaa3005", task: "wrevx005", worker: "backend", owner: true, review: "frontend", done: true, report: "wrevx005.md" });
  writeFileSync(join(fx4.proj, ".herdr-team", "reports", "wrevx005.md"), "the report\n", { mode: 0o600 });
  fx4.now = NOW + 1000; // the late copy arrives after done
  svc4.tick(["shop"]);
  const q6 = readQueue(fx4.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q6.q.assigns.filter((a) => a.kind === "review").length, 0, "no review before the report copy");
  assert.equal(q6.q.assigns.find((a) => a.id === "aaaa3005")!.deliveries?.length ?? 0, 0);
  fx4.deps.lateMax = 1;
  svc4.tick(["shop"]);
  const q7 = readQueue(fx4.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q7.q.assigns.find((a) => a.id === "aaaa3005")!.deliveries?.length, 1, "report copied");
  const rev7 = q7.q.assigns.filter((a) => a.kind === "review");
  assert.equal(rev7.length, 1);
  assert.equal(rev7[0]!.task, "wrevx005-rev2", "the late-copy revision is reviewed so the brief lists its files");
  const reviewBrief = readFileSync(join(fx4.proj, ".herdr-team", "briefs", "wrevx005-rev2.md"), "utf8");
  assert.match(reviewBrief, /Review revision 2 of task wrevx005\./);
  assert.match(reviewBrief, /"wrevx005\.md"/, "the review brief lists the late copy's report file");
});

test("[lc98-x6 r10-1] changes -> rework -> done queues exactly one new review", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa6001", task: "wrevx060", worker: "backend", owner: true, review: "frontend", done: true, ts: NOW, summary: "First pass" });
  svc.tick(["shop"]);
  const q1 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const first = q1.q.assigns.filter((a) => a.kind === "review");
  assert.equal(first.length, 1);
  assert.equal(first[0]!.task, "wrevx060-rev1");
  // the reviewer asks for changes, the owner requests a rework (a new assignment in the same chain), it is done
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "done", task: "wrevx060-rev1", worker: "frontend", by: "worker", ts: NOW + 15, summary: "Needs work", verdict: "changes",
  }), "ok");
  addAssign(fx, {
    id: "aaaa6002", task: "wrevx060-r1", worker: "backend", owner: true, review: "frontend",
    revises: "aaaa6001", done: true, ts: NOW + 20, summary: "Second pass",
  });
  svc.tick(["shop"]);
  const q2 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const reviews = q2.q.assigns.filter((a) => a.kind === "review");
  assert.equal(reviews.length, 2, "the rework gets its own review");
  assert.deepEqual(reviews.map((a) => a.task).sort(), ["wrevx060-rev1", "wrevx060-rev2"]);
});

test("[lc98-x6 r10-2] done + deliver + rework + done in one tick queues exactly one review", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa6011", task: "wrevx061", worker: "backend", owner: true, review: "frontend", done: true, ts: NOW, summary: "First pass" });
  const f = addFile(fx, "shop", "extra.md", "extra\n");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "deliver", id: "dddd6011", task: "wrevx061", worker: "backend", a: "aaaa6011", files: [f], by: "worker", dir: fx.proj, ts: NOW + 20,
  }), "ok");
  addAssign(fx, {
    id: "aaaa6012", task: "wrevx061-r1", worker: "backend", owner: true, review: "frontend",
    revises: "aaaa6011", done: true, ts: NOW + 30, summary: "Second pass",
  });
  svc.tick(["shop"]);
  const q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const reviews = q.q.assigns.filter((a) => a.kind === "review");
  assert.equal(reviews.length, 1, "only the newest assignment is reviewed, never the outdated revision");
  assert.equal(reviews[0]!.task, "wrevx061-rev3", "revision 3 is the rework's done revision (after the deliver and the rework done)");
});

test("[lc98-x6 r10-5] a read failure is not cached: correcting access lets the review start", async () => {
  // work store read failure once
  const fx = mkFx();
  let badWork = true;
  const work = {
    ...fx.work,
    read: (s: string) => badWork ? { ok: false as const, code: "corrupt" as const } : fx.work.read(s),
  };
  const svc = createWorkService({ ...fx.deps, work });
  addAssign(fx, { id: "aaaa6021", task: "wrevx062", worker: "backend", owner: true, review: "frontend", done: true });
  svc.tick(["shop"]);
  let q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((a) => a.kind === "review").length, 0, "incomplete: no review from a failed read");
  badWork = false;
  svc.tick(["shop"]);
  q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((a) => a.kind === "review").length, 1, "a fixed work read is retried on the next tick");

  // history read failure once (incomplete with no skipped lines)
  const fx2 = mkFx();
  let badHist = true;
  const real = fx2.history;
  const history = Object.assign(async (s: string) => real(s), real, {
    readSync: (s: string) => badHist ? bareHistory([], true) : real.readSync(s),
  });
  const svc2 = createWorkService({ ...fx2.deps, history });
  addAssign(fx2, { id: "aaaa6022", task: "wrevx063", worker: "backend", owner: true, review: "frontend", done: true });
  svc2.tick(["shop"]);
  let q2 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q2.q.assigns.filter((a) => a.kind === "review").length, 0, "incomplete history: no review");
  badHist = false;
  svc2.tick(["shop"]);
  q2 = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q2.q.assigns.filter((a) => a.kind === "review").length, 1, "a fixed history read is retried on the next tick");
});

test("[lc98-x6 r10-6] untitled queue entries change the work.head digest", () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  svc.tick(["shop"]);
  const head = svc.rev("shop");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: "bbbb7001", worker: "backend", brief: join(fx.proj, ".herdr-team", "briefs", "t.md"),
    task: "wunt001", dir: fx.proj, by: "lead", ts: NOW + 1,
  }), "ok");
  svc.tick(["shop"]);
  assert.equal(svc.rev("shop"), head + 1, "an untitled add bumps the head");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: "bbbb7001", ts: NOW + 2 }), "ok");
  svc.tick(["shop"]);
  assert.equal(svc.rev("shop"), head + 2, "its sentAt bumps the head");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wunt001", worker: "backend", by: "worker", ts: NOW + 3 }), "ok");
  svc.tick(["shop"]);
  assert.equal(svc.rev("shop"), head + 3, "its doneAt bumps the head");
});

test("[lc98-x4] late copies: only a done younger than 1 hour; old log and other-project dirs write nothing", () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.now = NOW + 2 * 60 * 60_000;
  addAssign(fx, { id: "aaaa3010", task: "wold0001", done: true, report: "wold0001.md", ts: NOW });
  writeFileSync(join(fx.proj, ".herdr-team", "reports", "wold0001.md"), "old report\n", { mode: 0o600 });
  const before = readFileSync(join(fx.qdir, "shop.jsonl"), "utf8");
  svc.tick(["shop"]);
  assert.equal(readFileSync(join(fx.qdir, "shop.jsonl"), "utf8"), before, "old done log is not copied");

  const fx2 = mkFx();
  fx2.deps.lateMax = 5;
  const svc2 = createWorkService(fx2.deps);
  addAssign(fx2, { id: "aaaa3011", task: "wdir0001", owner: true, dir: "/other/proj", review: "frontend", done: true, report: "wdir0001.md" });
  writeFileSync(join(fx2.proj, ".herdr-team", "reports", "wdir0001.md"), "new project report\n", { mode: 0o600 });
  svc2.tick(["shop"]);
  const q = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.find((a) => a.id === "aaaa3011")!.deliveries?.length ?? 0, 0, "different project dir: no copy");
  assert.equal(q.q.assigns.filter((a) => a.kind === "review").length, 0, "different project dir: no review");
});

test("[lc98-x4 T5] tick does nothing for container sessions; auto review needs owner proof", () => {
  const fx = mkFx();
  const svc = createWorkService({ ...fx.deps, isContainer: () => true });
  addAssign(fx, { id: "aaaa3020", task: "wcont001", owner: true, review: "frontend", done: true, report: "wcont001.md" });
  writeFileSync(join(fx.proj, ".herdr-team", "reports", "wcont001.md"), "x\n", { mode: 0o600 });
  const log = join(fx.qdir, "shop.jsonl");
  const before = readFileSync(log, "utf8");
  svc.tick(["shop"]);
  assert.equal(readFileSync(log, "utf8"), before, "container tick writes nothing");

  const fx2 = mkFx();
  const svc2 = createWorkService(fx2.deps);
  addAssign(fx2, { id: "aaaa3021", task: "wnoop001", owner: false, review: "frontend", done: true });
  svc2.tick(["shop"]);
  const q = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((a) => a.kind === "review").length, 0, "a queue line alone is not owner proof");
});

test("[lc98-x4 T6/r7-4] unknown sessions are never read; baseOf is cached per file state across reads and tick steps", async () => {
  const fx = mkFx();
  let hReads = 0, wReads = 0;
  const baseHistory = fx.history.readSync.bind(fx.history);
  const baseWorkRead = fx.work.read.bind(fx.work);
  const svc = createWorkService({
    ...fx.deps,
    history: Object.assign(
      (s: string) => fx.history(s),
      fx.history,
      { readSync: (s: string) => { hReads++; return baseHistory(s); } },
    ),
    work: { ...fx.work, read: (s: string) => { wReads++; return baseWorkRead(s); } },
  });
  assert.equal(svc.assigns("ghost"), undefined);
  assert.equal(svc.artifactLookup("ghost", "aaaa0001", 1, 0), undefined);
  assert.deepEqual([hReads, wReads], [0, 0], "unknown session never touches history or the work store");
  addAssign(fx, { id: "aaaa3030", task: "wcache01" });
  const pages = [
    await svc.read({ t: "work.missions", session: "shop" }),
    await svc.read({ t: "work.journal", session: "shop", from: 0, to: NOW + 1000 }),
    await svc.read({ t: "work.assignment", session: "shop", id: "aaaa3030" }),
  ];
  assert.equal(pages.length, 3);
  assert.deepEqual([hReads, wReads], [1, 1], "all reads of one unchanged state share one baseOf");
  svc.tick(["shop"]);
  svc.tick(["shop"]);
  assert.deepEqual([hReads, wReads], [1, 1], "tick steps reuse the same cached baseOf");
  addAssign(fx, { id: "aaaa3031", task: "wcache02", ts: NOW + 100 });
  assert.equal(svc.assigns("shop")?.assigns.length, 2);
  assert.equal(hReads, 2, "the changed queue log is folded again once");
  assert.ok(wReads <= 2, "the work store is not read more than the base recompute");
});

test("[lc98-x4 T7] file classification runs only for files on the returned page; type filter uses the cache", async () => {
  const fx = mkFx();
  let blobReads = 0;
  const svc = createWorkService({
    ...fx.deps,
    blobRead: (d, s, sha) => { blobReads++; return readBlob(d, s, sha); },
  });
  addAssign(fx, { id: "aaaa3040", task: "wpage001", ts: NOW - 4000 });
  const fOld = addFile(fx, "shop", "old.md", "# old\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd3040", task: "wpage001", worker: "backend", a: "aaaa3040", files: [fOld], by: "worker", dir: fx.proj, ts: NOW - 3900 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wpage001", worker: "backend", by: "worker", ts: NOW - 3800 }), "ok");
  addAssign(fx, { id: "aaaa3041", task: "wpage002", ts: NOW - 2000 });
  const fNew = addFile(fx, "shop", "new.md", "# new\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd3041", task: "wpage002", worker: "backend", a: "aaaa3041", files: [fNew], by: "worker", dir: fx.proj, ts: NOW - 1900 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wpage002", worker: "backend", by: "worker", ts: NOW - 1800 }), "ok");
  const page = wire(await svc.read({ t: "work.deliverables", session: "shop", before: NOW - 3000 }));
  if (page.t !== "work.deliverables") throw new Error("type");
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0]!.files[0]!.type, "markdown");
  assert.equal(blobReads, 1, "the page's file only, not every deliverable's files");
  const all = wire(await svc.read({ t: "work.deliverables", session: "shop" }));
  if (all.t !== "work.deliverables") throw new Error("type");
  assert.equal(all.items.length, 2);
  assert.equal(blobReads, 2, "old is cached, new is read once");
  const filtered = wire(await svc.read({ t: "work.deliverables", session: "shop", type: "markdown" }));
  if (filtered.t !== "work.deliverables") throw new Error("type");
  assert.equal(filtered.items.length, 2);
  assert.equal(blobReads, 2, "the type filter hits the classification cache");
});

test("[af2] a type filter classifies the files it drops by their first bytes, without reading them whole", async () => {
  const fx = mkFx();
  let whole = 0;
  const svc = createWorkService({ ...fx.deps, blobRead: (w, s, sha) => { whole++; return readBlob(w, s, sha); } });
  const png = putBytes(fx.workDir, "shop", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20_000)]));
  assert.ok(png.ok);
  const files = [
    addFile(fx, "shop", "long.txt", `x${"é".repeat(9000)}`), // a two byte character sits across the 8 KiB line
    addFile(fx, "shop", "data.txt", `\0${"y".repeat(100)}`),
    { name: "shot.bin", sha: png.sha, size: png.size },
  ];
  addAssign(fx, { id: "aaaa0001", task: "whead001" });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "deliver", id: "dddd0001", task: "whead001", worker: "backend", a: "aaaa0001", files, by: "worker", dir: fx.proj, ts: NOW + 5 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "whead001", worker: "backend", by: "worker", ts: NOW + 10 }), "ok");
  const count = async (type: "pdf" | "text" | "image" | "binary" | "markdown") => {
    const m = wire(await svc.read({ t: "work.deliverables", session: "shop", type }));
    if (m.t !== "work.deliverables") throw new Error("type");
    return m.items.length;
  };
  assert.equal(await count("pdf"), 0);
  assert.equal(await count("markdown"), 0);
  assert.equal(whole, 0, "nothing on the page, nothing read whole");
  assert.equal(await count("image"), 1);
  assert.equal(await count("text"), 1);
  assert.equal(await count("binary"), 1);
  assert.equal(whole, 3, "the files of the returned page, once");
});

test("[af2] no automatic review is written for a reviewer who left the team", () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wgone001", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  const state = join(fx.proj, ".herdr-team", "state.json");
  const team = JSON.parse(readFileSync(state, "utf8"));
  delete team.roles.frontend;
  writeFileSync(state, JSON.stringify(team), { mode: 0o600 });
  const rec = { ...fx.rec, order: ["backend", "docs"], members: fx.rec.members.filter((m) => m.key !== "frontend") };
  const before = fx.work.text("shop");
  createWorkService({ ...fx.deps, record: () => rec }).tick(["shop"]);
  assert.equal(existsSync(join(fx.proj, ".herdr-team", "briefs", "wgone001-rev1.md")), false);
  assert.equal(fx.work.text("shop"), before);
});

test("[af2] a refused automatic review is not written again until something changes, and is queued when it can be", () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wfull001", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  for (let i = 0; i < QUEUE_PER_WORKER; i++) addAssign(fx, { id: `bbbb00${String(i).padStart(2, "0")}`, task: `wfill${String(i).padStart(2, "0")}`, worker: "frontend" });
  let attempts = 0;
  const svc = createWorkService({ ...fx.deps, work: { ...fx.work, briefSha: (s: string, id: string) => { attempts++; return fx.work.briefSha(s, id); } } });
  const reviews = () => readFileSync(join(fx.qdir, "shop.jsonl"), "utf8").includes('"kind":"review"');
  svc.tick(["shop"]);
  svc.tick(["shop"]); // the first try wrote its records into the work log: one more look at the new state
  attempts = 0;
  svc.tick(["shop"]);
  svc.tick(["shop"]);
  assert.equal(attempts, 0);
  assert.equal(reviews(), false);
  // renamed meanwhile: the brief the first try left is the server's own, it is written anew
  appendLive(fx, { t: "amend", id: "aaaa0001", ts: NOW, title: "Renamed" });
  appendLive(fx, { t: "drop", id: "bbbb0000", ts: NOW });
  svc.tick(["shop"]);
  assert.equal(reviews(), true);
  assert.match(readFileSync(join(fx.proj, ".herdr-team", "briefs", "wfull001-rev1.md"), "utf8"), /Review Renamed/);
});

test("[lc98-x4 T8/T9] auto review stores its brief blob and audits work_auto without text; its journal is not You and late deliver is skipped", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa3050", task: "waud0001", worker: "backend", owner: true, review: "frontend", done: true, summary: "Built it" });
  addAssign(fx, { id: "aaaa3051", task: "waud0002", done: true, report: "waud0002.md" });
  writeFileSync(join(fx.proj, ".herdr-team", "reports", "waud0002.md"), "late body secret\n", { mode: 0o600 });
  svc.tick(["shop"]);
  const q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const review = q.q.assigns.find((a) => a.kind === "review")!;
  const sha = fx.work.briefSha("shop", review.id);
  assert.ok(sha !== undefined, "brief event has a sha");
  const blob = readBlob(fx.workDir, "shop", sha!);
  assert.equal(blob.ok, true, "review brief is stored in the blob store");
  if (blob.ok) assert.match(blob.data.toString("utf8"), /Review revision 1 of task waud0001\./);
  const auto = fx.audits.filter((a) => a.event === "work_auto");
  assert.deepEqual(auto.map((a) => a.fields.kind).sort(), ["late", "review"]);
  const lateAudit = auto.find((a) => a.fields.kind === "late")!;
  assert.equal(lateAudit.fields.session, "shop");
  assert.equal(lateAudit.fields.ids, "aaaa3051");
  assert.equal(JSON.stringify(auto).includes("late body"), false, "no report text or title in the audit");
  assert.equal(JSON.stringify(auto).includes("waud0002.md"), false);
  const journal = wire(await svc.read({ t: "work.journal", session: "shop", from: 0, to: NOW + 1000 }));
  if (journal.t !== "work.journal") throw new Error("type");
  const assignedReview = journal.events.find((e) => e.kind === "assigned" && e.assignment === review.id)!;
  assert.equal(assignedReview.actor, "Milo", "automatic review is not shown as assigned by You");
  assert.equal(journal.events.some((e) => e.kind === "handed_in" && e.text === "waud0002.md"), false, "a late deliver is skipped in the journal");
});

test("[lc98-x4 r7-4/r7-8] work.head moves on an open assignment's agent status and idle NO_RESULT_MS, not after it is closed", () => {
  const fx = mkFx();
  const NO_RESULT = 10 * 60_000;
  const svc = createWorkService(fx.deps);
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  const len0 = heads.length;
  addAssign(fx, { id: "aaaa3060", task: "whead001", sent: true, ts: NOW - 5000 });
  fx.tree.panes["w1:p5"] = { ...fx.tree.panes["w1:p5"]!, status: "idle", since: NOW - 1000 };
  svc.tick(["shop"]);
  assert.equal(heads.length, len0, "baseline tick sets the signature without bumping");
  fx.now += NO_RESULT + 1000;
  svc.tick(["shop"]);
  assert.equal(heads.length, len0 + 1, "idle for NO_RESULT_MS bumps work.head");
  svc.tick(["shop"]);
  assert.equal(heads.length, len0 + 1);
  fx.tree.panes["w1:p5"] = { ...fx.tree.panes["w1:p5"]!, status: "working" };
  svc.tick(["shop"]);
  assert.equal(heads.length, len0 + 2, "agent status change of an open assignment bumps work.head");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "whead001", worker: "backend", by: "worker", ts: fx.now }), "ok");
  svc.tick(["shop"]);
  const closedLen = heads.length;
  fx.tree.panes["w1:p5"] = { ...fx.tree.panes["w1:p5"]!, status: "idle" };
  fx.now += NO_RESULT * 2;
  svc.tick(["shop"]);
  assert.equal(heads.length, closedLen, "closed assignments do not compare agent status");
});

// ---------------------------------------------------------------- lc98-x5: queue rotation

test("[lc98-x5] after queue rotation the work service sees the new segment: history, work.head and an open assignment stay the same", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const doneIds: string[] = [];
  for (let i = 0; i < 21; i++) {
    const task = `wrot${String(i).padStart(4, "0")}`;
    const id = `aaaa4${String(i).padStart(3, "0")}`;
    doneIds.push(id);
    addAssign(fx, { id, task, sent: true, done: true, summary: `done ${i}`, ts: NOW - 100_000 + i * 100 });
  }
  const open = addAssign(fx, { id: "aaaa4999", task: "wrotopen", sent: true, ts: NOW - 50 });
  svc.tick(["shop"]); // prime the work-head baseline
  const head = svc.rev("shop");
  const historyBefore = await fx.history("shop");
  const openBefore = wire(await svc.read({ t: "work.assignment", session: "shop", id: open.id }));
  const oldId = doneIds[0]!;
  const oldBefore = wire(await svc.read({ t: "work.assignment", session: "shop", id: oldId }));
  const liveBefore = readFileSync(join(fx.qdir, "shop.jsonl"), "utf8");
  assert.ok(liveBefore.includes(oldId), "the oldest done assignment is in the live log before rotation");
  const res = rotateQueue(fx.qdir, "shop", { threshold: 1, minGain: -Infinity });
  assert.equal(res.result, "rotated");
  assert.equal(readFileSync(join(fx.qdir, "shop.jsonl"), "utf8").includes(oldId), false, "rotation moved the oldest assignment to the segment");
  // a read right after rotation folds archive + live: the archived assignment is still answered
  assert.deepEqual(wire(await svc.read({ t: "work.assignment", session: "shop", id: oldId })), oldBefore, "archived assignment unchanged");
  const historyAfter = await fx.history("shop");
  assert.deepEqual(historyAfter.assigns, historyBefore.assigns, "history assigns unchanged after rotation");
  assert.equal(historyAfter.incomplete, historyBefore.incomplete);
  assert.equal(historyAfter.skipped, historyBefore.skipped);
  svc.tick(["shop"]); // the tick sees the rotated files; [lc98-x6 r10-6] one refresh per rotation is harmless
  const afterRot = svc.rev("shop");
  assert.ok(afterRot === head || afterRot === head + 1, "at most one head refresh from rotation");
  svc.tick(["shop"]);
  assert.equal(svc.rev("shop"), afterRot, "the head is stable again after rotation");
  assert.deepEqual(await svc.read({ t: "work.mission", session: "shop", id: "m-00000000" }), { error: "not_found", ref: "work.mission" });
  assert.deepEqual(wire(await svc.read({ t: "work.assignment", session: "shop", id: open.id })), openBefore, "open assignment unchanged");
  const list = wire(await svc.read({ t: "work.missions", session: "shop" }));
  if (list.t !== "work.missions") throw new Error("type");
  assert.ok(list.assignments.some((a) => a.id === open.id && a.worker === "backend"));
});

// ---------------------------------------------------------------- lc98-x7

test("[lc98-x7] brief sections reach the row and assignment; edit keeps earlier versions readable", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const created = await svc.write({
    t: "assign.create", session: "shop", op: "e000000000000001", title: "Build it", text: "Do it well",
    expect: "Tests pass", extra: "Keep it small", to: [{ key: "backend", part: "API layer" }],
    pri: "normal", start: "free", approval: true, review: "frontend",
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const id = created.ids![0]!;
  const row = wire(await svc.read({ t: "work.missions", session: "shop" }));
  if (row.t !== "work.missions") throw new Error("type");
  const r = row.assignments.find((x) => x.id === id)!;
  assert.equal(r.text, undefined, "list answers carry no brief texts");
  assert.equal(r.expect, undefined);
  assert.equal(r.extra, undefined);
  assert.deepEqual(r.messages, []);
  assert.equal(r.parts[0]!.responsibility, "API layer");
  assert.equal((await svc.write({ t: "assign.edit", session: "shop", op: "e000000000000002", id, text: "Do it better" }))!.ok, true);
  const det = wire(await svc.read({ t: "work.assignment", session: "shop", id }));
  if (det.t !== "work.assignment") throw new Error("type");
  assert.equal(det.assignment.text, "Do it better");
  assert.equal(det.assignment.expect, "Tests pass");
  assert.equal(det.assignment.extra, "Keep it small");
  assert.equal(det.assignment.parts[0]!.responsibility, "API layer");
  assert.match(det.brief!, /Do it better/);
  assert.equal(det.briefs!.length, 2);
  assert.match(det.briefs![0]!.text, /Do it well/);
  assert.match(det.briefs![1]!.text, /Do it better/);
  assert.equal(det.briefs![0]!.sha, createSha(det.briefs![0]!.text));
  assert.equal(det.briefs![1]!.sha, createSha(det.briefs![1]!.text));
});

test("[lc98-x7] a done revision with no files is listed as ready and can be approved; progress rows are in history", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const created = await svc.write({
    t: "assign.create", session: "shop", op: "e100000000000001", title: "No files", text: "Do it without files",
    to: [{ key: "backend" }], pri: "normal", start: "free", approval: true, review: undefined,
  });
  const id = created.ids![0]!;
  const e = readQueue(fx.qdir, "shop");
  assert.ok(e !== undefined && e.state === "ok");
  const entry = e.q.entries.find((x) => x.id === id)!;
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: entry.id, ts: NOW + 1 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "progress", task: entry.task, worker: "backend", ts: NOW + 5, label: "Build", done: 1, total: 2, next: "Tests",
  }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: entry.task, worker: "backend", by: "worker", ts: NOW + 10, summary: "Finished" }), "ok");
  const d = wire(await svc.read({ t: "work.deliverables", session: "shop" }));
  if (d.t !== "work.deliverables") throw new Error("type");
  const item = d.items.find((x) => x.id === id)!;
  assert.equal(item.state, "ready_for_review");
  assert.deepEqual(item.files, []);
  assert.equal(item.fileCount, 0);
  const det = wire(await svc.read({ t: "work.assignment", session: "shop", id }));
  if (det.t !== "work.assignment") throw new Error("type");
  const prog = det.history.filter((h) => h.kind === "progress");
  assert.equal(prog.length, 1);
  assert.equal(prog[0]!.progress!.label, "Build");
  assert.equal(prog[0]!.progress!.next, "Tests");
  const rev = det.revisions[0]!;
  const ok = await svc.write({ t: "review.approve", session: "shop", op: "e100000000000002", a: id, rev: rev.rev, digest: rev.digest });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const after = wire(await svc.read({ t: "work.deliverables", session: "shop" }));
  if (after.t !== "work.deliverables") throw new Error("type");
  const afterItem = after.items.find((x) => x.id === id);
  assert.ok(afterItem === undefined || afterItem.state === "done", "no longer awaiting approval");
});

test("[lc98-x7/x8] feed messages reach work.assignment, never the list; an old assignment links to the conversation; panes are validated", async () => {
  const fx = mkFx();
  const open = addAssign(fx, { id: "f0000001", task: "wfeed001", sent: true, ts: NOW - 5_000 });
  const oldTs = NOW - 48 * 3600_000;
  const old = addAssign(fx, { id: "f0000002", task: "wfeed002", sent: true, done: true, ts: oldTs, summary: "Old done" });
  let feedCalls = 0;
  const feed = {
    get: async (s: string) => {
      feedCalls++;
      return s === "shop" ? {
        entries: [
          { id: "m1", at: NOW - 1_000, from: "shop.backend", to: "shop.lead", text: "Hello lead", state: "confirmed" as const },
          { id: "m2", at: NOW - 900, from: "other.backend", to: "other.lead", text: "Not ours", state: "confirmed" as const },
          { id: "m3", at: NOW - 800, from: "shop.backend", to: "shop.lead", text: "Claimed", state: "unconfirmed" as const },
          { id: "m4", at: NOW - 700, from: "Kit", to: "Milo", fromPane: "w1:p5", toPane: "w1:p1", text: "Pane hello", state: "confirmed" as const },
        ],
      } : undefined;
    },
  };
  const svc = createWorkService({ ...fx.deps, feed });
  const m = wire(await svc.read({ t: "work.missions", session: "shop" }));
  if (m.t !== "work.missions") throw new Error("type");
  assert.equal(feedCalls, 0, "the list never waits for the feed");
  const listRow = m.assignments.find((x) => x.id === open.id)!;
  assert.deepEqual(listRow.messages, []);

  const det = wire(await svc.read({ t: "work.assignment", session: "shop", id: open.id }));
  if (det.t !== "work.assignment") throw new Error("type");
  assert.equal(feedCalls, 1);
  assert.deepEqual(det.assignment.messages.map((x) => [x.from, x.to, x.text]), [["N backend", "Milo", "Hello lead"], ["N backend", "Milo", "Pane hello"]]);

  const oldDet = wire(await svc.read({ t: "work.assignment", session: "shop", id: old.id }));
  if (oldDet.t !== "work.assignment") throw new Error("type");
  assert.deepEqual(oldDet.assignment.messages, []);
  assert.deepEqual(oldDet.assignment.conversations, [{ name: "N backend", href: "#/s/shop/t/t/p/w1%3Ap5" }]);

  // V5: a pane id reused by another agent (terminal/gen changed) is not attributed or linked
  fx.tree.panes["w1:p5"] = { ...fx.tree.panes["w1:p5"]!, gen: paneGen("someone-else"), agentName: "backend" } as never;
  let feedCalls2 = 0;
  const svc2 = createWorkService({ ...fx.deps, feed: { get: async (s: string) => { feedCalls2++; return feed.get(s); } } });
  const det2 = wire(await svc2.read({ t: "work.assignment", session: "shop", id: open.id }));
  if (det2.t !== "work.assignment") throw new Error("type");
  assert.equal(feedCalls2, 1);
  assert.deepEqual(det2.assignment.messages.map((x) => x.text), ["Hello lead"], "a pane whose gen/terminal no longer matches ours is not used");
  const oldDet2 = wire(await svc2.read({ t: "work.assignment", session: "shop", id: old.id }));
  if (oldDet2.t !== "work.assignment") throw new Error("type");
  assert.equal(oldDet2.assignment.conversations.length, 0, "no link to a stranger's pane");
});

test("[lc98-x8 V2] 20 open rows with a full feed stay in the list and the briefing counts are not trimmed", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  for (let i = 0; i < 20; i++) {
    addAssign(fx, { id: `b00000${i.toString(16).padStart(2, "0")}`, task: `wfull${String(i).padStart(3, "0")}`, sent: true, ts: NOW - 5000 + i });
  }
  const feedEntries = Array.from({ length: 100 }, (_, i) => ({
    id: `m${i}`, at: NOW - 4000 + i, from: "shop.backend", to: "shop.lead", text: "z".repeat(4000), state: "confirmed" as const,
  }));
  const svc2 = createWorkService({ ...fx.deps, feed: { get: async () => ({ entries: feedEntries }) } });
  const m = wire(await svc2.read({ t: "work.missions", session: "shop" }));
  if (m.t !== "work.missions") throw new Error("type");
  assert.equal(m.assignments.length, 20);
  assert.equal(m.more, undefined);
  assert.ok(m.assignments.every((r) => r.messages.length === 0));
  void svc;
});

test("[lc98-x8 V4/r12-1] no second review after owner verdict, open rework, or old-assignment late deliver", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  // owner verdict on the newest revision: no automatic review queued
  const a = addAssign(fx, { id: "c1000001", task: "wv4a001", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  const q0 = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  const wt = await import("../shared/work.ts");
  const revs = wt.revisionsOf([q0.q.assigns.find((x) => x.id === a.id)!]);
  const d0 = createSha(wt.revisionDigestInput(revs.at(-1)!));
  assert.equal(appendWorkApprove(fx, a.id, 1, d0), true);
  svc.tick(["shop"]);
  let q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((x) => x.kind === "review").length, 0, "owner already decided");

  // open rework: the old done has no review
  const fx2 = mkFx();
  const svc2 = createWorkService(fx2.deps);
  addAssign(fx2, { id: "c2000001", task: "wv4b001", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  addAssign(fx2, { id: "c2000002", task: "wv4b001-r1", worker: "backend", owner: true, review: "frontend", revises: "c2000001", ts: NOW - 5_000 });
  svc2.tick(["shop"]);
  q = readQueue(fx2.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((x) => x.kind === "review").length, 0, "a rework is already open");

  // r12-1: rework done gets one review; delivering to the old assignment later must not add another
  const fx3 = mkFx();
  const svc3 = createWorkService(fx3.deps);
  const root = addAssign(fx3, { id: "c3000001", task: "wv4c001", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  addAssign(fx3, { id: "c3000002", task: "wv4c001-r1", worker: "backend", owner: true, review: "frontend", revises: "c3000001", sent: true, done: true, ts: NOW - 5_000 });
  svc3.tick(["shop"]);
  const f = addFile(fx3, "shop", "late.md", "# late\n");
  assert.equal(appendQueue(fx3.qdir, "shop", { t: "deliver", id: "ddddc001", task: "wv4c001", worker: "backend", a: "c3000001", files: [f], by: "worker", dir: fx3.proj, ts: NOW - 1000 }), "ok");
  svc3.tick(["shop"]);
  q = readQueue(fx3.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.assigns.filter((x) => x.kind === "review").length, 1, "still one review per done assignment");
  void root;
});

test("[lc98-x8 V8/r12-7] a failed base read is reused within a tick and retried on the next; feed scans share the 2-slot cap", async () => {
  const fx = mkFx();
  let reads = 0;
  let bad = true;
  const baseRead = fx.work.read.bind(fx.work);
  const svc = createWorkService({
    ...fx.deps,
    work: { ...fx.work, read: (s: string) => { reads++; return bad ? { ok: false as const, code: "corrupt" as const } : baseRead(s); } },
  });
  addAssign(fx, { id: "d0000001", task: "wfail001", sent: true, ts: NOW });
  void svc.read({ t: "work.missions", session: "shop" });
  await svc.read({ t: "work.missions", session: "shop" });
  assert.equal(reads, 1, "the failed read is cached between reads");
  svc.tick(["shop"]);
  assert.equal(reads, 2, "the tick retries once, not three times");
  svc.tick(["shop"]);
  assert.equal(reads, 3, "each tick tries once for a persistent failure");
  bad = false;
  svc.tick(["shop"]);
  assert.ok(reads >= 4);
  const ok = wire(await svc.read({ t: "work.missions", session: "shop" }));
  assert.equal(ok.t, "work.missions");

  // feed slot limit shared by work reads: two pending scans, the third goes on without messages
  const fx2 = mkFx();
  const open = addAssign(fx2, { id: "d1000001", task: "wlimit01", sent: true, ts: NOW - 5000 });
  let gets = 0;
  let releases: (() => void)[] = [];
  const feed = {
    get: (s: string) => new Promise<{ entries: [] } | undefined>((resolve) => {
      gets++;
      releases.push(() => resolve(s === "shop" ? { entries: [] } : undefined));
    }),
  };
  const svc2 = createWorkService({ ...fx2.deps, feed });
  const p1 = svc2.read({ t: "work.assignment", session: "shop", id: open.id });
  const p2 = svc2.read({ t: "work.assignment", session: "shop", id: open.id });
  const third = wire(await svc2.read({ t: "work.assignment", session: "shop", id: open.id }));
  assert.equal(gets, 2, "only two feed scans run at once");
  assert.equal(third.t, "work.assignment");
  assert.deepEqual(third.assignment.messages, [], "the third read goes on without messages");
  for (const r of releases) r();
  await Promise.all([p1, p2]);
});


test("[lc98-x10 1/6] mission briefing: queued is not in progress; old lead words are dropped, newer ones kept, records first", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "a1000001", task: "wplan0001", worker: "lead", owner: true, mission: "m-1111aaaa", ts: NOW - 5_000, done: true, summary: "Flow defined" });
  addAssign(fx, { id: "b1000002", task: "wshop0001", owner: true, mission: "m-1111aaaa", ts: NOW - 2_000, done: true, summary: "Checkout works" });
  addAssign(fx, { id: "c1000003", task: "wqueue001", worker: "frontend", owner: true, mission: "m-1111aaaa", ts: NOW - 1_000 });
  const old = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" }));
  if (old.t !== "work.mission") throw new Error("type");
  const b0 = old.mission.briefing!;
  assert.equal(b0.lead, undefined, "Milo's older summary does not stand above the newer result");
  assert.match(b0.records ?? "", /N backend completed Task wshop0001: Checkout works\./);
  assert.match(b0.records ?? "", /1 assignment is queued\./);
  assert.doesNotMatch(b0.records ?? "", /in progress/);
  assert.deepEqual(Object.keys(b0)[0], "records");

  addAssign(fx, { id: "d1000004", task: "wplan0002", worker: "lead", owner: true, mission: "m-1111aaaa", ts: NOW - 800, sent: true });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "progress", task: "wplan0002", worker: "lead", label: "Merged and ready", ts: NOW - 500 }), "ok");
  const rawNewer = await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" });
  if (!("t" in rawNewer) || rawNewer.t !== "work.mission") throw new Error("type");
  assert.deepEqual(Object.keys(rawNewer.mission.briefing!), ["records", "lead"], "records sent before the lead's words");
  const newer = wire(rawNewer);
  if (newer.t !== "work.mission") throw new Error("type");
  assert.equal(newer.mission.briefing!.lead, "Merged and ready");
});


test("[lc98-x11 3] Milo's closing summary is shown once, as Milo's words, when it is the newest result", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "b1000001", task: "wshop0001", owner: true, mission: "m-1111aaaa", ts: NOW - 3_000, done: true, summary: "Checkout works" });
  addAssign(fx, { id: "a1000002", task: "wplan0001", worker: "lead", owner: true, mission: "m-1111aaaa", ts: NOW - 1_000, done: true, summary: "Merged and ready" });
  const m = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" }));
  if (m.t !== "work.mission") throw new Error("type");
  const b = m.mission.briefing!;
  assert.equal(b.lead, "Merged and ready");
  assert.match(b.records ?? "", /N backend completed Task wshop0001: Checkout works\./);
  assert.doesNotMatch(b.records ?? "", /Milo completed/);
  assert.equal((b.records ?? "").includes("Merged and ready"), false, "shown once, as his words");
});

test("[lc98-x11 4] a mission with only an open assignment says it is open", async () => {
  const fx = mkFx();
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-2222bbbb", title: "Checkout", objective: "Make checkout work" });
  const open: Assign = {
    id: "f1000001", task: "wopen001", worker: "backend", from: "lead", by: "lead", kind: "task",
    title: "Open task", dependsOn: [], dir: fx.proj, ts: NOW - 1_000, mission: "m-2222bbbb",
  };
  const svc = createWorkService({
    ...fx.deps,
    history: { ...fx.history, readSync: (s: string) => s === "shop" ? bareHistory([open], false) : fx.history.readSync(s) } as unknown as typeof fx.history,
  });
  const m = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-2222bbbb" }));
  if (m.t !== "work.mission") throw new Error("type");
  assert.equal(m.mission.briefing?.records, "1 assignment is open.");
});

test("[lc98-x12 r16] progress words keep Milo's finished Plan in the records", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "a1000001", task: "wplan0001", worker: "lead", owner: true, mission: "m-1111aaaa", title: "Plan", ts: NOW - 5_000, done: true, summary: "Plan ready" });
  addAssign(fx, { id: "b1000002", task: "wplan0002", worker: "lead", owner: true, mission: "m-1111aaaa", ts: NOW - 1_000, sent: true });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "progress", task: "wplan0002", worker: "lead", label: "Step two", ts: NOW - 500 }), "ok");
  const m = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" }));
  if (m.t !== "work.mission") throw new Error("type");
  const b = m.mission.briefing!;
  assert.equal(b.lead, "Step two");
  assert.match(b.records ?? "", /Milo completed Plan: Plan ready\./);
});

test("[lc98-x12 r16] an older summary shown as Milo's words leaves his newer result in the records", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-3333cccc", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "a1000001", task: "wplan0001", worker: "lead", owner: true, mission: "m-3333cccc", title: "Plan", ts: NOW - 3_000, done: true, summary: "Plan ready" });
  addAssign(fx, { id: "b1000002", task: "wplan0002", worker: "lead", owner: true, mission: "m-3333cccc", title: "Newest", ts: NOW - 1_000, done: true });
  const m = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-3333cccc" }));
  if (m.t !== "work.mission") throw new Error("type");
  const b = m.mission.briefing!;
  assert.equal(b.lead, "Plan ready");
  assert.match(b.records ?? "", /Milo completed Newest\./);
  assert.doesNotMatch(b.records ?? "", /Plan ready/);
});

test("[lc98-x13 2] offline is proven only by a stopped session or a running session with its tree", async () => {
  const stateOf = async (opts: { state: string; tree?: boolean; dropBackend?: boolean }): Promise<string> => {
    const fx = mkFx();
    addAssign(fx, { id: "a1000111", task: "w1a2b3c4d-backend", sent: true });
    fx.sessions = [{ name: "shop", state: opts.state }];
    const tree = (s: string) => {
      if (s !== "shop") return undefined;
      if (opts.tree === false) return undefined;
      if (opts.dropBackend === true) {
        const panes = { ...fx.tree.panes };
        delete panes["w1:p5"];
        return { ...fx.tree, panes };
      }
      return fx.tree;
    };
    const svc = createWorkService({ ...fx.deps, hub: { ...fx.deps.hub, tree } });
    const m = wire(await svc.read({ t: "work.missions", session: "shop" }));
    if (m.t !== "work.missions") throw new Error("type");
    return m.assignments[0]!.state;
  };
  assert.equal(await stateOf({ state: "stopped" }), "no_result", "a stopped session is offline even with its old tree");
  assert.equal(await stateOf({ state: "stopped", tree: false }), "no_result");
  assert.equal(await stateOf({ state: "running", dropBackend: true }), "no_result", "a running session whose tree lacks the member proves offline");
  assert.equal(await stateOf({ state: "disconnected", tree: false }), "delivered", "a lost connection proves nothing");
  assert.equal(await stateOf({ state: "disconnected" }), "delivered", "an old tree after a lost connection proves nothing");
  assert.equal(await stateOf({ state: "running", tree: false }), "delivered", "a missing tree of a running session proves nothing");
});

test("[lc98-x13 7] waiting for the input box is reported as no_editor, not hold", async () => {
  const fx = mkFx();
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-4444dddd", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "c1000001", task: "w1a2b3c4d-backend", mission: "m-4444dddd" });
  const svc = createWorkService({ ...fx.deps, waitingOf: () => "no_editor" });
  const m = wire(await svc.read({ t: "work.missions", session: "shop" }));
  if (m.t !== "work.missions") throw new Error("type");
  assert.equal(m.assignments[0]!.reason, "no_editor");
  assert.equal(m.missions[0]!.blockers.find((b) => b.id === "c1000001")?.kind, "cannot_start");
});

test("[lc98-x13 9] missing herdr-queue: work.members says no_cli and assign.create refuses with no_cli", async () => {
  const fx = mkFx();
  const svc = createWorkService({ ...fx.deps, hasQueueCli: () => false });
  const m = wire(await svc.read({ t: "work.members", session: "shop" }));
  if (m.t !== "work.members") throw new Error("type");
  assert.equal(m.why, "no_cli");
  const res = await svc.write({ t: "assign.create", session: "shop", op: "f000000000000001", title: "Task", text: "Do it", to: [{ key: "backend" }], pri: "normal", start: "free", approval: false });
  const parsed = parseWorkServerMsg(JSON.stringify(res));
  assert.equal(parsed?.t, "work.result");
  if (parsed?.t !== "work.result") throw new Error("type");
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, "no_cli");
  const q = readQueue(fx.qdir, "shop") as Extract<ReturnType<typeof readQueue>, { state: "ok" }>;
  assert.equal(q.q.entries.length, 0);
  const wr = fx.work.read("shop");
  assert.equal(wr.ok && wr.fold.requests.length, 0);
});

test("[lc98-x13 9] queueCliInstalled requires the executable herdr-queue wrapper", () => {
  const root = realpathSync(tmpDir("qcli-"));
  roots.push(root);
  mkdirSync(join(root, ".local", "bin"), { recursive: true, mode: 0o700 });
  assert.equal(queueCliInstalled(root), false);
  const wrapper = join(root, ".local", "bin", "herdr-queue");
  writeFileSync(wrapper, "#!/bin/sh\n", { mode: 0o644 });
  assert.equal(queueCliInstalled(root), false, "not executable");
  chmodSync(wrapper, 0o755);
  assert.equal(queueCliInstalled(root), true);
});

test("[lc98-x13 2] work.members says offline only for a stopped session or a running session with its tree", async () => {
  const avail = async (state: string, tree: boolean): Promise<string | undefined> => {
    const fx = mkFx();
    fx.sessions = [{ name: "shop", state }];
    const hub = { ...fx.deps.hub, tree: (s: string) => tree && s === "shop" ? fx.tree : undefined };
    const svc = createWorkService({ ...fx.deps, hub });
    const m = wire(await svc.read({ t: "work.members", session: "shop" }));
    if (m.t !== "work.members") throw new Error("type");
    return m.members.find((x) => x.key === "backend")!.availability;
  };
  assert.equal(await avail("disconnected", false), "Availability not known");
  assert.equal(await avail("running", false), "Availability not known");
  assert.equal(await avail("stopped", false), "Offline: waits until N backend is back");
  assert.equal(await avail("running", true), "Free");
});


test("[lc109] assign.done still starts the chosen reviewer on the next tick", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "aaaa9001", task: "wdone001", worker: "backend", owner: true, review: "frontend", sent: true });
  const res = await svc.write({ t: "assign.done", session: "shop", op: "e100000000000001", id: "aaaa9001" }, { login: "fp" });
  assert.equal(res.ok, true, JSON.stringify(res));
  svc.tick(["shop"]);
  const r = readQueue(fx.qdir, "shop");
  assert.ok(r !== undefined && r.state === "ok");
  const review = r.q.assigns.find((a) => a.kind === "review");
  assert.ok(review !== undefined, "chosen reviewer still starts");
  assert.equal(review.worker, "frontend");
  assert.equal(review.task, "wdone001-rev1");
  assert.equal(review.parent, "wdone001");
});


test("[lc109 r2 1] an owner close is not shown as the worker completing the task in the mission briefing", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  fx.work.append("shop", { t: "mission.create", ts: NOW - 10_000, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "a2000001", task: "wclose01", owner: true, mission: "m-1111aaaa", ts: NOW - 3_000, sent: true });
  const res = await svc.write({ t: "assign.done", session: "shop", op: "e200000000000001", id: "a2000001" }, { login: "fp" });
  assert.equal(res.ok, true, JSON.stringify(res));
  const m = wire(await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" }));
  if (m.t !== "work.mission") throw new Error("type");
  const records = m.mission.briefing?.records ?? "";
  assert.doesNotMatch(records, /completed/i, "the owner closed it, the worker did not complete it");
  assert.equal(records.includes("Checkout works"), false, "no worker summary invented from a close");
});

test("[lc109 r2 3] reviewNext is set on an open owner task with a chosen reviewer, not on another project dir", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  addAssign(fx, { id: "a2000011", task: "wrevnext1", owner: true, review: "frontend", sent: true });
  addAssign(fx, { id: "a2000012", task: "wrevnext2", owner: true, sent: true });
  addAssign(fx, { id: "a2000013", task: "wrevnext3", owner: true, review: "frontend", sent: true, dir: "/other/proj" });
  const ms = wire(await svc.read({ t: "work.missions", session: "shop" }));
  if (ms.t !== "work.missions") throw new Error("type");
  const part = (id: string) => ms.assignments.flatMap((r) => r.parts).find((p) => p.id === id)!;
  assert.equal(part("a2000011").reviewNext, true);
  assert.equal(part("a2000012").reviewNext, undefined);
  assert.equal(part("a2000013").reviewNext, undefined, "another project dir: no automatic review will start");
});


// ---------------------------------------------------------------- lc113-a2 decision alerts

test("[lc113-a2] worker still working: an open question still alerts on the work tick", () => {
  const fx = mkFx();
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: true, result: false } }) },
    quietReason: () => undefined,
    budget: { take: () => true },
    views: { fresh: () => false },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({ ...fx.deps, decisionAlerts: alerts });
  fx.tree.panes["w1:p5"]!.status = "working";
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]);
  assert.deepEqual(delivered, [{ kind: "asked", session: "shop" }]);
});

test("[lc113-a2] a ready_for_review result alerts; in_review does not", () => {
  const fx = mkFx();
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: false, result: true } }) },
    quietReason: () => undefined,
    budget: { take: () => true },
    views: { fresh: () => false },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({ ...fx.deps, decisionAlerts: alerts });
  const b = seedBrief(fx, "wready01", "# Ready\n");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: "aaaa0001", worker: "backend", brief: b.path, task: "wready01", dir: fx.proj, by: "lead", ts: fx.now, title: "Ready", approval: true,
  }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wready01", worker: "backend", by: "worker", ts: fx.now + 10 }), "ok");
  const b2 = seedBrief(fx, "winrev01", "# In review\n");
  assert.equal(appendQueue(fx.qdir, "shop", {
    t: "add", id: "bbbb0002", worker: "backend", brief: b2.path, task: "winrev01", dir: fx.proj, by: "lead", ts: fx.now, title: "Review", review: "frontend",
  }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "winrev01", worker: "backend", by: "worker", ts: fx.now + 10 }), "ok");
  svc.tick(["shop"]);
  assert.deepEqual(delivered, [{ kind: "result", session: "shop", a: "aaaa0001" }]);
});

test("[lc113-a2] digest unchanged: the candidate builder (workviews stateOf) is not called again", () => {
  const fx = mkFx();
  let builds = 0;
  const svc = createWorkService({
    ...fx.deps,
    decisionAlerts: { check: () => {} },
    decisionCandidates: (input) => { builds += 1; return workDecisionCandidates(input); },
  });
  addAssign(fx, { id: "bbbb0002", task: "wopen001", sent: true });
  svc.tick(["shop"]);
  assert.equal(builds, 1, "first sight builds the list once");
  svc.tick(["shop"]);
  assert.equal(builds, 1, "unchanged digest reuses the cached list");
  fx.tree.panes["w1:p5"]!.status = "working";
  svc.tick(["shop"]);
  assert.equal(builds, 1, "an observed reason change does not rebuild the list (stateOf not called)");
  addAssign(fx, { id: "cccc0003", task: "wopen002", sent: true });
  svc.tick(["shop"]);
  assert.equal(builds, 2, "a record digest change rebuilds it");
});

test("[lc113-a2] failed log read: the alert tick is skipped (nothing cleared or sent)", () => {
  const fx = mkFx();
  const calls: Array<{ session: string; candidates: unknown }> = [];
  const failingHistory = Object.assign((session: string) => fx.history(session), fx.history, {
    readSync: (): never => { throw new Error("read failed"); },
  });
  const svc = createWorkService({
    ...fx.deps,
    history: failingHistory,
    decisionAlerts: { check: (session, candidates) => { calls.push({ session, candidates }); } },
  });
  svc.tick(["shop"]);
  assert.deepEqual(calls, [{ session: "shop", candidates: null }]);
});


test("[lc113-a2fix] first tick without a tree then a tree with the same digest: a young question alerts once, an old one stays silent", () => {
  const fx = mkFx();
  let hasTree = false;
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: true, result: false } }) },
    quietReason: () => undefined,
    budget: { take: () => true },
    views: { fresh: () => false },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({
    ...fx.deps,
    hub: { ...fx.deps.hub, tree: (s) => s === "shop" && hasTree ? fx.tree : undefined },
    decisionAlerts: alerts,
  });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", task: "w11111111", text: "Young?", dir: fx.proj, ts: fx.now }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", task: "w22222222", text: "Old?", dir: fx.proj, ts: fx.now - 180_000 }), "ok");
  svc.tick(["shop"]); // first tick: no tree yet
  assert.equal(delivered.length, 0);
  hasTree = true;
  svc.tick(["shop"]); // same digest, but the lead is known now and the candidates rebuild
  assert.deepEqual(delivered, [{ kind: "asked", session: "shop" }]);
  // a later record change rebuilds again: the old one stays silent, the young one was already handled, the new one alerts
  fx.now += 31_000;
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "3333cccc", task: "w33333333", text: "New?", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]);
  assert.equal(delivered.length, 2);
  assert.ok(delivered.every((a) => a.kind === "asked"));
  // after the cooldown, an unrelated record change with no new question pushes nothing: the old question stayed silent
  fx.now += 31_000;
  addAssign(fx, { id: "dddd0004", task: "wopen004", sent: true });
  svc.tick(["shop"]);
  assert.equal(delivered.length, 2, "no replay of the old question after an unrelated record change");
});

test("[lc113-a2fix] a lead tab change rebuilds the candidates so views.fresh uses the new tab", () => {
  const fx = mkFx();
  let quiet: "quiet" | undefined = "quiet";
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: true, result: false } }) },
    quietReason: () => quiet,
    budget: { take: () => true },
    views: { fresh: (_s, tab) => tab === "t2" },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({ ...fx.deps, decisionAlerts: alerts });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", task: "w11111111", text: "Held?", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]); // first sight with lead tab "t", held by quiet
  assert.equal(delivered.length, 0);
  quiet = undefined;
  fx.tree.panes["w1:p1"]!.tabId = "t2"; // the lead moved to another tab; digest is unchanged
  svc.tick(["shop"]);
  assert.equal(delivered.length, 0, "views.fresh is checked on the new tab and marks it handled");
});

test("[lc113-wholefix] no record.json: the team dir comes from the queue log, so a young question on a matched lead alerts", () => {
  const fx = mkFx();
  rmSync(join(fx.root, "teams", "shop", "record.json"), { force: true });
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: true, result: false } }) },
    quietReason: () => undefined,
    budget: { take: () => true },
    views: { fresh: () => false },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({ ...fx.deps, record: () => null, decisionAlerts: alerts });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]);
  assert.deepEqual(delivered, [{ kind: "asked", session: "shop" }]);
});

// ---------------------------------------------------------------- [lc116-s2] work.decisions read

test("[lc116-s2] work.decisions: no record.json still gives the questions and the matched lead pane; 72 h old ask is gone", async () => {
  const fx = mkFx();
  rmSync(join(fx.root, "teams", "shop", "record.json"), { force: true });
  const svc = createWorkService({ ...fx.deps, record: () => null });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", text: "Old?", task: "w22222222", dir: fx.proj, ts: fx.now - 72 * 3_600_000 - 1 }), "ok");
  const d = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.deepEqual(d.asks?.map((a) => [a.id, a.text]), [["1111aaaa", "Which one?"]]);
  assert.equal(d.leadPane, "w1:p1");
  assert.deepEqual(d.lead, { name: "Milo", avatar: "milo" });
  assert.deepEqual(d.results, []);
  assert.equal(d.unpaired, undefined);
});

test("[lc116-s2] work.decisions: results without a present lead, unpaired count, container, unreadable, incomplete notice", async () => {
  const fx = mkFx();
  const b = seedBrief(fx, "wready001", "# Ready\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "add", id: "aaaa0001", worker: "backend", brief: b.path, task: "wready001", dir: fx.proj, by: "lead", ts: fx.now, title: "Ready", approval: true }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: "aaaa0001", ts: fx.now + 1 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wready001", worker: "backend", by: "worker", ts: fx.now + 10 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Q1?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", text: "Q2?", task: "w22222222", dir: fx.proj, ts: fx.now - 10 }), "ok");
  const svc = createWorkService(fx.deps);
  const ok = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (ok.t !== "work.decisions" || ok.state !== "ok") throw new Error("type");
  assert.deepEqual(ok.results, [{ id: "aaaa0001", title: "Ready", member: { name: "N backend", avatar: "kit" }, at: fx.now + 10 }]);
  assert.equal(ok.asks?.length, 2);
  assert.equal(ok.leadPane, "w1:p1");

  // recorded lead no longer matches the tree: questions counted, not listed; results stay
  fx.tree.panes["w1:p1"]!.gen = paneGen("term_other");
  const gone = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (gone.t !== "work.decisions" || gone.state !== "ok") throw new Error("type");
  assert.deepEqual(gone.asks, []);
  assert.equal(gone.unpaired, 2);
  assert.equal(gone.leadPane, undefined);
  assert.deepEqual(gone.results, ok.results);

  // container carries no items
  const cont = await createWorkService({ ...fx.deps, isContainer: () => true }).read({ t: "work.decisions", session: "shop" });
  assert.deepEqual(cont, { t: "work.decisions", session: "shop", state: "container" });

  // failed history read -> unreadable, no items
  const failing = Object.assign((s: string) => fx.history(s), fx.history, { readSync: () => bareHistory([], true) });
  const bad = await createWorkService({ ...fx.deps, history: failing as unknown as typeof fx.history }).read({ t: "work.decisions", session: "shop" });
  assert.deepEqual(bad, { t: "work.decisions", session: "shop", state: "unreadable" });

  // incomplete gives the notice
  writeFileSync(join(fx.qdir, "shop.jsonl"), "not json\n", { flag: "a" });
  const inc = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (inc.t !== "work.decisions" || inc.state !== "ok") throw new Error("type");
  assert.equal(inc.notice, "Some older records could not be read.");
});

test("[lc116-sfix] work.decisions lists the lead pane and questions only while the session is running", async () => {
  const fx = mkFx();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  const svc = createWorkService(fx.deps);
  const ok = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (ok.t !== "work.decisions" || ok.state !== "ok") throw new Error("type");
  assert.equal(ok.leadPane, "w1:p1");
  assert.equal(ok.asks?.length, 1);
  fx.sessions = [{ name: "shop", state: "disconnected" }];
  const gone = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (gone.t !== "work.decisions" || gone.state !== "ok") throw new Error("type");
  assert.equal(gone.leadPane, undefined, "no lead pane while the session is not running");
  assert.deepEqual(gone.asks, [], "questions counted, not listed");
  assert.equal(gone.unpaired, 1);
  fx.sessions = [{ name: "shop", state: "running" }];
  const back = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (back.t !== "work.decisions" || back.state !== "ok") throw new Error("type");
  assert.equal(back.leadPane, "w1:p1");
  assert.equal(back.asks?.length, 1);
});

test("[lc116-headfix] a lead change moves work.head once, with no extra alert and no loop when the tree is unchanged", async () => {
  const fx = mkFx();
  const stPath = join(fx.proj, ".herdr-team", "state.json");
  const moveLead = (pane: string, terminal: string): void => {
    const st = JSON.parse(readFileSync(stPath, "utf8")) as Record<string, unknown>;
    writeFileSync(stPath, JSON.stringify({ ...st, lead_pane: pane, lead_terminal: terminal }), { mode: 0o600 });
  };
  const delivered: DecisionAlert[] = [];
  const alerts = createDecisionAlerts({
    settings: { get: () => ({ decisionAlerts: { ask: true, result: false } }) },
    quietReason: () => undefined,
    budget: { take: () => true },
    views: { fresh: () => false },
    deliver: (a) => { delivered.push(a); },
    now: () => fx.now,
  });
  const svc = createWorkService({ ...fx.deps, decisionAlerts: alerts });
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111bbbb", text: "Which one?", task: "w11112222", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]); // baseline: alert delivered once
  assert.deepEqual(delivered, [{ kind: "asked", session: "shop" }]);
  const base = heads.length;

  // the confirmed lead moves to another pane: the head moves so the client drops answer buttons for the old pane
  moveLead("w1:p5", "term_b");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "lead pane change bumps work.head");
  assert.equal(delivered.length, 1, "no repeated alert after the lead moved");
  const d = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.leadPane, "w1:p5", "the inbox read names the new lead pane");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "unchanged tree does not bump again");
  assert.equal(delivered.length, 1, "no repeated alert on the next tick");

  // a gone lead and its return also move the head once each, without replaying the held alert
  fx.tree.panes["w1:p5"]!.gen = paneGen("term_other");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 2, "a gone lead bumps work.head");
  fx.tree.panes["w1:p5"]!.gen = paneGen("term_b");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 3, "the lead coming back bumps work.head");
  assert.equal(delivered.length, 1, "no repeated alert when the lead comes back");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 3, "stable again after the lead is back");
});

test("[lc116-wfix1] a read before the hub tree arrives is corrected by the first tick with one head, then stays stable", async () => {
  const fx = mkFx();
  let treeReady = false;
  const svc = createWorkService({
    ...fx.deps,
    hub: { ...fx.deps.hub, tree: (s) => s === "shop" && treeReady ? fx.tree : undefined },
  });
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  const base = heads.length;
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111cccc", text: "Which one?", task: "w11113333", dir: fx.proj, ts: fx.now }), "ok");
  const early = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (early.t !== "work.decisions" || early.state !== "ok") throw new Error("type");
  assert.equal(early.leadPane, undefined, "no tree yet: no lead pane");
  assert.equal(early.unpaired, 1, "the question is counted as unpaired");
  treeReady = true;
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "the first tick with the lead present bumps work.head once");
  const after = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (after.t !== "work.decisions" || after.state !== "ok") throw new Error("type");
  assert.equal(after.leadPane, "w1:p1", "the inbox read names the lead");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "the next tick does not bump again");
});

test("[lc116-wfix1] a read while disconnected is corrected when the session runs again, with one head and no loop", async () => {
  const fx = mkFx();
  const svc = createWorkService(fx.deps);
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111dddd", text: "Which one?", task: "w11114444", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]); // baseline
  const base = heads.length;
  const running = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (running.t !== "work.decisions" || running.state !== "ok") throw new Error("type");
  assert.equal(running.leadPane, "w1:p1");
  fx.sessions = [{ name: "shop", state: "disconnected" }];
  const gone = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (gone.t !== "work.decisions" || gone.state !== "ok") throw new Error("type");
  assert.equal(gone.leadPane, undefined, "disconnected read has no lead pane");
  assert.equal(gone.unpaired, 1);
  fx.sessions = [{ name: "shop", state: "running" }];
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "the first tick after running again bumps work.head once");
  const back = wire(await svc.read({ t: "work.decisions", session: "shop" }));
  if (back.t !== "work.decisions" || back.state !== "ok") throw new Error("type");
  assert.equal(back.leadPane, "w1:p1", "the inbox read names the lead again");
  svc.tick(["shop"]);
  assert.equal(heads.length, base + 1, "the next tick does not bump again");
});

// ---- [af1] the cost of one change does not grow with old history (A2-1, A4-3) --------------------------------

/** `n` archive segments of closed work (distinct ids) plus a short live log. */
function oldHistory(fx: Fx, n: number): string[] {
  const texts: string[] = [];
  const folder = join(fx.qdir, "archive", "shop");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(join(fx.qdir, "archive"), 0o700);
  for (let s = 1; s <= n + 1; s++) {
    let text = "";
    for (let i = 0; i < 20; i++) {
      const id = (s * 1000 + i).toString(16).padStart(8, "0");
      const task = `old${s}x${i}`, ts = NOW - 10_000_000 + s * 1000 + i * 10;
      text += encodeQueueEvent({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "Old work", dir: fx.proj, ts });
      text += encodeQueueEvent({ t: "progress", task, worker: "backend", label: "half way", done: 1, total: 2, ts: ts + 1 });
      text += encodeQueueEvent({ t: "done", task, worker: "backend", by: "worker", ts: ts + 2, summary: "it works" });
    }
    texts.push(text);
    writeFileSync(s <= n ? join(folder, `${String(s).padStart(6, "0")}.jsonl`) : join(fx.qdir, "shop.jsonl"), text, { mode: 0o600 });
  }
  return texts;
}
const appendLive = (fx: Fx, e: QueueEvent): void => { appendFileSync(join(fx.qdir, "shop.jsonl"), encodeQueueEvent(e)); };

function counted<T>(f: () => T): { out: T; parsed: number; written: number } {
  const { parse, stringify } = JSON;
  let parsed = 0, written = 0;
  JSON.parse = ((...a: Parameters<typeof parse>) => { parsed++; return parse(...a); }) as typeof parse;
  JSON.stringify = ((...a: Parameters<typeof stringify>) => { written++; return stringify(...a); }) as typeof stringify;
  try { return { out: f(), parsed, written }; } finally { JSON.parse = parse; JSON.stringify = stringify; }
}

test("[af1] after an append, the work parses and serialises nothing of the old segments again", () => {
  const cost = (n: number) => {
    const fx = mkFx();
    oldHistory(fx, n);
    const svc = createWorkService(fx.deps);
    assert.equal(svc.assigns("shop")!.assigns.length, (n + 1) * 20);
    appendLive(fx, { t: "progress", task: "old1x1", worker: "backend", label: "one more", ts: NOW });
    const c = counted(() => svc.assigns("shop"));
    return { parsed: c.parsed, written: c.written };
  };
  assert.deepEqual(cost(8), cost(1));
});

test("[af1] repeated work.journal asks read the history once; an append, even one the digest does not see, and a new name read again", async () => {
  const fx = mkFx();
  const texts = oldHistory(fx, 2);
  let reads = 0;
  const history = Object.assign((s: string) => fx.history(s), fx.history, {
    textsSync: (s: string) => { reads++; return fx.history.textsSync(s); },
  });
  const svc = createWorkService({ ...fx.deps, history });
  const ask = async () => {
    const m = wire(await svc.read({ t: "work.journal", session: "shop", from: 0, to: NOW + 1 }));
    if (m.t !== "work.journal") throw new Error("type");
    return m.events;
  };
  const names = (k: string) => k === "owner" ? "You" : k === "lead" ? "Milo" : k === "backend" ? "N backend" : k;
  const expected = (live: string) => journalPage(journalOf({ queue: [...texts.slice(0, 2), live], work: "", nameOf: names }).entries).events;
  const first = await ask();
  assert.deepEqual(first, expected(texts[2]!));
  assert.deepEqual(await ask(), first);
  assert.equal(reads, 1);
  appendLive(fx, { t: "ask", id: "0000aaaa", text: "Which one?", dir: fx.proj, ts: NOW });
  appendLive(fx, { t: "askclear" });
  const next = await ask();
  assert.equal(next[0]!.kind, "asked");
  assert.deepEqual(next, expected(readFileSync(join(fx.qdir, "shop.jsonl"), "utf8")));
  assert.equal(reads, 2);
  (fx.rec.lead as { name: string }).name = "Mira";
  assert.equal((await ask())[0]!.actor, "Mira");
});

test("[af1] the head moves on a change in the live log or in a segment, not when the same facts move into a segment", () => {
  const fx = mkFx();
  oldHistory(fx, 2);
  const svc = createWorkService(fx.deps);
  svc.tick(["shop"]);
  let head = svc.rev("shop");
  const moved = () => { svc.tick(["shop"]); const was = head; head = svc.rev("shop"); return head !== was; };
  appendLive(fx, { t: "amend", id: (1000).toString(16).padStart(8, "0"), ts: NOW, title: "Renamed, long after" });
  assert.equal(moved(), true, "an amend of an archived assignment");
  assert.equal(rotateQueue(fx.qdir, "shop", { threshold: 1, minGain: -Infinity }).result, "rotated");
  assert.equal(moved(), false, "rotation changes no fact");
  writeFileSync(join(fx.qdir, "archive", "shop", "000009.jsonl"),
    encodeQueueEvent({ t: "amend", id: (2000).toString(16).padStart(8, "0"), ts: NOW, title: "In a segment" }), { mode: 0o600 });
  assert.equal(moved(), true, "a new segment that changes an old assignment");
});

test("[af1] the cached history of a session that is gone is dropped on the tick", () => {
  const fx = mkFx();
  oldHistory(fx, 2);
  const svc = createWorkService(fx.deps);
  svc.tick(["shop"]);
  const before = fx.history.readSync("shop").old;
  assert.equal(fx.history.readSync("shop").old, before, "unchanged segments are not merged again");
  fx.sessions.length = 0;
  svc.tick([]);
  assert.notEqual(fx.history.readSync("shop").old, before);
});

// ---- [af2] the tick and the views do not grow with finished history --------------------------

const segFile = (fx: Fx, s: number): string => join(fx.qdir, "archive", "shop", `${String(s).padStart(6, "0")}.jsonl`);
const recorded = (fx: Fx, id: string, task: string, o: { approval?: true; review?: string; kind?: "review"; parent?: string; worker?: string; ts: number }): string => {
  const worker = o.worker ?? "backend";
  const { worker: _w, ts, kind, ...more } = o;
  return encodeQueueEvent({ t: "assign", id, task, worker, from: "lead", by: "lead", kind: kind ?? "task", title: `Task ${task}`, dir: fx.proj, ts, ...more })
    + encodeQueueEvent({ t: "done", task, worker, by: "worker", ts: ts + 1, ...(kind === "review" ? { verdict: "approved" as const } : {}) });
};
const ownerApproves = (fx: Fx, id: string, lines: string, n: number): void => {
  const rev = revisionsOf(foldQueue(lines, null).assigns).at(-1)!;
  assert.equal(fx.work.append("shop", { t: "review", ts: NOW - 1000, op: createSha(`r${n}`).slice(0, 16), a: id, rev: rev.rev, digest: createSha(revisionDigestInput(rev)), verdict: "approved" }), "ok");
};

test("[af2] the alert tick looks only at what can still alert: approved history costs it nothing and the list is the same", () => {
  const run = (n: number) => {
    const fx = mkFx();
    oldHistory(fx, n);
    for (let s = 1; s <= n; s++) {
      const id = (500_000 + s).toString(16).padStart(8, "0");
      const lines = recorded(fx, id, `ok${s}`, { approval: true, ts: NOW - 500_000 + s });
      appendFileSync(segFile(fx, s), lines);
      ownerApproves(fx, id, lines, s);
    }
    appendFileSync(segFile(fx, 1), recorded(fx, "0000beef", "waits", { approval: true, ts: NOW - 400_000 }));
    const looked: string[][] = [];
    let results: string[] = [];
    const svc = createWorkService({
      ...fx.deps,
      decisionAlerts: { check: (_s, c) => { if (c) results = c.results.map((r) => r.assignment); } },
      decisionCandidates: (input) => { looked.push(input.fold.assigns.map((a) => a.id)); return workDecisionCandidates(input); },
    });
    const tick = (): string[] => { svc.tick(["shop"]); return looked.at(-1)!; };
    tick();
    assert.deepEqual(results, ["0000beef"]);
    appendLive(fx, { t: "amend", id: (1000).toString(16).padStart(8, "0"), ts: NOW, title: "Renamed" });
    const after = tick();
    assert.deepEqual(results, ["0000beef"]);
    // a late hand-in to an approved one is a new version: it waits for the owner again
    const file = addFile(fx, "shop", "more.md", "more\n");
    appendLive(fx, { t: "deliver", id: "0000d001", task: "ok1", worker: "backend", a: (500_001).toString(16).padStart(8, "0"), files: [file], by: "worker", dir: fx.proj, ts: NOW, late: true });
    tick();
    assert.deepEqual(results, [(500_001).toString(16).padStart(8, "0"), "0000beef"]);
    return after;
  };
  assert.deepEqual(run(1), ["0000beef"]);
  assert.deepEqual(run(8), ["0000beef"]);
});

test("[af2] a chain left out of the alerts comes back when its review arrives", () => {
  const fx = mkFx();
  oldHistory(fx, 1);
  appendFileSync(segFile(fx, 1), recorded(fx, "0000beef", "gated", { approval: true, review: "frontend", ts: NOW - 400_000 }));
  let results: string[] = [];
  const svc = createWorkService({ ...fx.deps, decisionAlerts: { check: (_s, c) => { if (c) results = c.results.map((r) => r.assignment); } } });
  svc.tick(["shop"]);
  appendLive(fx, { t: "amend", id: (1000).toString(16).padStart(8, "0"), ts: NOW, title: "Renamed" });
  svc.tick(["shop"]);
  assert.deepEqual(results, [], "in review: not waiting for the owner");
  appendFileSync(join(fx.qdir, "shop.jsonl"), recorded(fx, "0000cafe", "gated-rev1", { kind: "review", parent: "gated", worker: "frontend", ts: NOW - 100 }));
  svc.tick(["shop"]);
  assert.deepEqual(results, ["0000beef"]);
});

test("[af2] reviewed history is not examined again on every tick", () => {
  const fx = mkFx();
  oldHistory(fx, 1);
  let lines = "";
  for (let i = 0; i < 30; i++) {
    const id = (600_000 + i).toString(16).padStart(8, "0");
    lines += recorded(fx, id, `rv${i}`, { review: "frontend", ts: NOW - 300_000 + i * 10 })
      + recorded(fx, (700_000 + i).toString(16).padStart(8, "0"), `rv${i}-rev1`, { kind: "review", parent: `rv${i}`, worker: "frontend", ts: NOW - 300_000 + i * 10 + 5 });
    assert.equal(fx.work.append("shop", { t: "request", ts: NOW - 300_000, op: createSha(`q${i}`).slice(0, 16), hash: createSha(`h${i}`), planned: [id] }), "ok");
  }
  appendFileSync(segFile(fx, 1), lines);
  const svc = createWorkService(fx.deps);
  svc.tick(["shop"]);
  // the segment's assignments are the same objects from now on: count who reads their reviewer
  let looked = 0;
  for (const a of fx.history.readSync("shop").old.list) {
    const review = a.review;
    if (review !== undefined) Object.defineProperty(a, "review", { get: () => { looked++; return review; }, enumerable: true, configurable: true });
  }
  svc.tick(["shop"]);
  appendLive(fx, { t: "amend", id: (1000).toString(16).padStart(8, "0"), ts: NOW, title: "Renamed" });
  svc.tick(["shop"]);
  assert.equal(looked, 0);
  assert.equal(svc.assigns("shop")!.assigns.length, 40 + 60, "nothing was added");
});

test("[af2] a view is built once per state: asked again it is the same answer; a change, a status or the clock make a new one", async () => {
  const fx = mkFx();
  fx.work.append("shop", { t: "mission.create", ts: NOW, op: "1111222233334444", id: "m-1111aaaa", title: "Checkout", objective: "Make checkout work" });
  addAssign(fx, { id: "aaaa0001", task: "wmemo001", sent: true, mission: "m-1111aaaa" });
  const svc = createWorkService(fx.deps);
  const asksOf = [
    { t: "work.missions" }, { t: "work.mission", id: "m-1111aaaa" }, { t: "work.assignment", id: "aaaa0001" },
    { t: "work.deliverables" }, { t: "work.members" }, { t: "work.decisions" },
  ] as const;
  for (const a of asksOf) {
    const first = await svc.read({ ...a, session: "shop" });
    fx.now += 7;
    assert.equal(await svc.read({ ...a, session: "shop" }), first, a.t);
  }
  const missions = async () => {
    const m = await svc.read({ t: "work.missions", session: "shop" });
    if (!("t" in m) || m.t !== "work.missions") throw new Error("type");
    return m;
  };
  const delivered = await missions();
  assert.equal(delivered.assignments[0]!.state, "delivered");
  // the clock: idle long enough after the send is "no result", with nothing written
  const idle = fx.tree.panes["w1:p5"]!;
  fx.now = NOW + 30 * 60_000;
  const noResult = await missions();
  assert.equal(noResult.assignments[0]!.state, "no_result");
  assert.equal(await missions(), noResult);
  idle.status = "working";
  const working = await missions();
  assert.equal(working.assignments[0]!.state, "working");
  appendLive(fx, { t: "amend", id: "aaaa0001", ts: NOW, title: "Renamed" });
  const renamed = await missions();
  assert.equal(renamed.assignments[0]!.title, "Renamed");
  assert.equal(await missions(), renamed);
  // an old question leaves the list when its time is up
  appendLive(fx, { t: "ask", id: "0000aaaa", text: "Which one?", task: "wmemo001", dir: fx.proj, ts: fx.now });
  const inbox = async () => {
    const m = await svc.read({ t: "work.decisions", session: "shop" });
    if (!("t" in m) || m.t !== "work.decisions" || m.state !== "ok") throw new Error("type");
    return m;
  };
  assert.equal((await inbox()).asks.length, 1);
  fx.now += ASK_MAX_AGE_MS + 1;
  assert.equal((await inbox()).asks.length, 0);
  // a queued part counts as stuck after two minutes: the mission says so without anything written
  addAssign(fx, { id: "aaaa0002", task: "wmemo002", worker: "frontend", mission: "m-1111aaaa", ts: fx.now });
  appendLive(fx, { t: "cancel", id: "aaaa0001", ts: fx.now, final: true });
  const status = async () => {
    const m = await svc.read({ t: "work.mission", session: "shop", id: "m-1111aaaa" });
    if (!("t" in m) || m.t !== "work.mission") throw new Error("type");
    return m.mission.status;
  };
  const fresh = await status();
  fx.now += 3 * 60_000;
  assert.notEqual(await status(), fresh);
});

test("[af2] a view built while the session has no tree yet is not handed out once the tree is there", async () => {
  const fx = mkFx();
  let tree: SessionTree | undefined;
  addAssign(fx, { id: "aaaa0001", task: "wtree001", sent: true, ts: NOW - 30 * 60_000 });
  const svc = createWorkService({ ...fx.deps, record: () => null, hub: { ...fx.deps.hub, tree: () => tree } });
  const state = async () => {
    const m = wire(await svc.read({ t: "work.missions", session: "shop" }));
    if (m.t !== "work.missions") throw new Error("type");
    return m.assignments[0]!.state;
  };
  assert.equal(await state(), "delivered");
  tree = fx.tree;
  assert.equal(await state(), "no_result");
});

test("[af2] a view built without a brief it could not read is kept for a minute at most", async () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wbrief01", sent: true });
  const text = "# Late\n\n## Objective\n\nArrives later.\n";
  assert.equal(fx.work.append("shop", { t: "brief", ts: NOW, op: "aaaa111122223333", a: "aaaa0001", sha: createSha(text) }), "ok");
  const svc = createWorkService(fx.deps);
  const ask = async () => {
    const m = await svc.read({ t: "work.assignment", session: "shop", id: "aaaa0001" });
    if (!("t" in m) || m.t !== "work.assignment") throw new Error("type");
    return m.brief;
  };
  assert.equal(await ask(), undefined);
  const without = await svc.read({ t: "work.assignment", session: "shop", id: "aaaa0001" });
  fx.now += 59_000;
  assert.equal(await svc.read({ t: "work.assignment", session: "shop", id: "aaaa0001" }), without, "a brief that is gone does not switch the memo off");
  putBytes(fx.workDir, "shop", Buffer.from(text));
  fx.now += 1_000;
  assert.match((await ask())!, /Arrives later/);
});

test("[af2] a kept view follows everything it was built from: each change reads as in a service that has kept nothing", async () => {
  type Ask = { t: "work.missions" } | { t: "work.assignment"; id: string };
  interface Row { name: string; ask?: Ask; setup?: (fx: Fx) => Partial<WorkServiceDeps> & { change: () => void } }
  const missions: Ask = { t: "work.missions" };
  const late = "# Late\n\n## Objective\n\nArrives later.\n";
  const rows: Row[] = [
    { name: "tree", setup: (fx) => {
      let tree: SessionTree | undefined;
      return { record: () => null, hub: { ...fx.deps.hub, tree: () => tree }, change: () => { tree = fx.tree; } };
    } },
    { name: "session state", setup: (fx) => ({ change: () => { fx.sessions[0]!.state = "stopped"; } }) },
    { name: "record", setup: (fx) => {
      let rec = fx.rec;
      return { record: () => rec, change: () => { rec = { ...rec, members: rec.members.map((m) => ({ ...m, name: `New ${m.key}` })) }; } };
    } },
    { name: "team state", ask: { t: "work.assignment", id: "aaaa0001" }, setup: (fx) => (fx.now = NOW + 100, {
      feed: { get: async () => ({ entries: [{ id: "m1", at: NOW + 50, from: "team.backend", to: "team.lead", text: "about wrow0001", state: "confirmed" as const }] }) },
      change: () => {
        const path = join(fx.proj, ".herdr-team", "state.json");
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), prefix: "other" }), { mode: 0o600 });
      },
    }) },
    { name: "pause", setup: (fx) => ({ change: () => { fx.pausedSet!.add("shop"); } }) },
    { name: "waitingOf", setup: () => {
      let waiting: "draft" | undefined;
      return { waitingOf: () => waiting, change: () => { waiting = "draft"; } };
    } },
    { name: "tab id", ask: { t: "work.assignment", id: "aaaa0001" }, setup: (fx) => ({ change: () => { fx.tree.panes["w1:p5"]!.tabId = "t2"; } }) },
    { name: "missing brief", ask: { t: "work.assignment", id: "aaaa0001" }, setup: (fx) => {
      assert.equal(fx.work.append("shop", { t: "brief", ts: NOW, op: "aaaa111122223333", a: "aaaa0001", sha: createSha(late) }), "ok");
      return { change: () => { putBytes(fx.workDir, "shop", Buffer.from(late)); fx.now += 60_000; } };
    } },
    { name: "unreadable log", setup: (fx) => {
      let broken = true;
      return {
        work: { ...fx.work, read: (s: string) => broken ? { ok: false } as never : fx.work.read(s) },
        change: () => { broken = false; fx.now += 6_000; }, // a failed read is held for 5 s
      };
    } },
  ];
  for (const row of rows) {
    const fx = mkFx();
    addAssign(fx, { id: "aaaa0001", task: "wrow0001", sent: true });
    addAssign(fx, { id: "aaaa0002", task: "wrow0002", worker: "frontend" });
    const { change, ...over } = row.setup!(fx);
    const deps = { ...fx.deps, ...over };
    const svc = createWorkService(deps);
    const ask: Ask & { session: string } = { ...(row.ask ?? missions), session: "shop" };
    const before = wire(await svc.read(ask));
    change();
    const fresh = wire(await createWorkService(deps).read(ask));
    assert.notDeepEqual(fresh, before, `${row.name}: the change shows`);
    assert.deepEqual(wire(await svc.read(ask)), fresh, row.name);
  }
});

test("[af2] a new scan of the same messages does not build a view again; a changed message does", async () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wfeed001", sent: true });
  const entry = { id: "m1", at: NOW - 100, from: "shop.backend", to: "shop.lead", text: "about wfeed001", state: "confirmed" as const };
  const svc = createWorkService({ ...fx.deps, feed: { get: async () => ({ entries: [{ ...entry }] }) } });
  const ask = () => svc.read({ t: "work.assignment", session: "shop", id: "aaaa0001" });
  const first = await ask();
  assert.equal(await ask(), first);
  entry.text = "about wfeed001, again";
  assert.notEqual(await ask(), first);
});

test("[af2] after a queue change the unchanged work log is not parsed again", () => {
  const cost = (events: number) => {
    const fx = mkFx();
    oldHistory(fx, 1);
    for (let i = 0; i < events; i++) fx.work.append("shop", { t: "request", ts: NOW, op: createSha(`o${i}`).slice(0, 16), hash: createSha(`h${i}`), planned: [(900_000 + i).toString(16).padStart(8, "0")] });
    const svc = createWorkService(fx.deps);
    svc.assigns("shop");
    appendLive(fx, { t: "progress", task: "old1x1", worker: "backend", label: "one more", ts: NOW });
    return counted(() => svc.assigns("shop")).parsed;
  };
  assert.equal(cost(40), cost(1));
});

test("[af2] what was kept for a session that is no longer listed is let go", () => {
  const fx = mkFx();
  const forgotten: string[] = [];
  const svc = createWorkService({
    ...fx.deps,
    work: { ...fx.work, forget: (s: string) => { forgotten.push(`work ${s}`); } },
    decisionAlerts: { check: () => {}, forget: (s) => { forgotten.push(`alerts ${s}`); } },
  });
  addAssign(fx, { id: "aaaa0001", task: "wprune01", done: true, report: "wprune01.md" });
  svc.tick(["shop"]); // the report is missing: remembered, never retried
  writeFileSync(join(fx.proj, ".herdr-team", "reports", "wprune01.md"), "# Here now\n", { mode: 0o600 });
  const delivered = () => readFileSync(join(fx.qdir, "shop.jsonl"), "utf8").includes('"t":"deliver"');
  svc.tick(["shop"]);
  assert.equal(delivered(), false);
  fx.sessions.length = 0;
  svc.tick([]);
  assert.deepEqual(forgotten, ["work shop", "alerts shop"]);
  fx.sessions.push({ name: "shop", state: "running" });
  svc.tick(["shop"]);
  assert.equal(delivered(), true, "a new session of that name starts with nothing remembered");
});

test("[af2] an automatic review whose write failed is tried again after ten minutes, with nothing else changed", () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wfail901", owner: true, review: "frontend", sent: true, done: true, ts: NOW - 10_000 });
  let failing = true;
  const svc = createWorkService({ ...fx.deps, work: { ...fx.work, append: (s: string, ev: WorkEvent) => failing ? "failed" : fx.work.append(s, ev) } });
  const reviewed = () => readFileSync(join(fx.qdir, "shop.jsonl"), "utf8").includes('"kind":"review"');
  svc.tick(["shop"]);
  failing = false;
  fx.now += 10 * 60_000 - 1;
  svc.tick(["shop"]);
  assert.equal(reviewed(), false);
  fx.now += 1;
  svc.tick(["shop"]);
  assert.equal(reviewed(), true);
});

test("[af2] a subscribed session that was off the list hears of the change at its first tick back", () => {
  const fx = mkFx();
  addAssign(fx, { id: "aaaa0001", task: "wback001", sent: true });
  const svc = createWorkService(fx.deps);
  const heads: number[] = [];
  svc.subscribe("shop", (m) => heads.push(m.rev));
  svc.tick(["shop"]);
  const before = heads.length;
  fx.sessions.length = 0;
  svc.tick([]);
  appendLive(fx, { t: "amend", id: "aaaa0001", ts: NOW, title: "Renamed meanwhile" });
  fx.sessions.push({ name: "shop", state: "running" });
  svc.tick(["shop"]);
  assert.equal(heads.length, before + 1);
});

// ---------------------------------------------------------------- [lc130-n] needs push

type NeedsMsg = Extract<ServerMsg, { t: "needs" }>;
const needsOf = (msg: NeedsMsg, session: string): NeedsRow | undefined => msg.sessions.find((r) => r.session === session);
const waitNeeds = async (cond: () => boolean, note: string): Promise<void> => {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail(note);
};
const settleNeeds = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve)); };

test("[lc130-n] needs.sub: one row per visible session, counts equal the inbox, hidden absent, container state, stopped session included", async () => {
  const fx = mkFx();
  const br = seedBrief(fx, "wready01", "# Ready\n");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "add", id: "a2000001", worker: "backend", brief: br.path, task: "wready01", dir: fx.proj, by: "lead", ts: fx.now - 5_000, title: "Ready task", approval: true }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "sent", id: "a2000001", ts: fx.now - 4_000 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "done", task: "wready01", worker: "backend", by: "worker", ts: fx.now - 2_000 }), "ok");
  addAssign(fx, { id: "b2000002", task: "wopen001", sent: true, worker: "backend", title: "Open task" });
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now - 3_000 }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", text: "Second?", task: "w22222222", dir: fx.proj, ts: fx.now - 1_000 }), "ok");
  const b = seedBrief(fx, "wold0001", "# Old\n");
  assert.equal(appendQueue(fx.qdir, "old", { t: "add", id: "b1000001", worker: "backend", brief: b.path, task: "wold0001", dir: fx.proj, by: "lead", ts: fx.now, title: "Old task" }), "ok");
  // files for the hidden session exist but it must never appear
  assert.equal(appendQueue(fx.qdir, "webui-test-9", { t: "ask", id: "3333cccc", text: "Hidden?", task: "w33333333", dir: fx.proj, ts: fx.now }), "ok");
  fx.sessions = [
    { name: "shop", state: "running" },
    { name: "old", state: "stopped" },
    { name: "box", state: "running" },
    { name: "webui-test-9", state: "running" },
  ];
  const svc = createWorkService({ ...fx.deps, hideSessions: ["webui-test-"], isContainer: (s) => s === "box" });
  const wire = await svc.read({ t: "work.decisions", session: "shop" });
  if (!("t" in wire) || wire.t !== "work.decisions" || wire.state !== "ok") throw new Error("type");
  let got: NeedsMsg | undefined;
  const unsub = svc.subscribeNeeds((m) => { got = m; });
  await waitNeeds(() => got !== undefined, "answered");
  assert.ok(got, "answered");
  assert.deepEqual(got.sessions.map((r) => r.session), ["box", "old", "shop"], "visible sessions only, sorted");
  const shop = needsOf(got, "shop")!;
  assert.equal(shop.state, "ok");
  assert.equal(shop.asks, wire.asks.length + (wire.unpaired ?? 0));
  assert.equal(shop.asks, 2);
  assert.equal(shop.results, wire.results.length);
  assert.equal(shop.results, 1);
  assert.equal(shop.resultId, wire.results[0]!.id);
  assert.equal(shop.askSince, fx.now - 3_000);
  assert.equal(shop.resultSince, wire.results[0]!.at);
  assert.deepEqual(shop.lead, wire.lead);
  assert.deepEqual(shop.running, { title: "Open task", member: "N backend" });
  assert.deepEqual(needsOf(got, "box"), { session: "box", state: "container", asks: 0, results: 0 });
  const old = needsOf(got, "old")!;
  assert.equal(old.state, "ok");
  assert.equal(old.asks, 0);
  assert.equal(got.sessions.some((r) => r.session === "webui-test-9"), false, "hidden session never listed");
  // a hidden-only roster answers an empty list, never the hidden session
  fx.sessions = [{ name: "webui-test-9", state: "running" }];
  const svc2 = createWorkService({ ...fx.deps, hideSessions: ["webui-test-"] });
  let empty: NeedsMsg | undefined;
  const unsubEmpty = svc2.subscribeNeeds((m) => { empty = m; });
  await waitNeeds(() => empty !== undefined, "empty roster answered");
  unsubEmpty();
  assert.deepEqual(empty, { t: "needs", sessions: [] });
  unsub();
});

test("[lc130-n] needs includes unpaired questions in the ask count (same builder as the inbox)", async () => {
  const fx = mkFx();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  // the recorded lead no longer matches the tree: the inbox counts it as unpaired, not listed
  fx.tree.panes["w1:p1"]!.gen = paneGen("term_other");
  const svc = createWorkService(fx.deps);
  const d = await svc.read({ t: "work.decisions", session: "shop" });
  if (!("t" in d) || d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.asks.length, 0);
  assert.equal(d.unpaired, 1);
  let got: NeedsMsg | undefined;
  const unsub = svc.subscribeNeeds((m) => { got = m; });
  await waitNeeds(() => got !== undefined, "answered");
  const row = needsOf(got!, "shop")!;
  assert.equal(row.asks, 1, "unpaired asks counted");
  assert.equal(row.asks, d.asks.length + (d.unpaired ?? 0));
  assert.equal(row.askSince, undefined, "no listed ask age for an unpaired question");
  unsub();
});

test("[lc130-n] needs: no push without a change, none on an observed status change; a record change pushes once", async () => {
  const fx = mkFx();
  addAssign(fx, { id: "a2000001", task: "wopen001", sent: true });
  let rec: TeamRecord = fx.rec;
  const svc = createWorkService({ ...fx.deps, record: (s) => (s === "shop" ? rec : null) });
  const got: NeedsMsg[] = [];
  const unsub = svc.subscribeNeeds((m) => { got.push(m); });
  await waitNeeds(() => got.length === 1, "initial answer");
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(got.length, 1, "unchanged record: no push");
  fx.tree.panes["w1:p5"]!.status = "working"; // observed reason only: not the record digest
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(got.length, 1, "pane status change: no push");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]);
  await waitNeeds(() => got.length === 2, "a record change pushes once");
  assert.equal(needsOf(got[1]!, "shop")!.asks, 1);
  assert.equal(needsOf(got[1]!, "shop")!.askSince, fx.now);
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(got.length, 2, "nothing changed since: no repeat");
  rec = { ...fx.rec, lead: { ...fx.rec.lead, name: "Milo Two" } };
  svc.tick(["shop"]);
  await waitNeeds(() => got.length === 3, "a team record change pushes");
  assert.deepEqual(needsOf(got[2]!, "shop")!.lead, { name: "Milo Two", avatar: fx.rec.lead.avatar });
  unsub();
});

test("[lc130-n] needs: recomputes only when the digest changes and stops with the last subscriber", async () => {
  const fx = mkFx();
  addAssign(fx, { id: "a2000001", task: "wopen001", sent: true });
  let builds = 0;
  const svc = createWorkService({ ...fx.deps, needsRow: (input) => { builds += 1; return workNeeds(input); } });
  const a: NeedsMsg[] = [];
  const b: NeedsMsg[] = [];
  const unsubA = svc.subscribeNeeds((m) => { a.push(m); });
  const unsubB = svc.subscribeNeeds((m) => { b.push(m); });
  await waitNeeds(() => a.length === 1 && b.length === 1, "both subscribers answered");
  assert.equal(builds, 1, "a second subscriber answers from the cache, no rebuild");
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(builds, 1, "unchanged digest: not rebuilt");
  fx.tree.panes["w1:p5"]!.status = "working";
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(builds, 1, "observed reason change: not rebuilt");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]);
  await waitNeeds(() => a.length === 2 && b.length === 2, "a digest change rebuilds once");
  assert.equal(builds, 2);
  unsubA();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", text: "Second?", task: "w22222222", dir: fx.proj, ts: fx.now + 1 }), "ok");
  svc.tick(["shop"]);
  await waitNeeds(() => b.length === 3, "one subscriber left: still rebuilt");
  assert.equal(builds, 3);
  assert.equal(a.length, 2, "unsubscribed connection gets nothing");
  unsubB();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "3333cccc", text: "Third?", task: "w33333333", dir: fx.proj, ts: fx.now + 2 }), "ok");
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(builds, 3, "no subscriber: no recompute");
  const c: NeedsMsg[] = [];
  const unsubC = svc.subscribeNeeds((m) => { c.push(m); });
  await waitNeeds(() => c.length === 1, "new subscriber answered");
  assert.equal(builds, 4, "a new subscriber computes fresh");
  assert.equal(needsOf(c[0]!, "shop")!.asks, 3);
  unsubC();
});

test("[lc130-n] needs: an unreadable session has state unreadable (never a silent zero) and does not break the others", async () => {
  const fx = mkFx();
  const b = seedBrief(fx, "wold0001", "# Old\n");
  assert.equal(appendQueue(fx.qdir, "old", { t: "add", id: "b1000001", worker: "backend", brief: b.path, task: "wold0001", dir: fx.proj, by: "lead", ts: fx.now, title: "Old task" }), "ok");
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  const historyFor = Object.assign(
    (session: string) => fx.history(session),
    fx.history,
    { readSync: (session: string) => (session === "shop" ? bareHistory([], true) : fx.history.readSync(session)) },
  ) as unknown as WorkServiceDeps["history"];
  const svc = createWorkService({ ...fx.deps, history: historyFor });
  let got: NeedsMsg | undefined;
  const unsub = svc.subscribeNeeds((m) => { got = m; });
  await waitNeeds(() => got !== undefined, "answered");
  assert.equal(needsOf(got!, "shop")!.state, "unreadable");
  assert.deepEqual(needsOf(got!, "shop"), { session: "shop", state: "unreadable", asks: 0, results: 0 });
  assert.equal(needsOf(got!, "old")!.state, "ok", "another session still readable");
  unsub();
});

test("[lc130-n] needs: a stopped session is computed once on first subscribe and not rebuilt by later ticks", async () => {
  const fx = mkFx();
  const b = seedBrief(fx, "wold0001", "# Old\n");
  assert.equal(appendQueue(fx.qdir, "old", { t: "add", id: "b1000001", worker: "backend", brief: b.path, task: "wold0001", dir: fx.proj, by: "lead", ts: fx.now, title: "Old task" }), "ok");
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  let builds: string[] = [];
  const svc = createWorkService({ ...fx.deps, needsRow: (input) => { builds.push(input.session); return workNeeds(input); } });
  const got: NeedsMsg[] = [];
  const unsub = svc.subscribeNeeds((m) => { got.push(m); });
  await waitNeeds(() => got.length === 1, "first subscribe answered");
  assert.deepEqual(builds.sort(), ["old", "shop"], "both computed on first subscribe");
  assert.equal(needsOf(got[0]!, "old")!.state, "ok");
  assert.equal(appendQueue(fx.qdir, "old", { t: "ask", id: "1111aaaa", text: "Old ask?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  svc.tick(["shop"]); // "old" is stopped, not in live
  await settleNeeds();
  assert.equal(builds.includes("old"), true);
  assert.equal(builds.filter((s) => s === "old").length, 1, "the stopped session was not rebuilt");
  assert.equal(got.length, 1, "no push from a stopped session change");
  unsub();
});

test("[lc130-cf] needs: a cached row expires when its oldest question passes 72 h, like the inbox", async () => {
  const fx = mkFx();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Old?", task: "w11111111", dir: fx.proj, ts: fx.now - (ASK_MAX_AGE_MS - 10_000) }), "ok");
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "2222bbbb", text: "Newer?", task: "w22222222", dir: fx.proj, ts: fx.now }), "ok");
  const svc = createWorkService(fx.deps);
  const got: NeedsMsg[] = [];
  const unsub = svc.subscribeNeeds((m) => { got.push(m); });
  await waitNeeds(() => got.length === 1, "answered");
  assert.equal(needsOf(got[0]!, "shop")!.asks, 2);
  assert.equal(needsOf(got[0]!, "shop")!.askSince, fx.now - (ASK_MAX_AGE_MS - 10_000));
  // 11 s later the older ask is past 72 h: the inbox leaves it out, so the cached row must drop it too
  fx.now += 11_000;
  const d = await svc.read({ t: "work.decisions", session: "shop" });
  if (!("t" in d) || d.t !== "work.decisions" || d.state !== "ok") throw new Error("type");
  assert.equal(d.asks.length, 1, "the inbox lists only the fresh ask");
  svc.tick(["shop"]);
  await waitNeeds(() => got.length === 2, "the expired row pushes a new answer");
  const row = needsOf(got[1]!, "shop")!;
  assert.equal(row.asks, 1);
  assert.equal(row.asks, d.asks.length + (d.unpaired ?? 0));
  assert.equal(row.askSince, fx.now - 11_000, "the oldest counted age moves to the newer ask");
  // no further change: another tick does not push (the rebuilt row is cached again)
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(got.length, 2);
  unsub();
});

test("[lc130-cf] needs: an unpaired question expires too; a stopped session's cached row expires on the tick", async () => {
  const fx = mkFx();
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Old?", task: "w11111111", dir: fx.proj, ts: fx.now - (ASK_MAX_AGE_MS - 5_000) }), "ok");
  assert.equal(appendQueue(fx.qdir, "old", { t: "ask", id: "2222bbbb", text: "Older?", task: "w22222222", dir: fx.proj, ts: fx.now - (ASK_MAX_AGE_MS - 5_000) }), "ok");
  fx.tree.panes["w1:p1"]!.gen = paneGen("term_other"); // no live lead: unpaired questions
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  const svc = createWorkService(fx.deps);
  const got: NeedsMsg[] = [];
  const unsub = svc.subscribeNeeds((m) => { got.push(m); });
  await waitNeeds(() => got.length === 1, "answered");
  assert.equal(needsOf(got[0]!, "shop")!.asks, 1);
  assert.equal(needsOf(got[0]!, "old")!.asks, 1);
  fx.now += 6_000;
  svc.tick(["shop"]);
  await waitNeeds(() => got.length === 2, "expired rows pushed");
  assert.equal(got.length, 2);
  assert.equal(needsOf(got[1]!, "shop")!.asks, 0);
  assert.equal(needsOf(got[1]!, "old")!.asks, 0, "a stopped session's cached row expires as well");
  unsub();
});

test("[lc130-r1b] needs: a new subscriber does not swallow a change for existing subscribers", async () => {
  const fx = mkFx();
  addAssign(fx, { id: "a2000001", task: "wopen001", sent: true });
  const svc = createWorkService(fx.deps);
  const a: NeedsMsg[] = [];
  const b: NeedsMsg[] = [];
  const unsubA = svc.subscribeNeeds((m) => { a.push(m); });
  await waitNeeds(() => a.length === 1, "first subscriber answered");
  assert.equal(needsOf(a[0]!, "shop")!.asks, 0);
  assert.equal(appendQueue(fx.qdir, "shop", { t: "ask", id: "1111aaaa", text: "Which one?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  const unsubB = svc.subscribeNeeds((m) => { b.push(m); });
  await waitNeeds(() => b.length === 1, "second subscriber answered");
  await waitNeeds(() => a.length === 2, "the change also reaches the existing subscriber");
  assert.equal(needsOf(a[1]!, "shop")!.asks, 1);
  assert.equal(needsOf(b[0]!, "shop")!.asks, 1);
  unsubA();
  unsubB();
});

test("[lc130-r1b] needs: a new visit refreshes a stopped session while another subscriber stays", async () => {
  const fx = mkFx();
  const b = seedBrief(fx, "wold0001", "# Old\n");
  assert.equal(appendQueue(fx.qdir, "old", { t: "add", id: "b1000001", worker: "backend", brief: b.path, task: "wold0001", dir: fx.proj, by: "lead", ts: fx.now, title: "Old task" }), "ok");
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  const svc = createWorkService(fx.deps);
  const a: NeedsMsg[] = [];
  const b2: NeedsMsg[] = [];
  const unsubA = svc.subscribeNeeds((m) => { a.push(m); });
  await waitNeeds(() => a.length === 1, "first visit answered");
  assert.equal(needsOf(a[0]!, "old")!.asks, 0);
  assert.equal(appendQueue(fx.qdir, "old", { t: "ask", id: "1111aaaa", text: "Old ask?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  const unsubB = svc.subscribeNeeds((m) => { b2.push(m); });
  await waitNeeds(() => b2.length === 1, "new visit answered");
  assert.equal(needsOf(b2[0]!, "old")!.asks, 1, "the new visit re-read the changed stopped session");
  await waitNeeds(() => a.length === 2, "the existing subscriber also got the refreshed row");
  assert.equal(needsOf(a[1]!, "old")!.asks, 1);
  unsubA();
  unsubB();
});

test("[lc130-s1b] prune lets go the needs row of a removed session", async () => {
  const fx = mkFx();
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  assert.equal(appendQueue(fx.qdir, "old", { t: "ask", id: "1111aaaa", text: "Old ask?", task: "w11111111", dir: fx.proj, ts: fx.now }), "ok");
  const svc = createWorkService(fx.deps);
  const a: NeedsMsg[] = [];
  const unsub = svc.subscribeNeeds((m) => { a.push(m); });
  await waitNeeds(() => a.length === 1, "first visit answered");
  assert.equal(needsOf(a[0]!, "old")!.asks, 1);
  fx.sessions = [{ name: "shop", state: "running" }];
  svc.tick(["shop"]);
  await settleNeeds();
  assert.equal(a.at(-1)!.sessions.some((r) => r.session === "old"), false, "the removed session left the answer");
  assert.equal(appendQueue(fx.qdir, "old", { t: "ask", id: "2222bbbb", text: "Second?", task: "w22222222", dir: fx.proj, ts: fx.now }), "ok");
  fx.sessions = [{ name: "shop", state: "running" }, { name: "old", state: "stopped" }];
  svc.tick(["shop", "old"]);
  await waitNeeds(() => a.at(-1)?.sessions.some((r) => r.session === "old") === true, "the returned session answered");
  assert.equal(needsOf(a.at(-1)!, "old")!.asks, 2, "the needs row was pruned and rebuilt, not the stale cached one");
  unsub();
});

test("[lc130-r1b] needs: the cold build yields between sessions and keeps one build at a time", async () => {
  const fx = mkFx();
  const names = Array.from({ length: 10 }, (_, i) => `s-${String(i).padStart(2, "0")}`);
  fx.sessions = names.map((name) => ({ name, state: "running" as const }));
  const svc = createWorkService({ ...fx.deps, needsRow: (input) => { builds.push(input.session); return workNeeds(input); } });
  let builds: string[] = [];
  let turns = 0;
  let counting = true;
  const beat = (): void => { if (!counting) return; turns += 1; setImmediate(beat); };
  const a: NeedsMsg[] = [];
  const b: NeedsMsg[] = [];
  const unsubA = svc.subscribeNeeds((m) => { a.push(m); });
  setImmediate(beat);
  await waitNeeds(() => a.length === 1, "first build answered");
  counting = false;
  assert.equal(a[0]!.sessions.length, 10);
  assert.ok(turns >= 9, `the cold build yielded between all 10 sessions (turns ${turns})`);
  assert.equal(builds.length, 10);
  // a second subscriber while the service is idle answers from the row cache; no duplicate build
  const unsubB = svc.subscribeNeeds((m) => { b.push(m); });
  await waitNeeds(() => b.length === 1, "second subscriber answered");
  assert.equal(builds.length, 10, "unchanged rows were not rebuilt");
  unsubA();
  unsubB();
});

test("[lc130-n] 50 sessions with records: compute time on first subscribe is measured and bounded", async (t) => {
  const fx = mkFx();
  const names = Array.from({ length: 50 }, (_, i) => `s-${String(i).padStart(2, "0")}`);
  fx.sessions = names.map((name) => ({ name, state: "running" as const }));
  const recs = new Map<string, TeamRecord>(names.map((n) => [n, { ...fx.rec, session: n }]));
  const b = seedBrief(fx, "wb500001", "# Batch\n");
  for (let i = 0; i < names.length; i++) {
    const n = names[i]!;
    const hex = i.toString(16).padStart(2, "0");
    assert.equal(appendQueue(fx.qdir, n, { t: "add", id: `aaaa${i.toString(16).padStart(4, "0")}`, worker: "backend", brief: b.path, task: "wb500001", dir: fx.proj, by: "lead", ts: fx.now - 2_000, title: `Work ${i}` }), "ok");
    assert.equal(appendQueue(fx.qdir, n, { t: "ask", id: `dddddd${hex}`, text: "Which one?", task: "wb500001", dir: fx.proj, ts: fx.now - 1_000 }), "ok");
  }
  const svc = createWorkService({
    ...fx.deps,
    record: (s) => recs.get(s) ?? null,
    hub: { ...fx.deps.hub, sessions: () => fx.sessions, tree: (s) => (s === "shop" ? fx.tree : undefined) },
  });
  let got: NeedsMsg | undefined;
  const t0 = performance.now();
  const unsub = svc.subscribeNeeds((m) => { got = m; });
  await waitNeeds(() => got !== undefined, "50-session build answered");
  const ms = performance.now() - t0;
  unsub();
  assert.equal(got?.sessions.length, 50);
  assert.ok(got!.sessions.every((r) => r.state === "ok" && r.asks === 1 && r.results === 0), "every session answered with its counts");
  t.diagnostic(`lc130-n compute 50 sessions with records: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 5000, `50 sessions computed in ${ms.toFixed(1)} ms`);
});
