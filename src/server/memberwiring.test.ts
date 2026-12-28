// [lc94-p4b] member wiring: event-driven seed, pane/sessionFile refresh, adopt once per inode, delete.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { createMemberStore } from "./memberstore.ts";
import { createMemberWiring, type MemberWiringHub } from "./memberwiring.ts";
import { gateTeam } from "./teamtrust.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { MemberStore, SeedCatalogRole } from "./memberstore.ts";
import type { TeamRecord } from "../shared/members.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const uid = (): number => process.getuid?.() ?? 0;
const dir700 = (p: string): string => { mkdirSync(p, { recursive: true, mode: 0o700 }); chmodSync(p, 0o700); return p; };
const file = (p: string, text: string, mode: number): string => { writeFileSync(p, text, { mode }); chmodSync(p, mode); return p; };
const wait = async (cond: () => boolean, ms = 1000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timeout waiting for condition"); await new Promise((r) => setTimeout(r, 5)); }
};

const catalogue: SeedCatalogRole[] = [
  { key: "backend", persona: "backend-developer", thinking: "high", access: "write", model: "a/b", lane: "build", tab: "build", available: true },
];

function fixture(o: { withState?: boolean; rename?: Record<string, string>; createdSession?: boolean } = {}) {
  const root = realpathSync(tmpDir("mw-"));
  roots.push(root);
  const proj = dir700(join(root, "proj"));
  const coord = dir700(join(proj, ".herdr-team"));
  dir700(join(coord, "briefs"));
  const setup = dir700(join(root, "setup"));
  file(join(setup, "herdr-team-full.sh"), "#!/bin/bash\n", 0o755);
  dir700(join(setup, "lib"));
  file(join(setup, "lib", "herdr-team-lib.sh"), "#\n", 0o644);
  dir700(join(setup, "templates"));
  file(join(setup, "templates", "team.md"), "#\n", 0o600);
  const home = dir700(join(root, "home"));
  for (const d of [".pi", ".pi/agent", ".pi/agent/agents", ".pi/agent/sessions"]) dir700(join(home, d));
  file(join(home, ".pi", "agent", "agents", "backend-developer.md"), "persona\n", 0o600);
  const teamsDir = join(root, "teams");
  type FixtureRole = { pane: string; terminal: string; model?: string; started?: number };
  type FixtureState = {
    session: string; dir: string; prefix: string; lead_pane: string; lead_terminal: string;
    variant: string; rename: Record<string, string>; created_session: boolean; roles: Record<string, FixtureRole>;
  };
  let state: FixtureState = {
    session: "shop", dir: proj, prefix: "shop", lead_pane: "w1:p1", lead_terminal: "term_lead",
    variant: "full", rename: o.rename ?? {}, created_session: o.createdSession ?? false,
    roles: { server: { pane: "w1:p2", terminal: "term_web", model: "a/b", started: 1000 } },
  };
  const writeState = (next: FixtureState): void => { state = next; file(join(coord, "state.json"), JSON.stringify(state), 0o600); };
  if (o.withState !== false) file(join(coord, "state.json"), JSON.stringify(state), 0o600);
  const sessionsRoot = dir700(join(home, ".pi", "agent", "sessions"));
  const leadFile = file(join(sessionsRoot, "lead.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.lead" })}\n`, 0o600);
  const webFile = file(join(sessionsRoot, "web.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.server" })}\n`, 0o600);
  const paths = new Map<string, string>([["w1:p1", leadFile], ["w1:p2", webFile]]);
  const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
    paneId, tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName, status: "idle",
    gen: paneGen(terminal), cwd: proj, title: paneId,
  });
  const tree = (): SessionTree => ({
    name: "shop", instance: "abcdef12-123-1", workspaces: [],
    panes: { "w1:p1": pane("w1:p1", "lead", "term_lead"), "w1:p2": pane("w1:p2", "server", "term_web") },
  });
  let current = tree();
  let instance = "abcdef12-123-1";
  let sessions: SessionSummary[] = [{ name: "shop", state: "running", directory: "/d", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }];
  const listCbs: Array<(s: SessionSummary[]) => void> = [];
  const treeCbs = new Map<string, Array<(t: SessionTree | { disconnected: true }) => void>>();
  const hub: MemberWiringHub = {
    sessions: () => sessions,
    tree: () => current,
    instanceOf: () => instance,
    agentSessionPath: (_n, p) => paths.get(p),
    refresh: () => {},
    onList: (fn) => { listCbs.push(fn); return () => { const i = listCbs.indexOf(fn); if (i >= 0) listCbs.splice(i, 1); }; },
    onTree: (name, fn) => {
      const arr = treeCbs.get(name) ?? []; arr.push(fn); treeCbs.set(name, arr);
      return () => { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); };
    },
  };
  const store = createMemberStore({ dir: teamsDir, uid: uid() });
  const storeRead = (): TeamRecord | undefined => {
    const r = store.read("shop", proj);
    return r.ok ? r.record : undefined;
  };
  const lines: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const wiring = (o2: { adopt?: (o: { session: string; dir: string }) => Promise<{ code: number | null; timedOut?: boolean }>; noTeamSetup?: boolean; onChange?: (session: string) => void; audit?: boolean } = {}) =>
    createMemberWiring({
      hub, store, teamsDir,
      cfg: { teamSetupDir: o2.noTeamSetup === true ? undefined : setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/herdr" },
      catalog: async () => catalogue,
      env: { HOME: home }, uid: uid(),
      ...(o2.onChange !== undefined ? { onChange: o2.onChange } : {}),
      ...(o2.audit === true ? { audit: { log: (event, fields) => lines.push({ event, fields }) } } : {}),
      runAdopt: o2.adopt ?? (async () => ({ code: 0 })),
    });
  return {
    root, proj, setup, coord, home, teamsDir, sessionsRoot, leadFile, webFile, paths, tree, pane, writeState, lines, wiring,
    get state() { return state; },
    setTree: (t: SessionTree) => { current = t; },
    emitTree: () => { for (const fn of treeCbs.get("shop") ?? []) fn(current); },
    setInstance: (v: string) => { instance = v; },
    treeSubs: () => (treeCbs.get("shop") ?? []).length,
    setSessions: (s: SessionSummary[]) => { sessions = s; },
    emitList: () => { for (const fn of listCbs) fn(sessions); },
    store, storeRead,
  };
}

