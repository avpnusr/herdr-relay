// [lc94-p5a] member.add / members.state: fake script, fake hub, temp dirs, injected clock; no herdr.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { createMemberStore, type SeedCatalogRole } from "./memberstore.ts";
import { createMemberOps, type MemberOpsHub } from "./memberops.ts";
import { paneGen } from "./hub.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import type { PaneNode, SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { RunOpts, RunResult } from "./teamrun.ts";
import type { ModelList } from "../shared/models.ts";
import type { Audit } from "./audit.ts";
import { appendQueue, ensureQueueDir } from "./queuefile.ts";
import { foldQueue, openEntries, parseQueueLine, type QueueEvent } from "../shared/queue.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const uid = (): number => process.getuid?.() ?? 0;
const dir700 = (p: string): string => { mkdirSync(p, { recursive: true, mode: 0o700 }); chmodSync(p, 0o700); return p; };
const file = (p: string, text: string, mode: number): string => { writeFileSync(p, text, { mode }); chmodSync(p, mode); return p; };
const wait = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timeout waiting for condition"); await new Promise((r) => setTimeout(r, 5)); }
};

const CATALOG: SeedCatalogRole[] = [
  { key: "backend", persona: "backend-developer", thinking: "high", access: "write", model: "anthropic/m", lane: "build", tab: "build", available: true },
  { key: "frontend", persona: "frontend-developer", thinking: "high", access: "write", model: "anthropic/m", lane: "build", tab: "build", available: true },
  { key: "architect", persona: "architect", thinking: "high", access: "read", model: "anthropic/m", lane: "design", tab: "design", available: true },
];
const FORM = { name: "Pixel", avatar: "ada" as const, role: "Frontend developer", model: "anthropic/m", text: "Build the screens.", template: "frontend", access: "write" as const, thinking: "medium" as const };
const OP = "0123456789abcdef";

const MODEL_LIST: ModelList = {
  providers: [{ p: "anthropic", name: "Anthropic", n: 1 }],
  models: [{ p: "anthropic", id: "m", name: "M" }],
};

const backendMember = (): Member => ({
  key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", access: "write", model: "anthropic/m",
  thinking: "high", prompt: { from: "persona", persona: "backend-developer" }, promptRev: 0,
  pane: "w1:p2", tab: "w1:t2", state: "active", joinedAt: 1000,
});

function fixture(o: { withRecord?: boolean; withState?: boolean; withPis?: number; leadName?: string } = {}) {
  const root = realpathSync(tmpDir("mops-"));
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
  for (const d of [".pi", ".pi/agent", ".pi/agent/agents", ".local", ".local/share", ".local/share/herdr-webui"]) dir700(join(home, d));
  for (const p of ["backend-developer", "frontend-developer", "architect"]) file(join(home, ".pi", "agent", "agents", `${p}.md`), "persona\n", 0o600);
  const teamsDir = join(home, ".local", "share", "herdr-webui", "teams");
  const clock = { t: 100_000 };
  const store = createMemberStore({ dir: teamsDir, uid: uid(), now: () => clock.t });
  const state = {
    session: "shop", dir: proj, prefix: "shop", lead_pane: "w1:p1", lead_terminal: "term_lead",
    variant: "full", rename: {}, created_session: false,
    roles: { backend: { pane: "w1:p2", terminal: "term_b", model: "anthropic/m", started: 1000 } },
  };
  if (o.withState !== false) file(join(coord, "state.json"), JSON.stringify(state), 0o600);
  if (o.withRecord !== false) {
    const rec = parseRecord({
      v: 1, session: "shop", dir: proj, prefix: "shop", rev: 0, order: ["backend"], sort: "manual",
      lead: { name: o.leadName ?? "Milo", avatar: "milo", pane: "w1:p1", rules: false },
      members: [backendMember()], former: [], history: [],
    })!;
    const w = store.write(rec);
    assert.ok(w.ok, "fixture record written");
  }
  const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
    paneId, tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName, status: "idle",
    gen: paneGen(terminal), cwd: proj, title: paneId,
  });
  const piCount = o.withPis ?? 2;
  const panes: Record<string, PaneNode> = { "w1:p1": pane("w1:p1", o.leadName ? "lead" : "lead", "term_lead"), "w1:p2": pane("w1:p2", "backend", "term_b") };
  if (piCount >= 1) panes["w1:p9"] = pane("w1:p9", "other", "term_o");
  if (piCount >= 2) panes["w1:p8"] = pane("w1:p8", "other2", "term_o2");
  let tree: SessionTree | undefined = {
    name: "shop", instance: "abcdef12-123-1", workspaces: [], panes,
  };
  let sessions: SessionSummary[] = [{ name: "shop", state: "running", directory: proj, counts: { idle: 2, working: 0, blocked: 0, done: 0, unknown: 0 } }];
  const treeCbs = new Map<string, Array<(t: SessionTree | { disconnected: true }) => void>>();
  const listCbs: Array<(list: SessionSummary[]) => void> = [];
  const promptCalls: Array<{ session: string; pane: string; instance: string; gen: string; text: string; requireEmpty?: boolean }> = [];
  const modelSetCalls: unknown[] = [];
  const otherResult = undefined as Partial<RunResult> | undefined;
  const hub: MemberOpsHub = {
    sessions: () => sessions,
    tree: () => tree,
    agentSessionPath: (_n, p) => fake.sessionFiles[p],
    onList: (fn) => { listCbs.push(fn); return () => { const i = listCbs.indexOf(fn); if (i >= 0) listCbs.splice(i, 1); }; },
    onTree: (n, fn) => { const a = treeCbs.get(n) ?? []; a.push(fn); treeCbs.set(n, a); return () => { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }; },
    prompt: async (name, pane, instance, gen, text, opts) => {
      promptCalls.push({ session: name, pane, instance, gen, text, ...(opts?.requireEmpty !== undefined ? { requireEmpty: opts.requireEmpty } : {}) });
      if (fake.promptErr !== undefined) throw new Error(fake.promptErr);
    },
  };
  const runs: RunOpts[] = [];
  const fake = {
    root, proj, setup, home, teamsDir, store, clock, hub, runs,
    abortedRuns: [] as string[],
    abortResolve: undefined as (() => void) | undefined,
    setTree: (t: SessionTree | undefined) => { tree = t; },
    getTree: () => tree,
    setSessions: (s: SessionSummary[]) => { sessions = s; },
    addPane: (p: PaneNode) => { if (tree) tree.panes[p.paneId] = p; },
    member: undefined as { key: string; promptRev: number; rosterRev: number; applied: boolean } | undefined,
    linkFor: undefined as ((target: { session: string; pane: string; instance: string; gen: string }) => { key: string; promptRev: number; rosterRev: number; applied: boolean } | undefined) | undefined,
    linkCalls: [] as Array<{ session: string; pane: string; instance: string; gen: string }>,
    linkFail: false,
    linkHold: undefined as Promise<void> | undefined,
    treeSubCount: (name = "shop") => treeCbs.get(name)?.length ?? 0,
    emitDisconnected: () => { for (const fn of [...(treeCbs.get("shop") ?? [])]) fn({ disconnected: true }); },
    emitList: () => { for (const fn of [...listCbs]) fn([...sessions]); },
    addResult: undefined as Partial<RunResult> | undefined,
    removeResult: undefined as Partial<RunResult> | undefined,
    holdAdd: undefined as Promise<void> | undefined,
    holdRemove: undefined as Promise<void> | undefined,
    queueDir: join(home, ".local", "share", "herdr-webui", "queue"),
    sessionFiles: {} as Record<string, string | undefined>,
    agentUp: false, // [lc94-r6fix] the agent appears only once member-add has run, as in real life
    onRun: undefined as ((o: RunOpts) => void) | undefined,
    onSleep: undefined as (() => void) | undefined,
    emitTree: () => { for (const fn of [...(treeCbs.get("shop") ?? [])]) fn(tree!); },
    lifecycleFree: true,
    waitIdleHook: undefined as (() => Promise<boolean>) | undefined,
    mutexCalls: [] as string[],
    promptCalls,
    promptErr: undefined as string | undefined,
    liveModel: { provider: "anthropic", model: "m" },
    modelSetCalls,
    otherResult,
    modelsOk: true,
    modelAt: 100_000,
    catalog: CATALOG as readonly SeedCatalogRole[] | null,
    catalogHook: undefined as (() => Promise<readonly SeedCatalogRole[] | null>) | undefined,
    templateState: {
      t: "templates.state" as const,
      builtins: [{ id: "frontend", base: "frontend", role: "Frontend developer", name: "Ada", avatar: "ada" as const, description: "Builds the interface", access: "write" as const, model: "anthropic/m", thinking: "medium" as const }],
      personal: [] as Array<{ id: string; rev: number; name: string; avatar: "ada"; role: string; text: string; model: string; thinking: "high"; access: "write" | "read"; description?: string }>,
    },
    auditLines: [] as Array<{ event: string; fields: Record<string, string | number> }>,
    progress: [] as Array<{ op: string; step: string; key: string }>,
    run: (opts: RunOpts) => {
      runs.push(opts);
      const isAdd = opts.args[0] === "member-add";
      if (isAdd && fake.agentUp) fake.addPane(pane("w1:p7", opts.args[1]!, "term_f"));
      fake.onRun?.(opts);
      const base: RunResult = isAdd
        ? { code: 0, signal: null, timedOut: false, aborted: false, stdout: '{"pane":"w1:p7","tab":"w1:t7"}\n', truncated: false, ...fake.addResult }
        : { code: 0, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false, ...fake.removeResult, ...fake.otherResult };
      const hold = isAdd ? fake.holdAdd : opts.args[0] === "member-remove" ? fake.holdRemove : undefined;
      const res = hold !== undefined
        ? new Promise<RunResult>((resolve) => {
            hold.then(() => resolve(base));
            fake.abortResolve = () => resolve({ ...base, aborted: true });
          })
        : Promise.resolve(base);
      return { result: res, abort: async () => { fake.abortedRuns.push(opts.args[0] ?? ""); fake.abortResolve?.(); fake.abortResolve = undefined; } };
    },
  };
  const ops = createMemberOps({
    hub: fake.hub, store, teamsDir, cfg: { teamSetupDir: setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 },
    catalog: async () => (fake.catalogHook !== undefined ? await fake.catalogHook() : fake.catalog),
    models: { get: async () => fake.modelsOk ? { state: "ok" as const, at: fake.modelAt, list: MODEL_LIST } : { state: "failed" as const, at: fake.modelAt } },
    modelLink: {
      get: async (_fp: string, t: { session: string; pane: string; instance: string; gen: string }) => {
        fake.linkCalls.push(t);
        if (fake.linkHold !== undefined) await fake.linkHold;
        const lm = fake.linkFor !== undefined ? fake.linkFor(t) : fake.member;
        if (fake.linkFail) return { ok: false as const, code: "failed" as const };
        return { ok: true as const, state: { link: "a".repeat(32), session: null, current: fake.liveModel, thinking: "high" as const, busy: false, tokens: null, list: MODEL_LIST, ...(lm !== undefined ? { member: lm } : {}) } };
      },
      set: async (input: unknown) => { fake.modelSetCalls.push(input); },
    },
    lifecycle: { waitIdle: async () => fake.waitIdleHook !== undefined ? await fake.waitIdleHook() : fake.lifecycleFree, withMutex: async <T>(name: string, fn: () => Promise<T>): Promise<T> => { if (!fake.lifecycleFree) throw new Error("busy"); fake.mutexCalls.push(name); return await fn(); } },
    templates: { state: async () => fake.templateState },
    audit: { log: (event: string, fields?: Record<string, string | number>) => { fake.auditLines.push({ event, fields: fields ?? {} }); } } as unknown as Audit,
    env: { PATH: "/usr/bin:/bin", HOME: home },
    home, uid: uid(), now: () => clock.t, sleep: async () => { fake.onSleep?.(); }, confirmMs: 5, pollMs: 1,
    queueDir: fake.queueDir, run: fake.run,
  });
  return { fake, ops, store };
}

const addInput = (fake: ReturnType<typeof fixture>["fake"], over: Partial<Parameters<ReturnType<typeof fixture>["ops"]["add"]>[0]> = {}) => ({
  session: "shop", instance: "abcdef12-123-1", op: OP, form: { ...FORM }, fp: "fp",
  onProgress: (p: { op: string; step: string; key: string }) => fake.progress.push(p),
  ...over,
});

test("[lc94-p5a] add: check/start/confirm progress, record then prompt before the script, confirmed active, push and audit", async () => {
  const { fake, ops, store } = fixture();
  fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  // script returns w1:p7; the hub shows the agent in that pane with the member key once member-add ran
  fake.agentUp = true;
  const pushes: Array<{ rev: number; state: string; prefix?: string }> = [];
  const unsub = ops.subscribe("shop", (s) => pushes.push({ rev: s.rev, state: s.members.find((m) => m.key === "frontend2")?.state ?? "none", ...(s.prefix !== undefined ? { prefix: s.prefix } : {}) }));
  await wait(() => pushes.length >= 1);
  const res = await ops.add(addInput(fake));
  assert.deepEqual(res, { op: OP, ok: true, key: "frontend2", confirmed: true });
  assert.deepEqual(fake.progress.map((p) => p.step), ["check", "start", "confirm"]);
  assert.equal(fake.progress.every((p) => p.op === OP && p.key === "frontend2"), true);
  assert.equal(fake.runs.length, 1);
  const a = fake.runs[0]!;
  assert.deepEqual(a.args, ["member-add", "frontend2", "--session", "shop", "--dir", fake.proj, "--prefix", "shop"]);
  assert.doesNotMatch(JSON.stringify(a.args), /Build the screens|Pixel/);
  assert.doesNotMatch(JSON.stringify(fake.auditLines), /Build the screens|Pixel|Frontend developer/);
  assert.equal(fake.auditLines.some((l) => l.event === "member_add" && l.fields.session === "shop" && l.fields.key === "frontend2" && l.fields.result === "ok"), true);
  const rec = store.read("shop");
  assert.ok(rec.ok);
  assert.equal(rec.record.rev, 4, "base rev 1 + joining + pane + active");
  const m = rec.record.members.find((x) => x.key === "frontend2")!;
  assert.equal(m.state, "active");
  assert.equal(m.name, "Pixel");
  assert.equal(m.pane, "w1:p7");
  assert.equal(m.tab, "w1:t7");
  assert.equal(m.access, "write");
  assert.equal(m.thinking, "medium");
  assert.deepEqual(m.prompt, { from: "own" });
  assert.equal(m.promptRev, 1);
  assert.equal(store.readText("shop", "frontend2").ok, true);
  assert.equal((store.readText("shop", "frontend2") as any).text, FORM.text);
  assert.deepEqual(rec.record.history.at(-1)?.kind, "joined");
  assert.deepEqual(rec.record.history.at(-1)?.key, "frontend2");
  await wait(() => pushes.length >= 3);
  assert.equal(pushes[0]!.prefix, "shop");
  assert.equal(pushes.at(-1)!.state, "active");
  const st = await ops.getState("shop");
  assert.equal(st.prefix, "shop");
  assert.deepEqual(st.lead, { name: "Milo", avatar: "milo" });
  unsub();
});

