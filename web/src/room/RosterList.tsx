// The compact list of the Team roster [lc76]: fixed-height rows: portrait and name, role, status, last activity, provider, model, Message. Narrow screens drop role, then activity (room-roster.css).
import { Avatar } from "./Avatar.tsx";
import { ModelLine, ProviderLogo } from "./ProviderLogo.tsx";
import { MessageButton, tileText, type TileProps } from "./RosterTile.tsx";

function RosterRow({ card, now, running, facts, activity, ping, onOpen, onMessage }: TileProps) {
  const t = tileText(card, now, activity);
  return (
    <div class="r-row">
      <button type="button" class="r-card r-row-card" data-testid={`room-card-${card.paneId}`} data-av={card.persona.file} aria-label={t.aria} onClick={() => onOpen?.(card, "conversation")}>
        <span class="r-row-av" data-testid="tile-portrait"><Avatar card={card} size={56} {...(ping !== undefined ? { ping } : {})} /></span>
        <b class="r-tile-name r-card-name" data-testid="tile-name" dir="auto" title={card.label}>{card.label}</b>
        <span class={`r-tile-role${t.role === undefined ? "" : " r-card-role"}`} data-testid="tile-role" dir="auto">{t.role}</span>
        <span class="r-tile-status" data-testid="tile-status"><span class={`r-chip r-s-${card.state}`}><i aria-hidden="true" />{t.word}</span></span>
        <span class="r-tile-foot" data-testid="tile-footer">{t.footer}</span>
        <ModelLine facts={facts} />
      </button>
      <ProviderLogo facts={facts} agent={card.label} />
      <MessageButton card={card} running={running} {...(onMessage !== undefined ? { onMessage } : {})} />
    </div>
  );
}

export function RosterList({ rows }: { rows: TileProps[] }) {
  return <>{rows.map((p) => <RosterRow key={p.card.paneId} {...p} />)}</>;
}
