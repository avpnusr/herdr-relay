// The SHORT text of a card's status chip [lc62 A5b]; statusLabel (roomview.ts) is the long form for the aria-label and the line under the name.
import { roleIn } from "../members.ts";
import { roleLabel } from "./rolelabel.ts";
import { blockedUntil, idleWord, waitingOn, type Card } from "./roomview.ts";

export function chipText(c: Card): string {
  switch (c.state) {
    case "working": return "Working";
    case "blocked": case "input": return "Waiting for input"; // herdr blocked or an open ask; the banner and the task box say which
    case "idle": return idleWord(c);
    case "done": return "Finished";
    case "waiting": { const on = waitingOn(c); return c.cs.stuck === true ? "Blocked" : on === undefined ? "Waiting" : `Waiting for ${roleLabel(roleIn(c.session, on))}`; }
    case "paused": return blockedUntil(c);
    default: return "Unknown";
  }
}

/** The tile's status is short [lc76]: on whom an agent waits, and until when it is blocked, is in the drawer and the collaboration panel. */
export const chipWord = (c: Card): string => (c.state === "paused" ? "Blocked" : c.state === "waiting" && c.cs.stuck !== true ? "Waiting" : chipText(c));
