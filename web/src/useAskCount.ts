// The owner's open asks of the selected session [lc67 p5 T7]: the ONE reader of the shell's queue answer (the Shell holds the single queue loop) and of the room's "already answered" set.
// Reading a signal here re-renders only the component that asks, not the Shell.
import { queueAnswer } from "./queueview.ts";
import { hiddenAsks, hiddenFor } from "./room/askhide.ts";
import { askBadge } from "./shellstate.ts";
import { useSignal } from "./useSignal.ts";

export function useAskCount(session: string | undefined): number {
  const qa = useSignal(queueAnswer);
  const hidden = useSignal(hiddenAsks);
  return askBadge(qa, session, session === undefined ? undefined : hiddenFor(hidden, session));
}
