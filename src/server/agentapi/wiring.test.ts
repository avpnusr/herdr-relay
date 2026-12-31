// w114e39fb-b8b step 5: real server, real agent listener, real store/queue/work/ws over temp dirs and 127.0.0.1.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer as netServer } from "node:net";
import { tmpDir } from "../testtmp.ts";
import { cookieOf, login, req, start, until, wsOpen } from "../http-fixture.ts";
import { appendQueue, ensureQueueDir, queueDir, readQueue } from "../queuefile.ts";
import { createWorkStore, workDir } from "../workstore.ts";
import { putBytes } from "../blobstore.ts";
import { createWorkService } from "../workservice.ts";
import { createQueueHistory } from "../queuehistory.ts";
import { ownerBriefCheck } from "../workwrites.ts";
import { createWorkerQueue } from "../workerqueue.ts";
import { createMemberStore } from "../memberstore.ts";
import { createPromptLimiter } from "../promptlimits.ts";
import { agentRuntimeDeps, agentWorkHooks } from "./hostdeps.ts";
import { dirIdentity } from "./identity.ts";
import { createAgentRuntime } from "./runtime.ts";
import { createDiag } from "../diagnostics.ts";
import { paneGen } from "../hub.ts";
import type { PaneNode, SessionTree } from "../../shared/protocol.ts";
import { REQUEST_ID_RE } from "../../shared/agentapi.ts";
import { parseAgentsChangeAnswer, parseAgentsServerMsg, type AgentsRequestMsg, type AgentsResultMsg, type AgentsStateMsg } from "../../shared/agentui.ts";

const UID = process.getuid?.() ?? 0;
const NOW = Date.now();
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const tryPort = (n: number): void => {
    if (n > 200) { reject(new Error("no free port")); return; }
    const p = 20000 + Math.floor(Math.random() * 10000);
    const s = netServer();
    s.once("error", () => tryPort(n + 1));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(p)));
  };
  tryPort(0);
});
const HOUR = 3_600_000;
const roots: string[] = [];
after(() => {
  for (const r of roots) { try { chmodSync(r, 0o700); } catch { /* gone */ } try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ } }
});

// the parts a runtime needs and a test without sessions never reaches
const idle = {
  tree: () => undefined, prompt: async () => {}, pausedSessions: () => new Set<string>(), paused: () => false,
  isContainer: () => false, projectDir: () => undefined, reviewers: () => undefined, workFacts: () => undefined,
  results: { assigns: () => undefined, lookup: () => undefined, workDir: "/nonexistent" },
};
const putFile = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  chmodSync(join(path, ".."), 0o700);
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};
const pane = (id: string, agentName: string | undefined, terminal: string, proj: string): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi",
  ...(agentName !== undefined ? { agentName } : {}),
  status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: proj, title: id,
});

/** Which files under `dirs` hold `needle`. */
const holding = (needle: string, ...dirs: string[]): string[] => dirs.flatMap((d) => readdirSync(d, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).filter((p) => readFileSync(p).includes(needle)));
// [w114e39fb-b15] R59: what the whole flow below is made of, and looks for afterwards
const SECRET = { title: "w114-title-sentinel", brief: "w114-brief-sentinel", expect: "w114-expect-sentinel", report: "w114-report-sentinel" };
// the places, under the test's folder, that may hold a request's or a report's text
const KEPT = {
  record: /^data\/agent-api\/requests\/[^/]+\.json$/,
  briefFile: /^proj\/\.herdr-team\/briefs\/[^/]+$/,
  blob: /^home\/\.local\/share\/herdr-webui\/work\/shop\/blobs\/[^/]+$/,
  queue: /^home\/\.local\/share\/herdr-webui\/queue\/shop\.jsonl$/,
};

