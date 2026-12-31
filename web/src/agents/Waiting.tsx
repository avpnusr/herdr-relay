// [w114e39fb-f4] Requests from assistants that wait, for the inbox and the Team room (design 11.1). One rule with Home: agentslogic.ts.
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { agentsHref } from "../route.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { agents } from "./agentsclient.ts";
import { rowWords, UNREAD_TEXT, waitingOf, type Waiting } from "./agentslogic.ts";
import { useRequest } from "./useRequest.ts";
import "./agents.css";

const SHOWN = 5;

/** Subscribes as Home does; asks for nothing else. */
export function useWaiting(): Waiting {
  const { state, unreadable, refused } = useSignal(agents);
  const conn = useSignal(connection);
  useRequest(undefined); // the state only
  return waitingOf({ state, unreadable, refused }, conn === "up");
}

/** `quiet`: say nothing while the first answer is still on its way. Client words are text nodes only. */
export function WaitingRequests({ read, rows, quiet }: Waiting & { quiet?: boolean }) {
  const unread = read === "read" || (quiet === true && read === "pending" && rows.length === 0) ? undefined : UNREAD_TEXT[read];
  if (rows.length === 0 && unread === undefined) return null;
  return (
    <section class="ag ag-wait" data-testid="assistants-waiting" aria-label="From your assistants">
      {unread !== undefined && <p class="ag-note" role="status">{unread}</p>}
      {rows.length > 0 && (
        <>
          <h2>{rows.length === 1 ? "1 request from an assistant waits for you" : `${rows.length} requests from assistants wait for you`}</h2>
          <ul class="ag-requests">
            {rows.slice(0, SHOWN).map((r) => (
              <li key={r.id}>
                <a data-testid="assistant-waiting" href={`${agentsHref}/${r.id}`}>
                  <span dir="auto">{r.title ?? "Text not available"}</span>
                  <small>From <bdi>{r.label ?? "a removed assistant"}</bdi> · <bdi>{sanitizeLabel(r.session)}</bdi>{` · ${rowWords(r)}`}</small>
                </a>
              </li>
            ))}
          </ul>
          {rows.length > SHOWN && <a class="ag-all" href={agentsHref}>All {rows.length} in Integrations</a>}
        </>
      )}
    </section>
  );
}
