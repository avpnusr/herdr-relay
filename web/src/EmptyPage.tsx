// The page of a route that shows nothing [lc63 T1a-5]: the reason, and the sessions with a Start button for a stopped one.
import type { SessionSummary } from "../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { Route } from "./route.ts";
import { blockedBadge, emptyMessage } from "./shellstate.ts";
import { canStart } from "./sessions.ts";
import { StatusPill } from "./StatusPill.tsx";
import type { Progress } from "./store.ts";

export function EmptyPage({ route, list, prog, onStart }: { route: Route; list: SessionSummary[]; prog: ReadonlyMap<string, Progress>; onStart(name: string): void }) {
  return (
    <div class="main-area empty-page" data-testid="empty-state">
      <div class="empty">
        <h2 data-testid="empty-message">{emptyMessage(route, list)}</h2>
        {list.length > 0 && (
          <ul class="empty-list">
            {list.map((s) => (
              <li key={s.name}>
                <span class="mono">{sanitizeLabel(s.name)}</span> <StatusPill state={s.state} /> {s.state === "running" && blockedBadge(s) > 0 ? `${blockedBadge(s)} blocked` : ""}
                {canStart(s) && prog.get(s.name) === undefined && <button type="button" data-testid="empty-start" onClick={() => onStart(s.name)}>Start</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
