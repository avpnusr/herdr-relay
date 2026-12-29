// [lc130-u2g] One Relay connection in Settings: what uses it, change or repair, disconnect after a confirm. Only fixed words and
// the names the server lists. Relay removes what it recorded as its own; everything else stays in pi.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ProvidersRefsAnswer } from "../../../src/shared/providers.ts";
import type { SetupProviderRow } from "../../../src/shared/setup.ts";
import { useEndpointAsk, type EndpointChange } from "./EndpointAdd.tsx";
import { detachText } from "./endpointlogic.ts";

export interface ConnectionProps {
  row: SetupProviderRow;
  open: boolean;
  /** Another connection is being disconnected. */
  blocked: boolean;
  /** [lc130-u3g] The endpoint form waits for a connect: Change or repair would drop it. */
  connecting?: boolean;
  onOpen(): void;
  onClose(): void;
  onChange(c: EndpointChange): void;
  onGone(keyLeft: boolean): void;
  onWorking(working: boolean): void;
}

export function Connection({ row, open, blocked, connecting, onOpen, onClose, onChange, onGone, onWorking }: ConnectionProps) {
  const ask = useEndpointAsk((a) => !("id" in a) || a.id === row.id);
  const [seen, setSeen] = useState<ProvidersRefsAnswer>();
  const [problem, setProblem] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const closedHere = useRef(false);
  const working = ask.pending && ask.asked === "providers.detach";

  const look = () => { setSeen(undefined); setProblem(undefined); setConfirming(false); setRemoveKey(false); ask.ask({ t: "providers.refs", id: row.id }); };
  useEffect(() => {
    if (open) { look(); return; }
    ask.drop();
    setSeen(undefined);
    if (closedHere.current) start.current?.focus(); // not when another connection's panel took over
    closedHere.current = false;
  }, [open]);
  // the answer is kept here: the next providers.* answer of anyone else must not take it away
  useEffect(() => {
    const a = ask.answer;
    if (a?.t === "providers.refs") setSeen(a);
    else if (a?.t === "providers.detach") onGone(a.keyLeft === true);
    else if (ask.problem !== undefined) {
      setSeen(undefined);
      setConfirming(false);
      setProblem(ask.asked === "providers.detach" ? detachText(ask.error?.code ?? "lost", ask.error?.why, removeKey) : ask.problem);
    }
    else return;
    ask.drop();
  }, [ask.answer, ask.problem]);
  // the pressed button leaves with its view: the focus stays in the panel
  useEffect(() => { if (open) box.current?.focus(); }, [open, confirming, working, problem]);
  // only the start and the end of my own disconnect: a row that just appeared must not unblock the others
  useEffect(() => {
    if (!working) return;
    onWorking(true);
    return () => onWorking(false);
  }, [working]);

  if (!open) {
    return <div class="setup-actions"><button type="button" ref={start} disabled={blocked} onClick={onOpen} aria-label={`Manage connection: ${row.name}`}>Manage connection</button></div>;
  }
  const close = () => { closedHere.current = true; onClose(); };
  const refs = seen?.refs;
  const unused = refs !== undefined && !refs.isDefault && refs.presets.length + refs.templates.length + refs.sessions.length === 0;
  return (
    <div class="setup-confirm" ref={box} tabIndex={-1} role="group" aria-label={`Connection ${row.name}`}>
      {ask.pending && <p class="setup-said" role="status">{working ? "Disconnecting…" : "Checking…"}</p>}
      {problem !== undefined && (
        <>
          <p class="setup-error" role="alert">{problem}</p>
          <div class="setup-actions"><button type="button" onClick={look}>Look again</button></div>
        </>
      )}
      {seen !== undefined && !seen.canDetach && (
        <p class="hint">{seen.unrecorded === true ? "Added by hand. " : ""}Relay has no record of this connection, so it removes nothing. Change or remove it in pi's models.json.</p>
      )}
      {seen !== undefined && refs !== undefined && seen.canDetach && !working && (
        <>
          {unused ? <p>No default, preset, template or running session listed here uses it.</p> : (
            <>
              <p><strong>Uses this connection</strong></p>
              <ul class="prov-refs">
                {refs.isDefault && <li>The default model for new sessions</li>}
                {refs.presets.length > 0 && <li>Team presets: {refs.presets.join(", ")}</li>}
                {refs.templates.length > 0 && <li>Templates: {refs.templates.join(", ")}</li>}
                {refs.sessions.length > 0 && <li>Running sessions: {refs.sessions.map((s) => (s.roles.length > 0 ? `${s.name} (${s.roles.join(", ")})` : s.name)).join(", ")}</li>}
              </ul>
            </>
          )}
          {refs.sessionsWithoutReport === true && <p class="hint">Agents that do not report their model are not listed.</p>}
          <p class="hint">Disconnecting removes its entry in pi's models.json ({seen.models} model{seen.models === 1 ? "" : "s"}). Your other providers and the logins pi manages stay as they are.</p>
          {seen.extraFields === true && <p class="setup-error">That entry has fields added by hand. They are removed too.</p>}
          {confirming && (
            <>
              <p>Disconnect {row.name}? Relay cannot bring the entry back.</p>
              {!unused && <p class="hint">Choose another model wherever it was used. A running session loses this model; after a restart pi may move it to another provider, with only a warning line.</p>}
              {seen.keySavedAt === undefined
                ? <p class="hint">A key you saved with “Sign in” or /login stays in pi: type /logout there to remove it.</p>
                : (
                  <>
                    <label class="setup-pick">
                      <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey((e.target as HTMLInputElement).checked)} />
                      <span>Also remove the key Relay saved for it ({new Date(seen.keySavedAt).toLocaleDateString()})</span>
                    </label>
                    <p class="hint">Removing it here does not cancel it at the provider.</p>
                  </>
                )}
            </>
          )}
        </>
      )}
      <div class="setup-actions">
        {seen?.canDetach === true && !working && (confirming
          ? <button type="button" class="primary" onClick={() => ask.ask({ t: "providers.detach", id: row.id, hash: seen.hash, confirm: true, ...(removeKey ? { removeKey: true as const } : {}) })}>Yes, disconnect</button>
          : (
            <>
              <button type="button" disabled={connecting} onClick={() => onChange({ id: row.id, label: row.name === row.id ? "" : row.name })}>Change or repair</button>
              <button type="button" onClick={() => setConfirming(true)}>Disconnect…</button>
            </>
          ))}
        {confirming && !working
          ? <button type="button" onClick={() => { setConfirming(false); setRemoveKey(false); }}>Cancel</button>
          : <button type="button" disabled={working} onClick={close}>Close</button>}
      </div>
    </div>
  );
}