test("[lc94-p5a] add: same op replays without a second worker; same op other form = changed; one op at a time busy", async () => {
  const { fake, ops } = fixture();
  fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  fake.agentUp = true;
  const r1 = await ops.add(addInput(fake));
  const r2 = await ops.add(addInput(fake));
  assert.deepEqual(r2, r1);
  assert.equal(fake.runs.length, 1, "same op id never runs the script twice");
  const r3 = await ops.add(addInput(fake, { form: { ...FORM, name: "Other" } }));
  assert.deepEqual(r3, { op: OP, ok: false, code: "changed" });
  assert.equal(fake.runs.length, 1);

  // hold a second op at confirm; a third different op is refused busy at once
  fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  // a second add with the same template gets the next free key: frontend3
  fake.addResult = { stdout: '{"pane":"w1:p7","tab":"w1:t7"}\n' };
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  fake.holdAdd = gate;
  const p = ops.add(addInput(fake, { op: "1111111111111111", form: { ...FORM, name: "Second" } }));
  await wait(() => fake.runs.length === 2);
  const busy = await ops.add(addInput(fake, { op: "2222222222222222", form: { ...FORM, name: "Third" } }));
  assert.equal(busy.ok, false);
  assert.equal(busy.code, "busy");
  fake.member = { key: "frontend3", promptRev: 1, rosterRev: 4, applied: true };
  release();
  const done = await p;
  assert.equal(done.ok, true, `held op finished: ${JSON.stringify(done)}`);
});

test("[lc94-p5a] add: script failure removes entry and prompt with start_failed; no-agent removes via member-remove and not_confirmed", async () => {
  const { fake, ops, store } = fixture();
  fake.addResult = { code: 1 };
  const fail = await ops.add(addInput(fake));
  assert.deepEqual(fail, { op: OP, ok: false, key: "frontend2", code: "start_failed" });
  const rec = store.read("shop");
  assert.ok(rec.ok);
  assert.equal(rec.record.members.some((m) => m.key === "frontend2"), false, "entry removed");
  assert.equal(rec.record.order.includes("frontend2"), false);
  assert.deepEqual(store.readText("shop", "frontend2"), { ok: false, code: "missing" }, "prompt file removed");
  assert.equal(fake.runs.some((r) => r.args[0] === "member-remove" && r.args[1] === "frontend2"), true, "F1: member-remove proves nothing is left");

  // no agent appeared in the returned pane
  fake.addResult = undefined;
  fake.member = undefined;
  const noAgent = await ops.add(addInput(fake, { op: "3333333333333333", form: { ...FORM, name: "Second" } }));
  assert.deepEqual(noAgent, { op: "3333333333333333", ok: false, key: "frontend2", code: "not_confirmed" });
  assert.equal(fake.runs.some((r) => r.args[0] === "member-remove" && r.args[1] === "frontend2"), true, "member-remove after no agent");
  const rec2 = store.read("shop");
  assert.ok(rec2.ok);
  assert.equal(rec2.record.members.some((m) => m.key === "frontend2"), false);
  assert.deepEqual(store.readText("shop", "frontend2"), { ok: false, code: "missing" });

  // agent up but extension silent: stays active, ok true confirmed false
  fake.agentUp = true;
  const silent = await ops.add(addInput(fake, { op: "4444444444444444", form: { ...FORM, name: "Second" } }));
  assert.deepEqual(silent, { op: "4444444444444444", ok: true, key: "frontend2", confirmed: false });
  const rec3 = store.read("shop");
  assert.ok(rec3.ok);
  assert.equal(rec3.record.members.find((m) => m.key === "frontend2")?.state, "active");
});

test("[lc94-p5a] add: init creates the record around the single lead pi and passes --init --lead-pane", async () => {
  const { fake, ops, store } = fixture({ withRecord: false, withState: false, withPis: 0 });
  // only the lead pi
  fake.setTree({ name: "shop", instance: "abcdef12-123-1", workspaces: [], panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName: "lead", status: "idle", gen: paneGen("term_lead"), cwd: fake.proj, title: "w1:p1" } } });
  fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  const origRun = fake.run;
  const opsInit = createMemberOps({
    hub: fake.hub, store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 },
    catalog: async () => fake.catalog,
    models: { get: async () => ({ state: "ok" as const, at: fake.modelAt, list: MODEL_LIST }) },
    modelLink: { get: async () => ({ ok: true as const, state: { link: "a".repeat(32), session: null, current: { provider: "anthropic", model: "m" }, thinking: "high" as const, busy: false, tokens: null, list: MODEL_LIST, member: fake.member } }) },
    lifecycle: { waitIdle: async () => true },
    templates: { state: async () => fake.templateState },
    audit: { log: () => {} } as unknown as Audit,
    env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, sleep: async () => {}, confirmMs: 5, pollMs: 1,
    run: (o) => {
      if (o.args[0] === "member-add") {
        fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: o.args[1]!, status: "idle", gen: paneGen("term_f"), cwd: fake.proj, title: "w1:p7" });
      }
      return origRun(o);
    },
  });
  const res = await opsInit.add(addInput(fake));
  assert.deepEqual(res, { op: OP, ok: true, key: "frontend2", confirmed: true });
  const run = fake.runs[0]!;
  assert.equal(run.args.includes("--init"), true);
  assert.equal(run.args[run.args.indexOf("--lead-pane") + 1], "w1:p1");
  const rec = store.read("shop", fake.proj);
  assert.ok(rec.ok);
  assert.equal(rec.record.lead.pane, "w1:p1");
  assert.equal(rec.record.lead.name, "Milo");
  assert.equal(rec.record.members.length, 1);
  assert.equal(rec.record.members[0]!.state, "active");
});

test("[lc94-p5a] refusals before anything runs: off, container, no_lead, many_leads, lifecycle busy, cap, model, name, text, corrupt", async () => {
  // off: no teamSetupDir
  {
    const { fake } = fixture();
    const ops = createMemberOps({ hub: fake.hub, store: fake.store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: undefined, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 }, catalog: async () => fake.catalog, models: { get: async () => ({ state: "ok", at: fake.modelAt, list: MODEL_LIST }) }, templates: { state: async () => fake.templateState }, audit: { log: () => {} } as unknown as Audit, env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, run: fake.run });
    const r = await ops.add(addInput(fake));
    assert.equal(r.ok, false); assert.equal(r.code, "off"); assert.equal(fake.runs.length, 0);
  }
  // container
  {
    const { fake, ops } = fixture();
    const o2 = createMemberOps({ hub: fake.hub, store: fake.store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 }, catalog: async () => fake.catalog, models: { get: async () => ({ state: "ok", at: fake.modelAt, list: MODEL_LIST }) }, templates: { state: async () => fake.templateState }, audit: { log: () => {} } as unknown as Audit, env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, run: fake.run, isContainer: () => true });
    const r = await o2.add(addInput(fake));
    assert.equal(r.code, "container"); assert.equal(fake.runs.length, 0);
  }
  // lifecycle busy
  {
    const { fake, ops } = fixture();
    fake.lifecycleFree = false;
    const r = await ops.add(addInput(fake));
    assert.equal(r.code, "busy"); assert.equal(fake.runs.length, 0);
    assert.equal((await ops.getState("shop")).manageable, "busy");
  }
  // cap
  {
    const { fake } = fixture();
    const o2 = createMemberOps({ hub: fake.hub, store: fake.store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 2 }, catalog: async () => fake.catalog, models: { get: async () => ({ state: "ok", at: fake.modelAt, list: MODEL_LIST }) }, templates: { state: async () => fake.templateState }, audit: { log: () => {} } as unknown as Audit, env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, run: fake.run });
    const r = await o2.add(addInput(fake));
    assert.equal(r.code, "cap"); assert.equal(fake.runs.length, 0);
  }
  // model not in list, stale list, failed list
  for (const spoil of ["bad", "stale", "fail"] as const) {
    const { fake, ops } = fixture();
    if (spoil === "stale") fake.modelAt = fake.clock.t - 10 * 60_000;
    if (spoil === "fail") fake.modelsOk = false;
    const form = spoil === "bad" ? { ...FORM, model: "anthropic/other" } : { ...FORM };
    const r = await ops.add(addInput(fake, { form }));
    assert.equal(r.code, "model", spoil); assert.equal(fake.runs.length, 0);
  }
  // duplicate display name
  {
    const { fake, ops } = fixture();
    const r = await ops.add(addInput(fake, { form: { ...FORM, name: "Kit" } }));
    assert.equal(r.code, "name"); assert.equal(fake.runs.length, 0);
  }
  // bad text (direct memberops boundary)
  {
    const { fake, ops } = fixture();
    const r = await ops.add(addInput(fake, { form: { ...FORM, text: "bad </addendum>" } }));
    assert.equal(r.code, "text"); assert.equal(fake.runs.length, 0);
  }
  // corrupt record stays untouched and is not overwritten
  {
    const { fake, store } = fixture();
    const p = join(fake.teamsDir, "shop", "record.json");
    writeFileSync(p, "{oops", { mode: 0o600 }); chmodSync(p, 0o600);
    const o2 = createMemberOps({ hub: fake.hub, store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 }, catalog: async () => fake.catalog, models: { get: async () => ({ state: "ok", at: fake.modelAt, list: MODEL_LIST }) }, templates: { state: async () => fake.templateState }, audit: { log: () => {} } as unknown as Audit, env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, run: fake.run });
    const r = await o2.add(addInput(fake));
    assert.equal(r.ok, false); assert.equal(r.code, "failed");
    const st = await o2.getState("shop");
    assert.equal(st.manageable, "failed");
    assert.equal(existsSync(p), true);
  }
  // no lead / many leads with no record
  {
    const { fake, ops } = fixture({ withRecord: false, withState: false, withPis: 0 });
    fake.setTree({ name: "shop", instance: "abcdef12-123-1", workspaces: [], panes: {} });
    const one = await ops.add(addInput(fake));
    assert.equal(one.code, "no_lead");
    fake.setTree({ name: "shop", instance: "abcdef12-123-1", workspaces: [], panes: {
      "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName: "x", status: "idle", cwd: fake.proj, title: "1" },
      "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName: "y", status: "idle", cwd: fake.proj, title: "2" },
    } });
    const many = await ops.add(addInput(fake, { op: "2222222222222222" }));
    assert.equal(many.code, "many_leads");
    assert.equal((await ops.getState("shop")).manageable, "many_leads");
  }
});

test("[lc94-p5a] rate: 30 membership operations per hour, 31st refused before writing", async () => {
  const { fake, ops, store } = fixture();
  fake.member = { key: "frontend", promptRev: 1, rosterRev: 2, applied: true };
  fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: "frontend", status: "idle", gen: paneGen("term_f"), cwd: fake.proj, title: "w1:p7" });
  // each op adds frontend then frontend2...: update tree agentName per op via form name -> key grows; simpler use same op? we need 30 distinct ops
  let curKey = "frontend";
  const origRun = fake.run;
  let addN = 0;
  // patch hub tree after each run returns pane with agentName matching the key the form suggests: use key from progress? easier: fake modelLink member updates before add? We can use form with distinct names and inspect record after each? Instead use fake.run to add pane with the key in args[1].
  const ops2 = createMemberOps({
    hub: fake.hub, store, teamsDir: fake.teamsDir, cfg: { teamSetupDir: fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 },
    catalog: async () => fake.catalog, models: { get: async () => ({ state: "ok", at: fake.modelAt, list: MODEL_LIST }) },
    modelLink: { get: async (_fp, t) => ({ ok: true as const, state: { link: "a".repeat(32), session: null, current: { provider: "anthropic", model: "m" }, thinking: "high" as const, busy: false, tokens: null, list: MODEL_LIST, member: { key: curKey, promptRev: 1, rosterRev: 9, applied: true } }, pending: undefined }) },
    lifecycle: { waitIdle: async () => true }, templates: { state: async () => fake.templateState }, audit: { log: () => {} } as unknown as Audit, env: { PATH: "/usr/bin:/bin", HOME: fake.home }, home: fake.home, uid: uid(), now: () => fake.clock.t, sleep: async () => {}, confirmMs: 1, pollMs: 1,
    run: (o) => {
      if (o.args[0] === "member-add") {
        addN++;
        curKey = o.args[1]!;
        fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: curKey, status: "idle", gen: paneGen("term_f"), cwd: fake.proj, title: "w1:p7" });
      }
      return origRun(o);
    },
  });
  for (let i = 0; i < 30; i++) {
    const op = i.toString(16).padStart(16, "0");
    const r = await ops2.add(addInput(fake, { op, form: { ...FORM, name: `P${i}`, role: "Frontend developer", template: undefined } }));
    assert.equal(r.ok, true, `op ${i}: ${JSON.stringify(r)}`);
    // keep the record below MEMBERS_MAX so all 30 ops reach the rate check
    const cur = store.read("shop");
    assert.ok(cur.ok);
    const base = parseRecord({ ...cur.record, rev: cur.record.rev, order: ["backend"], members: [backendMember()] });
    assert.ok(base);
    const w = store.write(base);
    assert.ok(w.ok);
    assert.ok(store.deleteText("shop", r.key!));
  }
  const before = fake.runs.length;
  const r31 = await ops2.add(addInput(fake, { op: "f".repeat(16), form: { ...FORM, name: "P31", template: undefined } }));
  assert.equal(r31.ok, false); assert.equal(r31.code, "rate");
  assert.equal(fake.runs.length, before, "refused op ran no script");
  fake.clock.t += 60 * 60_000 + 1;
  fake.modelAt = fake.clock.t;
  const r32 = await ops2.add(addInput(fake, { op: "e".repeat(16), form: { ...FORM, name: "P32", template: undefined } }));
  assert.equal(r32.ok, true, "after one hour a slot is free");
});

test("[lc94-p5a] state: manageable + lead/prefix; boot settles joining entries once", async () => {
  const { fake, ops, store } = fixture();
  const st = await ops.getState("shop");
  assert.equal(st.manageable, true);
  assert.equal(st.prefix, "shop");
  assert.deepEqual(st.lead, { name: "Milo", avatar: "milo" });
  assert.equal(st.members.length, 1);

  // add two joining members directly to the record: one alive in its pane, one dead
  const rec = store.read("shop");
  assert.ok(rec.ok);
  const joining = (key: string, pane: string): Member => ({
    key, name: key === "frontend" ? "Ada" : "Lou", avatar: "ada", role: "Frontend developer", access: "write", model: "anthropic/m",
    thinking: "high", prompt: { from: "own" }, promptRev: 1, pane, tab: "w1:t7", state: "joining", joinedAt: 1000,
  });
  for (const k of ["frontend", "frontend2"]) {
    const w = store.writeText("shop", k, `Role for ${k}`, { dir: fake.proj, rev: store.read("shop").ok ? (store.read("shop") as any).record.rev : 0 });
    assert.ok(w.ok);
  }
  const rnow = (store.read("shop") as any).record as TeamRecord;
  const w = store.write({ ...rnow, order: [...rnow.order, "frontend", "frontend2"], members: [...rnow.members, joining("frontend", "w1:p7"), joining("frontend2", "w1:p8")] });
  assert.ok(w.ok);
  fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: "frontend", status: "idle", gen: paneGen("term_f"), cwd: fake.proj, title: "w1:p7" });
  const pushes: number[] = [];
  const unsub = ops.subscribe("shop", (s) => pushes.push(s.rev));
  await wait(() => pushes.length >= 1);
  await ops.settleJoining();
  const after = store.read("shop");
  assert.ok(after.ok);
  assert.equal(after.record.members.find((m) => m.key === "frontend")?.state, "active", "alive stays and becomes active");
  assert.equal(after.record.members.some((m) => m.key === "frontend2"), false, "dead joining is dropped");
  assert.equal(after.record.order.includes("frontend2"), false);
  assert.deepEqual(store.readText("shop", "frontend2"), { ok: false, code: "missing" });
  assert.equal(fake.runs.some((r) => r.args[0] === "member-remove" && r.args[1] === "frontend2"), true);
  assert.equal(after.record.history.some((h) => h.kind === "joined" && h.key === "frontend"), true);
  await wait(() => pushes.length >= 2);
  unsub();
});

