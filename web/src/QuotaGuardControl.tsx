// Settings > Notifications: the quota guard (one setting for all devices): a switch, the percent chips, its own status line and the summary lines. Texts are text nodes.
import { useRef } from "preact/hooks";
import { FAILOVERS, QG_PERCENTS, type Failover } from "../../src/shared/quotaguard.ts";
import { FAILOVER_LABEL, quotaFailover, quotaFailoverStatus, quotaGuard, quotaGuardStatus, quotaSummary, setQuotaFailover, setQuotaGuardOn, setQuotaGuardPercent } from "./quotaguard.ts";
import { nowMs } from "./clock.ts";
import { usage } from "./store.ts";
import { useSignal } from "./useSignal.ts";

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/** The summary of one source for the Usage panel (an `usage-small` paragraph); nothing when the source is not configured or unavailable. */
export function QuotaSummaryLine({ source }: { source: "claude" | "ollama" | "radius" }) {
  const g = useSignal(quotaGuard);
  const text = quotaSummary(useSignal(usage), g, nowMs(), useSignal(quotaFailover))[source];
  return text === undefined ? null : <p class="usage-small" data-testid={`quota-summary-${source}`}>{text}</p>;
}

export function QuotaGuardControl() {
  const g = useSignal(quotaGuard);
  const st = useSignal(quotaGuardStatus);
  const fo = useSignal(quotaFailover);
  const fst = useSignal(quotaFailoverStatus);
  const s = quotaSummary(useSignal(usage), g, Date.now(), fo);
  const foChips = useRef(new Map<Failover, HTMLButtonElement>());
  const chooseFo = (m: Failover) => { setQuotaFailover(m); foChips.current.get(m)?.focus(); };
  const onFoKey = (e: KeyboardEvent, i: number) => {
    const n = FAILOVERS.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : STEP[e.key] !== undefined ? (i + STEP[e.key] + n) % n : undefined;
    if (next === undefined) return;
    e.preventDefault();
    chooseFo(FAILOVERS[next]);
  };
  const chips = useRef(new Map<number, HTMLButtonElement>());
  const choose = (p: number) => { setQuotaGuardPercent(p); chips.current.get(p)?.focus(); };
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = QG_PERCENTS.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : STEP[e.key] !== undefined ? (i + STEP[e.key] + n) % n : undefined;
    if (next === undefined) return;
    e.preventDefault();
    choose(QG_PERCENTS[next]);
  };
  const lines = (["claude", "ollama"] as const).map((k) => ({ k, text: s[k] })).filter((l): l is { k: "claude" | "ollama"; text: string } => l.text !== undefined);
  // "Pausing is off." is the same for both sources: show it once
  const shown = lines.length === 2 && lines[0].text === lines[1].text ? lines.slice(0, 1) : lines;
  return (
    <div class="quota-guard-control">
      <button type="button" class="quota-guard-switch" data-testid="quota-guard-switch" aria-pressed={g.on ? "true" : "false"} aria-label="Pause agents near the quota limit" onClick={() => setQuotaGuardOn(!g.on)}>{g.on ? "On" : "Off: agents run on and may fail at the limit"}</button>
      <div role="radiogroup" aria-label="Pause at this much of the quota" aria-describedby="quota-guard-note" class="quota-guard-chips">
        {QG_PERCENTS.map((p, i) => (
          <button
            key={p} type="button" role="radio" class="delay-chip quota-guard-chip" data-testid={`quota-guard-${p}`}
            ref={(el) => { if (el) chips.current.set(p, el); else chips.current.delete(p); }}
            aria-checked={g.percent === p ? "true" : "false"} tabIndex={g.percent === p ? 0 : -1}
            onClick={() => choose(p)} onKeyDown={(e) => onKey(e, i)}
          >{p} %</button>
        ))}
      </div>
      <p id="quota-guard-note" class="quota-guard-note">Agents wait instead of failing when a quota window is nearly used up, and carry on by themselves after the reset. The Claude 7-day window pauses at 99 % at the earliest.</p>
      <div role="radiogroup" aria-label="When a quota is used up" aria-describedby="quota-failover-note" class="quota-guard-chips" data-testid="quota-failover">
        {FAILOVERS.map((m, i) => (
          <button
            key={m} type="button" role="radio" class="delay-chip quota-guard-chip" data-testid={`quota-failover-${m}`}
            ref={(el) => { if (el) foChips.current.set(m, el); else foChips.current.delete(m); }}
            aria-checked={fo === m ? "true" : "false"} tabIndex={fo === m ? 0 : -1}
            onClick={() => chooseFo(m)} onKeyDown={(e) => onFoKey(e, i)}
          >{FAILOVER_LABEL[m]}</button>
        ))}
      </div>
      <p id="quota-failover-note" class="quota-guard-note">Instead of waiting, an agent carries on with the same model on Radius while Radius has plan credit left. Your prompts and code then go to Radius. Radius is billed to your Radius plan, and the first turn there is sent uncached. Needs radiusKeyFile in config.json.</p>
      <p class="quota-guard-status" role="status" data-testid="quota-failover-status" data-kind={fst.kind}>{fst.kind === "saving" ? "Saving…" : fst.text ?? ""}</p>
      <p class="quota-guard-status" role="status" data-testid="quota-guard-status" data-kind={st.kind}>{st.kind === "saving" ? "Saving…" : st.text ?? ""}</p>
      {shown.map((l) => <p key={l.k} class="quota-guard-summary" data-testid={`quota-guard-summary-${l.k}`}>{l.text}</p>)}
    </div>
  );
}
