// Step 4: the pi packages, the providers (status, sign in, test) and the default model.
import { useState } from "preact/hooks";
import { ModelChoice } from "../providers/ModelChoice.tsx";
import { Providers } from "../providers/Providers.tsx";
import { signInFrom } from "../providers/signinway.tsx";
import { quotaFailover, switchingGoesOff } from "../quotaguard.ts";
import { usage } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { setup, type SetupView } from "./setupstore.ts";
import { errorText, itemsFor } from "./steplogic.ts";

export function StepProviders({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const [rechecks, setRechecks] = useState(0);
  const reading = useSignal(usage);
  const failover = useSignal(quotaFailover);
  const items = itemsFor(4, check.items ?? []);
  const again = () => { check.recheck(); setRechecks(rechecks + 1); };

  return (
    <>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <h2 class="setup-sub">pi packages</h2>
      <CheckList items={items} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={again} />

      <h2 class="setup-sub">Providers</h2>
      {view.answers["setup.intent"] === "local" && (
        <div class="setup-actions">
          <span>Add your server under "Local and custom models", then choose its model under "Default model".</span>
          {/* the card can take focus: that also scrolls to it */}
          <button type="button" onClick={() => document.querySelector<HTMLElement>(".prov-endpoint")?.focus()}>Go to local models</button>
        </div>
      )}
      <Providers
        items={items} again={`${run.done}:${rechecks}`}
        beforeSignIn={() => setup.flush()} // no sign in while a save is in flight: its answer would look like this one's
        open={(href) => { signInFrom.set("setup"); location.hash = href; }}
      />

      <h2 class="setup-sub">Default model</h2>
      <ModelChoice existing={view.rerunDraft} group="setup" prefill={view.answers.defaultModel} />
      {!view.rerunDraft && (failover === "off" || switchingGoesOff(reading, failover)) && (
        <p class="hint">A new install does not switch agents to another provider when a limit is reached. You can turn that on in Settings, under Quota.</p>
      )}
    </>
  );
}