// ---------------------------------------------------------------- lc94-r6fix

const joiningMember = (key: string, pane?: string): Member => ({
  key, name: key, avatar: "ada", role: "Frontend developer", access: "write", model: "anthropic/m",
  thinking: "high", prompt: { from: "own" }, promptRev: 1, ...(pane !== undefined ? { pane, tab: "w1:t7" } : {}), state: "joining", joinedAt: 1000,
});
const addJoining = (f: ReturnType<typeof fixture>, m: Member): void => {
  const before = f.store.read("shop") as { record: TeamRecord };
  assert.ok(f.store.writeText("shop", m.key, "Role", { dir: f.fake.proj, rev: before.record.rev }).ok);
  const r = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.ok(f.store.write({ ...r, order: [...r.order, m.key], members: [...r.members, m] }).ok);
};
const memberIn = (f: ReturnType<typeof fixture>, key: string): Member | undefined => {
  const r = f.store.read("shop", f.fake.proj);
  return r.ok ? r.record.members.find((m) => m.key === key) : undefined;
};
const removes = (f: ReturnType<typeof fixture>) => f.fake.runs.filter((r) => r.args[0] === "member-remove");

test("[lc94-r6fix] F1: after a failed or timed-out start member-remove runs while the entry is still recorded", async () => {
  for (const addResult of [{ code: null, timedOut: true }, { code: 1 }]) {
    const f = fixture();
    f.fake.addResult = addResult;
    let recorded: boolean | undefined;
    f.fake.onRun = (o) => { if (o.args[0] === "member-remove") recorded = memberIn(f, o.args[1]!) !== undefined; };
    const r = await f.ops.add(addInput(f.fake));
    assert.equal(r.code, "start_failed");
    assert.equal(f.fake.runs[0]!.deadlineMs, 240_000);
    assert.equal(removes(f).length, 1);
    assert.equal(recorded, true, "the script reads the entry to know the added key");
    assert.equal(memberIn(f, "frontend2"), undefined);
    assert.equal(f.store.readText("shop", "frontend2").ok, false);
  }
});

test("[lc94-r6fix] F1: member-remove failing keeps the joining entry, its prompt and the key", async () => {
  for (const removeResult of [{ code: 1 }, { code: null, timedOut: true }, { code: 75 }]) {
    const f = fixture();
    f.fake.addResult = { code: 1 };
    f.fake.removeResult = removeResult;
    const r = await f.ops.add(addInput(f.fake));
    assert.equal(r.code, "start_failed");
    assert.equal(memberIn(f, "frontend2")?.state, "joining", JSON.stringify(removeResult));
    assert.equal(f.store.readText("shop", "frontend2").ok, true);
    const next = await f.ops.add(addInput(f.fake, { op: "1111111111111111", form: { ...FORM, name: "Second" } }));
    assert.equal(next.key, "frontend3");
  }
});

test("[lc94-r6fix] F1: exit 75 (another team command holds the lock) drops the entry without member-remove", async () => {
  const f = fixture();
  f.fake.addResult = { code: 75 };
  const r = await f.ops.add(addInput(f.fake));
  assert.equal(r.code, "busy");
  assert.equal(removes(f).length, 0);
  assert.equal(memberIn(f, "frontend2"), undefined);
});

test("[lc94-r6fix] F1: --init keeps the record whenever state.json exists, and drops it when the script left none", async () => {
  for (const c of [{ state: true, remove: 0 }, { state: true, remove: 1 }, { state: false, remove: 1 }]) {
    const f = fixture({ withRecord: false, withState: false, withPis: 0 });
    f.fake.setTree({ name: "shop", instance: "abcdef12-123-1", workspaces: [], panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName: "lead", status: "idle", gen: paneGen("term_lead"), cwd: f.fake.proj, title: "1" } } });
    f.fake.addResult = { code: 1 };
    f.fake.removeResult = { code: c.remove };
    f.fake.onRun = (o) => { if (o.args[0] === "member-add" && c.state) file(join(f.fake.proj, ".herdr-team", "state.json"), "{}", 0o600); };
    const r = await f.ops.add(addInput(f.fake));
    assert.equal(r.code, "start_failed", JSON.stringify(c));
    const rec = f.store.read("shop", f.fake.proj);
    assert.equal(rec.ok, c.state, JSON.stringify(c));
    assert.equal(memberIn(f, "frontend2")?.state, c.state && c.remove !== 0 ? "joining" : undefined, JSON.stringify(c));
  }
});

test("[lc94-r6fix] S1: state role keys and live agent names are never suggested as a key", async () => {
  const f = fixture();
  const statePath = join(f.fake.proj, ".herdr-team", "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.roles.frontend2 = { pane: "w1:p5", terminal: "term_x", started: 1000 };
  file(statePath, JSON.stringify(state), 0o600);
  f.fake.addPane({ paneId: "w1:p6", tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName: "frontend3", status: "idle", cwd: f.fake.proj, title: "6" });
  f.fake.agentUp = true;
  const r = await f.ops.add(addInput(f.fake));
  assert.equal(r.key, "frontend4");
});

test("[lc94-r6fix] F6: an agent that vanishes after the first round is not_confirmed", async () => {
  const f = fixture();
  f.fake.agentUp = true;
  f.fake.onSleep = () => { delete f.fake.getTree()!.panes["w1:p7"]; };
  const r = await f.ops.add(addInput(f.fake));
  assert.equal(r.code, "not_confirmed");
  assert.equal(removes(f).length, 1);
  assert.equal(memberIn(f, "frontend2"), undefined);
});

test("[lc94-r6fix] F7: busy is never cached; subscribers get the fresh state after the operation", async () => {
  const f = fixture();
  f.fake.agentUp = true;
  let release!: () => void;
  f.fake.holdAdd = new Promise<void>((res) => { release = res; });
  const p = f.ops.add(addInput(f.fake));
  await wait(() => f.fake.runs.length === 1);
  const seen: unknown[] = [];
  const unsub = f.ops.subscribe("shop", (s) => seen.push(s.manageable));
  await wait(() => seen.length >= 1);
  assert.equal(seen.at(-1), "busy");
  release();
  await p;
  await wait(() => seen.at(-1) === true);
  f.ops.notifyChange!("shop");
  assert.equal(seen.at(-1), true, "a later push does not bring a cached busy back");
  f.fake.lifecycleFree = false; // a team start elsewhere, seen by another client's members.get
  assert.equal((await f.ops.getState("shop")).manageable, "busy");
  f.ops.notifyChange!("shop");
  assert.equal(seen.at(-1), true, "busy from a read is not remembered either");
  unsub();
});

test("[lc94-r6fix] F2: boot settle waits for the first tree and runs no script for a live member", async () => {
  const f = fixture();
  addJoining(f, joiningMember("frontend", "w1:p7"));
  const tree = f.fake.getTree()!;
  f.fake.setTree(undefined);
  f.fake.setSessions([]);
  await f.ops.settleJoining();
  assert.equal(memberIn(f, "frontend")?.state, "joining", "no tree: nothing decided");
  tree.panes["w1:p7"] = { paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: "frontend", status: "idle", gen: paneGen("term_f"), cwd: f.fake.proj, title: "7" };
  f.fake.setTree(tree);
  f.fake.setSessions([{ name: "shop", state: "running", directory: f.fake.proj, counts: { idle: 1, working: 0, blocked: 0, done: 0, unknown: 0 } }]);
  f.fake.emitTree();
  await wait(() => memberIn(f, "frontend")?.state === "active");
  assert.equal(f.fake.runs.length, 0);
});

test("[lc94-r6fix] F2: boot settle keeps the entry for a stopped session, a failed gate and a failed member-remove", async () => {
  { // stopped: a stale tree is not evidence
    const f = fixture();
    addJoining(f, joiningMember("frontend", "w1:p7"));
    f.fake.setSessions([{ name: "shop", state: "disconnected", directory: f.fake.proj, counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }]);
    await f.ops.settleJoining();
    assert.equal(f.fake.runs.length, 0);
    assert.equal(memberIn(f, "frontend")?.state, "joining");
  }
  { // gate refuses (the script is writable by others): no script runs
    const f = fixture();
    addJoining(f, joiningMember("frontend", "w1:p7"));
    chmodSync(join(f.fake.setup, "herdr-team-full.sh"), 0o777);
    await f.ops.settleJoining();
    assert.equal(f.fake.runs.length, 0);
    assert.equal(memberIn(f, "frontend")?.state, "joining");
  }
  { // member-remove fails
    const f = fixture();
    addJoining(f, joiningMember("frontend", "w1:p7"));
    f.fake.removeResult = { code: 1 };
    await f.ops.settleJoining();
    assert.equal(removes(f).length, 1);
    assert.equal(memberIn(f, "frontend")?.state, "joining");
    assert.equal(f.store.readText("shop", "frontend").ok, true);
  }
});

test("[lc94-r6fix] S2: only a pi session file claimed by exactly one pane is recorded", async () => {
  const good = (f: ReturnType<typeof fixture>) => join(f.fake.home, ".pi", "agent", "sessions", "p", "a.jsonl");
  const run = async (claims: (f: ReturnType<typeof fixture>) => Record<string, string>) => {
    const f = fixture();
    f.fake.agentUp = true;
    f.fake.sessionFiles = claims(f);
    const r = await f.ops.add(addInput(f.fake));
    assert.equal(r.ok, true);
    return { f, sf: memberIn(f, "frontend2")?.sessionFile };
  };
  assert.equal((await run(() => ({ "w1:p7": "/tmp/evil.jsonl" }))).sf, undefined);
  assert.equal((await run((f) => ({ "w1:p7": good(f), "w1:p8": good(f) }))).sf, undefined);
  const ok = await run((f) => ({ "w1:p7": good(f) }));
  assert.equal(ok.sf, good(ok.f));
});

test("[lc94-p5b] add: template access/thinking come from the server template, never the browser", async () => {
  {
    const f = fixture();
    f.fake.agentUp = true;
    const form: Record<string, unknown> = { ...FORM, access: "read", thinking: "high" };
    const r = await f.ops.add(addInput(f.fake, { form: form as unknown as typeof FORM }));
    assert.equal(r.ok, true);
    const m = memberIn(f, r.key!);
    assert.equal(m?.access, "write", "template access wins over the browser copy");
    assert.equal(m?.thinking, "medium", "template thinking wins over the browser copy");
  }
  {
    const f = fixture();
    f.fake.agentUp = true;
    const form: Record<string, unknown> = { ...FORM };
    delete form.access; delete form.thinking;
    const r = await f.ops.add(addInput(f.fake, { form: form as unknown as typeof FORM }));
    assert.equal(r.ok, true, "the browser need not send the template copies");
  }
  {
    const f = fixture();
    const r = await f.ops.add(addInput(f.fake, { form: { ...FORM, template: "nosuch" } }));
    assert.equal(r.code, "failed");
    assert.equal(f.fake.runs.length, 0);
  }
  {
    const f = fixture();
    f.fake.agentUp = true;
    f.fake.templateState.personal.push({ id: "t00000001", rev: 1, name: "Kit", avatar: "ada", role: "Backend developer", text: "Build the API.", model: "anthropic/m", thinking: "high", access: "read" });
    const r = await f.ops.add(addInput(f.fake, { form: { ...FORM, template: "t00000001", role: "Backend developer", access: "write", thinking: "low" } }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.key, "backenddeveloper", "personal template key base is the role label");
    const m = memberIn(f, r.key!);
    assert.equal(m?.access, "read");
    assert.equal(m?.thinking, "high");
  }
  {
    const f = fixture();
    f.fake.agentUp = true;
    const form: Record<string, unknown> = { ...FORM, role: "Backend developer" };
    delete form.template; delete form.access; delete form.thinking;
    const r = await f.ops.add(addInput(f.fake, { form: form as unknown as typeof FORM }));
    assert.equal(r.ok, true);
    const m = memberIn(f, r.key!);
    assert.equal(m?.access, "write");
    assert.equal(m?.thinking, "medium");
  }
});

// [lc94-r6fix2] a record left by an --init that a restart cut off before the script wrote state.json
const unfinishedInit = (): ReturnType<typeof fixture> => {
  const f = fixture({ withRecord: false, withState: false });
  const lead = { name: "Milo", avatar: "milo" as const, pane: "w1:p1", rules: false };
  assert.ok(f.store.writeText("shop", "frontend", "Typed role text", { dir: f.fake.proj, rev: 0 }).ok);
  const rec = parseRecord({ v: 1, session: "shop", dir: f.fake.proj, prefix: "shop", rev: 0, order: ["frontend"], sort: "manual", lead, members: [joiningMember("frontend")], former: [], history: [] })!;
  assert.ok(f.store.write(rec).ok);
  return f;
};

test("[lc94-r6fix2] boot settle moves an unfinished --init record aside, keeping the typed role text", async () => {
  const f = unfinishedInit();
  await f.ops.settleJoining();
  assert.equal(f.store.read("shop").ok, false);
  const aside = readdirSync(f.fake.teamsDir).filter((n) => n.startsWith("shop.old-"));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(f.fake.teamsDir, aside[0]!, "prompts", "frontend.md"), "utf8"), "Typed role text");
  assert.equal(f.fake.runs.length, 0);
});

test("[lc94-r6fix2] the record stays when the session is not running, state.json fails otherwise, or a member is not joining", async () => {
  {
    const f = unfinishedInit();
    f.fake.setSessions([]);
    await f.ops.settleJoining();
    assert.equal(f.store.read("shop").ok, true);
  }
  {
    const f = unfinishedInit();
    rmSync(join(f.fake.proj, ".herdr-team"), { recursive: true });
    file(join(f.fake.proj, ".herdr-team"), "not a directory", 0o600); // ENOTDIR, not ENOENT
    await f.ops.settleJoining();
    assert.equal(f.store.read("shop").ok, true);
  }
  {
    const f = fixture({ withState: false });
    addJoining(f, joiningMember("frontend"));
    await f.ops.settleJoining();
    assert.equal(memberIn(f, "frontend")?.state, "joining");
    assert.equal(memberIn(f, "backend")?.state, "active");
  }
});

