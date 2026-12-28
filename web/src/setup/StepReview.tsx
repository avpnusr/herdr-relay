// Step 7: the plan of the whole draft, one tick per consent, Apply.
import { useEffect } from "preact/hooks";
import { ApplyPanel } from "./ApplyPanel.tsx";
import type { Run } from "./asks.ts";
import { setup, type SetupView } from "./setupstore.ts";

export function StepReview({ view, run }: { view: SetupView; run: Run }) {
  const selected = view.features.includes("core");
  useEffect(() => { if (!selected) setup.update({ features: ["core", ...view.features] }); }, [selected]);
  return (
    <>
      <p>Installed now: {view.installed.length > 0 ? view.installed.join(", ") : "nothing yet"}.</p>
      <p>Below is what Apply will do. Nothing is changed before you press Apply.</p>
      <p class="hint">pi sessions that are already open load a new extension only after <code>/reload</code> in them, or a restart of the session.</p>
      {/* only with core in the saved draft: the server plans what it has saved */}
      {selected && <ApplyPanel run={run} label="Review again" auto />}
    </>
  );
}
