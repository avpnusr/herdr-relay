// [lc130-u3a] "What do you want to do first?": the four ways of a first run, and the finish of the one that only monitors.
import { useState } from "preact/hooks";
import type { SetupCheckItem, SetupClientMsg, SetupIntent } from "../../../src/shared/setup.ts";
import type { useAsk } from "./asks.ts";
import { setup, type SetupView } from "./setupstore.ts";
import { errorText, isPiRow } from "./steplogic.ts";

const WAYS: readonly (readonly [SetupIntent, string, string])[] = [
  ["existing", "Use my existing Pi setup", "Pi is installed and signed in: check what it has and pick a default model."],
  ["provider", "Connect a provider", "Sign in to a model provider with a subscription or an API key."],
  ["local", "Run a local model", "Ollama, LM Studio, vLLM or another OpenAI-compatible server."],
  ["monitor", "Monitor existing sessions", "No model is set up: watch and control the herdr sessions you have."],
];

export type FinishAsk = ReturnType<typeof useAsk<"setup.state">>;

let dropping = false;
/** Finish the draft. The first-run choice goes first: a finished draft must stay readable for an older version. */
export function finishDraft(ask: (m: SetupClientMsg) => void, deleteSessions: boolean): void {
  const send = () => ask({ t: "setup.finish", ...(deleteSessions ? { deleteSessions: true as const } : {}) });
  if (dropping) return; // a second tap must not finish before the draft without the choice is saved
  if (setup.view.get().answers["setup.intent"] === undefined) return send();
  dropping = true;
  setup.update({ answers: { "setup.intent": undefined } });
  void setup.flush().then((ok) => { dropping = false; if (ok) send(); });
}

export function Intents({ view, items, blocked, finish }: { view: SetupView; items: SetupCheckItem[] | undefined; blocked: boolean; finish: FinishAsk }) {
  const [confirm, setConfirm] = useState(false);
  const chosen = view.answers["setup.intent"];
  // herdr, pi and the integration live on step 2: the providers step needs them
  const needsStep2 = items?.some((i) => i.step === 2 && i.state === "attention") === true;
  const herdrBroken = items?.some((i) => i.step === 2 && i.state === "attention" && !isPiRow(i)) === true;
  const signIn = view.sessions?.signIn !== undefined;
  const choose = (v: SetupIntent) => {
    setConfirm(v === "monitor");
    setup.update({ answers: { "setup.intent": v }, ...(v === "monitor" ? {} : { step: needsStep2 ? 2 : 4 }) });
  };

  return (
    <>
      <h2 class="setup-sub" id="setup-ways">What do you want to do first?</h2>
      <ul class="setup-checks" aria-labelledby="setup-ways">
        {WAYS.map(([v, label, help]) => (
          <li key={v}>
            <button type="button" class="setup-way" data-intent={v} aria-current={chosen === v ? "true" : undefined} disabled={v !== "monitor" && (items === undefined || blocked)} onClick={() => choose(v)}>
              <strong>{label}</strong><span>{help}</span>
            </button>
          </li>
        ))}
      </ul>
      {needsStep2 && <p class="hint">herdr or pi still needs attention: the model choices start at step 2.</p>}
      {confirm && (
        <div class="setup-card" role="group" aria-label="Monitor existing sessions">
          <p>Setup ends here and nothing about pi or a provider is set up. To add pi later: Settings, System health, Run setup again.</p>
          {herdrBroken && <p class="setup-error">herdr still needs attention (step 2): without it no session appears.</p>}
          {signIn && <p>The sign-in session is deleted.</p>}
          {finish.problem !== undefined && <p class="setup-error" role="alert">{errorText(finish.problem, finish.why)}</p>}
          <div class="setup-actions">
            <button type="button" class="primary" disabled={finish.pending} onClick={() => finishDraft(finish.ask, signIn)}>Finish without a model</button>
            <button type="button" onClick={() => setConfirm(false)}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}
