// The Work timeline page (#/timeline) [lc54]: one row per pi lane under its group, a bar per stretch of agent work, handoff links and alert marks, on a local-time axis.
// All geometry comes from timelinelayout.ts and goes into SVG attributes (a style attribute would break the CSP); colours are css classes. Every name and model is a text node.
import { PHONE_QUERY } from "./breakpoint.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { timelineRange, timelineSnapshot, timelineState, setTimelineRange, startTimeline } from "./timeline.ts";
import { nowMs } from "./clock.ts";
import { trees } from "./store.ts";
import {
  AXIS_H, barLabel, barRect, buildRows, chartWidth, fmtClock, GROUP_H, groupChoices, legendItems, linkPath, markX, nowX, pxPerMs, ROW_H, ticks, type Row,
} from "./timelinelayout.ts";
import { EVENT_KINDS, feedOf, feedText, fmtWhen, groupText, laneKey, oneLaneRows, sessionCountsText, skippedText, workedCount, type EventKind } from "./timelinefeed.ts";
import { queueAnswer } from "./queueview.ts";
import { Popover } from "./ui/Popover.tsx";
import { cardOf, defaultZoom, fitZoom, groupOptions, linkTouches, noticesOf, openPaneHref, pickGroup, rangeChips, scrollForNow, stepZoom, type Notice } from "./timelineview.ts";
import { useMedia } from "./usemedia.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { TeamChanges } from "./TeamHistory.tsx";
import { Avatar } from "./room/Avatar.tsx";
import { members, personaIn, roleIn } from "./members.ts";
import { roleLine } from "./room/rolelabel.ts";
import type { Card } from "./room/roomview.ts";

const NARROW = PHONE_QUERY; // the drawer breakpoint (chrome.css)
const FALLBACK_VIEWPORT = 800;

/** The session whose team names a lane [lc94]: a plain group is no team. */
const laneSession = (l: { group: string; plain?: boolean } | undefined): string | undefined => (l === undefined || l.plain === true ? undefined : l.group);
function laneCard(role: string, session: string | undefined): Card {
  const persona = personaIn(session, role);
  return { paneId: "", session: "", persona, role, label: persona.name, state: "idle", cs: { variant: "idle", line: "available", bucket: "idle" } };
}

function laneLabel(role: string, session: string | undefined): { card: Card; name: string; role?: string } {
  const card = laneCard(role, session);
  const line = roleLine(card.label, roleIn(session, role));
  return line === undefined ? { card, name: card.label } : { card, name: card.label, role: line };
}

const NOTICE_TEXT: Record<Notice, { id: string; text: string }> = {
  loading: { id: "timeline-loading", text: "Loading…" },
  noanswer: { id: "timeline-noanswer", text: "No answer: the server is busy, or older than this app (restart it)" },
  empty: { id: "timeline-empty", text: "No agent work in this range." },
  partial: { id: "timeline-partial", text: "Incomplete: some files or lines were skipped or a limit was reached." },
  reading: { id: "timeline-reading", text: "Still reading the session files, try again in a moment." },
  marks: { id: "timeline-marks-note", text: "Alert markers cover the last 500 alerts." },
};

