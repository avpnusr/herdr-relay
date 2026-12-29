// createTeamService with a fake fs, a fake spawn and a fake clock (start team spec, B4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { TEAM_MODEL_RE } from "../shared/team.ts";
import { createTeamService, parseRolesJson, teamEnv, TEAM_CATALOG_TTL_MS, TEAM_CATALOG_DEADLINE_MS, TEAM_STARTS_PER_HOUR } from "./team.ts";
import { TEAM_SCRIPT } from "./teamtrust.ts";
import type { TrustFs } from "./teamtrust.ts";
import type { ModelProbeReply } from "./modelprobe.ts";
import type { ModelList } from "../shared/models.ts";

const UID = 1000;
const OTHER = 1001;
const DIR = "/opt/team";
const SCRIPT = `${DIR}/${TEAM_SCRIPT}`;

const stat = (uid: number, mode: number, kind: "file" | "dir" | "symlink" = "file") => ({
  uid, mode, isFile: () => kind === "file", isDirectory: () => kind === "dir", isSymbolicLink: () => kind === "symlink",
});

const goodFs = (): TrustFs & { readdir(p: string): Promise<string[]> } => {
  const table: Record<string, ReturnType<typeof stat>> = {
    "/": stat(0, 0o755, "dir"),
    "/opt": stat(0, 0o755, "dir"),
    [DIR]: stat(UID, 0o700, "dir"),
    [SCRIPT]: stat(UID, 0o755),
    [`${DIR}/lib`]: stat(UID, 0o755, "dir"),
    [`${DIR}/lib/herdr-team-lib.sh`]: stat(UID, 0o644),
    [`${DIR}/templates`]: stat(UID, 0o755, "dir"),
    [`${DIR}/templates/team.md`]: stat(UID, 0o600),
  };
  // the persona chain under /home/u is healthy for ANY path a persona file asks about
  const readdir = async (p: string): Promise<string[]> => {
    const kids = new Set<string>();
    for (const k of Object.keys(table)) {
      if (k.startsWith(`${p}/`)) kids.add(k.slice(p.length + 1).split("/")[0]!);
    }
    return [...kids];
  };
  const lstat = async (p: string) => {
    if (p === "/home/u") return stat(UID, 0o700, "dir");
    if (p.startsWith("/home/u/")) return p.endsWith(".md") ? stat(UID, 0o600) : stat(UID, 0o700, "dir");
    const e = table[p];
    if (e === undefined) { const err = new Error("no") as NodeJS.ErrnoException; err.code = "ENOENT"; throw err; }
    return e;
  };
  return { lstat, realpath: async (p: string) => p, readdir };
};

// the 9-role catalogue the script would print
const ROLES = ["architect", "planner", "explorer", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"];
const catalogueJson = (roles = ROLES): string => JSON.stringify({
  roles: roles.map((key) => ({
    key, persona: `${key}-persona`, model: "claude-bridge/claude-opus-5-5", thinking: "high", tab: "design", lane: `lane of ${key}`, available: true,
  })),
});

interface SpawnCall { bash: string; argv: string[]; env: NodeJS.ProcessEnv }
interface FakeRun { code: number | null; stdout: string; truncated: boolean }
const fakeSpawn = (outcome: (call: SpawnCall) => FakeRun) => {
  const calls: SpawnCall[] = [];
  const spawn = ((bash: string, argv: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
    calls.push({ bash, argv: [...argv], env: options.env });
    const out = outcome(calls[calls.length - 1]!);
    // a minimal stream pair: the recorded stdout is delivered as one data event, stderr is a sink
    const stdout = { on: (event: string, cb: (d?: Buffer) => void) => { if (event === "data") setTimeout(() => cb(Buffer.from(out.stdout)), 2); } };
    const stderr = { resume: () => {} };
    const fake = { stdout, stderr, pid: 12345 + calls.length };
    const proc = Object.assign(fake, {
      on: (event: string, cb: (a?: unknown, b?: unknown) => void) => {
        if (event === "close") setTimeout(() => cb(out.code, null), 5);
        return proc;
      },
    });
    return proc as unknown as ChildProcess;
  }) as unknown as typeof import("node:child_process").spawn;
  return { spawn, calls };
};

const REAL_PATH = process.env.PATH ?? "/usr/bin:/bin"; // contains pi and jq on this host
const modelRows = (refs: string[]): ModelList => {
  const seen = new Map<string, number>();
  const models = refs.map((ref) => {
    const i = ref.indexOf("/");
    const p = ref.slice(0, i), id = ref.slice(i + 1);
    seen.set(p, (seen.get(p) ?? 0) + 1);
    return { p, id, name: id };
  });
  return { providers: [...seen].map(([p, n]) => ({ p, name: p, n })), models };
};
const DEFAULT_REFS = ["ollama-cloud/glm-5.3", "radius/glm-5.3", "claude-bridge/claude-opus-5-5", "claude-bridge/claude-sonnet-5-5"];
type ProbeLike = { get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply> };
const make = (o: { spawn?: typeof import("node:child_process").spawn; fs?: TrustFs; env?: NodeJS.ProcessEnv; models?: ProbeLike } = {}) => {
  let t = 1_000_000;
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const probe = o.models ?? { get: async () => ({ state: "ok" as const, at: t, list: modelRows(DEFAULT_REFS) }) };
  const svc = createTeamService({
    cfg: { teamSetupDir: DIR, sessionPath: REAL_PATH, herdrBin: "/usr/local/bin/herdr" },
    env: o.env ?? { HOME: "/home/u" },
    now: () => t,
    audit: { log: (event: string, fields: Record<string, string | number> = {}) => audits.push({ event, fields }) },
    uid: UID,
    fs: o.fs ?? goodFs(),
    spawn: o.spawn,
    models: probe,
  });
  return { svc, audits, tick: (ms: number) => { t += ms; }, now: () => t };
};

test("constants", () => {
  assert.equal(TEAM_CATALOG_TTL_MS, 60_000);
  assert.equal(TEAM_CATALOG_DEADLINE_MS, 20_000);
  assert.equal(TEAM_STARTS_PER_HOUR, 3);
});

test("parseRolesJson: exactly the seven keys, the vocabulary shapes, anything off rejects whole", () => {
  const parsed = parseRolesJson(catalogueJson())!;
  const roles = parsed.roles;
  assert.equal(roles.length, 9);
  assert.deepEqual(Object.keys(roles[0]!).sort(), ["available", "key", "lane", "model", "persona", "tab", "thinking"]);
  assert.equal(parsed.lead, undefined, "an old script has no lead default");
  assert.equal(parseRolesJson("{}"), undefined, "no roles key");
  assert.equal(parseRolesJson('{"roles":"x"}'), undefined);
  assert.equal(parseRolesJson('{"roles":[],"x":1}'), undefined, "an extra top key");
  assert.equal(parseRolesJson(catalogueJson(Array.from({ length: 17 }, (_, i) => `r${i}`))), undefined, "17 roles");
  assert.equal(parseRolesJson(catalogueJson(["Evil"])), undefined);
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m x", thinking: "high", tab: "design", lane: "l", available: true }] })), undefined, "a model with a space");
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "../x", thinking: "high", tab: "design", lane: "l", model: "m", available: true }] })), undefined, "a persona with ..");
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "max", tab: "design", lane: "l", available: true }] })), undefined, "thinking outside the enum");
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "l", available: "yes" }] })), undefined);
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "a".repeat(300), available: true }] })), undefined, "a huge lane");
  assert.equal(parseRolesJson(JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "a\u001bl", available: true }] })), undefined, "an ESC in the lane");
  assert.equal(parseRolesJson("not json"), undefined);
});