test("[w114e39fb-b8b] proof: POST turns on, assistant is created, REST submit, ws approve, queue delivered once, revoke, off", { timeout: 60_000 }, async () => {
  const root = realpathSync(tmpDir("w114-b8b-proof-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 }); chmodSync(home, 0o700);
  const base = join(home, ".local", "share", "herdr-webui");
  const qdir = queueDir(home);
  mkdirSync(join(home, ".local"), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, ".local", "share"), { recursive: true, mode: 0o700 });
  mkdirSync(base, { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local"), 0o700); chmodSync(join(home, ".local", "share"), 0o700); chmodSync(base, 0o700);
  assert.equal(ensureQueueDir(qdir), "ok");
  // fake herdr: session list for the host's own list (runtime's listed)
  const proj = join(root, "proj");
  const herdrDir = join(root, "herdr-sessions", "shop");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  chmodSync(proj, 0o700); chmodSync(join(proj, ".herdr-team"), 0o700); chmodSync(join(proj, ".herdr-team", "briefs"), 0o700);
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" } },
  }), { mode: 0o600 });
  chmodSync(join(proj, ".herdr-team", "state.json"), 0o600);
  const record = {
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
    lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
    members: [{ key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1 }],
    former: [], history: [],
  };
  putFile(join(base, "teams", "shop", "record.json"), JSON.stringify(record));
  mkdirSync(herdrDir, { recursive: true, mode: 0o700 });
  chmodSync(join(root, "herdr-sessions"), 0o700); chmodSync(herdrDir, 0o700);
  const id = dirIdentity(herdrDir);
  assert.equal(id.ok, true);
  const tree: SessionTree = {
    name: "shop", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead", proj),
      "w1:p5": pane("w1:p5", "backend", "term_b", proj),
    },
  };
  const bin = join(root, "herdr");
  writeFileSync(bin, `#!/bin/sh\necho '{"sessions":[{"name":"shop","running":true,"default":false,"session_dir":${JSON.stringify(herdrDir)},"socket_path":${JSON.stringify(join(herdrDir, "sock"))}}]}'\n`);
  chmodSync(bin, 0o755);
  // queue CLI marker for the approval workwrites/eligible checks
  const qcli = join(home, ".local", "bin", "herdr-queue");
  mkdirSync(join(home, ".local", "bin"), { recursive: true, mode: 0o700 });
  putFile(qcli, "#!/bin/sh\nexit 0\n"); chmodSync(qcli, 0o755);

  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 }); chmodSync(dataDir, 0o700);
  const journal: string[] = [];
  const note = (...line: unknown[]): void => { journal.push(JSON.stringify(line)); };
  const wdir = workDir(home);
  const work = createWorkStore({ dir: wdir });
  // ---- the outside world: host list, herdr tree and prompt, budget, port ----
  const prompts: string[] = [];
  let pendings = 0;
  const port = await freePort();
  const host = [{ name: "shop", running: true, directory: herdrDir, socket: join(herdrDir, "sock"), default: false }];
  const members = createMemberStore({ dir: join(base, "teams"), uid: UID });
  const hub = {
    sessions: () => [{ name: "shop", state: "running" as const }],
    tree: () => tree,
    screen: async () => "──────────\n\n──────────",
    prompt: async (_n: string, _p: string, _i: string, _g: string, text: string) => { prompts.push(text); },
  };
  const works = createWorkService({
    dir: qdir, workDir: wdir, work, history: createQueueHistory({ dir: qdir }), hub,
    record: (session) => { const r = members.read(session); return r.ok ? r.record : null; },
    isContainer: () => false, paused: () => false, pausedSessions: () => new Set<string>(),
    promptLimiter: createPromptLimiter({ now: Date.now, perMin: 6, gapMs: 0, globalPerMin: 30 }),
    now: Date.now, audit: note,
    ...agentWorkHooks(() => rt),
  });
  let rt!: ReturnType<typeof createAgentRuntime>;
  const diag = createDiag({ repoRoot: root, buildFile: join(root, "none"), currentFile: join(root, "none") });
  const f = await start({ diag, agents: ({ authDir }) => {
    rt = createAgentRuntime(agentRuntimeDeps({
      configDir: authDir, dataDir, home, uid: UID,
      loadHostSessions: async () => host,
      hub, defaultPort: port,
      hideSessions: [], isContainer: () => false, work,
      pausedSessions: () => new Set<string>(), paused: () => false,
      promptLimiter: createPromptLimiter({ now: Date.now, perMin: 6, gapMs: 0, globalPerMin: 30 }),
      members, works,
      workAudit: note,
      onPending: () => { pendings++; void f.push.deliverAgent(); },
      log: note,
    }));
    return rt;
  } });
  assert.equal(f.pushF.store.add({ endpoint: "https://fcm.googleapis.com/fcm/send/w114", p256dh: "A".repeat(87), auth: "B".repeat(22) }), "ok");
  const printed = { log: console.log, warn: console.warn, error: console.error };
  Object.assign(console, { log: note, warn: note, error: note });
  await rt.start();
  try {
    // 1. POST turn on with the login token
    const cookie = cookieOf(await login(f, f.token));
    const on = await req(f, "POST", "/api/agents/change", { cookie, json: { loginToken: f.token, change: { kind: "on" } } });
    assert.equal(on.status, 200, on.body);
    const onA = parseAgentsChangeAnswer(on.body);
    assert.ok(onA && onA.ok, on.body);
    assert.equal(rt.ready(), true);
    assert.equal(rt.activeListener()?.port, port);
    // 2. create an assistant through POST
    const created = await req(f, "POST", "/api/agents/change", { cookie, json: {
      loginToken: f.token,
      change: { kind: "create", label: "Shop assistant", days: 30, grants: [{ session: "shop", scopes: ["sessions:read", "requests:create", "requests:read", "requests:cancel", "results:read"] }] },
    } });
    assert.equal(created.status, 200, created.body);
    const ca = parseAgentsChangeAnswer(created.body);
    assert.ok(ca && ca.ok && ca.integration !== undefined && ca.clientToken !== undefined, created.body);
    const integration = ca.integration;
    const clientToken = ca.clientToken;
    const saved = JSON.parse(readFileSync(join(f.authDir, "integrations.json"), "utf8")) as { integrations: { id: string; grants: { sid: string }[] }[] };
    const grantSid = saved.integrations.find((i) => i.id === integration)?.grants[0]?.sid;
    assert.ok(grantSid);
    // 3. submit over the real agent port
    const submit = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = (globalThis.fetch as typeof fetch)(`http://127.0.0.1:${port}/api/v1/sessions/${grantSid}/assignments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${clientToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "proof-key-1",
        },
        body: JSON.stringify({ title: SECRET.title, brief: SECRET.brief, expectedOutcome: SECRET.expect, priority: "normal", review: false }),
      }).then(async (res) => resolve({ status: res.status, body: await res.text() }), reject);
      return r;
    });
    assert.equal(submit.status, 202, submit.body);
    const submitted = JSON.parse(submit.body) as { id: string; state: string };
    assert.match(submitted.id, REQUEST_ID_RE);
    assert.equal(submitted.state, "pending_approval");
    const rid = submitted.id;
    // 4. approve over ws
    const ws = await wsOpen(f, { cookie });
    ws.send({ t: "agents.request", id: rid });
    const view = await ws.waitFor((fr) => fr.t === "agents.request" && fr.id === rid, "agents.request view");
    const pview = parseAgentsServerMsg(JSON.stringify(view)) as AgentsRequestMsg;
    assert.ok(pview && pview.t === "agents.request");
    assert.ok(pview.digest !== undefined);
    assert.ok(pview.actions.includes("approve"));
    assert.deepEqual(pview.reviewers, [{ key: "backend", name: "N backend", role: "Dev" }]);
    ws.send({ t: "agents.approve", op: "0000000000000001", id: rid, rev: pview.rev, digest: pview.digest, closeApproval: false });
    const res = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === "0000000000000001", "approve result");
    const pres = parseAgentsServerMsg(JSON.stringify(res)) as AgentsResultMsg;
    assert.ok(pres && pres.ok === true, JSON.stringify(res));
    // 5. the queue entry is delivered once by the real worker queue + real approval gate
    const qr = readQueue(qdir, "shop");
    assert.ok(qr && qr.state === "ok");
    const entry = qr.q.entries.find((e) => e.ext === rid);
    assert.ok(entry, "outside queue entry exists");
    const q = createWorkerQueue({
      dir: qdir, now: Date.now, isContainer: () => false, pausedSessions: () => new Set<string>(),
      audit: note, briefCheck: ownerBriefCheck(work, UID), gate: rt.approval.gate, hub,
    });
    try {
      await q.tick();
      await q.tick();
    } finally { q.close(); }
    assert.equal(prompts.length, 1, "the outside GO text was typed once");
    assert.match(prompts[0]!, /^GO w[0-9a-f]{8}:/);
    const qr2 = readQueue(qdir, "shop");
    assert.ok(qr2 && qr2.state === "ok");
    assert.equal(qr2.q.entries.find((e) => e.id === entry!.id)?.sentAt !== undefined, true);
    // the owner's Stop is typed once, however often it is asked for
    for (const op of ["0000000000000007", "0000000000000008"]) {
      ws.send({ t: "agents.stop", op, id: rid });
      const stopped = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === op, "stop result");
      assert.equal((parseAgentsServerMsg(JSON.stringify(stopped)) as AgentsResultMsg & { ok: boolean }).ok, true, JSON.stringify(stopped));
    }
    assert.equal(prompts.length, 2, "one GO and one Stop");
    assert.match(prompts[1]!, /stop/i);
    // pushes follow changes, not reads
    const pushes: AgentsStateMsg[] = [];
    const unsubscribe = rt.subscribe((st) => pushes.push(st));
    rt.tick();
    const sent = pushes.length;
    for (let i = 0; i < 3; i++) {
      const read = await fetch(`http://127.0.0.1:${port}/api/v1/requests/${rid}`, { headers: { Authorization: `Bearer ${clientToken}` } });
      assert.equal(read.status, 200, await read.text());
    }
    assert.equal(pushes.length, sent, "a status read pushes nothing by itself");
    rt.tick(); // the assistant's new "last used" time is a change
    const settled = pushes.length;
    assert.ok(settled <= sent + 1);
    rt.tick();
    rt.tick();
    assert.equal(pushes.length, settled, "quiet ticks push nothing");
    assert.equal(appendQueue(qdir, "shop", { t: "done", task: entry.task, worker: "lead", by: "lead", ts: Date.now(), summary: "stopped" }), "ok");
    rt.tick();
    assert.equal(pushes.length, settled + 1, "a change that came from the work is pushed once");
    assert.equal(pushes.at(-1)!.requests.find((r) => r.id === rid)?.state, "cancelled");
    unsubscribe();
    f.clock.t += 2000; // the owner surface takes 4 messages a second; the fixture clock stands still
    assert.equal(pendings, 1, "one waiting request, one push");
    // 7. a second request is done with a file: the owner releases it, the client downloads it, then it is withdrawn
    const aSecond = () => new Promise((r) => setTimeout(r, 1100));
    const api = (path: string, init: Parameters<typeof fetch>[1] = {}) =>
      fetch(`http://127.0.0.1:${port}/api/v1${path}`, { ...init, headers: { Authorization: `Bearer ${clientToken}`, ...init.headers } });
    await aSecond(); // the client may ask a few times a second (the runtime runs on the real clock)
    const second = () => api(`/sessions/${grantSid}/assignments`, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "proof-key-2" },
      body: JSON.stringify({ title: SECRET.title, brief: SECRET.brief, expectedOutcome: SECRET.expect, priority: "normal", review: true }),
    });
    const rid2 = (await (await second()).json() as { id: string }).id;
    await (await second()).text(); // the same key again
    assert.equal(pendings, 2, "a replayed submit does not push");
    ws.send({ t: "agents.request", id: rid2 });
    const v2 = await ws.waitFor((fr) => fr.t === "agents.request" && fr.id === rid2, "second view") as unknown as AgentsRequestMsg;
    f.clock.t += 2000;
    ws.send({ t: "agents.approve", op: "0000000000000003", id: rid2, rev: v2.rev, digest: v2.digest, closeApproval: false, reviewer: "backend" });
    const ok2 = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === "0000000000000003", "second approve");
    assert.equal(ok2.ok, true, JSON.stringify(ok2));
    const q2 = createWorkerQueue({
      dir: qdir, now: Date.now, isContainer: () => false, pausedSessions: () => new Set<string>(),
      audit: note, briefCheck: ownerBriefCheck(work, UID), gate: rt.approval.gate, hub,
    });
    try { await q2.tick(); await q2.tick(); } finally { q2.close(); }
    assert.equal(prompts.length, 3, "the second GO");
    const entry2 = (readQueue(qdir, "shop") as { state: "ok"; q: { entries: { id: string; ext?: string; task: string; dir: string }[] } })
      .q.entries.find((e) => e.ext === rid2)!;
    const report = Buffer.from(`${SECRET.report}\n`);
    const stored = putBytes(wdir, "shop", report);
    assert.ok(stored.ok);
    assert.equal(appendQueue(qdir, "shop", {
      t: "deliver", id: "dddd0001", task: entry2.task, worker: "lead", a: entry2.id, by: "lead", dir: entry2.dir, ts: Date.now(),
      files: [{ name: "report.txt", sha: stored.sha, size: report.length }],
    }), "ok");
    assert.equal(appendQueue(qdir, "shop", { t: "done", task: entry2.task, worker: "lead", by: "lead", ts: Date.now(), summary: "written" }), "ok");
    // the named reviewer gets one review of the lead's result, and only its verdict finishes the request
    type Status = { state: string; requiredAction: string | null; pollAfterSeconds: number | null; results: { artifactId: string }[] };
    const status = async (): Promise<Status> => { const r = await api(`/requests/${rid2}`); const t = await r.text(); assert.equal(r.status, 200, t); return JSON.parse(t) as Status; };
    rt.tick();
    works.tick(["shop"]);
    works.tick(["shop"]);
    const reviews = (readQueue(qdir, "shop") as { state: "ok"; q: { entries: { id: string; ext?: string; task: string; worker: string }[] } })
      .q.entries.filter((e) => e.ext === rid2 && e.worker === "backend");
    assert.equal(reviews.length, 1, "one review entry, with the request's mark");
    await aSecond();
    assert.equal((await status()).state, "in_review");
    const q3 = createWorkerQueue({
      dir: qdir, now: Date.now, isContainer: () => false, pausedSessions: () => new Set<string>(),
      audit: note, briefCheck: ownerBriefCheck(work, UID), gate: rt.approval.gate, hub,
    });
    try { await q3.tick(); await q3.tick(); } finally { q3.close(); }
    assert.equal(prompts.length, 4, "the reviewer is told to start");
    assert.equal(appendQueue(qdir, "shop", { t: "done", task: reviews[0]!.task, worker: "backend", by: "lead", ts: Date.now(), summary: "fine", verdict: "approved" }), "ok");
    rt.tick();
    await aSecond();
    const waiting = await status();
    assert.deepEqual([waiting.state, waiting.requiredAction, waiting.pollAfterSeconds, waiting.results], ["completed", "owner_release", 300, []]);
    f.clock.t += 2000;
    ws.send({ t: "agents.request", id: rid2 });
    const done2 = await ws.waitFor((fr) => fr.t === "agents.request" && fr.id === rid2 && fr.state === "completed", "completed view") as unknown as AgentsRequestMsg;
    assert.ok(done2.actions.includes("release"), JSON.stringify(done2.actions));
    const file = done2.files[0]!;
    ws.send({ t: "agents.release", op: "0000000000000004", id: rid2, rev: done2.rev, files: [{ assignment: file.assignment, version: file.version, index: file.index, hash: file.hash }] });
    const rel = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === "0000000000000004", "release result");
    assert.equal(rel.ok, true, JSON.stringify(rel));
    await aSecond();
    const released = await status();
    assert.deepEqual([released.requiredAction, released.pollAfterSeconds, released.results.length], [null, null, 1]);
    const artifact = released.results[0]!.artifactId;
    ws.send({ t: "agents.request", id: rid2 });
    const shown = await ws.waitFor((fr) => fr.t === "agents.request" && fr.id === rid2 && (fr.releases as unknown[]).length === 1, "released view");
    const shownMsg = parseAgentsServerMsg(JSON.stringify(shown)) as AgentsRequestMsg;
    assert.equal(shownMsg.releases[0]!.hash, stored.sha, "the page can compare what was released");
    const got = await api(`/requests/${rid2}/deliverables/${artifact}`);
    assert.equal(got.status, 200);
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), report);
    f.clock.t += 2000;
    ws.send({ t: "agents.unrelease", op: "0000000000000005", id: rid2, artifact });
    const pulled = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === "0000000000000005", "withdraw result");
    assert.equal(pulled.ok, true, JSON.stringify(pulled));
    const gone = await api(`/requests/${rid2}/deliverables/${artifact}`);
    assert.equal(gone.status, 404);
    await gone.text();
    // [w114e39fb-b15] R59: neither token nor the request's or the report's text outside the places that keep them
    ws.send({ t: "diag.get" });
    const diagnostics = await ws.waitFor((fr) => fr.t === "diag", "diagnostics");
    const clean = (when: string): void => {
      const told = JSON.stringify([diagnostics, journal, f.auditLines, f.pushF.calls.map((c) => c.payload)]);
      for (const [what, needle] of Object.entries({ ...SECRET, client: clientToken, login: f.token })) {
        assert.equal(told.includes(needle), false, `${when}: ${what} in the journal, diagnostics or push`);
      }
      assert.equal(prompts.some((t) => [SECRET.brief, SECRET.report, clientToken, f.token].some((n) => t.includes(n))), false, `${when}: typed into a pane`);
      const kept = [KEPT.record, KEPT.briefFile, KEPT.blob];
      for (const [what, needle, places] of [
        ["brief", SECRET.brief, kept], ["expected outcome", SECRET.expect, kept], ["title", SECRET.title, [...kept, KEPT.queue]],
        ["report", SECRET.report, [KEPT.blob]], ["client token", clientToken, []], ["login token", f.token, []],
      ] as const) {
        const elsewhere = holding(needle, root, f.dir).filter((path) => !places.some((re) => re.test(path.slice(root.length + 1))));
        assert.deepEqual(elsewhere, [], `${when}: ${what} in a file`);
      }
    };
    assert.ok(f.pushF.calls.length >= 1 && journal.length > 0 && f.auditLines.length > 0, "the sinks were reached");
    for (const needle of Object.values(SECRET)) assert.ok(holding(needle, root).length > 0, `${needle} is looked for in the right place`);
    clean("released");
    f.clock.t += 2000;
    // 6. revoke over ws, then "Log out all browsers" with "Also turn off Integrations"
    ws.send({ t: "agents.revoke", op: "0000000000000002", integration });
    const rev = await ws.waitFor((fr) => fr.t === "agents.result" && fr.op === "0000000000000002", "revoke result");
    const prev = parseAgentsServerMsg(JSON.stringify(rev)) as AgentsResultMsg;
    assert.ok(prev && prev.ok === true, JSON.stringify(rev));
    const offRes = await req(f, "POST", "/api/logout-all", { cookie, json: { agentsOff: true } });
    assert.equal(offRes.status, 200, offRes.body);
    assert.deepEqual(JSON.parse(offRes.body), { ok: true, agentsOff: true });
    assert.equal(rt.ready(), false);
    // 7. off: agent port closed; main answers API paths as unknown; bearer is anonymous
    await assert.rejects((globalThis.fetch as typeof fetch)(`http://127.0.0.1:${port}/api/v1/sessions`, { headers: { Authorization: `Bearer ${clientToken}` } }));
    const unknown = await req(f, "GET", "/api/v1/sessions", { headers: { Authorization: `Bearer ${clientToken}` } });
    assert.equal(unknown.status, 404, unknown.body);
    const me = await req(f, "GET", "/api/me", { headers: { Authorization: `Bearer ${clientToken}` } });
    assert.equal(me.status, 401);
    try { ws.ws.close(); } catch { /* logged out already closed it */ }
    clean("revoked and off");
  } finally {
    Object.assign(console, printed);
    await rt.stop();
  }
});


