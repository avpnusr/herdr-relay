// "Make this an assignment" [lc115]: the lead's draft goes into the New assignment form. It never sends; AssignHost removes the draft only once the work is recorded.
import { attachState } from "../attach.ts";
import { composerState, draftAssignBlock, draftOf, draftVersion } from "../composer.ts";
import { paneKey } from "../panes.ts";
import { useSignal } from "../useSignal.ts";
import { openAssign } from "../work/workclient.ts";
import { Icon } from "./Icon.tsx";

/** `close`: the drawer this button is in. It closes before the form opens: opened in one commit, the drawer's release would unlock what the form had locked. */
export function DraftToAssignment({ session, pane, back, close }: { session: string; pane: string; back?: () => void; close?: () => void }) {
  const state = useSignal(composerState);
  useSignal(draftVersion);
  const picture = useSignal(attachState).get(paneKey(session, pane));
  const text = draftOf(session, pane).text;
  const { off, why } = draftAssignBlock(text, picture, state.key === paneKey(session, pane) ? state : { status: "idle" });
  const assign = (): void => openAssign(session, { text }, { pane, text, ...(back !== undefined ? { back } : {}) });
  return (
    <>
      <button type="button" class="r-link r-draft" data-testid="draft-assign" aria-label="Make this an assignment" aria-describedby="r-draft-why" disabled={off} onClick={() => { if (close === undefined) { assign(); return; } close(); queueMicrotask(assign); }}><Icon name="plus" />Make this an assignment</button>
      <p class="hint r-draft-why" id="r-draft-why" role="status">{why ?? ""}</p> {/* always there, so that a screen reader hears the change */}
    </>
  );
}
