// Back, Save and close, Next.
import type { SetupStep } from "../../../src/shared/setup.ts";
import { STEP_COUNT } from "./steps.ts";

/** `blocked`: why Next is closed on this step. */
export function StepNav({ step, closing, blocked, onStep, onClose }: { step: SetupStep; closing?: boolean; blocked?: string; onStep(step: SetupStep): void; onClose(): void }) {
  return (
    <nav class="setup-nav" aria-label="Setup steps">
      {blocked !== undefined && <p class="setup-error setup-blocked" id="setup-blocked" role="alert">Next is closed until this is fixed: {blocked}</p>}
      <button type="button" disabled={step === 1} onClick={() => onStep((step - 1) as SetupStep)}>Back</button>
      <button type="button" disabled={closing} onClick={onClose}>Save and close</button>
      <button type="button" class="primary" disabled={step === STEP_COUNT || blocked !== undefined} aria-describedby={blocked !== undefined ? "setup-blocked" : undefined} onClick={() => onStep((step + 1) as SetupStep)}>Next</button>
    </nav>
  );
}