test("[w114e39fb-b8b] logout-all: no body keeps the old answer and never calls agents.off; {agentsOff:true} is opt-in and reports failure", async () => {
  let configured = false;
  let offOk = true;
  const offs: string[] = [];
  let hang = false;
  const fake = {
    configured: () => configured,
    off: async (fp: string) => {
      offs.push(fp);
      if (hang) await new Promise<never>(() => {});
      return { t: "agents.result", op: "0000000000000000", ok: offOk, code: "failed" };
    },
  };
  const f = await start({ agents: () => fake as never });
  const c1 = cookieOf(await login(f));
  const plain = await req(f, "POST", "/api/logout-all", { cookie: c1 });
  assert.equal(plain.status, 200);
  assert.deepEqual(JSON.parse(plain.body), { ok: true });
  assert.equal(offs.length, 0, "no body: agents.off is not called");
  const c2 = cookieOf(await login(f));
  const bad = await req(f, "POST", "/api/logout-all", { cookie: c2, json: { agentsOff: "yes" } });
  assert.equal(bad.status, 400);
  const c3 = cookieOf(await login(f));
  const unknown = await req(f, "POST", "/api/logout-all", { cookie: c3, json: { also: true } });
  assert.equal(unknown.status, 400);
  // never configured: nothing to turn off, no call, no new file
  const c4 = cookieOf(await login(f));
  const none = await req(f, "POST", "/api/logout-all", { cookie: c4, json: { agentsOff: true } });
  assert.equal(none.status, 200);
  assert.deepEqual(JSON.parse(none.body), { ok: true, agentsOff: true });
  assert.equal(offs.length, 0);
  // configured: off is called with the caller's browser fingerprint; failure is reported
  configured = true;
  const c5 = cookieOf(await login(f));
  const good = await req(f, "POST", "/api/logout-all", { cookie: c5, json: { agentsOff: true } });
  assert.equal(good.status, 200);
  assert.deepEqual(JSON.parse(good.body), { ok: true, agentsOff: true });
  assert.equal(offs.length, 1);
  assert.match(offs[0]!, /^[0-9a-f]{8}$/);
  offOk = false;
  const c6 = cookieOf(await login(f));
  const failed = await req(f, "POST", "/api/logout-all", { cookie: c6, json: { agentsOff: true } });
  assert.equal(failed.status, 200);
  assert.deepEqual(JSON.parse(failed.body), { ok: true, agentsOff: false });
  assert.equal(offs.length, 2);
  // f6 P2-3: the logins are already gone, so the answer does not wait for an off() that hangs
  hang = true;
  const c7 = cookieOf(await login(f));
  const t0 = Date.now();
  const hung = await req(f, "POST", "/api/logout-all", { cookie: c7, json: { agentsOff: true } });
  assert.deepEqual(JSON.parse(hung.body), { ok: true, agentsOff: false });
  assert.match(String(hung.headers["set-cookie"]), /Max-Age=0/);
  assert.ok(Date.now() - t0 < 6000);
  assert.equal(existsSync(join(f.dir, "integrations.json")), false);
});

