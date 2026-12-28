// Step 1: what pi is for, then the system checks. It asks nothing.
import { useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { errorText, itemsFor } from "./steplogic.ts";

/** Claims checked against the code: the server starts only pi, and reads teams, conversations, models and guards from pi alone. */
export const PI_FIRST = "pi is the agent needed to fully work with the web UI.";

export function StepSystem({ run }: { run: Run }) {
  const check = useCheck(run);
  return (
    <>
      <p><strong>{PI_FIRST}</strong></p>
      <p>Needs pi: starting a session or a team from the browser, assignments, the conversation and team feed, choosing a model and seeing which one an agent uses, and the quota and spend guards.</p>
      <p>Works without pi: viewing and controlling the terminals of your herdr sessions, replying to other agents such as Claude Code, and alerts when the lead agent of a session finishes or waits.</p>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <CheckList items={itemsFor(1, check.items ?? [])} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={check.recheck} />
    </>
  );
}