test("[lc94-p4b] seed on session connect: prefix, rename, model, sessionFile and lead rules from the state/tree", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  const rec = f.storeRead()!;
  assert.equal(rec.session, "shop");
  assert.equal(rec.dir, f.proj);
  assert.equal(rec.prefix, "shop", "confirmed by the pi session names");
  assert.equal(rec.lead.rules, true, "A2: named lead pi gives rules even with created_session false");
  assert.equal(rec.lead.sessionFile, f.leadFile);
  assert.equal(rec.members.length, 1);
  const m = rec.members[0]!;
  assert.equal(m.key, "server");
  assert.deepEqual(m.prompt, { from: "persona", persona: "backend-developer" });
  assert.equal(m.model, "a/b");
  assert.equal(m.modelRecorded, true);
  assert.equal(m.sessionFile, f.webFile);
  assert.equal(m.pane, "w1:p2");
  stop();
});

test("[lc94-p4b] teamStarted seeds after a team start without waiting for a list event", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  w.teamStarted("shop");
  await wait(() => f.storeRead() !== undefined);
  assert.equal(f.storeRead()!.members[0]!.key, "server");
});

test("[lc94-p4b] B4/B21 refresh: pane/sessionFile change only while the match holds", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  const next = file(join(f.sessionsRoot, "web2.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.server" })}\n`, 0o600);
  f.paths.set("w1:p2", next);
  f.emitTree();
  await wait(() => f.storeRead()?.members[0]?.sessionFile === next);
  assert.equal(f.storeRead()!.members[0]!.sessionFile, next);
  // once the match no longer holds (terminal changed), refresh must not follow the pane
  const bad = f.tree();
  bad.panes["w1:p2"]!.gen = paneGen("other_term");
  f.setTree(bad);
  const third = file(join(f.sessionsRoot, "web3.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.server" })}\n`, 0o600);
  f.paths.set("w1:p2", third);
  f.emitTree();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.storeRead()!.members[0]!.sessionFile, next, "not while match holds");
  stop();
});

