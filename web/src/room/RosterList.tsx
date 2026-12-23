// The compact list of the Team roster [lc76]; the Compact view [lc85 d1] is the same markup as small cards (kind "r-mini"). List rows are fixed-height: portrait and name, role, status, last activity, provider, model, Message. Narrow screens drop role, then activity (room-roster.css).
import { Avatar } from "./Avatar.tsx";
import { ModelLine, ProviderLogo } from "./ProviderLogo.tsx";
import { MessageButton, tileText, type TileProps } from "./RosterTile.tsx";

type Kind = "r-row" | "r-mini";

function RosterRow({ card, now, running, facts, activity, ping, onOpen, onMessage, kind }: TileProps & { kind: Kind }) {
  const t = tileText(card, now, activity);
  return (
    <div class={kind}>
      <button type="button" class={`r-card ${kind}-card`} data-testid={`room-card-${card.paneId}`} data-av={card.persona.file} aria-label={t.aria} onClick={() => onOpen?.(card, "conversation")}>
        <span class={`${kind}-av`} data-testid="tile-portrait"><Avatar card={card} size={56} {...(ping !== undefined ? { ping } : {})} /></span>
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

export function RosterList({ rows, kind = "r-row" }: { rows: TileProps[]; kind?: Kind }) {
  return <>{rows.map((p) => <RosterRow key={p.card.paneId} kind={kind} {...p} />)}</>;
}
