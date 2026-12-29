// The Team room's one hint: a team that was never given a task, or the first Solo session with the sample task [lc130-u3b].
import type { queueAnswer, queueState } from "../queueview.ts";
import type { RoomState } from "../room/roomstate.ts";
import { openAssign } from "../work/workclient.ts";
import { firstSolo } from "../firstsolo.ts";
import { SAMPLE_TASK } from "../team.ts";
import { useSignal } from "../useSignal.ts";
import { CopyButton } from "./CheckList.tsx";

/** `agents`: the session's agent panes; one alone is a Solo session, not a team. */
export function FirstTaskHint({ session, state, asked, qa, agents }: { session: string; state: RoomState; asked: ReturnType<typeof queueState.get>; qa: ReturnType<typeof queueAnswer.get>; agents: number }) {
  const solo = useSignal(firstSolo);
  if (solo === session && state === "ready" && agents === 1) {
    return (
      <div class="hint" data-testid="solo-sample">
        <p>A first task to try. Copy it, check it, and send it to pi yourself:</p>
        <p class="team-sample-text">{SAMPLE_TASK}</p>
        <div class="setup-actions">
          <CopyButton text={SAMPLE_TASK} />
          <button type="button" onClick={() => firstSolo.set(undefined)}>Hide</button>
        </div>
      </div>
    );
  }
  // said only once the queue of this session was read: an unread queue is not an empty one
  const none = state === "ready" && agents > 1 && asked !== "noanswer" && qa?.session === session && (qa.a.state === "ok" || qa.a.state === "none") && (qa.a.assignments ?? []).length === 0;
  return none ? <p class="hint">No task yet. <button type="button" class="r-btn" onClick={() => openAssign(session, { sample: true })}>Give the team its first task</button></p> : null;
}
