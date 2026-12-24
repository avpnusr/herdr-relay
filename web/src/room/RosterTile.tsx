// One agent of the Team roster [lc76 ROSTER CARD]: a fixed-size tile. The card button (portrait, name, role, [model], status, footer: every row one line, always there) opens the drawer;
// the provider logo and Message are its SIBLINGS in the two top corners. No task text, no badge. Everything from herdr or an agent is a text node.
import { Avatar } from "./Avatar.tsx";
import { cardLine, completedLine, tileFooter } from "./cardview.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { Icon } from "./Icon.tsx";
import { ModelLine, ProviderLogo } from "./ProviderLogo.tsx";
import type { ModelFacts } from "./modelfacts.ts";
import { roleLabel, roleLine } from "./rolelabel.ts";
import { chipWord } from "./roomchip.ts";
import { canMessage, statusLabel, type Card } from "./roomview.ts";

export interface TileProps { card: Card; now: number; running: boolean; showModels: boolean; facts: ModelFacts; activity?: { at?: number }; ping?: number; onOpen?: (c: Card, tab?: DrawerTab) => void; onMessage?: (c: Card) => void }

/** The words of a tile or a list row. A pause replaces the footer; its whole sentence goes into the accessible name. */
export function tileText(card: Card, now: number, activity: { at?: number } | undefined) {
  const footer = tileFooter(card.cs, activity, now);
  const pause = cardLine(card, now).pause;
  const done = completedLine(card, now);
  const said = done === undefined ? "" : `, Completed ${done.title}, ${done.age}`;
  return {
    role: roleLine(card.label, card.roleName ?? card.role), word: chipWord(card), footer, done,
    aria: `${card.label}, ${roleLabel(card.roleName ?? card.role)}, ${statusLabel(card, now)}${said}${pause !== undefined ? `. ${pause}` : footer === "" ? "" : `, ${footer}`}. Open details.`,
  };
}

/** "Completed <title> · 2 h ago": the title is cut, never the age. The title is the queue's text: a text node. */
export function CompletedLine({ done }: { done: { title: string; age: string } }) {
  return <span class="r-done" title={done.title}><span class="r-done-t" dir="auto">Completed {done.title}</span><span class="r-done-age"><span class="r-done-sep">&nbsp;·&nbsp;</span>{done.age}</span></span>;
}

export function MessageButton({ card, running, onMessage }: { card: Card; running: boolean; onMessage?: (c: Card) => void }) {
  if (!canMessage(card, running)) return null;
  return <button type="button" class="r-tile-msg" data-testid={`room-card-message-${card.paneId}`} aria-label={`Message ${card.label}`} title={`Message ${card.label}`} onClick={() => onMessage?.(card)}><Icon name="chat" /></button>;
}

export function RosterTile({ card, now, running, showModels, facts, activity, ping, onOpen, onMessage }: TileProps) {
  const t = tileText(card, now, activity);
  return (
    <div class="r-tile">
      <button type="button" class="r-card" data-testid={`room-card-${card.paneId}`} data-av={card.persona.file} aria-label={t.aria} onClick={() => onOpen?.(card, "conversation")}>
        <span class="r-tile-stage" data-testid="tile-portrait"><Avatar card={card} size={88} {...(ping !== undefined ? { ping } : {})} /></span>
        <b class="r-tile-name r-card-name" data-testid="tile-name" dir="auto" title={card.label}>{card.label}</b>
        <span class={`r-tile-role${t.role === undefined ? "" : " r-card-role"}`} data-testid="tile-role" dir="auto">{t.role}</span>
        {showModels && <ModelLine facts={facts} />}
        <span class="r-tile-status" data-testid="tile-status"><span class={`r-chip r-s-${card.state}`}><i aria-hidden="true" />{t.word}</span></span>
        <span class="r-tile-foot" data-testid="tile-footer">{t.done !== undefined && card.cs.paused === undefined ? <CompletedLine done={t.done} /> : t.footer || "\u00a0"}</span>
      </button>
      <ProviderLogo facts={facts} agent={card.label} />
      <MessageButton card={card} running={running} {...(onMessage !== undefined ? { onMessage } : {})} />
    </div>
  );
}
