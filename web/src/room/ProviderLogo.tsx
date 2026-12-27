// The model on a card [lc76 MODEL RULES]. ProviderLogo: the access provider's logo with its popover (a button: a SIBLING of a card button, never inside it).
// ModelLine: the reserved name line of a card with Show models on.
import { Popover } from "../ui/Popover.tsx";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { SET_NOTE, type ModelFacts } from "./modelfacts.ts";

export function ProviderLogo({ facts, agent }: { facts: ModelFacts; agent: string }) {
  const { model, set, lastReply, fallback, configured, lastUsed, pending } = facts;
  const differs = model !== undefined && configured !== undefined; // modelFacts keeps `configured` next to a current model only on a real mismatch [lc89]
  const state = model === undefined ? "No model confirmed yet" : `${set === true ? "Set to " : ""}${facts.provider} ${model.id}${fallback !== undefined ? `. ${fallback}` : differs ? ". Not the configured model" : ""}`;
  const summary = pending === undefined ? state : `${state}. ${pending}`;
  return (
    <Popover class="r-logo-wrap" label={`${agent}: ${summary}. Model details`} trigger={
      <span class={`r-logo r-prov-${facts.mark}`} data-testid="tile-logo" title={model === undefined ? summary : undefined}>
        <ProviderMark provider={facts.provider} />
        {model === undefined && <small class="r-logo-none" aria-hidden="true">model</small>}
        {pending !== undefined && <span class="r-switch" data-testid="tile-pending" role="img" aria-label="Model change waiting" title="Model change waiting">…</span>}
        {pending === undefined && fallback !== undefined && <span class="r-switch" aria-hidden="true">⇄</span>}
        {pending === undefined && differs && <span class="r-switch" data-testid="tile-differs" aria-hidden="true">≠</span>}
      </span>
    }>
      <p class={`r-pm-head r-prov-${facts.mark}`}><ProviderMark provider={facts.provider} /><b dir="auto">{model === undefined ? "No model confirmed yet" : facts.provider}</b></p>
      {model !== undefined && <p class="r-pm-id" dir="auto">{model.id}</p>}
      {model !== undefined && model.short !== model.id && <p dir="auto">{model.short}</p>}
      {set === true && <p>{SET_NOTE}</p>}
      {lastReply !== undefined && <p class="r-pm-id" dir="auto">Last reply: {lastReply}</p>}
      {fallback !== undefined && <p>{fallback}</p>}
      {pending !== undefined && <p>{pending}</p>}
      {differs && <p>Not the configured model.</p>}
      {configured !== undefined && <p class="r-pm-id" dir="auto">Configured: {configured}</p>}
      {lastUsed !== undefined && <p class="r-pm-id" dir="auto">Last used: {lastUsed}</p>}
      <p class="r-pm-agent" dir="auto">Agent: {agent}</p>
    </Popover>
  );
}

export function ModelLine({ facts }: { facts: ModelFacts }) {
  return <span class={`r-mline${facts.line.confirmed ? "" : " is-unconfirmed"}`} data-testid="card-model" title={facts.model?.id ?? facts.configured} dir="auto">{facts.line.text}</span>;
}
