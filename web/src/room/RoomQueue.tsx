// The worker queue inside the Team Room [lc62 D4v -> lc76 3c]: the answer as one card per worker (running, waiting, queued, recently finished, held, warnings).
// Read-only; the queue loop is started once by RoomPage. The portrait is the roster's Avatar; titles and summaries come from queuepage.ts as text nodes.
// Above them the work overview [lc85 §4] (workview.ts): every agent's work, whether the queue delivered it or not.
import { Ago } from "../Ago.tsx";
import { nowMs } from "../clock.ts";
import { queueAnswer, queueState } from "../queueview.ts";
import { ago, pageView, type WorkerBlock } from "../queuepage.ts";
import { useEffect, useState } from "preact/hooks";
import { ASSIGN_DONE_SHOWN } from "../../../src/shared/assignview.ts";
import { useNow } from "../useNow.ts";
import { useSignal } from "../useSignal.ts";
import { iso } from "./away.ts";
import { Avatar } from "./Avatar.tsx";
import { goToAgent } from "./openagent.ts";
import { personaIn, roleIn } from "../members.ts";
import { roomAsk, takeRoomAsk } from "./roomrequest.ts";
import { chipWord } from "./roomchip.ts";
import { roleLabel, roleLine } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";
import { missionsOf, reportRows, workGroups, type WorkRow } from "./workview.ts";

function cardOf(w: WorkerBlock, session: string): Card {
  const persona = personaIn(session, w.worker);
  const state: Card["state"] = w.status === "blocked" ? "blocked"
    : w.waiting !== undefined && w.waiting.length > 0 ? "waiting"
    : w.status === "working" || w.status === "done" || w.status === "idle" ? w.status : "unknown";
  return {
    paneId: w.worker, session: "", persona, role: roleLabel(roleIn(session, w.worker)), label: persona.name, state,
    cs: { variant: "idle", line: "available", bucket: "idle" },
  };
}

function Row({ r, card, session, now }: { r: WorkRow & { state?: string }; card: Card; session: string; now: number }) {
  const sub = [r.name !== r.title ? r.name : undefined, r.state, r.note, r.source].filter((s) => s !== undefined).join(" · ");
  return (
    <li class="r-work-row" data-testid={r.id}>
      <Avatar card={card} size={40} />
      <div class="r-work-text">
        {r.pane !== undefined
          ? <button type="button" class="r-work-open" aria-label={`${iso(r.title)}, open ${r.name}`} onClick={() => goToAgent(session, r.pane!, false)}><span class="r-work-title" dir="auto">{r.title}</span></button>
          : <span class="r-work-title" dir="auto">{r.title}</span>}
        {sub !== "" && <span class="r-q-age" dir="auto">{sub}</span>}
        {r.at !== undefined && <span class="r-q-age"><Ago at={r.at} text={`${r.verb} ${ago(now - r.at)}`} /></span>}
      </div>
    </li>
  );
}