test("[lc94 B3] parseRolesJson accepts the 7-field and 8-field forms; access is optional read/write", () => {
  const seven = parseRolesJson(catalogueJson())!;
  assert.deepEqual(seven.roles[0]!.access, undefined, "7-field form has no access");
  const withAccess = JSON.stringify({ roles: [0, 1].map((i) => ({
    key: ["a", "b"][i], persona: "p", model: "m", thinking: "high", tab: "design", lane: "l", available: true,
    access: i === 0 ? "read" : "write",
  })) });
  const eight = parseRolesJson(withAccess)!;
  assert.equal(eight.roles[0]!.access, "read");
  assert.equal(eight.roles[1]!.access, "write");
  const badAccess = JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "l", available: true, access: "admin" }] });
  assert.equal(parseRolesJson(badAccess), undefined, "invalid access refuses whole");
  const extra = JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "l", available: true, access: "read", extra: 1 }] });
  assert.equal(parseRolesJson(extra), undefined, "9 fields refused");
  assert.equal("access" in seven.roles[0]!, false, "7-field form gains no access key");
  const nullAccess = JSON.stringify({ roles: [{ key: "a", persona: "p", model: "m", thinking: "high", tab: "design", lane: "l", available: true, access: null }] });
  assert.equal(parseRolesJson(nullAccess), undefined, "null access refuses whole");
});

test("teamEnv: the childEnv allowlist plus PATH and HERDR_BIN; HERDR_* and HERDR_TEAM_* never survive", () => {
  const env = teamEnv(
    { HOME: "/home/u", PATH: "/should-not-leak", HERDR_SESSION: "evil", HERDR_TEAM_TEST_UID: "5", HERDR_TEAM_AGENTS_DIR: "/x", HERDR_TEAM_MODEL_BACKEND: "evil-model", LANG: "C.UTF-8" } as NodeJS.ProcessEnv,
    { sessionPath: "/usr/bin:/bin", herdrBin: "/usr/local/bin/herdr" },
  );
  assert.deepEqual( Object.keys(env).sort(), ["HERDR_BIN", "HOME", "LANG", "PATH"]);
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.HERDR_BIN, "/usr/local/bin/herdr");
});

test("[lc90-t13] teamEnv: only the up child gets exactly HERDR_SESSION and HERDR_PANE_ID; catalogue runs get no HERDR_*", () => {
  const base = { HOME: "/home/u", PATH: "/should-not-leak", HERDR_SESSION: "evil", HERDR_PANE_ID: "evil", HERDR_TAB_ID: "evil", HERDR_SOCKET_PATH: "/evil.sock", HERDR_ENV: "1", HERDR_TEAM_MODEL_BACKEND: "evil-model", LANG: "C.UTF-8" } as NodeJS.ProcessEnv;
  const cfg = { sessionPath: "/usr/bin:/bin", herdrBin: "/usr/local/bin/herdr" };
  const up = teamEnv(base, cfg, { session: "webui-test-1", pane: "w1:p7" });
  assert.deepEqual(Object.keys(up).sort(), ["HERDR_BIN", "HERDR_PANE_ID", "HERDR_SESSION", "HOME", "LANG", "PATH"]);
  assert.equal(up.HERDR_SESSION, "webui-test-1");
  assert.equal(up.HERDR_PANE_ID, "w1:p7");
  assert.equal(up.HERDR_TAB_ID, undefined);
  // no up options (the roles --json catalogue): no HERDR_* from the parent and none added
  const catalogue = teamEnv(base, cfg);
  assert.deepEqual(Object.keys(catalogue).sort(), ["HERDR_BIN", "HOME", "LANG", "PATH"]);
  // invalid values are dropped, never passed through
  const bad = teamEnv(base, cfg, { session: "bad name", pane: "w1:p7" });
  assert.equal(bad.HERDR_SESSION, undefined);
  const badPane = teamEnv(base, cfg, { session: "webui-test-1", pane: "../p1" });
  assert.equal(badPane.HERDR_PANE_ID, undefined);
});

