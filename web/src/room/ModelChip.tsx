// The model of an agent on screen [lc67 D4]: the provider mark only for an id we know for certain, the short name otherwise, the title always the full id.
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { modelChip } from "./modelview.ts";

export function ModelChip({ model }: { model: string }) {
  const m = modelChip(model);
  return (
    <span class="r-mdl" title={m.full} data-testid="card-model">
      {m.provider !== undefined && <ProviderMark provider={m.provider} />}
      <span class="r-mdl-nm" dir="auto">{m.short}</span>
    </span>
  );
}
