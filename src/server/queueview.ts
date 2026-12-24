// lc59 Q5: the READ-ONLY server queue view: a session name -> QueueAnswer built from the
// queue log, the team's state.json and the hub's tree. It never writes, never creates the
// queue dir and never touches the worker queue service's clocks or notice state.
import type { SessionTree } from "../shared/protocol.ts";
import { lstatSync, realpathSync } from "node:fs";
import {
  ROLES_MAX, TIME_MAX, WORKER_STATUSES, buildWorkers, emptyAnswer, liveAsks, liveWaits, type QueueAnswer, type QueueWaiting, type RoleFact, type WorkerPaneFacts, type WorkerStatus,
} from "../shared/queueview.ts";
import { ROLE_RE } from "../shared/queueassign.ts";
import { buildAssignments } from "../shared/assignview.ts";
import { isSessionName } from "./ids.ts";
import { queueWorkers, readQueue, readRecord, readTeam } from "./queuefile.ts";
import { matchLead, matchWorker } from "./workermatch.ts";

export interface QueueViewDeps {
  dir: string; // the absolute queue dir (as the worker queue gets it)
  hub: {
    sessions(): { name: string; state: string }[];
    tree(name: string): SessionTree | undefined;
    workedAt?(name: string, paneId: string): number | undefined;
  };
  isContainer: (session: string) => boolean;
  inputAt?: (name: string, paneId: string) => number | undefined; // owner input fact for asks
  waitingOf?: (name: string, worker: string) => QueueWaiting | undefined; // [lc94-b29a] delivery service's waiting map
  startedAt?: number; // S2: server start time for the workedAt ask fallback; defaults to Date.now() at creation
  uid?: number; // test seam for readTeam
  now?: () => number; // clock seam; defaults to Date.now
}

const SKIPPED_MAX = 1_000_000; // clamp to the shared parser's COUNT_MAX (a garbage log at the read cap would otherwise be refused by the client)
const clampTime = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= TIME_MAX ? v : undefined;

// the queue dir checks of ensureIdeasDir WITHOUT mkdirSync: real 0700 dir, own uid, no symlink
const queueDirOk = (dir: string, uid: number): boolean => {
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory()) return false; // a symlink, a file
    if (st.uid !== uid) return false;
    if ((st.mode & 0o077) !== 0) return false;
    return realpathSync(dir) === dir; // no symlink anywhere in the chain
  } catch {
    return false; // a missing dir is the normal "no queue yet"
  }
};

