// The SHORT text of a card's status chip [lc62 A5b]; statusLabel (roomview.ts) is the long form for the aria-label and the line under the name.
import { roleLabel } from "./rolelabel.ts";
import { waitingOn, type Card } from "./roomview.ts";

export function chipText(c: Card): string {
  switch (c.state) {
    case "working": return "Working";
    case "blocked": case "input": return "Needs you"; // one word for both; the status line says which [lc85]
    case "idle": return "Idle";
    case "done": return "Finished";
    case "waiting": { const on = waitingOn(c); return on === undefined ? "Waiting" : `Waiting for ${roleLabel(on)}`; }
    case "paused": return "Paused";
    default: return "Unknown";
  }
}

/** The tile's status is one word [lc76]: on whom an agent waits is in the drawer and the collaboration panel. */
export const chipWord = (c: Card): string => (c.state === "waiting" ? "Waiting" : chipText(c));
