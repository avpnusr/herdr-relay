// w114e39fb-b3: session identity and eligibility (design 6.2, 0; A19, R23-R29).
// Real temp directories only, no herdr session, no real home.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { ensureQueueDir, queueDir } from "../queuefile.ts";
import { paneGen } from "../hub.ts";
import { parseRecord } from "../../shared/members.ts";
import { SESSION_ID_RE } from "../../shared/agentapi.ts";
import type { PaneNode, SessionTree } from "../../shared/protocol.ts";
import type { CliSession } from "../herdr/cli.ts";
import { INTEGRATIONS_FILE, createAgentStore, type AgentSession, type IntegrationsFile } from "./store.ts";
import { checkContinuity, continuityNow, dirIdentity, eligibleNow, endSession, newAgentSession, newSessionId, type ContinuityDeps } from "./identity.ts";

const NOW = 1_800_000_000_000;
const LEAD_PANE = "w1:p1";
const LEAD_TERM = "term_lead";
const roots: string[] = [];
after(() => { for (const r of roots) { try { chmodSync(r, 0o700); } catch { /* gone */ } rmSync(r, { recursive: true, force: true }); } });

const recordFor = (name: string, dir: string) => ({
  v: 1, session: name, dir, prefix: "team", rev: 1, order: ["backend"], sort: "manual",
  lead: { name: "Lead", avatar: "ada", pane: LEAD_PANE, rules: true },
  members: [{
    key: "backend", name: "N backend", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  }],
  former: [], history: [],
});
const stateFor = (name: string, dir: string) => ({
  session: name, dir, prefix: "team", lead_pane: LEAD_PANE, lead_terminal: LEAD_TERM,
  roles: { backend: { pane: "w1:p2", terminal: "term_backend" } },
});

const treeFor = (name: string, cwd: string, pane: Partial<PaneNode> = {}): SessionTree => ({
  name, instance: "inst1", workspaces: [],
  panes: {
    [LEAD_PANE]: {
      paneId: LEAD_PANE, tabId: "w1:t1", workspaceId: "w1", agent: "pi", status: "idle",
      gen: paneGen(LEAD_TERM), cwd, title: "lead", ...pane,
    } as PaneNode,
  },
});

