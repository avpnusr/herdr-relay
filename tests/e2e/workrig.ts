// lc98-t1a: the work rig — a throwaway herdr session whose team is a lead and two roles (backend, frontend) running the fake pi
// of workpi.ts, with the real app server against the harness's TEMP home. The lead's queue CLI and every CLI call of the fake pi
// run the CHECKOUT's deploy/queue/herdr-queue.ts through `run()` (the repo dir.ts is the committed `undefined` placeholder),
// with the queue dir of the app's temp home passed in — never the installed command, never the real home.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { editorState } from "../../src/server/editorstate.ts";
import { cleanEnv, rawClient, sleep, startHarness, waitTabKnown, waitUntil, type Harness, type RawClient, type Throwaway } from "./harness.ts";
import { queueDir, terminalOf } from "./roomteamfixture.ts";

export const WORK_REPO = fileURLToPath(new URL("../..", import.meta.url));
export const WORK_PI = fileURLToPath(new URL("./workpi.ts", import.meta.url));
export const WORK_PREFIX = "work";

export interface WorkProgressStep { frac: string; label: string; failed?: number; stages?: string; next?: string }
export interface WorkPlan {
  progress?: WorkProgressStep[];
  /** Extra queue CLI calls of the fake pi (argv arrays), run after the progress steps. */
  commands?: string[][];
  report?: false | { name?: string; text?: string };
  summary?: string;
  done?: boolean;
}
export interface WorkRole { role: string; pane: string; tab: string; terminal: string }
export interface CliResult { status: number; stdout: string; stderr: string }
export interface TypedLine { text: string; at: number }

export interface WorkRig {
  h: Harness;
  s: Throwaway;
  project: string;
  queue: string;
  rigDir: string;
  home: string;
  /** The app's data dir under the temp HOME (queue, teams, work). */
  dataDir: string;
  prefix: string;
  lead: WorkRole;
  roles: Record<string, WorkRole>;
  runner: string;
  ctl: RawClient;
  /** The brief file name/path (<project>/.herdr-team/briefs/<task>.md, 0600). */
  writeBrief(task: string, content: string): string;
  /** A scripted plan for one role (optionally task-specific): workpi.ts reads it on GO. */
  setPlan(role: string, plan: WorkPlan, task?: string): void;
  /** Run the checkout queue CLI as the lead (or the given pane) with the temp queue dir. */
  cli(args: string[], opts?: { pane?: string }): CliResult;
  typed(role: string): TypedLine[];
  actions(role: string): Record<string, unknown>[];
  /** Ask the server's own queue.get on the rig's raw client (the Queue page data). */
  queueAnswer(): Promise<Record<string, unknown>>;
  /** Report a fake pane as idle/working/blocked (the source is workrig). */
  mark(role: string, state: "idle" | "working" | "blocked"): void;
  /** Send one message on a fresh raw connection (works before and after a server restart); waits for a matching frame. */
  ask<T = Record<string, unknown>>(msg: Record<string, unknown>, match: (m: Record<string, unknown>) => boolean, timeout?: number): Promise<T>;
  stop(): Promise<void>;
}

const shq = (v: string): string => `'${v.replace(/'/g, "'\\''")}'`;

