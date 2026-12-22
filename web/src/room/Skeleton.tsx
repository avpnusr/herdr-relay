// The room's loading state [lc62 A5a]: grey cards that shimmer (room.css, off under reduced motion) while the session's tree has not arrived.
export function Skeleton() {
  return (
    <div class="r-skel" data-testid="room-skeleton" role="status" aria-busy="true">
      <span class="r-visually-hidden">Loading the team…</span>
      <div class="r-skel-card r-skel-hero" aria-hidden="true" />
      {[0, 1, 2].map((i) => <div key={i} class="r-skel-card" aria-hidden="true" />)}
    </div>
  );
}
