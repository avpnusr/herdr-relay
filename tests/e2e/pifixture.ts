// The `pi`-named process fixture of the reply-box e2e (extracted from reply.test.ts, which keeps its own copy and stays untouched).
// herdr only accepts `agent.prompt` when the agent is the pane's FOREGROUND PROCESS BY NAME (docs/spike-reply-trace.md D1). So an agent pane runs a symlink named `pi`
// to `cat` (started by its full path as `<dir>/pi -v`, so what it receives is visible) and is marked with
// `herdr pane report-agent <pane> --source e2e-reply --agent pi --state idle|working|blocked`. Everything goes to the THROWAWAY session `h.session` only.
// pace(): one login may send 1 prompt per 1.5 s and 6 per minute (refusals included); pace() waits for a free slot and books it.
//
// THE PLANTED PANE (the "last message of the agent" [lc61]): a pane can carry a pi SESSION FILE, and only under the official source `herdr:pi` -- three traps
// (.herdr-team/reports/lc61-x1.md): the pane must run a foreground process named `pi` (or every report of it is dropped silently); ONE source owns the pane
// (a report of another source is rejected); and every later state report must repeat `--agent-session-path`, or the path is wiped again. `plantedPane` does all of it.
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { rawClient, sleep, waitTabKnown, waitUntil, type Harness, type Throwaway } from "./harness.ts";

export type PiState = "idle" | "working" | "blocked";
export interface PiPane { pane: string; tab: string }
export interface PaneInfo { instance: string; gen: string; status: string }
export interface PiFixture {
  /** A new tab with one pane running `<dir>/pi -v`, marked with `state`; the hub knows the tab and the agent status when this returns. */
  agentPane(label: string, state: PiState, t?: Throwaway): Promise<PiPane>;
  mark(t: Throwaway, pane: string, state: PiState): string;
  /** A new tab with one pane running `<dir>/pi -v` whose pi SESSION FILE is planted (`file`); every report of that pane goes to the source `herdr:pi`. */
  plantedPane(label: string, state: PiState, file: string, t?: Throwaway): Promise<PiPane>;
  /** A new tab with one pane running `<dir>/pi -v` whose pi SESSION FILE is planted (`file`) AND whose agent is NAMED `name`: the role of the pane is then
   * `<session>.<name>` (the lead is the pane WITHOUT a name). The name is herdr's own (`herdr agent rename`), so it shows up in the app's tree.
   * WITHOUT a file (`file` undefined) the pane has no session file at all: it is an agent of the team with no conversation to read.
   * `fresh: true` reports the wanted state DIRECTLY (no working->idle cycle): herdr counts a working->idle cycle as a FINISHED agent ("done"), so an agent that must stay idle needs this. */
  namedPlantedPane(name: string, state: PiState, file: string | undefined, t?: Throwaway, opts?: { fresh?: boolean }): Promise<PiPane>;
  /** A state report that KEEPS a planted session path (a report without the path wipes the plant). */
  markWithSession(t: Throwaway, pane: string, state: PiState, file: string): string;
  /** A pi session file (JSONL) under the app's sessions root inside the harness home: the root 0700 and inside the home, the file 0600 (the reader's rules). */
  sessionFile(name: string, content: string): string;
  /** Waits until one more prompt fits the per-login limits, then books it. */
  pace(): Promise<void>;
  /** What the app's hub says about a pane (a raw client follows the same tree), waiting for `status` when given. */
  treeOf(pane: string, status?: string, t?: Throwaway): Promise<PaneInfo>;
}