test("[lc94-r5fixb] R2/R3 adopt: run 1 adopts one of two and exits 0, second appears -> run 2", async () => {
  const f = fixture({ rename: { backend: "server" } });
  // two recorded roles, one pi in the tree per role; both gen mismatches initially.
  const st0 = f.state;
  f.writeState({ ...st0, roles: {
    server: { pane: "w1:p2", terminal: "term_old1", model: "a/b", started: 1000 },
    frontend: { pane: "w1:p3", terminal: "term_old2", model: "a/b", started: 1000 },
  } });
  const t = f.tree();
  t.panes["w1:p2"] = f.pane("w1:p2", "server", "term_new1");
  t.panes["w1:p3"] = f.pane("w1:p3", "frontend", "term_new2");
  f.paths.set("w1:p3", file(join(f.sessionsRoot, "front.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.frontend" })}\n`, 0o600));
  f.setTree(t);
  let calls = 0;
  const w = f.wiring({ adopt: async () => {
    calls += 1;
    const cur = f.state;
    if (calls === 1) {
      // adopt one of the two roles, then exit 0
      f.writeState({ ...cur, roles: { ...cur.roles, server: { ...cur.roles.server!, terminal: "term_new1" } } });
    } else if (calls === 2) {
      f.writeState({ ...cur, roles: { ...cur.roles, frontend: { ...cur.roles.frontend!, terminal: "term_new2" } } });
    }
    return { code: 0, timedOut: false };
  } });
  const stop = w.start();
  await wait(() => calls === 1 && f.storeRead() !== undefined);
  // the second mismatch set is a new set; the wiring waits for the next event, not a loop
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 1, "one adopt per tick, no loop");
  assert.equal((f.storeRead() as any)?.members?.find((m: any) => m.key === "frontend"), undefined, "second role not yet adopted");
  f.emitTree();
  await wait(() => calls === 2);
  await wait(() => f.storeRead()?.members?.some((m) => m.key === "frontend") === true);
  assert.equal(calls, 2, "second agent appears -> run 2");
  stop();
});

test("[lc94-r5fixb] R2/R3 adopt: same inode, new terminals -> run; nothing mismatched -> 0 runs; cap 3, 75 no count", async () => {
  const f = fixture({ rename: { backend: "server" } });
  // default state terminal term_web and tree gen paneGen(term_web) match -> nothing mismatched
  let calls = 0;
  const w0 = f.wiring({ adopt: async () => { calls += 1; return { code: 0 }; } });
  const stop0 = w0.start();
  await wait(() => f.storeRead() !== undefined);
  assert.equal(calls, 0, "nothing mismatched -> 0 runs");
  stop0();

  const g = fixture({ rename: { backend: "server" } });
  const tg0 = g.tree();
  tg0.panes["w1:p2"] = g.pane("w1:p2", "server", "term_new1");
  g.setTree(tg0);
  let gcalls = 0;
  const gw = g.wiring({ adopt: async () => {
    gcalls += 1;
    const cur = g.state;
    g.writeState({ ...cur, roles: { server: { ...cur.roles.server!, terminal: "term_new1" } } });
    return { code: 0, timedOut: false };
  } });
  const gstop = gw.start();
  await wait(() => gcalls === 1);
  assert.equal(gcalls, 1, "mismatch detected");
  // same instance/inode, new terminal -> the pane|gen set changes -> run again
  const t2 = g.tree();
  t2.panes["w1:p2"] = g.pane("w1:p2", "server", "term_new2");
  g.setTree(t2);
  g.emitTree();
  await wait(() => gcalls === 2);
  assert.equal(gcalls, 2, "same inode, new terminal runs again");
  gstop();

  const h = fixture({ rename: { backend: "server" } });
  const t3 = h.tree();
  t3.panes["w1:p2"] = h.pane("w1:p2", "server", "term_new");
  h.setTree(t3);
  let hcalls = 0;
  const hw = h.wiring({ adopt: async () => { hcalls += 1; return { code: 0 }; } });
  const hstop = hw.start();
  await wait(() => hcalls === 1);
  assert.equal(hcalls, 1);
  for (let i = 0; i < 4; i++) { h.emitTree(); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(hcalls, 3, "exit 0 counts as a try while the mismatch stays; capped at 3");
  hstop();

  const b = fixture({ rename: { backend: "server" } });
  const tb = b.tree();
  tb.panes["w1:p2"] = b.pane("w1:p2", "server", "term_new");
  b.setTree(tb);
  let bcalls = 0;
  const bw = b.wiring({ adopt: async () => { bcalls += 1; return bcalls === 1 ? { code: 75, timedOut: false } : { code: 0, timedOut: false }; } });
  const bstop = bw.start();
  await wait(() => bcalls === 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bcalls, 1, "75 no loop");
  b.emitTree();
  await wait(() => bcalls === 2);
  assert.equal(bcalls, 2, "75 does not count as a try");
  bstop();
});

test("[lc94-r5fixb] R1 piNameOf reads the first 64 KiB when tail has no session_info", async () => {
  const f = fixture({ rename: { backend: "server" } });
  f.writeState({ ...f.state, prefix: "shop" });
  const text = `${JSON.stringify({ type: "session_info", name: "shop.lead" })}\n${"x".repeat(140 * 1024)}\n`;
  file(f.leadFile, text, 0o600);
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  const rec = f.storeRead()!;
  assert.equal(rec.lead.rules, true);
  assert.equal(rec.prefix, "shop");
  stop();
});

test("[lc94-r5fixb] R5 piNameOf only when record missing; a cwd without state.json is skipped before trust", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  stop();
  // replace lead file with one whose top has a different name; with a record present it must not be read (prefix stays)
  file(f.leadFile, `${JSON.stringify({ type: "session_info", name: "other.lead" })}\n`, 0o600);
  const w2 = f.wiring();
  const stop2 = w2.start();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(f.storeRead()!.prefix, "shop", "record exists: piNameOf not used to change it");
  stop2();

  // a solo session with no state.json must not run the trust walk (no audit gate refused)
  const g = fixture({ withState: false });
  const gw = g.wiring({ audit: true });
  const gstop = gw.start();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(g.lines.length, 0, "no state -> skipped silently");
  gstop();
});

test("[lc94-r5fixb] R6 audit one line per session and changed reason", async () => {
  const f = fixture({ rename: { backend: "server" } });
  // gate refused: corrupt setup file
  chmodSync(join(f.setup, "herdr-team-full.sh"), 0o666);
  const w = f.wiring({ audit: true });
  const stop = w.start();
  await wait(() => f.lines.length >= 1);
  const first = f.lines.filter((l) => l.event === "member_wiring");
  assert.equal(first.length, 1);
  assert.equal(first[0]!.fields.session, "shop");
  assert.equal(first[0]!.fields.reason, "gate_refused");
  f.emitTree();
  f.emitTree();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.lines.filter((l) => l.event === "member_wiring").length, 1, "same reason on change only");
  stop();
  // adopt failure audited as adopt_failed
  chmodSync(join(f.setup, "herdr-team-full.sh"), 0o755);
  const g = fixture({ rename: { backend: "server" } });
  const tg = g.tree();
  tg.panes["w1:p2"] = g.pane("w1:p2", "server", "term_new");
  g.setTree(tg);
  const gw = g.wiring({ audit: true, adopt: async () => ({ code: 1, timedOut: false }) });
  const gstop = gw.start();
  await wait(() => g.lines.some((l) => l.event === "member_wiring" && l.fields.reason === "adopt_failed"));
  gstop();
});

test("[lc94-r5fixb] S-P2-2 session file lexically inside pi sessions root; outside/../non-jsonl ignored", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const outside = file(join(f.root, "outside.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.lead" })}\n`, 0o600);
  f.paths.set("w1:p1", outside);
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  assert.equal(f.storeRead()!.lead.sessionFile, undefined, "outside root not recorded");
  stop();
  const g = fixture({ rename: { backend: "server" } });
  const badDot = file(join(g.sessionsRoot, "..", "shop.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.lead" })}\n`, 0o600);
  g.paths.set("w1:p2", badDot);
  const gw = g.wiring();
  const gstop = gw.start();
  await wait(() => g.storeRead() !== undefined);
  assert.equal(g.storeRead()!.members[0]!.sessionFile, undefined, ".. rejected lexically");
  gstop();
});

test("[lc94-r5fixb] S-P2-3 a session file claimed by two panes goes to neither in refresh", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  const shared = file(join(f.sessionsRoot, "shared.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.server" })}\n`, 0o600);
  f.paths.set("w1:p1", shared);
  f.paths.set("w1:p2", shared);
  f.emitTree();
  await new Promise((r) => setTimeout(r, 40));
  const rec = f.storeRead()!;
  assert.notEqual(rec.lead.sessionFile, shared);
  assert.notEqual(rec.members[0]!.sessionFile, shared);
  stop();
});

