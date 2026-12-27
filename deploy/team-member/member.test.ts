// lc94-p2: the role-text extension against a fake pi and temp dirs (never the real HOME).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "./member.ts";
import { composeAddendum, composeRoster } from "../../src/shared/members.ts";

const put = (file: string, text: string, mode = 0o600): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
};

const record = (cwd: string): any => ({
  v: 1, session: "shop", dir: cwd, prefix: "shop", rev: 7, order: ["frontend", "backend"], sort: "manual",
  lead: { name: "Milo", avatar: "milo", pane: "w1:p1", sessionFile: "/sessions/lead.jsonl", rules: true },
  members: [
    { key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer", access: "write",
      model: "claude-bridge/claude-sonnet-5-6", thinking: "high", prompt: { from: "persona", persona: "frontend-developer" },
      promptRev: 3, pane: "w1:p2", sessionFile: "/sessions/frontend.jsonl", state: "active", joinedAt: 100 },
    { key: "backend", name: "Ben", avatar: "kit", role: "Backend developer", access: "write",
      model: "radius/kimi-k3.1-pro", thinking: "medium", prompt: { from: "own" }, promptRev: 4,
      pane: "w1:p3", sessionFile: "/sessions/backend.jsonl", state: "active", joinedAt: 200 },
  ],
  former: [{ key: "old", name: "Old", avatar: "pearl", role: "Tester", leftAt: 500 }],
  history: [],
});

const PERSONA = "PERSONA line 1\n\nPERSONA line 2  \n";
const OWN = "  OWN role\nwith a blank line\n\n";

function harness(o: { queue?: string; env?: Record<string, string | undefined>; mode?: string; cwd?: string; uid?: number; now?: () => number; withEvents?: boolean; models?: any[]; setModel?: (m: any) => boolean | Promise<boolean>; argv?: readonly string[] } = {}) {
  const root = tmpDir("hw-tm-");
  const home = join(root, "home");
  const teams = join(root, "teams");
  const cwd = join(root, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(teams, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const dirTeam = join(cwd, ".herdr-team");
  mkdirSync(dirTeam, { recursive: true });

  const recFile = join(teams, "shop", "record.json");
  const personaFile = join(home, ".pi", "agent", "agents", "frontend-developer.md");
  const ownFile = join(teams, "shop", "prompts", "backend.md");
  const teamFile = join(dirTeam, "team.md");
  const leadFile = join(dirTeam, "lead.md");
  const projectFile = join(dirTeam, "project.md");
  put(recFile, JSON.stringify(record(cwd), null, 2));
  put(personaFile, PERSONA);
  put(ownFile, OWN);
  put(teamFile, "TEAM RULES \n");
  put(leadFile, "LEAD RULES\n");
  put(projectFile, "  PROJECT RULES\n");

  const handlers = new Map<string, (e: any, ctx: any) => any>();
  const events: any[] = [];
  const names: string[] = [];
  const st = {
    name: undefined as string | undefined,
    sessionFile: "/sessions/frontend.jsonl" as string | undefined,
    prompt: undefined as string | undefined,
    sections: {} as { addendum?: string; team_roster?: string },
    mode: o.mode ?? "tui",
    cwd: o.cwd ?? cwd,
    model: { provider: "fake", id: "b" } as { provider: string; id: string } | undefined,
    thinking: "low",
    tools: ["read", "bash", "edit", "write"] as string[],
    entries: undefined as any[] | undefined,
    modelCalls: [] as Array<{ provider: string; id: string; args: number }>,
    thinkingCalls: [] as string[],
    toolCalls: [] as string[][],
    registered: [] as any[],
  };
  const bus = o.withEvents === false ? undefined : {
    on: (_channel: string, _fn: (d: unknown) => void) => () => {},
    emit: (channel: string, data: unknown) => { if (channel === "herdr:member") events.push(data); },
  };
  const pi: any = {
    on: (ev: string, fn: any) => { handlers.set(ev, fn); },
    getSessionName: () => st.name,
    setSessionName: (n: string) => { st.name = n; names.push(n); },
    getThinkingLevel: () => st.thinking,
    setThinkingLevel: (l: string) => { st.thinkingCalls.push(l); st.thinking = l; },
    registerTool: (t: any) => { st.registered.push(t); },
    getActiveTools: () => st.tools.slice(),
    setActiveTools: (t: string[]) => { st.toolCalls.push(t.slice()); st.tools = t.slice(); },
    async setModel(m: any, ...rest: unknown[]) {
      st.modelCalls.push({ provider: m.provider, id: m.id, args: arguments.length });
      if (o.setModel) { const ok = await o.setModel(m); if (!ok) return false; }
      st.model = { provider: m.provider, id: m.id };
      return true;
    },
    ...(bus ? { events: bus } : {}),
  };
  const models = o.models;
  const ctx = (over: Record<string, unknown> = {}): any => ({
    mode: st.mode,
    cwd: st.cwd,
    get model() { return st.model; },
    thinkingLevel: st.thinking,
    sessionManager: { getSessionFile: () => st.sessionFile, ...(st.entries !== undefined ? { getEntries: () => st.entries } : {}) },
    ...(models ? { modelRegistry: { find: (p: string, id: string) => models.find((m) => m.provider === p && m.id === id) } } : {}),
    getSystemPrompt: () => st.prompt ?? (`BASE${st.sections.addendum !== undefined ? `\n\n${st.sections.addendum}` : ""}`),
    ...over,
  });
  const env = o.env ?? { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p2", HOME: home };
  register(pi, {
    paths: { teams, queue: o.queue ?? join(root, "no-queue") }, env, home,
    ...(o.uid !== undefined ? { uid: o.uid } : {}),
    ...(o.argv !== undefined ? { argv: o.argv } : {}),
    now: o.now ?? (() => 1000),
  });
  const emit = async (ev: string, e?: unknown, c?: unknown): Promise<any> => {
    const h = handlers.get(ev);
    if (!h) return undefined;
    const evt = e !== undefined ? e : ev === "session_start" ? { type: "session_start", reason: "startup" }
      : ev === "before_agent_start" ? { type: "before_agent_start", systemPromptOptions: { sections: st.sections } }
      : { type: ev };
    return await h(evt, c !== undefined ? c : ctx());
  };
  const start = (e: Record<string, unknown> = {}) => emit("session_start", { type: "session_start", reason: "startup", ...e });
  const before = (sections = st.sections, c?: unknown) => emit("before_agent_start", { type: "before_agent_start", systemPromptOptions: { sections } }, c);
  const agent = (c?: unknown) => emit("agent_start", { type: "agent_start" }, c);
  const run = async (c?: unknown) => { await before(st.sections, c); await agent(c); };
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { root, home, teams, cwd, dirTeam, recFile, personaFile, ownFile, teamFile, leadFile, projectFile, st, events, names, handlers, emit, start, before, agent, run, cleanup, record, ctx };
}

test("identity: only a matched tui pane with the right cwd does anything; a name alone is not enough", async () => {
  const h = harness();
  try {
    for (const mode of ["print", "rpc", "json"]) {
      const x = harness({ mode });
      try {
        x.st.name = "shop.frontend";
        await x.start();
        await x.run();
        assert.deepEqual([x.events, x.names, x.st.sections], [[], [], {}], mode);
      } finally { x.cleanup(); }
    }
    // wrong pane with the right name
    const w = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p9", HOME: "" } });
    try {
      w.st.name = "shop.frontend";
      w.st.sessionFile = "/some/other.jsonl";
      await w.start();
      await w.run();
      assert.deepEqual([w.events, w.names, w.st.sections], [[], [], {}]);
    } finally { w.cleanup(); }

    // right pane + name
    const g = harness();
    try {
      g.st.name = "shop.frontend";
      g.st.sessionFile = "/some/other.jsonl";
      await g.start();
      assert.deepEqual(g.events, [{ key: "frontend", promptRev: 3, rosterRev: 7, applied: false }], "loaded on session_start");
      await g.run();
      assert.deepEqual(g.events.at(-1), { key: "frontend", promptRev: 3, rosterRev: 7, applied: true });
    } finally { g.cleanup(); }
  } finally { h.cleanup(); }

  // non-tui: nothing, even with a matching pane and name
  const c = harness({ mode: "print" });
  try {
    c.st.name = "shop.frontend";
    await c.start();
    await c.run();
    assert.deepEqual([c.events, c.names, c.st.sections], [[], [], {}]);
  } finally { c.cleanup(); }

  // invalid env session/pane and mismatched cwd: nothing
  for (const setup of [
    () => { const x = harness({ env: { HERDR_SESSION: "shop" } }); x.st.name = "shop.frontend"; return x; },
    () => { const x = harness({ env: { HERDR_SESSION: "../shop", HERDR_PANE_ID: "w1:p2" } }); return x; },
    () => { const x = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "bad" } }); return x; },
    () => { const x = harness({ cwd: "/elsewhere" }); return x; },
  ]) {
    const x = setup();
    try {
      await x.start();
      await x.run();
      assert.deepEqual([x.events, x.names, x.st.sections], [[], [], {}]);
    } finally { x.cleanup(); }
  }
});