/** A default worker of the rig: key, display name, avatar and role label. */
export interface WorkRigMember { key: string; name: string; avatar: string; role: string }
const DEFAULT_MEMBERS: readonly WorkRigMember[] = [
  { key: "backend", name: "Kit", avatar: "kit", role: "Backend developer" },
  { key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer" },
];
const SOURCE = "workrig";

function runnerSource(): string {
  return `import { pathToFileURL } from "node:url";
const repo = process.env.WORKRIG_REPO;
const dir = process.env.WORKRIG_QUEUE_DIR;
if (repo === undefined || dir === undefined) {
  process.stderr.write("herdr-queue: work rig runner needs WORKRIG_REPO and WORKRIG_QUEUE_DIR\\n");
  process.exit(2);
}
const { run } = await import(pathToFileURL(repo + "/deploy/queue/herdr-queue.ts").href);
const r = run(process.argv.slice(2), process.env, { dir });
process.stdout.write(r.out);
process.stderr.write(r.err);
process.exitCode = r.code;
`;
}

export async function createWorkRig(opts: { unit?: boolean; /** Extra worker roles beside the default backend Kit and frontend Ada. */ extraRoles?: readonly WorkRigMember[] } = {}): Promise<WorkRig> {
  const members: readonly WorkRigMember[] = [...DEFAULT_MEMBERS, ...(opts.extraRoles ?? [])];
  const ROLE_KEYS = members.map((m) => m.key);
  const h = await startHarness(opts.unit === true ? { unit: true } : {});
  const ctl = await rawClient(h);
  let stopped = false;
  try {
    const s = h.session;
    const project = realpathSync(s.cwd);
    const qdir = queueDir(h);
    const home = h.home;
    // [lc98-x13 9] the server refuses assignments with no_cli unless the wrapper is an executable file in HOME
    const localBin = join(home, ".local", "bin");
    mkdirSync(localBin, { recursive: true, mode: 0o700 });
    chmodSync(localBin, 0o700);
    const queueStub = join(localBin, "herdr-queue");
    writeFileSync(queueStub, "#!/bin/sh\necho 'herdr-queue: work rig stub' >&2\nexit 127\n", { mode: 0o700 });
    chmodSync(queueStub, 0o700);
    const rigDir = h.mkdir("workrig");
    chmodSync(rigDir, 0o700);
    const teamDir = join(project, ".herdr-team");
    for (const d of [teamDir, join(teamDir, "briefs"), join(teamDir, "reports")]) {
      mkdirSync(d, { recursive: true, mode: 0o700 });
      chmodSync(d, 0o700);
    }
    const dataDir = join(home, ".local", "share", "herdr-webui");
    const runner = join(rigDir, "hq.mjs");
    writeFileSync(runner, runnerSource(), { mode: 0o700 });
    chmodSync(runner, 0o700);
    const binDir = join(rigDir, "bin");
    mkdirSync(binDir, { mode: 0o700 });
    const piLink = join(binDir, "pi");
    symlinkSync(process.execPath, piLink);

    const panes: Record<string, WorkRole> = {};
    const startRole = async (role: string, pane: string, tab: string): Promise<WorkRole> => {
      const args = [
        "--role", role,
        "--rig", rigDir,
        "--queue", qdir,
        "--runner", runner,
        "--repo", WORK_REPO,
        "--home", home,
        "--session", s.name,
        "--pane", pane,
        "--project", project,
      ];
      s.run(`cd ${shq(project)} && exec ${shq(piLink)} ${shq(WORK_PI)} ${args.map(shq).join(" ")}`, pane);
      await waitUntil(`the fake pi of ${role} to show an empty editor screen`, () => editorState(s.read(pane, 30)) === "empty", 20_000);
      return { role, pane, tab, terminal: terminalOf(s, pane) };
    };

    // The lead uses the throwaway's first pane (the shell the harness waited for).
    const lead: WorkRole = await startRole("lead", s.pane, s.tab);
    panes.lead = lead;

    // The two worker roles: one new tab each, running the same fake pi.
    for (const role of ROLE_KEYS) {
      const created = JSON.parse(s.herdr("tab", "create", "--workspace", s.workspace, "--cwd", project, "--label", `work-${role}`)) as {
        result: { root_pane: { pane_id: string }; tab: { tab_id: string } };
      };
      panes[role] = await startRole(role, created.result.root_pane.pane_id, created.result.tab.tab_id);
    }

    const mark = (pane: string, state: "idle" | "working" | "blocked"): void => {
      s.herdr("pane", "report-agent", pane, "--source", SOURCE, "--agent", "pi", "--state", state);
    };
    const paneStatus = (pane: string): string | undefined => {
      const list = JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status?: string }[] } };
      return list.result.panes.find((p) => p.pane_id === pane)?.agent_status;
    };
    const agentNames = (): string[] => {
      const list = JSON.parse(s.herdr("agent", "list")) as { result: { agents: { name?: string }[] } };
      return list.result.agents.map((a) => a.name ?? "");
    };
    const cycle = async (pane: string): Promise<void> => {
      for (let i = 0; i < 40; i++) {
        mark(pane, "working");
        mark(pane, "idle");
        const st = paneStatus(pane);
        if (st === "idle" || st === "done") break;
        await sleep(150);
      }
    };

    mark(lead.pane, "idle");
    await waitTabKnown(h, s.name, lead.tab);
    for (const role of ROLE_KEYS) {
      const r = panes[role]!;
      await cycle(r.pane);
      await waitTabKnown(h, s.name, r.tab);
      try {
        s.herdr("agent", "rename", r.pane, role);
      } catch {
        await cycle(r.pane);
        s.herdr("agent", "rename", r.pane, role);
      }
      await waitUntil(`herdr to know the agent ${role}`, () => agentNames().includes(role), 15_000);
      mark(r.pane, "idle");
    }

    const stateFile = join(teamDir, "state.json");
    writeFileSync(stateFile, JSON.stringify({
      session: s.name,
      dir: project,
      prefix: WORK_PREFIX,
      lead_pane: lead.pane,
      lead_terminal: lead.terminal,
      roles: Object.fromEntries(ROLE_KEYS.map((role) => [role, { pane: panes[role]!.pane, terminal: panes[role]!.terminal }])),
    }), { mode: 0o600 });
    chmodSync(stateFile, 0o600);

    // The team record beside the queue dir (memberStore.read): the same team as state.json, so work.* and owner writes work.
    const teamsDir = join(dataDir, "teams");
    const teamRecDir = join(teamsDir, s.name);
    mkdirSync(teamsDir, { recursive: true, mode: 0o700 });
    chmodSync(teamsDir, 0o700);
    mkdirSync(teamRecDir, { recursive: true, mode: 0o700 });
    chmodSync(teamRecDir, 0o700);
    const memberOf = (m: WorkRigMember, joinedAt: number) => ({
      key: m.key, name: m.name, avatar: m.avatar, role: m.role, access: "write" as const, model: "a/b", thinking: "low" as const,
      prompt: { from: "own" as const }, promptRev: 0, pane: panes[m.key]!.pane, state: "active" as const, joinedAt,
    });
    const recordFile = join(teamRecDir, "record.json");
    writeFileSync(recordFile, JSON.stringify({
      v: 1, session: s.name, dir: project, prefix: WORK_PREFIX, rev: 1,
      order: ROLE_KEYS, sort: "manual",
      lead: { name: "Milo", avatar: "milo", pane: lead.pane, rules: true },
      members: members.map((m, i) => memberOf(m, i + 1)),
      former: [], history: [],
    }), { mode: 0o600 });
    chmodSync(recordFile, 0o600);

    // The app's hub must know all three panes as pi agents before the queue service can match them.
    const tree = await rawClient(h);
    try {
      tree.send({ t: "tree.sub", session: s.name });
      await waitUntil("the app's tree of the work rig", () => {
        const m = tree.msgs.filter((x) => x.t === "tree").at(-1) as {
          tree?: { panes?: Record<string, { agent?: string; agentName?: string; status?: string; gen?: string }> };
        } | undefined;
        const ps = m?.tree?.panes;
        if (ps === undefined) return false;
        const leadPane = ps[lead.pane];
        if (leadPane === undefined || leadPane.agent !== "pi" || typeof leadPane.gen !== "string") return false;
        if (leadPane.status !== "idle" && leadPane.status !== "done") return false;
        for (const role of ROLE_KEYS) {
          const p = ps[panes[role]!.pane];
          if (p === undefined || p.agent !== "pi" || p.agentName !== role || typeof p.gen !== "string") return false;
          if (p.status !== "idle" && p.status !== "done") return false;
        }
        return true;
      }, 20_000);
    } finally {
      tree.close();
    }

    const roles: Record<string, WorkRole> = {};
    for (const role of ROLE_KEYS) roles[role] = panes[role]!;

    const rig: WorkRig = {
      h, s, project, queue: qdir, rigDir, home, dataDir, prefix: WORK_PREFIX, lead, roles, runner, ctl,
      writeBrief(task, content) {
        const file = join(project, ".herdr-team", "briefs", `${task}.md`);
        writeFileSync(file, content, { mode: 0o600 });
        chmodSync(file, 0o600);
        return file;
      },
      setPlan(role, plan, task) {
        const file = join(rigDir, task === undefined ? `plan-${role}.json` : `plan-${role}-${task}.json`);
        writeFileSync(file, JSON.stringify(plan), { mode: 0o600 });
        chmodSync(file, 0o600);
      },
      cli(args, opts) {
        const env = cleanEnv({
          HOME: home,
          HERDR_SESSION: s.name,
          HERDR_PANE_ID: opts?.pane ?? lead.pane,
          WORKRIG_REPO: WORK_REPO,
          WORKRIG_QUEUE_DIR: qdir,
        });
        const r = spawnSync(process.execPath, [runner, ...args], { cwd: project, env, encoding: "utf8", timeout: 20_000 });
        return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
      },
      typed(role) {
        const f = join(rigDir, `typed-${role}.jsonl`);
        if (!existsSync(f)) return [];
        return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as TypedLine);
      },
      actions(role) {
        const f = join(rigDir, `actions-${role}.jsonl`);
        if (!existsSync(f)) return [];
        return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
      },
      async queueAnswer() {
        const before = ctl.msgs.length;
        ctl.send({ t: "queue.get", session: s.name });
        await waitUntil("the rig's queue answer", () => ctl.msgs.slice(before).some((m) => m.t === "queue" && m.session === s.name), 15_000);
        return ctl.msgs.slice(before).find((m) => m.t === "queue" && m.session === s.name)!;
      },
      mark(role, state) {
        mark(panes[role]!.pane, state);
      },
      async ask<T = Record<string, unknown>>(msg: Record<string, unknown>, match: (m: Record<string, unknown>) => boolean, timeout = 15_000): Promise<T> {
        const c = await rawClient(h);
        try {
          const before = c.msgs.length;
          c.send(msg);
          await waitUntil("the rig's raw answer", () => c.msgs.slice(before).some((m) => match(m as Record<string, unknown>)), timeout);
          return c.msgs.slice(before).find((m) => match(m as Record<string, unknown>)) as T;
        } finally {
          c.close();
        }
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        try { ctl.close(); } catch { /* already closed */ }
        await h.stop();
      },
    };
    return rig;
  } catch (e) {
    try { ctl.close(); } catch { /* already closed */ }
    await h.stop().catch(() => {});
    throw e;
  }
}
