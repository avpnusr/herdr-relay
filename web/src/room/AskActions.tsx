// The two answers a question card has beside its options [lc113-a3]: the owner's own words (a draft, nothing sent) and "Already answered".
import type { AskView } from "../../../src/shared/queueview.ts";
import { useSignal } from "../useSignal.ts";
import { workWrites } from "../work/workclient.ts";
import { writeText } from "../work/workmap.ts";
import { closeAsk, closeIntent } from "./askhide.ts";

export function AskActions({ session, ask, ownId, doneId, tappable, onOwnWords }: { session: string; ask: AskView; ownId: string; doneId: string; tappable: () => boolean; onOwnWords?: (() => void) | undefined }) {
  const write = useSignal(workWrites).get(closeIntent(session, ask.id));
  const error = writeText(write);
  return (
    <>
      {onOwnWords !== undefined && <button type="button" class="r-link" data-testid={ownId} onClick={onOwnWords}>Answer in your own words</button>}
      <button type="button" class="r-link" data-testid={doneId} disabled={write?.phase === "sending"} onClick={() => { if (tappable()) closeAsk(session, ask); }}>Already answered</button>
      {error !== undefined && <p class="error" role="alert">{error}</p>}
    </>
  );
}
