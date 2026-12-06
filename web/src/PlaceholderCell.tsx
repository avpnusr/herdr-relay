// A pane without a live stream (beyond the cap of 4): its title and state, no error. "Go live" swaps it in for the least recently focused pane.
import type { PaneNode } from "../../src/shared/protocol.ts";
import { paneKind, paneLabel } from "./panes.ts";
import { StatusPill } from "./StatusPill.tsx";

export function PlaceholderCell({ pane, onGoLive }: { pane: PaneNode; onGoLive(): void }) {
  const k = paneKind(pane);
  const label = paneLabel(pane);
  return (
    <div class="pane pane-placeholder" data-testid="pane-placeholder">
      <div class="cell-head">
        {k.kind === "agent" && <StatusPill state={k.status} />}
        <span class="cell-title">{label}</span>
      </div>
      <div class="cell-body cell-placeholder">
        <span class="hint">No live stream (4 panes are live at most).</span>
        <button type="button" data-testid="go-live" onClick={onGoLive} aria-label={`Go live with ${label}`}>Go live</button>
      </div>
    </div>
  );
}