/** A temp home with CLI, queue, team record/state, project folder, herdr session dir and store. */
const world = (opts: { name?: string; withCli?: boolean } = {}) => {
  const root = realpathSync(tmpDir("w114-id-"));
  roots.push(root);
  const name = opts.name ?? "s1";
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  chmodSync(home, 0o700);
  const binDir = join(home, ".local", "bin");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local"), 0o700);
  chmodSync(binDir, 0o700);
  const cliPath = join(binDir, "herdr-queue");
  const putCli = (mode: number | null = 0o755): void => {
    if (mode === null) { try { unlinkSync(cliPath); } catch { /* missing */ } return; }
    writeFileSync(cliPath, "#!/bin/sh\n");
    chmodSync(cliPath, mode);
  };
  if (opts.withCli !== false) putCli(0o755);

  const qdir = queueDir(home);
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  chmodSync(proj, 0o700);
  chmodSync(join(proj, ".herdr-team"), 0o700);
  const statePath = join(proj, ".herdr-team", "state.json");
  const putState = (raw: string): void => { writeFileSync(statePath, raw); chmodSync(statePath, 0o600); };
  putState(JSON.stringify(stateFor(name, proj)));

  const teams = join(dirname(qdir), "teams");
  const recDir = join(teams, name);
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  chmodSync(teams, 0o700);
  chmodSync(recDir, 0o700);
  const recPath = join(recDir, "record.json");
  const mut = { dir: proj, state: statePath, rec: recPath };
  const setRecord = (target: string | null | "bad" = proj, session = name): void => {
    if (target === null) { try { unlinkSync(recPath); } catch { /* missing */ } return; }
    if (target === "bad") { writeFileSync(recPath, "{}"); chmodSync(recPath, 0o600); return; }
    const rec = recordFor(session, target);
    assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null, "fixture record is valid");
    writeFileSync(recPath, JSON.stringify(rec));
    chmodSync(recPath, 0o600);
  };
  setRecord(proj);

  const herdrDir = join(root, "herdr", name);
  mkdirSync(herdrDir, { recursive: true, mode: 0o700 });
  chmodSync(join(root, "herdr"), 0o700);
  chmodSync(herdrDir, 0o700);

  const listFor = (directory: string, over: Partial<CliSession> = {}): (() => CliSession[]) => () =>
    [{ name, running: true, directory, socket: "sock", default: false, ...over }];

  const cfg = realpathSync(tmpDir("w114-id-cfg-"));
  const data = realpathSync(tmpDir("w114-id-data-"));
  chmodSync(cfg, 0o700);
  chmodSync(data, 0o700);
  const openStore = (sessions: AgentSession[], clock = NOW) => {
    const fixture: IntegrationsFile = {
      v: 1, on: true, remote: false, loginFp: "a".repeat(64), listen: { port: 8788, proxies: [] },
      sessions, integrations: [],
    };
    writeFileSync(join(cfg, INTEGRATIONS_FILE), JSON.stringify(fixture));
    chmodSync(join(cfg, INTEGRATIONS_FILE), 0o600);
    return createAgentStore({ configDir: cfg, dataDir: data, now: () => clock });
  };
  const reopenStore = (clock = NOW) => createAgentStore({ configDir: cfg, dataDir: data, now: () => clock });
  const newSession = (over: Parameters<typeof newAgentSession>[0] extends infer T ? Partial<T> : never = {}): AgentSession => {
    const r = newAgentSession({ name, projectDir: proj, herdrDir, ...over });
    assert.equal(r.ok, true);
    return r.value;
  };

  return {
    root, name, home, cliPath, putCli, qdir, proj, recPath, setRecord, herdrDir, mut, cfg, data,
    putState, statePath, listFor, openStore, reopenStore, newSession, tree: () => treeFor(name, proj),
  };
};

test("[w114e39fb-b3] newSessionId makes 128 random bits formatted ses_<22>", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const id = newSessionId();
    assert.match(id, SESSION_ID_RE);
    assert.equal(id.length, 26);
    assert.ok(id.startsWith("ses_"));
    ids.add(id);
  }
  assert.equal(ids.size, 200, "ids are distinct");
});

test("[w114e39fb-b3] dirIdentity uses inode and birth time in ns; zero birth time and unreadable refuse; newAgentSession refuses too", () => {
  const w = world();
  const got = dirIdentity(w.herdrDir);
  assert.equal(got.ok, true);
  if (!got.ok) return;
  const st = statSync(w.herdrDir, { bigint: true });
  assert.equal(got.value.ino, st.ino.toString());
  assert.equal(got.value.birthNs, st.birthtimeNs.toString());
  assert.notEqual(got.value.birthNs, "0");

  assert.deepEqual(dirIdentity(w.herdrDir, () => ({ ino: 1n, birthNs: 0n, directory: true })), { ok: false, reason: "no_birthtime" });
  assert.deepEqual(dirIdentity(w.herdrDir, () => { throw new Error("denied"); }), { ok: false, reason: "unreadable" });
  assert.deepEqual(dirIdentity(w.herdrDir, () => ({ ino: 1n, birthNs: 1n, directory: false })), { ok: false, reason: "unreadable" });
  assert.equal(dirIdentity(join(w.root, "missing")).ok, false, "missing path refuses");

  const zero = newAgentSession({
    name: w.name, projectDir: w.proj, herdrDir: w.herdrDir, stat: () => ({ ino: 1n, birthNs: 0n, directory: true }),
  });
  assert.deepEqual(zero, { ok: false, reason: "no_birthtime" }, "birth time 0 refuses");
  const unreadable = newAgentSession({
    name: w.name, projectDir: w.proj, herdrDir: w.herdrDir, stat: () => { throw new Error("denied"); },
  });
  assert.deepEqual(unreadable, { ok: false, reason: "unreadable" });

  const good = newAgentSession({ name: w.name, projectDir: w.proj, herdrDir: w.herdrDir });
  assert.equal(good.ok, true);
  if (!good.ok) return;
  assert.match(good.value.sid, SESSION_ID_RE);
  assert.equal(good.value.name, w.name);
  assert.equal(good.value.dir, w.proj);
  assert.equal(good.value.ino, got.value.ino);
  assert.equal(good.value.birthNs, got.value.birthNs);
  assert.equal(good.value.endedAt, null);
});

