// The lead's last message must be the one of ITS LATEST finish [lc67 fx9]: an old question stays cached while the lead works, so when the lead turns calm (idle/done) again the entry is dropped and asked afresh
// (until the new text is there nothing claims a question). The same rule as the Reply dialog's re-ask (shouldReask), here for the room page.
import { useEffect, useRef } from "preact/hooks";
import type { AgentStatus } from "../../../src/shared/protocol.ts";
import { askLastMessage, clearLastMessage, shouldReask } from "../lastmessage.ts";

export function useLeadFresh(session: string, pane: string | undefined, status: AgentStatus | undefined): void {
  const prev = useRef<AgentStatus | undefined>(undefined);
  const since = useRef(Date.now());
  useEffect(() => { prev.current = undefined; since.current = Date.now(); }, [session, pane]);
  useEffect(() => {
    if (pane !== undefined && shouldReask(prev.current, status, since.current, Date.now())) { clearLastMessage(session, pane); askLastMessage(session, pane); }
    prev.current = status;
  }, [session, pane, status]);
}