test("[lc94-r5fixb] S-P2-5 right before seed/refresh: host running, same instance, fresh tree", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const tg = f.tree();
  tg.panes["w1:p2"] = f.pane("w1:p2", "server", "term_new");
  f.setTree(tg);
  let calls = 0;
  const w = f.wiring({ adopt: async () => { calls += 1; f.setSessions([{ name: "shop", state: "stopped", directory: "/d", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }]); return { code: 0, timedOut: false }; } });
  const stop = w.start();
  await wait(() => calls === 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.storeRead(), undefined, "stopped before seed -> no seed");
  stop();
  // instance changes before seed: gate's tree is stale -> no seed
  const g = fixture({ rename: { backend: "server" } });
  const gt = g.tree();
  gt.panes["w1:p2"] = g.pane("w1:p2", "server", "term_new");
  g.setTree(gt);
  let gcalls = 0;
  const gw = g.wiring({ adopt: async () => { gcalls += 1; g.setInstance("abcdef12-999-2"); return { code: 0 }; } });
  const gstop = gw.start();
  await wait(() => gcalls === 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.storeRead(), undefined, "instance changed -> no seed");
  gstop();
});

test("[lc94-r5fixb] S-P1-2 sessionCreating moves a stale teams/<name>/ aside before start", async () => {
  const f = fixture({ rename: { backend: "server" } });
  dir700(f.teamsDir);
  const old = dir700(join(f.teamsDir, "shop"));
  file(join(old, "record.json"), "old", 0o600);
  const w = f.wiring();
  (w as any).sessionCreating?.("shop");
  assert.equal(existsSync(join(f.teamsDir, "shop")), false, "stale dir moved aside");
  const names = readdirSync(f.teamsDir);
  assert.equal(names.length, 1);
  assert.ok(names[0]!.startsWith("shop.old-"), names[0]);
  assert.equal(readFileSync(join(f.teamsDir, names[0]!, "record.json"), "utf8"), "old");
});
test("[lc94-p4b] session delete removes teams/<session>/ only when it is a real private dir", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  stop();
  assert.ok(existsSync(join(f.teamsDir, "shop")));
  w.sessionDeleted("shop");
  assert.equal(existsSync(join(f.teamsDir, "shop")), false);
  const outside = dir700(join(f.root, "outside"));
  writeFileSync(join(outside, "keep.txt"), "keep\n");
  symlinkSync(outside, join(f.teamsDir, "linked"));
  w.sessionDeleted("linked");
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "keep\n", "a symlink is never followed");
});