test("[w114e39fb-b3] continuity survives a restart and keeps the stored session id", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  let clock = NOW + 500;
  const list = w.listFor(w.herdrDir);
  assert.equal(await checkContinuity(ses.sid, { store, home: w.home, list, now: () => clock }), "same");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, null);
  assert.equal(store.integrations()!.sessions[0]!.sid, ses.sid);
  // [b3f] continuityNow is synchronous and takes the listed directories directly
  assert.equal(continuityNow(ses.sid, list(), { store, home: w.home, now: () => clock }), "same");

  const reopened = w.reopenStore(clock);
  assert.equal(reopened.integrations()!.sessions[0]!.sid, ses.sid, "id survives the reload");
  assert.equal(await checkContinuity(ses.sid, { store: reopened, home: w.home, list, now: () => clock }), "same");
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, null);
});

test("[w114e39fb-b3] not listed, unreadable directory, zero birth time and a missing team record are not_ready and end nothing", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  const deps: ContinuityDeps = { store, home: w.home, list: w.listFor(w.herdrDir), now: () => NOW + 1 };
  const check = (o: Partial<ContinuityDeps> = {}) => checkContinuity(ses.sid, { ...deps, ...o });

  assert.equal(await check({ list: () => [] }), "not_ready", "name not listed");
  assert.equal(await check({ list: () => { throw new Error("herdr down"); } }), "not_ready", "list throws");
  assert.equal(await check({ list: async () => { throw new Error("herdr down"); } }), "not_ready", "list rejects");
  assert.equal(await check({ stat: () => { throw new Error("denied"); } }), "not_ready", "directory unreadable");
  assert.equal(await check({ stat: () => ({ ino: 1n, birthNs: 0n, directory: true }) }), "not_ready", "birth time 0 refuses and ends nothing");
  const unknown = newSessionId();
  assert.match(unknown, SESSION_ID_RE);
  assert.equal(await checkContinuity(unknown, deps), "not_ready", "a well-formed sid that is not stored");
  assert.equal(await checkContinuity("ses_missing", deps), "not_ready", "malformed sid");

  w.setRecord(null);
  assert.equal(await check(), "not_ready", "team record missing");
  w.setRecord("bad");
  assert.equal(await check(), "not_ready", "team record unusable");
  w.setRecord(w.proj);
  assert.equal(await check(), "same");

  assert.equal(store.integrations()!.sessions[0]!.endedAt, null, "memory not ended");
  const reopened = w.reopenStore();
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, null, "nothing ended on disk");
});

test("[w114e39fb-b3] a real temp directory deleted and re-created ends the id for good", async () => {
  const w = world();
  const before = dirIdentity(w.herdrDir);
  assert.equal(before.ok, true);
  if (!before.ok) return;
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  const list = w.listFor(w.herdrDir);

  rmSync(w.herdrDir, { recursive: true, force: true });
  await new Promise((r) => setTimeout(r, 20)); // [b3f] birth time clock steps: keep re-create clearly later
  mkdirSync(w.herdrDir, { recursive: true, mode: 0o700 });
  chmodSync(w.herdrDir, 0o700);
  const afterRecreate = dirIdentity(w.herdrDir);
  assert.equal(afterRecreate.ok, true);
  if (!afterRecreate.ok) return;
  assert.notDeepEqual(afterRecreate.value, before.value, "inode/birth pair differs after delete + re-create");

  const t = NOW + 1234;
  assert.equal(await checkContinuity(ses.sid, { store, home: w.home, list, now: () => t }), "ended");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, t);
  const reopened = w.reopenStore(t);
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, t, "ended is persisted");

  // Ended for good: a later check does not change the end time, and a fresh session gets a new id, never the old one.
  assert.equal(await checkContinuity(ses.sid, { store: reopened, home: w.home, list, now: () => t + 99 }), "ended");
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, t);
  const fresh = w.newSession();
  assert.notEqual(fresh.sid, ses.sid);
  assert.equal(reopened.integrations()!.sessions[0]!.sid, ses.sid);
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, t);
});