test("[lc94-r6fix2] a pane-less joining member whose agent runs in the pane of state.json becomes active there", async () => {
  const f = fixture();
  addJoining(f, joiningMember("frontend"));
  const statePath = join(f.fake.proj, ".herdr-team", "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.roles.frontend = { pane: "w1:p7", terminal: "term_f", started: 1000 };
  file(statePath, JSON.stringify(state), 0o600);
  f.fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", agent: "pi", agentName: "frontend", status: "idle", gen: paneGen("term_f"), cwd: f.fake.proj, title: "7" });
  await f.ops.settleJoining();
  const m = memberIn(f, "frontend");
  assert.deepEqual([m?.state, m?.pane, m?.tab], ["active", "w1:p7", "w1:t7"]);
  assert.equal(f.fake.runs.length, 0);
});

// ---------------------------------------------------------------- lc94-p5b

const ownMember = (key: string, over: Partial<Member> = {}): Member => ({
  key, name: "Ada", avatar: "ada", role: "Frontend developer", access: "write", model: "anthropic/old",
  thinking: "high", prompt: { from: "own" }, promptRev: 1, pane: "w1:p7", tab: "w1:t7", state: "active", joinedAt: 1000, ...over,
});
const addOwn = (f: ReturnType<typeof fixture>, m: Member, text = "Old role text"): void => {
  const cur = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.ok(f.store.writeText("shop", m.key, text, { dir: f.fake.proj, rev: cur.rev }).ok);
  const cur2 = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.ok(f.store.write({ ...cur2, order: [...cur2.order, m.key], members: [...cur2.members, m] }).ok);
  f.fake.addPane({ paneId: m.pane!, tabId: m.tab!, workspaceId: "w1", agent: "pi", agentName: m.key, status: "idle", gen: paneGen("term_e"), cwd: f.fake.proj, title: m.key });
  f.fake.liveModel = { provider: "anthropic", model: "old" };
};
const revOf = (f: ReturnType<typeof fixture>): number => {
  const r = f.store.read("shop");
  assert.ok(r.ok);
  return r.record.rev;
};

test("[lc94-p5b] edit: name/avatar/role/description/text/model at once, role text gets a new promptRev, model script + live switch, op replay and changed", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  // [lc94-r10fix N4] record the terminal so the live switch may match the pane
  const st0 = JSON.parse(readFileSync(join(f.fake.proj, ".herdr-team", "state.json"), "utf8")) as { roles: Record<string, { pane: string; terminal: string }> };
  st0.roles.frontend = { pane: "w1:p7", terminal: "term_e" };
  writeFileSync(join(f.fake.proj, ".herdr-team", "state.json"), JSON.stringify(st0));
  const rev = revOf(f);
  const op = "aaaaaaaaaaaaaaaa";
  const patch = { name: "Ada Lovelace", avatar: "sky" as const, role: "UI engineer", description: "Builds screens", text: "New role text", model: "anthropic/m" };
  const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op, key: "frontend", rev, patch, fp: "fp" });
  assert.deepEqual(r, { op, ok: true, key: "frontend" });
  const m = memberIn(f, "frontend")!;
  assert.equal(m.name, "Ada Lovelace");
  assert.equal(m.avatar, "sky");
  assert.equal(m.role, "UI engineer");
  assert.equal(m.description, "Builds screens");
  assert.equal(m.model, "anthropic/m");
  assert.equal(m.promptRev, 2);
  assert.equal(m.prompt.from, "own");
  assert.equal((f.store.readText("shop", "frontend") as { text: string }).text, "New role text");
  const rec = f.store.read("shop") as { record: TeamRecord };
  assert.equal(rec.record.rev, rev + 1);
  assert.deepEqual(rec.record.history.at(-1), { at: f.fake.clock.t, kind: "edited", key: "frontend", fields: ["name", "avatar", "role", "description", "text", "model"] });
  const setRun = f.fake.runs.find((x) => x.args[0] === "set-model")!;
  assert.deepEqual(setRun.args, ["set-model", "frontend", "anthropic/m", "--session", "shop", "--dir", f.fake.proj, "--prefix", "shop"]);
  assert.equal(JSON.stringify(f.fake.auditLines).includes("Ada Lovelace") || JSON.stringify(f.fake.auditLines).includes("New role text"), false);
  assert.equal(f.fake.modelSetCalls.length, 1);
  const call = f.fake.modelSetCalls[0] as { when: string; to: { provider: string; model: string } };
  assert.equal(call.when, "settled");
  assert.deepEqual(call.to, { provider: "anthropic", model: "m" });
  assert.equal(f.fake.mutexCalls.includes("shop"), true);
  // replay same op returns same result without another script run; same op other patch = changed
  const runsBefore = f.fake.runs.length;
  const again = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op, key: "frontend", rev, patch, fp: "fp" });
  assert.deepEqual(again, r);
  assert.equal(f.fake.runs.length, runsBefore);
  const mismatch = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op, key: "frontend", rev, patch: { name: "Other" }, fp: "fp" });
  assert.equal(mismatch.code, "changed");
  // stale rev
  const stale = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "bbbbbbbbbbbbbbbb", key: "frontend", rev, patch: { name: "Stale" }, fp: "fp" });
  assert.equal(stale.code, "changed");
});

test("[lc94-p5b] edit: duplicate name, model check, lead restrictions and lead name/avatar/model", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  {
    const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "1000000000000000", key: "frontend", rev: revOf(f), patch: { name: "Kit" }, fp: "fp" });
    assert.equal(r.code, "name", "duplicate member name refused");
  }
  {
    const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "1000000000000001", key: "frontend", rev: revOf(f), patch: { model: "anthropic/other" }, fp: "fp" });
    assert.equal(r.code, "model");
    assert.equal(f.fake.runs.length, 0);
  }
  {
    const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "1000000000000002", key: "lead", rev: revOf(f), patch: { text: "Nope" }, fp: "fp" });
    assert.equal(r.code, "lead");
    assert.equal(f.fake.runs.length, 0);
  }
  {
    const rev = revOf(f);
    const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "1000000000000003", key: "lead", rev, patch: { name: "Milo Two", avatar: "ruby", model: "anthropic/m" }, fp: "fp" });
    assert.deepEqual(r, { op: "1000000000000003", ok: true, key: "lead" });
    const rec = f.store.read("shop") as { record: TeamRecord };
    assert.deepEqual([rec.record.lead.name, rec.record.lead.avatar], ["Milo Two", "ruby"]);
    assert.equal(rec.record.history.length, 0, "lead edit adds no member history");
    assert.equal(f.fake.modelSetCalls.length, 1, "lead model set through the live link only");
  }
});

test("[lc94-p5b] member.text: own prompt, persona file, lead and gone", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"), "Typed role text");
  assert.deepEqual(await f.ops.text("shop", "frontend"), { ok: true, text: "Typed role text" });
  assert.deepEqual(await f.ops.text("shop", "backend"), { ok: true, text: "persona" }); // [r9 R9] front matter cut and body trimmed
  assert.deepEqual(await f.ops.text("shop", "lead"), { ok: false, code: "lead" });
  assert.deepEqual(await f.ops.text("shop", "nosuch"), { ok: false, code: "gone" });
  assert.deepEqual(await f.ops.text("bad/session", "frontend"), { ok: false, code: "failed" });
});

test("[lc94-p5b] member.activate sends /reload only to idle members with an empty editor and reports the rest", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  // backend is active in fixture at w1:p2 idle; make it working -> waiting
  const tree = f.fake.getTree()!;
  tree.panes["w1:p2"] = { ...tree.panes["w1:p2"]!, status: "working" };
  const r = await f.ops.activate({ session: "shop", instance: "abcdef12-123-1", op: "2000000000000000" });
  // [lc94-r10fix N4] frontend has no recorded terminal in state.json: waiting, never matched by name
  assert.deepEqual(r, { op: "2000000000000000", ok: true, activated: ["lead"], waiting: ["backend", "frontend"] });
  assert.equal(f.fake.promptCalls.length, 1);
  assert.equal(f.fake.promptCalls.every((c) => c.text === "/reload" && c.requireEmpty === true), true);
  // a dirty editor refuses (draft) and is reported waiting, never forced
  f.fake.promptErr = "draft";
  const r2 = await f.ops.activate({ session: "shop", instance: "abcdef12-123-1", op: "2000000000000001" });
  assert.equal(r2.ok, true);
  assert.deepEqual((r2 as { waiting?: string[] }).waiting, ["lead", "backend", "frontend"]);
});

test("[lc94-p5b] member.restart relaunch --keep only for a dead pi, never while working or alive", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  // alive pi idle -> refused without script
  {
    const r = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: "3000000000000000", key: "frontend" });
    assert.equal(r.code, "failed");
    assert.equal(f.fake.runs.some((x) => x.args[0] === "relaunch"), false);
  }
  // working -> working code
  {
    const tree = f.fake.getTree()!;
    tree.panes["w1:p7"] = { ...tree.panes["w1:p7"]!, status: "working" };
    const r = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: "3000000000000001", key: "frontend" });
    assert.equal(r.code, "working");
  }
  // dead pi pane -> relaunch --keep key
  {
    const tree = f.fake.getTree()!;
    tree.panes["w1:p7"] = { ...tree.panes["w1:p7"]!, agent: undefined, agentName: undefined, status: undefined };
    const r = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: "3000000000000002", key: "frontend" });
    assert.deepEqual(r, { op: "3000000000000002", ok: true, key: "frontend" });
    const run = f.fake.runs.find((x) => x.args[0] === "relaunch")!;
    assert.deepEqual(run.args, ["relaunch", "--keep", "frontend", "--session", "shop", "--dir", f.fake.proj, "--prefix", "shop"]);
    const lead = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: "3000000000000003", key: "lead" });
    assert.equal(lead.code, "lead");
  }
});

test("[lc94-p5b] team.order validates rev and order, writes sort/order and pushes", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  const pushes: Array<{ rev: number; order: string[]; sort: string }> = [];
  const off = f.ops.subscribe("shop", (st) => pushes.push({ rev: st.rev, order: [...st.order], sort: st.sort }));
  await wait(() => pushes.length > 0);
  pushes.length = 0;
  const rev = revOf(f);
  assert.deepEqual(await f.ops.order({ session: "shop", rev: rev + 1, sort: "name", order: ["frontend", "backend"] }), { ok: false, code: "changed" });
  assert.deepEqual(await f.ops.order({ session: "shop", rev, sort: "name", order: ["frontend"] }), { ok: false, code: "bad_request" });
  assert.deepEqual(await f.ops.order({ session: "shop", rev, sort: "name", order: ["frontend", "frontend"] }), { ok: false, code: "bad_request" });
  const st = await f.ops.order({ session: "shop", rev, sort: "role", order: ["frontend", "backend"] });
  assert.deepEqual(st, { ok: true });
  const rec = f.store.read("shop") as { record: TeamRecord };
  assert.equal(rec.record.sort, "role");
  assert.deepEqual(rec.record.order, ["frontend", "backend"]);
  assert.equal(rec.record.rev, rev + 1);
  await wait(() => pushes.length > 0);
  assert.deepEqual(pushes.at(-1), { rev: rev + 1, order: ["frontend", "backend"], sort: "role" }, "the new order was pushed");
  off();
});

test("[lc94-p5b F5] membership operations run under lifecycle's mutex, not a waitIdle peek", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  f.fake.mutexCalls.length = 0;
  // withMutex busy -> refused busy before writing
  f.fake.lifecycleFree = false;
  const busy = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "4000000000000000", key: "frontend", rev: revOf(f), patch: { name: "Ada2" }, fp: "fp" });
  assert.equal(busy.code, "busy");
  assert.equal(memberIn(f, "frontend")!.name, "Ada");
  f.fake.lifecycleFree = true;
  const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "4000000000000001", key: "frontend", rev: revOf(f), patch: { name: "Ada3" }, fp: "fp" });
  assert.equal(r.ok, true);
  assert.deepEqual([...new Set(f.fake.mutexCalls)], ["shop"]);
});

test("[lc94-p5b F] settleJoining skips record folders named <name>.old-<digits>", async () => {
  const f = fixture();
  const oldDir = join(f.fake.teamsDir, "shop.old-1234");
  mkdirSync(oldDir, { recursive: true, mode: 0o700 });
  chmodSync(oldDir, 0o700);
  const base = f.store.read("shop") as { record: TeamRecord };
  const oldRec = parseRecord({
    v: 1, session: "shop.old-1234", dir: f.fake.proj, prefix: "shop", rev: 0, order: ["frontend"], sort: "manual",
    lead: base.record.lead, members: [joiningMember("frontend")], former: [], history: [],
  });
  assert.ok(oldRec !== null, "old-folder record parses");
  writeFileSync(join(oldDir, "record.json"), JSON.stringify(oldRec), { mode: 0o600 });
  chmodSync(join(oldDir, "record.json"), 0o600);
  f.fake.setSessions([...f.fake.hub.sessions(), { ...f.fake.hub.sessions()[0]!, name: "shop.old-1234" }]);
  f.fake.onRun = (o) => { if (o.args[0] !== "member-add") throw new Error("no script for old aside"); };
  const runsBefore = f.fake.runs.length;
  await f.ops.settleJoining();
  assert.equal(f.fake.runs.length, runsBefore, "the .old folder with a joining record was not settled");
  assert.equal(readdirSync(f.fake.teamsDir).includes("shop.old-1234"), true);
  assert.equal(existsSync(join(oldDir, "record.json")), true);
});


// ---------------------------------------------------------------- lc94-p5c

const qAdd = (f: ReturnType<typeof fixture>, e: Partial<QueueEvent> & { id: string; worker: string; brief: string; task: string }): void => {
  assert.equal(ensureQueueDir(f.fake.queueDir, uid()), "ok");
  const ev = { t: "add" as const, dir: f.fake.proj, by: "lead" as const, ts: f.fake.clock.t, ...e } as QueueEvent;
  assert.equal(appendQueue(f.fake.queueDir, "shop", ev), "ok");
};
const qAssign = (f: ReturnType<typeof fixture>, id: string, worker: string, task: string): void => {
  assert.equal(ensureQueueDir(f.fake.queueDir, uid()), "ok");
  const ev = { t: "assign" as const, id, task, worker, from: "lead", by: "lead" as const, kind: "task" as const, title: task, dir: f.fake.proj, ts: f.fake.clock.t } as QueueEvent;
  assert.equal(appendQueue(f.fake.queueDir, "shop", ev), "ok");
};
const qRead = (f: ReturnType<typeof fixture>) => {
  const r = readQueue(f.fake.queueDir, "shop");
  assert.ok(r !== undefined && r.state === "ok");
  return r.q;
};
import { readQueue } from "./queuefile.ts";

test("[lc94-p5c] member.check reports facts, hashes them and refuses lead/gone/foreign", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const fake = f.fake;
  const r1 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  assert.equal(r1.status, "idle");
  assert.deepEqual([r1.openAssignments, r1.queuedBriefs, r1.waitsFor, r1.handoffs], [[], [], [], []]);
  assert.match(r1.facts, /^[0-9a-f]{64}$/);
  qAdd(f, { id: "aaaaaaa1", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc12" });
  const r2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  assert.deepEqual(r2.queuedBriefs, ["lc12"]);
  assert.notEqual(r2.facts, r1.facts, "changed facts give a new hash");
  assert.deepEqual(await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "lead" }), { t: "member.facts", session: "shop", key: "lead", ok: false, code: "lead" });
  assert.equal((await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "nosuch" })).ok, false);
  // foreign member: never touch
  addOwn(f, { ...ownMember("arch"), name: "Gate", foreign: true } as Member, "x");
  assert.deepEqual(await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "arch" }), { t: "member.facts", session: "shop", key: "arch", ok: false, code: "failed" });
});