export function RoomQueue({ session, cards = [] }: { session: string; cards?: readonly Card[] }) {
  useNow(30_000); // the "5 min ago" texts move
  const cur = useSignal(queueAnswer);
  const st = useSignal(queueState);
  const a = cur?.session === session ? cur.a : undefined;
  const now = nowMs();
  const v = pageView(a, st, now, session);
  const groups = workGroups(a, cards, now);
  const missions = missionsOf(groups);
  const [reportsOf, setReportsOf] = useState<string>(); // the session whose report list is open; another session shows its work
  const asked = useSignal(roomAsk);
  useEffect(() => { if (takeRoomAsk("reports", session)) setReportsOf(session); }, [asked, session]); // the command menu [lc89]
  const onReports = a?.state === "ok" && reportsOf === session;
  const reports = reportRows(a, cards);
  const list = (rows: readonly (WorkRow & { state?: string })[]) => <ul class="r-work-list">{rows.map((r) => <Row key={`${r.id}:${r.at ?? r.pane}`} r={r} card={portrait(r.worker)} session={session} now={now} />)}</ul>;
  const attention = v.blocks.some((w) => w.held || w.warnings.length > 0);
  const portrait = (worker: string): Card => cards.find((c) => c.role.trim().toLowerCase() === worker.trim().toLowerCase())
    ?? cardOf({ worker, held: false, pane: "agent unknown", warnings: [], queued: [] }, session); // an agent that is gone
  return (
    <section class="r-q" data-testid="room-queue" data-session={session} aria-label="Worker queue">
      {v.message !== undefined && <p class="r-use-quiet" data-testid="room-queue-message" role="status">{v.message}</p>}
      {v.notes.map((n) => <p key={n} class="r-q-note">{n}</p>)}
      {a?.state === "ok" && (
        <div class="r-filters" role="group" aria-label="Show">
          <button type="button" class="r-fchip" data-testid="queue-filter-work" aria-pressed={!onReports} onClick={() => setReportsOf(undefined)}>Work</button>
          <button type="button" class="r-fchip" data-testid="queue-filter-reports" aria-pressed={onReports} onClick={() => setReportsOf(session)}>Reports <b>{reports.rows.length}</b></button>
        </div>
      )}
      {onReports && (
        <section class="r-work" data-testid="queue-reports">
          <h2>Reports</h2>
          <p class="r-q-age">{reports.capped ? `Among the newest ${ASSIGN_DONE_SHOWN} finished tasks. ` : ""}{reports.rows.length === 0 ? "No finished task has a recorded report." : "File names only: open them on the server."}</p>
          <ul class="r-work-list">
            {reports.rows.map((r) => (
              <li key={r.id} class="r-work-row" data-testid={r.id}>
                <div class="r-work-text">
                  <span class="r-work-title" dir="auto">{r.title}</span>
                  <span class="r-q-age" dir="auto">{[r.name, r.verdict].filter((s) => s !== undefined).join(" · ")}</span>
                  {r.at !== undefined && <span class="r-q-age"><Ago at={r.at} text={`finished ${ago(now - r.at)}`} /></span>}
                  <code class="r-report-file" dir="auto">{r.file}</code>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!onReports && missions.map((m) => (
        <details key={m.label} class="r-work r-mission" data-testid="work-mission">{/* closed: its rows are also in the groups below */}
          <summary>
            <span class="r-mission-kind">Mission</span> <span class="r-work-title" dir="auto">{m.label}</span>
            <span class="r-q-age">{m.done} recorded {m.done === 1 ? "assignment" : "assignments"} done{m.capped ? ` (of the newest ${ASSIGN_DONE_SHOWN} finished tasks)` : ""}</span>
          </summary>
          {list(m.rows)}
        </details>
      ))}
      {!onReports && groups.map((g) => (
        <section key={g.key} class="r-work" data-testid={`work-group-${g.key}`}>
          <h2>{g.label} <span class="r-q-age">{g.more ?? g.rows.length}</span></h2>
          {list(g.rows)}
        </section>
      ))}
      {!onReports && v.blocks.length > 0 && (
      <details class="r-q-workers" data-testid="room-queue-workers" open={attention || groups.length === 0}>
      <summary>Automatic queue, by worker</summary>
      <div class="r-q-grid">
        {v.blocks.map((w) => {
          const card = portrait(w.worker); // the agent's real state words when it has a card
          const role = roleLine(card.label, card.roleName ?? roleIn(session, w.worker));
          const pane = w.pane === "agent running" ? undefined : w.pane;
          return (
          <article key={w.worker} class="r-q-card" data-testid={`room-queue-worker-${w.worker}`}>
            <div class="r-q-head">
              <Avatar card={card} size={40} />
              <h3>{card.label}{role !== undefined && <> <span class="r-card-role">{role}</span></>}</h3>
              {w.held && <span class="r-chip r-q-held">held</span>}
            </div>
            <p class="r-q-meta">{chipWord(card)}{pane !== undefined && ` · ${pane}`}</p>
            {w.running !== undefined && <p class="r-q-running"><span class="r-q-task" dir="auto">{w.running.task}</span> <span class="r-q-age"><Ago at={w.running.at} text={w.running.text} /></span></p>}
            {w.warnings.map((t) => <p key={t} class="r-q-warn" data-testid={t.startsWith("Waiting:") ? `room-queue-unsent-${w.worker}` : t.startsWith("This worker") ? `room-queue-relaunched-${w.worker}` : `room-queue-lost-${w.worker}`}>{t}</p>)}
            {w.waiting !== undefined && w.waiting.length > 0 && (
              <div data-testid={`room-queue-waiting-${w.worker}`}>
                {w.waiting.map((t) => <p key={t} class="r-q-running r-q-wait" dir="auto">{t}</p>)}
              </div>
            )}
            {w.running === undefined && w.queued.length === 0 && (w.waiting === undefined || w.waiting.length === 0) && <p class="r-q-age">Nothing running or queued.</p>}
            {w.queued.length > 0 && (
              <ol class="r-q-list">
                {w.queued.map((e) => <li key={e.id}><span class="r-q-task" dir="auto">{e.task}</span> <span class="r-q-age"><Ago at={e.at} text={e.text} /></span></li>)}
              </ol>
            )}
            {w.more !== undefined && <p class="r-q-age">{w.more}</p>}
            {w.done !== undefined && <p class="r-q-done">{w.done}</p>}
            {w.recent !== undefined && w.recent.length > 0 && (
              <div data-testid={`room-queue-finished-${w.worker}`}>
                {w.recent.map((r, i) => (
                  <p key={`${r.title}-${i}`} class="r-q-done">
                    <span class="r-q-task" dir="auto">{r.title}</span>
                    {r.summary !== undefined && <> “<span class="r-q-summary" dir="auto">{r.summary}</span>”</>}
                    {r.text !== undefined && <> <span class="r-q-age"><Ago at={r.at} text={r.text} /></span></>}
                  </p>
                ))}
              </div>
            )}
          </article>
          );
        })}
      </div>
      </details>
      )}
    </section>
  );
}
