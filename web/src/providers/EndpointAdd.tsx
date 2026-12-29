// [lc130-u2b] Connect a local model or a custom OpenAI-compatible endpoint: form, preview of what is written, confirm. No key field here: a key goes in on the connection's row or with /login.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EndpointPreview, ProvidersClientMsg, ProvidersServerMsg } from "../../../src/shared/providers.ts";
import { connection, providersAnswer, send } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { destinationText } from "./providerlogic.ts";
import { CONSENT, formOf, formProblems, OBSTACLE, OLLAMA, OTHER, othersText, refusalText, WHERE, type Asked, type EndpointDraft, type Field } from "./endpointlogic.ts";

/** One request at a time; only an answer to it that came after it counts. `ours` rejects an answer about another connection. */
export function useEndpointAsk(ours: (a: ProvidersServerMsg) => boolean = () => true) {
  const conn = useSignal(connection);
  const seen = useSignal(providersAnswer);
  const [asked, setAsked] = useState<{ t: Asked; before: ProvidersServerMsg | undefined; lost: boolean }>();
  const mine = asked !== undefined && seen !== undefined && seen !== asked.before && ((seen.t === asked.t && ours(seen)) || (seen.t === "providers.error" && (seen.ref ?? asked.t) === asked.t)) ? seen : undefined;
  const pending = asked !== undefined && mine === undefined && !asked.lost;
  useEffect(() => { if (conn === "down" && pending) setAsked((a) => a && { ...a, lost: true }); }, [conn, pending]);
  return {
    answer: mine,
    asked: asked?.t,
    pending,
    /** The server's refusal itself; undefined also when the answer was lost. */
    error: mine?.t === "providers.error" ? mine : undefined,
    problem: mine?.t === "providers.error" ? refusalText(mine.code, asked!.t) : asked?.lost === true && mine === undefined ? refusalText("lost", asked.t) : undefined,
    ask(m: Extract<ProvidersClientMsg, { t: Asked }>): void {
      const next = { t: m.t, before: providersAnswer.get(), lost: false };
      setAsked(next);
      if (!send(m)) setAsked({ ...next, lost: true });
    },
    /** A late answer to what was asked no longer counts. */
    drop(): void { setAsked(undefined); },
  };
}

/** [lc130-u2g] A recorded connection to change or repair: connecting the same server again keeps its id. */
export interface EndpointChange { id: string; label: string }

