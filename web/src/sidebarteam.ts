// "My team" of the 2.0 sidebar [lc67 C1-T4a]: pure rows and the stored open flag (SidebarTeam.tsx only renders them). The people, roles and states are the room's own (buildCards): one mapping for the whole app.
import { roleLabel } from "./room/rolelabel.ts";
import { chipWord } from "./room/roomchip.ts";
import { statusLabel, type Card, type CardState } from "./room/roomview.ts";

type AvatarBadge = "work" | "done" | "attn" | "pause"; // a subset of what Avatar accepts

/** Own key, same convention as sidebarwidth.ts: browserStore(), blocked storage means the default. */
export const TEAM_KEY = "hw.sidebar.team";
type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

/** Expanded unless the stored value is exactly "0". The Sessions section folds the same way, under its own key. */
export function readTeamOpen(store: Reader, key: string = TEAM_KEY): boolean {
  try { return store.getItem(key) !== "0"; } catch { return true; }
}
/** Only the collapsed state is stored; opening removes the key. */
export function commitTeamOpen(store: Writer, open: boolean, key: string = TEAM_KEY): void {
  try { if (open) store.removeItem(key); else store.setItem(key, "0"); } catch { /* blocked or full: the choice still applies for this page */ }
}

/** The corner glyph of the avatar for a state; idle, queued and unknown get none (no new state names). */
export function badgeFor(s: CardState): AvatarBadge | undefined {
  switch (s) {
    case "working": return "work";
    case "done": return "done";
    case "waiting": case "input": case "blocked": return "attn";
    case "paused": return "pause";
    default: return undefined;
  }
}

export interface TeamRow { paneId: string; testid: string; card: Card; label: string; role: string; status: string; /** what the narrow row shows */ word: string; badge?: AvatarBadge; name: string }

export function teamRows(cards: readonly Card[], now: number): TeamRow[] {
  return cards.map((c) => {
    const status = statusLabel(c, now);
    const badge = badgeFor(c.state);
    return { paneId: c.paneId, testid: `side-team-${c.paneId}`, card: c, label: c.label, role: c.role, status, word: chipWord(c), ...(badge !== undefined ? { badge } : {}), name: `${c.label}, ${roleLabel(c.role)}, ${status}. Open details.` }; // spoken: "Security reviewer", never "secrev"
  });
}
