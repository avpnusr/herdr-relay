// Step 4: the pi packages, the providers (status, sign in, test) and the default model.
import { useEffect, useState } from "preact/hooks";
import {
  SETUP_AUTH_PROVIDERS_MAX, SETUP_BUILTIN_PROVIDERS, SETUP_EXTENSION_PROVIDERS, SETUP_PROVIDER_RE,
  type SetupProviderRow,
} from "../../../src/shared/setup.ts";
import { ModelButton, ModelPicker } from "../ModelPicker.tsx";
import { refOf, splitRef } from "../modelpicker.ts";
import { terminalsHref } from "../route.ts";
import { connection, modelsState, requestModels, sessions } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { useAsk, useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { useConfirmFocus } from "./confirmfocus.ts";
import { setup, type SetupView } from "./setupstore.ts";
import { canSignIn, errorText, itemsFor, providerStatus, testText } from "./steplogic.ts";

const cost = (model: string): string => `Sends one short message to ${model}. It counts against your plan or costs a very small amount.`;

export interface ProviderRowProps {
  row: SetupProviderRow;
  signIn: boolean;
  signingIn: boolean;
  testing: boolean;
  /** Another test runs: one at a time. */
  blocked: boolean;
  /** The last test of this row from this page: its result is about that model only. */
  tested?: { model: string; text: string } | undefined;
  onSignIn(): void;
  onTest(model: string): void;
}

export function Provider({ row, signIn, signingIn, testing, blocked, tested, onSignIn, onTest }: ProviderRowProps) {
  const [picked, setPicked] = useState<string>();
  const [asking, setAsking] = useState(false);
  const focus = useConfirmFocus(asking);
  const model = picked !== undefined && row.models.includes(picked) ? picked : (row.testModel ?? row.models[0]);
  const result = tested !== undefined && tested.model === model ? tested.text : testText(row.testModel === model ? row.test : "not_tested", row.testMs);
  return (
    <li class="setup-check" ref={focus.row} tabIndex={-1}>
      <p><strong>{row.name}</strong>: <span class="setup-status">{providerStatus(row)}</span></p>
      {row.signInProgram !== undefined && <p class="hint">Uses the login of <code>{row.signInProgram}</code> itself: run it in a terminal and sign in there.</p>}
      {signIn && (
        <div class="setup-actions">
          <button type="button" disabled={signingIn} onClick={onSignIn} aria-label={`Sign in: ${row.name}`}>Sign in</button>
          <span class="setup-said">{signingIn ? "Opening the terminal…" : <>or type <code>/login {row.id}</code> in pi</>}</span>
        </div>
      )}
      {model !== undefined && (
        <>
          {row.models.length > 1 && (
            <label class="setup-question">
              <span>Model to test</span>
              <select value={model} onChange={(e) => { setPicked((e.target as HTMLSelectElement).value); setAsking(false); }}>
                {row.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          )}
          {!asking && (
            <div class="setup-actions">
              <button type="button" ref={focus.start} disabled={blocked || testing} onClick={() => setAsking(true)} aria-label={`Test: ${row.name}`}>Test</button>
              <span class="setup-said" role="status">{testing ? "Testing…" : result}</span>
            </div>
          )}
          {asking && (
            <div class="setup-confirm" role="group" aria-label={`Test ${row.name}`}>
              <p>{cost(model)}</p>
              <div class="setup-actions">
                <button type="button" class="primary" ref={focus.yes} disabled={blocked} onClick={() => { focus.closing("row"); setAsking(false); onTest(model); }}>Yes, send it</button>
                <button type="button" onClick={() => { focus.closing("start"); setAsking(false); }}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function StepProviders({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const conn = useSignal(connection);
  const models = useSignal(modelsState);
  const open = useSignal(sessions);
  const auth = useAsk("setup.auth", "setup.auth");
  const test = useAsk("setup.test", "setup.test");
  const signIn = useAsk("setup.state", "setup.signin");
  const [extra, setExtra] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const [signing, setSigning] = useState<{ provider: string; before: unknown }>();
  const [tested, setTested] = useState<string>();
  const [picking, setPicking] = useState(false);

  const providers = [...new Set([...SETUP_BUILTIN_PROVIDERS, ...SETUP_EXTENSION_PROVIDERS, ...(models?.list?.providers.map((p) => p.p) ?? []), ...extra])]
    .filter((p) => SETUP_PROVIDER_RE.test(p)).slice(0, SETUP_AUTH_PROVIDERS_MAX);
  const askAuth = () => auth.ask({ t: "setup.auth", providers });
  // on opening, after a reconnect and after an install: the list again, past the server's cache (the user may come back from signing in)
  useEffect(() => { if (conn === "up") requestModels(true); }, [conn, run.done]);
  useEffect(() => { if (conn === "up") askAuth(); }, [conn, run.done, providers.join(" ")]);

  // the answer to the sign in: the server's session, once the session list has it
  const name = view.sessions?.signIn;
  const listed = name !== undefined && open.some((s) => s.name === name && s.state === "running");
  useEffect(() => { if (signIn.problem !== undefined) setSigning(undefined); }, [signIn.problem]); // a later state is not its answer
  useEffect(() => {
    if (signing === undefined || view.sessions === signing.before || name === undefined || !listed) return;
    setSigning(undefined);
    location.hash = terminalsHref(name);
  }, [signing, view.sessions, listed]);

  const signInTo = (provider: string) => {
    void setup.flush().then((ok) => { // no sign in while a save is in flight: its answer would look like this one's
      if (!ok) return;
      setSigning({ provider, before: setup.view.get().sessions });
      signIn.ask({ t: "setup.signin", provider });
    });
  };
  const items = itemsFor(4, check.items ?? []);
  const rows = auth.answer?.providers ?? [];
  const again = () => { check.recheck(); askAuth(); requestModels(true); };
  const addProvider = () => {
    const id = typed.trim();
    if (!SETUP_PROVIDER_RE.test(id)) { setTypedError(true); return; }
    setTypedError(false);
    setTyped("");
    if (!extra.includes(id)) setExtra([...extra, id]);
  };
  const current = splitRef(view.answers.defaultModel);

  return (
    <>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <h2 class="setup-sub">pi packages</h2>
      <CheckList items={items} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={again} />

      <h2 class="setup-sub">Providers</h2>
      <p>Finish in the terminal, then Check again. On a remote server, open the link pi shows on your own device and paste the final address back into pi.</p>
      {auth.pending && <p class="setup-said" role="status">Checking…</p>}
      {auth.problem !== undefined && <p class="setup-error" role="alert">{errorText(auth.problem, auth.why)}{rows.length > 0 && " Result from before."}</p>}
      {signIn.problem !== undefined && <p class="setup-error" role="alert">{errorText(signIn.problem, signIn.why)}</p>}
      {test.problem !== undefined && <p class="setup-error" role="alert">{errorText(test.problem, test.why)}</p>}
      <ul class="setup-checks">
        {rows.map((r) => {
          const answered = test.answer !== undefined && test.answer.model === tested && r.models.includes(test.answer.model) ? test.answer : undefined;
          return (
            <Provider
              key={r.id} row={r}
              signIn={canSignIn(r, items)} signingIn={signing?.provider === r.id && signIn.problem === undefined}
              testing={test.pending && tested !== undefined && r.models.includes(tested)} blocked={test.pending}
              tested={answered === undefined ? undefined : { model: answered.model, text: testText(answered.result, answered.ms) }}
              onSignIn={() => signInTo(r.id)}
              onTest={(model) => { setTested(model); test.ask({ t: "setup.test", model, confirm: true }); }}
            />
          );
        })}
      </ul>
      <div class="setup-question">
        <label for="setup-provider">Another provider</label>
        <div class="setup-actions">
          <input id="setup-provider" type="text" value={typed} autocomplete="off" autocapitalize="off" spellcheck={false} aria-invalid={typedError} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
          <button type="button" onClick={addProvider}>Add</button>
        </div>
        {typedError && <p class="setup-error" role="alert">A provider id is letters, digits and . _ - only.</p>}
      </div>

      <h2 class="setup-sub">Default model</h2>
      <p class="hint">Only a fallback: in a team on this machine, a role whose standard model pi does not list gets this one. It is also listed first for Test. pi's own default model stays as it is.</p>
      <ModelButton testid="setup-model" label="the default" value={view.answers.defaultModel} isDefault={false} list={models?.list} onClick={() => setPicking(!picking)} />
      {picking && (
        <ModelPicker
          list={models?.list} state={models} current={current} default={undefined}
          onPick={(m) => { setPicking(false); setup.update({ answers: { defaultModel: refOf(m) } }); }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
