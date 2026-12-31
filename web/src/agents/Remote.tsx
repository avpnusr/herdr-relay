// [w114e39fb-f14] Remote assistants (design 8.2, 12.4, 12.5): the switch, and the clients the owner registers. Turning on and registering
// ask for the login token; turning off and removing go over the socket. Labels and addresses are text only.
import { useEffect, useRef, useState } from "preact/hooks";
import {
  AGENTS_CLIENTS_MAX, AGENTS_LABEL_MAX, AGENTS_REDIRECT_MAX, isRemoteRedirect,
  type AgentsChange, type AgentsClient, type AgentsIntegration, type AgentsStateMsg,
} from "../../../src/shared/agentui.ts";
import { nowMs } from "../clock.ts";
import { useConfirmFocus } from "../setup/confirmfocus.ts";
import { dateText, lifeOf, remoteWhy, timeText } from "./agentslogic.ts";
import { LoginConfirm, type Done } from "./forms.tsx";
import { opStatus, useOp } from "./useOp.ts";

interface Made { clientId: string; label: string }

export function CopyText({ text, name }: { text: string; name: string }) {
  const [said, setSaid] = useState<string>();
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid("Copied."); } catch { setSaid("This browser did not copy it: select it and copy it."); }
  };
  return (
    <div class="ag-copy">
      <span class="ag-addr">{text}</span>
      <button type="button" aria-label={`Copy ${name}`} onClick={copy}>Copy</button>
      <small class="ag-note" role="status">{said ?? ""}</small>
    </div>
  );
}

export function RemoteOff() {
  const off = useOp();
  return (
    <>
      <div class="ag-actions"><button type="button" data-testid="agents-remote-off" onClick={() => off.run((id) => ({ t: "agents.remote_off", op: id }))}>Turn off remote sign-in</button></div>
      <p class="ag-note">Turning it off ends every remote sign-in.</p>
      {opStatus(off)}
    </>
  );
}

export function ClientRow({ client, assistant, onRemove }: { client: AgentsClient; assistant: AgentsIntegration | undefined; onRemove(): void }) {
  const [asking, setAsking] = useState(false);
  const focus = useConfirmFocus(asking);
  const life = assistant === undefined ? "active" : lifeOf(assistant, nowMs());
  const remove = () => {
    onRemove();
    focus.closing("row");
    setAsking(false);
  };
  return (
    <li class="ag-card" ref={focus.row} tabIndex={-1} data-testid={`agents-client-${client.clientId}`}>
      <p class="ag-head"><strong dir="auto">{client.label}</strong></p>
      <p class="ag-note">For <span dir="auto">{assistant?.label ?? "a deleted assistant"}</span>{life !== "active" && ` (${life})`} · registered {dateText(client.createdAt)}</p>
      <p class="ag-note">Redirect address: <span class="ag-addr">{client.redirectUri}</span></p>
      {(client.signIns ?? 0) > 0 && <p class="ag-note">Sign-ins: {client.signIns}{client.lastSignInAt !== undefined && ` · last one ${timeText(client.lastSignInAt)}`}</p>}
      <p class="ag-note">Client ID</p>
      <CopyText text={client.clientId} name={`the client ID of ${client.label}`} />
      <div class="ag-actions"><button type="button" ref={focus.start} data-testid="agents-client-remove" aria-label={`Remove client: ${client.label}`} onClick={() => setAsking(true)}>Remove</button></div>
      {asking && (
        <div class="ag-ask" role="group" aria-label="Confirm">
          <p id={`ag-ask-${client.clientId}`}>It can no longer sign in. Registering it again gives a new client ID.</p>
          <div class="ag-actions">
            <button type="button" ref={focus.yes} data-testid="agents-client-confirm" aria-describedby={`ag-ask-${client.clientId}`} class="ag-danger" onClick={remove}>Remove it</button>
            <button type="button" onClick={() => { focus.closing("start"); setAsking(false); }}>Keep it</button>
          </div>
        </div>
      )}
    </li>
  );
}

