// [lc130-L] The launch check: did each started pi report the model it was started with? A pane's own pi
// reports its model as herdr pane tokens (display only). Nothing reported is "not_reported", never "same".
import { TEAM_MODEL_RE, type LaunchedModel } from "../shared/team.ts";
import type { SessionTree } from "../shared/protocol.ts";

export const LAUNCH_VERIFY_MS = 20_000;
export const LAUNCH_VERIFY_POLL_MS = 250;

/** One started pi: its pane (the lead, a Solo) or its herdr agent name (a role, an added member). */
export interface LaunchWant { key: string; want: string; pane?: string; agent?: string }

export async function verifyLaunch(wants: readonly LaunchWant[], o: {
  tree: () => SessionTree | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** the operation's own end: the wait never goes past it */
  endsAt: number;
  stopped: () => boolean;
}): Promise<LaunchedModel[]> {
  const until = Math.min(o.now() + LAUNCH_VERIFY_MS, o.endsAt);
  const got = new Map<string, string>();
  for (;;) {
    const panes = Object.values(o.tree()?.panes ?? {});
    for (const w of wants) {
      if (got.has(w.key)) continue;
      const r = panes.find((p) => (w.pane !== undefined ? p.paneId === w.pane : p.agentName === w.agent))?.reported;
      if (r !== undefined) got.set(w.key, `${r.provider}/${r.model}`);
    }
    if (got.size === wants.length || o.stopped() || o.now() >= until) break;
    await o.sleep(LAUNCH_VERIFY_POLL_MS);
  }
  return wants.map(({ key, want }): LaunchedModel => {
    const g = got.get(key);
    if (g === undefined || !TEAM_MODEL_RE.test(g)) return { key, want, state: "not_reported" };
    return { key, want, got: g, state: g === want ? "same" : "different" };
  });
}
