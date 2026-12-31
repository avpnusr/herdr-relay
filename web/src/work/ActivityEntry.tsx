// One entry of the Activity page [lc98-f4, screenshots 04 and 05]: the headline, and on opening its events and what the assignment record adds.
// Every name and text is agent data: text nodes only.
import { paneOfName } from "../../../src/shared/teamnames.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { personaIn } from "../members.ts";
import { goToAgent } from "../room/openagent.ts";
import { Icon } from "../room/Icon.tsx";
import { trees } from "../store.ts";
import { fmtClock } from "../timelinelayout.ts";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { eventText, type Entry, type EntryCtx } from "./activitylogic.ts";
import { STATE_TAGS } from "./missionlogic.ts";
import { FaceImg, StatusTag, type Face, type StatusTone, FromChip } from "./parts.tsx";
import { useRead } from "./useRead.ts";
import { retryReads } from "./workclient.ts";
import { HistoryList } from "./History.tsx";
import { readText, reviewHref } from "./workmap.ts";
import type { WorkAssignmentView } from "../../../src/shared/workproto.ts";

/** What one session's team and records say about the names and assignments in its entries. */
export interface SessionFacts {
  ctx: EntryCtx;
  faces: ReadonlyMap<string, Face>;
  /** Name -> "lead" or the role key, for current members. */
  keys: ReadonlyMap<string, string>;
  assignments: ReadonlyMap<string, WorkAssignmentView>;
  /** When each question still open was asked; only known for the session the app is on. */
  openAsks?: ReadonlySet<number> | undefined;
}

/** A former member has no recorded avatar: a generated one, always the same for the name. */
export const faceOf = (facts: SessionFacts, name: string): Face => facts.faces.get(name) ?? personaIn(undefined, name);

const LABEL_TEXT = { work: "Work", results: "Results", handoffs: "Handoffs", decisions: "Decisions" } as const;

function tagOf(entry: Entry, facts: SessionFacts): { label: string; tone: StatusTone } | undefined {
  const state = entry.chain === undefined ? undefined : facts.assignments.get(entry.chain)?.state;
  if (state !== undefined) return STATE_TAGS[state];
  const kinds = entry.events.map((e) => e.kind);
  if (kinds.includes("decided")) return { label: "Answered", tone: "done" };
  // orange only while the question is known to be open
  return kinds.includes("asked") ? { label: "Asked", tone: entry.events.some((e) => e.kind === "asked" && facts.openAsks?.has(e.ts) === true) ? "attention" : "neutral" } : undefined;
}

/** What goes to another entry of the list; unset where there is no list to go to. */
type FollowOf = ((chain: string) => (() => void) | undefined) | undefined;

