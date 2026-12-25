// The Timeline view of the Activity page [lc54, lc98-f4]: one row per pi lane under its group, a bar per stretch of agent work, handoff links and alert marks, on a local-time axis.
// All geometry comes from timelinelayout.ts and goes into SVG attributes (a style attribute would break the CSP); colours are css classes. Every name and model is a text node.
import { PHONE_QUERY } from "./breakpoint.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { TimelineBar, TimelineLane, TimelineRange } from "../../src/shared/timeline.ts";
import { timelineSnapshot, timelineState, startTimeline } from "./timeline.ts";
import { nowMs } from "./clock.ts";
import { trees } from "./store.ts";
import {
  AXIS_H, BAR_H, barLabel, barRect, buildRows, loneTeam, chartWidth, fmtClock, GROUP_H, groupChoices, legendItems, linkPath, markX, nowX, pxPerMs, ROW_H, ticks, type Row,
} from "./timelinelayout.ts";
import { EVENT_KINDS, feedOf, feedText, fmtWhen, groupText, laneKey, laneRows, workedCount, type EventKind } from "./timelinefeed.ts";
import { queueAnswer } from "./queueview.ts";
import { cardOf, chartGroup, cutAnswer, defaultZoom, fitEnd, fitLabel, fitZoom, groupOptions, linkTouches, noticesOf, openPaneHref, openScroll, rangeChips, scrollForNow, stepZoom, type Notice } from "./timelineview.ts";
import { useMedia } from "./usemedia.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { TeamChanges } from "./TeamHistory.tsx";
import { Avatar } from "./room/Avatar.tsx";
import { members, personaIn, roleIn } from "./members.ts";
import { roleLine } from "./room/rolelabel.ts";
import type { Card } from "./room/roomview.ts";

const EXTRA_KEYS = [{ id: "selected", text: "selected" }, { id: "link", text: "message" }, { id: "dep", text: "builds on" }] as const;
const NARROW = PHONE_QUERY; // the drawer breakpoint (chrome.css)
const FALLBACK_VIEWPORT = 800;
const END_PAD = 12; // room for what ends now, past the last moment [lc98-f11]
const SELECTED_MIN_PX = 12; // a 3 px bar that is selected would be all outline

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

// what is wrong with the picture; what only qualifies it is said in the page's data notice
const NOTICE_TEXT: Partial<Record<Notice, { id: string; text: string }>> = {
  loading: { id: "timeline-loading", text: "Loading…" },
  noanswer: { id: "timeline-noanswer", text: "No answer: the server is busy, or older than this app (restart it)" },
  empty: { id: "timeline-empty", text: "No agent work in this range." },
};

/** What the journal knows about one bar. `keep`: the page's filters let it through. */
export interface BarInfo { (lane: TimelineLane, bar: TimelineBar): { keep: boolean; label?: string; note?: string; id?: string; chain?: string; session?: string } }
/** "`to` builds on `from`": both assignments by their root ids. */
export interface Dep { from: string; to: string }

export interface TimelineProps {
  range: TimelineRange; onRange(r: TimelineRange): void;
  /** A custom range: the answer is cut to it and no range chip is pressed. */
  custom?: { from: number; to: number } | undefined;
  /** The session the page shows (unset: all of them) and the known sessions, to tell a session's team from another group. */
  session?: string | undefined; sessions: ReadonlySet<string>;
  /** The view's own choices, kept in the address [lc98-f8 R210]. `groupPick`: "all" or "p:<plain group>"; a team is chosen as its session. */
  groupPick?: string | undefined; onGroup(pick: string | undefined, session?: string): void;
  kind: EventKind; onKind(k: EventKind): void; list: boolean; onList(list: boolean): void;
  /** The page's filter rows: the agent select belongs beside its pills, the group and event selects under "More filters". */
  controls(agent: ComponentChildren, more: ComponentChildren): ComponentChildren;
  agent?: string | undefined; onAgent(role: string | undefined): void;
  info: BarInfo; deps: readonly Dep[];
  detail(session: string, assignment: string): ComponentChildren;
}

