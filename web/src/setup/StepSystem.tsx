// Step 1: what pi is for, the four ways to start on a first run [lc130-u3a], then the system checks.
import { useCheck, type Run } from "./asks.ts";
import { Intents, type FinishAsk } from "./Intents.tsx";
import { CheckList } from "./CheckList.tsx";
import type { SetupView } from "./setupstore.ts";
import { blockers, errorText, itemsFor } from "./steplogic.ts";

/** Claims checked against the code: the server starts only pi, and reads teams, conversations, models and guards from pi alone. */
export const PI_FIRST = "pi is the agent needed to fully work with the web UI.";

export function StepSystem({ view, run, finish }: { view: SetupView; run: Run; finish: FinishAsk }) {
  const check = useCheck(run);
  return (
    <>
      <p><strong>{PI_FIRST}</strong></p>
      <p>Needs pi: starting a session or a team from the browser, assignments, the conversation and team feed, choosing a model and seeing which one an agent uses, and the quota and spend guards.</p>
      <p>Works without pi: viewing and controlling the terminals of your herdr sessions, replying to other agents such as Claude Code, and alerts when the lead agent of a session finishes or waits.</p>
      {!view.rerunDraft && <Intents view={view} items={check.items} blocked={blockers(check.items).length > 0} finish={finish} />}
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <CheckList items={itemsFor(1, check.items ?? [])} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={check.recheck} />
    </>
  );
}
