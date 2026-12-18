// lc59 Q5: the READ-ONLY server queue view: a session name -> QueueAnswer built from the
// queue log, the team's state.json and the hub's tree. It never writes, never creates the
// queue dir and never touches the worker queue service's clocks or notice state.
import type { SessionTree } from "../shared/protocol.ts";
import { lstatSync, realpathSync } from "node:fs";
import { QUEUE_WORKERS } from "../shared/queue.ts";
import {
  WORKER_STATUSES, buildWorkers, emptyAnswer, type QueueAnswer, type WorkerPaneFacts, type WorkerStatus,
} from "../shared/queueview.ts";
import { isSessionName } from "./ids.ts";
import { readQueue, readTeam } from "./queuefile.ts";
import { matchWorker } from "./workermatch.ts";

export interface QueueViewDeps {
  dir: string; // the absolute queue dir (as the worker queue gets it)
  hub: { sessions(): { name: string; state: string }[]; tree(name: string): SessionTree | undefined };
  isContainer: (session: string) => boolean;
  uid?: number; // test seam for readTeam
}

const SKIPPED_MAX = 1_000_000; // clamp to the shared parser's COUNT_MAX (a garbage log at the read cap would otherwise be refused by the client)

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
      if (q.entries.length === 0 && q.holds.size === 0 && !q.holdAll) {
        return { state: "none", holdAll: false, skipped: Math.min(q.skipped, SKIPPED_MAX), workers: [] };
      }
      // the team dir is the dir of the LATEST add (same rule as the delivery service)
      const team = q.entries.length > 0 ? readTeam(q.entries[q.entries.length - 1]!.dir, session, { uid: d.uid }) : undefined;
      const facts: Record<string, WorkerPaneFacts> = {};
      for (const w of QUEUE_WORKERS) {
        if (team === undefined || !team.ok) { facts[w] = { pane: "unknown" }; continue; }
        if (!Object.hasOwn(team.roles, w)) { facts[w] = { pane: "absent" }; continue; }
        const rec = team.roles[w]!;
        const m = matchWorker(tree, rec, w);
        if (m.matches && m.panes === 1) {
          const st = m.p?.status;
          const status = st !== undefined && WORKER_STATUSES.includes(st) ? (st as WorkerStatus) : undefined;
          facts[w] = {
            pane: "ok",
            ...(status !== undefined ? { status } : {}),
            ...(rec.started !== undefined ? { started: rec.started } : {}),
          };
        } else if (m.matches && m.panes > 1) {
          facts[w] = { pane: "duplicate" };
        } else {
          facts[w] = { pane: "absent" };
        }
      }
      return { state: "ok", holdAll: q.holdAll, skipped: Math.min(q.skipped, SKIPPED_MAX), workers: buildWorkers(q, facts) };
    } catch {
      return emptyAnswer("unknown");
    }
  };
}
