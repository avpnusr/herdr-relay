// [lc74 T3] The drawer's Overview tab, from props only: a section without data is not drawn. Everything from herdr or an agent is a text node. It has no scroller of its own.
import { Ago } from "../Ago.tsx";
import { useState } from "preact/hooks";
import type { MemberView } from "../../../src/shared/membersview.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { ThreadSwitch } from "../../../src/shared/teamfeed.ts";
import { ageLabel } from "../lastmessage.ts";
import { Markdown } from "../Markdown.tsx";
import { clipEnd } from "../md.ts";
import { sameRole } from "./agentevents.ts";
import type { CardMsgLabel } from "./cardlines.ts";
import { cardLine } from "./cardview.ts";
import { nameOf } from "./collabrow.ts";
import { cardOf } from "./collabview.ts";
import { drawerSections, instructionsText } from "./drawer.ts";
import type { Handoff } from "./handoffmodel.ts";
import { handoffSentence } from "./handoffsentence.ts";
import { Icon } from "./Icon.tsx";
import { switchRows } from "./modelfacts.ts";
import { personaIn, roleIn } from "../members.ts";
import { avatarUrl } from "./personas.ts";
import { ProgressBlock } from "./ProgressBlock.tsx";
import { progressOf, progressView } from "./progressview.ts";
import { roleLabel } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";
import type { CardTask } from "./taskview.ts";
import { drawerRows } from "../work/queuework.ts";
import type { useRecords } from "../work/useRecords.tsx";

const COLLAB_MAX = 5;
const DONE_MAX = 3;

export interface OverviewTabProps {
  card: Card; session: string; now: number; leadName: string; cards: readonly Card[]; handoffs: readonly Handoff[];
  /** THIS session's queue answer only */
  queue: QueueAnswer | undefined;
  task?: CardTask; msgs?: { from?: CardMsgLabel; to?: CardMsgLabel };
  /** the full text of the questions this agent waits on */
  asks?: readonly string[];
  /** the recorded model switches, oldest first; `switchesPartial`: older history was not read */
  switches?: readonly ThreadSwitch[];
  switchesPartial?: true;
  terminalHref: string;
  detailsOpen?: boolean;
  /** [lc94-p16] what the server knows about this member's role instructions; absent = nothing is shown */
  instructions?: MemberView["instructions"];
  /** switches the drawer to Conversation, where the latest messages are read; omitted = no link */
  onConversation?: () => void;
  /** [lc98-f6, G1] this agent's assignment rows from the records; its `rows` undefined = `work.*` has not answered and the queue's lists show alone */
  records?: Pick<ReturnType<typeof useRecords>, "rows" | "draw" | "said">;
}