test("[lc94-p5c] member.remove now: free member goes to former + history only on exit 0; refusals working/open_work", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const pauseCalls: string[] = [];
  const fake = f.fake;
  const check = async () => {
    const r = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
    assert.equal(r.ok, true);
    return (r as { facts: string }).facts;
  };
  // working: refused
  fake.getTree()!.panes["w1:p7"]!.status = "working";
  const fw = await check();
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "c000000000000001", key: "frontend", facts: fw, mode: "now" })).code, "working");
  fake.getTree()!.panes["w1:p7"]!.status = "idle";
  // wrong facts hash: changed
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "c000000000000002", key: "frontend", facts: "0".repeat(64), mode: "now" })).code, "changed");
  // queued brief without moveTo: open_work
  qAdd(f, { id: "aaaaaaa2", worker: "frontend", brief: `${fake.proj}/b.md`, task: "lc13" });
  const fq = await check();
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "c000000000000003", key: "frontend", facts: fq, mode: "now" })).code, "open_work");
  // moveTo backend: moved then dropped synchronously, working briefs claim nothing
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "c000000000000004", key: "frontend", facts: fq, mode: "now", moveTo: "backend" });
  assert.deepEqual(r, { op: "c000000000000004", ok: true, key: "frontend" });
  const q2 = qRead(f);
  assert.equal(openEntries(q2, "frontend").length, 0);
  const to = openEntries(q2, "backend");
  assert.equal(to.length, 1);
  assert.equal((to[0] as { task?: string } | undefined)?.task, "lc13");
  const rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.some((m) => m.key === "frontend"), false);
  assert.equal(rec.former.some((x) => x.key === "frontend"), true);
  assert.equal(rec.history.some((h) => h.kind === "left" && h.key === "frontend"), true);
  assert.equal(fake.runs.some((x) => x.args[0] === "member-remove" && x.args[1] === "frontend"), true);
  // script failure leaves the member in place
  addOwn(f, ownMember("backend2", { pane: "w1:p6", tab: "w1:t6" }) as Member);
  const f2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "backend2" });
  assert.equal(f2.ok, true);
  fake.removeResult = { code: 1 };
  const r2 = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "c000000000000005", key: "backend2", facts: (f2 as { facts: string }).facts, mode: "now" });
  assert.equal(r2.ok, false);
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.members.some((m) => m.key === "backend2"), true);
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.former.some((x) => x.key === "backend2"), false);
});

test("[lc94-p20] B4: member-remove refusal lines map to pane_busy and pane_text; anything else stays failed", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(c.ok, true);
  const facts = (c as { facts: string }).facts;
  const cases: Array<[Partial<RunResult>, string]> = [
    [{ code: 1, stderr: "herdr-team: error: a program is still running in the pane w1:p7; refusing to remove 'frontend'\n" }, "pane_busy"],
    [{ code: 1, stderr: "herdr-team: error: the pane w1:p7 has unsent text in the terminal; refusing to remove 'frontend'\n" }, "pane_text"],
    [{ code: 1, stdout: "FAIL frontend: a program is still running in the pane w1:p7; pane kept\n" }, "pane_busy"],
    [{ code: 1, stdout: "FAIL  frontend: the pane w1:p7 has unsent text in the terminal; pane kept\n" }, "pane_text"],
    [{ code: 1, stderr: "herdr-team: error: the pane has unsent text in the terminal; not sending anything\n" }, "pane_text"],
    [{ code: 1, stderr: "herdr-team: error: herdr could not say what runs in the pane w1:p7; refusing to remove 'frontend'\n" }, "failed"],
    [{ code: 1, stderr: "herdr-team: error: member 'frontend' is 'working' (only idle or done can be removed)\n" }, "failed"],
    [{ code: 1, stderr: "some other failure\n" }, "failed"],
  ];
  for (let i = 0; i < cases.length; i++) {
    const [removeResult, want] = cases[i]!;
    f.fake.removeResult = removeResult;
    const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: `b00000000000000${i}`, key: "frontend", facts, mode: "now" });
    assert.equal(r.ok, false);
    assert.equal(r.code, want, JSON.stringify(removeResult));
    assert.equal(memberIn(f, "frontend")?.key, "frontend", "the member stays after a refused removal");
  }
  const lastRun = removes(f).at(-1)!;
  assert.equal(lastRun.keepStdout, 4096, "stdout is captured bounded for the FAIL refusal line");
  assert.equal(lastRun.keepStderr, 4096, "stderr is captured bounded for die refusal lines");
});

test("[lc94-p5c] member.remove accepts joining entries; lead and foreign refused; paused while the script runs", async () => {
  const f = fixture();
  const j = joiningMember("frontend2", "w1:p9") as Member;
  const j2: Member = { ...j, name: "Lou" };
  addJoining(f, j2);
  // make facts match: joining member with no pane matches status gone or joining; use check
  const fk = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend2" });
  assert.equal(fk.ok, true);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "d000000000000001", key: "frontend2", facts: (fk as { facts: string }).facts, mode: "now" });
  assert.equal(r.ok, true);
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.former.some((x) => x.key === "frontend2"), true);
  // lead refused
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "d000000000000002", key: "lead", facts: "0".repeat(64), mode: "now" })).code, "lead");
  // foreign refused
  addOwn(f, { ...ownMember("arch"), foreign: true } as Member, "x");
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "d000000000000003", key: "arch", facts: "0".repeat(64), mode: "now" })).code, "failed");
  assert.equal((await f.ops.keep({ session: "shop", op: "d000000000000004", key: "lead" })).ok, false);
  // paused while script runs
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const fh = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  let release!: () => void;
  f.fake.holdRemove = new Promise<void>((res) => { release = res; });
  const pending = f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "d000000000000005", key: "frontend", facts: (fh as { facts: string }).facts, mode: "now" });
  await wait(() => f.ops.paused?.("shop", "w1:p7") === true);
  assert.equal(f.ops.paused?.("shop", undefined, "frontend"), true);
  release();
  assert.equal((await pending).ok, true);
  assert.equal(f.ops.paused?.("shop", "w1:p7"), false);
});

test("[lc94-p5c] when_free: state leaving, keeps, and finishing after FREE_IDLE_MS with nothing open", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const fk = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "e000000000000001", key: "frontend", facts: (fk as { facts: string }).facts, mode: "when_free" });
  assert.deepEqual(r, { op: "e000000000000001", ok: true, key: "frontend" });
  let rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.find((m) => m.key === "frontend")?.state, "leaving");
  assert.equal(rec.history.at(-1)?.kind, "leaving");
  // not idle long enough yet
  await f.ops.settleLeaving!("shop");
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.members.some((m) => m.key === "frontend"), true);
  // member.keep cancels
  const k = await f.ops.keep({ session: "shop", op: "e000000000000002", key: "frontend" });
  assert.deepEqual(k, { op: "e000000000000002", ok: true, key: "frontend" });
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.members.find((m) => m.key === "frontend")?.state, "active");
  // leave again, advance clock past FREE_IDLE_MS, settle removes
  const fk2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "e000000000000003", key: "frontend", facts: (fk2 as { facts: string }).facts, mode: "when_free" });
  f.fake.clock.t += 61_000;
  await f.ops.settleLeaving!("shop");
  rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.some((m) => m.key === "frontend"), false);
  assert.equal(rec.former.some((x) => x.key === "frontend"), true);
});

test("[af2] a removal asked again after it was cancelled starts its idle clock anew", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const fk = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "e000000000000001", key: "frontend", facts: (fk as { facts: string }).facts, mode: "when_free" });
  assert.deepEqual(r, { op: "e000000000000001", ok: true, key: "frontend" });
  let rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.find((m) => m.key === "frontend")?.state, "leaving");
  assert.equal(rec.history.at(-1)?.kind, "leaving");
  await f.ops.settleLeaving!("shop"); // the clock starts
  await f.ops.keep({ session: "shop", op: "e000000000000002", key: "frontend" });
  await f.ops.settleLeaving!("shop"); // nobody is leaving: the clock is let go
  f.fake.clock.t += 61_000;
  const fk2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "e000000000000003", key: "frontend", facts: (fk2 as { facts: string }).facts, mode: "when_free" });
  await f.ops.settleLeaving!("shop");
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.members.some((m) => m.key === "frontend"), true);
});

test("[lc94-p5c] counterfeit edits to foreign members: text and model refused, name allowed; copyOf copies access/thinking", async () => {
  const f = fixture();
  addOwn(f, { ...ownMember("arch"), foreign: true } as Member, "x");
  const rev = revOf(f);
  const bad = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "f000000000000001", key: "arch", rev, patch: { text: "Nope" }, fp: "fp" });
  assert.equal(bad.code, "failed");
  const bad2 = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "f000000000000002", key: "arch", rev, patch: { model: "anthropic/m" }, fp: "fp" });
  assert.equal(bad2.code, "failed");
  const good = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "f000000000000003", key: "arch", rev, patch: { name: "Gate Two" }, fp: "fp" });
  assert.equal(good.ok, true);
  // activate skips foreign
  const act = await f.ops.activate({ session: "shop", instance: "abcdef12-123-1", op: "f000000000000004" });
  assert.equal(act.ok, true);
  assert.equal(JSON.stringify(act).includes("arch"), false);
  // duplicate a read-only member: access and thinking copied
  addOwn(f, ownMember("frontend", { access: "read", thinking: "high" }));
  f.fake.agentUp = true;
  f.fake.onRun = (o) => { if (o.args[0] === "member-add") f.fake.member = { key: o.args[1]!, promptRev: 1, rosterRev: 2, applied: true }; };
  const add = await f.ops.add(addInput(f.fake, { op: "f000000000000005", form: { ...FORM, name: "researcher one", role: "Researcher", template: undefined, copyOf: "frontend" } }));
  assert.equal(add.ok, true);
  const created = (f.store.read("shop") as { record: TeamRecord }).record.members.find((m) => m.name === "researcher one");
  assert.equal(created?.access, "read");
  assert.equal(created?.thinking, "high");
  // unknown copyOf refused, no code outside the closed list
  const b = await f.ops.add(addInput(f.fake, { op: "f000000000000006", form: { ...FORM, name: "Nobody", role: "Nobody", template: undefined, copyOf: "nosuch" } }));
  assert.deepEqual(b, { op: "f000000000000006", ok: false, code: "failed" });
  // template wins over copyOf
  f.fake.templateState.builtins[0] = { ...f.fake.templateState.builtins[0]!, access: "write" as const, thinking: "medium" as const };
  const c = await f.ops.add(addInput(f.fake, { op: "f000000000000007", form: { ...FORM, name: "template one", role: "Researcher", template: "frontend", copyOf: "frontend" } }));
  assert.equal(c.ok, true);
  const made = (f.store.read("shop") as { record: TeamRecord }).record.members.find((m) => m.name === "template one");
  assert.equal(made?.access, "write");
  assert.equal(made?.thinking, "medium");
});

test("[lc94-p5c] r9 edits: editing the model back cancels a waiting switch; former conversation path comes from the record", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  // add a sessionFile path in the home sessions root
  const sf = join(f.fake.home, ".pi", "agent", "sessions", "shop", "frontend.jsonl");
  mkdirSync(join(f.fake.home, ".pi", "agent", "sessions", "shop"), { recursive: true, mode: 0o700 });
  writeFileSync(sf, "{}\n");
  f.fake.sessionFiles["w1:p7"] = sf;
  // pending switch: editing back to the running model cancels it
  let cancelled: unknown;
  const ops2 = createMemberOps({
    hub: f.fake.hub, store: f.store, teamsDir: f.fake.teamsDir, cfg: { teamSetupDir: f.fake.setup, sessionPath: "/usr/bin:/bin", herdrBin: "/bin/true", teamAgentCap: 30 },
    catalog: async () => f.fake.catalog, models: { get: async () => ({ state: "ok" as const, at: f.fake.modelAt, list: MODEL_LIST }) },
    templates: { state: async () => f.fake.templateState },
    modelLink: {
      get: async () => ({ ok: true as const, state: { link: "a".repeat(32), session: null, current: f.fake.liveModel, thinking: "high" as const, busy: false, tokens: null, list: MODEL_LIST }, pending: { id: "p1", to: { provider: "anthropic", model: "m" }, when: "settled" as const, at: 1 } }),
      set: async () => {},
      cancel: async (inp: unknown) => { cancelled = inp; return "cancelled" as const; },
    },
    lifecycle: { waitIdle: async () => true, withMutex: async <T>(_n: string, fn: () => Promise<T>) => await fn() },
    audit: { log: () => {} } as unknown as Audit,
    env: { PATH: "/usr/bin:/bin", HOME: f.fake.home }, home: f.fake.home, uid: uid(), now: () => f.fake.clock.t, sleep: async () => {}, confirmMs: 5, pollMs: 1, run: f.fake.run, queueDir: f.fake.queueDir,
  });
  f.fake.liveModel = { provider: "anthropic", model: "m" };
  const rev = revOf(f);
  const r = await ops2.edit({ session: "shop", instance: "abcdef12-123-1", op: "a100000000000001", key: "frontend", rev, patch: { model: "anthropic/m" }, fp: "fp" });
  assert.equal(r.ok, true);
  assert.equal((cancelled as { id?: string } | undefined)?.id, "p1");
  // remove and check the former conversation path
  const fk = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "a100000000000002", key: "frontend", facts: (fk as { facts: string }).facts, mode: "now" });
  const rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.former.find((x) => x.key === "frontend")?.sessionFile, sf);
  assert.deepEqual(await f.ops.formerPath!("shop", "frontend"), { ok: true, path: sf });
  assert.deepEqual(await f.ops.formerPath!("shop", "nosuch"), { ok: false, code: "gone" });
});


// ---------------------------------------------------------------- lc94-p13 addition: offline member removal

test("[lc94-p13] offline member (pane gone or shell without agent) reports gone and removes now even with open started work; queued briefs still need moveTo; unknown/stopped refused", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  // missing recorded pane: positive gone
  delete f.fake.getTree()!.panes["w1:p7"];
  const fg = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(fg.ok, true);
  if (!fg.ok) return;
  assert.equal(fg.status, "gone");
  // open started work is allowed to stay under the former member
  qAssign(f, "bbbbbbb1", "frontend", "lc20");
  const fg2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(fg2.ok, true);
  if (!fg2.ok) return;
  assert.deepEqual(fg2.openAssignments, ["lc20"]);
  // queued brief without moveTo refuses open_work on a gone member too
  qAdd(f, { id: "bbbbbbb2", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc21" });
  const fq = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9100000000000001", key: "frontend", facts: (fq as { facts: string }).facts, mode: "now" })).code, "open_work");
  // with moveTo: gone member removed even with open assignment; assignment stays under former key, brief moves
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9100000000000002", key: "frontend", facts: (fq as { facts: string }).facts, mode: "now", moveTo: "backend" });
  assert.deepEqual(r, { op: "9100000000000002", ok: true, key: "frontend" });
  const rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.some((m) => m.key === "frontend"), false);
  assert.equal(rec.former.some((m) => m.key === "frontend"), true);
  assert.equal(rec.history.some((h) => h.kind === "left" && h.key === "frontend"), true);
  const q = qRead(f);
  assert.equal(q.assigns.some((a) => a.worker === "frontend" && a.task === "lc20" && a.doneAt === undefined), true, "open started work stays recorded under the former member");
  assert.equal(openEntries(q, "frontend").length, 0);
  assert.equal(openEntries(q, "backend").length, 1);
  assert.equal(f.fake.runs.some((x) => x.args[0] === "member-remove" && x.args[1] === "frontend"), true);

  // shell pane without an agent is also positive gone
  const g = fixture();
  addOwn(g, ownMember("frontend"));
  g.fake.addPane({ paneId: "w1:p7", tabId: "w1:t7", workspaceId: "w1", status: "idle", cwd: g.fake.proj, title: "shell" });
  const sg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(sg.ok, true);
  if (!sg.ok) return;
  assert.equal(sg.status, "gone");
  const sr = await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9100000000000003", key: "frontend", facts: sg.facts, mode: "now" });
  assert.equal(sr.ok, true);

  // pane with a pi under another name is not positive gone: unknown and refused
  const u = fixture();
  addOwn(u, ownMember("frontend"));
  u.fake.getTree()!.panes["w1:p7"] = { ...u.fake.getTree()!.panes["w1:p7"]!, agent: "pi", agentName: "other" };
  const su = await u.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(su.ok, true);
  if (!su.ok) return;
  assert.equal(su.status, "unknown");
  const ur = await u.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9100000000000004", key: "frontend", facts: su.facts, mode: "now" });
  assert.equal(ur.code, "failed");
  assert.equal(u.fake.runs.length, 0);

  // stopped session refused
  const st = fixture();
  addOwn(st, ownMember("frontend"));
  delete st.fake.getTree()!.panes["w1:p7"];
  const sf = await st.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(sf.ok);
  st.fake.setSessions([{ ...st.fake.hub.sessions()[0]!, state: "stopped" }]);
  const sr2 = await st.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9100000000000005", key: "frontend", facts: (sf as { facts: string }).facts, mode: "now" });
  assert.equal(sr2.ok, false);
  assert.equal(sr2.code, "gone");
});