test("identity: session file and previousSessionFile match with the pane; /new restores the name", async () => {
  const h = harness();
  try {
    h.st.name = undefined;
    h.st.sessionFile = "/sessions/frontend.jsonl";
    await h.start({ reason: "resume" });
    assert.deepEqual(h.names, ["shop.frontend"], "B19: a bound member without its name gets it, also on resume");
    assert.equal(h.events.length, 1);
    await h.run();
    assert.equal(h.events.at(-1).key, "frontend");
  } finally { h.cleanup(); }

  const n = harness();
  try {
    n.st.name = undefined;
    n.st.sessionFile = "/sessions/brand-new.jsonl";
    await n.start({ reason: "new", previousSessionFile: "/sessions/frontend.jsonl" });
    assert.deepEqual(n.names, ["shop.frontend"], "/new sets the name back");
    await n.run();
    assert.deepEqual(n.st.sections.team_roster, composeRoster(n.record(n.cwd), 1000), "identity kept for this process");
  } finally { n.cleanup(); }

  // reason new with name match (no previousSessionFile)
  const b = harness();
  try {
    b.st.name = "shop.frontend";
    b.st.sessionFile = "/sessions/other.jsonl";
    await b.start({ reason: "new" });
    assert.deepEqual(b.names, [], "already has its name: no call");
  } finally { b.cleanup(); }
});

test("identity: lead by pane + file or name; rules true adds team+lead+project, rules false leaves addendum alone", async () => {
  const h = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    h.st.sessionFile = "/sessions/lead.jsonl";
    await h.start({ reason: "startup" });
    h.st.sections.addendum = "FROM FLAGS";
    await h.run();
    assert.equal(h.st.sections.addendum, composeAddendum({ lead: true, teamMd: "TEAM RULES \n", leadMd: "LEAD RULES\n", projectMd: "  PROJECT RULES\n" }));
    assert.equal(h.st.sections.team_roster, composeRoster(h.record(h.cwd), 1000));
    assert.deepEqual(h.events.at(-1), { key: "lead", promptRev: 0, rosterRev: 7, applied: true });
  } finally { h.cleanup(); }

  const n = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    n.st.name = "shop.lead";
    n.st.sessionFile = "/other.jsonl";
    const r = n.record(n.cwd); r.lead.rules = false;
    put(n.recFile, JSON.stringify(r));
    await n.start({ reason: "new" });
    assert.deepEqual(n.names, [], "already has a name: left alone");
    n.st.sections.addendum = "FROM FLAGS";
    await n.run();
    assert.equal(n.st.sections.addendum, "FROM FLAGS", "lead rules false: addendum untouched");
    assert.equal(n.st.sections.team_roster, composeRoster(r, 1000));
    assert.equal(n.events.at(-1).key, "lead");
    assert.equal(n.events.at(-1).promptRev, 0);
    assert.equal(n.events.at(-1).applied, true);
  } finally { n.cleanup(); }

  // a member pane with the lead name is not the lead
  const m = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p2", HOME: "" } });
  try {
    m.st.name = "shop.lead";
    m.st.sessionFile = "/other.jsonl";
    await m.start();
    await m.run();
    assert.deepEqual([m.events, m.st.sections], [[], {}]);
  } finally { m.cleanup(); }
});

test("text: raw files joined with a blank line (no trim), BOM stripped, project/lead missing left out", async () => {
  const h = harness({ now: () => 1000 });
  try {
    put(h.personaFile, `\uFEFF${PERSONA}`);
    put(h.teamFile, "\uFEFFTEAM RULES \n");
    await h.start();
    await h.run();
    const rec = h.record(h.cwd);
    const want = composeAddendum({ roleText: PERSONA, teamMd: "TEAM RULES \n", projectMd: "  PROJECT RULES\n" });
    assert.equal(h.st.sections.addendum, want);
    assert.equal(h.st.sections.addendum!.startsWith("PERSONA"), true, "BOM stripped, nothing trimmed");
    assert.equal(h.st.sections.team_roster, composeRoster(rec, 1000));
  } finally { h.cleanup(); }

  const p = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    put(p.ownFile, OWN); // backend uses the own prompt file
    unlinkSync(p.projectFile);
    p.st.sessionFile = "/sessions/backend.jsonl";
    await p.start();
    await p.run();
    assert.equal(p.st.sections.addendum, composeAddendum({ roleText: OWN, teamMd: "TEAM RULES \n" }), "missing project.md is left out");
  } finally { p.cleanup(); }

  // lead with missing lead.md and project.md still gets team.md
  const l = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    l.st.sessionFile = "/sessions/lead.jsonl";
    unlinkSync(l.leadFile);
    unlinkSync(l.projectFile);
    await l.start();
    await l.run();
    assert.equal(l.st.sections.addendum, "TEAM RULES \n");
  } finally { l.cleanup(); }
});

