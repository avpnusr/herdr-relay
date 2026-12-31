// One assignment of a mission [lc98-f2a]: screenshot 02's row, which expands in place. Agent text is rendered as text only.
import "./work.css";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button } from "../ui/Button.tsx";
import { ACTION_LABELS, REASON_TEXT, STATE_TAGS, answeredText, confirmText, costText, ownersOf, rowActions, showsMeta, type ConfirmAction, type RowAction } from "./missionlogic.ts";
import { BriefVersions } from "./Brief.tsx";
import { FaceImg, FromChip, OwnerCell, StatusTag } from "./parts.tsx";
import { ReviewRequest } from "./ReviewRequest.tsx";
import type { AssignmentView, DecisionView, PartView } from "./types.ts";
import { useRowDetail } from "./useRowDetail.ts";
import { retryReads } from "./workclient.ts";
import { readText } from "./workmap.ts";

export interface RowCallbacks {
  /** Set = the rows offer what needs the server: earlier briefs and "Request review" [lc98-f9]. */
  session?: string;
  onAction(action: RowAction, assignment: string): void;
  onAnswer(ask: string, option: string): void;
  onMessageLead(ask?: string): void;
  onUsage?(id: string): void;
  /** Takes an assignment out of this mission; absent = not offered. */
  onUnlink?(assignment: string): void;
}

const CONFIRMED: readonly RowAction[] = ["cancel", "stop", "close", "done"];

function Actions({ title, part, openParts, busy, onAction, onUnlink }: { title: string; part: PartView; openParts?: number | undefined; busy: boolean } & Pick<RowCallbacks, "onAction" | "onUnlink">) {
  const [ask, setAsk] = useState<ConfirmAction>();
  const box = useRef<HTMLDivElement>(null);
  const asked = useRef<ConfirmAction | undefined>(undefined); // to give the focus back to the button that asked
  const offered = rowActions(part, openParts);
  const confirm = ask !== undefined && offered.includes(ask) ? ask : undefined; // the state moved on: the question is gone
  useLayoutEffect(() => {
    if (confirm !== undefined) box.current?.querySelector<HTMLElement>('[data-testid="mission-keep"]')?.focus();
    else if (asked.current !== undefined) box.current?.querySelector<HTMLElement>(`[data-testid="mission-act-${asked.current}"]`)?.focus();
    asked.current = confirm;
  }, [confirm]);
  if (offered.length === 0 && onUnlink === undefined) return null;
  return (
    <div class="w-acts" ref={box}>
      {confirm === undefined ? (
        <>
          {offered.map((a) => (
            <Button key={a} size="sm" disabled={busy} data-testid={`mission-act-${a}`} onClick={() => (CONFIRMED.includes(a) ? setAsk(a as ConfirmAction) : onAction(a, part.id))}>{ACTION_LABELS[a]}</Button>
          ))}
          {onUnlink !== undefined && <Button size="sm" variant="ghost" disabled={busy} data-testid="mission-unlink" onClick={() => onUnlink(part.id)}>Remove from mission</Button>}
        </>
      ) : (
        <div class="w-ask" role="group" aria-label="Confirm" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setAsk(undefined); } }}>
          <p dir="auto">{confirmText(confirm, title, part, openParts, part.review)}</p>
          <div class="w-acts">
            <Button size="sm" data-testid="mission-keep" onClick={() => setAsk(undefined)}>Keep it</Button>
            <Button size="sm" variant="primary" data-testid="mission-confirm" disabled={busy} onClick={() => { setAsk(undefined); onAction(confirm, part.id); }}>{ACTION_LABELS[confirm]}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ComponentChildren }) {
  return <section class="w-sec"><h4 class="w-cap">{title}</h4>{children}</section>;
}
const Lines = ({ items }: { items: readonly string[] }) => <ul class="w-lines">{items.map((t, i) => <li key={i} dir="auto">{t}</li>)}</ul>;
const Links = ({ items }: { items: readonly { label: string; href: string }[] }) => (
  <ul class="w-links">{items.map((l, i) => <li key={i}><a href={l.href} dir="auto">{l.label}</a></li>)}</ul>
);

