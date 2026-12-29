// [lc130-u2a] The provider rows (login, listed models, reply test, tool test, sign in), shared by setup step 4 and Settings.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  SETUP_AUTH_PROVIDERS_MAX, SETUP_BUILTIN_PROVIDERS, SETUP_EXTENSION_PROVIDERS, SETUP_PROVIDER_RE,
  type SetupCheckItem, type SetupProviderRow, type SetupTestKind, type SetupTestMark,
} from "../../../src/shared/setup.ts";
import { nowMs } from "../clock.ts";
import { terminalsHref } from "../route.ts";
import { useAsk } from "../setup/asks.ts";
import { useConfirmFocus } from "../setup/confirmfocus.ts";
import { setup } from "../setup/setupstore.ts";
import { canSignIn, errorText } from "../setup/steplogic.ts";
import { connection, modelsState, requestModels, sessions } from "../store.ts";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { useSignal } from "../useSignal.ts";
import { Connection } from "./Connection.tsx";
import { EndpointAdd, type EndpointChange } from "./EndpointAdd.tsx";
import { KeyEntry } from "./KeyEntry.tsx";
import { takesKey } from "./keylogic.ts";
import { billingText, confirmText, destinationText, envKeyHelp, listedText, loginText, markText } from "./providerlogic.ts";

export interface ProviderRowProps {
  row: SetupProviderRow;
  signIn: boolean;
  signingIn: boolean;
  testing: boolean;
  /** Another test runs: one at a time. */
  blocked: boolean;
  /** Why the last test of this row was not run. */
  problem?: string | undefined;
  onSignIn(): void;
  onTest(model: string, kind: SetupTestKind): void;
  /** [lc130-u3d] A key was (or may have been [lc130-u3g]) saved for this row: ask the rows again. */
  onKeySaved?(): void;
  /** [lc130-u2g] Settings: what can be done about the connection itself. */
  footer?: ComponentChildren;
}