export function createQueueView(d: QueueViewDeps): (session: string) => QueueAnswer {
  const startedAt = d.startedAt ?? Date.now(); // captured once at creation (S2)
  return (session: string): QueueAnswer => {
    try {
      if (!isSessionName(session) || !d.hub.sessions().some((s) => s.name === session && s.state === "running")) {
        return emptyAnswer("unknown");
      }
      if (d.isContainer(session)) return emptyAnswer("container");
      const tree = d.hub.tree(session);
      if (tree === undefined) return emptyAnswer("unknown");
      if (!queueDirOk(d.dir, d.uid ?? process.getuid?.() ?? 0)) return emptyAnswer("none");
      // shortcut: sync read of up to the log cap per ask, memoise on size+mtime if logs grow
      const r = readQueue(d.dir, session);
      if (r === undefined) return emptyAnswer("none"); // unreadable (symlink, dir, FIFO, I/O)
      if (r.state === "too_large") return emptyAnswer("too_large");
      const q = r.q;
      const now = (d.now ?? Date.now)();
      if (q.entries.length === 0 && q.holds.size === 0 && !q.holdAll && q.waits.size === 0 && q.assigns.length === 0 && q.asks.size === 0) {
        return { state: "none", holdAll: false, skipped: Math.min(q.skipped, SKIPPED_MAX), workers: [] };
      }
      // [lc62/d2] the team dir: newest of the LATEST add (same rule as the delivery
      // service), the wait with the highest ts, and the last assign; ties keep add, then wait
      let teamDir: string | undefined;
      let teamTs: number | undefined;
      const last = q.entries[q.entries.length - 1];
      if (last !== undefined) { teamDir = last.dir; teamTs = last.ts; }
      let waitTs: number | undefined;
      let waitDir: string | undefined;
      for (const w of q.waits.values()) {
        if (waitTs === undefined || w.ts > waitTs) { waitTs = w.ts; waitDir = w.dir; }
      }
      if (waitDir !== undefined && (teamTs === undefined || waitTs! > teamTs)) { teamDir = waitDir; teamTs = waitTs; }
      const lastAssign = q.assigns[q.assigns.length - 1];
      if (lastAssign !== undefined && (teamTs === undefined || lastAssign.ts > teamTs)) {
        teamDir = lastAssign.dir; teamTs = lastAssign.ts;
      }
      let askTs: number | undefined;
      let askDir: string | undefined;
      for (const a of q.asks.values()) {
        if (a.ts > now + 60_000) continue; // N3: a future-dated ask must not pick the team dir
        if (askTs === undefined || a.ts > askTs) { askTs = a.ts; askDir = a.dir; }
      }
      if (askDir !== undefined && (teamTs === undefined || askTs! > teamTs)) { teamDir = askDir; teamTs = askTs; }
      const team = teamDir !== undefined ? readTeam(teamDir, session, { uid: d.uid }) : undefined;
      const factOf = (w: string): WorkerPaneFacts => {
        if (team === undefined || !team.ok) return { pane: "unknown" };
        if (!Object.hasOwn(team.roles, w)) return { pane: "absent" };
        const rec = team.roles[w]!;
        const m = matchWorker(tree, rec, w);
        if (m.matches && m.panes === 1) {
          const st = m.p?.status;
          const status = st !== undefined && WORKER_STATUSES.includes(st) ? (st as WorkerStatus) : undefined;
          const workedAt = clampTime(d.hub.workedAt?.(session, rec.pane));
          const started = clampTime(rec.started);
          return {
            pane: "ok",
            ...(status !== undefined ? { status } : {}),
            ...(started !== undefined ? { started } : {}),
            ...(workedAt !== undefined ? { workedAt } : {}),
            ...(rec.model !== undefined ? { model: rec.model } : {}),
          };
        } else if (m.matches && m.panes > 1) {
          return { pane: "duplicate" };
        }
        return { pane: "absent" };
      };
      const rolesToFact: string[] = [];
      const addRole = (w: string): void => {
        if (typeof w !== "string" || !ROLE_RE.test(w) || rolesToFact.includes(w) || rolesToFact.length >= ROLES_MAX) return;
        rolesToFact.push(w);
      };
      const names = queueWorkers(teamDir !== undefined ? readRecord(d.dir, session, teamDir, d.uid) : null);
      for (const w of names) addRole(w);
      for (const w of q.waits.keys()) addRole(w);
      for (const a of q.assigns) addRole(a.worker);
      if (team !== undefined && team.ok) for (const r of Object.keys(team.roles)) addRole(r);
      const facts: Record<string, WorkerPaneFacts> = {};
      for (const w of rolesToFact) facts[w] = factOf(w);
      const waits = liveWaits(q.waits, facts, now); // [lc62 W1.R] 6 h server bound
      const leadFact = (): { workedAt?: number; inputAt?: number; trackedSince?: number } | undefined => {
        if (team === undefined || !team.ok) return undefined;
        const lm = matchLead(tree, { pane: team.leadPane, terminal: team.leadTerminal });
        if (!lm.matches) return undefined;
        const workedAt = clampTime(d.hub.workedAt?.(session, team.leadPane));
        const inputAt = clampTime(d.inputAt?.(session, team.leadPane));
        return { ...(workedAt !== undefined ? { workedAt } : {}), ...(inputAt !== undefined ? { inputAt } : {}), trackedSince: startedAt };
      };
      const asks = q.asks.size === 0 ? [] : liveAsks(q.asks, leadFact(), now);
      if (q.entries.length === 0 && q.holds.size === 0 && !q.holdAll && waits.length === 0 && q.assigns.length === 0 && asks.length === 0) {
        return { state: "none", holdAll: false, skipped: Math.min(q.skipped, SKIPPED_MAX), workers: [] };
      }
      const assignments = buildAssignments(q);
      const roles: RoleFact[] = [];
      for (const w of rolesToFact) {
        const f = facts[w];
        if (f === undefined || f.pane !== "ok") continue;
        if (f.started === undefined && f.workedAt === undefined && f.model === undefined) continue;
        roles.push({
          role: w,
          ...(f.started !== undefined ? { started: f.started } : {}),
          ...(f.workedAt !== undefined ? { workedAt: f.workedAt } : {}),
          ...(f.model !== undefined ? { model: f.model } : {}),
        });
      }
      const waitFn = d.waitingOf;
      return {
        state: "ok", holdAll: q.holdAll, skipped: Math.min(q.skipped, SKIPPED_MAX),
        workers: buildWorkers(q, facts, names, waitFn === undefined ? undefined : (w) => waitFn(session, w)),
        ...(waits.length > 0 ? { waits } : {}),
        ...(assignments.length > 0 ? { assignments } : {}),
        ...(roles.length > 0 ? { roles } : {}),
        ...(asks.length > 0 ? { asks } : {}),
      };
    } catch {
      return emptyAnswer("unknown");
    }
  };
}