test("[lc94-p13] when_free on a gone member settles on the next tick (no idle wait), still waiting on a queued brief", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  delete f.fake.getTree()!.panes["w1:p7"];
  const fk = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.equal(fk.ok, true);
  if (!fk.ok) return;
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9200000000000001", key: "frontend", facts: fk.facts, mode: "when_free" });
  assert.equal(r.ok, true);
  // queued brief keeps it: no moveTo on when_free
  qAdd(f, { id: "bbbbbbb3", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc22" });
  await f.ops.settleLeaving!("shop");
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.members.some((m) => m.key === "frontend"), true, "queued brief blocks the settle");
  // drop the queued brief, settle immediately removes without waiting FREE_IDLE_MS
  qAdd(f, { id: "bbbbbbb4", worker: "backend", brief: `${f.fake.proj}/b.md`, task: "lc23" });
  // drop the frontend entry via a drop event
  assert.equal(appendQueue(f.fake.queueDir, "shop", { t: "drop", id: "bbbbbbb3" } as QueueEvent), "ok");
  await f.ops.settleLeaving!("shop");
  const rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.members.some((m) => m.key === "frontend"), false);
  assert.equal(rec.former.some((m) => m.key === "frontend"), true);
});


test("[lc94-p13] internal add (team extras) seeds a missing record from the existing state; a normal add still refuses it", async () => {
  const f = fixture({ withRecord: false, withState: true });
  f.fake.agentUp = true;
  const outside = await f.ops.add(addInput(f.fake, { op: "9300000000000001" }));
  assert.deepEqual(outside, { op: "9300000000000001", ok: false, code: "failed" }, "no record + existing state is still refused outside session.new");
  assert.equal(f.fake.runs.length, 0);
  const r = await f.ops.add(addInput(f.fake, { op: "9300000000000002", internal: true }));
  assert.equal(r.ok, true);
  assert.equal(r.key, "frontend2");
  const rec = (f.store.read("shop") as { record: TeamRecord }).record;
  assert.equal(rec.dir, f.fake.proj);
  assert.equal(rec.members.some((m) => m.key === "backend"), true, "the up script's roles were seeded from state");
  assert.equal(rec.members.some((m) => m.key === "frontend2"), true, "the extra was added on top");
  assert.equal(f.fake.mutexCalls.length, 1, "only the refused normal add went through withMutex; internal runs inside the caller's mutex");
});

// [lc94-r10fix] code-review findings on removal and model edit.
const qSent = (f: ReturnType<typeof fixture>, id: string): void => {
  appendQueue(f.fake.queueDir, "shop", { t: "sent", id, ts: f.fake.clock.t });
};
const qDone = (f: ReturnType<typeof fixture>, task: string, worker: string): void => {
  appendQueue(f.fake.queueDir, "shop", { t: "done", task, worker, by: "worker", ts: f.fake.clock.t });
};
const oldPane = (f: ReturnType<typeof fixture>, pane = "w1:p7"): void => {
  const p = f.fake.getTree()!.panes[pane];
  assert.ok(p !== undefined);
  p.since = f.fake.clock.t - 120_000;
};
const stateFile = (f: ReturnType<typeof fixture>): string => join(f.fake.proj, ".herdr-team", "state.json");
const setStateRole = (f: ReturnType<typeof fixture>, key: string, pane: string, terminal: string): void => {
  const st = JSON.parse(readFileSync(stateFile(f), "utf8")) as { roles: Record<string, { pane: string; terminal: string }> };
  st.roles[key] = { pane, terminal };
  writeFileSync(stateFile(f), JSON.stringify(st));
};

test("[lc94-r10fix] P1-1 an untitled SENT brief without done counts as open work in facts, remove and settle", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  oldPane(f);
  qAdd(f, { id: "aaaaaa11", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc12" });
  qSent(f, "aaaaaa11");
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.deepEqual(c.openAssignments, ["lc12"], "sent undone brief is open work");
  assert.deepEqual(c.queuedBriefs, [], "sent is not queued");
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "open_work");
  assert.equal(removes(f).length, 0);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde1", key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  await f.ops.settleLeaving!("shop");
  assert.equal(removes(f).length, 0, "settle does not remove while the sent brief is undone");
  assert.equal(memberIn(f, "frontend")?.state, "leaving");
  qDone(f, "lc12", "frontend");
  await f.ops.settleLeaving!("shop");
  assert.equal(removes(f).length, 1);
});

test("[lc94-r10fix] P1-2 settleLeaving re-reads the record, tree, gate and queue under the mutex before the script", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  let hit = false;
  f.fake.catalogHook = async () => { hit = true; await hold; return CATALOG; };
  const settling = f.ops.settleLeaving!("shop");
  await wait(() => hit);
  const kept = await f.ops.keep({ session: "shop", op: "0123456789abcde2", key: "frontend" });
  assert.equal(kept.ok, true);
  release();
  await settling;
  assert.equal(removes(f).length, 0, "Cancel removal won the race: no member-remove script runs");
  assert.equal(memberIn(f, "frontend")?.state, "active");
});

test("[lc94-r10fix] P1-3 model edit of a working member and working lead still schedules the live switch", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  const before = (f.store.read("shop") as { record: TeamRecord }).record;
  const parsed = parseRecord({
    ...before,
    members: before.members.map((m) => (m.key === "backend" ? { ...m, model: "anthropic/old" } : m)),
  });
  assert.ok(parsed);
  assert.ok(f.store.write(parsed!).ok);
  f.fake.liveModel = { provider: "anthropic", model: "old" };
  f.fake.getTree()!.panes["w1:p2"]!.status = "working";
  const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "backend", rev: revOf(f), patch: { model: "anthropic/m" }, fp: "fp" });
  assert.equal(r.ok, true);
  assert.equal(f.fake.modelSetCalls.length, 1);
  assert.equal((f.fake.modelSetCalls[0] as { when?: string }).when, "settled");
  f.fake.getTree()!.panes["w1:p1"]!.status = "working";
  const r2 = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde3", key: "lead", rev: revOf(f), patch: { model: "anthropic/m" }, fp: "fp" });
  assert.deepEqual(r2, { op: "0123456789abcde3", ok: true, key: "lead" });
  assert.equal(f.fake.modelSetCalls.length, 2);
});

test("[lc94-r10fix] P2-4 an unreadable queue is not empty: check/remove fail and settle skips", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  mkdirSync(join(f.fake.queueDir, "shop.jsonl"), { recursive: true, mode: 0o700 });
  const c2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.deepEqual(c2, { t: "member.facts", session: "shop", key: "frontend", ok: false, code: "failed" });
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde4", key: "frontend", facts: c.facts, mode: "now" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "failed");
  await f.ops.settleLeaving!("shop");
  assert.equal(removes(f).length, 0, "settle does nothing with an unreadable queue");
  assert.equal(memberIn(f, "frontend")?.state, "leaving");
});

test("[lc94-r10fix] P2-5/P2-6 titled queued briefs are not open work; moveTo keeps metadata and survives a script refusal", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  qAdd(f, {
    id: "cccccc01", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc30",
    title: "Fix the API", summary: "Small summary", mission: "Core fix", kind: "review", dependsOn: ["lc00"],
  });
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.deepEqual(c.queuedBriefs, ["lc30"]);
  assert.deepEqual(c.openAssignments, [], "a queued titled brief is not also open work");
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now", moveTo: "backend" });
  assert.equal(r.ok, true);
  assert.equal(openEntries(qRead(f), "frontend").length, 0);
  const moved = openEntries(qRead(f), "backend");
  assert.equal(moved.length, 1);
  assert.equal(moved[0]!.task, "lc30");
  const a = qRead(f).assigns.find((x) => x.worker === "backend" && x.task === "lc30");
  assert.ok(a);
  assert.equal(a.title, "Fix the API");
  assert.equal(a.summary, "Small summary");
  assert.equal(a.mission, "Core fix");
  assert.equal(a.kind, "review");
  assert.deepEqual(a.dependsOn, ["lc00"]);

  const g = fixture();
  addOwn(g, ownMember("frontend"));
  qAdd(g, { id: "cccccc02", worker: "frontend", brief: `${g.fake.proj}/b.md`, task: "lc31", title: "Do not lose" });
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  g.fake.removeResult = { code: 1 };
  const rg = await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "now", moveTo: "backend" });
  assert.equal(rg.ok, false);
  assert.equal(rg.code, "failed");
  assert.equal(openEntries(qRead(g), "frontend").some((e) => e.task === "lc31"), true, "briefs stay with the member when the script refuses");
  assert.equal(openEntries(qRead(g), "backend").length, 0);

  const h = fixture();
  addOwn(h, ownMember("frontend"));
  const ch = await h.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(ch.ok);
  const rh = await h.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: ch.facts, mode: "when_free", moveTo: "backend" });
  assert.equal(rh.ok, false, "when_free with moveTo is refused");
  assert.equal(removes(h).length, 0);
});

test("[lc94-r10fix] P2-7 a removal that cannot finish backs off (1, 2, 5 min) and audits only result changes", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  f.fake.removeResult = { code: 1 };
  const audits = () => f.fake.auditLines.filter((l) => l.event === "member_remove");
  const base = audits().length; // the member.remove op itself audited ok
  const n = () => removes(f).length;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 1);
  assert.equal(audits().length, base + 1);
  assert.equal(audits().at(-1)!.fields.result, "failed");
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 1, "in backoff");
  f.fake.clock.t += 60_001;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 2);
  assert.equal(audits().length, base + 1, "same result is not audited again");
  f.fake.clock.t += 60_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 2, "still inside the 2 min backoff");
  f.fake.clock.t += 60_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 3);
  f.fake.clock.t += 299_999;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 3, "still inside the 5 min backoff");
  assert.equal(audits().length, base + 1);
  f.fake.clock.t += 1;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 4);
  f.fake.removeResult = { code: 75 };
  f.fake.clock.t += 300_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 5);
  assert.equal(audits().length, base + 2);
  assert.equal(audits().at(-1)!.fields.result, "busy");
  f.fake.removeResult = {};
  f.fake.clock.t += 300_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 6);
  assert.equal(audits().length, base + 3);
  assert.equal(audits().at(-1)!.fields.result, "ok");
  assert.equal(memberIn(f, "frontend"), undefined);
  assert.equal((f.store.read("shop") as { record: TeamRecord }).record.former.some((x) => x.key === "frontend"), true);
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 6);
});

test("[lc94-r10fix] P2-8/N6 the former session path is claimed before the script closes the pane and only when unique", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const sf = join(f.fake.home, ".pi", "agent", "sessions", "shop", "frontend.jsonl");
  mkdirSync(join(f.fake.home, ".pi", "agent", "sessions", "shop"), { recursive: true, mode: 0o700 });
  writeFileSync(sf, "{}\n");
  f.fake.sessionFiles["w1:p7"] = sf;
  const orig = f.fake.hub.agentSessionPath!;
  f.fake.hub.agentSessionPath = (s, p, i) => (f.fake.getTree()?.panes[p] === undefined ? undefined : orig(s, p, i));
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  f.fake.onRun = (o) => { if (o.args[0] === "member-remove") delete f.fake.getTree()!.panes["w1:p7"]; };
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now" });
  assert.equal(r.ok, true);
  const former = (f.store.read("shop") as { record: TeamRecord }).record.former.find((x) => x.key === "frontend");
  assert.equal(former?.sessionFile, sf, "the session path read before the pane closed is recorded");

  const g = fixture();
  addOwn(g, ownMember("frontend"));
  setStateRole(g, "frontend", "w1:p7", "term_e");
  g.fake.sessionFiles["w1:p7"] = sf;
  g.fake.sessionFiles["w1:p9"] = sf; // another live pane claims the same session file
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  const rg = await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "now" });
  assert.equal(rg.ok, true);
  const fg = (g.store.read("shop") as { record: TeamRecord }).record.former.find((x) => x.key === "frontend");
  assert.equal(fg?.sessionFile, undefined, "a duplicated claim is never recorded");
});

test("[lc94-r10fix] N1 settleLeaving runs no script without a trusted gate and state", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.equal((await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" })).ok, true);
  f.fake.catalog = null;
  await f.ops.settleLeaving!("shop");
  assert.equal(removes(f).length, 0, "no catalogue: no settle");
  assert.equal(memberIn(f, "frontend")?.state, "leaving");

  const g = fixture();
  addOwn(g, ownMember("frontend"));
  oldPane(g);
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  assert.equal((await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "when_free" })).ok, true);
  rmSync(stateFile(g));
  await g.ops.settleLeaving!("shop");
  assert.equal(removes(g).length, 0, "missing state.json: no settle");
  assert.equal(memberIn(g, "frontend")?.state, "leaving");
});

test("[lc94-r10fix] N3 restart of a foreign member is refused before any relaunch script", async () => {
  const f = fixture();
  addOwn(f, { ...ownMember("arch"), foreign: true } as Member, "x");
  const p = f.fake.getTree()!.panes["w1:p7"]!;
  delete p.agent;
  delete p.agentName;
  delete p.status;
  const r = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "arch" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "failed");
  assert.equal(f.fake.runs.filter((x) => x.args[0] === "relaunch").length, 0);
});

test("[lc94-r10fix] N4 no recorded terminal is never matched by name (activate and model edit)", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  f.fake.getTree()!.panes["w1:p2"]!.status = "working";
  const r = await f.ops.activate({ session: "shop", instance: "abcdef12-123-1", op: OP });
  assert.equal(r.ok, true);
  assert.deepEqual((r as { activated?: string[] }).activated, ["lead"]);
  assert.deepEqual((r as { waiting?: string[] }).waiting, ["backend", "frontend"]);
  f.fake.liveModel = { provider: "anthropic", model: "old" };
  const ed = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde5", key: "frontend", rev: revOf(f), patch: { model: "anthropic/m" }, fp: "fp" });
  assert.equal(ed.ok, true);
  assert.equal(f.fake.modelSetCalls.length, 0, "no recorded terminal: no live switch by name");
  // positive control: a recorded terminal matching the pane activates
  const g = fixture();
  addOwn(g, ownMember("frontend"));
  setStateRole(g, "frontend", "w1:p7", "term_e");
  g.fake.getTree()!.panes["w1:p2"]!.status = "working";
  const rg = await g.ops.activate({ session: "shop", instance: "abcdef12-123-1", op: OP });
  assert.equal(rg.ok, true);
  assert.deepEqual((rg as { activated?: string[] }).activated, ["lead", "frontend"]);
  assert.deepEqual((rg as { waiting?: string[] }).waiting, ["backend"]);
});

test("[lc94-r10fix] N5 a record pane that disagrees with state.json is unknown, and no pane id is never gone", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p8", "term_e");
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.equal(c.status, "unknown");
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "failed");

  const g = fixture();
  addOwn(g, ownMember("frontend"));
  const cur = (g.store.read("shop") as { record: TeamRecord }).record;
  const members = cur.members.map((m) => {
    if (m.key !== "frontend") return m;
    const { pane: _pane, tab: _tab, ...rest } = m;
    return rest as Member;
  });
  const parsed = parseRecord({ ...cur, members });
  assert.ok(parsed);
  assert.ok(g.store.write(parsed!).ok);
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  assert.equal(cg.status, "unknown", "no recorded pane id is never gone");
  const rg = await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "now" });
  assert.equal(rg.ok, false);
  assert.equal(rg.code, "failed");
});