test("files: modes, symlinks, caps, .herdr-team symlink, record session and cwd", async () => {
  // .herdr-team group-writable files (664) are accepted; world-writable (666) refuse
  const g = harness();
  try {
    chmodSync(g.teamFile, 0o664);
    chmodSync(g.projectFile, 0o664);
    chmodSync(g.leadFile, 0o664);
    g.st.sessionFile = "/sessions/frontend.jsonl";
    await g.start();
    await g.run();
    assert.ok(g.st.sections.addendum && g.st.sections.addendum.includes("TEAM RULES"), "group-writable .herdr-team file accepted");
  } finally { g.cleanup(); }

  for (const prep of [
    (x: ReturnType<typeof harness>) => chmodSync(x.teamFile, 0o666),
    (x: ReturnType<typeof harness>) => chmodSync(x.projectFile, 0o666),
    (x: ReturnType<typeof harness>) => chmodSync(x.leadFile, 0o666),
    (x: ReturnType<typeof harness>) => { unlinkSync(x.teamFile); symlinkSync("/etc/hostname", x.teamFile); },
  ]) {
    const x = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
    try {
      x.st.sessionFile = "/sessions/lead.jsonl";
      prep(x);
      await x.start();
      await x.run();
      assert.deepEqual([x.events, x.st.sections], [[], {}]);
    } finally { x.cleanup(); }
  }

  // symlinked .herdr-team refuses all three files
  const d = harness();
  try {
    const real = join(d.root, "real-team");
    mkdirSync(real);
    put(join(real, "team.md"), "TEAM");
    put(join(real, "project.md"), "PROJECT");
    rmSync(d.dirTeam, { recursive: true, force: true });
    symlinkSync(real, d.dirTeam);
    await d.start();
    await d.run();
    assert.deepEqual([d.events, d.st.sections], [[], {}], ".herdr-team symlink refused");
  } finally { d.cleanup(); }

  // record/role files: group-writable 660 or symlink refuse (mask 022)
  for (const prep of [
    (x: ReturnType<typeof harness>) => chmodSync(x.recFile, 0o660),
    (x: ReturnType<typeof harness>) => chmodSync(x.personaFile, 0o660),
    (x: ReturnType<typeof harness>) => { unlinkSync(x.recFile); symlinkSync("/etc/hostname", x.recFile); },
    (x: ReturnType<typeof harness>) => { unlinkSync(x.personaFile); symlinkSync("/etc/hostname", x.personaFile); },
  ]) {
    const x = harness();
    try {
      prep(x);
      await x.start();
      await x.run();
      assert.deepEqual([x.events, x.st.sections], [[], {}]);
    } finally { x.cleanup(); }
  }

  // caps: 64 KiB for role/team files, 256 KiB for the record
  const cap = harness();
  try {
    put(cap.personaFile, "x".repeat(64 * 1024 + 1));
    await cap.start();
    await cap.run();
    assert.deepEqual([cap.events, cap.st.sections], [[], {}], "role over 64 KiB refused");
    put(cap.personaFile, "x".repeat(64 * 1024));
    await cap.start();
    await cap.run();
    assert.equal(cap.st.sections.addendum!.startsWith("x".repeat(64 * 1024)), true, "exactly 64 KiB accepted");
  } finally { cap.cleanup(); }

  const big = harness();
  try {
    // valid JSON padded with spaces over the 256 KiB cap: refused for size, before parsing
    const text = JSON.stringify(big.record(big.cwd), null, 2);
    put(big.recFile, text + " ".repeat(256 * 1024));
    await big.start();
    await big.run();
    assert.deepEqual([big.events, big.st.sections], [[], {}], "record over 256 KiB refused");
  } finally { big.cleanup(); }

  // record.session must equal the env session; cwd must equal record.dir
  const s = harness();
  try {
    const r = s.record(s.cwd); r.session = "other";
    put(s.recFile, JSON.stringify(r));
    await s.start();
    await s.run();
    assert.deepEqual([s.events, s.st.sections], [[], {}]);
  } finally { s.cleanup(); }
});

test("per run: record and role file are re-read; team files stay from session_start; B8 keeps last good on a later failure", async () => {
  const h = harness({ now: () => 1000 });
  try {
    await h.start();
    await h.run();
    const first = h.st.sections.addendum!;
    assert.ok(first.startsWith("PERSONA line 1"));

    // team.md changes on disk: not re-read before_agent_start
    put(h.teamFile, "CHANGED TEAM\n");
    // record promptRev and role text change: re-read per run
    const r = h.record(h.cwd);
    r.rev = 8;
    r.members[0].promptRev = 5;
    put(h.recFile, JSON.stringify(r));
    put(h.personaFile, "NEW PERSONA\n");
    await h.before();
    assert.equal(h.st.sections.addendum, composeAddendum({ roleText: "NEW PERSONA\n", teamMd: "TEAM RULES \n", projectMd: "  PROJECT RULES\n" }), "role re-read, team from session_start");
    assert.equal(h.st.sections.team_roster, composeRoster(r, 1000), "roster from the fresh record");
    await h.agent();
    assert.deepEqual(h.events.at(-1), { key: "frontend", promptRev: 5, rosterRev: 8, applied: true });

    // a later failed read keeps the last good text and reports not confirmed
    const kept = h.st.sections.addendum!;
    unlinkSync(h.personaFile);
    await h.before();
    assert.equal(h.st.sections.addendum, kept);
    assert.equal(h.st.sections.team_roster, composeRoster(r, 1000));
    await h.agent();
    assert.equal(h.events.at(-1).applied, false, "not confirmed after a failed re-read");
    assert.deepEqual({ ...h.events.at(-1), applied: true }, { key: "frontend", promptRev: 5, rosterRev: 8, applied: true });

    // record corrupt too: still keeps last good
    put(h.recFile, "{not json");
    await h.before();
    assert.equal(h.st.sections.addendum, kept);
    await h.agent();
    assert.equal(h.events.at(-1).applied, false);
  } finally { h.cleanup(); }

  // before any good read, a failure does nothing at all
  const n = harness();
  try {
    put(n.recFile, "{not json");
    await n.start();
    await n.before();
    await n.agent();
    assert.deepEqual([n.events, n.names, n.st.sections], [[], [], {}]);
  } finally { n.cleanup(); }
});

test("report: agent_start checks the exact addendum text in getSystemPrompt()", async () => {
  const h = harness();
  try {
    await h.start();
    await h.before();
    h.st.prompt = "OTHER SYSTEM PROMPT";
    await h.agent();
    assert.equal(h.events.at(-1).applied, false, "addendum missing from the prompt");
    h.st.prompt = "BASE\n\n" + h.st.sections.addendum + "\n\nMORE";
    await h.agent();
    assert.equal(h.events.at(-1).applied, true);
    assert.deepEqual(Object.keys(h.events.at(-1)), ["key", "promptRev", "rosterRev", "applied"]);
  } finally { h.cleanup(); }

  // without pi.events: still works, just does not emit
  const no = harness({ withEvents: false });
  try {
    await no.start();
    await no.run();
    assert.ok(no.st.sections.addendum);
  } finally { no.cleanup(); }
});

test("handlers never throw into pi and unmatched members do nothing", async () => {
  const h = harness();
  try {
    for (const ev of ["session_start", "before_agent_start", "agent_start"]) {
      const fn = h.handlers.get(ev)!;
      await fn(null, null);
    }
    assert.deepEqual(h.events, []);
    // unmatched pane
    const u = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p9", HOME: "" } });
    try {
      await u.start();
      await u.run();
      assert.deepEqual([u.events, u.st.sections], [[], {}]);
    } finally { u.cleanup(); }
  } finally { h.cleanup(); }
});

