// [lc130-p2d] Running-session references for providers.refs: recorded team members plus every
// pane's reported model (lead and Solo count only through a report), and a flag when a running
// session reports no model so the answer can say those sessions are not listed.
import type { RunningRoleRef, RunningSessionRef } from "./refs.ts";

export interface SessionPaneView {
  paneId?: string;
  agent?: string;
  agentName?: string;
  status?: unknown;
  gen?: string;
  reported?: { provider: string; model: string };
}
export interface SessionView {
  name: string;
  state: string;
  record?: { members: readonly { key: string; model?: string }[]; lead?: { pane: string } };
  tree?: { panes: Readonly<Record<string, SessionPaneView>> };
}
export interface CollectedSessionRefs {
  sessions: RunningSessionRef[];
  withoutReport: boolean;
}

const ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const roleKey = (agentName: unknown): string =>
  typeof agentName === "string" && ROLE_RE.test(agentName) && !Object.hasOwn(Object.prototype, agentName) ? agentName : "lead";

const isAgentPane = (p: SessionPaneView): boolean =>
  p.agent !== undefined || p.agentName !== undefined || p.status !== undefined || p.gen !== undefined;
const hasReport = (p: SessionPaneView): boolean =>
  p.reported !== undefined && typeof p.reported.provider === "string" && p.reported.provider.length > 0
  && typeof p.reported.model === "string" && p.reported.model.length > 0;

export function collectRunningSessionRefs(views: readonly SessionView[]): CollectedSessionRefs {
  const sessions: RunningSessionRef[] = [];
  let withoutReport = false;
  for (const v of views) {
    if (typeof v.name !== "string" || v.state !== "running") continue;
    const panes = v.tree?.panes !== undefined ? Object.values(v.tree.panes) : [];
    if (panes.some((p) => isAgentPane(p) && !hasReport(p))) withoutReport = true;
    const reported = panes.filter(hasReport);
    const roles: RunningRoleRef[] = [];
    if (v.record !== undefined) {
      for (const m of v.record.members) roles.push({ key: m.key, ...(m.model !== undefined ? { model: m.model } : {}) });
    }
    for (const p of reported) {
      const rep = p.reported!;
      roles.push({ key: roleKey(p.agentName), model: `${rep.provider}/${rep.model}` });
    }
    if (roles.length > 0) sessions.push({ name: v.name, roles });
  }
  return { sessions, withoutReport };
}