test("[w114e39fb-b8b] while Integrations was never turned on, start writes no file, opens no port and logs nothing", async () => {
  const root = realpathSync(tmpDir("w114-b8b-never-"));
  roots.push(root);
  const cfg = join(root, "cfg");
  const data = join(root, "data");
  const home = join(root, "home");
  for (const d of [cfg, data, home]) { mkdirSync(d, { mode: 0o700 }); chmodSync(d, 0o700); }
  const logs: string[] = [];
  const rt = createAgentRuntime({
    configDir: cfg, dataDir: data, home, uid: UID,
    hostSessions: () => [],
    ...idle,
    loginFp: () => "c".repeat(64),
    log: (event) => { logs.push(event); },
    work: createWorkStore({ dir: join(root, "work") }),
  });
  await rt.start();
  assert.equal(rt.ready(), false);
  assert.equal(rt.activeListener(), undefined);
  assert.equal(existsSync(join(cfg, "integrations.json")), false);
  assert.equal(logs.length, 0, "no log line while Integrations was never on");
  await rt.stop();
  assert.equal(existsSync(join(cfg, "integrations.json")), false);
});

test("[w114e39fb-b8b] logout and logout-all end the agents.state subscription", async () => {
  let subs = 0;
  let unsubs = 0;
  const state = {
    t: "agents.state", on: false, proxy: { usable: false, why: "not_specific" },
    limits: { openAll: 0, openNow: 0, perDayAll: 0, dayNow: 0 },
    integrations: [], sessions: [], requests: [], audit: [],
  };
  const fake = {
    state: () => state,
    subscribe: () => { subs++; return () => { unsubs++; }; },
    message: async () => ({ t: "agents.result", ok: false, code: "failed" }),
  };
  const f = await start({ agents: () => fake as never });
  const c1 = cookieOf(await login(f));
  const ws1 = await wsOpen(f, { cookie: c1 });
  ws1.send({ t: "agents.sub" });
  await ws1.waitFor((fr) => fr.t === "agents.state", "agents.state push");
  assert.equal(subs, 1);
  await req(f, "POST", "/api/logout", { cookie: c1 });
  await until(() => unsubs === 1, "logout unsubscribes agents.state");
  const c2 = cookieOf(await login(f));
  const c3 = cookieOf(await login(f));
  const ws2 = await wsOpen(f, { cookie: c2 });
  ws2.send({ t: "agents.sub" });
  await ws2.waitFor((fr) => fr.t === "agents.state", "second agents.state push");
  assert.equal(subs, 2);
  await req(f, "POST", "/api/logout-all", { cookie: c3 });
  await until(() => unsubs === 2, "logout-all unsubscribes every agents.state");
});