/** Questions to the owner: the answered ones say so, the others take an answer. */
export function Decisions({ items, busy, onAnswer, onMessageLead }: { items: readonly DecisionView[]; busy: boolean } & Pick<RowCallbacks, "onAnswer" | "onMessageLead">) {
  return (
    <>
      {items.map((d) => (
        <div key={d.id} class={d.answered === undefined ? "w-decision w-pending" : "w-decision"} data-testid="mission-decision">
          <p dir="auto">{d.text} <small>{d.when}</small></p>
          {d.answered !== undefined ? <p class="w-note" dir="auto">{answeredText(d.answered)}</p> : (
            <div class="w-acts">
              {d.options.map((o, i) => <Button key={`${i}:${o}`} size="sm" disabled={busy} data-testid="mission-answer" onClick={() => onAnswer(d.id, o)}><span dir="auto">{o}</span></Button>)}
              <Button size="sm" variant="ghost" data-testid="mission-answer-own" onClick={() => onMessageLead(d.id)}>Answer in your own words</Button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

export interface AssignmentRowProps extends RowCallbacks {
  row: AssignmentView;
  open: boolean;
  onToggle(): void;
  busy?: boolean;
  /** Its name on the queue page and in the drawer [lc98-f6]; "mission-row" otherwise. */
  testid?: string;
  cls?: string | undefined;
  /** More lines under the head: what the queue knows beside the record. */
  extra?: ComponentChildren;
  /** Goes to the agent; absent = it is not running. */
  onOpen?(): void;
  /** The records, shown in the row instead of the link to them: the row the address names [lc98-f8 R99]. */
  history?: ComponentChildren;
}

export function AssignmentRow({ row, open, onToggle, busy = false, testid = "mission-row", cls, extra, onOpen, history, session, onAction, onAnswer, onMessageLead, onUsage, onUnlink }: AssignmentRowProps) {
  const [usage, setUsage] = useState(false);
  const { member, more } = ownersOf(row);
  const tag = STATE_TAGS[row.state];
  const group = row.parts.length > 1;
  const panel = `w-row-${row.id}`;
  const sub = [showsMeta(row) ? row.meta : undefined, row.reason === undefined ? undefined : `Waiting: ${REASON_TEXT[row.reason]}`].filter(Boolean);
  const read = useRowDetail(session, row, open);
  const said = session === undefined ? row : read; // without the server there is only what the row itself says
  const unreviewed = row.notReviewed === true || row.parts.some((p) => p.notReviewed === true);
  useEffect(() => { if (open && usage) onUsage?.(row.id); }, [open, usage]);
  return (
    <li class={cls === undefined ? "w-row" : `w-row ${cls}`} data-testid={testid} data-id={row.id}>
      <button type="button" class="w-row-head" aria-expanded={open ? "true" : "false"} aria-controls={panel} onClick={onToggle}>
        <span class="w-row-title"><b dir="auto">{row.title}</b>{sub.map((s, i) => <small key={i} dir="auto">{s}</small>)}</span>
        <OwnerCell face={{ file: member.avatar }} name={member.name} more={more} />
        <span class="w-row-tag"><StatusTag tone={tag.tone}>{tag.label}</StatusTag>{unreviewed && <StatusTag tone="attention">Not reviewed</StatusTag>}</span>
      </button>
      {row.ext !== undefined && <div class="w-row-from"><FromChip ext={row.ext} /></div>}
      {extra !== undefined && <div class="w-row-extra">{extra}</div>}
      {open && (
        <div class="w-row-panel" id={panel}>
          {read.pending && <p class="w-note" role="status">Reading the assignment…</p>}
          {session !== undefined && read.error !== undefined && <p class="w-note" role="status" data-testid="assignment-unread">{readText(read.error)} <Button size="sm" onClick={() => retryReads(session)}>Try again</Button></p>}
          {read.notice !== undefined && <p class="w-note" dir="auto">{read.notice}</p>}
          {said.text !== undefined && <Section title="Objective"><p class="w-text" dir="auto">{said.text}</p></Section>}
          {said.expect !== undefined && <Section title="Expected outcome"><p class="w-text" dir="auto">{said.expect}</p></Section>}
          {said.extra !== undefined && <Section title="Instructions"><p class="w-text" dir="auto">{said.extra}</p></Section>}
          {!group && read.briefed[0] === true && session !== undefined && <BriefVersions session={session} id={row.parts[0]!.id} />}
          {row.decisions.length > 0 && <Section title="Decisions"><Decisions items={row.decisions} busy={busy} onAnswer={onAnswer} onMessageLead={onMessageLead} /></Section>}
          {(group || row.parts[0]!.responsibility !== undefined) && (
            <Section title="Responsibilities">
              <ul class="w-parts">
                {row.parts.map((p, i) => (
                  <li key={p.id}>
                    <div class="w-part">
                      <FaceImg face={{ file: p.member.avatar }} size="sm" />
                      <span><b dir="auto">{p.member.name}</b>{p.responsibility !== undefined && <small dir="auto">{p.responsibility}</small>}{p.reason !== undefined && <small>Waiting: {REASON_TEXT[p.reason]}</small>}</span>
                      <StatusTag tone={STATE_TAGS[p.state].tone}>{STATE_TAGS[p.state].label}</StatusTag>
                    </div>
                    {group && read.briefed[i] === true && session !== undefined && <BriefVersions session={session} id={p.id} name={p.member.name} />}
                    {group && session !== undefined && <ReviewRequest session={session} id={p.id} author={p.member.name} needed={p.notReviewed === true} />}
                    {group && <Actions title={row.title} part={p} openParts={/^w[0-9a-f]{8}$/.test(p.task) ? row.openParts : undefined} busy={busy} onAction={onAction} {...(onUnlink !== undefined ? { onUnlink } : {})} />}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {row.buildsOn.length > 0 && <Section title="Builds on"><Lines items={row.buildsOn} /></Section>}
          {row.handoffs.length > 0 && <Section title="Handoffs"><Lines items={row.handoffs} /></Section>}
          {row.reviews.length > 0 && <Section title="Reviews"><Lines items={row.reviews} /></Section>}
          {(said.messages.length > 0 || row.conversations.length > 0) && (
            <Section title="Conversations">
              <ul class="w-lines">{said.messages.map((m, i) => <li key={i} dir="auto"><b>{m.from} to {m.to}</b> <small>{m.when}</small> {m.text}</li>)}</ul>
              <Links items={row.conversations.map((c) => ({ label: `Open ${c.name}'s conversation`, href: c.href }))} />
            </Section>
          )}
          {(row.deliverables.length > 0 || (row.fileCount ?? 0) > 0) && (
            <Section title="Deliverables">
              <Links items={row.deliverables.filter((d) => d.href !== row.reviewHref).map((d) => ({ label: d.title, href: d.href }))} />
              {(row.fileCount ?? 0) > 0 && <p class="w-note">{row.fileCount} {row.fileCount === 1 ? "file" : "files"} handed in</p>}
            </Section>
          )}
          {onUsage !== undefined && (
            <details class="w-more" open={usage} data-testid="mission-usage" onToggle={(e) => setUsage((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>Usage and estimated cost</summary>
              <p class="w-note" role="status">{costText(row.usage)}</p>
            </details>
          )}
          {history ?? (row.historyHref !== undefined && <Links items={[{ label: "Open history", href: row.historyHref }]} />)}
          {row.reviewHref !== undefined && <div class="w-acts"><Button variant="primary" href={row.reviewHref} data-testid="assignment-review">Review result</Button></div>}
          {!group && session !== undefined && <ReviewRequest session={session} id={row.parts[0]!.id} author={member.name} needed={unreviewed} />}
          {onOpen !== undefined && <div class="w-acts"><Button size="sm" data-testid="assignment-open" onClick={onOpen}><span dir="auto">Open {member.name}</span></Button></div>}
          {!group && <Actions title={row.title} part={row.parts[0]!} openParts={row.openParts} busy={busy} onAction={onAction} {...(onUnlink !== undefined ? { onUnlink } : {})} />}
        </div>
      )}
    </li>
  );
}
