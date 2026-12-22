// The compact current-task line under the tabs [lc74 T1, T9a]: what the card says, two lines at most (label and who, then the title or the pending question); a tap opens Overview. With nothing to say it is not there.
import { tabHref } from "../route.ts";
import { cardLine } from "./cardview.ts";
import { Icon } from "./Icon.tsx";
import type { Card } from "./roomview.ts";

const QUIET: ReadonlySet<Card["state"]> = new Set(["idle", "done", "unknown"]); // nothing is going on: no strip

export function TaskStrip({ card, session, tabId, leadName, now, ask, collapsed = false, onToggle, onOpen }: { card: Card; session: string; tabId: string; leadName: string; now: number; ask?: string; collapsed?: boolean; onToggle?: () => void; onOpen: () => void }) {
  const blocked = card.state === "blocked";
  if (!blocked && ask === undefined && QUIET.has(card.state)) return null;
  const line = cardLine(card, now, { leadName, asks: ask !== undefined || card.state === "input" });
  const title = ask ?? line.title;
  if (!blocked && title === undefined) return null;
  const hide = collapsed && ask === undefined && !blocked;
  return (
    <div class="r-ds" data-testid="room-drawer-strip">
      {!hide && (
        <button type="button" class="r-ds-open" onClick={onOpen}>
          <small>{line.sub === undefined ? line.label : `${line.label} · ${line.sub}`}</small>
          {title !== undefined && <span dir="auto">{title}</span>}
        </button>
      )}
      {onToggle !== undefined && ask === undefined && !blocked && (
        <button type="button" class="r-link r-ds-toggle" data-testid="room-drawer-strip-toggle" aria-expanded={!hide} onClick={onToggle}>
          {hide ? "Show task" : "Hide task"}
        </button>
      )}
      {blocked && <a class="r-link r-ds-term" href={tabHref(session, tabId, card.paneId)}><Icon name="terminal" />Terminal</a>}
    </div>
  );
}