test("B19a: access read gets the read-only tools on every bind; write keeps its tools", async () => {
  const r = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    const rec = r.record(r.cwd); rec.members[1].access = "read";
    put(r.recFile, JSON.stringify(rec));
    r.st.sessionFile = "/sessions/backend.jsonl";
    r.st.tools = ["read", "bash", "edit", "write"];
    await r.start();
    assert.deepEqual(r.st.tools, ["read", "grep", "find", "ls", "intercom", "hand_in"]);
    assert.equal(r.st.toolCalls.length, 1);
    await r.start();
    assert.equal(r.st.toolCalls.length, 1, "same tools: no second call");
    r.st.tools = ["read", "grep", "find", "ls", "intercom", "write"];
    await r.start();
    assert.deepEqual(r.st.tools, ["read", "grep", "find", "ls", "intercom", "hand_in"]);
    assert.equal(r.st.toolCalls.length, 2, "differs again after a restart");
  } finally { r.cleanup(); }

  const w = harness();
  try {
    w.st.tools = ["read", "bash"];
    await w.start();
    assert.deepEqual(w.st.tools, ["read", "bash"], "access write keeps its tools");
    assert.equal(w.st.toolCalls.length, 0);
  } finally { w.cleanup(); }
});

test("B19b: a never-turned member gets the record model and thinking on startup only; failures and lead change nothing", async () => {
  const models = [{ provider: "fake", id: "a" }, { provider: "fake", id: "b" }];
  const setup = (o: { entries?: any[]; setModel?: (m: any) => boolean | Promise<boolean>; env?: any; sessionFile?: string; rules?: boolean } = {}) => {
    const h = harness({ models, ...(o.setModel ? { setModel: o.setModel } : {}), ...(o.env ? { env: o.env } : {}) });
    const rec = h.record(h.cwd);
    rec.members[0].model = "fake/a"; rec.members[0].thinking = "high";
    if (o.rules !== undefined) rec.lead.rules = o.rules;
    put(h.recFile, JSON.stringify(rec));
    h.st.sessionFile = o.sessionFile ?? "/sessions/frontend.jsonl";
    if (o.entries !== undefined) h.st.entries = o.entries;
    return h;
  };

  const h = setup({ entries: [] });
  try {
    await h.start();
    assert.deepEqual(h.st.model, { provider: "fake", id: "a" });
    assert.equal(h.st.thinking, "high");
    assert.equal(h.st.modelCalls.length, 1);
    assert.equal(h.st.modelCalls[0].args, 1, "setModel without persist");
    assert.deepEqual(h.st.thinkingCalls, ["high"]);
  } finally { h.cleanup(); }

  // a session with an assistant message keeps its own model and thinking
  const t = setup({ entries: [{ type: "message", message: { role: "assistant" } }] });
  try {
    await t.start();
    assert.deepEqual(t.st.model, { provider: "fake", id: "b" });
    assert.equal(t.st.thinking, "low");
    assert.deepEqual([t.st.modelCalls, t.st.thinkingCalls], [[], []]);
  } finally { t.cleanup(); }

  // only reason startup restores
  const n = setup({ entries: [] });
  try {
    await n.start({ reason: "reload" });
    assert.deepEqual(n.st.model, { provider: "fake", id: "b" });
    assert.equal(n.st.thinking, "low");
    assert.deepEqual([n.st.modelCalls, n.st.thinkingCalls], [[], []]);
  } finally { n.cleanup(); }

  // failure changes nothing
  const f = setup({ entries: [], setModel: async () => false });
  try {
    await f.start();
    assert.deepEqual(f.st.model, { provider: "fake", id: "b" });
    assert.equal(f.st.thinking, "low");
    assert.deepEqual(f.st.thinkingCalls, []);
  } finally { f.cleanup(); }

  // model unknown to the registry: nothing, not even thinking
  const m = setup({ entries: [] });
  try {
    const rec = m.record(m.cwd); rec.members[0].model = "fake/zzz";
    put(m.recFile, JSON.stringify(rec));
    await m.start();
    assert.deepEqual(m.st.model, { provider: "fake", id: "b" });
    assert.equal(m.st.thinking, "low");
    assert.deepEqual([m.st.modelCalls, m.st.thinkingCalls], [[], []]);
  } finally { m.cleanup(); }

  // never for the lead
  const l = setup({ entries: [], env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" }, sessionFile: "/sessions/lead.jsonl" });
  try {
    await l.start();
    assert.deepEqual([l.st.modelCalls, l.st.thinkingCalls], [[], []]);
  } finally { l.cleanup(); }
});

test("B19c: name is set on bind when it differs; the lead only when unnamed and lead.rules is true", async () => {
  const w = harness();
  try {
    w.st.name = "old.name";
    await w.start();
    assert.equal(w.st.name, "shop.frontend");
    assert.deepEqual(w.names, ["shop.frontend"]);
    await w.start();
    assert.deepEqual(w.names, ["shop.frontend"], "same name: no second call");
  } finally { w.cleanup(); }

  const l = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    l.st.sessionFile = "/sessions/lead.jsonl";
    await l.start();
    assert.equal(l.st.name, "shop.lead");
    assert.deepEqual(l.names, ["shop.lead"]);
  } finally { l.cleanup(); }

  const named = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    named.st.sessionFile = "/sessions/lead.jsonl";
    named.st.name = "custom";
    await named.start();
    assert.equal(named.st.name, "custom");
    assert.deepEqual(named.names, []);
  } finally { named.cleanup(); }

  const off = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    off.st.sessionFile = "/sessions/lead.jsonl";
    const rec = off.record(off.cwd); rec.lead.rules = false;
    put(off.recFile, JSON.stringify(rec));
    await off.start();
    assert.equal(off.st.name, undefined);
    assert.deepEqual(off.names, []);
  } finally { off.cleanup(); }
});


test("P1-1: access read gets the read-only tools right after matchIdentity, even when loading team.md/role files fails", async () => {
  const h = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    const rec = h.record(h.cwd);
    rec.members[1].access = "read";
    put(h.recFile, JSON.stringify(rec));
    h.st.sessionFile = "/sessions/backend.jsonl";
    h.st.tools = ["read", "bash", "edit", "write"];
    unlinkSync(h.teamFile); // loadAtStart fails before the old tool restore ran
    await h.start();
    assert.deepEqual(h.st.tools, ["read", "grep", "find", "ls", "intercom", "hand_in"], "read-only tools applied despite the failed load");
    assert.equal(h.st.toolCalls.length, 1);
    assert.deepEqual(h.st.sections, {}, "no role text, roster or addendum loaded");
    assert.equal(h.events.length, 0);
    // fail closed for tool calls too while this read-only identity is matched
    assert.deepEqual(await h.emit("tool_call", { type: "tool_call", toolName: "bash" }), { block: true, reason: "Team member is read-only" });
  } finally { h.cleanup(); }
});

