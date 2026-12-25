// One compact line per active mission in the Team Room [lc98-f8 R113, design 6.2], also in Focus Mode. Titles are the owner's or agent text: text nodes only.
import { missionsHref } from "../route.ts";
import type { MissionLine } from "./roomwork.ts";

export function RoomMissions({ session, lines }: { session: string; lines: readonly MissionLine[] }) {
  return (
    <section class="r-missions" data-testid="room-missions" aria-label="Active missions">
      <ul>
        {lines.map((m) => (
          <li key={m.id}>
            <a href={m.href} data-testid="room-mission">
              <span class="r-mission-title" dir="auto">{m.title}</span>
              <span class="r-mission-progress">{m.attention ? "Needs attention · " : ""}{m.progress}</span>
            </a>
          </li>
        ))}
      </ul>
      <a class="r-link" data-testid="room-missions-all" href={missionsHref(session)}>All missions</a>
    </section>
  );
}