export function createPiFixture(h: Harness): PiFixture {
  const dir = h.mkdir("pi-fixture-bin");
  const PI = join(dir, "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
  const stamps: number[] = [];

  const mark = (t: Throwaway, pane: string, state: PiState): string => t.herdr("pane", "report-agent", pane, "--source", "e2e-reply", "--agent", "pi", "--state", state);
  // herdr keeps one seq per (pane, source) and ignores a report whose seq is not FRESH: one counter for the whole fixture is monotonic per pane too.
  let seq = 100;
  const nextSeq = (): string => String(seq++);
  /** Plants the session path from scratch: only `report-agent-session` can, and only the official source `herdr:pi` may carry a path. */
  const plant = (t: Throwaway, pane: string, file: string): string =>
    t.herdr("pane", "report-agent-session", pane, "--source", "herdr:pi", "--agent", "pi", "--seq", nextSeq(), "--session-start-source", "startup", "--agent-session-path", file);
  /** A state report that keeps the planted path (without the path the plant is wiped). */
  const markWithSession = (t: Throwaway, pane: string, state: PiState, file: string): string =>
    t.herdr("pane", "report-agent", pane, "--source", "herdr:pi", "--agent", "pi", "--state", state, "--seq", nextSeq(), "--agent-session-path", file);
  /** The app's pi sessions root under the harness home: the reader wants it 0700 and inside the home, the file 0600 and a plain `.jsonl`. */
  const sessionFile = (name: string, content: string): string => {
    const root = join(h.home, ".pi", "agent", "sessions");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    const file = join(root, name);
    writeFileSync(file, content, { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
  };
  /** herdr's own test: is a process named `pi` in the pane's foreground? Read from /proc, not from the app. */
  const foregroundIsPi = (t: Throwaway, pane: string): boolean => {
    try {
      const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
    } catch { return false; }
  };
  /** A new tab with one pane running `<dir>/pi -v` (a foreground process named `pi`: herdr needs it to accept any report of that pane). */
  const newPiTab = async (label: string, t: Throwaway): Promise<PiPane> => {
    const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
    const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
    t.run(`${PI} -v`, fx.pane);
    await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
    return fx;
  };
  const treeOf = async (pane: string, status?: string, t: Throwaway = h.session): Promise<PaneInfo> => {
    const c = await rawClient(h);
    try {
      c.send({ t: "tree.sub", session: t.name });
      let info: PaneInfo | undefined;
      await waitUntil(`the tree to show ${pane}${status ? ` as ${status}` : ""}`, () => {
        const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string; panes?: Record<string, { status?: string; gen?: string }> } } | undefined;
        const p = m?.tree?.panes?.[pane];
        if (!m?.tree?.instance || !p || p.status === undefined || p.gen === undefined || (status !== undefined && p.status !== status)) return false;
        info = { instance: m.tree.instance, gen: p.gen, status: p.status };
        return true;
      }, 20_000);
      return info!;
    } finally { c.close(); }
  };
  /** The agent status of a pane as herdr sees it (herdr's own pane list). */
  const paneAgentStatus = (t: Throwaway, pane: string): string | undefined => {
    try {
      const panes = (JSON.parse(t.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } }).result.panes;
      return panes.find((p) => p.pane_id === pane)?.agent_status;
    } catch { return undefined; }
  };
  /** The names of herdr's agents (the tree's `agentName` comes from here). */
  const agentNames = (t: Throwaway): string[] => {
    try {
      const agents = (JSON.parse(t.herdr("agent", "list")) as { result: { agents: { name?: string }[] } }).result.agents;
      return agents.map((a) => a.name ?? "");
    } catch { return []; }
  };
  return {
    mark,
    markWithSession,
    sessionFile,
    treeOf,
    async agentPane(label, state, t = h.session) {
      const fx = await newPiTab(label, t);
      mark(t, fx.pane, state);
      await waitTabKnown(h, t.name, fx.tab);
      await treeOf(fx.pane, state, t);
      return fx;
    },
    async plantedPane(label, state, file, t = h.session) {
      const fx = await newPiTab(label, t);
      plant(t, fx.pane, file); // the plant comes FIRST: a state report before it is dropped (the pane has no session ref yet)
      markWithSession(t, fx.pane, state, file);
      await waitTabKnown(h, t.name, fx.tab);
      await treeOf(fx.pane, state, t); // the hub's snapshot (and so its agent_session) is the one the tree was built from
      return fx;
    },
    async namedPlantedPane(name, state, file, t = h.session, opts) {
      const fx = await newPiTab(name, t);
      if (file !== undefined) plant(t, fx.pane, file); // the plant comes FIRST: a state report before it is dropped (the pane has no session ref yet)
      // the working->idle cycle until herdr's PANE knows the agent: the rename needs an agent in herdr's snapshot (one report is not enough)
      const cycle = async (): Promise<void> => {
        for (let attempt = 0; attempt < 40; attempt++) {
          if (file !== undefined) { markWithSession(t, fx.pane, "working", file); markWithSession(t, fx.pane, "idle", file); }
          else { mark(t, fx.pane, "working"); mark(t, fx.pane, "idle"); }
          const s = paneAgentStatus(t, fx.pane);
          if (s === "idle" || s === "done") break;
          await sleep(150);
        }
      };
      // `fresh`: the wanted state is reported directly - a working->idle cycle would leave herdr with a FINISHED agent ("done")
      if (opts?.fresh === true) { if (file !== undefined) markWithSession(t, fx.pane, state, file); else mark(t, fx.pane, state); }
      else await cycle();
      await waitTabKnown(h, t.name, fx.tab);
      await treeOf(fx.pane, undefined, t); // the hub's snapshot knows the pane as an agent
      try {
        t.herdr("agent", "rename", fx.pane, name); // the role of the pane is now `<session>.<name>`
      } catch {
        await cycle(); // herdr does not know the agent yet: the working->idle cycle makes it
        t.herdr("agent", "rename", fx.pane, name);
      }
      await waitUntil(`herdr to know the agent ${name}`, () => agentNames(t).includes(name), 15_000);
      if (file !== undefined) markWithSession(t, fx.pane, state, file); // the wanted state (with the path: a report without it would wipe the plant)
      else mark(t, fx.pane, state);
      await treeOf(fx.pane, undefined, t);
      return fx;
    },
    async pace() {
      for (;;) {
        const now = Date.now();
        while (stamps.length > 0 && now - stamps[0] > 62_000) stamps.shift();
        if (stamps.length < 6 && now - (stamps.at(-1) ?? 0) >= 1800) break;
        await sleep(250);
      }
      stamps.push(Date.now());
    },
  };
}