export function TimelineView() {
  useSignal(members);
  const snap = useSignal(timelineSnapshot);
  const state = useSignal(timelineState);
  const range = useSignal(timelineRange);
  const treeMap = useSignal(trees);
  const phone = useMedia(NARROW);
  const [now] = useNow(30_000); // the Now marker moves with the clock, not with the polling
  const [zoom, setZoom] = useState(() => defaultZoom(timelineRange.get()));
  const [groupVal, setGroupVal] = useState("all");
  const [agentVal, setAgentVal] = useState("all");
  const [kind, setKind] = useState<EventKind>("all");
  const qa = useSignal(queueAnswer); // read only: the Shell owns the loop, for the session the navigation shows
  const [mode, setMode] = useState<"timeline" | "list">("timeline");
  const [sel, setSel] = useState<{ lane: number; s: number } | undefined>();
  const [vw, setVw] = useState(FALLBACK_VIEWPORT);
  const scroller = useRef<HTMLDivElement>(null);
  const refit = useRef(false);

  useEffect(() => startTimeline(), []); // asks at once, loops while visible, the disposer stops it

  // the width of the chart area: the zoom is "hours per screen"
  useLayoutEffect(() => {
    const el = scroller.current;
    const measure = () => { const w = scroller.current?.clientWidth ?? 0; setVw(w > 0 ? w : FALLBACK_VIEWPORT); };
    measure();
    if (el === null) return;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
    ro?.observe(el);
    addEventListener("resize", measure);
    return () => { ro?.disconnect(); removeEventListener("resize", measure); };
  }, [snap !== undefined, mode]);

  const answer = snap?.answer;
  const ppm = pxPerMs(zoom, vw);
  const choices = answer === undefined ? [] : groupChoices(answer);
  const picked = pickGroup(groupVal, choices, phone);
  const changes = picked !== undefined && picked.plain !== true ? picked.group : qa?.session; // no group picked: the team of the session you came from
  const groupRows: Row[] = answer === undefined ? [] : buildRows(answer, picked?.group, picked?.plain);
  const agents = groupRows.flatMap((r) => { const l = r.kind === "lane" ? answer?.lanes[r.lane] : undefined; return r.kind === "lane" && l !== undefined ? [{ lane: r.lane, key: laneKey(l), group: l.group, plain: l.plain === true, name: laneLabel(l.role, laneSession(l)).name }] : []; });
  const agent = agents.find((a) => a.key === agentVal); // gone with a group or range change: everyone again
  const rows = agent === undefined ? groupRows : oneLaneRows(groupRows, agent.lane);
  const nameOf = (lane: number): string => laneLabel(answer?.lanes[lane]?.role ?? "", laneSession(answer?.lanes[lane])).name;
  const shown = new Set(agent === undefined ? agents.map((a) => a.lane) : [agent.lane]);
  const feed = mode === "list" && answer !== undefined ? feedOf(answer, shown, kind) : undefined;
  const worked = answer === undefined ? 0 : workedCount(answer, shown);
  const skipped = skippedText(answer?.skipped ?? 0);
  const counts = qa === undefined ? undefined : sessionCountsText(qa.session, qa.a, now);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rowOf = new Map<number, Row>();
  for (const r of rows) if (r.kind === "lane") rowOf.set(r.lane, r);
  const last = rows[rows.length - 1];
  const rowsH = last === undefined ? 0 : last.y + (last.kind === "group" ? GROUP_H : ROW_H);
  const width = answer === undefined ? 0 : Math.max(chartWidth(answer.from, answer.to, ppm), 1);
  const height = AXIS_H + rowsH;
  const nowInside = answer !== undefined && now >= answer.from && now <= answer.to;

  const jumpToNow = (): void => {
    if (scroller.current === null || answer === undefined) return;
    scroller.current.scrollLeft = scrollForNow(nowX(nowMs(), answer.from, ppm), vw);
  };
  const rangeKey = snap?.range;
  useEffect(() => { // a new range (or the first picture) opens at "now"
    const z = fitZoom(timelineRange.get(), timelineSnapshot.get()?.answer, nowMs());
    refit.current = z !== zoom;
    setZoom(z);
    setSel(undefined);
  }, [rangeKey]);
  useEffect(() => { jumpToNow(); }, [rangeKey, answer !== undefined, mode]);
  useEffect(() => { // the fitted zoom changes the chart width, so "now" is only reachable after that render
    if (refit.current) { refit.current = false; jumpToNow(); }
  }, [zoom]);

  const selLane = sel === undefined || answer === undefined ? undefined : answer.lanes[sel.lane];
  const selBar = selLane?.bars.find((b) => b.s === sel?.s);
  const card = selLane !== undefined && selBar !== undefined ? cardOf(selBar, selLane) : undefined;
  const paneHref = selLane !== undefined && card !== undefined ? openPaneHref(selLane, treeMap) : undefined;
  const pick = (lane: number, s: number): void => setSel({ lane, s });
  const notices = noticesOf(answer, state);

  return (
    <div class="main-area timeline-view" data-testid="timeline-view" data-zoom={zoom}>
      <div class="tl-head">
        <h2>Activity</h2>
        <div class="tl-ranges" role="group" aria-label="Range">
          {rangeChips.map((c) => (
            <button key={c.range} type="button" data-testid={`timeline-range-${c.range}`} aria-pressed={range === c.range} onClick={() => setTimelineRange(c.range)}>{c.text}</button>
          ))}
        </div>
        <div class="tl-ranges" role="group" aria-label="View">
          {([{ id: "timeline", text: "Timeline" }, { id: "list", text: "List" }] as const).map((m) => (
            <button key={m.id} type="button" data-testid={`timeline-mode-${m.id}`} aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>{m.text}</button>
          ))}
        </div>
        {mode === "timeline" && <div class="tl-zoom" role="group" aria-label="Zoom">
          <button type="button" data-testid="timeline-zoom-out" aria-label="Zoom out" onClick={() => setZoom(stepZoom(zoom, 1))}>−</button>
          <button type="button" data-testid="timeline-zoom-in" aria-label="Zoom in" onClick={() => setZoom(stepZoom(zoom, -1))}>+</button>
          <button type="button" data-testid="timeline-now" onClick={jumpToNow}>Now</button>
        </div>}
        {choices.length > 0 && (
          <label class="tl-group">
            <span class="sr-only">Group</span>
            <select data-testid="timeline-group" value={phone ? String(choices.indexOf(picked ?? choices[0]!)) : picked === undefined ? "all" : String(choices.indexOf(picked))} onChange={(e) => setGroupVal((e.target as HTMLSelectElement).value)}>
              {groupOptions(choices, phone).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
        <label class="tl-group">
          <span class="sr-only">Event type</span>
          <select data-testid="timeline-kind" value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value as EventKind)}>
            {EVENT_KINDS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>
        </label>
        {agents.length > 1 && (
          <label class="tl-group">
            <span class="sr-only">Agent</span>
            <select data-testid="timeline-agent" value={agent?.key ?? "all"} onChange={(e) => setAgentVal((e.target as HTMLSelectElement).value)}>
              <option value="all">All agents</option>
              {agents.map((a) => <option key={a.key} value={a.key}>{choices.length > 1 ? `${a.name} (${groupText(a.group, a.plain)})` : a.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <div class="tl-summary">
        <p data-testid="timeline-summary">{worked > 0 && `${worked} ${worked === 1 ? "agent" : "agents"} with recorded work · `}Times in {zone}</p>
        <Popover class="tl-about" label="How activity is calculated" trigger="How activity is calculated">
          <p data-testid="timeline-help">Times are your browser's local time ({zone}); Today starts at the server's midnight. A bar is a stretch of agent activity: a pause of up to 3 minutes after a finished reply, or up to 30 minutes while a tool or the model is running, stays in the bar.</p>
        </Popover>
      </div>
      {notices.map((n) => <p key={n} class="tl-notice" data-testid={NOTICE_TEXT[n].id} role="status">{NOTICE_TEXT[n].text}</p>)}
      {skipped !== undefined && <p class="tl-notice" data-testid="timeline-skipped">{skipped}</p>}
      {counts !== undefined && <p class="tl-notice" data-testid="timeline-counts">{counts}</p>}
      {feed !== undefined && answer !== undefined && (
        <div data-testid="timeline-feed">
          {feed.total > feed.events.length && <p class="tl-notice" role="status">The newest {feed.events.length} of {feed.total} events.</p>}
          {feed.total === 0 && kind !== "all" && <p class="tl-notice" role="status">No events of this type in this range.</p>}
          <ul class="tl-feed">
            {feed.events.map((e) => {
              const l = answer.lanes[e.lane]!;
              const href = openPaneHref(l, treeMap);
              const label = laneLabel(l.role, laneSession(l));
              return (
                <li key={`${e.kind}:${e.lane}:${e.to ?? ""}:${e.ts}`} class={`tl-event tl-event-${e.kind}`}>
                  <span class="tl-lane-av" aria-hidden="true"><Avatar card={label.card} size={24} /></span>
                  <span class="tl-event-who">{label.name}{choices.length > 1 && <span class="tl-lane-role"> {groupText(l.group, l.plain)}</span>}</span>
                  <span class="tl-event-what">{feedText(e, nameOf)}</span>
                  <span class="tl-event-when">{fmtWhen(e.ts, now)}</span>
                  {href !== undefined && <a class="link" href={href}>Open pane</a>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {mode === "timeline" && answer !== undefined && rows.length > 0 && (
        <div class="tl-body">
          <div class="tl-labels" data-testid="timeline-labels">
            <div class="tl-label-axis" />
            {rows.map((r) => {
              if (r.kind === "group") return <div key={`g${r.y}`} class="tl-label tl-label-group">{groupText(r.group, r.plain)}</div>;
              const l = laneLabel(answer.lanes[r.lane]?.role ?? "", laneSession(answer.lanes[r.lane]));
              return <div key={`l${r.lane}`} class="tl-label tl-label-lane" data-testid="timeline-lane"><span class="tl-lane-av" aria-hidden="true"><Avatar card={l.card} size={24} /></span><span class="tl-lane-name"><span class="tl-lane-person">{l.name}</span>{l.role !== undefined && <> <span class="tl-lane-role">{l.role}</span></>}</span></div>;
            })}
          </div>
          <div class="tl-scroll" ref={scroller} data-testid="timeline-scroll">
            <svg class="tl-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Agent work timeline">
              <g class="tl-axis">
                {ticks(answer.from, answer.to, ppm).map((t) => (
                  <g key={t.x}>
                    <line class={t.major ? "tl-tick tl-tick-major" : "tl-tick"} x1={t.x} x2={t.x} y1={0} y2={height} />
                    <text class="tl-tick-label" x={t.x + 3} y={AXIS_H - 10}>{t.label}</text>
                  </g>
                ))}
              </g>
              <g transform={`translate(0 ${AXIS_H})`}>
                {rows.map((r, i) => <rect key={`b${i}`} class={r.kind === "group" ? "tl-band tl-band-group" : i % 2 === 0 ? "tl-band" : "tl-band tl-band-alt"} x={0} y={r.y} width={width} height={r.kind === "group" ? GROUP_H : ROW_H} />)}
                {(kind === "all" || kind === "handoff") && answer.links.map((l, i) => {
                  const d = linkPath(l, (n) => rowOf.get(n), answer.from, ppm);
                  const hot = sel !== undefined && selBar !== undefined && (linkTouches(l, sel.lane, selBar));
                  return d === undefined ? null : <path key={`k${i}`} class={hot ? "tl-link tl-link-hot" : "tl-link"} d={d} fill="none" data-testid="timeline-link" />;
                })}
                {(kind === "all" || kind === "work") && rows.map((r) => r.kind === "lane" && (answer.lanes[r.lane]?.bars ?? []).map((b) => {
                  const rc = barRect(b, answer.from, ppm, r);
                  const cls = `tl-bar${b.delegated ? " tl-bar-delegated" : ""}${b.cancelled ? " tl-bar-cancelled" : ""}${sel?.lane === r.lane && sel.s === b.s ? " tl-bar-selected" : ""}`;
                  return (
                    <rect
                      key={`${r.lane}:${b.s}`} class={cls} x={rc.x} y={rc.y} width={rc.w} height={rc.h} rx={3}
                      role="button" tabindex={0} aria-label={barLabel(b)} data-testid="timeline-bar" // lowercase: SVG attributes are case-sensitive
                      onClick={() => pick(r.lane, b.s)}
                      onFocus={() => pick(r.lane, b.s)}
                      onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(r.lane, b.s); } }}
                    />
                  );
                }))}
                {rows.map((r) => r.kind === "lane" && (answer.lanes[r.lane]?.marks ?? []).filter((m) => kind === "all" || kind === m.kind).map((m, i) => {
                  const x = markX(m.ts, answer.from, ppm);
                  const y = r.y + ROW_H / 2;
                  return (
                    <path key={`m${r.lane}:${i}`} class={`tl-mark tl-mark-${m.kind}`} d={`M ${x} ${y - 6} L ${x + 6} ${y} L ${x} ${y + 6} L ${x - 6} ${y} Z`} data-testid="timeline-mark">
                      <title>{`${m.kind === "blocked" ? "needs you" : "finished"} ${fmtClock(m.ts)}`}</title>
                    </path>
                  );
                }))}
                {nowInside && <line class="tl-now" data-testid="timeline-now-line" x1={nowX(now, answer.from, ppm)} x2={nowX(now, answer.from, ppm)} y1={-AXIS_H} y2={rowsH} />}
              </g>
            </svg>
          </div>
        </div>
      )}
      {mode === "timeline" && card !== undefined && selLane !== undefined && (
        <section class="tl-card" data-testid="timeline-card" aria-label="Selected bar">
          <h3>{card.title}</h3>
          <p>{card.when} · {card.duration}</p>
          <p>{card.replies} · {card.cost}</p>
          {card.model !== undefined && <p>Model: {card.model}</p>}
          {card.flags.length > 0 && <p>{card.flags.join(", ")}</p>}
          <div class="tl-card-actions">
            {paneHref !== undefined && <a class="link" data-testid="timeline-open-pane" href={paneHref}>Open pane</a>}
            <button type="button" class="link" onClick={() => setSel(undefined)}>Close</button>
          </div>
        </section>
      )}
      {mode === "timeline" && (
        <ul class="tl-legend" data-testid="timeline-legend">
          {legendItems.map((i) => <li key={i.id}><span class={`tl-key tl-key-${i.id}`} aria-hidden="true" />{i.text}</li>)}
        </ul>
      )}
      {mode === "timeline" && answer !== undefined && (
        <ul class="sr-only" data-testid="timeline-sr">
          {answer.lanes.map((l, i) => <li key={i}>{`${l.group}.${l.role}: ${l.bars.length === 0 ? "no work" : l.bars.map(barLabel).join("; ")}`}</li>)}
        </ul>
      )}
      {answer !== undefined && kind === "all" && agent === undefined && changes !== undefined && <TeamChanges session={changes} from={answer.from} now={now} />}
    </div>
  );
}
