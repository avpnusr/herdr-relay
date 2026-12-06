// The `pi`-named process fixture of the reply-box e2e (extracted from reply.test.ts, which keeps its own copy and stays untouched).
// herdr only accepts `agent.prompt` when the agent is the pane's FOREGROUND PROCESS BY NAME (docs/spike-reply-trace.md D1). So an agent pane runs a symlink named `pi`
// to `cat` (started by its full path as `<dir>/pi -v`, so what it receives is visible) and is marked with
// `herdr pane report-agent <pane> --source e2e-reply --agent pi --state idle|working|blocked`. Everything goes to the THROWAWAY session `h.session` only.
// pace(): one login may send 1 prompt per 1.5 s and 6 per minute (refusals included); pace() waits for a free slot and books it.
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { rawClient, sleep, waitTabKnown, waitUntil, type Harness, type Throwaway } from "./harness.ts";

export type PiState = "idle" | "working" | "blocked";
export interface PiPane { pane: string; tab: string }
export interface PaneInfo { instance: string; gen: string; status: string }
export interface PiFixture {
  /** A new tab with one pane running `<dir>/pi -v`, marked with `state`; the hub knows the tab and the agent status when this returns. */
  agentPane(label: string, state: PiState): Promise<PiPane>;
  mark(t: Throwaway, pane: string, state: PiState): string;
  /** Waits until one more prompt fits the per-login limits, then books it. */
  pace(): Promise<void>;
  /** What the app's hub says about a pane (a raw client follows the same tree), waiting for `status` when given. */
  treeOf(pane: string, status?: string): Promise<PaneInfo>;
}

export function createPiFixture(h: Harness): PiFixture {
  const dir = h.mkdir("pi-fixture-bin");
  const PI = join(dir, "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
  const stamps: number[] = [];

  const mark = (t: Throwaway, pane: string, state: PiState): string => t.herdr("pane", "report-agent", pane, "--source", "e2e-reply", "--agent", "pi", "--state", state);
  /** herdr's own test: is a process named `pi` in the pane's foreground? Read from /proc, not from the app. */
  const foregroundIsPi = (t: Throwaway, pane: string): boolean => {
    try {
      const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
    } catch { return false; }
  };
  const treeOf = async (pane: string, status?: string): Promise<PaneInfo> => {
    const c = await rawClient(h);
    try {
      c.send({ t: "tree.sub", session: h.session.name });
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
  return {
    mark,
    treeOf,
    async agentPane(label, state) {
      const t = h.session;
      const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
      const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
      t.run(`${PI} -v`, fx.pane);
      await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
      mark(t, fx.pane, state);
      await waitTabKnown(h, t.name, fx.tab);
      await treeOf(fx.pane, state);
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
