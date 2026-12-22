// The avatar of a card [lc62 A5b]: an <img> of the closed table in personas.ts; the state class picks the loop (room.css). The name is also shown under it, so two spares stay distinguishable.
// An optional `badge` [lc67 C1-T3] adds a small decorative state glyph at the corner: only then is the img wrapped (no badge = the bare avatar root, so every existing layout rule `.r-card > .r-av` still matches).
// Sizes of the art table (avatarart.ts) render the layered, animated avatar [lc69]; any other size (the sidebar's 28) keeps the still img.
// The layered root also carries the one-shot classes [lc76]: remembered per pane for the life of the page, so a card that moves between the two sections keeps them.
import "./room-avatar.css"; // with the component, so every page that renders it has the rules
import { artOf, layerUrl, layersOf, lookOf, oneShots, tierOf, type ShotMemory } from "./avatarart.ts";
import { avatarUrl } from "./personas.ts";
import type { Card } from "./roomview.ts";

const SHOTS: ShotMemory = new Map();

export function Avatar({ card, size, ping, badge }: { card: Card; size: number; ping?: number; badge?: "work" | "done" | "attn" | "pause" | "err" }) {
  const tier = tierOf(size);
  const art = artOf(card.persona.file);
  const look = lookOf(card.state);
  const task = card.cs?.task?.task;
  const shots = tier === "still" ? "" : oneShots(SHOTS, `${card.session}/${card.paneId}`, { state: card.state, ...(task !== undefined ? { task } : {}), ...(ping !== undefined ? { ping } : {}) }, Date.now());
  // a span root, not a div: the avatar can sit inside a button; the layers are decorative, the root carries the name
  const img = tier === "still" || art === undefined
    ? <img class={`r-av is-${card.state}`} src={avatarUrl(card.persona)} alt={`${card.label}, ${card.role}`} width={size} height={size} draggable={false} />
    : (
      <span class={`r-av r-avl r-avl-${card.persona.file} r-avs-${size} is-${card.state} l-${look} t-${tier}${shots === "" ? "" : ` ${shots}`}`} role="img" aria-label={`${card.label}, ${card.role}`}>
        <span class="r-avl-rig" aria-hidden="true">
          {layersOf(card.persona.file, look).map((l, i) => l.kind === "ind"
            ? <span key={`${look}${i}`} class={l.cls} />
            : <img key={l.name === "head" ? "head" : `${look}${i}`} class={l.cls} src={layerUrl(card.persona.file, l.name)} alt="" draggable={false} loading="lazy" decoding="async" />)}
        </span>
      </span>
    );
  if (badge === undefined) return img;
  return (
    <span class="r-av-wrap">
      {img}
      <span class={`av-badge av-badge-${badge}`} aria-hidden="true" />
    </span>
  );
}
