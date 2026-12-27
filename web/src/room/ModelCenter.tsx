// The model overview panel [lc85 e1]: Agent / Configured / Model now / Provider / Status. "Model now" is what the agent is set to, else its last reply; Status says which.
// Model ids are agent-writable: text nodes only. It shows, it never switches a model.
import { useState } from "preact/hooks";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { metersOf } from "../meteradapters.ts";
import { usage } from "../store.ts";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { modelRows, quotaOf, type ModelName } from "./modelcenter.ts";
import type { ShownModel } from "./modelfacts.ts";
import { roleLine } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";

export function ModelCenter({ cards, models, queue, now }: { cards: readonly Card[]; models: readonly ShownModel[] | undefined; queue: QueueAnswer | undefined; now: number }) {
  const meters = metersOf(useSignal(usage), now);
  const [full, setFull] = useState(false);
  const model = (m: ModelName | undefined, none: string) => m === undefined
    ? <span class="r-mc-none">{none}</span>
    : <span class="r-mc-model" dir="auto" title={m.id}>{full ? m.id : m.short}</span>;
  const rows = modelRows(cards, models, queue, now);
  // once per current provider, not on every row
  const quotas = [...new Map(rows.filter((r) => r.facts.model !== undefined).map((r) => [r.facts.provider, quotaOf(meters, r.facts.provider, now)]))].filter((q): q is [string, string] => q[1] !== undefined);
  return (
    <section class="r-mc" data-testid="model-center" id="model-center" aria-labelledby="model-center-h">
      <div class="r-mc-head">
        <h4 id="model-center-h">Model overview</h4>
        <button type="button" class="r-fchip" data-testid="model-center-full" aria-pressed={full} onClick={() => setFull(!full)}>Full ids</button>
      </div>
      <p class="r-mc-note">Model now is what the agent is set to, or else what it last replied with. Confirmed: a reply came from it. Set: the agent is set to it, no reply from it yet. This page never changes a model.</p>
      <table class="r-mc-table" role="table">{/* explicit roles: the phone layout changes `display`, which drops a table's own semantics in some browsers */}
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Agent</th><th role="columnheader" scope="col">Configured</th><th role="columnheader" scope="col">Model now</th><th role="columnheader" scope="col">Status</th></tr></thead>
        <tbody role="rowgroup">
          {rows.map((r) => {
            const role = roleLine(r.card.label, r.card.roleName ?? r.card.role);
            return (
              <tr role="row" key={r.card.paneId} data-testid={`model-row-${r.card.role}`}>
                <th role="rowheader" scope="row"><span class="r-mc-agent"><Avatar card={r.card} size={40} /><span><b dir="auto">{r.card.label}</b>{role !== undefined && <span class="r-mc-sub" dir="auto">{role}</span>}</span></span></th>
                <td role="cell" data-label="Configured">{model(r.configured, "Not recorded")}</td>
                <td role="cell" data-label="Model now">
                  {model(r.current, "—")}
                  {r.facts.model !== undefined && <span class={`r-mc-sub r-mc-prov r-prov-${r.facts.mark}`}><ProviderMark provider={r.facts.provider} /><span dir="auto">{r.facts.provider}</span></span>}
                </td>
                <td role="cell" data-label="Status"><span class={`r-mc-status is-${r.status.kind}`}>{r.status.text}</span>{r.note !== undefined && <span class="r-mc-sub" dir="auto">{r.note}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {quotas.map(([name, text]) => <p key={name} class="r-mc-quota"><b dir="auto">{name}</b>: {text}</p>)}
    </section>
  );
}
