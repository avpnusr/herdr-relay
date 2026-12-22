// [lc74 T3] The drawer's Overview tab, from props only: a section without data is not drawn. Everything from herdr or an agent is a text node. It has no scroller of its own.
import { useState } from "preact/hooks";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { ageLabel } from "../lastmessage.ts";
import { Markdown } from "../Markdown.tsx";
import { clipEnd } from "../md.ts";
import { sameRole } from "./agentevents.ts";
import type { CardMsgLabel } from "./cardlines.ts";
import { cardLine } from "./cardview.ts";
import { nameOf } from "./collabrow.ts";
import { cardOf } from "./collabview.ts";
import { drawerSections } from "./drawer.ts";
import type { Handoff } from "./handoffmodel.ts";
import { handoffSentence } from "./handoffsentence.ts";
import { Icon } from "./Icon.tsx";
import { avatarUrl, personaFor } from "./personas.ts";
import { roleLabel } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";
import type { CardTask } from "./taskview.ts";

const COLLAB_MAX = 5;
const DONE_MAX = 3;

export interface OverviewTabProps {
  card: Card; session: string; now: number; leadName: string; cards: readonly Card[]; handoffs: readonly Handoff[];
  /** THIS session's queue answer only */
  queue: QueueAnswer | undefined;
  task?: CardTask; msgs?: { from?: CardMsgLabel; to?: CardMsgLabel };
  /** the full text of the questions this agent waits on */
  asks?: readonly string[];
  terminalHref: string;
  detailsOpen?: boolean;
  /** switches the drawer to Conversation, where the latest messages are read; omitted = no link */
  onConversation?: () => void;
}

