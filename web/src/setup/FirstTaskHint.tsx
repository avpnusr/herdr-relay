// The Team room's one hint for a team that was never given a task.
import type { queueAnswer, queueState } from "../queueview.ts";
import type { RoomState } from "../room/roomstate.ts";
import { openAssign } from "../work/workclient.ts";

/** `agents`: the session's agent panes; one alone is a Solo session, not a team. */
export function FirstTaskHint({ session, state, asked, qa, agents }: { session: string; state: RoomState; asked: ReturnType<typeof queueState.get>; qa: ReturnType<typeof queueAnswer.get>; agents: number }) {
  // said only once the queue of this session was read: an unread queue is not an empty one
  const none = state === "ready" && agents > 1 && asked !== "noanswer" && qa?.session === session && (qa.a.state === "ok" || qa.a.state === "none") && (qa.a.assignments ?? []).length === 0;
  return none ? <p class="hint">No task yet. <button type="button" class="r-btn" onClick={() => openAssign(session)}>Give the team its first task</button></p> : null;
}