export function ClientForm({ integrations, onDone }: { integrations: AgentsIntegration[]; onDone(a: Done, label: string): void }) {
  const [chosen, setChosen] = useState("");
  const [label, setLabel] = useState("");
  const [redirect, setRedirect] = useState("");
  const now = nowMs();
  const live = integrations.filter((i) => lifeOf(i, now) === "active");
  if (live.length === 0) return <p class="ag-note">Add an assistant first: a client signs in as one of them.</p>;
  const id = chosen || (live.length === 1 ? live[0]!.id : "");
  const change = (): AgentsChange | string => {
    const it = live.find((i) => i.id === id);
    if (it === undefined) return "Choose an assistant.";
    if (label.trim() === "") return "Give the client a name.";
    const redirectUri = redirect.trim();
    // a look-alike letter would be shown as the real one here, and as xn-- on the sign-in page
    if (/[^\x21-\x7e]/.test(redirectUri)) return "Use only plain letters: write such a name in its xn-- form.";
    if (!isRemoteRedirect(redirectUri)) return "The redirect address must be an exact https address, or http to 127.0.0.1, localhost or [::1], without *, #, spaces or a user name.";
    return { kind: "client_add", integration: it.id, rev: it.rev, label: label.trim(), redirectUri };
  };
  const value = (e: Event) => (e.target as HTMLInputElement).value;
  return (
    <div class="ag-form">
      <label class="ag-field">
        <span>Assistant it signs in as</span>
        <select data-testid="agents-client-for" value={id} onChange={(e) => setChosen(value(e))}>
          <option value="">Choose an assistant</option>
          {live.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
        </select>
      </label>
      <label class="ag-field"><span>Name of the client</span><input type="text" data-testid="agents-client-label" maxLength={AGENTS_LABEL_MAX} autocomplete="off" value={label} onInput={(e) => setLabel(value(e))} /></label>
      <label class="ag-field">
        <span>Redirect address, exactly as the client uses it</span>
        <input type="url" data-testid="agents-client-redirect" maxLength={AGENTS_REDIRECT_MAX} autocomplete="off" autocapitalize="off" spellcheck={false} value={redirect} onInput={(e) => setRedirect(value(e))} />
      </label>
      <LoginConfirm label="Register client" change={change} onDone={(a) => onDone(a, label.trim())} />
    </div>
  );
}

/** What the assistant's side needs after registering. The client ID is no secret; it stays in the list. */
export function Registered({ made, url, onClose }: { made: Made; url: string | undefined; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  // the form closes below the list: bring the client ID into view
  useEffect(() => { box.current?.focus(); }, [made.clientId]);
  return (
    <div ref={box} class="ag-token" role="group" aria-label="Client registered" tabIndex={-1}>
      <p><strong dir="auto">{made.label} is registered.</strong> Put these into the assistant.</p>
      <p class="ag-note">Client ID</p>
      <CopyText text={made.clientId} name="the client ID" />
      {url !== undefined && <><p class="ag-note">Address</p><CopyText text={url} name="the address" /></>}
      <div class="ag-actions"><button type="button" data-testid="agents-client-done" onClick={onClose}>Done</button></div>
    </div>
  );
}

export function Remote({ state }: { state: AgentsStateMsg }) {
  const r = state.remote;
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<Made>();
  const removal = useOp();
  const [removed, setRemoved] = useState<AgentsClient>();
  const remove = (c: AgentsClient) => {
    setRemoved(c);
    removal.run((id) => ({ t: "agents.client_remove", op: id, client: c.clientId }));
  };
  // absent before the first turn on; with Integrations off only a switch that is still on matters
  if (r === undefined || (!state.on && !r.on)) return null;
  const heading = <h5>Remote assistants (sign in)</h5>;
  if (!state.on) {
    return (
      <div class="ag-block" data-testid="agents-remote">
        {heading}
        <p>Remote sign-in is still switched on. When Integrations is on again, remote assistants have to sign in again.</p>
        <RemoteOff />
      </div>
    );
  }
  const serving = r.why === undefined && state.paused === undefined;
  const unread = r.why === "files" && r.clients.length === 0; // the server cannot list what it cannot read
  return (
    <div class="ag-block" data-testid="agents-remote">
      {heading}
      <p><strong>{!r.on ? "Off" : serving ? "On" : "On, but not serving"}</strong>{r.why !== undefined && `: ${remoteWhy(r.why, r.on)}`}</p>
      {!r.on ? (
        <>
          <p class="ag-note">
            An assistant on another computer signs in and reaches Relay at <span class="ag-addr">{r.url ?? "https://<your public name>/mcp"}</span>, only through your https proxy. Only clients
            you register here can ask to sign in, and you approve a sign-in with your login token. It may then do what its assistant may do; every request still needs your approval.
          </p>
          {r.url === undefined ? <p class="ag-note">Set a public name under Port and proxy first.</p>
            : <LoginConfirm label="Turn on remote sign-in" change={() => ({ kind: "remote_on" })} onDone={() => {}} />}
        </>
      ) : (
        <>
          {r.url !== undefined && <><p class="ag-note">Address for remote assistants, reached only through your https proxy</p><CopyText text={r.url} name="the address" /></>}
          <RemoteOff />
        </>
      )}
      {r.on && made !== undefined && r.clients.some((c) => c.clientId === made.clientId) && <Registered made={made} url={r.url} onClose={() => setMade(undefined)} />}
      {unread ? <p class="ag-bad">The registered clients cannot be read.</p> : (r.on || r.clients.length > 0) && <h6>Registered clients ({r.clients.length})</h6>}
      {r.on && !unread && r.clients.length === 0 && <p class="ag-note">None yet.</p>}
      <ul class="ag-cards">{r.clients.map((c) => <ClientRow key={c.clientId} client={c} assistant={state.integrations.find((i) => i.id === c.integration)} onRemove={() => remove(c)} />)}</ul>
      {/* said here, not in the row: Relay's own retry can take the row away, and then nothing is left to warn about */}
      {removed !== undefined && (removal.code !== "write_failed" ? opStatus(removal) : !r.clients.some((c) => c.clientId === removed.clientId) ? <p class="ag-note" role="status">Done.</p> : (
        <>
          <p class="ag-bad" role="alert">
            <bdi>{removed.label}</bdi>: the removal could not be saved yet, so the client stays listed.{state.paused === undefined && " It can no longer sign in, and Relay tries again to save it."}
          </p>
          <div class="ag-actions"><button type="button" data-testid="agents-client-retry" onClick={() => remove(removed)}>Try again</button></div>
        </>
      ))}
      {r.on && serving && (r.clients.length >= AGENTS_CLIENTS_MAX ? <p class="ag-note">At most {AGENTS_CLIENTS_MAX} clients: remove one to add another.</p> : (
        <>
          <div class="ag-actions"><button type="button" data-testid="agents-client-add" aria-expanded={adding ? "true" : "false"} onClick={() => setAdding(!adding)}>Register a client</button></div>
          {adding && <ClientForm integrations={state.integrations} onDone={(a, label) => { setAdding(false); if (a.clientId !== undefined) setMade({ clientId: a.clientId, label }); }} />}
        </>
      ))}
    </div>
  );
}