test("P2-1: failed first load still sets active and the pi name; a later owner write -> read blocks bash on the next run", async () => {
  const h = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    h.st.sessionFile = "/sessions/backend.jsonl";
    h.st.name = undefined;
    unlinkSync(h.teamFile);
    await h.start();
    assert.equal(h.st.name, "shop.backend", "pi name set right after the identity match despite the failed load");
    assert.deepEqual(h.st.sections, {}, "load failed: no role text applied");
    assert.equal(await h.emit("tool_call", { type: "tool_call", toolName: "bash" }), undefined, "still write at this point");
    const rec = h.record(h.cwd);
    rec.rev = 8;
    rec.members[1].access = "read";
    rec.members[1].promptRev = 5;
    put(h.recFile, JSON.stringify(rec));
    await h.before();
    assert.deepEqual(await h.emit("tool_call", { type: "tool_call", toolName: "bash" }), { block: true, reason: "Team member is read-only" }, "next run blocks bash");
  } finally { h.cleanup(); }
});

test("P1-2: tool_call blocks any tool outside RO_TOOLS while the bound member is access read; last good access kept on failed read; write, lead and unmatched never blocked", async () => {
  const reason = "Team member is read-only";
  const r = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    const rec = r.record(r.cwd);
    rec.members[1].access = "read";
    put(r.recFile, JSON.stringify(rec));
    r.st.sessionFile = "/sessions/backend.jsonl";
    await r.start();
    await r.run();
    // a later package extension adds tools after our session_start
    r.st.tools = [...r.st.tools, "tool_search", "memory_tape"];
    assert.deepEqual(await r.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), { block: true, reason }, "tool added after session_start is blocked");
    assert.deepEqual(await r.emit("tool_call", { type: "tool_call", toolName: "memory_tape" }), { block: true, reason });
    assert.deepEqual(await r.emit("tool_call", { type: "tool_call", toolName: "bash" }), { block: true, reason });
    assert.equal(await r.emit("tool_call", { type: "tool_call", toolName: "read" }), undefined, "RO tool allowed");
    assert.equal(await r.emit("tool_call", { type: "tool_call", toolName: "intercom" }), undefined, "RO tool allowed");
    assert.deepEqual(await r.emit("tool_call", null), { block: true, reason }, "malformed event fails closed without throwing");
    // a failed record read keeps the last good access (still read-only)
    put(r.recFile, "{not json");
    await r.before();
    assert.deepEqual(await r.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), { block: true, reason }, "failed read keeps last good read-only access");
    await r.start();
    assert.deepEqual(await r.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), { block: true, reason }, "failed session_start read keeps last good access");
    // record back to read: next successful run re-reads; owner change read -> write applies at the next run
    const back = r.record(r.cwd); back.rev = 8; back.members[1].access = "write"; back.members[1].promptRev = 5;
    put(r.recFile, JSON.stringify(back));
    await r.before();
    assert.equal(await r.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), undefined, "change read -> write applies at the next run");
  } finally { r.cleanup(); }

  // owner change write -> read applies at the next run
  const c = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p3", HOME: "" } });
  try {
    c.st.sessionFile = "/sessions/backend.jsonl";
    await c.start();
    await c.run();
    assert.equal(await c.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), undefined, "write member never blocked");
    const rec = c.record(c.cwd); rec.rev = 8; rec.members[1].access = "read"; rec.members[1].promptRev = 5;
    put(c.recFile, JSON.stringify(rec));
    await c.before();
    assert.deepEqual(await c.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), { block: true, reason }, "change write -> read applies at the next run");
  } finally { c.cleanup(); }

  // write member never blocked, even after new tools are added
  const w = harness();
  try {
    await w.start();
    await w.run();
    assert.equal(await w.emit("tool_call", { type: "tool_call", toolName: "tool_search" }), undefined);
    assert.equal(await w.emit("tool_call", { type: "tool_call", toolName: "bash" }), undefined);
    assert.equal(w.st.toolCalls.length, 0, "write member's tools are never reset");
  } finally { w.cleanup(); }

  // lead is never blocked
  const l = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    l.st.sessionFile = "/sessions/lead.jsonl";
    await l.start();
    await l.run();
    assert.equal(await l.emit("tool_call", { type: "tool_call", toolName: "bash" }), undefined);
  } finally { l.cleanup(); }

  // never blocked for an unmatched session (including a foreign member)
  const u = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p9", HOME: "" } });
  try {
    await u.start();
    await u.run();
    assert.equal(await u.emit("tool_call", { type: "tool_call", toolName: "bash" }), undefined);
  } finally { u.cleanup(); }
});

test("B27: a foreign member never matches: no tools, no role text, no name, no roster, no tool block", async () => {
  const h = harness();
  try {
    const rec = h.record(h.cwd);
    rec.members[0].access = "read";
    rec.members[0].foreign = true;
    put(h.recFile, JSON.stringify(rec));
    h.st.name = undefined;
    h.st.tools = ["read", "bash", "edit", "write"];
    await h.start();
    await h.run();
    assert.deepEqual(h.st.toolCalls, [], "setActiveTools never called");
    assert.deepEqual(h.st.tools, ["read", "bash", "edit", "write"], "foreign worker keeps its shell");
    assert.deepEqual(h.names, [], "name never set");
    assert.deepEqual(h.st.sections, {}, "no addendum or roster");
    assert.deepEqual(h.events, [], "no member report");
    assert.equal(await h.emit("tool_call", { type: "tool_call", toolName: "bash" }), undefined, "foreign is not blocked");
  } finally { h.cleanup(); }
});


test("Remy R2 P1: restoreStartup never overrides an explicit --model on startup", async () => {
  const models = [{ provider: "fake", id: "a" }, { provider: "fake", id: "b" }];
  const setup = (argv?: readonly string[]) => {
    const h = harness({ models, ...(argv !== undefined ? { argv } : {}) });
    const rec = h.record(h.cwd);
    rec.members[0].model = "fake/a"; rec.members[0].thinking = "high";
    put(h.recFile, JSON.stringify(rec));
    h.st.sessionFile = "/sessions/frontend.jsonl";
    h.st.entries = [];
    return h;
  };
  for (const argv of [
    ["node", "/usr/bin/pi", "--model", "fake/b"],
    ["node", "/usr/bin/pi", "--model=fake/b"],
    ["node", "/usr/bin/pi", "--name", "shop.frontend", "--model", "fake/b"],
  ]) {
    const h = setup(argv);
    try {
      await h.start();
      assert.deepEqual(h.st.model, { provider: "fake", id: "b" }, `explicit ${argv.join(" ")}: model not overwritten`);
      assert.equal(h.st.modelCalls.length, 0, "setModel not called");
      assert.deepEqual(h.st.thinkingCalls, [], "thinking not changed either");
    } finally { h.cleanup(); }
  }
  // --model after the -- sentinel is a message, not a flag: restore still runs
  const s = setup(["node", "/usr/bin/pi", "--", "--model", "fake/b"]);
  try {
    await s.start();
    assert.deepEqual(s.st.model, { provider: "fake", id: "a" });
    assert.equal(s.st.modelCalls.length, 1);
    assert.deepEqual(s.st.thinkingCalls, ["high"]);
  } finally { s.cleanup(); }
  // no --model: startup restore still works
  const n = setup(["node", "/usr/bin/pi"]);
  try {
    await n.start();
    assert.deepEqual(n.st.model, { provider: "fake", id: "a" });
    assert.equal(n.st.modelCalls.length, 1);
  } finally { n.cleanup(); }
});