export function Provider({ row, signIn, signingIn, testing, blocked, problem, onSignIn, onTest, onKeySaved, footer }: ProviderRowProps) {
  const [picked, setPicked] = useState<string>();
  const [asking, setAsking] = useState<SetupTestKind>();
  const [last, setLast] = useState<SetupTestKind>("reply");
  const focus = useConfirmFocus(asking !== undefined);
  const model = picked !== undefined && row.models.includes(picked) ? picked : (row.testModel ?? row.models[0]);
  const ask = (kind: SetupTestKind) => { setLast(kind); setAsking(kind); };
  return (
    <li class="setup-check" ref={focus.row} tabIndex={-1} data-testid={`provider-row-${row.id}`}>
      <p class="prov-head"><ProviderMark provider={row.id} /><strong>{row.name}</strong></p>
      <p class="setup-status">{[loginText(row), listedText(row)].filter(Boolean).join(" · ")}</p>
      <p class="hint">{`${billingText(row)}. ${destinationText(row)}`}</p>
      {row.envKey === true && <p class="hint">{envKeyHelp(row.id)}</p>}
      {row.signInProgram !== undefined && <p class="hint">Uses the login of <code>{row.signInProgram}</code> itself: run it in a terminal and sign in there.</p>}
      {signIn && (
        <div class="setup-actions">
          <button type="button" disabled={signingIn} onClick={onSignIn} aria-label={`Sign in: ${row.name}`}>Sign in</button>
          <span class="setup-said">{signingIn ? "Opening the terminal…" : <>or type <code>/login {row.id}</code> in pi</>}</span>
        </div>
      )}
      {takesKey(row) && <KeyEntry row={row} onSaved={() => onKeySaved?.()} />}
      <dl class="prov-tests">
        <div><dt>Reply test</dt><dd>{markText(row.reply, "reply")}</dd></div>
        <div><dt>Tool test</dt><dd>{markText(row.tools, "tools")}</dd></div>
      </dl>
      {model !== undefined && (
        <>
          {row.models.length > 1 && (
            <label class="setup-question">
              <span>Model to test</span>
              <select value={model} onChange={(e) => { setPicked((e.target as HTMLSelectElement).value); setAsking(undefined); }}>
                {row.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          )}
          {asking === undefined && (
            <div class="setup-actions">
              <button type="button" ref={last === "reply" ? focus.start : undefined} disabled={blocked || testing} onClick={() => ask("reply")} aria-label={`Test: ${row.name}`}>Test reply</button>
              {row.loadsExtensions === true
                ? <span class="setup-said">Tool support not verified</span>
                : <button type="button" ref={last === "tools" ? focus.start : undefined} disabled={blocked || testing} onClick={() => ask("tools")} aria-label={`Tool test: ${row.name}`}>Test tools</button>}
              <span class="setup-said" role="status">{testing ? "Testing…" : ""}</span>
            </div>
          )}
          {asking !== undefined && (
            <div class="setup-confirm" role="group" aria-label={`Test ${row.name}`}>
              <p>{confirmText(model, asking, row.loadsExtensions)}</p>
              <div class="setup-actions">
                <button type="button" class="primary" ref={focus.yes} disabled={blocked} onClick={() => { focus.closing("row"); setAsking(undefined); onTest(model, asking); }}>Yes, send it</button>
                <button type="button" onClick={() => { focus.closing("start"); setAsking(undefined); }}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
      {problem !== undefined && <p class="setup-error" role="alert">{problem}</p>}
      {footer}
    </li>
  );
}

export interface ProvidersProps {
  /** The step's checks: an extension provider offers sign in only once its package is there. */
  items: SetupCheckItem[];
  /** A change asks everything again (a finished install). */
  again: string;
  /** Show an own "Check again" button (Settings; the wizard's check list has one). */
  recheck?: boolean;
  /** [lc130-u2g] Settings only: change and disconnect connections. */
  manage?: boolean;
  /** False = do not sign in now. */
  beforeSignIn(): Promise<boolean>;
  open(href: string): void;
}

type Marks = Record<string, { reply?: SetupTestMark; tools?: SetupTestMark }>;
const later = (a: SetupTestMark | undefined, b: SetupTestMark | undefined): SetupTestMark | undefined =>
  a === undefined ? b : b === undefined || a.at > b.at ? a : b;

export function Providers({ items, again, recheck, manage, beforeSignIn, open }: ProvidersProps) {
  const conn = useSignal(connection);
  const view = useSignal(setup.view);
  const models = useSignal(modelsState);
  const listedSessions = useSignal(sessions);
  const auth = useAsk("setup.auth", "setup.auth");
  const test = useAsk("setup.test", "setup.test");
  const signIn = useAsk("setup.state", "setup.signin");
  const [extra, setExtra] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const [signing, setSigning] = useState<{ provider: string; before: unknown }>();
  const [tested, setTested] = useState<string>();
  const [marks, setMarks] = useState<Marks>({});
  const [checks, setChecks] = useState(0);
  const [managed, setManaged] = useState<string>();
  const [working, setWorking] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [changing, setChanging] = useState<EndpointChange>();
  const [gone, setGone] = useState<{ id: string; name: string; keyLeft: boolean }>();
  const said = useRef<HTMLParagraphElement>(null);
  // [lc130-u3h] disconnected here: the old model list still names it, and an older `setup.auth` answer may arrive last (the server sends no request id)
  const [dropped, setDropped] = useState<string[]>([]);
  const back = (id: string) => setDropped((was) => was.filter((p) => p !== id));
  useEffect(() => { if (gone !== undefined) said.current?.focus(); }, [gone]); // the row and its buttons are gone

  // [lc130-u3d] OpenRouter is listed from the start: nobody should need to know its id to give it a key
  const providers = [...new Set([...SETUP_BUILTIN_PROVIDERS, "openrouter", ...SETUP_EXTENSION_PROVIDERS, ...(models?.list?.providers.map((p) => p.p) ?? []), ...extra])]
    .filter((p) => SETUP_PROVIDER_RE.test(p) && !dropped.includes(p)).slice(0, SETUP_AUTH_PROVIDERS_MAX);
  // on opening, after a reconnect, an install and "Check again": past the server's cache (the user may come back from signing in)
  useEffect(() => { if (conn === "up") requestModels(true); }, [conn, again, checks]);
  // the rows' models come from the server's list: a newer list (after a connect or a /login) asks them again [lc130-u2f]
  useEffect(() => { if (conn === "up") auth.ask({ t: "setup.auth", providers }); }, [conn, again, checks, providers.join(" "), models?.at]);

  useEffect(() => {
    const a = test.answer;
    if (a === undefined || !test.fresh || tested === undefined) return;
    const kind = a.kind ?? "reply";
    const word = a.word ?? (a.result === "answered" ? "ok" : a.result);
    const id = a.model.slice(0, a.model.indexOf("/"));
    setMarks({ ...marks, [id]: { ...marks[id], [kind]: { model: a.model, word, at: nowMs(), ...(a.ms !== undefined ? { ms: a.ms } : {}) } } });
  }, [test.answer]);

  // the answer to the sign in: the server's session, once the session list has it
  const name = view.sessions?.signIn;
  const listed = name !== undefined && listedSessions.some((s) => s.name === name && s.state === "running");
  useEffect(() => { if (signIn.problem !== undefined) setSigning(undefined); }, [signIn.problem]); // a later state is not its answer
  useEffect(() => {
    if (signing === undefined || view.sessions === signing.before || name === undefined || !listed) return;
    setSigning(undefined);
    open(terminalsHref(name));
  }, [signing, view.sessions, listed]);

  const signInTo = (provider: string) => {
    void beforeSignIn().then((ok) => {
      if (!ok) return;
      setSigning({ provider, before: setup.view.get().sessions });
      signIn.ask({ t: "setup.signin", provider });
    });
  };
  const rows = (auth.answer?.providers ?? []).filter((r) => !dropped.includes(r.id));
  const testedAt = tested === undefined ? undefined : tested.slice(0, tested.indexOf("/"));
  const addProvider = () => {
    const id = typed.trim();
    if (!SETUP_PROVIDER_RE.test(id)) { setTypedError(true); return; }
    setTypedError(false);
    setTyped("");
    back(id);
    if (!extra.includes(id)) setExtra([...extra, id]);
  };

  const footer = (r: SetupProviderRow) => {
    if (manage !== true) return undefined;
    if (r.kind === "custom") return <p class="hint">Relay did not make this connection. pi keeps it in its models.json: change or remove it there.</p>;
    if (r.kind !== "endpoint") return undefined;
    return (
      <Connection
        row={r} open={managed === r.id} blocked={working} connecting={connecting}
        onOpen={() => { setGone(undefined); setManaged(r.id); }} onClose={() => setManaged(undefined)} onWorking={setWorking}
        onChange={(c) => { setManaged(undefined); setChanging(c); }}
        onGone={(keyLeft) => {
          setManaged(undefined);
          setGone({ id: r.id, name: r.name, keyLeft });
          setExtra((was) => was.filter((p) => p !== r.id));
          setDropped((was) => [...was, r.id]);
          setChecks((n) => n + 1);
        }}
      />
    );
  };

  return (
    <>
      <p>Finish in the terminal, then Check again. On a remote server, open the link pi shows on your own device and paste the final address back into pi.</p>
      {recheck === true && <div class="setup-actions"><button type="button" onClick={() => setChecks(checks + 1)}>Check again</button></div>}
      {auth.pending && <p class="setup-said" role="status">Checking…</p>}
      {auth.problem !== undefined && <p class="setup-error" role="alert">{errorText(auth.problem, auth.why)}{rows.length > 0 && " Result from before."}</p>}
      {auth.answer?.problem === "models_json" && <p class="setup-error" role="alert">pi's models.json could not be read, so custom providers may be missing. Fix the file, then Check again.</p>}
      {signIn.problem !== undefined && <p class="setup-error" role="alert">{errorText(signIn.problem, signIn.why)}</p>}
      <ul class="setup-checks">
        {rows.map((r) => {
          const reply = later(r.reply, marks[r.id]?.reply);
          const tools = later(r.tools, marks[r.id]?.tools);
          const mine = testedAt === r.id;
          return (
            <Provider
              key={r.id} row={{ ...r, ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}) }}
              signIn={canSignIn({ ...r, ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}) }, items)} signingIn={signing?.provider === r.id && signIn.problem === undefined}
              testing={mine && test.pending} blocked={test.pending}
              problem={mine && test.problem !== undefined ? errorText(test.problem, test.why) : undefined}
              onSignIn={() => signInTo(r.id)}
              onTest={(model, kind) => { setTested(model); test.ask({ t: "setup.test", model, kind, confirm: true }); }}
              onKeySaved={() => {
                setMarks(({ [r.id]: _old, ...rest }) => rest); // [lc130-u3g] this page's test results were the old key's
                setChecks((n) => n + 1);
              }}
              footer={footer(r)}
            />
          );
        })}
      </ul>
      {gone !== undefined && (
        <p class="setup-said" role="status" tabIndex={-1} ref={said}>
          Disconnected {gone.name}.{gone.keyLeft && <> A key for it is still saved in pi: to remove it, type <code>/logout</code> in pi and choose <code>{gone.id}</code>.</>}
        </p>
      )}
      <EndpointAdd change={changing} onConnecting={setConnecting} onConnected={(id) => { back(id); setExtra((was) => (was.includes(id) ? was : [...was, id])); setChecks((n) => n + 1); }} />
      <div class="setup-question">
        <label for="setup-provider">Another provider</label>
        <div class="setup-actions">
          <input id="setup-provider" type="text" value={typed} autocomplete="off" autocapitalize="off" spellcheck={false} aria-invalid={typedError} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
          <button type="button" onClick={addProvider}>Add</button>
        </div>
        {typedError && <p class="setup-error" role="alert">A provider id is letters, digits and . _ - only.</p>}
      </div>
    </>
  );
}
