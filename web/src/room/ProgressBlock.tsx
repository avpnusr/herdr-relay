// The progress an agent reported [lc85 B1]: the same block on the Working now card and in the drawer. Spans only (the card is a button); every agent string is an isolated text node.
import { Icon } from "./Icon.tsx";
import { countText, type ProgressView } from "./progressview.ts";

const WORD = { ok: "done", fail: "failed", now: "now", todo: "to do" } as const;

export function ProgressBlock({ progress: p, leadName, testId, id }: { progress: ProgressView; leadName: string; testId: string; id?: string }) {
  const counts = countText(p);
  return (
    <span class={`r-progress${p.old ? " is-old" : ""}`} id={id} data-testid={testId}>
      {p.stages !== undefined && (
        <span class="r-stages" role="list">
          {p.stages.map((s, i) => (
            <span key={i} class={`r-stage is-${s.state}`} role="listitem">
              {s.state === "now" && !p.old ? <i class="r-stage-live" aria-hidden="true" /> : <Icon name={s.state === "ok" ? "check" : s.state === "fail" ? "close" : "circle"} />}
              <span class="r-stage-nm" dir="auto">{s.name}</span>
              <span class={s.state === "fail" ? "r-stage-word" : "sr-only"}>{WORD[s.state]}</span>
            </span>
          ))}
        </span>
      )}
      <span class="r-progress-l" dir="auto" title={p.label}>{p.label}</span>
      {counts !== undefined && <progress class="r-prog" max={p.total} value={p.done} aria-label={counts} />}
      {counts !== undefined && <small>{counts}</small>}
      {p.next !== undefined && <small class="r-progress-next">Next: <span dir="auto">{p.next}</span></small>}
      <small>{p.by === "lead" ? `${p.reported} · reported by ${leadName}` : p.reported}</small>
    </span>
  );
}