test("[w114e39fb-b3] the same inode with a new birth time ends the id", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  const sameInoNewBirth = () => ({ ino: BigInt(ses.ino), birthNs: BigInt(ses.birthNs) + 1n, directory: true });
  assert.equal(await checkContinuity(ses.sid, { store, home: w.home, list: w.listFor(w.herdrDir), stat: sameInoNewBirth, now: () => NOW + 7 }), "ended");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 7);
});

test("[w114e39fb-b3] a different listed directory and another project folder both end the id", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  const otherHerdr = join(w.root, "herdr-other");
  mkdirSync(otherHerdr, { mode: 0o700 });
  assert.equal(await checkContinuity(ses.sid, { store, home: w.home, list: w.listFor(otherHerdr), now: () => NOW + 50 }), "ended");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 50, "different directory ends the id");

  const w2 = world();
  const ses2 = w2.newSession();
  const store2 = w2.openStore([ses2], NOW);
  const otherProj = join(w2.root, "proj-other");
  mkdirSync(otherProj, { mode: 0o700 });
  w2.setRecord(otherProj);
  assert.equal(await checkContinuity(ses2.sid, { store: store2, home: w2.home, list: w2.listFor(w2.herdrDir), now: () => NOW + 51 }), "ended");
  assert.equal(store2.integrations()!.sessions[0]!.endedAt, NOW + 51, "another project folder ends the id");
});

test("[w114e39fb-b3] endSession sets endedAt once through restrictIntegrations and ignores bad input", () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  assert.equal(endSession(store, ses.sid, NOW + 1), true);
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 1);
  assert.equal(endSession(store, ses.sid, NOW + 2), true);
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 1, "ended time stays the first end");
  const unknown = newSessionId();
  assert.match(unknown, SESSION_ID_RE);
  assert.equal(endSession(store, unknown, NOW + 3), false, "well-formed sid that is not stored");
  assert.equal(endSession(store, ses.sid, NaN), false);
  assert.equal(endSession(store, ses.sid, -1), false);
});

test("[w114e39fb-b3] eligibleNow requires host, running, usable team, matched lead, CLI and not hidden", () => {
  const w = world();
  const input = () => ({
    name: w.name, running: true, container: false, projectDir: w.proj, tree: w.tree(), home: w.home, hideSessions: ["webui-"] as readonly string[],
  });
  assert.equal(eligibleNow(input()), "ready");

  assert.equal(eligibleNow({ ...input(), container: true }), "not_ready", "container is not host");
  assert.equal(eligibleNow({ ...input(), container: undefined } as never), "not_ready", "missing container is not host");
  assert.equal(eligibleNow({ ...input(), hideSessions: undefined } as never), "not_ready", "missing hideSessions is required");
  assert.equal(eligibleNow({ ...input(), hideSessions: "webui-" } as never), "not_ready", "hideSessions must be an array");
  assert.equal(eligibleNow({ ...input(), running: false }), "not_ready", "stopped session");
  assert.equal(eligibleNow({ ...input(), hideSessions: ["s"] }), "not_ready", "hidden by prefix");
  assert.equal(eligibleNow({ ...input(), hideSessions: ["other"] }), "ready", "other prefixes do not hide");
  assert.equal(eligibleNow({ ...input(), tree: undefined }), "not_ready", "no tree");
  assert.equal(eligibleNow({ ...input(), projectDir: join(w.root, "other") }), "not_ready", "another project folder");
  assert.equal(eligibleNow({ ...input(), name: "s2" }), "not_ready", "no record for session");
  assert.equal(eligibleNow({ ...input(), projectDir: "" }), "not_ready", "no project folder");
  assert.equal(eligibleNow({ ...input(), name: "" }), "not_ready", "no name");

  const wrongGen = treeFor(w.name, w.proj, { gen: "00000000" });
  assert.equal(eligibleNow({ ...input(), tree: wrongGen }), "not_ready", "lead pane gen differs");
  const missingPane: SessionTree = { ...w.tree(), panes: {} };
  assert.equal(eligibleNow({ ...input(), tree: missingPane }), "not_ready", "lead pane missing");
  const wrongAgent = treeFor(w.name, w.proj, { agent: "shell" });
  assert.equal(eligibleNow({ ...input(), tree: wrongAgent }), "not_ready", "lead pane is not pi");

  w.setRecord(null);
  assert.equal(eligibleNow(input()), "not_ready", "record missing");
  w.setRecord("bad");
  assert.equal(eligibleNow(input()), "not_ready", "record unusable");
  w.setRecord(w.proj);
  assert.equal(eligibleNow(input()), "ready", "restored record");

  w.putCli(0o644);
  assert.equal(eligibleNow(input()), "not_ready", "CLI not executable");
  w.putCli(null);
  assert.equal(eligibleNow(input()), "not_ready", "CLI missing");
  w.putCli(0o755);
  assert.equal(eligibleNow(input()), "ready", "CLI restored");

  const goodState = JSON.stringify(stateFor(w.name, w.proj));
  unlinkSync(w.statePath);
  assert.equal(eligibleNow(input()), "not_ready", "state.json missing");
  w.putState(JSON.stringify(stateFor("other", w.proj)));
  assert.equal(eligibleNow(input()), "not_ready", "state.json is for another session");
  w.putState("{bad");
  assert.equal(eligibleNow(input()), "not_ready", "state.json unreadable");
  w.putState(goodState);
  assert.equal(eligibleNow(input()), "ready", "state restored");
});