function Records({ entry, facts, followOf }: { entry: Entry; facts: SessionFacts; followOf: FollowOf }) {
  const session = entry.session;
  const read = useRead<"work.assignment">({ t: "work.assignment", session, id: entry.chain! });
  const tree = useSignal(trees).get(session);
  const data = read.data;
  if (data === undefined) {
    return read.phase === "error"
      ? <p class="w-hint" role="status">{readText(read.error!)} <Button onClick={() => retryReads(session)}>Try again</Button></p>
      : <p class="w-hint" role="status">Reading the assignment…</p>;
  }
  const a = data.assignment;
  const next = [...facts.assignments.values()].find((x) => x.root !== a.root && x.buildsOnIds?.includes(a.root) === true);
  const follow = next === undefined ? undefined : followOf?.(next.root);
  const worker = a.parts[0]?.member.name;
  const key = worker === undefined ? undefined : facts.keys.get(worker);
  const pane = key === undefined ? undefined : paneOfName(tree, session, `${session}.${key}`);
  const byKey = new Map([...facts.keys].map(([name, key]) => [key, name])); // records name role keys
  const review = reviewHref(session, a); // one button for it: the same target twice says nothing
  // what the headline does not say already
  const title = entry.head.includes(a.title) ? undefined : a.title;
  const names = a.parts.every((p) => entry.head.includes(p.member.name)) ? undefined : a.parts.map((p) => p.member.name).join(", ");
  const context = [title === undefined ? names : names === undefined ? "" : ` ${names}`, a.meta].filter((x) => x !== undefined).join(" · ");
  return (
    <div class="w-act-records">
      {(title !== undefined || context !== "") && <p class="w-act-context" dir="auto">{title !== undefined && <b>{title}</b>}{context}</p>}
      {a.ext !== undefined && <div class="w-row-from"><FromChip ext={a.ext} /></div>}
      {a.buildsOn.map((title) => <p key={title} dir="auto">Builds on {title}</p>)}
      {a.handoffs.map((t, i) => <p key={i} dir="auto">{t}</p>)}
      {a.reviews.map((t, i) => <p key={`a${i}`} dir="auto">{t}</p>)}
      {data.reviews.map((r, i) => <p key={i} dir="auto">You: {r.verdict === "approved" ? "Approved" : "Changes requested"}{r.note !== undefined && `: ${r.note}`} · version {r.rev}</p>)}
      <div class="w-act-actions">
        {a.deliverables.filter((d) => d.href !== review).map((d, i) => <Button key={i} href={d.href} data-testid="activity-report" aria-label={`View report: ${d.title}`}>{a.deliverables.length === 1 ? "View report" : d.title}</Button>)}
        {follow !== undefined && <Button data-testid="activity-follow" onClick={follow}>Follow handoff</Button>}
        {review !== undefined && <Button variant="primary" href={review} data-testid="activity-review">Review result</Button>}
        {pane !== undefined && <Button data-testid="activity-message" onClick={() => goToAgent(session, pane, false, undefined, true)}>Message {worker}</Button>}
      </div>
      {data.history.length > 0 && (
        <details class="w-more" data-testid="activity-records">
          <summary>Records ({data.history.length}{data.more === true ? "+" : ""})</summary>
          <HistoryList history={data.history} nameOf={(key) => byKey.get(key)} />
        </details>
      )}
    </div>
  );
}

export function ActivityEntry({ entry, facts, open, mission, then, onToggle, followOf }: {
  entry: Entry; facts: SessionFacts; open: boolean; mission?: string | undefined; then?: string | undefined; onToggle(): void; followOf?: FollowOf;
}) {
  const tag = tagOf(entry, facts);
  return (
    <li class="w-act-entry" data-testid="activity-entry" data-chain={entry.chain}>
      <button type="button" class="w-act-head" aria-expanded={open ? "true" : "false"} data-testid="activity-toggle" onClick={onToggle}>
        {entry.who !== undefined && <FaceImg face={faceOf(facts, entry.who)} size="lg" />}
        <span class="w-act-text">
          <span class={`w-act-kicker w-act-${entry.label}`} dir="auto">{entry.who !== undefined && `${entry.who} · `}{LABEL_TEXT[entry.label]}{mission !== undefined && ` · ${mission}`}</span>
          <b dir="auto">{entry.head}</b>
          {entry.second !== undefined && <span class="w-act-second" dir="auto">{entry.second}</span>}
          {then !== undefined && <span class="w-act-second" data-testid="activity-then" dir="auto">{then}</span>}
        </span>
        <span class="w-act-side">
          {tag !== undefined && <StatusTag tone={tag.tone}>{tag.label}</StatusTag>}
          <time dateTime={new Date(entry.ts).toISOString()}>{fmtClock(entry.ts)}</time>
          <Icon name="chevron" />
        </span>
      </button>
      {open && (
        <div class="w-act-body" data-testid="activity-body">
          {entry.events.length > 0 && (
            <ol class="w-act-events">
              {entry.events.map((e, i) => (
                <li key={i}>
                  <time>{fmtClock(e.ts)}</time>
                  {e.actor === "owner" || e.actor === "You" ? <OwnerAvatar size={28} /> : <FaceImg face={faceOf(facts, e.actor)} size="sm" />}
                  <span dir="auto">{eventText(e, facts.ctx, { second: entry.second })}</span>
                </li>
              ))}
            </ol>
          )}
          {entry.chain !== undefined && <Records entry={entry} facts={facts} followOf={followOf} />}
        </div>
      )}
    </li>
  );
}