test("[lc90-t13] real script with fakebin: HERDR_SESSION/HERDR_PANE_ID make state.json record lead_pane and lead_terminal", () => {
  const root = tmpDir("hw-t13-");
  const repo = new URL("../..", import.meta.url).pathname;
  const fakebin = join(repo, "team-setup", "tests", "fakebin");
  const script = join(repo, "team-setup", "herdr-team-small.sh");
  const proj = join(root, "proj"), agents = join(root, "agents"), home = join(root, "home"), fd = join(root, "fx"), log = join(root, "herdr.log");
  for (const d of [proj, agents, home, join(fd, "pane"), join(fd, "agent")]) mkdirSync(d, { recursive: true });
  for (const p of ["explorer", "backend-developer", "test-engineer", "code-reviewer", "security-reviewer", "architect", "planner", "frontend-developer", "debugger", "senior-developer"]) writeFileSync(join(agents, `${p}.md`), `# ${p}\n`);
  writeFileSync(join(fd, "pane", "w1_p1"), JSON.stringify({ pane_id: "w1:p1", tab_id: "w1:t1", terminal_id: "term_L1", workspace_id: "w1", cwd: proj, agent_status: "unknown" }));
  writeFileSync(join(fd, "agent", "lead"), JSON.stringify({ name: "lead", pane_id: "w1:p1", agent_status: "idle" }));
  writeFileSync(join(fd, "seq"), "9\n");
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  assert.ok(realGit !== "", "git is available for the real script");
  assert.equal(spawnSync(realGit, ["init", "-q", proj], { encoding: "utf8" }).status, 0);
  const env = {
    HOME: home,
    PATH: `${fakebin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    LANG: "C.UTF-8",
    HERDR_TEAM_AGENTS_DIR: agents,
    FAKE_HERDR_LOG: log,
    FAKE_CWD: proj,
    FAKE_DIR: fd,
    REAL_GIT: realGit,
    HERDR_SESSION: "T",
    HERDR_PANE_ID: "w1:p1",
  };
  const out = spawnSync("bash", [script, "up", "--session", "T", "--dir", proj], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const st = JSON.parse(readFileSync(join(proj, ".herdr-team", "state.json"), "utf8")) as { lead_pane: string; lead_terminal: string };
  assert.equal(st.lead_pane, "w1:p1", "the lead's root pane is recorded");
  assert.equal(st.lead_terminal, "term_L1", "the lead's terminal comes from that pane");
});

test("[lc90-t13] start: the host up child gets HERDR_SESSION/HERDR_PANE_ID, the catalogue gets none, the runner is unchanged", async () => {
  const { spawn, calls } = fakeSpawn((call) => (call.argv[1] === "roles" ? { code: 0, stdout: catalogueJson(), truncated: false } : { code: 0, stdout: "", truncated: false }));
  const m = make({
    spawn: spawn as never,
    env: { HOME: "/home/u", HERDR_SESSION: "evil", HERDR_PANE_ID: "evil", HERDR_TAB_ID: "evil", HERDR_TEAM_MODEL_BACKEND: "x" } as NodeJS.ProcessEnv,
  });
  await m.svc.catalog();
  const run = await m.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["explorer"], endsAt: 1_000_000 + 123_456, leadPane: "w1:p7" });
  assert.ok(run);
  const cat = calls.find((c) => c.argv[1] === "roles")!;
  assert.equal(cat.env.HERDR_SESSION, undefined, "catalogue run: no HERDR_SESSION");
  assert.equal(cat.env.HERDR_PANE_ID, undefined, "catalogue run: no HERDR_PANE_ID");
  assert.equal(cat.env.HERDR_TAB_ID, undefined);
  const up = calls.at(-1)!;
  assert.equal(up.argv[1], "up");
  assert.equal(up.env.HERDR_SESSION, "webui-test-1");
  assert.equal(up.env.HERDR_PANE_ID, "w1:p7");
  for (const k of ["HERDR_TAB_ID", "HERDR_SOCKET_PATH", "HERDR_WORKSPACE_ID", "HERDR_ENV"]) assert.equal(up.env[k], undefined, `no ${k} reaches up`);
  // containers: the runner receives the same shape (no leadPane and no HERDR_* added)
  let seen: { roles: readonly string[]; deadlineMs: number; models?: Record<string, string>; leadPane?: string } | undefined;
  const m2 = make({
    spawn: spawn as never,
    env: { HOME: "/home/u", HERDR_SESSION: "evil", HERDR_PANE_ID: "evil" } as NodeJS.ProcessEnv,
  });
  await m2.svc.catalog();
  await m2.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["explorer"], endsAt: 1_000_000 + 123_456, leadPane: "w1:p7", runner: async (o) => { seen = { ...o }; return undefined; } });
  assert.equal(seen?.leadPane, undefined, "the container runner gets no leadPane");
});

test("off: null without audit, enabled() false", async () => {
  let t = 1_000_000;
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const svc = createTeamService({
    cfg: { teamSetupDir: undefined, sessionPath: "/usr/bin", herdrBin: "/herdr" },
    env: { HOME: "/home/u" }, now: () => t, audit: { log: (event: string, fields: Record<string, string | number> = {}) => audits.push({ event, fields }) }, uid: UID,
  });
  assert.equal(svc.enabled(), false);
  assert.equal(await svc.catalog(), null);
  assert.equal(audits.length, 0);
});

test("catalog: trust failure -> null, ONE audit line, cached 60 s; valid -> entries in table order; single-flight", async () => {
  const fs = goodFs();
  const origLstat = fs.lstat.bind(fs);
  fs.lstat = async (p: string) => {
    if (p === SCRIPT) { const e = new Error("no") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
    return origLstat(p); // everything else stays healthy: the FIRST failure is the script
  };
  const { spawn, calls } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: spawn as never, fs });
  assert.equal(await m.svc.catalog(), null, "the script is missing: trust fails");
  assert.equal(m.audits.length, 1);
  assert.ok(m.audits[0]!.fields.why === "script");
  assert.equal((await m.svc.catalog()) === null, true, "cached");
  assert.equal(m.audits.length, 1, "no second audit inside the TTL");
  assert.equal(calls.length, 0, "nothing was ever spawned");
  m.tick(61_000);
  assert.equal((await m.svc.catalog()) === null, true, "still failing after the retry");
  assert.equal(m.audits.length, 1, "the SAME reason audits once");
  void fs;
});

test("catalog: a valid answer returns the entries; hostile catalogues reject whole and cache the failure", async () => {
  const { spawn: okSpawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: okSpawn as never });
  const roles = await m.svc.catalog();
  assert.equal(roles!.length, 9);
  assert.equal(roles![3]!.key, "backend", "table order");
  assert.equal(m.audits.length, 0, "success audits nothing");
  m.tick(61_000);
  const { spawn: badSpawn, calls: badCalls } = fakeSpawn(() => ({ code: 0, stdout: '{"roles":[]}', truncated: false }));
  const m2 = make({ spawn: badSpawn as never });
  assert.equal(await m2.svc.catalog(), null, "an empty catalogue rejects whole (parse)");
  assert.ok(m2.audits.some((a) => a.event === "team_unavailable" && a.fields.why === "parse"));
  assert.equal(badCalls.length, 1);
  assert.equal(await m2.svc.catalog(), null, "the failure is cached");
  assert.equal(badCalls.length, 1, "no second spawn inside the TTL");
  m2.tick(61_000);
  assert.equal(await m2.svc.catalog(), null, "after the TTL: retry (still bad)");
  assert.equal(badCalls.length, 2);
});

test("catalog: exit 1, truncated stdout, an exec error -> null + the exec/parse tokens", async () => {
  for (const [out, why] of [
    [{ code: 1, stdout: "", truncated: false }, "exec"],
    [{ code: 0, stdout: `${catalogueJson()}${"x".repeat(70_000)}`, truncated: false }, "parse"], // over the 64 KiB cap: runScript truncates
    [{ code: null, stdout: "", truncated: false }, "exec"],
  ] as const) {
    const { spawn } = fakeSpawn(() => out as FakeRun);
    const m = make({ spawn: spawn as never });
    assert.equal(await m.svc.catalog(), null);
    assert.ok(m.audits.some((a) => a.fields.why === why), `token ${why}`);
  }
});

test("catalog: the spawn argv and env are exactly the spec (bash named, roles --json, no HERDR_*)", async () => {
  const { spawn, calls } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: spawn as never, env: { HOME: "/home/u", HERDR_SESSION: "evil", HERDR_TEAM_MODEL_BACKEND: "x" } as NodeJS.ProcessEnv });
  await m.svc.catalog();
  assert.equal(calls[0]!.bash, "/usr/bin/bash");
  assert.deepEqual(calls[0]!.argv, [SCRIPT, "roles", "--json"]);
  assert.deepEqual(Object.keys(calls[0]!.env).sort(), ["HERDR_BIN", "HOME", "PATH"]);
  assert.equal(calls[0]!.env.PATH, REAL_PATH, "PATH = the config sessionPath");
  assert.equal(calls[0]!.env.HERDR_BIN, "/usr/local/bin/herdr");
});

test("catalog: pi and jq must be findable on the session PATH (no exec), else the tools token", async () => {
  // an injectable PATH lookup: without pi and jq the catalogue is null with why: tools
  const { spawn, calls } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: spawn as never });
  const svc = createTeamService({
    cfg: { teamSetupDir: DIR, sessionPath: "/nonexistent-bin", herdrBin: "/herdr" },
    env: { HOME: "/home/u" }, now: () => m.now(), audit: { log: () => {} },
    uid: UID, fs: goodFs(), spawn: spawn as never,
  });
  assert.equal(await svc.catalog(), null, "neither pi nor jq live on /nonexistent-bin");
  assert.equal(m.audits.length, 0, "the audit collector belongs to the other service");
  void calls;
});

test("prepare: table-order canonicalisation, unknown/unavailable/duplicate-free-empty -> roles, null catalogue -> off, persona trust failure -> off + audit", async () => {
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: spawn as never });
  const r = await m.svc.prepare(["tests", "backend", "explorer"]);
  assert.ok(r.ok);
  assert.deepEqual((r as { roles: string[] }).roles, ["explorer", "backend", "tests"], "catalogue order");
  for (const bad of [["nonesuch"], ["a", "a"]]) {
    const rr = await m.svc.prepare(bad as string[]);
    assert.ok(!rr.ok && rr.why === "roles", JSON.stringify(bad));
  }
  { // an unavailable role: a catalogue where secrev is present but not available
    const unavailable = JSON.parse(catalogueJson()) as { roles: Array<{ key: string; available: boolean }> };
    unavailable.roles.find((r) => r.key === "secrev")!.available = false;
    const { spawn } = fakeSpawn(() => ({ code: 0, stdout: JSON.stringify(unavailable), truncated: false }));
    const mu = make({ spawn: spawn as never });
    const rr = await mu.svc.prepare(["secrev"]);
    assert.ok(!rr.ok && rr.why === "roles", "an unavailable role");
  }
  assert.equal((await m.svc.prepare([])).ok, false, "a duplicate-free empty list");
  const off = await make().svc.prepare(["backend"]);
  assert.ok(!off.ok && off.why === "off", "no teamSetupDir: the catalogue is null");
  // a persona trust failure: the fs rejects the persona file
  const fsBad = goodFs();
  (fsBad.lstat as unknown as (p: string) => Promise<unknown>) = async (p: string) => {
    if (p.includes("agents/")) { const e = new Error("no") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
    return stat(UID, 0o700, "dir");
  };
  const m2 = make({ spawn: spawn as never, fs: fsBad });
  await m2.svc.catalog();
  const pr = await m2.svc.prepare(["backend"]);
  assert.ok(!pr.ok && pr.why === "off", "the persona chain is broken");
  assert.ok(m2.audits.some((a) => a.event === "team_unavailable"));
  // a hostile key never reaches a spawn
  const m3 = make({ spawn: spawn as never });
  const bad = await m3.svc.prepare(["a;b"] as unknown as string[]);
  assert.ok(!bad.ok && bad.why === "roles");
});

test("take(fp): 3/hour per login AND 6/hour overall; nothing consumed on a refusal", async () => {
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const m = make({ spawn: spawn as never });
  const ok = (fp: string): boolean => m.svc.take(fp) !== undefined;
  assert.equal(ok("a"), true);
  assert.equal(ok("a"), true);
  assert.equal(ok("a"), true);
  assert.equal(ok("a"), false, "login a used 3: the 4th refused");
  assert.equal(ok("b"), true, "login b still can (and the overall budget only counts 3)");
  assert.equal(ok("c"), true, "the 5th overall");
  assert.equal(ok("d"), true, "the 6th overall");
  assert.equal(ok("e"), false, "the 7th overall refused");
  m.tick(3600_000);
  assert.equal(ok("a"), true, "the windows slid");
});

test("start: the exact argv, roles joined and never starting with -, the trust re-check, the deadline passes through", async () => {
  const { spawn, calls } = fakeSpawn((call) => (call.argv[1] === "roles" ? { code: 0, stdout: catalogueJson(), truncated: false } : { code: 0, stdout: "", truncated: false }));
  const m = make({ spawn: spawn as never });
  await m.svc.catalog();
  const run = await m.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["explorer", "backend"], endsAt: 1_000_000 + 123_456 });
  assert.ok(run);
  const c = calls.at(-1)!;
  assert.deepEqual(c.argv, [SCRIPT, "up", "--session", "webui-test-1", "--dir", "/home/u/dev", "--roles", "explorer,backend"]);
  // a failing trust check spawns nothing
  const fsBad = goodFs();
  (fsBad.lstat as unknown as (p: string) => Promise<unknown>) = async (p: string) => {
    if (p === SCRIPT) { const e = new Error("no") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
    return stat(UID, 0o700, "dir");
  };
  const m2 = make({ spawn: spawn as never, fs: fsBad });
  assert.equal(await m2.svc.start({ name: "s", dir: "/d", roles: ["backend"], endsAt: 1_200_000 }), undefined);
  assert.equal(calls.filter((x) => x.argv[1] === "up").length, 1, "no new spawn");
});

// --- B4 fix: the start re-check uses the CATALOGUE personas, not the role keys (M1) -----------------

test("start re-check: personas come from the catalogue, a group-writable backend-developer.md fails, a stray backend.md is irrelevant", async () => {
  // a catalogue whose persona names differ from the keys (the real table: backend -> backend-developer)
  const cat = JSON.parse(catalogueJson()) as { roles: Array<{ key: string; persona: string }> };
  for (const r of cat.roles) r.persona = `${r.key}-developer`;
  const { spawn, calls } = fakeSpawn(() => ({ code: 0, stdout: JSON.stringify(cat), truncated: false }));
  // the fs answers for ANY /home/u path: a group-writable backend-developer.md
  const fsGood = goodFs();
  const origLstat = fsGood.lstat.bind(fsGood);
  fsGood.lstat = async (p: string) => {
    if (p === "/home/u/.pi/agent/agents/backend-developer.md") return stat(UID, 0o660, "file"); // group-writable
    return origLstat(p);
  };
  const m = make({ spawn: spawn as never, fs: fsGood });
  await m.svc.catalog();
  const run = await m.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["backend"], endsAt: 1_200_000 });
  assert.equal(run, undefined, "the CATALOGUE persona file is the one inspected: a broken one refuses");
  // the role-KEY-named file is irrelevant: a healthy backend-developer.md passes even with a stray backend.md
  const fsOk = goodFs();
  const origOk = fsOk.lstat.bind(fsOk);
  fsOk.lstat = async (p: string) => {
    if (p === "/home/u/.pi/agent/agents/backend.md") return stat(OTHER, 0o777, "file"); // a stray file nobody looks at
    if (p.endsWith("-developer.md")) return stat(UID, 0o600, "file");
    return origOk(p);
  };
  const m2 = make({ spawn: spawn as never, fs: fsOk });
  await m2.svc.catalog();
  const run2 = await m2.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["backend"], endsAt: 1_200_000 });
  assert.ok(run2, "the re-check looked at backend-developer.md, not backend.md");
  assert.ok(calls.some((c) => c.argv[1] === "up" && c.argv.includes("backend")), "the team started");
});

// --- B5-final: F1 -- 'too late after prep' is a distinct marker, never conflated with a refusal ----

test("start returns { late: true } below TEAM_MIN_MS (never undefined): a refusal stays undefined", async () => {
  const { spawn } = fakeSpawn((call) => (call.argv[1] === "roles" ? { code: 0, stdout: catalogueJson(), truncated: false } : { code: 0, stdout: "", truncated: false }));
  const m = make({ spawn: spawn as never });
  await m.svc.catalog();
  // the prep (catalogue + trust) consumed the clock: endsAt - now - the post-run budget < TEAM_MIN_MS
  const late = await m.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["backend"], endsAt: 1_050_000 });
  assert.deepEqual(late, { late: true }, "'too late after prep' is the late marker, distinct from a refusal");
  // a refused start (a broken persona file) is STILL undefined: the two never mix
  const fsBad = goodFs();
  const orig = fsBad.lstat.bind(fsBad);
  fsBad.lstat = async (p: string) => {
    if (p === "/home/u/.pi/agent/agents/backend-developer.md") return stat(OTHER, 0o666, "file"); // group-writable
    return orig(p);
  };
  const m2 = make({ fs: fsBad });
  await m2.svc.catalog();
  assert.equal(await m2.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["backend"], endsAt: 1_200_000 }), undefined, "a trust refusal is undefined");
});

test("[lc40] T4: personaFileOf - the one derivation, and the decision-7 cross-check (the default piAgentFrom equals the persona dir's parent)", async () => {
  const { personaFileOf } = await import("./team.ts");
  const { validateContainers } = await import("./containersconfig.ts");
  const { dirname } = await import("node:path");
  assert.equal(personaFileOf("/home/u", "backend-developer"), "/home/u/.pi/agent/agents/backend-developer.md", "the pin");
  // decision 7: the catalogue's persona dir (dirname of personaFileOf) IS the default
  // config's piAgentFrom + "/agents" - pinned, never a runtime refusal (the e2e uses a
  // temp piAgentFrom)
  const cfg = validateContainers({ enabled: false }, "/home/u")!;
  assert.equal(cfg.credentials.piAgentFrom, "/home/u/.pi/agent", "the default piAgentFrom");
  assert.equal(cfg.credentials.piAgentFrom + "/agents", dirname(personaFileOf("/home/u", "x")), "the persona source dir matches");
});

// --- [lc40] T5: the runner parameter, the overlap defence, refund(fp) ---

const make5 = (o: { spawn?: typeof import("node:child_process").spawn; overlaps?: (dir: string) => boolean } = {}) => {
  let t = 1_000_000;
  const { spawn, calls } = fakeSpawn((call) => (call.argv[1] === "roles" ? { code: 0, stdout: catalogueJson(), truncated: false } : { code: 0, stdout: "", truncated: false }));
  const svc = createTeamService({
    cfg: { teamSetupDir: DIR, sessionPath: REAL_PATH, herdrBin: "/usr/local/bin/herdr" },
    env: { HOME: "/home/u" },
    now: () => t,
    audit: { log: () => {} },
    uid: UID,
    fs: goodFs(),
    spawn: (o.spawn ?? spawn) as never,
    ...(o.overlaps !== undefined ? { overlaps: o.overlaps } : {}), // [lc40] T6-FIX 6] the predicate dep (the runtime's overlapsDir)
  });
  return { svc, calls, tick: (ms: number) => { t += ms; } };
};
const fakeRun = (): { run: import("./teamrun.ts").Run } => {
  let settled: ((r: import("./teamrun.ts").RunResult) => void) | undefined;
  const result = new Promise<import("./teamrun.ts").RunResult>((res) => { settled = res; });
  setTimeout(() => settled!({ code: 0, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false }), 1);
  return { run: { result, abort: async () => {} } };
};

test("[lc40] T5: start with a runner - the same prep, the late marker, deadlineMs = endsAt - now - TEAM_POST_RUN_MS, the runner's answer passes through", async () => {
  const { TEAM_POST_RUN_MS, TEAM_MIN_MS } = await import("../shared/team.ts");
  const m = make5();
  await m.svc.catalog();
  const runnerCalls: Array<{ roles: readonly string[]; deadlineMs: number }> = [];
  const run = await m.svc.start({ name: "webui-test-1", dir: "/home/u/dev", roles: ["explorer", "backend"], endsAt: 1_000_000 + 300_000, runner: async (ro) => { runnerCalls.push({ ...ro }); return fakeRun().run; } });
  assert.ok(run, "a runner run");
  assert.equal(runnerCalls.length, 1, "the runner was used INSTEAD of the host spawn");
  assert.equal(m.calls.filter((x) => x.argv[1] === "up").length, 0, "no host up spawn");
  assert.deepEqual(runnerCalls[0]!.roles, ["explorer", "backend"], "the roles pass through");
  assert.equal(runnerCalls[0]!.deadlineMs, 1_000_000 + 300_000 - 1_000_000 - TEAM_POST_RUN_MS, "deadlineMs = endsAt - now - TEAM_POST_RUN_MS");
  // a runner returning undefined passes through (the lifecycle tallies script_failed)
  const none = await m.svc.start({ name: "s", dir: "/d", roles: ["backend"], endsAt: 1_000_000 + 300_000, runner: async () => undefined });
  assert.equal(none, undefined, "undefined passes through");
  // the late marker still wins below TEAM_MIN_MS (the runner is never called)
  let lateRunner = 0;
  const late = await m.svc.start({ name: "s", dir: "/d", roles: ["backend"], endsAt: 1_000_000 + TEAM_MIN_MS - 1, runner: async () => { lateRunner += 1; return fakeRun().run; } });
  assert.deepEqual(late, { late: true }, "the late marker wins");
  assert.equal(lateRunner, 0, "the runner is not called below the minimum");
});

test("[lc40] T6-FIX 6] a HOST run (no runner) on a dir the OVERLAPS predicate refuses returns undefined; a non-overlapping host run and a runner run are unaffected", async () => {
  const { pathsOverlap } = await import("./containerpaths.ts");
  const mkO = (dir: string) => (x: string): boolean => pathsOverlap(x, dir);
  const m = make5({ overlaps: mkO("/home/u/dev/proj-a") });
  await m.svc.catalog();
  assert.equal(await m.svc.start({ name: "s", dir: "/home/u/dev/proj-a", roles: ["backend"], endsAt: 1_000_000 + 300_000 }), undefined, "equal");
  assert.equal(await m.svc.start({ name: "s", dir: "/home/u/dev/proj-a/sub", roles: ["backend"], endsAt: 1_000_000 + 300_000 }), undefined, "a child of the container dir");
  assert.equal(await m.svc.start({ name: "s", dir: "/home/u/dev", roles: ["backend"], endsAt: 1_000_000 + 300_000 }), undefined, "a parent of the container dir");
  assert.ok(await m.svc.start({ name: "s", dir: "/home/u/dev/proj-b", roles: ["backend"], endsAt: 1_000_000 + 300_000 }), "a sibling prefix (proj-b vs proj-a) is NOT an overlap: the host run proceeds");
  const okHost = await m.svc.start({ name: "s2", dir: "/home/u/dev/proj-c", roles: ["backend"], endsAt: 1_000_000 + 300_000 });
  assert.ok(okHost, "a non-overlapping host run proceeds (the host spawn)");
  // a runner run on an overlapping dir is FINE (a container team runs on its own entry dir)
  const m2 = make5({ overlaps: mkO("/home/u/dev/proj-a") });
  await m2.svc.catalog();
  let called = 0;
  const r = await m2.svc.start({ name: "s", dir: "/home/u/dev/proj-a", roles: ["backend"], endsAt: 1_000_000 + 300_000, runner: async () => { called += 1; return fakeRun().run; } });
  assert.ok(r && called === 1, "the runner run is never refused by the overlaps predicate");
});

test("[lc40] T5-FIX m4: the token API - take/refund across logins (the base rows on the new interface)", async () => {
  const m = make5();
  const a1 = m.svc.take("a");
  const a2 = m.svc.take("a");
  const a3 = m.svc.take("a");
  assert.ok(a1 !== undefined && a2 !== undefined && a3 !== undefined, "three tokens");
  assert.equal(m.svc.take("a"), undefined, "the 4th refused");
  m.svc.refund(a3); // the latest take of a
  assert.ok(m.svc.take("a") !== undefined, "the refunded slot is back");
  // the global list is refunded too: 3 for a + 3 for b = 6 (full), refund one of a's -> the 7th fits
  const m2 = make5();
  const ax = m2.svc.take("a"); m2.svc.take("a"); m2.svc.take("a");
  m2.svc.take("b"); m2.svc.take("b"); m2.svc.take("b");
  assert.equal(m2.svc.take("c"), undefined, "the 7th overall refused (6 full)");
  assert.ok(ax !== undefined);
  m2.svc.refund(ax);
  assert.ok(m2.svc.take("c") !== undefined, "the global slot came back with the login's");
  // b is unaffected by a's refund
  assert.equal(m2.svc.take("b"), undefined, "b is full (3) and unaffected");
});

test("m4: take returns a token; refund(token) removes exactly THAT entry once, a second refund is a no-op, a pruned token refunds nothing", async () => {
  const m0 = make5();
  m0.svc.take("a"); m0.svc.take("a"); m0.svc.take("a");
  assert.equal(m0.svc.take("a"), undefined, "a refused take returns undefined (no token)");
  const m = make5();
  const tA = m.svc.take("a");
  assert.ok(tA !== undefined && typeof tA === "object", "take returns a token object");
  const tB = m.svc.take("a");
  assert.ok(tB !== undefined && tB !== tA, "a unique token per take");
  m.svc.refund(tB);
  m.svc.refund(tB); // the second refund is a no-op
  assert.equal(m.svc.take("a") !== undefined, true, "a is back to 2 in-window (B refunded once, A kept)");
  assert.equal(m.svc.take("a") !== undefined, true, "3");
  assert.equal(m.svc.take("a"), undefined, "the 4th refused");
  // a FORGED token object is a no-op (the refund removes by identity)
  const m2 = make5();
  m2.svc.take("a"); m2.svc.take("a"); m2.svc.take("a");
  m2.svc.take("b"); m2.svc.take("b"); m2.svc.take("b"); // 6 overall: full
  m2.svc.refund({ fp: "b", at: 1, id: 1 } as never);
  assert.equal(m2.svc.take("c"), undefined, "the forged token refunds nothing: the global budget stays full");
  // refund after the 1 h window prune: the OLD token is gone, a refund of it must not remove a NEWER take
  const m3 = make5();
  const old = m3.svc.take("a");
  m3.tick(3_600_000 + 1); // the window slid: the entry is pruned on the next take
  m3.svc.take("a"); // a fresh take (the lists pruned the old one)
  m3.svc.take("a");
  m3.svc.take("a"); // a full (3 in-window)
  assert.ok(old !== undefined);
  m3.svc.refund(old); // the pruned token: a NO-OP
  assert.equal(m3.svc.take("a"), undefined, "the pruned token's refund removed no newer take: a is still full");
  assert.equal(m3.svc.take("b") !== undefined, true, "and the global list kept all of a's takes (no forged refund)");
});

// --- [lc51] T3: the models contract on the server -------------------------------------------------

const catalogueWithLead = (leadModel: string | null): string => {
  const j = JSON.parse(catalogueJson()) as { roles: unknown };
  return JSON.stringify(leadModel === null ? { roles: j.roles } : { roles: j.roles, lead: { model: leadModel } });
};

test("[lc51] parseRolesJson: the ONLY extra top key is lead, exactly { model }", () => {
  const withLead = parseRolesJson(catalogueWithLead("claude-bridge/claude-sonnet-5-5"));
  assert.ok(withLead !== undefined && withLead.lead === "claude-bridge/claude-sonnet-5-5", "the lead default is kept as the string");
  assert.equal(withLead?.roles.length, 9);
  assert.equal(parseRolesJson('{ "roles": [], "lead": { "model": "m", "lane": "l" } }'), undefined, "lead with an extra key");
  assert.equal(parseRolesJson('{ "roles": [], "lead": { "model": "a b" } }'), undefined, "lead with a bad model");
  assert.equal(parseRolesJson('{ "roles": [], "lead": "x" }'), undefined, "lead is not an object");
  assert.equal(parseRolesJson(catalogueWithLead(null))?.lead, undefined, "an old script: no lead key");
  assert.equal(parseRolesJson('{ "roles": [1], "lead": { "model": "m" } }'), undefined, "still the roles rules");
});

const makeWithCatalogue = (stdout: string) => {
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout, truncated: false }));
  return make({ spawn: spawn as never });
};

test("[lc51] prepare with models: allowlist + catalogue defaults, checked BEFORE the persona trust", async () => {
  const m = makeWithCatalogue(catalogueJson());
  const ok = await m.svc.prepare(["backend"], { backend: "ollama-cloud/glm-5.3" });
  assert.ok(ok.ok && "models" in ok && ok.models?.backend === "ollama-cloud/glm-5.3", "a listed model rides along");
  const odd = await m.svc.prepare(["backend"], { backend: "vendor/strange-1" });
  assert.ok(!odd.ok && odd.why === "model", "not on the list and not this role's default");
  const def = await m.svc.prepare(["backend"], { backend: "claude-bridge/claude-opus-5-5" });
  assert.ok(def.ok && def.models === undefined, "the role's catalogue default is accepted and omitted (deviations only)");
  for (const bad of [{ backend: "a=b" }, { backend: "-x" }, { backend: "" }]) {
    const rr = await m.svc.prepare(["backend"], bad as Record<string, string>);
    assert.ok(!rr.ok && rr.why === "model", JSON.stringify(bad));
  }
  const foreign = await m.svc.prepare(["backend"], { frontend: "ollama-cloud/glm-5.3" });
  assert.ok(!foreign.ok && foreign.why === "model", "a key outside the picked roles");
  // the lead entry: on the list or the lead default
  const mLead = makeWithCatalogue(catalogueWithLead("claude-bridge/claude-sonnet-5-5"));
  const leadDef = await mLead.svc.prepare(["backend"], { lead: "claude-bridge/claude-sonnet-5-5" });
  assert.ok(leadDef.ok && leadDef.models === undefined, "the lead default is accepted and omitted");
  const leadList = await mLead.svc.prepare(["backend"], { lead: "ollama-cloud/glm-5.3" });
  assert.ok(leadList.ok && leadList.models?.lead === "ollama-cloud/glm-5.3");
  assert.ok(!(await mLead.svc.prepare(["backend"], { lead: "vendor/strange-2" })).ok, "lead not on the list and not the default");
  // a catalogue WITHOUT a lead default: the lead override only from the list
  const mOld = makeWithCatalogue(catalogueJson());
  const oldList = await mOld.svc.prepare(["backend"], { lead: "claude-bridge/claude-opus-5-5" });
  assert.ok(oldList.ok && oldList.models?.lead === "claude-bridge/claude-opus-5-5", "no default known: only the list");
  assert.ok(!(await mOld.svc.prepare(["backend"], { lead: "vendor/strange-3" })).ok);
  // the ORDER: a model refusal happens before the persona trust - a broken fs still answers model, not off.
  // Positive control: the SAME broken fs with a valid model answers off (the trust really ran).
  // the trust seam fails ONLY on persona files (the agents dir): the script/dir chain stays healthy,
  // so the catalogue trust passes and ONLY the prepare-level trust breaks
  const base = goodFs();
  const fsBad: TrustFs = { ...base, lstat: async (p: string) => {
    if (p.includes(".pi/agent/agents/")) { const e = new Error("no") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
    return base.lstat(p);
  } };
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const mb = make({ spawn: spawn as never, fs: fsBad });
  const before = await mb.svc.prepare(["backend"], { backend: "vendor/strange-4" });
  assert.ok(!before.ok && before.why === "model", "the allowlist check ran before the trust");
  assert.equal(mb.audits.filter((a) => a.event === "team_unavailable").length, 0, "the trust seam was never called");
  await mb.svc.catalog(); // warm the cache: the model refusal must not depend on a fresh catalogue walk
  const after = await make({ spawn: spawn as never, fs: fsBad }).svc.prepare(["backend"], { backend: "claude-bridge/claude-opus-5-5" });
  assert.ok(!after.ok && after.why === "off", "positive control: with a valid model the broken trust answers off");
});

test("[lc51] leadModel: the catalogue's lead default, undefined for an old script", async () => {
  const m = makeWithCatalogue(catalogueWithLead("claude-bridge/claude-sonnet-5-5"));
  assert.equal(await m.svc.leadModel(), "claude-bridge/claude-sonnet-5-5");
  const mOld = makeWithCatalogue(catalogueJson());
  assert.equal(await mOld.svc.leadModel(), undefined, "an old script has no lead default");
});

test("[lc51] start with models: --model pairs in roles order, lead last; the runner receives models; without models the argv is unchanged", async () => {
  const { spawn, calls } = fakeSpawn((call) => (call.argv[1] === "roles" ? { code: 0, stdout: catalogueJson(), truncated: false } : { code: 0, stdout: "", truncated: false }));
  const m = make({ spawn: spawn as never });
  await m.svc.catalog();
  const run = await m.svc.start({
    name: "webui-test-1", dir: "/home/u/dev", roles: ["explorer", "backend"], endsAt: 1_000_000 + 123_456,
    models: { backend: "ollama-cloud/glm-5.3", explorer: "radius/glm-5.3", lead: "claude-bridge/claude-opus-5-5" },
  });
  assert.ok(run);
  const c = calls.at(-1)!;
  assert.deepEqual(c.argv, [SCRIPT, "up", "--session", "webui-test-1", "--dir", "/home/u/dev", "--roles", "explorer,backend",
    "--model", "explorer=radius/glm-5.3", "--model", "backend=ollama-cloud/glm-5.3", "--model", "lead=claude-bridge/claude-opus-5-5"], "roles order, lead last, one --model per override");
  // without models: exactly today's argv (the new test at top pins today's shape already)
  const bare = await m.svc.start({ name: "w2", dir: "/d", roles: ["backend"], endsAt: 1_000_000 + 123_456 });
  assert.ok(bare);
  assert.deepEqual(calls.at(-1)!.argv.filter((a) => a !== SCRIPT), ["up", "--session", "w2", "--dir", "/d", "--roles", "backend"], "no --model without models");
  // the runner receives models
  let seen: { roles: readonly string[]; deadlineMs: number; models?: Record<string, string> } | undefined;
  const m2 = make({ spawn: spawn as never });
  await m2.svc.catalog();
  await m2.svc.start({
    name: "w3", dir: "/d", roles: ["backend"], endsAt: 1_000_000 + 123_456, models: { lead: "ollama-cloud/glm-5.3" },
    runner: async (o) => { seen = { ...o }; return undefined; },
  });
  assert.deepEqual(seen?.models, { lead: "ollama-cloud/glm-5.3" });
  assert.deepEqual(seen?.roles, ["backend"]);
});

test("[lc51 t4b] prepare resolves the lead ONCE: models.lead wins over the catalogue default; off-list catalogue defaults are accepted and omitted", async () => {
  // a catalogue whose defaults are NOT on TEAM_ALLOWED_MODELS (the review's 'vendor/custom-*' rows)
  const oddCatalogue = JSON.stringify({
    roles: [{ key: "backend", persona: "backend-developer", model: "vendor/custom-1", thinking: "high", tab: "design", lane: "l", available: true }],
    lead: { model: "vendor/custom-2" },
  });
  const m = makeWithCatalogue(oddCatalogue);
  // the role's own default is accepted and omitted even though it is off-list
  const defRole = await m.svc.prepare(["backend"], { backend: "vendor/custom-1" });
  assert.ok(defRole.ok && defRole.models === undefined, "the role default is accepted off-list and omitted");
  const defLead = await m.svc.prepare(["backend"], { lead: "vendor/custom-2" });
  assert.ok(defLead.ok && defLead.models === undefined, "the lead default is accepted off-list and omitted");
  // positive controls: a value that is NEITHER the default NOR listed is refused
  assert.ok(!(await makeWithCatalogue(oddCatalogue).svc.prepare(["backend"], { backend: "vendor/custom-3" })).ok);
  assert.ok(!(await makeWithCatalogue(oddCatalogue).svc.prepare(["backend"], { lead: "vendor/custom-3" })).ok);
  // precedence: models.lead wins over the catalogue default
  const both = await m.svc.prepare(["backend"], { lead: "ollama-cloud/glm-5.3" });
  assert.ok(both.ok && (both as { lead?: string }).lead === "ollama-cloud/glm-5.3", "models.lead wins (= the swap-operand test)");
  assert.ok((await m.svc.prepare(["backend"]) as { lead?: string }).lead === "vendor/custom-2", "without an override: the catalogue default");
  // an old script (no lead default): no override -> lead undefined
  assert.ok((await makeWithCatalogue(catalogueJson()).svc.prepare(["backend"]) as { lead?: string }).lead === undefined);
});

test("[lc51 t4b] parseRolesJson refuses a role key 'lead' (the override key is reserved)", () => {
  const j = JSON.parse(catalogueJson()) as { roles: Array<{ key: string }> };
  j.roles[0]!.key = "lead";
  assert.equal(parseRolesJson(JSON.stringify(j)), undefined);
  assert.ok(parseRolesJson(catalogueJson()) !== undefined, "positive control: another key works");
});

// --- [lc90-t2] the model gate is the probed list, not TEAM_ALLOWED_MODELS --------------------------
test("[lc90-t2] prepare uses the probed list: new providers pass, old allowlist ids not in the list refuse, defaults need no probe", async () => {
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueWithLead("claude-bridge/claude-sonnet-5-5"), truncated: false }));
  const calls: Array<{ refresh?: boolean; maxAgeMs?: number }> = [];
  const list = modelRows(["LocalAI/llama-3", "LocalAI/llama-3:q4"]);
  const probe: ProbeLike = { get: async (refresh, maxAgeMs) => { calls.push({ ...(refresh !== undefined ? { refresh } : {}), ...(maxAgeMs !== undefined ? { maxAgeMs } : {}) }); return { state: "ok", at: 1_000_000, list }; } };
  const m = make({ spawn: spawn as never, models: probe });
  const ok = await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3" });
  assert.ok(ok.ok && ok.models?.backend === "LocalAI/llama-3", "a fresh-list provider outside the old allowlist passes");
  assert.deepEqual(calls, [{ refresh: false, maxAgeMs: 300_000 }], "the list is asked fresh (at most 5 min old)");
  const colon = await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3:q4" });
  assert.ok(colon.ok && colon.models?.backend === "LocalAI/llama-3:q4", "a colon in an id passes");
  for (const old of ["ollama-cloud/glm-5.3", "radius/glm-5.3", "vendor/strange-1"]) {
    const r = await m.svc.prepare(["backend"], { backend: old });
    assert.ok(!r.ok && r.why === "model", `${old} is not in this list (old allowlist no longer decides)`);
  }
  const n = calls.length;
  const def = await m.svc.prepare(["backend"], { backend: "claude-bridge/claude-opus-5-5", lead: "claude-bridge/claude-sonnet-5-5" });
  assert.ok(def.ok && def.models === undefined, "role and lead defaults pass as before");
  assert.equal(calls.length, n, "no probe when every value equals its default");
});

test("[lc90-t2] prepare: a stale or failed list leaves only the defaults; no list fails closed", async () => {
  const { spawn } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const good = modelRows(["LocalAI/llama-3"]);
  let reply: ModelProbeReply = { state: "ok", at: 1_000_000 - 6 * 60_000, list: good };
  const probe: ProbeLike = { get: async () => reply };
  const m = make({ spawn: spawn as never, models: probe });
  const old = await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3" });
  assert.ok(!old.ok && old.why === "model", "a 6 min old list is not accepted even if the reply says ok");
  reply = { state: "ok", at: 1_000_000 - 4 * 60_000, list: good };
  assert.ok((await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3" })).ok, "4 min old is within the 5 min window");
  reply = { state: "ok", at: 1_000_000 - 6 * 60_000, stale: true, list: good };
  assert.ok(!(await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3" })).ok, "old list after a failed probe: defaults only");
  reply = { state: "failed", at: 1_000_000 };
  const failed = await m.svc.prepare(["backend"], { backend: "LocalAI/llama-3" });
  assert.ok(!failed.ok && failed.why === "model", "failed probe: a non-default override refuses");
  const def = await m.svc.prepare(["backend"], { backend: "claude-bridge/claude-opus-5-5" });
  assert.ok(def.ok && def.models === undefined, "the role default still starts when no list is available");
  // no probe dep at all = no list = defaults only
  const { spawn: spawn2 } = fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false }));
  const mNo = (() => {
    let t = 1_000_000;
    return createTeamService({
      cfg: { teamSetupDir: DIR, sessionPath: REAL_PATH, herdrBin: "/usr/local/bin/herdr" },
      env: { HOME: "/home/u" }, now: () => t,
      audit: { log: () => {} }, uid: UID, fs: goodFs(), spawn: spawn2 as never,
    });
  })();
  const noProbe = await mNo.prepare(["backend"], { backend: "LocalAI/llama-3" });
  assert.ok(!noProbe.ok && noProbe.why === "model");
  assertEqualsOk(await mNo.prepare(["backend"], { backend: "claude-bridge/claude-opus-5-5" }));
});
const assertEqualsOk = (r: Awaited<ReturnType<ReturnType<typeof createTeamService>["prepare"]>>) => assert.ok(r.ok && r.models === undefined);

test("[lc130-L] prepare strict: a table default must be listed too; refs name every picked role's model", async () => {
  const cat = catalogueJson();
  const roleDefault = parseRolesJson(cat)!.roles.find((r) => r.key === "backend")!.model;
  const listedSvc = make({ spawn: fakeSpawn(() => ({ code: 0, stdout: cat, truncated: false })).spawn as never, models: { get: async () => ({ state: "ok" as const, at: 1_000_000, list: modelRows(["ollama-cloud/glm-5.3"]) }) } }).svc;
  const loose = await listedSvc.prepare(["backend"], { backend: roleDefault });
  assert.ok(loose.ok, "unset: the role table default passes unlisted, as before");
  assert.deepEqual(loose.ok && loose.refs, { backend: roleDefault });
  const strict = await listedSvc.prepare(["backend"], { backend: roleDefault }, true);
  assert.ok(!strict.ok && strict.why === "model", "strict: the default is not startable here");
  const chosen = await listedSvc.prepare(["backend"], { backend: "ollama-cloud/glm-5.3" }, true);
  assert.ok(chosen.ok);
  assert.deepEqual(chosen.ok && chosen.refs, { backend: "ollama-cloud/glm-5.3" });
});

test("[lc130-L3] piDefault: pi's listed default as a ref; none, unknown or no fresh list answers undefined", async () => {
  const ask = async (def: unknown, state = "ok") => {
    const list = { ...modelRows(["lm/m1"]), ...(def !== undefined ? { default: def } : {}) };
    const { svc } = make({ spawn: fakeSpawn(() => ({ code: 0, stdout: catalogueJson(), truncated: false })).spawn as never, models: { get: async () => ({ state, at: 1_000_000, list } as never) } });
    return svc.piDefault!();
  };
  assert.equal(await ask({ p: "lm", id: "m1" }), "lm/m1");
  assert.equal(await ask({ p: "openrouter", id: "openai/gpt-4.1" }), "openrouter/openai/gpt-4.1");
  assert.equal(await ask(undefined), undefined, "no default");
  assert.equal(await ask({ p: "unknown", id: "unknown" }), undefined, "pi's spelling for none");
  assert.equal(await ask({ p: "lm", id: "m1" }, "failed"), undefined, "no list");
});