export function EndpointAdd({ onConnected, onConnecting, change }: { onConnected(id: string): void; onConnecting?(on: boolean): void; change?: EndpointChange | undefined }) {
  const ask = useEndpointAsk();
  const connecting = ask.pending && ask.asked === "providers.connect";
  // [lc130-u3g] nothing else may take this form over while the answer is awaited
  useEffect(() => {
    if (!connecting) return;
    onConnecting?.(true);
    return () => onConnecting?.(false);
  }, [connecting]);
  const [draft, setDraft] = useState<EndpointDraft>();
  const [found, setFound] = useState<string[]>();
  const [preview, setPreview] = useState<EndpointPreview>();
  const [done, setDone] = useState<{ id: string; needsKey: boolean }>();
  const [consent, setConsent] = useState(false);
  const [tried, setTried] = useState(false);
  const [changing, setChanging] = useState<EndpointChange>();
  const box = useRef<HTMLDivElement>(null);
  const view = done !== undefined ? "done" : preview !== undefined ? "preview" : draft !== undefined ? "form" : "closed";
  const was = useRef(view);
  useLayoutEffect(() => { // the pressed button left with its view: keep the focus here
    if (was.current !== view) box.current?.focus();
    was.current = view;
  }, [view]);

  useEffect(() => {
    const a = ask.answer;
    if (a === undefined) return;
    if (a.t === "providers.discover") setFound(a.models);
    else if (a.t === "providers.preview") { setPreview(a.preview); setConsent(false); }
    else if (a.t === "providers.connect") { setDone({ id: a.id, needsKey: draft?.needsKey === true }); setPreview(undefined); setDraft(undefined); onConnected(a.id); }
  }, [ask.answer]);

  const open = (from: EndpointDraft, of?: EndpointChange) => { ask.drop(); setDraft(from); setChanging(of); setPreview(undefined); setFound(undefined); setTried(false); setDone(undefined); };
  const close = () => { ask.drop(); setDraft(undefined); setPreview(undefined); setDone(undefined); };
  const edit = (next: Partial<EndpointDraft>) => {
    if (next.url !== undefined) { setFound(undefined); if (ask.asked === "providers.discover") ask.drop(); }
    setDraft({ ...draft!, ...next });
  };
  useEffect(() => {
    if (change === undefined) return;
    open({ ...OTHER, label: change.label }, change);
    box.current?.focus();
  }, [change]);
  const problems = draft === undefined || !tried ? {} : formProblems(draft);
  const input = (field: Field, label: string, mode?: "url" | "numeric", help?: string) => (
    <div class="setup-question">
      <label for={`ep-${field}`}>{label}</label>
      {help !== undefined && <span class="hint" id={`ep-${field}-help`}>{help}</span>}
      <input id={`ep-${field}`} type="text" inputMode={mode} value={draft![field]} autocomplete="off" autocapitalize="off" spellcheck={false}
        aria-invalid={problems[field] !== undefined} aria-describedby={problems[field] !== undefined ? `ep-${field}-error` : help !== undefined ? `ep-${field}-help` : undefined}
        onInput={(e) => edit({ [field]: (e.target as HTMLInputElement).value })} />
      {problems[field] !== undefined && <p class="setup-error" id={`ep-${field}-error`}>{problems[field]}</p>}
    </div>
  );
  const consentText = preview === undefined ? undefined : CONSENT[preview.address];

  return (
    <div class="setup-check prov-endpoint" ref={box} tabIndex={-1} role="group" aria-label="Local and custom models">
      <p><strong>Local and custom models</strong></p>
      {view === "closed" && (
        <>
          <p class="hint">A model on your own computer or network, or another OpenAI-compatible server. Ollama Cloud is a separate provider in the list.</p>
          <div class="setup-actions">
            <button type="button" onClick={() => open(OLLAMA)}>Add local Ollama</button>
            <button type="button" onClick={() => open(OTHER)}>Add LM Studio, vLLM or another server</button>
          </div>
        </>
      )}
      {view === "form" && (
        <>
          {changing !== undefined && <p class="hint">Changing {changing.label || changing.id}: enter its server address again (pi's models.json has it). With the same host and port it stays the same connection and keeps its other models. Tick “This server needs a key” if it needs a key.</p>}
          {input("label", "Name")}
          {input("url", "Server address", "url", "“localhost” means the computer Relay runs on, not your phone or the computer you browse from.")}
          <label class="setup-pick">
            <input id="ep-key" type="checkbox" checked={draft!.needsKey} onChange={(e) => edit({ needsKey: (e.target as HTMLInputElement).checked })} />
            <span>This server needs a key</span>
          </label>
          {draft!.needsKey && <p class="hint">After connecting, give it the key with “Enter API key” on its row, or with <code>/login</code> in pi.</p>}
          <div class="setup-actions">
            <button type="button" disabled={ask.pending} onClick={() => ask.ask({ t: "providers.discover", url: draft!.url.trim() })}>Find models</button>
            <span class="setup-said" role="status">{ask.pending ? "Asking the server…" : found !== undefined ? (found.length === 0 ? "No usable model listed: type the model id." : `${found.length} found`) : ""}</span>
          </div>
          {found !== undefined && found.length > 0 && (
            <label class="setup-question">
              <span>Found models</span>
              <select id="ep-found" value={found.includes(draft!.model) ? draft!.model : ""} onChange={(e) => edit({ model: (e.target as HTMLSelectElement).value })}>
                <option value="" disabled>Choose a model</option>
                {found.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          )}
          {input("model", "Model id")}
          {input("context", "Context window (tokens)", "numeric", "How much text the server reads at once, as set in the server. A larger number than the server's makes pi compact too late.")}
          <div class="setup-actions">
            <button type="button" class="primary" disabled={ask.pending} onClick={() => {
              setTried(true);
              if (Object.keys(formProblems(draft!)).length === 0) ask.ask({ t: "providers.preview", form: formOf(draft!) });
            }}>Preview</button>
            <button type="button" onClick={close}>Cancel</button>
          </div>
        </>
      )}
      {view === "preview" && preview !== undefined && (
        <>
          {changing !== undefined && (preview.id === changing.id
            ? <p>Changes the connection <code>{preview.id}</code>.</p>
            : <p class="setup-error" role="alert">This address makes a new connection (<code>{preview.id}</code>) and leaves {changing.label || changing.id} as it is: Relay knows a connection by its server's address. Disconnect the old one afterwards if you no longer use it.</p>)}
          <p>Runs on {WHERE[preview.address]}. Saved address: <code>{preview.savedUrl}</code></p>
          <p class="hint">{`Billing not known. ${destinationText({ id: preview.id, kind: "endpoint", name: preview.id, address: preview.address })}`}</p>
          {preview.obstacle === undefined && <p>Connecting writes this block into pi's models.json. {othersText(preview.othersUnchanged)}</p>}
          {preview.obstacle !== undefined && <p class="setup-error" role="alert">{OBSTACLE[preview.obstacle]}</p>}
          <pre class="prov-block" tabIndex={0} aria-label="Block for models.json">{preview.block}</pre>
          {draft!.needsKey && <p class="hint">Then give it its key: “Enter API key” on its row, or type <code>/login {preview.id}</code> in pi. pi lists the model once the key is saved.</p>}
          {preview.obstacle === undefined && consentText !== undefined && (
            <label class="setup-pick">
              <input id="ep-consent" type="checkbox" checked={consent} onChange={(e) => setConsent((e.target as HTMLInputElement).checked)} />
              <span>{consentText}</span>
            </label>
          )}
          <div class="setup-actions">
            {preview.obstacle === undefined && (
              <button type="button" class="primary" disabled={ask.pending || (consentText !== undefined && !consent)}
                onClick={() => ask.ask({ t: "providers.connect", hash: preview.hash, confirm: true, ...(preview.address === "network" ? { network: true as const } : {}) })}>Yes, connect</button>
            )}
            <button type="button" disabled={ask.pending} onClick={() => { ask.drop(); setPreview(undefined); }}>Change</button>
            <button type="button" disabled={ask.pending} onClick={close}>Cancel</button>
            <span class="setup-said" role="status">{ask.pending ? "Connecting…" : ""}</span>
          </div>
        </>
      )}
      {view === "done" && done !== undefined && (
        <>
          <p role="status">Connected as <code>{done.id}</code>. {done.needsKey
            ? <>Save its key with “Enter API key” on its row. Or type <code>/login {done.id}</code> in pi, then press Check again.</>
            : "Test its reply and tools on its row, then choose it under Default model."}</p>
          <div class="setup-actions"><button type="button" onClick={close}>Done</button></div>
        </>
      )}
      {ask.problem !== undefined && view !== "done" && view !== "closed" && <p class="setup-error" role="alert">{ask.problem}</p>}
    </div>
  );
}
