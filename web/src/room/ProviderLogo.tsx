// The model on a card [lc76 MODEL RULES]. ProviderLogo: the access provider's logo with its popover (a button: a SIBLING of a card button, never inside it).
// ModelLine: the reserved name line of a card with Show models on.
import { Popover } from "../ui/Popover.tsx";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import type { ModelFacts } from "./modelfacts.ts";

export function ProviderLogo({ facts, agent }: { facts: ModelFacts; agent: string }) {
  const { model, fallback, configured, lastUsed } = facts;
  const summary = model === undefined ? "No model confirmed yet" : `${facts.providerName} ${model.id}${fallback !== undefined ? `. ${fallback}` : ""}`;
  return (
    <Popover class="r-logo-wrap" label={`${agent}: ${summary}. Model details`} trigger={
      <span class={`r-logo r-prov-${facts.mark}`} data-testid="tile-logo">
        <ProviderMark provider={facts.provider} />
        {fallback !== undefined && <span class="r-switch" aria-hidden="true">⇄</span>}
      </span>
    }>
      <p class={`r-pm-head r-prov-${facts.mark}`}><ProviderMark provider={facts.provider} /><b dir="auto">{model === undefined ? "No model confirmed yet" : facts.providerName}</b></p>
      {model !== undefined && <p class="r-pm-id" dir="auto">{model.id}</p>}
      {model !== undefined && model.short !== model.id && <p dir="auto">{model.short}</p>}
      {fallback !== undefined && <p>{fallback}</p>}
      {configured !== undefined && <p class="r-pm-id" dir="auto">Configured: {configured}</p>}
      {lastUsed !== undefined && <p class="r-pm-id" dir="auto">Last used: {lastUsed}</p>}
      <p class="r-pm-agent" dir="auto">Agent: {agent}</p>
    </Popover>
  );
}

export function ModelLine({ facts }: { facts: ModelFacts }) {
  return <span class={`r-mline${facts.line.confirmed ? "" : " is-unconfirmed"}`} data-testid="card-model" title={facts.model?.id ?? facts.configured} dir="auto">{facts.line.text}</span>;
}