test("[lc94-r6fix] F3: a joining member without a pane binds by its exact pi name; runs still need the pane", async () => {
  const h = harness();
  try {
    const joining = (over: Record<string, unknown>): void => {
      const rec = record(h.cwd);
      const m = rec.members[0];
      delete m.pane; delete m.sessionFile;
      Object.assign(m, { state: "joining" }, over);
      put(h.recFile, JSON.stringify(rec));
    };
    h.st.name = "shop.frontend";
    joining({});
    await h.start();
    assert.equal(h.events.length, 1, "bound at session_start");
    joining({ pane: "w1:p2" }); // the server writes the pane after member-add returned
    await h.run();
    assert.ok(h.st.sections.addendum?.includes("PERSONA line 1"));
    assert.equal(h.events.at(-1).applied, true);
    joining({ pane: "w1:p9" });
    await h.run();
    assert.equal(h.events.at(-1).applied, false, "another pane: not confirmed");
  } finally { h.cleanup(); }
  for (const [name, over] of [["shop.frontend", { state: "active" }], ["frontend", {}], ["shop.frontend", { pane: "w1:p9" }]] as const) {
    const x = harness();
    try {
      const rec = record(x.cwd);
      const m = rec.members[0];
      delete m.pane; delete m.sessionFile;
      Object.assign(m, { state: "joining" }, over);
      put(x.recFile, JSON.stringify(rec));
      x.st.name = name;
      x.st.sessionFile = undefined;
      await x.start();
      await x.run();
      assert.deepEqual([x.events, x.st.sections], [[], {}], JSON.stringify([name, over]));
    } finally { x.cleanup(); }
  }
});

// [lc94-live1fix] the server seeds the record only after the team has started: an unbound pi binds at a later run
const lateRecord = (h: ReturnType<typeof harness>, edit: (r: any) => void = () => {}) => {
  unlinkSync(h.recFile);
  return () => { const r = record(h.cwd); edit(r); put(h.recFile, JSON.stringify(r)); };
};

test("late bind: a lead started before its record gets role rules and the roster at the next run, once", async () => {
  const h = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1", HOME: "" } });
  try {
    const seed = lateRecord(h);
    h.st.name = "shop.lead";
    h.st.sessionFile = "/sessions/other.jsonl";
    await h.start();
    await h.run();
    assert.deepEqual([h.events, h.st.sections], [[], {}], "no record yet: untouched");
    seed();
    // the flags already put the same text in the section: it is replaced, never appended
    h.st.sections.addendum = composeAddendum({ lead: true, teamMd: "TEAM RULES \n", leadMd: "LEAD RULES\n", projectMd: "  PROJECT RULES\n" });
    const flags = h.st.sections.addendum;
    await h.run();
    assert.equal(h.st.sections.addendum, flags);
    assert.equal(h.st.sections.team_roster, composeRoster(record(h.cwd), 1000));
    assert.deepEqual(h.events.at(-1), { key: "lead", promptRev: 0, rosterRev: 7, applied: true });
    put(h.teamFile, "CHANGED\n");
    await h.run();
    assert.equal(h.st.sections.addendum, flags, "B7: team files are read once, at bind");
  } finally { h.cleanup(); }
});

test("late bind: a read-only member gets its tools before any text, even when the text cannot load", async () => {
  const h = harness();
  try {
    const seed = lateRecord(h, (r) => { r.members[0].access = "read"; });
    h.st.name = "shop.frontend";
    await h.start();
    unlinkSync(h.teamFile);
    seed();
    await h.run();
    assert.deepEqual(h.st.tools, ["read", "grep", "find", "ls", "intercom", "hand_in"]);
    assert.deepEqual(await h.emit("tool_call", { type: "tool_call", toolName: "bash" }), { block: true, reason: "Team member is read-only" });
    assert.deepEqual(h.st.sections, {});
  } finally { h.cleanup(); }
});

test("late bind: the match is no looser than at session_start", async () => {
  for (const [pane, name, file] of [["w1:p9", "shop.frontend", "/sessions/frontend.jsonl"], ["w1:p2", "shop.backend", "/sessions/x.jsonl"], ["w1:p2", undefined, undefined]] as const) {
    const h = harness({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: pane, HOME: "" } });
    try {
      const seed = lateRecord(h);
      h.st.name = name;
      h.st.sessionFile = file;
      await h.start();
      seed();
      await h.run();
      assert.deepEqual([h.events, h.names, h.st.sections, h.st.toolCalls], [[], [], {}, []], `${pane} ${name}`);
    } finally { h.cleanup(); }
  }
  // the previous session file of the last session_start still counts, as it would have there
  const h = harness();
  try {
    const seed = lateRecord(h);
    h.st.sessionFile = "/sessions/new.jsonl";
    await h.start({ reason: "new", previousSessionFile: "/sessions/frontend.jsonl" });
    seed();
    await h.run();
    assert.equal(h.events.at(-1)?.key, "frontend");
    assert.deepEqual(h.names, ["shop.frontend"]);
  } finally { h.cleanup(); }
});

test("late bind: a never-turned member gets the record model back, but not over a model chosen since the start", async () => {
  const models = [{ provider: "claude-bridge", id: "claude-sonnet-5-6" }];
  for (const chosen of [false, true]) {
    const h = harness({ models, argv: ["pi"] });
    try {
      const seed = lateRecord(h);
      h.st.name = "shop.frontend";
      h.st.entries = [];
      await h.start();
      if (chosen) h.st.model = { provider: "fake", id: "picked" };
      seed();
      await h.run();
      assert.equal(h.st.modelCalls.length, chosen ? 0 : 1);
      assert.deepEqual(h.st.thinkingCalls, chosen ? [] : ["high"]);
    } finally { h.cleanup(); }
  }
});

