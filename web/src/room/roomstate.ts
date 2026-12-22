// Which screen the room shows, as a pure decision [lc62 A5a]. The page reads the signals; this file only decides.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";

export type RoomState = "skeleton" | "empty" | "stopped" | "disconnected" | "ready";

/** A session that is not running is `stopped`; running with no tree yet is `skeleton`; a tree without an agent is `empty`; else `ready`. The connection is NOT an input: the banner is separate and never hides the page. */
export function roomState(a: { connection: string; treeLoaded: boolean; sessionRunning: boolean; sessionDisconnected?: boolean; agentCount: number }): RoomState {
  if (a.sessionDisconnected === true) return "disconnected"; // herdr is there, the relay cannot reach it: not the same as stopped
  if (!a.sessionRunning) return "stopped";
  if (!a.treeLoaded) return "skeleton";
  return a.agentCount > 0 ? "ready" : "empty"; // NaN and negative counts are false: no agent
}

/** The open work of the queue answer for the badge: waiting plus running entries; undefined unless the answer is ok and for this session. */
export function queueOpenCount(q: { a: QueueAnswer; session: string } | undefined, session: string): number | undefined {
  if (q === undefined || q.session !== session || q.a.state !== "ok") return undefined;
  return q.a.workers.reduce((n, w) => n + w.queuedCount + (w.running !== undefined ? 1 : 0), 0);
}