test("[lc94-p4b] gate: host only, overlap on the realpath, state through readTeam, prompt owner+mode", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const base = {
    host: true, dir: f.setup, projectDir: f.proj, pathDirs: ["/usr/bin"], uid: uid(), home: f.home, session: "shop", teamsDir: f.teamsDir,
    catalog: [{ key: "backend", persona: "backend-developer" }], requireState: true,
  } as const;
  const badHost = await gateTeam({ ...base, host: false });
  assert.deepEqual(badHost, { ok: false, reason: "host" });
  const over = await gateTeam({ ...base, overlaps: () => true });
  assert.deepEqual(over, { ok: false, reason: "overlap" });
  let seen = "";
  const real = await gateTeam({ ...base, overlaps: (p) => { seen = p; return false; } });
  assert.equal(real.ok, true, JSON.stringify(real));
  assert.equal(seen, f.proj, "overlaps receives the project realpath");
  if (real.ok) assert.equal(real.real, f.proj);
  // state goes only through readTeam; a malformed state refuses
  file(join(f.coord, "state.json"), JSON.stringify({ ...f.state, variant: "bogus" }), 0o600);
  assert.deepEqual(await gateTeam(base), { ok: false, reason: "state" });
  file(join(f.coord, "state.json"), JSON.stringify(f.state), 0o600);
  // a record with own prompt text: the prompts dir and file must be real, own and 0o022-clean
  dir700(f.teamsDir);
  const sdir = dir700(join(f.teamsDir, "shop"));
  const prompts = dir700(join(sdir, "prompts"));
  const rec = {
    v: 1, session: "shop", dir: f.proj, prefix: "shop", rev: 1, order: ["server"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false },
    members: [{
      key: "server", name: "Server", avatar: "kit", role: "Backend", access: "write", model: "a/b", thinking: "high",
      prompt: { from: "own" }, promptRev: 1, pane: "w1:p2", state: "active", joinedAt: 1,
    }],
    former: [], history: [],
  };
  file(join(sdir, "record.json"), JSON.stringify(rec), 0o600);
  file(join(prompts, "server.md"), "text\n", 0o600);
  assert.equal((await gateTeam(base)).ok, true);
  chmodSync(prompts, 0o770);
  assert.deepEqual(await gateTeam(base), { ok: false, reason: "prompts" });
  chmodSync(prompts, 0o700);
  chmodSync(join(prompts, "server.md"), 0o660);
  assert.deepEqual(await gateTeam(base), { ok: false, reason: "prompts" });
  chmodSync(join(prompts, "server.md"), 0o600);
  assert.equal((await gateTeam(base)).ok, true);
  // a corrupt record refuses
  file(join(sdir, "record.json"), "{", 0o600);
  assert.deepEqual(await gateTeam(base), { ok: false, reason: "record" });
});