export function TimelineView({ range, onRange, custom, session, sessions, groupPick, onGroup, kind, onKind, list, onList, controls, agent: wantAgent, onAgent, info, deps, detail }: TimelineProps) {
  useSignal(members);
  const snap = useSignal(timelineSnapshot);
  const state = useSignal(timelineState);
  const treeMap = useSignal(trees);
  const phone = useMedia(NARROW);
  const [now] = useNow(30_000); // the Now marker moves with the clock, not with the polling
  const [zoom, setZoom] = useState(() => defaultZoom(range));
  const [agentVal, setAgentVal] = useState("all");
  const qa = useSignal(queueAnswer); // read only: the Shell owns the loop, for the session the navigation shows
  const mode: "timeline" | "list" = list ? "list" : "timeline";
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

  const cut = snap === undefined || custom === undefined ? undefined : cutAnswer(snap.answer, custom);
  const answer = cut?.answer ?? snap?.answer;
  const ppm = pxPerMs(zoom, vw);
  const choices = answer === undefined ? [] : groupChoices(answer);
  const stored = groupPick?.startsWith("p:") === true ? String(choices.findIndex((c) => c.plain && c.group === groupPick.slice(2))) : groupPick;
  const group = chartGroup(choices, { session, pick: stored, phone, sessions });
  const picked = typeof group === "string" ? undefined : group;
  const groupValue = picked !== undefined ? String(choices.indexOf(picked)) : group === "all" ? "all" : "";
  const changes = picked !== undefined && picked.plain !== true ? picked.group : session ?? qa?.session; // no group picked: the team of the session you came from
  const groupRows: Row[] = answer === undefined || group === "none" ? [] : loneTeam(buildRows(answer, picked?.group, picked?.plain));
  const agents = groupRows.flatMap((r) => { const l = r.kind === "lane" ? answer?.lanes[r.lane] : undefined; return r.kind === "lane" && l !== undefined ? [{ lane: r.lane, key: laneKey(l), group: l.group, plain: l.plain === true, name: laneLabel(l.role, laneSession(l)).name }] : []; });
  const roleOf = (key: string): string => key.slice(key.lastIndexOf("/") + 1);
  const one = agents.find((a) => a.key === agentVal && (wantAgent === undefined || roleOf(a.key) === wantAgent)); // gone with a group or range change: everyone again
  // the page's agent is a role: with all teams shown, that role of every team
  const chosen = one !== undefined ? [one] : wantAgent === undefined ? [] : agents.filter((a) => !a.plain && roleOf(a.key) === wantAgent);
  const agent = chosen.length === 1 ? chosen[0] : undefined;
  const rows = chosen.length === 0 ? groupRows : laneRows(groupRows, new Set(chosen.map((a) => a.lane)));
  const nameOf = (lane: number): string => laneLabel(answer?.lanes[lane]?.role ?? "", laneSession(answer?.lanes[lane])).name;
  const shown = new Set((chosen.length === 0 ? agents : chosen).map((a) => a.lane));
  /** What the chart is fitted to: the lanes it shows. */
  const fitted = () => {
    const a = custom === undefined ? timelineSnapshot.get()?.answer : answer;
    return a === undefined ? undefined : { ...a, lanes: a.lanes.filter((_, i) => shown.has(i)) };
  };
  const feed = mode === "list" && answer !== undefined ? feedOf(answer, shown, kind) : undefined;
  const worked = answer === undefined ? 0 : workedCount(answer, shown);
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
  const viewKey = `${rangeKey ?? ""} ${custom?.from ?? ""} ${custom?.to ?? ""} ${groupValue}`;
  const openAtData = (): void => {
    const data = fitted();
    if (scroller.current === null || answer === undefined || data === undefined) return;
    const at = (ts: number): number => nowX(ts, answer.from, ppm);
    const first = Math.min(...data.lanes.flatMap((l) => l.bars.map((b) => b.s)));
    scroller.current.scrollLeft = Number.isFinite(first) ? openScroll(ticks(answer.from, answer.to, ppm), at(first), at(fitEnd(data, nowMs())) + END_PAD, vw) : 0;
  };
  useEffect(() => { // another range or team (or the first picture) is fitted to its work and opens at the end of it
    const z = fitZoom(range, fitted(), nowMs());
    refit.current = z !== zoom;
    setZoom(z);
    setSel(undefined);
  }, [viewKey]);
  useEffect(() => { openAtData(); }, [viewKey, answer !== undefined, mode]);
  useEffect(() => { // the fitted zoom changes the chart width, so that place is only reachable after this render
    if (refit.current) { refit.current = false; openAtData(); }
  }, [zoom]);

  const selLane = sel === undefined || answer === undefined ? undefined : answer.lanes[sel.lane];
  const selBar = selLane?.bars.find((b) => b.s === sel?.s);
  const card = selLane !== undefined && selBar !== undefined ? cardOf(selBar, selLane) : undefined;
  const paneHref = selLane !== undefined && card !== undefined ? openPaneHref(selLane, treeMap) : undefined;
  const pick = (lane: number, s: number): void => setSel({ lane, s });
  const notices = noticesOf(answer, state).flatMap((n) => (n === "empty" && cut?.older === true ? [] : NOTICE_TEXT[n] ?? []));
  if (cut?.older === true && snap !== undefined) notices.push({ id: "timeline-older", text: `The timeline reaches back to ${fmtWhen(snap.answer.from, now)} only, and this range is older. Highlights goes back as far as the records.` });
  else if (group === "none" && choices.length > 0) notices.push({ id: "timeline-empty", text: "This session has no agent work in this range." });
  const about = selLane !== undefined && selBar !== undefined ? info(selLane, selBar) : undefined;
  // the visible bars, with what the journal knows of each
  const bars = rows.flatMap((r) => {
    const lane = r.kind === "lane" ? answer?.lanes[r.lane] : undefined;
    if (r.kind !== "lane" || lane === undefined || answer === undefined || (kind !== "all" && kind !== "work")) return [];
    return lane.bars.flatMap((b) => { const what = info(lane, b); return what.keep ? [{ lane: r.lane, b, what, rc: barRect(b, answer.from, ppm, r) }] : []; });
  });
  // "builds on": from the last shown period of one assignment to the first of the other
  const builds = deps.flatMap((d) => {
    const a = bars.filter((x) => x.what.chain === d.from).sort((x, y) => y.b.e - x.b.e)[0];
    const b = bars.filter((x) => x.what.chain === d.to).sort((x, y) => x.b.s - y.b.s)[0];
    return a === undefined || b === undefined ? [] : [{ key: `${d.from}-${d.to}`, d: `M ${a.rc.x + a.rc.w} ${a.rc.y + BAR_H / 2} L ${b.rc.x} ${b.rc.y + BAR_H / 2}` }];
  });

  const agentSelect = agents.length > 1 && (
    <label class="w-act-agent">
      <span class="sr-only">Agent</span>
      <select data-testid="timeline-agent" value={agent?.key ?? (chosen.length > 1 ? "role" : "all")} onChange={(e) => {
        const key = (e.target as HTMLSelectElement).value, a = agents.find((x) => x.key === key);
        setAgentVal(key);
        onAgent(a !== undefined && !a.plain ? roleOf(key) : undefined);
      }}>
        <option value="all">All agents</option>
        {chosen.length > 1 && <option value="role">{chosen.length} agents: {wantAgent}</option>}
        {agents.map((a) => <option key={a.key} value={a.key}>{agents.some((x) => x.group !== a.group) ? `${a.name} (${groupText(a.group, a.plain)})` : a.name}</option>)}
      </select>
    </label>
  );
  const moreSelects = (
    <>
      {choices.length > 0 && (
        <label class="w-field">
          Group
          <select data-testid="timeline-group" value={groupValue} onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value, c = choices[Number(v)];
            // one change of the address: a team is its session; "All" and a plain group are named beside it
            if (v === "all") onGroup("all", "all");
            else if (c?.plain === true) onGroup(`p:${c.group}`);
            else if (c !== undefined) onGroup(undefined, c.group);
          }}>
            {group === "none" && <option value="">Choose a group</option>}
            {groupOptions(choices, phone).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      <label class="w-field">
        Event type
        <select data-testid="timeline-kind" value={kind} onChange={(e) => onKind((e.target as HTMLSelectElement).value as EventKind)}>
          {EVENT_KINDS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      </label>
    </>
  );
  const periodEntry = about?.id === undefined ? null : detail(about.session!, about.id);

  return (
    <div class="timeline-view" data-testid="timeline-view" data-zoom={zoom}>
      {controls(agentSelect, moreSelects)}
      <div class="tl-head">
        <div class="tl-ranges" role="group" aria-label="Range">
          {rangeChips.map((c) => (
            <button key={c.range} type="button" data-testid={`timeline-range-${c.range}`} aria-pressed={custom === undefined && range === c.range} onClick={() => onRange(c.range)}>{c.text}</button>
          ))}
        </div>
        <div class="tl-ranges" role="group" aria-label="View">
          {([{ id: "timeline", text: "Chart" }, { id: "list", text: "List" }] as const).map((m) => (
            <button key={m.id} type="button" data-testid={`timeline-mode-${m.id}`} aria-pressed={mode === m.id} onClick={() => onList(m.id === "list")}>{m.text}</button>
          ))}
        </div>
        {mode === "timeline" && <div class="tl-zoom" role="group" aria-label="Zoom">
          <button type="button" data-testid="timeline-zoom-out" aria-label="Zoom out" onClick={() => setZoom(stepZoom(zoom, 1))}>−</button>
          <button type="button" data-testid="timeline-zoom-in" aria-label="Zoom in" onClick={() => setZoom(stepZoom(zoom, -1))}>+</button>
          <button type="button" data-testid="timeline-now" onClick={jumpToNow}>Now</button>
        </div>}
      </div>
      {notices.map((n) => <p key={n.id} class="tl-notice" data-testid={n.id} role="status">{n.text}</p>)}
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
              return <div key={`l${r.lane}`} class="tl-label tl-label-lane" data-testid="timeline-lane"><span class="tl-lane-av" aria-hidden="true"><Avatar card={l.card} size={36} /></span><span class="tl-lane-name"><span class="tl-lane-person">{l.name}</span>{l.role !== undefined && <> <span class="tl-lane-role">{l.role}</span></>}</span></div>;
            })}
          </div>
          <div class="tl-scroll" ref={scroller} data-testid="timeline-scroll">
            <svg class="tl-svg" width={width + END_PAD} height={height} viewBox={`0 0 ${width + END_PAD} ${height}`} role="group" aria-label="Agent work timeline">
              <defs><marker id="tl-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path class="tl-arrow" d="M 0 0 L 8 4 L 0 8 z" /></marker></defs>
              <g class="tl-axis">
                {ticks(answer.from, answer.to, ppm).map((t) => (
                  <g key={t.x}>
                    <line class={t.major ? "tl-tick tl-tick-major" : "tl-tick"} x1={t.x} x2={t.x} y1={0} y2={height} />
                    {t.x + 42 <= width && <text class="tl-tick-label" x={t.x + 3} y={AXIS_H - 10}>{t.label}</text>} {/* not cut at the chart's end */}
                  </g>
                ))}
              </g>
              <g transform={`translate(0 ${AXIS_H})`}>
                {rows.map((r, i) => r.kind === "group"
                  ? <rect key={`b${i}`} class="tl-band-group" x={0} y={r.y} width={width + END_PAD} height={GROUP_H} />
                  : <line key={`b${i}`} class="tl-rule" x1={0} x2={width + END_PAD} y1={r.y + ROW_H - 0.5} y2={r.y + ROW_H - 0.5} />)}
                {(kind === "all" || kind === "handoff") && answer.links.map((l, i) => {
                  const d = linkPath(l, (n) => rowOf.get(n), answer.from, ppm);
                  const hot = sel !== undefined && selBar !== undefined && (linkTouches(l, sel.lane, selBar));
                  return d === undefined ? null : <path key={`k${i}`} class={hot ? "tl-link tl-link-hot" : "tl-link"} d={d} fill="none" marker-end="url(#tl-arrow)" data-testid="timeline-link" />;
                })}
                {builds.map((l) => <path key={l.key} class="tl-dep" d={l.d} fill="none" data-testid="timeline-dep"><title>builds on</title></path>)}
                {bars.map(({ lane, b, what, rc }) => {
                  const on = sel?.lane === lane && sel.s === b.s;
                  const cls = `tl-bar${b.delegated ? " tl-bar-delegated" : ""}${b.cancelled ? " tl-bar-cancelled" : ""}${on ? " tl-bar-selected" : ""}`;
                  return (
                    <g key={`${lane}:${b.s}`}>
                      <rect
                        class={cls} x={rc.x} y={rc.y} width={on ? Math.max(rc.w, SELECTED_MIN_PX) : rc.w} height={rc.h} rx={6}
                        role="button" tabindex={0} aria-label={what.label === undefined ? barLabel(b) : `${what.label}, ${barLabel(b)}`} data-testid="timeline-bar" // lowercase: SVG attributes are case-sensitive
                        onClick={() => pick(lane, b.s)}
                        onFocus={() => pick(lane, b.s)}
                        onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(lane, b.s); } }}
                      />
                      {!on && !b.delegated && !b.cancelled && rc.w > 8 && <rect class="tl-bar-edge" x={rc.x} y={rc.y + 3} width={3} height={rc.h - 6} rx={1.5} />}
                      {what.label !== undefined && fitLabel(what.label, rc.w) !== "" && ( // its own svg: a wide glyph is still cut at the bar's edge
                        <svg x={rc.x} y={rc.y} width={rc.w} height={rc.h} aria-hidden="true" class={on ? "tl-bar-text tl-bar-text-on" : b.delegated || b.cancelled ? "tl-bar-text tl-bar-text-plain" : "tl-bar-text"}><text x={10} y={rc.h / 2} dominant-baseline="central">{fitLabel(what.label, rc.w)}</text></svg>
                      )}
                    </g>
                  );
                })}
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
      {mode === "timeline" && periodEntry}
      {mode === "timeline" && card !== undefined && selLane !== undefined && (
        // open where there is no entry to read instead
        <details key={`${sel!.lane}:${sel!.s}`} class="tl-card" data-testid="timeline-card" aria-label="Selected bar" open={periodEntry === null}>
          <summary><h3 dir="auto">{selLane.plain === true ? card.title : nameOf(sel!.lane)}</h3> <span>Period details</span></summary>
          <p dir="auto">{card.title}</p>
          {about?.label !== undefined && <p dir="auto">{about.label}</p>}
          {about?.note !== undefined && <p>{about.note}</p>}
          <p>{card.when} · {card.duration}</p>
          <p>{card.replies} · {card.cost}</p>
          {card.model !== undefined && <p>Model: {card.model}</p>}
          {card.flags.length > 0 && <p>{card.flags.join(", ")}</p>}
          <div class="tl-card-actions">
            {paneHref !== undefined && <a class="link" data-testid="timeline-open-pane" href={paneHref}>Open pane</a>}
            <button type="button" class="link" onClick={() => setSel(undefined)}>Close</button>
          </div>
        </details>
      )}
      {mode === "timeline" && (
        <ul class="tl-legend" data-testid="timeline-legend">
          {[...legendItems, ...EXTRA_KEYS].map((i) => <li key={i.id}><span class={`tl-key tl-key-${i.id}`} aria-hidden="true" />{i.text}</li>)}
        </ul>
      )}
      <div class="tl-summary">
        <p data-testid="timeline-summary">{worked > 0 && `${worked} ${worked === 1 ? "agent" : "agents"} with recorded work · `}Times in {zone}</p>
      </div>
      {mode === "timeline" && answer !== undefined && (
        <ul class="sr-only" data-testid="timeline-sr">
          {answer.lanes.map((l, i) => <li key={i}>{`${l.group}.${l.role}: ${l.bars.length === 0 ? "no work" : l.bars.map(barLabel).join("; ")}`}</li>)}
        </ul>
      )}
      {answer !== undefined && kind === "all" && chosen.length === 0 && changes !== undefined && <TeamChanges session={changes} from={answer.from} now={now} />}
    </div>
  );
}
