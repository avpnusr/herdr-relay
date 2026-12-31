// w114e39fb-b9: releasing results and downloading them (design 5.2, 10). Real store, blob store, REST handler and
// owner API in temp dirs; approval and work facts are fakes, and so is the assignment history, except in the one
// test that runs the real work service.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { putBytes, readBlob, readBlobHead, BLOB_MAX_BYTES } from "../blobstore.ts";
import { addEntry, appendQueue, ensureQueueDir, queueDir, readQueue, readTeam } from "../queuefile.ts";
import { createQueueHistory } from "../queuehistory.ts";
import { briefText } from "../workbrief.ts";
import { createWorkService, type WorkServiceDeps } from "../workservice.ts";
import { createWorkStore } from "../workstore.ts";
import { createWorkWrites, type WorkWritesDeps } from "../workwrites.ts";
import { paneGen } from "../hub.ts";
import type { TeamRecord } from "../../shared/members.ts";
import type { PaneNode, SessionTree } from "../../shared/protocol.ts";
import type { CliSession } from "../herdr/cli.ts";
import { chainsOf, revisionDigestInput, revisionsOf } from "../../shared/work.ts";
import type { Assign } from "../../shared/queue.ts";
import { ARTIFACT_ID_RE } from "../../shared/agentapi.ts";
import type { AgentsReleaseRef, AgentsRequestMsg, AgentsResultMsg } from "../../shared/agentui.ts";
import {
  INTEGRATIONS_FILE, createAgentStore, type AgentIntegration, type IntegrationsFile, type RequestRecord,
} from "./store.ts";
import { dirIdentity, fsStatDir, type StatDir } from "./identity.ts";
import { issueToken } from "./tokens.ts";
import { createRestHandler } from "./rest.ts";
import { createOwnerApi } from "./ownerapi.ts";
import type { AgentApproval } from "./approval.ts";
import type { RequestWorkFacts } from "./views.ts";
import { createReleases, type ReleaseDeps } from "./release.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const LOGIN_FP = "e".repeat(64);
const LOGIN = "a".repeat(8);
const SID = `ses_${"A".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const IID2 = `int_${"D".repeat(22)}`;
const RID = `req_${"R".repeat(22)}`;
const RID2 = `req_${"S".repeat(22)}`;
const ROOT = "0a1b2c3d";
const REWORK = "1a1b2c3d";
const REVIEW = "2a1b2c3d";
const OTHER = "3a1b2c3d";
const SENTINEL = "sk-SENTINEL-w114";

const servers: Server[] = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

const privateDir = (path: string): string => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
};
const putFile = (path: string, text: string): void => {
  privateDir(dirname(path));
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
};
const teamRecord = (dir: string) => ({
  v: 1, session: "shop", dir, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
  lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
  members: [{
    key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  }],
  former: [], history: [],
});

const mkFx = (o: Partial<Pick<ReleaseDeps, "read" | "readTimeoutMs" | "head" | "assigns" | "lookup">> = {}) => {
  const root = realpathSync(tmpDir("w114-b9-"));
  chmodSync(root, 0o700);
  const home = privateDir(join(root, "home"));
  const proj = privateDir(join(root, "proj"));
  privateDir(join(proj, ".herdr-team"));
  const herdrDir = privateDir(join(root, "herdr", "shop"));
  const teams = privateDir(join(dirname(privateDir(queueDir(home))), "teams"));
  putFile(join(teams, "shop", "record.json"), JSON.stringify(teamRecord(proj)));
  const workDir = join(privateDir(join(root, "data")), "work");

  const blob = (text: string | Buffer): { sha: string; size: number } => {
    const r = putBytes(workDir, "shop", Buffer.from(text));
    assert.equal(r.ok, true);
    return r as { sha: string; size: number };
  };
  const file = (name: string, text: string | Buffer) => ({ name, ...blob(text) });
  const assign = (id: string, over: Partial<Assign>): Assign => ({
    id, task: `w${id}`, worker: "backend", from: "lead", by: "owner", kind: "task", title: "T", dependsOn: [],
    dir: proj, ts: NOW, ...over,
  } as Assign);
  const report = file("report.txt", "checkout ok\n");
  const shot = file("shot.png", Buffer.from("\x89PNG\r\n\x1a\nabc", "latin1"));
  const secondReport = file("report.txt", "checkout ok, second run\n");
  const reviewNote = file("review.md", "approved");
  const foreignFile = file("other.txt", "another request");
  const assigns: Assign[] = [
    assign(ROOT, { ext: RID, doneAt: NOW + 10, files: [report, shot] }),
    assign(REWORK, { ext: RID, revises: ROOT, ts: NOW + 20, doneAt: NOW + 30, files: [secondReport] }),
    assign(REVIEW, { ext: RID, kind: "review", revises: ROOT, ts: NOW + 40, doneAt: NOW + 50, files: [reviewNote] }),
    assign(OTHER, { ext: RID2, doneAt: NOW + 10, files: [foreignFile] }),
  ];
  let history: { assigns: readonly Assign[]; incomplete: boolean } | undefined = { assigns, incomplete: false };

  const identity = dirIdentity(herdrDir);
  assert.equal(identity.ok, true);
  const { ino, birthNs } = (identity as { value: { ino: string; birthNs: string } }).value;
  const tokens = [issueToken({ now: NOW, ttlDays: 90 }), issueToken({ now: NOW, ttlDays: 90 })];
  const integration = (id: string, n: number): AgentIntegration => ({
    id, label: `Assistant ${n}`, createdAt: NOW, expiresAt: NOW + 300 * DAY, revokedAt: null, rev: 1,
    credentials: [tokens[n]!.credential],
    grants: [{ sid: SID, scopes: ["sessions:read", "requests:create", "requests:read", "results:read"], at: NOW }],
    limits: { open: 3, perDay: 20 },
  });
  const settings: IntegrationsFile = {
    v: 1, on: true, remote: false, loginFp: LOGIN_FP, listen: { port: 8790, proxies: [] },
    sessions: [{ sid: SID, name: "shop", dir: proj, ino, birthNs, endedAt: null }],
    integrations: [integration(IID, 0), integration(IID2, 1)],
  };
  const configDir = privateDir(join(root, "cfg"));
  putFile(join(configDir, INTEGRATIONS_FILE), JSON.stringify(settings) + "\n");
  const store = createAgentStore({ configDir, dataDir: privateDir(join(root, "adata")), now: () => NOW });

  const record = (id: string, integrationId: string, assignment: string, over: Partial<RequestRecord> = {}): RequestRecord => ({
    v: 1, id, rev: 1, integration: integrationId, sid: SID, createdAt: NOW, expiresAt: NOW + DAY, closedAt: NOW + 60,
    key: id.slice(-1).charCodeAt(0).toString(16).padStart(64, "0"), payload: "c".repeat(64),
    content: { title: "Check checkout", brief: "Sample.", expectedOutcome: "", priority: "normal", review: false },
    phase: "closed", outcome: "completed",
    approval: { digest: "d".repeat(64), at: NOW, login: LOGIN, assignment, closeApproval: false, reviewer: null },
    dispatchAt: NOW, delivery: "typed", cancel: null, releases: [],
    ...over,
  });
  const create = (r: RequestRecord): void => { assert.equal(store.createRequest(r).ok, true); };

  let listed: CliSession[] = [{ name: "shop", running: true, directory: herdrDir, socket: "s", default: false }];
  let loginFp: string | undefined = LOGIN_FP;
  let stat: StatDir = fsStatDir;
  let work: RequestWorkFacts | undefined = { state: "done" };
  /** workservice.artifactLookup, over the fake history. */
  const lookup: ReleaseDeps["lookup"] = (_session, a, rev, index) => {
    const chains = chainsOf(history?.assigns ?? []);
    const chain = chains.find((c) => c.root === a) ?? chains.find((c) => c.assignments.some((x) => x.id === a));
    const f = chain === undefined ? undefined
      : revisionsOf(chain.assignments.filter((x) => x.kind !== "review")).find((x) => x.rev === rev)?.files[index];
    return f === undefined ? undefined : { name: f.name, sha: f.sha, size: f.size };
  };
  let clock = NOW + 100;
  let failWrite = false;
  const releases = createReleases({
    store: () => failWrite ? {
      ...store, updateRequest: () => ({ ok: false, reason: "write_failed" }),
      appendAudit: () => ({ ok: false, reason: "write_failed" }),
    } : store,
    now: () => clock, loginFp: () => loginFp, home, workDir,
    listed: () => listed, assigns: () => history, lookup, work: () => work,
    stat: (p) => stat(p),
    ...o,
  });

  const approval = { ownerActions: () => [] } as unknown as AgentApproval;
  const owner = createOwnerApi({
    store: () => store, approval, now: () => NOW + 100, loginFp: () => loginFp, verifyLoginToken: () => false,
    sessions: () => [], home, listed: () => listed, work: () => work,
    switch: { on: () => ({ ok: true }), off: () => ({ ok: true }), paused: () => undefined, restartListener: () => ({ ok: true }) },
    release: releases.owner,
  });

  // the handler's limits count by its clock: every request of a test gets a second of its own
  let tick = 0;
  const rest = createRestHandler({
    service: {} as never, store, now: () => NOW + 100 + tick, loginFp: () => loginFp, download: releases.download,
  });
  const server = createServer(rest);
  servers.push(server);
  const listening = new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as { port: number }).port)));
  const get = async (requestId: string, artifactId: string, token = tokens[0]!.token) => {
    const port = await listening;
    tick += 2_000;
    return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      httpRequest({
        host: "127.0.0.1", port, path: `/api/v1/requests/${requestId}/deliverables/${artifactId}`,
        headers: { authorization: `Bearer ${token}` }, agent: false, signal: AbortSignal.timeout(10_000),
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      }).on("error", reject).end();
    });
  };

  const view = async (id = RID) => await owner.message({ t: "agents.request", id }, LOGIN) as AgentsRequestMsg;
  const release = async (files: AgentsReleaseRef[], id = RID, rev = store.request(id)!.rev) =>
    await owner.message({ t: "agents.release", op: "00000000000000a1", id, rev, files }, LOGIN) as AgentsResultMsg;
  const withdraw = async (artifact: string, id = RID) =>
    await owner.message({ t: "agents.unrelease", op: "00000000000000a2", id, artifact }, LOGIN) as AgentsResultMsg;

  create(record(RID, IID, ROOT));
  create(record(RID2, IID2, OTHER));

  const ref = (assignment: string, version: number, index: number, f: { sha: string }): AgentsReleaseRef =>
    ({ assignment, version, index, hash: f.sha });
  /** Releases report.txt of version 1 and returns its new id. */
  const releaseReport = async (): Promise<string> => {
    assert.equal((await release([ref(ROOT, 1, 0, report)])).ok, true);
    return store.request(RID)!.releases.at(-1)!.artifactId;
  };
  const audit = (event: string) => store.readAudit(clock + 100).filter((e) => e.event === event);

  return {
    store, releases, tokens, assigns, workDir, herdrDir, report, shot, secondReport, reviewNote, foreignFile,
    file, ref, get, view, release, withdraw, releaseReport, audit, record, create, settings, proj,
    setClock: (v: number) => { clock = v; },
    setFailWrite: (v: boolean) => { failWrite = v; },
    blobPath: (sha: string) => join(workDir, "shop", "blobs", sha),
    setLoginFp: (v: string | undefined) => { loginFp = v; },
    setListed: (v: CliSession[]) => { listed = v; },
    setStat: (v: StatDir) => { stat = v; },
    setWork: (v: RequestWorkFacts | undefined) => { work = v; },
    setHistory: (v: typeof history) => { history = v; },
  };
};

const problem = (r: { status: number; body: Buffer }): [number, string] => [r.status, (JSON.parse(r.body.toString()) as { code: string }).code];
const nothingSent = (r: { body: Buffer }): void => assert.ok(!r.body.includes("checkout ok"), "no byte of the file");

test("the owner releases files; exactly these bytes are downloaded, as an attachment", async () => {
  const fx = mkFx();
  const before = await fx.view();
  assert.ok(before.actions.includes("release"));
  assert.deepEqual(before.files.map((f) => [f.version, f.index, f.name, f.hash]).sort(), [
    [1, 0, "report.txt", fx.report.sha], [1, 1, "shot.png", fx.shot.sha],
    [2, 0, "report.txt", fx.secondReport.sha], [2, 1, "shot.png", fx.shot.sha],
  ].sort(), "the files of the request's own versions; no review, no other request");

  assert.deepEqual(await fx.release([fx.ref(ROOT, 1, 0, fx.report), fx.ref(ROOT, 1, 1, fx.shot)]), { t: "agents.result", ok: true, op: "00000000000000a1" });
  const made = fx.store.request(RID)!.releases;
  assert.equal(made.length, 2);
  assert.ok(made.every((r) => ARTIFACT_ID_RE.test(r.artifactId)));
  assert.notEqual(made[0]!.artifactId, made[1]!.artifactId);
  assert.equal((await fx.view()).releases.length, 2);

  const text = await fx.get(RID, made[0]!.artifactId);
  assert.equal(text.status, 200, text.body.toString());
  assert.equal(text.body.toString(), "checkout ok\n");
  assert.equal(text.headers["content-type"], "text/plain; charset=utf-8");
  assert.match(String(text.headers["content-disposition"]), /^attachment; filename="report\.txt"/);
  assert.equal(text.headers["cache-control"], "no-store");
  assert.equal(text.headers["x-content-type-options"], "nosniff");
  assert.equal((await fx.get(RID, made[1]!.artifactId)).headers["content-type"], "image/png");

  assert.equal(fx.audit("release_added").length, 2);
  assert.deepEqual(fx.audit("deliverable_downloaded")[0]!.fields, {
    integration: IID, session: SID, request: RID, assignment: ROOT, artifact: made[0]!.artifactId, via: "rest",
  });
  assert.ok(!JSON.stringify(fx.store.readAudit(NOW + 200)).includes("report.txt"), "no file name in the audit");
});

test("a rework is a new version the owner releases on its own; a second release of one file adds nothing", async () => {
  const fx = mkFx();
  await fx.releaseReport();
  assert.equal(fx.store.request(RID)!.releases.length, 1, "nothing else is released with it");
  assert.equal((await fx.release([fx.ref(ROOT, 1, 0, fx.report)])).ok, true);
  assert.equal(fx.store.request(RID)!.releases.length, 1);
  assert.equal((await fx.release([fx.ref(REWORK, 2, 0, fx.secondReport)])).ok, true);
  const made = fx.store.request(RID)!.releases;
  assert.deepEqual(made.map((r) => [r.assignment, r.version]), [[ROOT, 1], [REWORK, 2]]);
  assert.equal((await fx.get(RID, made[1]!.artifactId)).body.toString(), "checkout ok, second run\n");
});

test("release refuses, all or nothing: wrong hash, outside the request, a review, a stale page, a file that is not intact", async () => {
  const fx = mkFx();
  const good = fx.ref(ROOT, 1, 0, fx.report);
  const refused = async (files: AgentsReleaseRef[], code: string, why: string, rev?: number): Promise<void> => {
    const r = await fx.release(files, RID, rev ?? fx.store.request(RID)!.rev);
    assert.deepEqual([r.ok, r.ok ? "" : r.code], [false, code], why);
    assert.equal(fx.store.request(RID)!.releases.length, 0, why);
  };
  await refused([good, { ...good, index: 1 }], "changed", "one wrong hash refuses the whole message");
  await refused([fx.ref(OTHER, 1, 0, fx.foreignFile)], "changed", "another request's assignment");
  await refused([fx.ref(REVIEW, 1, 0, fx.reviewNote)], "changed", "a review");
  await refused([fx.ref(ROOT, 3, 0, fx.report)], "changed", "a version that does not exist");
  await refused([good], "changed", "a stale page", 7);

  const noExt = fx.assigns.map((a) => a.id === REWORK ? { ...a, ext: undefined } as Assign : a);
  fx.setHistory({ assigns: noExt, incomplete: false });
  await refused([fx.ref(REWORK, 2, 0, fx.secondReport)], "changed", "a chain member without the request's mark");
  const foreignRoot = fx.assigns.map((a) => a.id === ROOT ? { ...a, ext: RID2 } : a);
  fx.setHistory({ assigns: foreignRoot, incomplete: false });
  await refused([good], "changed", "a root that belongs to another request");
  fx.setHistory(undefined);
  await refused([good], "busy", "unreadable history");
  fx.setHistory({ assigns: fx.assigns, incomplete: false });

  writeFileSync(fx.blobPath(fx.report.sha), "checkout OK\n");
  await refused([good], "failed", "changed content");
  unlinkSync(fx.blobPath(fx.report.sha));
  await refused([good], "failed", "missing");
  const secret = join(dirname(fx.workDir), "secret.txt");
  writeFileSync(secret, "checkout ok\n");
  symlinkSync(secret, fx.blobPath(fx.report.sha));
  await refused([good], "failed", "a link in place of the file, even with the same content");

  fx.setListed([]);
  await refused([fx.ref(ROOT, 1, 1, fx.shot)], "not_ready", "the session cannot be shown to be the same");
});

test("release needs finished work, a live assistant and the same session", async () => {
  const fx = mkFx();
  const running = `req_${"T".repeat(22)}`;
  fx.create(fx.record(running, IID, "4a1b2c3d", { phase: "dispatched", outcome: null, closedAt: null }));
  fx.assigns.push({ ...fx.assigns[0]!, id: "4a1b2c3d", ext: running } as Assign);
  fx.setWork({ state: "working" });
  const one = [fx.ref("4a1b2c3d", 1, 0, fx.report)];
  let r = await fx.release(one, running);
  assert.equal(r.ok ? "" : r.code, "not_ready", "still running");
  fx.setWork(undefined);
  r = await fx.release(one, running);
  assert.equal(r.ok ? "" : r.code, "busy", "work unreadable");
  fx.setWork({ state: "done" });
  assert.equal((await fx.release(one, running)).ok, true, "done, not yet closed");

  assert.equal(fx.store.revokeIntegration(IID2, NOW).ok, true);
  r = await fx.release([fx.ref(OTHER, 1, 0, fx.foreignFile)], RID2);
  assert.equal(r.ok ? "" : r.code, "changed", "the assistant has no access any more");

  fx.setStat(() => ({ ino: 1n, birthNs: 2n, directory: true }));
  r = await fx.release([fx.ref(ROOT, 1, 0, fx.report)]);
  assert.equal(r.ok ? "" : r.code, "not_ready", "the session was deleted and made again");
});

test("at most 40 releases per request", async () => {
  const fx = mkFx();
  const many = Array.from({ length: 20 }, (_, i) => fx.file(`f${i}.txt`, `file ${i}`));
  const more = Array.from({ length: 20 }, (_, i) => fx.file(`g${i}.txt`, `other ${i}`));
  const last = fx.file("last.txt", "the 41st");
  fx.setHistory({
    assigns: [
      { ...fx.assigns[0]!, files: many } as Assign,
      { ...fx.assigns[1]!, files: more } as Assign,
      { ...fx.assigns[1]!, id: "5a1b2c3d", ts: NOW + 70, doneAt: NOW + 80, files: [last] } as Assign,
    ],
    incomplete: false,
  });
  assert.equal((await fx.release(many.map((f, i) => fx.ref(ROOT, 1, i, f)))).ok, true);
  assert.equal((await fx.release(more.map((f, i) => fx.ref(REWORK, 2, 20 + i, f)))).ok, true);
  const r = await fx.release([fx.ref("5a1b2c3d", 3, 40, last)]);
  assert.equal(r.ok ? "" : r.code, "limit");
  assert.equal(fx.store.request(RID)!.releases.length, 40);
});

test("withdraw stops further downloads and can be repeated", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  assert.equal((await fx.get(RID, id)).status, 200);
  assert.equal((await fx.withdraw(id)).ok, true);
  const gone = await fx.get(RID, id);
  assert.deepEqual(problem(gone), [404, "not-found"]);
  nothingSent(gone);
  const at = fx.store.request(RID)!.releases[0]!.withdrawnAt;
  assert.equal(at, NOW + 100);
  assert.equal((await fx.withdraw(id)).ok, true);
  assert.equal(fx.audit("release_withdrawn").length, 1);
  const unknown = await fx.withdraw(`art_${"z".repeat(22)}`);
  assert.equal(unknown.ok ? "" : unknown.code, "not_found");
  const other = await fx.withdraw(id, RID2);
  assert.equal(other.ok ? "" : other.code, "not_found", "another request's file id");
});

test("download: another request, another assistant, no scope", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  for (const r of [
    await fx.get(RID, id, fx.tokens[1]!.token),
    await fx.get(RID2, id),
    await fx.get(RID2, id, fx.tokens[1]!.token),
    await fx.get(`req_${"z".repeat(22)}`, id),
    await fx.get(RID, `art_${"z".repeat(22)}`),
  ]) {
    assert.deepEqual(problem(r), [404, "not-found"]);
    nothingSent(r);
  }
  const current = fx.store.integrations()!;
  assert.equal(fx.store.restrictIntegrations({
    ...fx.settings,
    integrations: fx.settings.integrations.map((i) => ({ ...i, grants: [{ sid: SID, scopes: ["requests:read" as const], at: NOW }] })),
  }, current.counter).ok, true);
  const scope = await fx.get(RID, id);
  assert.deepEqual(problem(scope), [403, "insufficient-scope"]);
  nothingSent(scope);
  assert.ok(fx.audit("download_refused").length >= 1);
});

test("download: changed, grown, linked or missing bytes are never sent", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  const path = fx.blobPath(fx.report.sha);
  const gone = async (why: string): Promise<void> => {
    const r = await fx.get(RID, id);
    assert.deepEqual(problem(r), [410, "result-unavailable"], why);
    assert.ok(!r.body.includes(SENTINEL), why);
  };
  writeFileSync(path, `${SENTINEL}\n`.slice(0, fx.report.size));
  await gone("changed content of the same size");
  writeFileSync(path, Buffer.alloc(BLOB_MAX_BYTES + 1));
  await gone("oversize");
  unlinkSync(path);
  const secret = join(dirname(fx.workDir), "secret.txt");
  writeFileSync(secret, "checkout ok\n");
  symlinkSync(secret, path);
  await gone("a link");
  rmSync(path);
  await gone("missing");
});

test("access is checked again after the file was read: nothing is sent", async () => {
  type Change = (fx: ReturnType<typeof mkFx>, id: string) => void;
  const cases: [string, Change, [number, string]][] = [
    ["revoked", (fx) => { fx.store.revokeIntegration(IID, NOW); }, [401, "invalid-credential"]],
    ["switched off", (fx) => { fx.store.switchOff(); }, [401, "invalid-credential"]],
    ["login changed", (fx) => { fx.setLoginFp("f".repeat(64)); }, [401, "invalid-credential"]],
    ["withdrawn", (fx, id) => { void fx.releases.owner.withdraw({ owner: { kind: "owner", login: LOGIN, fresh: false }, requestId: RID, artifactId: id }); }, [404, "not-found"]],
    ["session made again", (fx) => { fx.setStat(() => ({ ino: 1n, birthNs: 2n, directory: true })); }, [404, "not-found"]],
    ["session not readable", (fx) => { fx.setListed([]); }, [503, "busy"]],
  ];
  for (const [name, change, want] of cases) {
    let during: () => void = () => {};
    const fx = mkFx({
      read: async (workDir, session, sha) => {
        const out = readBlob(workDir, session, sha);
        await new Promise((r) => setImmediate(r));
        during();
        return out;
      },
    });
    const id = await fx.releaseReport();
    during = () => change(fx, id);
    const r = await fx.get(RID, id);
    assert.deepEqual(problem(r), want, name);
    nothingSent(r);
    assert.equal(fx.audit("deliverable_downloaded").length, 0, name);
  }
});

test("a reader that hangs, throws or rejects still ends the download, and frees its place", { timeout: 30_000 }, async () => {
  let mode: "hang" | "throw" | "reject" | "late" | "ok" = "hang";
  let reads = 0;
  const fx = mkFx({
    readTimeoutMs: 50,
    read: (workDir, session, sha) => {
      reads++;
      if (mode === "hang") return new Promise(() => {});
      if (mode === "throw") throw new Error(SENTINEL);
      if (mode === "reject") return Promise.reject(new Error(SENTINEL));
      if (mode === "late") return new Promise((_r, reject) => setTimeout(() => reject(new Error(SENTINEL)), 120));
      return readBlob(workDir, session, sha);
    },
  });
  const id = await fx.releaseReport();
  const want = { hang: [503, "busy"], throw: [500, "internal"], reject: [500, "internal"], late: [503, "busy"] } as const;
  // more rounds than one client may run at once: a place that is not freed would answer 429
  for (const m of ["hang", "hang", "hang", "throw", "reject", "late"] as const) {
    mode = m;
    await new Promise((r) => setTimeout(r, 150)); // a late rejection of the round before lands here
    const r = await fx.get(RID, id);
    assert.deepEqual(problem(r), want[m], m);
    assert.ok(!r.body.includes(SENTINEL), m);
    if (r.status === 503) assert.ok(Number(r.headers["retry-after"]) > 0);
  }
  mode = "ok";
  assert.equal((await fx.get(RID, id)).body.toString(), "checkout ok\n");
  assert.equal(reads, 7);
});

test("releasable: only when the request has a file the owner can still release", async () => {
  const fx = mkFx();
  const is = (id = RID): boolean => fx.releases.releasable(fx.store.request(id)!);
  assert.equal(is(), true);
  fx.setHistory({ assigns: fx.assigns.map((a) => ({ ...a, files: undefined }) as Assign), incomplete: false });
  assert.equal(is(), false, "finished without files");
  fx.setHistory({ assigns: [], incomplete: false });
  assert.equal(is(), false, "no such work");
  fx.setHistory({ assigns: [], incomplete: true });
  assert.equal(is(), true, "history not fully read: unknown, not empty");
  fx.setHistory(undefined);
  assert.equal(is(), true, "history unreadable: unknown, not empty");
  fx.setHistory({ assigns: fx.assigns, incomplete: false });
  unlinkSync(fx.blobPath(fx.foreignFile.sha));
  assert.equal(is(RID2), false, "its only file is gone");
  fx.setStat(() => ({ ino: 1n, birthNs: 2n, directory: true }));
  assert.equal(fx.releases.releasable(fx.store.request(RID)!), true, "asking reads only: it ends no session");
  assert.equal(fx.store.integrations()!.sessions[0]!.endedAt, null);
  fx.setStat(fsStatDir);
  await fx.release([fx.ref(ROOT, 1, 0, fx.report)]);
  fx.setListed([]);
  assert.equal(is(), true, "a session that is only not ready keeps waiting");
  const current = fx.store.integrations()!;
  assert.equal(fx.store.restrictIntegrations({ ...fx.settings, sessions: [{ ...fx.settings.sessions[0]!, endedAt: NOW }] }, current.counter).ok, true);
  assert.equal(is(), false, "an ended session releases nothing any more");
});

test("a file list never offers what cannot be released", async () => {
  const fx = mkFx();
  unlinkSync(fx.blobPath(fx.shot.sha));
  assert.deepEqual((await fx.view()).files.map((f) => f.name), ["report.txt", "report.txt"]);
  assert.equal(fx.store.revokeIntegration(IID, NOW).ok, true);
  assert.ok(!(await fx.view()).actions.includes("release"));
});

test("one audit line per assistant and file in an hour, however often it is downloaded", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  assert.equal((await fx.release([fx.ref(ROOT, 1, 1, fx.shot)])).ok, true);
  const other = fx.store.request(RID)!.releases.at(-1)!.artifactId;
  const lines = (): unknown[] => fx.audit("deliverable_downloaded").map((e) => e.fields.artifact);
  fx.setFailWrite(true);
  assert.equal((await fx.get(RID, id)).status, 200);
  fx.setFailWrite(false);
  assert.deepEqual(lines(), [], "that line could not be written, so the next download writes it");
  for (let i = 0; i < 3; i++) assert.equal((await fx.get(RID, id)).status, 200);
  assert.deepEqual(lines(), [id]);
  assert.equal((await fx.get(RID, other)).status, 200);
  assert.deepEqual(lines().sort(), [id, other].sort(), "another file has its own line");
  fx.setClock(NOW + 100 + 3_599_999);
  assert.equal((await fx.get(RID, id)).status, 200);
  assert.equal(lines().length, 2);
  fx.setClock(NOW + 100 + 3_600_000);
  assert.equal((await fx.get(RID, id)).status, 200);
  assert.equal(lines().filter((a) => a === id).length, 2, "an hour later it is written again");
});

test("a withdraw that cannot be written still stops the downloads", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  fx.setFailWrite(true);
  const failed = await fx.withdraw(id);
  assert.equal(failed.ok ? "" : failed.code, "write_failed");
  assert.equal(fx.store.request(RID)!.releases[0]!.withdrawnAt, undefined, "nothing was saved");
  const gone = await fx.get(RID, id);
  assert.deepEqual(problem(gone), [404, "not-found"]);
  nothingSent(gone);
  fx.setListed([]);
  assert.deepEqual(problem(await fx.get(RID, id)), [404, "not-found"], "not \"busy, come back\"");
  fx.setListed([{ name: "shop", running: true, directory: fx.herdrDir, socket: "s", default: false }]);
  fx.setFailWrite(false);
  assert.equal((await fx.withdraw(id)).ok, true, "a second press saves it");
  assert.equal(fx.store.request(RID)!.releases[0]!.withdrawnAt, NOW + 100);
  assert.equal(fx.audit("release_withdrawn").length, 1);
  assert.deepEqual(problem(await fx.get(RID, id)), [404, "not-found"]);
});

test("after a withdraw that was not saved, releasing the file again gives a new, working one", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  fx.setFailWrite(true);
  await fx.withdraw(id);
  fx.setFailWrite(false);
  const again = await fx.releaseReport();
  assert.notEqual(again, id);
  assert.equal((await fx.get(RID, again)).status, 200);
  assert.deepEqual(problem(await fx.get(RID, id)), [404, "not-found"]);
});

test("release answers off while the API is off or paused; withdraw keeps working", async () => {
  const fx = mkFx();
  const id = await fx.releaseReport();
  fx.setLoginFp(undefined);
  const r = fx.releases.owner.add({
    owner: { kind: "owner", login: LOGIN, fresh: false }, requestId: RID, rev: fx.store.request(RID)!.rev,
    files: [fx.ref(ROOT, 1, 1, fx.shot)],
  });
  assert.deepEqual(r, { ok: false, code: "off" });
  assert.equal(fx.store.request(RID)!.releases.length, 1, "nothing written");
  assert.equal((await fx.withdraw(id)).ok, true);
  assert.equal(fx.store.request(RID)!.releases[0]!.withdrawnAt, NOW + 100);
});

test("releasable looks no further than the first file that fits", () => {
  let opened = 0;
  const fx = mkFx({ head: (...args) => { opened++; return readBlobHead(...args); } });
  assert.equal(fx.releases.releasable(fx.store.request(RID)!), true);
  assert.equal(opened, 1);
});

/** The real work service over real queue lines: what the lead's finished work of an outside request looks like. */
const realWork = (proj: string, workDir: string) => {
  const qdir = join(dirname(proj), "realqueue");
  assert.equal(ensureQueueDir(qdir), "ok");
  for (const dir of ["briefs", "reports"]) privateDir(join(proj, ".herdr-team", dir));
  const members = ["backend", "frontend"].map((key) => ({
    key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  }));
  const rec = {
    v: 1, session: "shop", dir: proj, prefix: "team", rev: 1, order: ["backend", "frontend"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [],
  } as unknown as TeamRecord;
  putFile(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "shop", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  }));
  // addEntry looks for the team record next to the queue dir
  const recordDir = privateDir(join(privateDir(join(dirname(qdir), "teams")), "shop"));
  putFile(join(recordDir, "record.json"), JSON.stringify(rec));
  const work = createWorkStore({ dir: workDir });
  const history = createQueueHistory({ dir: qdir });
  const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
    paneId, tabId: "t", workspaceId: "w1", agent: "pi", agentName, status: "idle", gen: paneGen(terminal),
    since: NOW - 130_000, cwd: proj, title: paneId,
  });
  const tree: SessionTree = {
    name: "shop", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead"), "w1:p5": pane("w1:p5", "backend", "term_b"),
      "w1:p6": pane("w1:p6", "frontend", "term_f"),
    },
  };
  const hub = { sessions: () => [{ name: "shop", state: "running" }], tree: () => tree, workedAt: () => undefined, prompt: async () => {} };
  const shared = {
    promptLimiter: { takeLogin: () => true, takeGlobal: () => true }, paused: () => false,
    pausedSessions: () => new Set<string>(), now: () => NOW, audit: () => {},
  };
  const deps: WorkServiceDeps = {
    ...shared, dir: qdir, workDir, work, history, hub, record: () => rec, isContainer: () => false,
    gate: { reviewAllowed: () => true },
  };
  const writes = createWorkWrites({
    ...shared, dir: qdir, work, workDir, record: () => rec, team: (s) => readTeam(proj, s), tree: () => tree,
    assigns: (s) => history.readSync(s), sessions: hub.sessions, prompt: hub.prompt,
  } satisfies WorkWritesDeps);
  const queue = () => {
    const r = readQueue(qdir, "shop");
    assert.equal(r?.state, "ok");
    return (r as Extract<typeof r, { state: "ok" }>).q;
  };
  const append = (event: Parameters<typeof appendQueue>[2]): void => { assert.equal(appendQueue(qdir, "shop", event), "ok"); };
  let events = 0;
  const entry = (id: string) => {
    const e = queue().entries.find((x) => x.id === id);
    assert.ok(e !== undefined, `queue entry ${id}`);
    return e;
  };
  return {
    queue, work, writes,
    service: () => createWorkService(deps),
    /** The lead's assignment of the approved outside request, sent. */
    outside: (id: string, requestId: string): void => {
      const task = "wext0001";
      const text = briefText({
        kind: "task", task, prefix: "team", title: "Outside work", text: "Do the outside thing.", expect: "It works",
        to: "lead", origin: { label: "My assistant", requestId },
      });
      const briefPath = join(proj, ".herdr-team", "briefs", `${task}.md`);
      writeFileSync(briefPath, text, { mode: 0o600 });
      const stored = putBytes(workDir, "shop", Buffer.from(text));
      assert.equal(stored.ok, true);
      const op = createHash("sha256").update(id).digest("hex").slice(0, 16);
      assert.equal(work.append("shop", { t: "brief", ts: NOW, op, a: id, sha: (stored as { sha: string }).sha }), "ok");
      const added = addEntry({
        dir: qdir, session: "shop", worker: "lead", briefPath, by: "lead", now: NOW, title: "Outside work",
        rand: () => id, review: "frontend", caller: { outside: requestId },
      } as never);
      assert.equal(added.ok, true, JSON.stringify(added));
      append({ t: "sent", id, ts: NOW });
    },
    sent: (id: string, ts: number): void => append({ t: "sent", id, ts }),
    deliver: (a: string, files: { name: string; sha: string; size: number }[], ts: number): void => {
      const e = entry(a);
      append({ t: "deliver", id: `dddd000${++events}`, task: e.task, worker: e.worker, a, files, by: "lead", dir: e.dir, ts });
    },
    done: (a: string, ts: number): void => {
      const e = entry(a);
      append({ t: "done", task: e.task, worker: e.worker, by: "lead", ts, summary: "Built it" });
    },
  };
};

test("on the real work history: the root and the rework are released, a review is not, and a late hand-in is its own file", async () => {
  let real: ReturnType<typeof realWork> | undefined;
  let service: ReturnType<typeof createWorkService> | undefined;
  const fx = mkFx({
    assigns: (s) => service!.assigns(s),
    lookup: (s, a, rev, index) => service!.artifactLookup(s, a, rev, index),
  });
  real = realWork(fx.proj, fx.workDir);
  const first = fx.file("report.txt", "first result\n");
  const second = fx.file("report.txt", "reworked result\n");
  const late = fx.file("report.txt", "late hand-in of the first task\n");
  const note = fx.file("review.md", "approved");

  real.outside(ROOT, RID);
  real.deliver(ROOT, [first], NOW + 1);
  real.done(ROOT, NOW + 2);
  const rev1 = revisionsOf(real.queue().assigns).at(-1)!;
  const changes = await real.writes.handle({
    t: "review.changes", session: "shop", op: "f000000000000001", a: ROOT, rev: rev1.rev,
    digest: createHash("sha256").update(revisionDigestInput(rev1)).digest("hex"), note: "Please fix it",
  });
  assert.equal(changes!.ok, true, JSON.stringify(changes));
  const rework = (changes as { ids: string[] }).ids[0]!;
  real.sent(rework, NOW + 3);
  real.deliver(rework, [second], NOW + 4);
  real.done(rework, NOW + 5);
  real.service().tick(["shop"]); // queues the automatic review of the rework
  const review = real.queue().assigns.find((a) => a.kind === "review");
  assert.ok(review !== undefined, "a real review was queued");
  real.sent(review.id, NOW + 6);
  real.deliver(review.id, [note], NOW + 7);
  real.done(review.id, NOW + 8);
  service = real.service();

  assert.deepEqual((await fx.view()).files.map((f) => [f.assignment, f.version, f.index, f.hash]).sort(),
    [[ROOT, 1, 0, first.sha], [rework, 2, 0, second.sha]].sort(), "no file of the review");
  const released = await fx.release([fx.ref(ROOT, 1, 0, first), fx.ref(rework, 2, 0, second)]);
  assert.equal(released.ok, true, JSON.stringify(released));
  const [one, two] = fx.store.request(RID)!.releases;
  assert.equal((await fx.get(RID, one!.artifactId)).body.toString(), "first result\n");
  assert.equal((await fx.get(RID, two!.artifactId)).body.toString(), "reworked result\n");
  for (const version of [1, 2, 3]) {
    const refused = await fx.release([fx.ref(review.id, version, 0, note)]);
    assert.equal(refused.ok ? "" : refused.code, "changed", `a review, version ${version}`);
  }

  // a hand-in to the finished first task takes version 2; the rework moves to version 3
  real.deliver(ROOT, [late], NOW + 9);
  service = real.service();
  assert.equal(service.artifactLookup("shop", ROOT, 2, 0)!.sha, late.sha);
  assert.equal((await fx.release([fx.ref(ROOT, 2, 0, late)])).ok, true);
  const made = fx.store.request(RID)!.releases;
  assert.equal(made.length, 3, "Done must mean released");
  assert.deepEqual([made[2]!.version, made[2]!.sha256], [2, late.sha]);
  assert.equal((await fx.get(RID, made[2]!.artifactId)).body.toString(), "late hand-in of the first task\n");
});
