// The queue page of one session [lc59]: read-only. Every datum is a task id or a fixed sentence from pageView, rendered as a text node (never markup, never an attribute).
// The loop runs only while the page is mounted; an answer of another session is never shown.
import { useEffect } from "preact/hooks";
import { nowMs } from "./clock.ts";
import { queueAnswer, queueState, startQueue } from "./queueview.ts";
import { pageView } from "./queuepage.ts";
import { useSignal } from "./useSignal.ts";

export function QueuePage({ session }: { session: string }) {
  useEffect(() => startQueue(session), [session]);
  const cur = useSignal(queueAnswer);
  const st = useSignal(queueState);
  const v = pageView(cur?.session === session ? cur.a : undefined, st, nowMs());
  return (
    <div class="main-area queue-page" data-testid="queue-page" data-session={session}>
      <h2>Queue · {session}</h2>
      {v.message !== undefined && <p class="queue-message" data-testid="queue-message" role="status">{v.message}</p>}
      {v.notes.map((n) => <p key={n} class="queue-note">{n}</p>)}
      {v.blocks.map((w) => (
        <section key={w.worker} class="queue-worker" data-testid={`queue-worker-${w.worker}`}>
          <div class="queue-worker-head">
            <h3>{w.worker}</h3>
            {w.held && <span class="queue-held">held</span>}
            <span class="queue-pane">{w.pane}</span>
            {w.status !== undefined && <span class="queue-status">status: {w.status}</span>}
          </div>
          {w.running !== undefined && <p class="queue-running"><span class="queue-task" dir="auto">{w.running.task}</span> <span class="queue-age">{w.running.text}</span></p>}
          {w.warnings.map((t) => <p key={t} class="queue-warning" data-testid={t.startsWith("This worker") ? `queue-relaunched-${w.worker}` : `queue-lost-${w.worker}`}>{t}</p>)}
          {w.running === undefined && w.queued.length === 0 && <p class="queue-empty">Nothing running or queued.</p>}
          {w.queued.length > 0 && (
            <ol class="queue-list">
              {w.queued.map((e) => <li key={e.id}><span class="queue-task" dir="auto">{e.task}</span> <span class="queue-age">{e.text}</span></li>)}
            </ol>
          )}
          {w.more !== undefined && <p class="queue-more">{w.more}</p>}
          {w.done !== undefined && <p class="queue-done">{w.done}</p>}
        </section>
      ))}
    </div>
  );
}
