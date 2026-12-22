// One agent in Working now [lc62 A5b, lc67 D4]: ONE button that opens the drawer; Message and the provider logo are its siblings (a button may not hold a button). The words come from cardview.ts
// (the truth table), everything from herdr or the agents is a text node. Idle and finished agents are tiles of the roster (RosterTile.tsx) [lc76].
import { Component } from "preact";
import { Avatar } from "./Avatar.tsx";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { chipText, chipWord } from "./roomchip.ts";
import { Icon } from "./Icon.tsx";
import { ModelLine, ProviderLogo } from "./ProviderLogo.tsx";
import type { ModelFacts } from "./modelfacts.ts";
import type { ActivityItem } from "../../../src/shared/teamactivity.ts";
import { cardActivity } from "./activityview.ts";
import { cardLine } from "./cardview.ts";
import type { ProgressView } from "./progressview.ts";
import { sameCardProps } from "./layoutview.ts";
import { roleLabel, roleLine } from "./rolelabel.ts";
import { canMessage, cardTab, statusLabel, type Card } from "./roomview.ts";
import type { CardTask } from "./taskview.ts";

interface Props { card: Card; now: number; running: boolean; leadName: string; showModels: boolean; facts: ModelFacts; isLead: boolean; ping?: number; brief?: CardTask; activity?: ActivityItem; progress?: ProgressView; onOpen?: (c: Card, tab?: DrawerTab) => void; onMessage?: (c: Card) => void }

function RosterCardView({ card, now, running, leadName, showModels, facts, isLead, ping, brief, activity, progress, onOpen, onMessage }: Props) {
  const status = statusLabel(card, now);
  const role = roleLine(card.label, card.role);
  const line = cardLine(card, now, { leadName, brief: brief?.src !== undefined, asks: card.state === "input", isLead });
  const a = cardActivity(activity, now); // undefined = no data: the status line stays the row's text
  const label = card.cs?.line === "needs" && line.title === undefined && card.state !== "input" ? "" : line.label; // the chip already says it [lc76 p1]
  const working = card.state === "working"; // the only status line with news the chip has not: the time
  const task = label !== "" || line.title !== undefined || line.note !== undefined || line.pause !== undefined || progress !== undefined; // nothing recorded = no box [lc76 L3]
  return (
    <div class="r-cell">
    <button
      type="button" class="r-card" data-testid={`room-card-${card.paneId}`} data-av={card.persona.file}
      aria-label={`${card.label}, ${roleLabel(card.role)}, ${status}. Open details.`} aria-describedby={progress !== undefined ? `r-pr-${card.paneId}` : undefined} onClick={(e) => onOpen?.(card, cardTab(e.target))}
    >
      <Avatar card={card} size={112} {...(ping !== undefined ? { ping } : {})} />
      <span class="r-card-id">
        <span class="r-card-nm"><b class="r-card-name" dir="auto" title={card.label}>{card.label}</b>{role !== undefined && <span class="r-card-role" dir="auto">{role}</span>}</span>
        <span class="r-card-tags">
          <span class={`r-chip r-s-${card.state}`}><i aria-hidden="true" />{task ? chipWord(card) : chipText(card)}</span>{/* the box already says on whom [lc76] */}
          {showModels && <ModelLine facts={facts} />}
        </span>
      </span>
      {task && <span class={`r-task is-${line.tone}`} data-testid="card-task">
        {label !== "" && <small class="r-task-lbl">{label}</small>}
        {line.title !== undefined && <strong dir="auto" data-testid="card-task-title">{line.title}</strong>}
        {line.sub !== undefined && <small class="r-task-src" data-testid="card-task-src" dir="auto">{line.sub}</small>}
        {line.more !== undefined && <small class="r-task-more">{line.more}</small>}
        {line.note !== undefined && <small class="r-task-note" data-testid="card-task-note" dir="auto">{line.note}</small>}
        {line.pause !== undefined && <span class="r-pause" data-testid="card-pause" dir="auto">{line.pause}</span>}
        {progress !== undefined && (
          <span class={`r-progress${progress.old ? " is-old" : ""}`} id={`r-pr-${card.paneId}`} data-testid="card-progress">
            <span class="r-progress-l" dir="auto" title={progress.label}>{progress.label}</span>
            <progress class="r-prog" max={progress.total} value={progress.done} aria-label={`${progress.done} of ${progress.total}`} />
            <small>{`${progress.done} of ${progress.total} · ${progress.reported}`}</small>
          </span>
        )}
      </span>}
      <span class="r-act">{(a !== undefined || working) && <small class="r-act-cap">Recent activity</small>}
        {a === undefined ? working && <span class="r-act-st">{status}</span> : (
          <>
            <span class="r-act-row">
              <span class="r-abars" aria-hidden="true" data-testid="card-activity-bars">{a.bars.map((l, i) => <i key={i} class={`r-abar lv${l}`} />)}</span>
              {a.summary !== undefined && <span class="r-act-sum" dir="auto" data-testid="card-activity-summary">{a.summary}</span>}
            </span>
            {(a.hourLine !== undefined || a.dayLine !== undefined || a.since !== undefined) && (
              <span class="r-act-meta">
                {a.hourLine !== undefined && <small data-testid="card-activity-count">{a.hourLine}</small>}
                {a.dayLine !== undefined && <small data-testid="card-activity-day">{a.dayLine}</small>}
                {a.since !== undefined && <small data-testid="card-activity-since">{a.since}</small>}
              </span>
            )}
            {working && <small class="r-act-st">{status}</small>}
          </>
        )}
      </span>
    </button>
    <ProviderLogo facts={facts} agent={card.label} />
    {canMessage(card, running) && (
      <button type="button" class="r-card-msg" data-testid={`room-card-message-${card.paneId}`} aria-label={`Message ${card.label}`} title={`Message ${card.label}`} onClick={() => onMessage?.(card)}><Icon name="chat" /></button>
    )}
    </div>
  );
}

const sameRoster = (a: Props, b: Props): boolean =>
  sameCardProps({ ...a, compact: false }, { ...b, compact: false }) && a.showModels === b.showModels && a.isLead === b.isLead && a.ping === b.ping && JSON.stringify(a.facts) === JSON.stringify(b.facts) && JSON.stringify(a.progress) === JSON.stringify(b.progress);

/** The memo of the card [lc67 D7]: preact core has no memo() (the compat layer would patch input handling app-wide), so a class skips the render when sameCardProps says the content, the clock and the flags did not change. */
export class RosterCard extends Component<Props> {
  override shouldComponentUpdate(next: Props): boolean { return !sameRoster(this.props, next); }
  override render(p: Props) { return <RosterCardView {...p} />; }
}