test("[lc94-r10fix] r9-13 set-model failures are reported truthfully and relaunch failures map to failed/busy/failed", async () => {
  for (const other of [{ code: 1 }, { code: null, timedOut: true }] as Array<Partial<RunResult>>) {
    const f = fixture();
    addOwn(f, ownMember("frontend"));
    const before = (f.store.read("shop") as { record: TeamRecord }).record;
    const parsed = parseRecord({ ...before, members: before.members.map((m) => (m.key === "backend" ? { ...m, model: "anthropic/old" } : m)) });
    assert.ok(parsed);
    assert.ok(f.store.write(parsed!).ok);
    f.fake.liveModel = { provider: "anthropic", model: "old" };
    f.fake.otherResult = other;
    const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "backend", rev: revOf(f), patch: { model: "anthropic/m" }, fp: "fp" });
    assert.equal(r.ok, true);
    assert.equal(memberIn(f, "backend")?.model, "anthropic/m");
    assert.equal(f.fake.runs.some((x) => x.args[0] === "set-model"), true);
    assert.equal(f.fake.modelSetCalls.length, 1, "live switch still attempted after a failed set-model");
  }
  for (const [other, expected] of [[{ code: 1 }, "failed"], [{ code: 75 }, "busy"], [{ code: null, timedOut: true }, "failed"]] as Array<[Partial<RunResult>, string]>) {
    const f = fixture();
    addOwn(f, ownMember("frontend"));
    const p = f.fake.getTree()!.panes["w1:p7"]!;
    delete p.agent;
    delete p.agentName;
    delete p.status;
    f.fake.otherResult = other;
    const r = await f.ops.restart({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend" });
    assert.equal(r.ok, false);
    assert.equal(r.code, expected);
    assert.equal(f.fake.runs.some((x) => x.args[0] === "relaunch"), true);
  }
});


test("[lc94-p16] instructions proof: in_use, next_task, not_confirmed, unknown absent, lead with rules, working event refresh", async () => {
  const f = fixture();
  const st0 = async () => (await f.ops.getState("shop")).members.find((m) => m.key === "backend");
  // link reports current rev proved -> in_use
  f.fake.member = { key: "backend", promptRev: 0, rosterRev: 1, applied: true };
  assert.equal((await st0())?.instructions, "in_use");
  // key mismatch or newer rev: unknown, never guessed
  f.fake.member = { key: "frontend", promptRev: 0, rosterRev: 1, applied: true };
  assert.equal("instructions" in (await st0())!, false);
  f.fake.member = { key: "backend", promptRev: 5, rosterRev: 1, applied: true };
  assert.equal("instructions" in (await st0())!, false);

  // older rev -> next_task; current rev loaded but not run yet -> next_task
  const bump = (rev: number, leadRules?: boolean) => {
    const r = parseRecord({ ...(f.store.read("shop") as { record: TeamRecord }).record,
      ...(leadRules !== undefined ? { lead: { ...(f.store.read("shop") as { record: TeamRecord }).record.lead, rules: leadRules } } : {}),
      members: (f.store.read("shop") as { record: TeamRecord }).record.members.map((m) => m.key === "backend" ? { ...m, promptRev: rev } : m) })!;
    assert.ok(f.store.write(r).ok);
  };
  bump(2);
  f.fake.member = { key: "backend", promptRev: 1, rosterRev: 2, applied: true };
  assert.equal((await st0())?.instructions, "next_task");
  f.fake.member = { key: "backend", promptRev: 2, rosterRev: 2, applied: false };
  assert.equal((await st0())?.instructions, "next_task", "loaded current rev but not run yet");

  // when it starts working with applied false, the hub event refreshes the proof -> not_confirmed and pushes
  const pushes: Array<string | undefined> = [];
  const off = f.ops.subscribe("shop", (st) => { const m = st.members.find((x) => x.key === "backend"); if (m !== undefined) pushes.push(m.instructions); });
  await wait(() => pushes.length > 0);
  pushes.length = 0;
  f.fake.getTree()!.panes["w1:p2"]!.status = "working";
  f.fake.emitTree();
  await wait(() => pushes.includes("not_confirmed"));
  assert.equal((await st0())?.instructions, "not_confirmed");
  // proof passes on the next ask -> in_use
  f.fake.member = { key: "backend", promptRev: 2, rosterRev: 2, applied: true };
  assert.equal((await st0())?.instructions, "in_use");
  off();

  // lead: included only where it has a role text (rules true), through the same proof
  f.fake.member = { key: "lead", promptRev: 0, rosterRev: 2, applied: true };
  bump(2, false);
  assert.equal("instructions" in (await f.ops.getState("shop")).lead!, false);
  bump(2, true);
  assert.equal((await f.ops.getState("shop")).lead!.instructions, "in_use");
  f.fake.member = { key: "lead", promptRev: 0, rosterRev: 2, applied: false };
  assert.equal((await f.ops.getState("shop")).lead!.instructions, "next_task");
  fetch: { /* no network */ }
});


test("[lc94-p16] after an edit the push updates to next_task; an unreadable link is unknown (absent), never stale", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 2, applied: true };
  const seen: Array<string | undefined> = [];
  const off = f.ops.subscribe("shop", (st) => {
    const m = st.members.find((x) => x.key === "frontend");
    if (m !== undefined) seen.push(m.instructions);
  });
  await wait(() => seen.includes("in_use"));
  seen.length = 0;
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 2, applied: true };
  const r = await f.ops.edit({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", rev: revOf(f), patch: { text: "New instructions" } });
  assert.equal(r.ok, true);
  await wait(() => seen.includes("next_task"));
  assert.ok(f.fake.linkCalls.length >= 2, "proof refreshed after the operation");
  f.fake.linkFail = true;
  const st = await f.ops.getState("shop");
  assert.equal("instructions" in st.members.find((m) => m.key === "frontend")!, false);
  off();
});



test("[lc94-r13fix] T2: a busy script refusal (exit 75) for a member without pi is retried on the next tick", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  const p = f.fake.getTree()!.panes["w1:p7"]!;
  delete p.agent;
  delete p.agentName;
  delete p.status;
  f.fake.removeResult = { code: 75 };
  const n = () => removes(f).length;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 1);
  assert.equal(memberIn(f, "frontend")?.state, "leaving");
  f.fake.clock.t += 60_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 2, "exit 75 (team busy) does not stop the automatic removal");
});

test("[lc94-r12fix S4] one script refusal for a member without pi stops automatic retries until remove or keep", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  oldPane(f);
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const wf = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "when_free" });
  assert.equal(wf.ok, true);
  const p = f.fake.getTree()!.panes["w1:p7"]!;
  delete p.agent;
  delete p.agentName;
  delete p.status;
  f.fake.removeResult = { code: 1 };
  const n = () => removes(f).length;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 1);
  assert.equal(memberIn(f, "frontend")?.state, "leaving");
  const audits = () => f.fake.auditLines.filter((l) => l.event === "member_remove");
  const baseAudits = audits().length - 1;
  assert.equal(audits().at(-1)?.fields.result, "failed");
  f.fake.clock.t += 10 * 60_000;
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 1, "no automatic retry after one refusal without pi");
  assert.equal(audits().length, baseAudits + 1);
  // the owner acts again: remove resets the stop, and a later settle may retry
  const c2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c2.ok);
  assert.equal(c2.status, "gone");
  const again = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde2", key: "frontend", facts: c2.facts, mode: "when_free" });
  assert.equal(again.ok, true);
  f.fake.removeResult = {};
  await f.ops.settleLeaving!("shop");
  assert.equal(n(), 2);
  assert.equal(memberIn(f, "frontend"), undefined);

  // keep followed by a fresh when_free also clears the stop
  const g = fixture();
  addOwn(g, ownMember("frontend"));
  setStateRole(g, "frontend", "w1:p7", "term_e");
  oldPane(g);
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  assert.equal((await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "when_free" })).ok, true);
  const pg = g.fake.getTree()!.panes["w1:p7"]!;
  delete pg.agent;
  delete pg.agentName;
  delete pg.status;
  g.fake.removeResult = { code: 1 };
  await g.ops.settleLeaving!("shop");
  assert.equal(removes(g).length, 1);
  assert.equal((await g.ops.keep({ session: "shop", op: "0123456789abcde3", key: "frontend" })).ok, true);
  const cg2 = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg2.ok);
  assert.equal((await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "0123456789abcde4", key: "frontend", facts: cg2.facts, mode: "when_free" })).ok, true);
  g.fake.removeResult = {};
  await g.ops.settleLeaving!("shop");
  assert.equal(removes(g).length, 2);
  assert.equal(memberIn(g, "frontend"), undefined);
});

test("[lc94-r12fix S6] in_use is refreshed on the next working transition and dropped when the pane has no matching pi", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  const seen: Array<string | undefined> = [];
  const off = f.ops.subscribe("shop", (st) => {
    const m = st.members.find((x) => x.key === "frontend");
    if (m !== undefined) seen.push(m.instructions);
  });
  await wait(() => seen.includes("in_use"));
  seen.length = 0;

  // still in_use from the cache; it starts working with applied false -> refreshed to not_confirmed
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: false };
  f.fake.getTree()!.panes["w1:p7"]!.status = "working";
  f.fake.emitTree();
  await wait(() => seen.includes("not_confirmed"));

  // only the transition into working refreshes: a repeated tree event with the same working status does not
  const calls = f.fake.linkCalls.length;
  seen.length = 0;
  f.fake.emitTree();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.fake.linkCalls.length, calls, "no refresh without a transition into working");
  assert.equal(seen.length, 0);

  // back to in_use, then the pane stops being a matching pi -> cached proof entry is deleted and pushed
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  f.fake.getTree()!.panes["w1:p7"]!.status = "idle";
  f.fake.emitTree();
  f.fake.getTree()!.panes["w1:p7"]!.status = "working";
  f.fake.emitTree();
  await wait(() => seen.includes("in_use"));
  seen.length = 0;
  const p = f.fake.getTree()!.panes["w1:p7"]!;
  p.agent = "sh";
  delete p.agentName;
  delete p.status;
  f.fake.emitTree();
  await wait(() => seen.includes(undefined));
  assert.equal("instructions" in (await f.ops.getState("shop")).members.find((m) => m.key === "frontend")!, false);
  off();
});

test("[lc94-r12fix S7] getState answers from the proof cache while a link hangs and pushes after the refresh", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  const seen: Array<string | undefined> = [];
  const off = f.ops.subscribe("shop", (st) => {
    const m = st.members.find((x) => x.key === "frontend");
    if (m !== undefined) seen.push(m.instructions);
  });
  await wait(() => seen.includes("in_use"));
  seen.length = 0;
  let release!: () => void;
  f.fake.linkHold = new Promise<void>((r) => { release = r; });
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: false };
  const race = await Promise.race([
    f.ops.getState("shop").then((s) => ({ kind: "state" as const, s })),
    new Promise<{ kind: "slow" }>((r) => setTimeout(() => r({ kind: "slow" }), 250)),
  ]);
  if (race.kind === "slow") release();
  assert.equal(race.kind, "state", "members.state is answered from the cache while a link call hangs");
  if (race.kind === "state") {
    assert.equal(race.s.members.find((m) => m.key === "frontend")?.instructions, "in_use", "the cached proof is served at once");
  }
  release();
  await wait(() => seen.includes("next_task"));
  off();
});

test("[lc94-r12fix R1] a successful proof clears the ran mark so a reload at the same rev is next_task", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: false };
  const seen: Array<string | undefined> = [];
  const off = f.ops.subscribe("shop", (st) => {
    const m = st.members.find((x) => x.key === "frontend");
    if (m !== undefined) seen.push(m.instructions);
  });
  await wait(() => seen.includes("next_task"));
  f.fake.getTree()!.panes["w1:p7"]!.status = "working";
  f.fake.emitTree();
  await wait(() => seen.includes("not_confirmed"));
  // proof passes at the current rev -> in_use and the ran mark is cleared
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  await f.ops.getState("shop");
  await wait(() => seen.includes("in_use"));
  seen.length = 0;
  // idle + applied:false at the same rev (e.g. /reload or restart bind) -> apply with the next task, not not_confirmed
  f.fake.getTree()!.panes["w1:p7"]!.status = "idle";
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: false };
  await f.ops.getState("shop");
  await wait(() => seen.includes("next_task"));
  assert.equal(seen.includes("not_confirmed"), false);
  off();
});

test("[lc94-r12fix R4] getState notifies after computeManageable stored the refusal code", async () => {
  // record exists: gate refusal (no catalogue) + a fast proof refresh must not push manageable true
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  f.fake.catalog = null;
  f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  const seen: unknown[] = [];
  const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
  await wait(() => seen.length > 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.at(-1), "failed", "record + gate refusal: the last pushed state keeps the refusal code");
  off();

  // no record: cached proof refresh after the record vanishes + gate refusal (one pi pane, no catalogue)
  const g = fixture();
  addOwn(g, ownMember("frontend"));
  setStateRole(g, "frontend", "w1:p7", "term_e");
  g.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
  const seenG: unknown[] = [];
  const offG = g.ops.subscribe("shop", (st) => seenG.push(st.manageable));
  await wait(() => g.fake.linkCalls.length >= 1);
  await new Promise((r) => setTimeout(r, 20));
  const tree = g.fake.getTree()!;
  for (const pane of Object.keys(tree.panes)) if (pane !== "w1:p1") delete tree.panes[pane];
  g.fake.catalog = null;
  assert.equal(g.store.deleteRecord("shop", g.fake.proj).ok, true);
  seenG.length = 0;
  await g.ops.getState("shop");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seenG.at(-1), "failed", "no record + gate refusal: the last pushed state is the refusal code");
  offG();
});

test("[lc94-p25] a getState that finishes after a newer one neither stores nor pushes its old manageable", async () => {
  // with a proof the late call pushes through notify, without one through the subscriber's first answer
  for (const proof of [true, false]) {
    const f = fixture();
    addOwn(f, ownMember("frontend"));
    setStateRole(f, "frontend", "w1:p7", "term_e");
    if (proof) f.fake.member = { key: "frontend", promptRev: 1, rosterRev: 1, applied: true };
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let calls = 0;
    f.fake.catalogHook = async () => { if (++calls > 1) return null; await held; return CATALOG; };
    const seen: unknown[] = [];
    const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
    await wait(() => calls === 1);
    await new Promise((r) => setImmediate(r)); // the first proof refresh is all microtasks
    const tree = f.fake.getTree()!;
    for (const pane of Object.keys(tree.panes)) if (pane !== "w1:p1") delete tree.panes[pane];
    assert.equal(f.store.deleteRecord("shop", f.fake.proj).ok, true);
    assert.equal((await f.ops.getState("shop")).manageable, "failed");
    await new Promise((r) => setImmediate(r)); // and its push
    const before = seen.length;
    release(); // the older call now finishes with what it saw before the record was gone
    await wait(() => seen.length > before);
    assert.deepEqual(seen.filter((m) => m !== "failed"), [], `proof ${proof}: nothing stale is pushed`);
    off();
  }
});

