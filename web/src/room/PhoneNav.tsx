// The bottom bar of a phone [lc62 B2, lc63 T1a-4, lc67 T6]: Home, Team, Chat, Ideas (links) and More (the sidebar drawer's toggle: the one drawer-toggle of every route but the tab routes; the worker queue's open count is its badge); Team carries what needs the owner (open asks + blocked agents, as the sidebar row). The Shell renders it; CSS shows it only up to the phone breakpoint.
// Without a session, and on Home, it is Home and More. It sits below the drawer scrim (z 18 < 19), so an open drawer is never covered.
import { queueAnswer } from "../queueview.ts";
import { blockedBadge } from "../shellstate.ts";
import { sessions } from "../store.ts";
import { useAskCount } from "../useAskCount.ts";
import { useSignal } from "../useSignal.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import { moreBadge, phoneNavItems, teamBadge, teamLabel, type PhoneNavItem } from "./phonenav.ts";
import { queueOpenCount } from "./roomstate.ts";

const ICON = { home: "home", team: "team", chat: "chat", ideas: "ideas" } as const satisfies Record<PhoneNavItem["id"], IconName>;

export function PhoneNav({ session, current, drawerOpen, onMenu }: { session: string | undefined; current: PhoneNavItem["id"] | undefined; drawerOpen: boolean; onMenu(): void }) {
  const q = useSignal(queueAnswer);
  const asks = useAskCount(session); // the shell's one queue loop
  const row = useSignal(sessions).find((s) => s.name === session);
  const needs = asks + (row === undefined ? 0 : blockedBadge(row));
  const items = phoneNavItems(session, current);
  const badge = session === undefined ? undefined : moreBadge(queueOpenCount(q, session));
  return (
    <nav class="r-pnav" data-testid="room-phone-nav" aria-label="Main">
      {items.map((i) => {
        const count = i.id === "team" ? teamBadge(needs) : undefined;
        return (
          <a key={i.id} class="r-pnav-item" data-testid={`room-pnav-${i.id}`} href={i.href} aria-current={i.current ? "page" : undefined} aria-label={count === undefined ? undefined : teamLabel(count)}>
            <Icon name={ICON[i.id]} /><span>{i.label}</span>{count !== undefined && <span class="r-bdg" data-testid="room-pnav-team-count">{count}</span>}
          </a>
        );
      })}
      <button type="button" class="r-pnav-item" data-testid="drawer-toggle" aria-expanded={drawerOpen} aria-label={badge === undefined ? undefined : `More, ${badge} open in the worker queue`} onClick={onMenu}>
        <Icon name="more" /><span>More</span>{badge !== undefined && <span class="r-bdg" data-testid="room-pnav-more-count">{badge}</span>}
      </button>
    </nav>
  );
}