export function OverviewTab({ card, session, now, leadName, cards, handoffs, queue, task, msgs, asks, switches, switchesPartial, terminalHref, detailsOpen = false, onConversation, instructions, records }: OverviewTabProps) {
  const v = drawerSections(card, queue, now, task);
  const line = cardLine(card, now, { leadName, brief: task?.src !== undefined, asks: card.state === "input" });
  const assigns = (queue?.state === "ok" ? queue.assignments : undefined) ?? [];
  const mine = assigns.filter((a) => sameRole(a.worker, card.role));
  // a recorded assignment wins; else the lead's message title or the running queue task (drawer.ts)
  const kind = card.cs.line;
  const current = line.title !== undefined && (kind === "current" || kind === "next" || kind === "needs")
    ? { head: line.label, title: line.title, sub: line.sub, src: undefined, at: card.cs.task?.since }
    : v.none ? undefined : { head: v.hasTitle ? "Current task" : "Current assignment", title: v.assignment, sub: undefined, src: v.assignmentSrc, at: undefined };
  const progress = progressView(progressOf(assigns, card.role, card.cs.task?.task), now, card.state === "working");
  const name = (role: string): string => nameOf(cardOf(cards, role), role, card.session);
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
  else if (wait !== undefined && deps.length === 0) deps.push(`Waiting for ${roleLabel(roleIn(card.session, wait.role))}${wait.text !== undefined ? `: ${wait.text}` : ""}`);
  const finished = mine.filter((a) => a.state === "done").sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  // a recorded assignment is shown as its row; the queue's own entry only where the records have none
  const recorded = new Set(records?.rows?.flatMap((r) => r.parts.filter((p) => p.member.name === card.label).map((p) => p.task)));
  const queueDone = (r: { parts: readonly { task: string; member: { name: string } }[] }) => finished.find((x) => r.parts.some((p) => p.task === x.task && p.member.name === card.label));
  const rows = drawerRows(records?.rows ?? [], (r) => queueDone(r)?.doneAt, DONE_MAX);
  const queued = v.queued.filter((q) => !recorded.has(q.task));
  const done = finished.filter((a) => !recorded.has(a.task)).slice(0, DONE_MAX - rows.done.length);
  /** What a finished assignment of the queue says: its summary, verdict, age and report. */
  const facts = (a: (typeof finished)[number]) => {
    const age = a.doneAt === undefined ? undefined : ageLabel(a.doneAt, now);
    const verdict = a.verdict === "approved" ? "Review approved" : a.verdict === "changes" ? "Changes requested" : undefined;
    const forWho = a.worker === "lead" && a.from === "lead" ? undefined : `Result for ${name(a.from)}`;
    return (
      <>
        {a.doneSummary !== undefined && <span dir="auto">{a.doneSummary}</span>}
        <small>{[verdict, forWho].filter((s) => s !== undefined).join(" · ")}{age !== undefined && <>{(verdict ?? forWho) !== undefined && " · "}<Ago at={a.doneAt} text={age} /></>}</small>
        {a.report !== undefined && <small dir="auto">{`Report: ${a.report}`}</small>}
      </>
    );
  };
  return (
    <div class="r-ov">
      <p class="r-ov-status">{v.statusLine}</p>
      {line.pause !== undefined && <p class="r-ov-status">{line.pause}</p>}
      {line.note !== undefined && <p class="r-ov-status r-dim">{line.note}</p>}
      {asks !== undefined && asks.length > 0 && (
        <section>
          <h3>Needs your answer</h3>
          {asks.map((q, i) => <p key={i} class="r-ov-ask" dir="auto">{q}</p>)}
        </section>
      )}
      {current !== undefined && (
        <section>
          <h3>{current.head}</h3>
          <div class="r-task">
            <strong dir="auto">{current.title}</strong>
            {current.sub !== undefined && <small class="r-task-src" dir="auto">{current.sub}</small>}
            {current.at !== undefined && <small class="r-task-src" data-testid="drawer-task-at">{`Assigned ${new Date(current.at).toLocaleString()}`}</small>}
            {current.src !== undefined && <small class="r-task-src" data-testid="drawer-task-src">{current.src}</small>}
            {line.more !== undefined && <small class="r-task-src">{line.more}</small>}
            {progress !== undefined && <ProgressBlock progress={progress} leadName={leadName} testId="drawer-progress" />}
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
                <img class="r-av" src={avatarUrl(cardOf(cards, other)?.persona ?? personaIn(card.session, other))} alt="" width={32} height={32} draggable={false} />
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
      {records?.said}
      {(rows.open.length > 0 || queued.length > 0 || v.queuedMore > 0) && (
        <section>
          <h3>{records?.rows === undefined ? "Queued work" : "Assignments"}</h3>
          {rows.open.length > 0 && <ul class="r-ov-list">{rows.open.map((r) => records!.draw(r))}</ul>}
          {(queued.length > 0 || v.queuedMore > 0) && (
            <ul class="r-dq">
              {queued.map((q, i) => <li key={i}><span dir="auto">{q.task}</span><small>{q.state}</small></li>)}
              {v.queuedMore > 0 && <li class="r-dim">{`and ${v.queuedMore} more`}</li>}
            </ul>
          )}
        </section>
      )}
      {(rows.done.length > 0 || done.length > 0) && (
        <section>
          <h3>Recent accomplishments</h3>
          <ul class="r-ov-list">
            {rows.done.map((r) => {
              const a = queueDone(r);
              return records!.draw(r, { cls: "r-ov-done", ...(a !== undefined ? { extra: facts(a) } : {}) });
            })}
            {done.map((a) => (
              <li key={`${a.task}:${a.at}`} class="r-ov-done">
                <strong dir="auto">{a.title}</strong>
                {facts(a)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {rows.cancelled.length > 0 && (
        <section>
          <h3>Cancelled</h3>
          <ul class="r-ov-list">{rows.cancelled.map((r) => records!.draw(r))}</ul>
        </section>
      )}
      {(switches !== undefined || switchesPartial === true) && (
        <section data-testid="drawer-switches">
          <h3>Model switches</h3>
          {switches !== undefined && (
            <ul class="r-ov-list">
              {switchRows(switches, now).map((s, i) => <li key={i} class="r-ov-done"><span dir="auto">{s.text}</span><small>{[s.when, s.direction].filter((x) => x !== undefined && x !== "").join(" · ")}</small></li>)}
            </ul>
          )}
          {switchesPartial === true && <p class="r-ov-status r-dim">Older history not read</p>}
        </section>
      )}
      {instructions !== undefined && (
        <section class="r-ov-own" data-testid="drawer-instructions">
          <p class="r-ov-status">{instructionsText(instructions)}</p>
          {instructions === "in_use" && <p class="r-ov-status r-dim">"In use" means they are in the prompt, not that the model follows them.</p>}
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