export function OverviewTab({ card, session, now, leadName, cards, handoffs, queue, task, msgs, asks, terminalHref, detailsOpen = false, onConversation }: OverviewTabProps) {
  const v = drawerSections(card, queue, now, task);
  const line = cardLine(card, now, { leadName, brief: task?.src !== undefined, asks: card.state === "input" });
  const assigns = (queue?.state === "ok" ? queue.assignments : undefined) ?? [];
  const mine = assigns.filter((a) => sameRole(a.worker, card.role));
  // a recorded assignment wins; else the lead's message title or the running queue task (drawer.ts)
  const kind = card.cs.line;
  const current = line.title !== undefined && (kind === "current" || kind === "next" || kind === "needs")
    ? { head: line.label, title: line.title, sub: line.sub, src: undefined }
    : v.none ? undefined : { head: v.hasTitle ? "Current task" : "Current assignment", title: v.assignment, sub: undefined, src: v.assignmentSrc };
  const name = (role: string): string => nameOf(cardOf(cards, role), role);
  // one row per peer, its newest handoff
  const collab: { other: string; h: Handoff }[] = [];
  for (const h of [...handoffs].sort((a, b) => b.at - a.at)) {
    const other = sameRole(h.from, card.role) ? h.to : sameRole(h.to, card.role) ? h.from : undefined;
    if (other !== undefined && !collab.some((c) => sameRole(c.other, other))) collab.push({ other, h });
  }
  const deps = mine.filter((a) => a.state !== "done").flatMap((a) => a.dependsOn)
    .map((id) => assigns.find((a) => a.task === id && a.state !== "done"))
    .flatMap((a) => (a === undefined ? [] : [`Depends on ${a.title}`]));
  const wait = card.cs.waitingFor;
  if (v.waiting !== undefined) deps.unshift(v.waiting);
  else if (wait !== undefined && deps.length === 0) deps.push(`Waiting for ${roleLabel(wait.role)}${wait.text !== undefined ? `: ${wait.text}` : ""}`);
  const done = mine.filter((a) => a.state === "done").sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)).slice(0, DONE_MAX);
  return (
    <div class="r-ov">
      <p class="r-ov-status">{v.statusLine}</p>
      {line.pause !== undefined && <p class="r-ov-status">{line.pause}</p>}
      {line.note !== undefined && <p class="r-ov-status r-dim">{line.note}</p>}
      {asks !== undefined && asks.length > 0 && (
        <section>
          <h3>Waiting for your answer</h3>
          {asks.map((q, i) => <p key={i} class="r-ov-ask" dir="auto">{q}</p>)}
        </section>
      )}
      {current !== undefined && (
        <section>
          <h3>{current.head}</h3>
          <div class="r-task">
            <strong dir="auto">{current.title}</strong>
            {current.sub !== undefined && <small class="r-task-src" dir="auto">{current.sub}</small>}
            {current.src !== undefined && <small class="r-task-src" data-testid="drawer-task-src">{current.src}</small>}
            {line.more !== undefined && <small class="r-task-src">{line.more}</small>}
          </div>
        </section>
      )}
      {(msgs?.from !== undefined || msgs?.to !== undefined) && (
        <section data-testid="drawer-assignment">
          <h3>Latest messages</h3>
          {msgs.from !== undefined && <AssignRow id="r-drawer-from" testId="drawer-from-lead" m={msgs.from} />}
          {msgs.to !== undefined && <AssignRow id="r-drawer-to" testId="drawer-to-lead" m={msgs.to} />}
          {onConversation !== undefined && <button type="button" class="r-link" data-testid="drawer-open-conversation" onClick={onConversation}>Open conversation</button>}
        </section>
      )}
      {collab.length > 0 && (
        <section>
          <h3>Collaborating with</h3>
          <ul class="r-ov-list">
            {collab.slice(0, COLLAB_MAX).map(({ other, h }) => (
              <li key={h.id} class="r-ov-who">
                <img class="r-av" src={avatarUrl(cardOf(cards, other)?.persona ?? personaFor(other))} alt="" width={32} height={32} draggable={false} />
                <span><strong dir="auto">{name(other)}</strong><span dir="auto">{handoffSentence(h, name(h.from), name(h.to))}</span></span>
              </li>
            ))}
            {collab.length > COLLAB_MAX && <li class="r-dim">{`and ${collab.length - COLLAB_MAX} more`}</li>}
          </ul>
        </section>
      )}
      {deps.length > 0 && (
        <section>
          <h3>Dependencies</h3>
          <ul class="r-ov-list">{deps.map((d, i) => <li key={i} dir="auto">{d}</li>)}</ul>
        </section>
      )}
      {v.queued.length > 0 && (
        <section>
          <h3>Queued work</h3>
          <ul class="r-dq">
            {v.queued.map((q, i) => <li key={i}><span dir="auto">{q.task}</span><small>{q.state}</small></li>)}
            {v.queuedMore > 0 && <li class="r-dim">{`and ${v.queuedMore} more`}</li>}
          </ul>
        </section>
      )}
      {done.length > 0 && (
        <section>
          <h3>Recent accomplishments</h3>
          <ul class="r-ov-list">
            {done.map((a) => {
              const age = a.doneAt === undefined ? undefined : ageLabel(a.doneAt, now);
              const verdict = a.verdict === "approved" ? "Review approved" : a.verdict === "changes" ? "Changes requested" : undefined;
              const forWho = a.worker === "lead" && a.from === "lead" ? undefined : `Result for ${name(a.from)}`;
              return (
                <li key={`${a.task}:${a.at}`} class="r-ov-done">
                  <strong dir="auto">{a.title}</strong>
                  {a.doneSummary !== undefined && <span dir="auto">{a.doneSummary}</span>}
                  <small>{[verdict, forWho, age].filter((s) => s !== undefined).join(" · ")}</small>
                  {a.report !== undefined && <small dir="auto">{`Report: ${a.report}`}</small>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <details class="r-dd" open={detailsOpen}>
        <summary>Technical details</summary>
        <dl>
          <dt>Pane</dt><dd>{v.technical.paneId}</dd>
          <dt>Session</dt><dd>{session}</dd>
          {v.technical.model !== undefined && <><dt>Last used model</dt><dd>{v.technical.model}</dd></>}
        </dl>
        <a class="r-btn" data-testid="room-drawer-terminal" href={terminalHref}><Icon name="terminal" />Open live terminal</a>
      </details>
    </div>
  );
}

const FIT_LINES = 4;
const FIT_UNITS = 240;
/** One message between this agent and the lead: the label, the text (clamped to four lines until "Show all"). Text nodes only. */
function AssignRow({ id, testId, m }: { id: string; testId: string; m: CardMsgLabel }) {
  const [expanded, setExpanded] = useState(false);
  const fits = !m.truncated && m.full.split("\n").length <= FIT_LINES && m.full.length <= FIT_UNITS;
  const open = expanded && !fits;
  return (
    <div class="r-dmsg" data-testid={testId}>
      <small class="r-dlbl">{m.label}</small>
      <div class={`r-dmsg-text r-dclamp${open || fits ? " is-open" : ""}`} id={id} dir="auto"><Markdown text={m.truncated ? clipEnd(m.full) : m.full} links={open || fits} /></div>
      {!fits && <button type="button" class="r-link" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>{open ? "Show less" : "Show all"}</button>}
    </div>
  );
}
