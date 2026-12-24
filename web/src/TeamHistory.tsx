// [lc94-p12] Former members and their conversation (read only), and the team changes the Activity view lists.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { members, requestMembers } from "./members.ts";
import { ConversationView } from "./room/ConversationView.tsx";
import { avatarUrl } from "./room/personas.ts";
import { roleLine } from "./room/rolelabel.ts";
import { lockBehind } from "./room/useModalLock.ts";
import { connection, trees } from "./store.ts";
import { changeRows, formerList, historyFor } from "./teamhistory.ts";
import { fmtWhen } from "./timelinefeed.ts";
import { useSignal } from "./useSignal.ts";

export function TeamHistory() {
  const session = useSignal(historyFor);
  return session === undefined ? null : <Dialog session={session} />;
}

function Dialog({ session }: { session: string }) {
  const state = useSignal(members).get(session);
  const tree = useSignal(trees).get(session);
  const up = useSignal(connection) === "up";
  const [key, setKey] = useState<string>();
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<string | undefined>(undefined);
  const list = formerList(state);
  const who = list.find((f) => f.key === key);
  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    return () => {
      release?.();
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]'))?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => { if (up) requestMembers(session); }, [up, session]);
  useLayoutEffect(() => { // the conversation and the list: the focus follows
    const box = root.current;
    const find = (id: string) => box?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (key !== undefined) { back.current = key; find("history-back")?.focus(); }
    else if (back.current !== undefined) find(`history-open-${back.current}`)?.focus();
    else box?.querySelector<HTMLElement>('[role="dialog"]')?.focus();
  }, [key]);
  const close = () => historyFor.set(undefined);
  return (
    <div class="backdrop r-md-back" ref={root} onKeyDown={(e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (key === undefined) close(); else setKey(undefined);
    }}>
      <div class="dialog r-md r-th" role="dialog" aria-modal="true" aria-labelledby="history-title" tabIndex={-1} data-testid="team-history">
        <h2 id="history-title">{who === undefined ? "Team history" : <bdi>{who.name}</bdi>}</h2>
        {who === undefined ? (
          <div class="r-body">
            {list.length === 0 && <p class="hint" data-testid="history-empty">{state === undefined ? "The team details have not arrived yet." : "Nobody has left this team yet."}</p>}
            <ul class="r-th-list">
              {list.map((f) => (
                <li key={f.key} data-testid={`history-former-${f.key}`}>
                  <img src={avatarUrl({ file: f.avatar })} alt="" width={36} height={36} />
                  <span class="r-th-who"><b dir="auto">{f.name}</b><span class="hint" dir="auto">{roleLine(f.name, f.role)}</span><span class="hint">Left {new Date(f.leftAt).toLocaleDateString()}</span></span>
                  <button type="button" data-testid={`history-open-${f.key}`} aria-label={`Conversation with ${f.name}`} onClick={() => setKey(f.key)}>Conversation</button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <p class="hint">Read only. {who.name} left the team.</p>
            <div class="r-body" tabIndex={0}>
              <ConversationView readOnly face={{ file: who.avatar }} session={session} pane={`former/${who.key}`} tree={tree ?? { name: session, instance: "", workspaces: [], panes: {} }} feed={undefined} label={who.name} />
            </div>
          </>
        )}
        <div class="r-md-foot dialog-actions">
          {who !== undefined && <button type="button" data-testid="history-back" onClick={() => setKey(undefined)}>Back</button>}
          <button type="button" data-testid="history-close" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}

const SHOWN = 20;
/** The Activity view's membership events of one session, from the team record. */
export function TeamChanges({ session, from, now }: { session: string; from: number; now: number }) {
  const state = useSignal(members).get(session);
  const up = useSignal(connection) === "up";
  useLayoutEffect(() => { if (up) requestMembers(session); }, [up, session]);
  const rows = changeRows(state, from, Number.MAX_SAFE_INTEGER);
  if (rows.length === 0) return null;
  return (
    <section class="tl-team" data-testid="timeline-team" aria-label={`Team changes in ${session}`}>
      <h3>Team changes in <bdi>{session}</bdi></h3>
      {rows.length > SHOWN && <p class="tl-notice">The newest {SHOWN} of {rows.length} changes.</p>}
      <ul class="tl-feed">
        {rows.slice(0, SHOWN).map((c, i) => (
          <li key={i} class="tl-event">
            {c.avatar !== undefined && <img class="tl-team-av" src={avatarUrl({ file: c.avatar })} alt="" width={24} height={24} />}
            <span class="tl-event-who" dir="auto">{c.name}</span>
            <span class="tl-event-what">{c.text}</span>
            <span class="tl-event-when">{fmtWhen(c.at, now)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
