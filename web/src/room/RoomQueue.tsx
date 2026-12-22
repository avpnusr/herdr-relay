// The worker queue inside the Team Room [lc62 D4v -> lc76 3c]: the answer as one card per worker (running, waiting, queued, recently finished, held, warnings).
// Read-only; the queue loop is started once by RoomPage. The portrait is the roster's Avatar; titles and summaries come from queuepage.ts as text nodes.
import { nowMs } from "../clock.ts";
import { queueAnswer, queueState } from "../queueview.ts";
import { pageView, type WorkerBlock } from "../queuepage.ts";
import { useNow } from "../useNow.ts";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { personaFor } from "./personas.ts";
import { chipWord } from "./roomchip.ts";
import { roleLabel, roleLine } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";

function cardOf(w: WorkerBlock): Card {
  const persona = personaFor(w.worker);
  const state: Card["state"] = w.status === "blocked" ? "blocked"
    : w.waiting !== undefined && w.waiting.length > 0 ? "waiting"
    : w.status === "working" || w.status === "done" || w.status === "idle" ? w.status : "unknown";
  return {
    paneId: w.worker, session: "", persona, role: roleLabel(w.worker), label: persona.name, state,
    cs: { variant: "idle", line: "available", bucket: "idle" },
  };
}

export function RoomQueue({ session }: { session: string }) {
  useNow(30_000); // the "5 min ago" texts move
  const cur = useSignal(queueAnswer);
  const st = useSignal(queueState);
  const v = pageView(cur?.session === session ? cur.a : undefined, st, nowMs());
  return (
    <section class="r-q" data-testid="room-queue" data-session={session} aria-label="Worker queue">
      {v.message !== undefined && <p class="r-use-quiet" data-testid="room-queue-message" role="status">{v.message}</p>}
      {v.notes.map((n) => <p key={n} class="r-q-note">{n}</p>)}
      <div class="r-q-grid">
        {v.blocks.map((w) => {
          const card = cardOf(w);
          const role = roleLine(card.label, w.worker);
          const pane = w.pane === "agent running" ? undefined : w.pane;
          return (
          <article key={w.worker} class="r-q-card" data-testid={`room-queue-worker-${w.worker}`}>
            <div class="r-q-head">
              <Avatar card={card} size={40} />
              <h3>{card.label}{role !== undefined && <> <span class="r-card-role">{role}</span></>}</h3>
              {w.held && <span class="r-chip r-q-held">held</span>}
            </div>
            <p class="r-q-meta">{chipWord(card)}{pane !== undefined && ` · ${pane}`}</p>
            {w.running !== undefined && <p class="r-q-running"><span class="r-q-task" dir="auto">{w.running.task}</span> <span class="r-q-age">{w.running.text}</span></p>}
            {w.warnings.map((t) => <p key={t} class="r-q-warn" data-testid={t.startsWith("This worker") ? `room-queue-relaunched-${w.worker}` : `room-queue-lost-${w.worker}`}>{t}</p>)}
            {w.waiting !== undefined && w.waiting.length > 0 && (
              <div data-testid={`room-queue-waiting-${w.worker}`}>
                {w.waiting.map((t) => <p key={t} class="r-q-running r-q-wait" dir="auto">{t}</p>)}
              </div>
            )}
            {w.running === undefined && w.queued.length === 0 && (w.waiting === undefined || w.waiting.length === 0) && <p class="r-q-age">Nothing running or queued.</p>}
            {w.queued.length > 0 && (
              <ol class="r-q-list">
                {w.queued.map((e) => <li key={e.id}><span class="r-q-task" dir="auto">{e.task}</span> <span class="r-q-age">{e.text}</span></li>)}
              </ol>
            )}
            {w.more !== undefined && <p class="r-q-age">{w.more}</p>}
            {w.done !== undefined && <p class="r-q-done">{w.done}</p>}
            {w.recent !== undefined && w.recent.length > 0 && (
              <div data-testid={`room-queue-finished-${w.worker}`}>
                {w.recent.map((r, i) => (
                  <p key={`${r.title}-${i}`} class="r-q-done">
                    <span class="r-q-task" dir="auto">{r.title}</span>
                    {r.summary !== undefined && <> <span class="r-q-summary" dir="auto">{r.summary}</span></>}
                    {r.text !== undefined && <> <span class="r-q-age">{r.text}</span></>}
                  </p>
                ))}
              </div>
            )}
          </article>
          );
        })}
      </div>
    </section>
  );
}
