// Hostile-tree hardening ([lc35] T6): the container's herdr server is ADVERSARIAL - its
// session dir is container-controlled, so every snapshot and event it sends is capped and
// revalidated here before it mutates hub state. The host path never passes through this
// module (a GUARD row pins a valid small tree comes back deepEqual).
import { isPaneId, isTabId } from "./ids.ts";
import { sanitizeLabel } from "../shared/text.ts";
import type { SessionTree } from "../shared/protocol.ts";

const MAX_PANES = 256;
const MAX_TABS = 256; // counted per TREE (not per workspace): [T6-fix2 m8]
const MAX_WORKSPACES = 64;
const STRING_CAP = 200;
const STATUSES = new Set(["idle", "working", "blocked", "done", "unknown"]);

/** A pane/tab/workspace id that fails the rules is DROPPED, never trusted. */
function okId(v: unknown): boolean {
  return typeof v === "string" && v.length > 0 && v.length <= STRING_CAP && /^[A-Za-z0-9:_-]+$/.test(v);
}

function okText(v: unknown): string | undefined {
  // [T6-fix2 m8] an empty string is ACCEPTED (a fresh shell can have an empty title);
  // only the length is capped
  return typeof v === "string" ? sanitizeLabel(v, STRING_CAP) : undefined;
}

/**
 * Harden one SessionTree from a container session: at most 256 panes and 256 tabs kept in
 * tree order, at most 64 workspaces, every string capped at 200 (sanitizeLabel), unknown
 * agent statuses become "unknown", ids revalidated (isPaneId/isTabId where the shape is
 * known, the charset rule otherwise); ids that fail are DROPPED with their subtree.
 * undefined for a structurally invalid tree.
 */
export function hardenTree(t: unknown): SessionTree | undefined {
  if (typeof t !== "object" || t === null || Array.isArray(t)) return undefined;
  const r = t as Record<string, unknown>;
  const name = okText(r.name);
  const instance = okText(r.instance);
  if (name === undefined || instance === undefined) return undefined;
  if (typeof r.panes !== "object" || r.panes === null || Array.isArray(r.panes)) return undefined;
  const out: SessionTree = {
    name,
    instance,
    workspaces: [],
    panes: {},
  };
  let tabCount = 0; // [T6-fix2 m8] the tab cap is per TREE
  if (r.workspaces !== undefined) {
    if (!Array.isArray(r.workspaces)) return undefined;
    for (const w of r.workspaces) {
      if (out.workspaces.length >= MAX_WORKSPACES) break; // kept in tree order
      if (typeof w !== "object" || w === null || Array.isArray(w)) return undefined;
      const wid = (w as Record<string, unknown>).workspaceId;
      const wlabel = okText((w as Record<string, unknown>).label);
      if (!okId(wid) || wlabel === undefined) continue; // dropped
      const tabs: SessionTree["workspaces"][number]["tabs"] = [];
      if (Array.isArray((w as Record<string, unknown>).tabs)) {
        for (const tb of (w as Record<string, unknown>).tabs as unknown[]) {
          if (tabCount >= MAX_TABS) break; // [T6-fix2 m8] the per-TREE tab cap
          if (typeof tb !== "object" || tb === null || Array.isArray(tb)) return undefined;
          const tid = (tb as Record<string, unknown>).tabId;
          const tlabel = okText((tb as Record<string, unknown>).label);
          if (!isTabId(tid) || tlabel === undefined) continue; // dropped
          const panes: string[] = [];
          if (Array.isArray((tb as Record<string, unknown>).paneIds)) {
            for (const pid of (tb as Record<string, unknown>).paneIds as unknown[]) {
              if (panes.length >= MAX_PANES) break;
              if (isPaneId(pid)) panes.push(pid as string);
            }
          }
          tabs.push({ tabId: tid, label: tlabel, paneIds: panes });
          tabCount++;
        }
      }
      out.workspaces.push({ workspaceId: wid as string, label: wlabel, tabs });
    }
  }
  let paneCount = 0;
  for (const [pid, p] of Object.entries(r.panes)) {
    if (paneCount >= MAX_PANES) break;
    if (!isPaneId(pid)) continue; // dropped
    if (typeof p !== "object" || p === null || Array.isArray(p)) return undefined;
    const pr = p as Record<string, unknown>;
    const title = okText(pr.title);
    if (title === undefined) continue;
    const status = typeof pr.status === "string" && STATUSES.has(pr.status) ? pr.status : "unknown"; // "pwned" -> unknown
    out.panes[pid] = {
      paneId: pid,
      tabId: isTabId(pr.tabId) ? (pr.tabId as string) : "",
      workspaceId: okId(pr.workspaceId) ? (pr.workspaceId as string) : "",
      cwd: okText(pr.cwd) ?? "",
      title,
      ...(typeof pr.gen === "string" && /^[0-9a-f]{8}$/.test(pr.gen) ? { gen: pr.gen } : {}), // gen revalidated: the prompt gate compares it
      ...(pr.agentName !== undefined && okText(pr.agentName) !== undefined ? { agentName: okText(pr.agentName) } : {}),
      status: status as NonNullable<SessionTree["panes"][string]["status"]>,
    };
    paneCount++;
  }
  // [T6-fix2 m8] a tab referencing a missing pane id drops that id (the plan row): the
  // pane set is known only now, after the panes were built
  const paneSet = new Set(Object.keys(out.panes));
  for (const w of out.workspaces) {
    for (const t of w.tabs) t.paneIds = t.paneIds.filter((pid) => paneSet.has(pid));
  }
  return out;
}