test("[lc109] subscribe sends the fresh state when seq moved while getState ran", async () => {
  const f = fixture();
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let calls = 0;
  f.fake.catalogHook = async () => { calls++; if (calls === 1) { await held; return null; } return CATALOG; };
  const seen: unknown[] = [];
  const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
  await wait(() => calls === 1);
  f.ops.notifyChange!("shop");
  assert.equal(seen.length >= 1, true, "the notify pushed its fast state");
  release();
  await wait(() => seen.includes("failed"), 1000);
  assert.equal(seen.at(-1), "failed", "the fresh manageable is sent after the sequence moved");
  off();
});

test("[lc109] refreshWatched sends the fresh state when seq moved while getState ran", async () => {
  const f = fixture();
  const seen: unknown[] = [];
  const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
  await wait(() => seen.length >= 1);
  assert.equal(seen.at(-1), true);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let calls = 0;
  f.fake.catalogHook = async () => { calls++; await held; return null; };
  const kept = f.ops.keep({ session: "shop", op: "c000000000000001", key: "backend" });
  await wait(() => calls === 1);
  f.ops.notifyChange!("shop");
  release();
  await kept;
  await wait(() => seen.includes("failed"), 1000);
  assert.equal(seen.at(-1), "failed", "refreshWatched pushes the fresh state after the sequence moved");
  off();
});

test("[lc109 2a] subscribe catch-up keeps a fresh busy manageable", async () => {
  const f = fixture();
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let reached = false;
  f.fake.waitIdleHook = async () => { reached = true; await held; return false; };
  const seen: unknown[] = [];
  const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
  await wait(() => reached);
  f.ops.notifyChange!("shop");
  assert.equal(seen.includes(true), true, "the notify pushed the fast record state");
  release();
  await wait(() => seen.includes("busy"), 1000);
  assert.equal(seen.at(-1), "busy", "the fresh busy manageable reaches the subscriber");
  off();
});

test("[lc109 2a] refreshWatched catch-up keeps a fresh busy manageable", async () => {
  const f = fixture();
  const seen: unknown[] = [];
  const off = f.ops.subscribe("shop", (st) => seen.push(st.manageable));
  await wait(() => seen.length >= 1);
  assert.equal(seen.at(-1), true);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let reached = false;
  f.fake.waitIdleHook = async () => { reached = true; await held; return false; };
  const kept = f.ops.keep({ session: "shop", op: "c000000000000002", key: "backend" });
  await wait(() => reached);
  f.ops.notifyChange!("shop");
  release();
  await kept;
  await wait(() => seen.includes("busy"), 1000);
  assert.equal(seen.at(-1), "busy", "refreshWatched pushes the fresh busy manageable");
  off();
});

test("[lc94-p25] a late link reply of an older proof refresh changes nothing a newer one decided", async () => {
  for (const late of ["unapplied", "failed", "pane gone"] as const) {
    const f = fixture();
    addOwn(f, ownMember("frontend"));
    setStateRole(f, "frontend", "w1:p7", "term_e");
    const reply = (applied: boolean) => ({ key: "frontend", promptRev: 1, rosterRev: 1, applied });
    let release!: () => void;
    f.fake.linkHold = new Promise<void>((r) => { release = r; });
    const seen: Array<string | undefined> = [];
    const off = f.ops.subscribe("shop", (st) => seen.push(st.members.find((m) => m.key === "frontend")?.instructions));
    await wait(() => f.fake.linkCalls.length >= 2); // the older refresh asks both members and waits
    f.fake.linkHold = undefined;
    if (late === "pane gone") {
      f.fake.getTree()!.panes["w1:p7"]!.agentName = "someone-else";
      f.fake.emitTree();
    } else {
      f.fake.member = reply(true);
      await f.ops.getState("shop");
    }
    await new Promise((r) => setImmediate(r)); // the newer answer has landed
    f.fake.member = reply(late !== "unapplied");
    f.fake.linkFail = late === "failed";
    release();
    await new Promise((r) => setImmediate(r)); // and now the older one, all microtasks
    f.ops.notifyChange!("shop"); // shows the stored proof without asking the link again
    assert.equal(seen.at(-1), late === "pane gone" ? undefined : "in_use", late);
    off();
  }
});

test("[lc94-r12fix S8] proof subscription only with a record and ends when the record or session is gone", async () => {
  const noRec = fixture({ withRecord: false });
  await noRec.ops.getState("shop");
  assert.equal(noRec.fake.treeSubCount(), 0, "no record: no proof subscription");

  const f = fixture();
  await f.ops.getState("shop");
  assert.equal(f.fake.treeSubCount(), 1);
  assert.equal(f.store.deleteRecord("shop", f.fake.proj).ok, true);
  await f.ops.getState("shop");
  assert.equal(f.fake.treeSubCount(), 0, "record gone: unsubscribed");

  const g = fixture();
  await g.ops.getState("shop");
  assert.equal(g.fake.treeSubCount(), 1);
  g.fake.setSessions([]);
  await g.ops.getState("shop");
  assert.equal(g.fake.treeSubCount(), 0, "session gone: unsubscribed");

  const h = fixture();
  await h.ops.getState("shop");
  assert.equal(h.fake.treeSubCount(), 1);
  assert.equal(h.store.deleteRecord("shop", h.fake.proj).ok, true);
  h.fake.emitTree();
  await wait(() => h.fake.treeSubCount() === 0);

  const k = fixture();
  await k.ops.getState("shop");
  assert.equal(k.fake.treeSubCount(), 1);
  k.fake.setSessions([{ name: "shop", state: "stopped", directory: k.fake.proj, counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } }]);
  k.fake.emitDisconnected();
  await wait(() => k.fake.treeSubCount() === 0);

  const m = fixture();
  await m.ops.getState("shop");
  assert.equal(m.fake.treeSubCount(), 1);
  m.fake.setSessions([]);
  m.fake.emitList();
  await wait(() => m.fake.treeSubCount() === 0);
});

test("[lc94-r11fix F6] no recorded terminal is never matched by name: check reports unknown, a gone pane still gone", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend")); // state.json has no frontend role/terminal
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.equal(c.status, "unknown", "pane matched only by name is not confirmed without a recorded terminal");
  delete f.fake.getTree()!.panes["w1:p7"];
  const gone = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(gone.ok);
  assert.equal(gone.status, "gone", "a really gone pane is still positive gone");
});

test("[lc94-r11fix F5] internal add accepts a signal and a bounded deadline; abort stops the script and a pre-aborted signal starts nothing", async () => {
  const f = fixture();
  f.fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  f.fake.agentUp = true;
  let release!: () => void;
  f.fake.holdAdd = new Promise<void>((r) => { release = r; });
  const ac = new AbortController();
  const p = f.ops.add(addInput(f.fake, { internal: true, signal: ac.signal, deadlineMs: 5000 }));
  await wait(() => f.fake.runs.length === 1);
  assert.equal(f.fake.runs[0]!.deadlineMs, 5000, "deadlineMs is capped by the caller's allowance");
  ac.abort();
  await wait(() => f.fake.abortedRuns.includes("member-add"));
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.code, "start_failed");
  release();

  const g = fixture();
  g.fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  const ac2 = new AbortController();
  ac2.abort();
  const r2 = await g.ops.add(addInput(g.fake, { op: "1111111111111111", internal: true, signal: ac2.signal }));
  assert.equal(r2.ok, false);
  assert.equal(g.fake.runs.length, 0, "an already aborted extra starts no script");

  const h = fixture();
  h.fake.member = { key: "frontend2", promptRev: 1, rosterRev: 2, applied: true };
  h.fake.agentUp = true;
  const r3 = await h.ops.add(addInput(h.fake, { internal: true, deadlineMs: 999_999 }));
  assert.equal(r3.ok, true);
  assert.equal(h.fake.runs[0]!.deadlineMs, 240_000, "never above the normal add deadline");
});


test("[lc94-r11fix P0] removing a member moves a titled brief without dependsOn; the moved line parses and stays open", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  assert.equal(ensureQueueDir(f.fake.queueDir, uid()), "ok");
  const ev = { t: "add" as const, id: "bbbbbbb4", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc20", dir: f.fake.proj, by: "lead" as const, ts: f.fake.clock.t, title: "Feature brief" };
  assert.equal(appendQueue(f.fake.queueDir, "shop", ev), "ok");
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  assert.deepEqual(c.queuedBriefs, ["lc20"]);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now", moveTo: "backend" });
  assert.deepEqual(r, { op: OP, ok: true, key: "frontend" });
  const qr = readQueue(f.fake.queueDir, "shop");
  assert.ok(qr !== undefined && qr.state === "ok");
  assert.equal(qr.q.skipped, 0, "the moved add line is readable");
  assert.equal(openEntries(qr.q, "frontend").length, 0);
  const moved = qr.q.assigns.find((a) => a.worker === "backend" && a.task === "lc20");
  assert.ok(moved !== undefined, "the brief now belongs to the target member");
  assert.equal(moved!.title, "Feature brief");
  assert.deepEqual(moved!.dependsOn, []);
});


test("[lc94-r11fix P2] settleLeaving skips the lifecycle mutex for a member still working or with open work", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend", { state: "leaving" }));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  oldPane(f);
  f.fake.getTree()!.panes["w1:p7"]!.status = "working";
  await f.ops.settleLeaving!("shop");
  assert.deepEqual(f.fake.mutexCalls, [], "working member: cheap checks skip the mutex");
  f.fake.getTree()!.panes["w1:p7"]!.status = "idle";
  qAdd(f, { id: "aaaaaa22", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc21" });
  await f.ops.settleLeaving!("shop");
  assert.deepEqual(f.fake.mutexCalls, [], "queued brief: cheap checks skip the mutex");
  assert.equal(memberIn(f, "frontend")?.state, "leaving");
  assert.equal(removes(f).length, 0);
});


// ---------------------------------------------------------------- lc98-w3a

test("[lc98-w3a] a final-cancelled sent brief is not open work: facts drop it and removal needs no moveTo", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  qAdd(f, { id: "dddddd01", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc40" });
  assert.equal(appendQueue(f.fake.queueDir, "shop", { t: "sent", id: "dddddd01", ts: f.fake.clock.t }), "ok");
  const c1 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c1.ok);
  assert.deepEqual(c1.openAssignments, ["lc40"]);
  assert.deepEqual(c1.queuedBriefs, []);
  assert.equal(appendQueue(f.fake.queueDir, "shop", { t: "cancel", id: "dddddd01", ts: f.fake.clock.t + 1, final: true }), "ok");
  const c2 = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c2.ok);
  assert.deepEqual(c2.openAssignments, [], "closed is not open work");
  assert.deepEqual(c2.queuedBriefs, []);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9200000000000001", key: "frontend", facts: c2.facts, mode: "now" });
  assert.deepEqual(r, { op: "9200000000000001", ok: true, key: "frontend" });
});

test("[lc98-w3a] moveEntries writes replaces:<old entry id> on the new add", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  qAdd(f, { id: "dddddd02", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc41", title: "Move me" });
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: "9200000000000002", key: "frontend", facts: c.facts, mode: "now", moveTo: "backend" });
  assert.equal(r.ok, true);
  const moved = openEntries(qRead(f), "backend")[0]!;
  assert.equal(moved.task, "lc41");
  const lines = readFileSync(join(f.fake.queueDir, "shop.jsonl"), "utf8").split("\n").filter((l) => l !== "");
  const evs = lines.map((l) => parseQueueLine(l)).filter((e) => e !== undefined);
  const newAdd = evs.find((e) => e.t === "add" && e.id === moved.id);
  assert.ok(newAdd !== undefined && newAdd.t === "add");
  assert.equal(newAdd.replaces, "dddddd02");
});

// ---------------------------------------------------------------- lc98-x3 (Sable R3, Remy 6)

test("[lc98-x3] moveTo refuses the whole removal while an assignment of the owner is queued; nothing moves", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  qAdd(f, { id: "cccccc11", worker: "frontend", brief: `${f.fake.proj}/a.md`, task: "lc41", title: "Lead brief" });
  qAdd(f, { id: "cccccc12", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "w12345678-frontend", title: "Owner brief", owner: true, approval: true });
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now", moveTo: "backend" });
  assert.equal(r.code, "open_work");
  assert.equal(removes(f).length, 0, "the pane is not closed");
  assert.equal(openEntries(qRead(f), "frontend").length, 2);
  assert.equal(openEntries(qRead(f), "backend").length, 0);

  // queued while the script ran: still nothing moves
  const g = fixture();
  addOwn(g, ownMember("frontend"));
  setStateRole(g, "frontend", "w1:p7", "term_e");
  qAdd(g, { id: "cccccc13", worker: "frontend", brief: `${g.fake.proj}/a.md`, task: "lc42", title: "Lead brief" });
  const cg = await g.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(cg.ok);
  g.fake.onRun = (o) => {
    if (o.args[0] === "member-remove") qAdd(g, { id: "cccccc14", worker: "frontend", brief: `${g.fake.proj}/b.md`, task: "w87654321-frontend", title: "Owner brief", owner: true });
  };
  const rg = await g.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: cg.facts, mode: "now", moveTo: "backend" });
  assert.equal(rg.code, "open_work");
  assert.equal(openEntries(qRead(g), "frontend").length, 2);
  assert.equal(openEntries(qRead(g), "backend").length, 0);
});

test("[lc98-x3] moveTo keeps parent, revises, priority, now, approval and reviewer - but never the new worker as reviewer", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  qAdd(f, { id: "cccccc21", worker: "frontend", brief: `${f.fake.proj}/a.md`, task: "lc43", title: "Part", parent: "lc40", revises: "aaaaaa99", pri: "high", now: true, approval: true, review: "docs" });
  qAdd(f, { id: "cccccc22", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "lc44", title: "Self review", review: "backend" });
  const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
  assert.ok(c.ok);
  const r = await f.ops.remove({ session: "shop", instance: "abcdef12-123-1", op: OP, key: "frontend", facts: c.facts, mode: "now", moveTo: "backend" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const [part, self] = ["lc43", "lc44"].map((t) => openEntries(qRead(f), "backend").find((e) => e.task === t)!);
  assert.deepEqual(
    { parent: part!.parent, revises: part!.revises, pri: part!.pri, now: part!.now, approval: part!.approval, review: part!.review },
    { parent: "lc40", revises: "aaaaaa99", pri: "high", now: true, approval: true, review: "docs" },
  );
  const a = qRead(f).assigns.find((x) => x.entryId === part!.id)!;
  assert.deepEqual([a.parent, a.approval, a.review], ["lc40", true, "docs"]);
  assert.equal(self!.review, undefined);
});

test("[lc98-x14] member.facts counts the waiting briefs that came from the owner", async () => {
  const f = fixture();
  addOwn(f, ownMember("frontend"));
  setStateRole(f, "frontend", "w1:p7", "term_e");
  const facts = async () => {
    const c = await f.ops.check({ session: "shop", instance: "abcdef12-123-1", key: "frontend" });
    assert.ok(c.ok);
    return c;
  };
  qAdd(f, { id: "cccccc31", worker: "frontend", brief: `${f.fake.proj}/a.md`, task: "lc51", title: "Lead brief" });
  assert.equal((await facts()).ownerBriefs, undefined);
  qAdd(f, { id: "cccccc32", worker: "frontend", brief: `${f.fake.proj}/b.md`, task: "w12345678-frontend", title: "Owner brief", owner: true });
  assert.equal((await facts()).ownerBriefs, 1);
  assert.equal(appendQueue(f.fake.queueDir, "shop", { t: "sent", id: "cccccc32", ts: f.fake.clock.t }), "ok");
  assert.equal((await facts()).ownerBriefs, undefined, "a sent brief is not waiting");
});
