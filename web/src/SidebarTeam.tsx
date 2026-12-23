// "My team" of the 2.0 sidebar [lc67 C1-T4a, mounted by T4b]: a collapsible list of the session's agents. A row opens that agent's drawer in the Team Room; it is never a link (and never to a terminal).
import { useState } from "preact/hooks";
import { Avatar } from "./room/Avatar.tsx";
import { Icon } from "./room/Icon.tsx";
import { goToAgent } from "./room/openagent.ts";
import { roleLine } from "./room/rolelabel.ts";
import type { Card } from "./room/roomview.ts";
import { browserStore } from "./sidebarwidth.ts";
import { commitTeamOpen, readTeamOpen, teamRows } from "./sidebarteam.ts";

/** `roomHome`: the plain room page is already on screen. `onNavigate` closes the phone drawer. */
/** `unfolded`: the More sheet was opened for this list, so it starts open whatever the sidebar's fold says. */
export function SidebarTeam({ session, cards, now, roomHome, onNavigate, unfolded }: { session: string; cards: readonly Card[]; now: number; roomHome: boolean; onNavigate: () => void; unfolded?: boolean }) {
  const [open, setOpen] = useState(() => unfolded === true || readTeamOpen(browserStore()));
  const rows = teamRows(cards, now);
  const toggle = () => { commitTeamOpen(browserStore(), !open); setOpen(!open); };
  const go = (paneId: string) => {
    goToAgent(session, paneId, roomHome);
    onNavigate();
  };
  return (
    <section class="side-team" aria-label="My team">
      <div class="side-sec">
        <span>My team</span>
        <span class="side-grow" />
        <button type="button" class="side-sec-btn" data-testid="side-team-toggle" aria-expanded={open} aria-controls="side-team-list" aria-label={open ? "Collapse my team" : "Expand my team"} onClick={toggle}><Icon name={open ? "chevron-down" : "chevron-right"} /></button>
      </div>
      <div id="side-team-list" hidden={!open}>
        {rows.map((r) => {
          const role = roleLine(r.label, r.role); // the friendly name; nothing when it only repeats the person's
          return (
          <button type="button" class="side-tm" data-testid={r.testid} key={r.paneId} aria-label={r.name} onClick={() => go(r.paneId)}>
            <Avatar card={r.card} size={28} badge={r.badge} />
            <span class="side-tm-nm"><b dir="auto">{r.label}</b>{role !== undefined && <span class="side-tm-role" dir="auto">{role}</span>}</span>
            <span class="side-tm-st">{r.word}</span>
          </button>
          );
        })}
      </div>
    </section>
  );
}