// ---- [lc109] the hand_in tool of a read-only member ----

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A stand-in for herdr-queue: records argv, cwd and env; answers what `mode.json` says (default: "ok <task> done"). */
function fakeQueue() {
  const dir = tmpDir("hw-tmq-");
  const bin = join(dir, "herdr-queue");
  const log = join(dir, "calls.jsonl");
  const mode = join(dir, "mode.json");
  writeFileSync(bin, `#!${process.execPath}
const fs = require("fs");
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, cwd: process.cwd(), env: { ...process.env } }) + "\\n");
const m = fs.existsSync(${JSON.stringify(mode)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(mode)}, "utf8")) : { out: "ok " + argv[1] + " done\\n", code: 0 };
if (m.over !== undefined) fs.writeFileSync(".herdr-team/reports/" + argv.at(-1), m.over); // somebody else writes into the new file
process.stdout.write(m.out || ""); process.stderr.write(m.err || ""); process.exitCode = m.code;
`);
  chmodSync(bin, 0o755);
  return {
    bin,
    calls: (): any[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    answer: (out: string, code = 0, err = "", over?: string) => writeFileSync(mode, JSON.stringify({ out, code, err, over })),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const setAccess = (h: ReturnType<typeof harness>, access: "read" | "write", more: Record<string, unknown> = {}): void => {
  const r = record(h.cwd);
  Object.assign(r.members[0], { access }, more);
  put(h.recFile, JSON.stringify(r));
};

/** A bound read-only member (frontend at w1:p2) with its tool. */
async function reader(o: Parameters<typeof harness>[0] = {}) {
  const q = fakeQueue();
  const h = harness({ queue: q.bin, ...o });
  setAccess(h, "read");
  h.st.name = "shop.frontend";
  await h.start();
  const tool = h.st.registered[0];
  const call = async (params: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
    const r = await tool.execute("c1", params, undefined, undefined, h.ctx());
    return { text: r.content.map((c: any) => c.text).join(""), isError: r.isError === true };
  };
  const reports = join(h.dirTeam, "reports");
  return { h, q, tool, call, reports, files: (): string[] => (existsSync(reports) ? readdirSync(reports).sort() : []), cleanup: () => { h.cleanup(); q.cleanup(); } };
}

test("[lc109] hand_in: only a bound read-only member gets the tool; write, lead, foreign, unmatched and non-tui do not", async () => {
  const x = await reader();
  try {
    assert.equal(x.h.st.registered.length, 1);
    assert.equal(x.tool.name, "hand_in");
    assert.deepEqual(x.tool.parameters.required, ["task", "summary"]);
    assert.deepEqual(Object.keys(x.tool.parameters.properties), ["task", "summary", "verdict", "report"]);
    assert.deepEqual(x.tool.parameters.properties.verdict.enum, ["approved", "changes"]);
    assert.match(x.tool.description, /Never when/);
    assert.ok(x.h.st.tools.includes("hand_in"), "it is in the read-only tool set");
    await x.h.start({ reason: "new" });
    assert.equal(x.h.st.registered.length, 1, "registered once");
    await x.h.run();
    assert.equal(await x.h.emit("tool_call", { type: "tool_call", toolName: "hand_in" }), undefined, "allowed");
    for (const t of ["bash", "write", "edit"]) assert.deepEqual(await x.h.emit("tool_call", { type: "tool_call", toolName: t }), { block: true, reason: "Team member is read-only" });
  } finally { x.cleanup(); }

  const nobody: [string, (h: ReturnType<typeof harness>) => void, Parameters<typeof harness>[0]][] = [
    ["write member", (h) => { h.st.name = "shop.frontend"; }, {}],
    ["lead", (h) => { h.st.name = "shop.lead"; }, { env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1" } }],
    ["foreign", (h) => { setAccess(h, "read", { foreign: true }); h.st.name = "shop.frontend"; }, {}],
    ["unmatched", (h) => { setAccess(h, "read"); h.st.sessionFile = "/other.jsonl"; }, {}],
    ["non-tui", (h) => { setAccess(h, "read"); h.st.name = "shop.frontend"; }, { mode: "print" }],
  ];
  for (const [label, prepare, opts] of nobody) {
    const h = harness(opts);
    try {
      prepare(h);
      await h.start();
      await h.run();
      assert.deepEqual(h.st.registered, [], label);
    } finally { h.cleanup(); }
  }
});

test("[lc109] hand_in runs the CLI with a fixed argument list, in the record dir, with four env values only", async () => {
  const x = await reader({ env: { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p2", HOME: "/home/x", PATH: "/usr/bin:/bin", GITHUB_TOKEN: "nope" } });
  try {
    const r = await x.call({ task: "t1", summary: "done, see report" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /ok t1 done/);
    assert.match(r.text, /DONE t1/);
    const [c] = x.q.calls();
    assert.deepEqual(c.argv, ["done", "t1", "--summary", "done, see report"]);
    assert.equal(c.cwd, x.h.cwd);
    assert.deepEqual(Object.keys(c.env).sort(), ["HERDR_PANE_ID", "HERDR_SESSION", "HOME", "PATH"]);
    assert.deepEqual([c.env.HERDR_SESSION, c.env.HERDR_PANE_ID], ["shop", "w1:p2"]);
    assert.deepEqual(x.files(), [], "no report text, no file");

    const r2 = await x.call({ task: "t2", summary: "two $(id) `x`".replace(/[$`]/g, ""), verdict: "changes", report: "# Review\n\n$(touch nope) `id` \"q\"\n" });
    assert.equal(r2.isError, false, r2.text);
    assert.deepEqual(x.q.calls()[1].argv, ["done", "t2", "--summary", "two (id) x", "--verdict", "changes", "--report", "t2.md"]);
    assert.equal(readFileSync(join(x.reports, "t2.md"), "utf8"), "# Review\n\n$(touch nope) `id` \"q\"\n");
    assert.equal(lstatSync(join(x.reports, "t2.md")).mode & 0o777, 0o600);
    assert.match(r2.text, /\.herdr-team\/reports\/t2\.md/);
  } finally { x.cleanup(); }
});

test("[lc109] hand_in never overwrites a report: the next free name up to -9, then it refuses", async () => {
  const x = await reader();
  try {
    put(join(x.reports, "t1.md"), "older\n");
    symlinkSync(join(x.h.root, "elsewhere.md"), join(x.reports, "t1-2.md"));
    assert.equal((await x.call({ task: "t1", summary: "s", report: "mine" })).isError, false);
    assert.equal(readFileSync(join(x.reports, "t1.md"), "utf8"), "older\n");
    assert.ok(!existsSync(join(x.h.root, "elsewhere.md")), "a link is not followed");
    assert.equal(readFileSync(join(x.reports, "t1-3.md"), "utf8"), "mine");
    assert.equal(x.q.calls()[0].argv.at(-1), "t1-3.md");
    for (const n of [4, 5, 6, 7, 8, 9]) put(join(x.reports, `t1-${n}.md`), "x");
    const full = await x.call({ task: "t1", summary: "s", report: "more" });
    assert.equal(full.isError, true);
    assert.equal(x.q.calls().length, 1, "no CLI call");
    // a task id at the length limit still gets a valid second name
    const long = "a".repeat(60);
    put(join(x.reports, `${long}.md`), "x");
    assert.equal((await x.call({ task: long, summary: "s", report: "r" })).isError, false);
    assert.equal(x.q.calls()[1].argv.at(-1), `${"a".repeat(58)}-2.md`);
  } finally { x.cleanup(); }
});

test("[lc109] hand_in refuses a reports or team folder that is not a real own directory; nothing is written", async () => {
  const cases: [string, (x: Awaited<ReturnType<typeof reader>>, outside: string) => void][] = [
    ["reports is a link", (x, out) => symlinkSync(out, x.reports)],
    ["reports is a file", (x) => writeFileSync(x.reports, "x")],
    ["reports is world-writable", (x) => { mkdirSync(x.reports); chmodSync(x.reports, 0o777); }],
    ["team folder is a link", (x, out) => { rmSync(x.h.dirTeam, { recursive: true }); symlinkSync(out, x.h.dirTeam); }],
  ];
  for (const [label, prepare] of cases) {
    const x = await reader();
    const out = join(x.h.root, "outside");
    mkdirSync(out);
    try {
      prepare(x, out);
      const r = await x.call({ task: "t1", summary: "s", report: "r" });
      assert.equal(r.isError, true, label);
      assert.match(r.text, /reports folder/, label);
      assert.deepEqual(readdirSync(out), [], label);
      assert.equal(x.q.calls().length, 0, label);
    } finally { x.cleanup(); }
  }
});

test("[lc109] hand_in removes the report it made when the CLI does not answer \"ok <task> done\"", async () => {
  const x = await reader();
  try {
    put(join(x.reports, "keep.md"), "not mine\n");
    for (const [out, code, err, want] of [
      ["", 1, "herdr-queue: not found (that brief was never sent)\n", /never sent/],
      ["ok t1 already done\nsummary, report and verdict not stored\n", 0, "", /already done/],
      ["ok t1 already closed (cancelled)\n", 0, "", /cancelled/],
    ] as const) {
      x.q.answer(out, code, err);
      const r = await x.call({ task: "t1", summary: "s", report: "r" });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, want);
      assert.deepEqual(x.files(), ["keep.md"]);
    }
    // closed, but the hand-in was refused: the file stays for the lead
    x.q.answer("ok t1 done\nreport not stored: the store is full\n");
    const r = await x.call({ task: "t1", summary: "s", report: "r" });
    assert.equal(r.isError, false);
    assert.match(r.text, /report not stored: the store is full/);
    assert.deepEqual(x.files(), ["keep.md", "t1.md"]);
  } finally { x.cleanup(); }
});

test("[lc109-last 2] hand_in already done: tells the role to send the whole result to the lead by intercom", async () => {
  const x = await reader();
  try {
    put(join(x.reports, "keep.md"), "not mine\n");
    x.q.answer("ok t1 already done\nsummary, report and verdict not stored\n");
    const r = await x.call({ task: "t1", summary: "s", report: "r" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /already done/);
    assert.match(r.text, /Send the whole result to the lead by intercom\./);
    assert.deepEqual(x.files(), ["keep.md"], "the report file it made is removed");
  } finally { x.cleanup(); }
});

test("[lc109] hand_in keeps a report file that somebody else wrote into before the CLI refused", async () => {
  const x = await reader();
  try {
    for (const [task, over] of [["longer", "their much longer report\n"], ["samesize", "hers"]] as const) {
      x.q.answer("", 1, "herdr-queue: not found (that brief was never sent)\n", over);
      const r = await x.call({ task, summary: "s", report: "mine" });
      assert.equal(r.isError, true, r.text);
      assert.equal(readFileSync(join(x.reports, `${task}.md`), "utf8"), over, task);
    }
  } finally { x.cleanup(); }
});

test("[lc109] hand_in says so when the CLI is missing, and leaves no file", async () => {
  const h = harness();
  try {
    setAccess(h, "read");
    h.st.name = "shop.frontend";
    await h.start();
    const r = await h.st.registered[0].execute("c", { task: "t1", summary: "s", report: "r" }, undefined, undefined, h.ctx());
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /herdr-queue .*not installed/);
    assert.deepEqual(readdirSync(join(h.dirTeam, "reports")), []);
  } finally { h.cleanup(); }
});

test("[lc109] hand_in refuses bad input and a member that is no longer a bound reader, before anything is written or run", async () => {
  const x = await reader();
  try {
    const bad: Record<string, unknown>[] = [
      { summary: "s" }, { task: "../x", summary: "s" }, { task: "-t", summary: "s" }, { task: 4, summary: "s" },
      { task: "t" }, { task: "t", summary: "" }, { task: "t", summary: "-x" }, { task: "t", summary: "--for lead" },
      { task: "t", summary: "a\nb" }, { task: "t", summary: "say \"x\"" }, { task: "t", summary: "s".repeat(201) },
      { task: "t", summary: "s", verdict: "ok" }, { task: "t", summary: "s", report: "" }, { task: "t", summary: "s", report: 5 },
      { task: "t", summary: "s", report: "é".repeat(131_073) },
    ];
    for (const p of bad) assert.equal((await x.call(p)).isError, true, JSON.stringify(p).slice(0, 80));
    assert.equal((await x.call({ task: "t", summary: "s", verdict: null, report: null })).isError, false, "null is absent");
    assert.equal(x.q.calls().length, 1);
    assert.deepEqual(x.files(), []);
    assert.equal((await x.call({ task: "big", summary: "s", report: "é".repeat(131_072) })).isError, false, "exactly 256 KiB");

    const before = x.q.calls().length;
    const refused = async (label: string) => {
      const r = await x.call({ task: "t9", summary: "s", report: "r" });
      assert.equal(r.isError, true, label);
      assert.equal(x.q.calls().length, before, label);
      assert.ok(!x.files().includes("t9.md"), label);
    };
    setAccess(x.h, "write"); await refused("now a write member");
    setAccess(x.h, "read", { pane: "w1:p9" }); await refused("the pane is no longer recorded for this member");
    put(x.h.recFile, "{"); await refused("unreadable record");
    setAccess(x.h, "read", {}); x.h.st.cwd = "/elsewhere"; await refused("another cwd");
  } finally { x.cleanup(); }
});

test("[lc109] hand_in against the real herdr-queue installed into a temp HOME: done line, report and hand-in", async () => {
  const h0 = tmpDir("hw-tmh-");
  const home = join(h0, "home");
  mkdirSync(home);
  const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
  const inst = spawnSync("bash", [join(REPO, "deploy/queue/install.sh")], { env: { HOME: home, PATH }, encoding: "utf8" });
  assert.equal(inst.status, 0, inst.stderr);
  const bin = join(home, ".local", "bin", "herdr-queue");
  const env = { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p2", HOME: home, PATH };
  const h = harness({ queue: bin, env });
  try {
    setAccess(h, "read");
    put(join(h.dirTeam, "state.json"), JSON.stringify({ session: "shop", dir: h.cwd, prefix: "shop", lead_pane: "w1:p1", lead_terminal: "term_1", roles: { frontend: { pane: "w1:p2", terminal: "term_2" } } }));
    const cli = (pane: string, ...args: string[]) => spawnSync(bin, args, { cwd: h.cwd, env: { ...env, HERDR_PANE_ID: pane }, encoding: "utf8" });
    const a = cli("w1:p1", "assign", "frontend", "rv1", "--title", "Look at the cart", "--kind", "review");
    assert.equal(a.status, 0, a.stderr);
    h.st.name = "shop.frontend";
    await h.start();
    const r = await h.st.registered[0].execute("c", { task: "rv1", summary: "Two findings", verdict: "changes", report: "# Findings\n" }, undefined, undefined, h.ctx());
    assert.equal(r.isError ?? false, false, r.content[0].text);
    assert.match(r.content[0].text, /^ok rv1 done/);
    assert.doesNotMatch(r.content[0].text, /not stored/);
    const log = readFileSync(join(home, ".local", "share", "herdr-webui", "queue", "shop.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const done = log.find((l) => l.t === "done");
    assert.deepEqual([done.task, done.worker, done.by, done.summary, done.report, done.verdict], ["rv1", "frontend", "worker", "Two findings", "rv1.md", "changes"]);
    assert.deepEqual(log.find((l) => l.t === "deliver")?.files.map((f: any) => f.name), ["rv1.md"], "the report is handed in");
    // somebody else's task is not ours to close
    const b = cli("w1:p1", "assign", "lead", "mine", "--title", "Lead work");
    assert.equal(b.status, 0, b.stderr);
    const no = await h.st.registered[0].execute("c2", { task: "mine", summary: "s", report: "r" }, undefined, undefined, h.ctx());
    assert.equal(no.isError, true, no.content[0].text);
    assert.ok(!existsSync(join(h.dirTeam, "reports", "mine.md")));
  } finally { h.cleanup(); rmSync(h0, { recursive: true, force: true }); }
});
