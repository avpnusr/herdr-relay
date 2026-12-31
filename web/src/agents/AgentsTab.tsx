// [w114e39fb-f1] Settings > Integrations (design 8, 11.1). A new client token lives in this component's state only: leaving the tab drops it.
import { useEffect, useRef, useState } from "preact/hooks";
import type { AgentsRequestRow, AgentsStateMsg } from "../../../src/shared/agentui.ts";
import { closePanelThen } from "../panelstate.ts";
import { buttonClass } from "../ui/uiview.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { agents, agentsIo } from "./agentsclient.ts";
import { ACTION_WORDS, addressText, APPROVAL_TEXT, auditText, LIMITS_TEXT, NOTE_WORDS, PAUSED_TEXT, recentRows, stateWords, timeText, unconfirmed, waitingRows } from "./agentslogic.ts";
import { AddForm, ListenForm, LoginConfirm, type Done } from "./forms.tsx";
import { IntegrationCard } from "./IntegrationCard.tsx";
import { Remote } from "./Remote.tsx";
import { opStatus, useOp } from "./useOp.ts";
import "./agents.css";

interface Fresh { integration: string; label: string; token: string; expiresAt: number }

export function NewToken({ fresh, address, onClose }: { fresh: Fresh; address: string | undefined; onClose(): void }) {
  const [copied, setCopied] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  // a rotate is asked for far down the list: bring the token into view
  useEffect(() => { box.current?.focus(); }, [fresh.token]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(fresh.token); setCopied("Copied."); } catch { setCopied("This browser did not copy it: select the token and copy it."); }
  };
  return (
    <div ref={box} class="ag-token" role="group" aria-label="New token" tabIndex={-1}>
      <p><strong dir="auto">New token for {fresh.label}.</strong> It is shown only now: put it into the assistant before you leave this tab.</p>
      <code data-testid="agents-token">{fresh.token}</code>
      <p class="ag-note">Valid until {timeText(fresh.expiresAt)}{address !== undefined && <>. Address: <span class="ag-addr">{address}</span></>}</p>
      <div class="ag-actions">
        <button type="button" class={buttonClass("primary")} data-testid="agents-token-copy" onClick={copy}>Copy</button>
        <button type="button" data-testid="agents-token-done" onClick={onClose}>Done</button>
      </div>
      <p class="ag-note" role="status">{copied ?? ""}</p>
    </div>
  );
}