test("[lc94-p5a] wiring pushes members.state on seed and refresh writes, not on unchanged events", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const seen: string[] = [];
  const w = f.wiring({ onChange: (s) => seen.push(s) });
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  assert.deepEqual(seen, ["shop"], "one push when the record is seeded");
  f.emitTree();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 1, "unchanged tree writes nothing, no push");
  const next = file(join(f.sessionsRoot, "web2.jsonl"), `${JSON.stringify({ type: "session_info", name: "shop.server" })}\n`, 0o600);
  f.paths.set("w1:p2", next);
  f.emitTree();
  await wait(() => seen.length === 2);
  assert.equal(seen[1], "shop", "one push when a refresh writes");
  stop();
});

test("[lc94-p5b E] lead adopt signature includes whether its session file is known, so tries reset when it appears", async () => {
  const f = fixture({ rename: { backend: "server" } });
  f.writeState({ ...f.state, lead_terminal: "term_old_lead" });
  f.paths.delete("w1:p1"); // wait for the file
  let calls = 0;
  const w = f.wiring({ adopt: async () => { calls += 1; return { code: 0, timedOut: false }; } });
  const stop = w.start();
  await wait(() => calls === 1);
  for (let i = 0; i < 4; i++) { f.emitTree(); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(calls, 3, "three tries while the file is unknown");
  f.paths.set("w1:p1", f.leadFile);
  f.emitTree();
  await wait(() => calls === 4);
  assert.equal(calls, 4, "learning the file changes the signature and resets the tries");
  stop();
});

test("[af2] session delete lets go of the tree subscription", async () => {
  const f = fixture({ rename: { backend: "server" } });
  const w = f.wiring();
  const stop = w.start();
  await wait(() => f.storeRead() !== undefined);
  assert.equal(f.treeSubs(), 1);
  w.sessionDeleted("shop");
  assert.equal(f.treeSubs(), 0);
  stop();
});
