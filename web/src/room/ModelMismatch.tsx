// [lc94-p10b] The current model is not the configured one: said in one line, opened to compare and to decide. Nothing changes without a press. Model ids are text nodes only.
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { CODE_TEXT } from "../memberadd.ts";
import type { TeamOp } from "../memberedit.ts";
import { modelChip } from "./modelview.ts";
import type { Mismatch } from "./modelfacts.ts";

export interface ModelMismatchProps {
  mismatch: Mismatch;
  /** [w8869b8f8] the agent is only set to it, no reply yet: it is not called "running" */
  set?: true | undefined;
  /** [lc94-p17] B12: the configured model was seeded, the owner never saved it. */
  unsaved?: boolean;
  /** Both need a pi whose model can be changed. */
  onSwitch?: () => void;
  onChoose?: () => void;
  /** Only where the configured model can be saved: a managed member of this team. */
  onKeep?: () => void;
  /** The save of this member's model. */
  op: TeamOp | undefined;
}

export function ModelMismatch({ mismatch: m, set, unsaved, onSwitch, onChoose, onKeep, op }: ModelMismatchProps) {
  const row = (head: string, provider: string | undefined, model: string, note = "") => (
    <>
      <dt>{head}</dt>
      <dd><ProviderMark provider={provider ?? ""} /><span dir="auto">{provider !== undefined ? `${provider} · ${model}` : model}</span>{note}</dd>
    </>
  );
  return (
    <details class="r-mm" data-testid="drawer-mismatch">
      <summary>Model differs: {set === true ? "set to" : "running"} {modelChip(m.running.model).short}, configured {modelChip(m.configured.model).short}</summary>
      <dl>
        {row(set === true ? "Set to" : "Running", m.running.provider, m.running.model)}
        {row("Configured", m.configured.provider, m.configured.model, unsaved === true ? " (not saved yet)" : "")}
      </dl>
      {m.reason !== undefined && <p class="r-dp r-dim" data-testid="drawer-mismatch-reason">{m.reason}</p>}
      <div class="r-mm-acts">
        {onSwitch !== undefined && <button type="button" class="r-btn" data-testid="drawer-mismatch-switch" onClick={onSwitch}>Switch to configured model</button>}
        {onKeep !== undefined && <button type="button" class="r-btn" data-testid="drawer-mismatch-keep" disabled={op?.phase === "sending"} onClick={onKeep}>Keep current and save it</button>}
        {onChoose !== undefined && <button type="button" class="r-btn" data-testid="drawer-mismatch-choose" onClick={onChoose}>Choose another model</button>}
      </div>
      {op !== undefined && op.phase !== "done" && (
        <p class="r-dp" role="status">{op.phase === "sending" ? "Saving…" : op.phase === "lost" ? "No answer came back, so the result is unknown." : CODE_TEXT[op.code ?? "failed"]}</p>
      )}
    </details>
  );
}