function requests(title: string, rows: AgentsRequestRow[], testid: string) {
  if (rows.length === 0) return null;
  return (
    <div class="ag-block" data-testid={testid}>
      <h5>{title} ({rows.length})</h5>
      <ul class="ag-requests">
        {rows.map((r) => {
          const href = `#/agents/${r.id}`;
          const need = r.requiredAction === null ? undefined : ACTION_WORDS[r.requiredAction];
          return (
            <li key={r.id}>
              {/* close the panel first, or Back would land on its empty history marker */}
              <a href={href} onClick={(e) => { e.preventDefault(); closePanelThen(() => { location.hash = href; }); }}>
                <span dir="auto">{r.title ?? "Text not available"}</span>
                <small dir="auto">{r.label ?? "Deleted assistant"} · {r.session} · {timeText(r.updatedAt)}</small>
                <small>{[stateWords(r.state, r.workUnread), need, r.note === undefined ? undefined : NOTE_WORDS[r.note], unconfirmed(r.state, r.delivery), r.released > 0 ? `${r.released} released` : undefined].filter(Boolean).join(" · ")}</small>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Its own component: switched on again, it starts without the last "Done.". */
export function TurnOff({ remoteOn }: { remoteOn?: boolean }) {
  const off = useOp();
  return (
    <>
      <div class="ag-actions"><button type="button" data-testid="agents-off" onClick={() => off.run((id) => ({ t: "agents.off", op: id }))}>Turn off</button></div>
      <p class="ag-note">Approved requests that have not started are not sent; they wait for your approval again. Work already running goes on: stop it from the request.{remoteOn === true && " Remote assistants have to sign in again."}</p>
      {opStatus(off)}
    </>
  );
}

export function AgentsTab() {
  const { state: s, unreadable, refused } = useSignal(agents);
  const conn = useSignal(connection);
  const [adding, setAdding] = useState(false);
  // one box per new token: a second one never replaces another assistant's uncopied token
  const [fresh, setFresh] = useState<Fresh[]>([]);
  useEffect(() => { if (conn === "up") agentsIo.send({ t: "agents.sub" }); }, [conn]);
  const token = (a: Done, label: string) => {
    const { integration, clientToken, expiresAt } = a;
    if (integration !== undefined && clientToken !== undefined && expiresAt !== undefined) {
      setFresh((all) => [...all.filter((f) => f.integration !== integration), { integration, label, token: clientToken, expiresAt }]);
    }
  };
  const address = addressText(s?.listen);
  return (
    <div class="ag">
      <p class="ag-limits">{LIMITS_TEXT}</p>
      <p class="ag-note">{APPROVAL_TEXT}</p>
      {fresh.map((f) => <NewToken key={f.token} fresh={f} address={address} onClose={() => setFresh((all) => all.filter((o) => o !== f))} />)}
      {unreadable === true && <p class="ag-bad" role="alert">The server's answer could not be read. Reload the page.</p>}
      {/* an answer without an op belongs to no button */}
      {refused !== undefined && <p class="ag-bad" role="alert">Relay refused a request from this tab.</p>}
      {s === undefined ? (unreadable !== true && <p class="ag-note" role="status">Waiting for Relay's answer…</p>) : (
        <>
          {conn !== "up" && <p class="ag-bad" role="status">Not connected: what is shown may be out of date.</p>}
          {s.paused !== undefined && (
            <div class="ag-block ag-warn">
              <p>{PAUSED_TEXT[s.paused]}</p>
              {s.paused === "login_changed" && (
                <>
                  <p>Check the assistants below first. Revoke any you do not know.</p>
                  <LoginConfirm label="Continue" change={() => ({ kind: "continue" })} onDone={() => {}} />
                </>
              )}
            </div>
          )}
          {s.notice === "foreign_change" && <p class="ag-bad">The agent API files were changed by another program.</p>}
          {s.unsaved === true && <p class="ag-bad" role="alert">A change holds now but could not be saved: a restart may undo it.</p>}
          <div class="ag-block" data-testid="agents-switch">
            <p><strong>{!s.on ? "Off" : s.paused === undefined ? "On" : "On, but paused"}</strong>{!s.on && ": no assistant can connect."}</p>
            {s.on ? <TurnOff remoteOn={s.remote?.on === true} /> : <LoginConfirm label="Turn on" change={() => ({ kind: "on" })} onDone={() => {}} />}
          </div>
          {address !== undefined && <p class="ag-note">Address for assistants{s.listen?.publicName === undefined && ", on this computer only"}: <span class="ag-addr">{address}</span></p>}
          {requests("Waiting for you", waitingRows(s), "agents-waiting")}
          {requests("Recent requests", recentRows(s), "agents-recent")}
          {s.more === true && <p class="ag-note">Only the newest requests are listed.</p>}
          <div class="ag-block">
            <h5>Connected assistants ({s.integrations.length})</h5>
            <p class="ag-note">All assistants: open requests {s.limits.openNow} of {s.limits.openAll} · new today {s.limits.dayNow} of {s.limits.perDayAll}</p>
            {s.integrations.length === 0 && <p class="ag-note">None yet.</p>}
            <ul class="ag-cards">{s.integrations.map((i) => <IntegrationCard key={i.id} it={i} state={s} onToken={token} />)}</ul>
            {s.on && (
              <>
                <div class="ag-actions"><button type="button" data-testid="agents-add" aria-expanded={adding ? "true" : "false"} onClick={() => setAdding(!adding)}>Add assistant</button></div>
                {adding && <AddForm sessions={s.sessions} onDone={(a, label) => { setAdding(false); token(a, label); }} />}
              </>
            )}
          </div>
          <Remote state={s} />
          <details class="ag-block">
            <summary>Port and proxy</summary>
            <ListenForm key={JSON.stringify(s.listen ?? null)} listen={s.listen} proxy={s.proxy} remoteOn={s.remote?.on === true} onDone={() => {}} />
          </details>
          <details class="ag-block">
            <summary>Audit log ({s.audit.length})</summary>
            <ul class="ag-audit">{s.audit.map((r, i) => <li key={i}><small>{timeText(r.at)}</small> {auditText(r)}</li>)}</ul>
          </details>
        </>
      )}
    </div>
  );
}