test("[w114e39fb-b3f] an id ended while the list promise awaits answers ended; continuityNow reads the store itself", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  let releaseList: ((v: readonly CliSession[]) => void) | undefined;
  const list = () => new Promise<readonly CliSession[]>((resolve) => { releaseList = resolve; });
  const pending = checkContinuity(ses.sid, { store, home: w.home, list, now: () => NOW + 11 });
  assert.equal(endSession(store, ses.sid, NOW + 5), true);
  releaseList!(w.listFor(w.herdrDir)());
  assert.equal(await pending, "ended", "the store is read again after the await");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, NOW + 5);

  const nowResult = continuityNow(ses.sid, w.listFor(w.herdrDir)(), { store, home: w.home, now: () => NOW + 20 });
  assert.equal(nowResult, "ended", "continuityNow reads the ended store");
});

test("[w114e39fb-b3f] ending an id whose disk write fails still answers ended and stays ended in memory", () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  chmodSync(w.cfg, 0o500);
  try {
    const t = NOW + 5;
    assert.equal(endSession(store, ses.sid, t), true, "memory ended though the write failed");
    assert.equal(store.integrations()!.sessions[0]!.endedAt, t);
    assert.equal(store.unsaved(), true, "write failure is recorded as unsaved");
    assert.equal(continuityNow(ses.sid, w.listFor(w.herdrDir)(), { store, home: w.home, now: () => NOW + 6 }), "ended");
  } finally {
    chmodSync(w.cfg, 0o700);
  }
});

test("[w114e39fb-b3f] a throwing or bad clock refuses to end an id and answers not_ready", async () => {
  const w = world();
  const ses = w.newSession();
  const store = w.openStore([ses], NOW);
  const changed = () => ({ ino: 1n, birthNs: 999n, directory: true });
  assert.equal(await checkContinuity(ses.sid, {
    store, home: w.home, list: w.listFor(w.herdrDir), stat: changed,
    now: () => { throw new Error("clock down"); },
  }), "not_ready", "throwing clock");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, null, "nothing ended");
  assert.equal(await checkContinuity(ses.sid, {
    store, home: w.home, list: w.listFor(w.herdrDir), stat: changed, now: () => NaN,
  }), "not_ready", "bad clock");
  assert.equal(store.integrations()!.sessions[0]!.endedAt, null);
  const reopened = w.reopenStore();
  assert.equal(reopened.integrations()!.sessions[0]!.endedAt, null, "disk not ended either");
});
