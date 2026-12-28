// #/activity and #/timeline [lc98-f4]: how did we get here. Highlights (screenshots 04, 05), Timeline (06) and By mission over one journal; view and filters live in the address.
// The Timeline view is the earlier work timeline with everything it had. Every name and text here is data: text nodes only.
import "./work.css";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { JOURNAL_CATEGORIES, JOURNAL_KINDS, WORK_SEARCH_MAX, type JournalCategory, type WorkAssignmentView, type WorkJournalEvent } from "../../../src/shared/workproto.ts";
import { nowMs } from "../clock.ts";
import { queueAnswer } from "../queueview.ts";
import { leftAway, visitSince } from "../room/away.ts";
import { activityHref, deliverablesHref, missionsHref, roomDecisionsHref, roomQueueHref } from "../route.ts";
import { sessions } from "../store.ts";
import { setTimelineRange, timelineRange, timelineSnapshot, startTimeline, timelineState } from "../timeline.ts";
import { fmtWhen, groupText, sessionCountsText, skippedText } from "../timelinefeed.ts";
import { noticesOf } from "../timelineview.ts";
import { TimelineView, type BarInfo, type Dep } from "../TimelineView.tsx";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { ActivityEntry, type SessionFacts } from "./ActivityEntry.tsx";
import {
  actFilters, actQuery, briefingOf, buildEntries, openWork, dayKey, dayLabel, freeze, idleEntries, journalAsk, mergeEvents, outstanding, pagedAsks, rangeOf, reworkRoots, thenText,
  type ActFilters, type Entry, type JournalAsk, type RangeName, type View,
} from "./activitylogic.ts";
import { matchBar, spansOf, type Span } from "./barmatch.ts";
import { Choices, Hero, PageHead, WorkPage, type Face } from "./parts.tsx";
import { useHeld } from "./useRead.ts";
import { readOf, retryReads, workReads, type ReadAsk, type ReadState } from "./workclient.ts";
import { readText } from "./workmap.ts";

const SESSIONS_MAX = 16;
const DAY_MS = 86_400_000;
const AWAY_KEY = "@activity"; // no session is named like this; one mark for each
const VIEWS = [{ id: "highlights", label: "Highlights", icon: "layers" }, { id: "timeline", label: "Timeline", icon: "bars" }, { id: "mission", label: "By mission", icon: "flag" }] as const;
const CAT_TEXT: Record<JournalCategory, string> = { all: "All work", results: "Results", handoffs: "Handoffs", decisions: "Decisions" };
const KIND_TEXT: Record<(typeof JOURNAL_KINDS)[number], string> = {
  assigned: "Assigned", started: "Started", handed_in: "Files handed in", completed: "Completed", closed: "Marked as done", verdict: "Review verdict", owner_review: "Your review",
  asked: "Question for you", decided: "Your answer", cancelled: "Cancelled", mission_created: "Mission created", mission_completed: "Mission completed",
};
const RANGE_TEXT: Record<RangeName, string> = { today: "Today", "7d": "7 days", "30d": "30 days", custom: "Custom" };
const EVENT_RE: Record<Exclude<JournalCategory, "all">, readonly string[]> = { results: ["completed", "closed", "handed_in", "verdict", "owner_review"], handoffs: [], decisions: ["asked", "decided", "owner_review"] };

/** When this device last left this session's page (5.4): read once for each session shown, written on leaving and on hiding. */
function useLastVisit(of: string | undefined): number | undefined {
  const seen = useRef(new Map<string, number | undefined>());
  if (of !== undefined && !seen.current.has(of)) {
    let since: number | undefined;
    try { since = visitSince(localStorage, `${AWAY_KEY}:${of}`, nowMs()); } catch { /* no storage: every visit is a first one */ }
    seen.current.set(of, since);
  }
  useEffect(() => {
    const left = (): void => { for (const k of seen.current.keys()) try { leftAway(localStorage, `${AWAY_KEY}:${k}`, nowMs()); } catch { /* no storage: every visit is a first one */ } };
    const hidden = (): void => { if (document.visibilityState === "hidden") left(); };
    document.addEventListener("visibilitychange", hidden);
    addEventListener("pagehide", left);
    return () => { document.removeEventListener("visibilitychange", hidden); removeEventListener("pagehide", left); left(); };
  }, []);
  return of === undefined ? undefined : seen.current.get(of);
}

interface SessionData {
  facts: SessionFacts;
  /** 30 days, unfiltered: the briefing and the bar matching. */
  all: ReadState<"work.journal">;
  /** The chosen range and filters, page by page. */
  pages: ReadState<"work.journal">[];
  /** Their events, without what two pages both hold. */
  events: WorkJournalEvent[];
  more: boolean;
  missions: ReadState<"work.missions">;
  members: ReadState<"work.members">;
}

function factsOf(session: string, missions: ReadState<"work.missions">, team: ReadState<"work.members">, events: readonly WorkJournalEvent[]): SessionFacts {
  const lead = team.data?.lead;
  const list = team.data?.members ?? [];
  const faces = new Map<string, Face>(list.map((m) => [m.name, { file: m.avatar }]));
  const keys = new Map(list.map((m) => [m.name, m.key]));
  if (lead !== undefined) { faces.set(lead.name, { file: lead.avatar }); keys.set(lead.name, "lead"); }
  const assignments = new Map<string, WorkAssignmentView>();
  const roots = reworkRoots(events);
  for (const a of missions.data?.assignments ?? []) {
    assignments.set(a.root, a);
    for (const id of [a.id, ...a.parts.map((p) => p.id)]) roots.set(id, a.root);
  }
  return { faces, keys, assignments, ctx: { session, lead: lead?.name, members: new Set(list.map((m) => m.name)), rootOf: (id) => roots.get(id) ?? id } };
}

/** What the Timeline view's category, mission and search filters let through: the assignments with a matching event (unset: everything). */
function allowed(data: SessionData, f: ActFilters): Set<string> | undefined {
  if (f.cat === "all" && f.mission === undefined && f.q === "") return undefined;
  const q = f.q.toLowerCase();
  const ctx = data.facts.ctx;
  const match = (e: WorkJournalEvent): boolean =>
    (f.cat === "all" || (f.cat === "handoffs" ? e.kind === "assigned" && ctx.members.has(e.actor) && e.to !== undefined : EVENT_RE[f.cat].includes(e.kind)))
    && (f.mission === undefined || e.mission === f.mission)
    && (q === "" || [e.actor, e.to, e.title, e.text].some((s) => s?.toLowerCase().includes(q)));
  return new Set((data.all.data?.events ?? []).flatMap((e) => (e.assignment !== undefined && match(e) ? [e.assignment] : [])));
}

/** Each number the briefing names, as the way to it; with several sessions the first one that has some. When more than one has questions or results, the inbox of all sessions is that way
 *  [lc116 D1.17], opened in `host`, a running session if any is (a stopped one has no room). "Blocked" counts queue blockers, not blocked agents: it keeps the queue. */
export function briefLinks(waiting: readonly { session: string; questions: number; blockers: number; ready: number }[], host: string): { k: "ready" | "questions" | "blockers"; text: string; href: string }[] {
  const inbox = (one: string, some: number): string => roomDecisionsHref(some > 1 ? host : one, some > 1);
  return ([["ready", "Review"], ["questions", "Answer"], ["blockers", "Blocked"]] as const).flatMap(([k, label]) => {
    const having = waiting.filter((w) => w[k] > 0);
    const at = having[0]?.session;
    if (at === undefined) return [];
    const href = k === "blockers" ? roomQueueHref(at) : k === "ready" && having.length === 1 ? deliverablesHref(at, undefined, "state=ready") : inbox(at, having.length);
    return [{ k, text: `${label} (${having.reduce((n, w) => n + w[k], 0)})`, href }];
  });
}

export function ActivityPage({ activity, query }: { activity?: true | undefined; query?: string | undefined }) {
  const fallback: View = activity === true ? "highlights" : "timeline";
  const f = actFilters(query, fallback);
  const latest = useRef(f);
  latest.current = f;
  const set = (patch: Partial<ActFilters>): void => {
    const next = { ...latest.current, ...patch };
    if ("session" in patch && !("group" in patch)) delete next.group; // another session chosen: its own team again
    for (const k of Object.keys(next) as (keyof ActFilters)[]) if (next[k] === undefined) delete next[k];
    location.replace(activityHref(actQuery(next, "highlights")));
  };

  const known = useSignal(sessions);
  const qa = useSignal(queueAnswer);
  const names = [...known].sort((a, b) => Number(b.state === "running") - Number(a.state === "running")).map((s) => s.name);
  const one = f.session === "all" ? undefined : f.session ?? qa?.session ?? names[0];
  const picked = f.session === "all" ? names.slice(0, SESSIONS_MAX) : one === undefined ? [] : [one];

  // one range for the page and the timeline loop: an unset one is the loop's own on the Timeline view and 7 days elsewhere
  const loop = useSignal(timelineRange);
  const [before] = useState(() => timelineRange.get()); // Highlights borrows the loop's range and gives it back
  const range: RangeName = f.range ?? (f.view === "timeline" ? before : "7d");
  const ranged: ActFilters = { ...f, range };
  useEffect(() => setTimelineRange(range === "custom" ? "30d" : range), [range]);
  useEffect(() => () => { if (latest.current.range === undefined) setTimelineRange(before); }, []);
  useEffect(() => startTimeline(), []);

  const now = nowMs();
  const span = rangeOf(ranged, now);
  const filterKey = `${picked.join(",")}|${actQuery({ ...ranged, view: "highlights" }, "highlights")}`;
  const [older, setOlder] = useState<{ of: string; n: number }>({ of: filterKey, n: 0 });
  const olderPages = older.of === filterKey ? older.n : 0;
  const reads = useSignal(workReads);
  const wideAsk = (s: string): JournalAsk => journalAsk(s, { view: f.view, cat: "all", q: "", range: "30d" }, now);
  // a page asked anew (the one before it ends elsewhere now) keeps its last answer on screen until the next one comes; only for the filters shown [af2 A5-4]
  const kept = useRef({ of: filterKey, pages: new Map<string, ReadState<"work.journal">["data"]>() });
  if (kept.current.of !== filterKey) kept.current = { of: filterKey, pages: new Map() };
  const pageData = (a: JournalAsk, i: number): ReadState<"work.journal">["data"] => {
    const key = `${a.session}|${i}`, got = readOf<"work.journal">(reads, a).data;
    if (got !== undefined) kept.current.pages.set(key, got);
    return got ?? kept.current.pages.get(key);
  };
  const pageAsks = (s: string): JournalAsk[] => (f.view === "timeline" ? [] : pagedAsks(journalAsk(s, ranged, now), olderPages, pageData));
  const asks: ReadAsk[] = picked.flatMap((s) => [wideAsk(s), ...pageAsks(s), { t: "work.missions", session: s }, { t: "work.members", session: s }]);
  useHeld(asks);
  const qaAsks = (s: string): ReadonlySet<number> | undefined => (qa !== undefined && qa.session === s && qa.a.state === "ok" ? new Set((qa.a.asks ?? []).map((a) => a.since)) : undefined);

  const data: SessionData[] = picked.map((s) => {
    const missions = readOf<"work.missions">(reads, { t: "work.missions", session: s });
    const members = readOf<"work.members">(reads, { t: "work.members", session: s });
    const all = readOf<"work.journal">(reads, wideAsk(s)), asked = pageAsks(s), got = asked.map(pageData);
    const events = mergeEvents(got.map((p) => p?.events ?? []));
    return {
      facts: { ...factsOf(s, missions, members, [...(all.data?.events ?? []), ...events]), openAsks: qaAsks(s) }, missions, members,
      all, pages: asked.map((a) => readOf<"work.journal">(reads, a)), events, more: got.at(-1)?.more === true,
    };
  });
  const bySession = new Map(data.map((d) => [d.facts.ctx.session, d]));
  const journals = data.flatMap((d) => (f.view === "timeline" ? [d.all] : d.pages));
  const failed = journals.find((r) => r.error !== undefined)?.error;
  const unavailable = journals.length > 0 && journals.every((r) => r.error === "unavailable" && r.data === undefined);
  const loading = journals.some((r) => r.data === undefined && r.error === undefined);
  const more = f.view === "timeline" ? data.some((d) => d.all.data?.more === true) : data.some((d) => d.more);

  // --- entries -----------------------------------------------------------------------------------
  const snap = useSignal(timelineSnapshot);
  const tstate = useSignal(timelineState);
  const queued = (d: SessionData): Set<string> => new Set((d.missions.data?.assignments ?? []).flatMap((a) => a.parts.filter((p) => p.state === "queued").map((p) => p.id)));
  const spans = new Map<string, Span[]>(data.map((d) => [d.facts.ctx.session, spansOf(d.all.data?.events ?? [], queued(d))]));
  const roleName = (d: SessionData, role: string): string | undefined => [...d.facts.keys].find(([, key]) => key === role)?.[0];
  const plain = f.cat === "all" && f.mission === undefined && f.kind === undefined && f.q === "";
  const entries: Entry[] = data.flatMap((d) => {
    const session = d.facts.ctx.session;
    const list = buildEntries(d.events, d.facts.ctx);
    // G21, only where the journal is whole: a cut one would call recorded work unrecorded
    if (!plain || snap === undefined || d.all.data === undefined || d.all.data.more === true) return list;
    const idle = idleEntries(snap.answer.lanes, { session, nameOf: (r) => roleName(d, r), spans: spans.get(session)!, from: span.from, to: span.to, now });
    return [...list, ...idle.filter((e) => f.agent === undefined || e.who === roleName(d, f.agent))];
  }).sort((a, b) => b.ts - a.ts);

  // the order is frozen for one set of filters only: another set is another list
  const [open, setOpen] = useState<{ ids: ReadonlySet<string>; order?: string[] | undefined; of?: string }>({ ids: new Set() });
  const shown = freeze(open.of === filterKey ? open.order : undefined, entries);
  const toggle = (id: string): void => setOpen((o) => {
    const ids = new Set(o.ids);
    if (!ids.delete(id)) ids.add(id);
    return ids.size === 0 ? { ids } : { ids, of: filterKey, order: (o.of === filterKey ? o.order : undefined) ?? shown.list.map((e) => e.id) };
  });
  const followOf = (session: string) => (chain: string): (() => void) | undefined => {
    const next = shown.list.find((e) => e.session === session && e.chain === chain);
    return next === undefined ? undefined : () => {
      if (!open.ids.has(next.id)) toggle(next.id);
      requestAnimationFrame(() => document.querySelector(`[data-chain="${chain}"]`)?.scrollIntoView({ block: "nearest" }));
    };
  };
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set()); // the Timeline view's entry is open until closed
  const missionTitle = (session: string, id: string | undefined): string | undefined =>
    id === undefined ? undefined : bySession.get(session)?.missions.data?.missions.find((m) => m.id === id)?.title ?? bySession.get(session)?.facts.assignments.get(id)?.title;
  const thenOf = (e: Entry): string | undefined => {
    const d = bySession.get(e.session)!;
    if (e.chain === undefined) return undefined;
    const events = mergeEvents([d.all.data?.events ?? [], d.events]).filter((x) => x.assignment !== undefined && d.facts.ctx.rootOf(x.assignment) === e.chain);
    const dependents = (d.missions.data?.assignments ?? []).filter((a) => a.root !== e.chain && a.buildsOnIds?.includes(e.chain!) === true)
      .map((a) => ({ title: a.title, who: a.parts.map((p) => p.member.name).join(", ") }));
    return thenText(e, events, d.facts.ctx, dependents, now);
  };
  const card = (e: Entry) => (
    <ActivityEntry key={e.id} entry={e} facts={bySession.get(e.session)!.facts} open={open.ids.has(e.id)} onToggle={() => toggle(e.id)} followOf={followOf(e.session)}
      then={thenOf(e)} mission={picked.length > 1 ? sanitizeLabel(e.session) : undefined} />
  );

  // --- briefing ------------------------------------------------------------------------------------
  const since = useLastVisit(f.session === "all" ? "all" : one);
  const sinceTs = since ?? now - DAY_MS;
  const missionsNow = data.flatMap((d) => d.missions.data?.missions ?? []);
  const assignmentsNow = data.flatMap((d) => d.missions.data?.assignments ?? []);
  const wide = data.flatMap((d) => d.all.data?.events ?? []);
  const waiting = data.map((d) => {
    const session = d.facts.ctx.session, o = outstanding(d.missions.data?.missions ?? [], d.missions.data?.assignments ?? []);
    return { session, questions: d.facts.openAsks?.size ?? o.questions, blockers: o.blockers, ready: (d.missions.data?.assignments ?? []).filter((a) => a.state === "ready_for_review").length };
  });
  const total = (k: "questions" | "blockers" | "ready"): number => waiting.reduce((n, w) => n + w[k], 0);
  const links = briefLinks(waiting, names[0] ?? "");
  const brief = briefingOf({
    events: wide, since: sinceTs, questions: total("questions"),
    ready: total("ready"),
    ...openWork(assignmentsNow),
    blockers: total("blockers"),
    missionsDone: wide.filter((e) => e.kind === "mission_completed" && e.ts > sinceTs).map((e) => e.title ?? e.text ?? "").filter((t) => t !== ""),
  });
  const lead = data.length === 1 ? data[0]!.members.data?.lead : undefined;
  const briefReady = data.length > 0 && data.every((d) => d.all.data !== undefined && d.missions.data !== undefined);

  // --- the data notice -----------------------------------------------------------------------------
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const flags = noticesOf(snap?.answer, tstate);
  const skipped = skippedText(snap?.answer.skipped ?? 0);
  const counts = qa === undefined ? undefined : sessionCountsText(qa.session, qa.a, now);
  const notes = [...new Set([...data.flatMap((d) => d.missions.data?.notice ?? []), ...(failed !== undefined && !unavailable ? [readText(failed)] : [])])];
  const partial = flags.includes("partial") || flags.includes("reading") || skipped !== undefined || more || failed !== undefined;
  const oldest = wide.length === 0 || data.some((d) => d.all.data?.more === true) ? undefined : Math.min(...wide.map((e) => e.ts));
  const noticeTitle = !partial ? "About this data" : ["Partial history", ...(skipped !== undefined ? [`${snap!.answer.skipped} long ${snap!.answer.skipped === 1 ? "line" : "lines"} skipped`] : [])].join(" · ");

  // --- the timeline --------------------------------------------------------------------------------
  const keep = new Map(data.map((d) => [d.facts.ctx.session, allowed(d, f)]));
  const barInfo: BarInfo = (lane, bar) => {
    const d = lane.plain === true ? undefined : bySession.get(lane.group);
    const only = keep.get(lane.group);
    const name = d && roleName(d, lane.role);
    if (d === undefined || name === undefined || d.all.data === undefined) return { keep: only === undefined && f.cat === "all" && f.q === "" && f.mission === undefined };
    const match = matchBar(spans.get(lane.group)!, name, bar, now);
    if (match === "unknown") return { keep: only === undefined, note: "Not attributable" };
    if (match === "several") return { keep: only === undefined, label: "One of several", note: "One of these assignments" };
    if (match === "none") return { keep: only === undefined, note: d.all.data.more === true && bar.s < (d.all.data.events.at(-1)?.ts ?? 0) ? "Older than the records loaded here" : "No recorded assignment" };
    const title = d.all.data.events.find((e) => e.assignment === match.id && e.title !== undefined)?.title;
    return { keep: only === undefined || only.has(match.id), id: match.id, chain: d.facts.ctx.rootOf(match.id), session: lane.group, ...(title !== undefined ? { label: title } : {}) };
  };
  const deps: Dep[] = data.flatMap((d) => (d.missions.data?.assignments ?? []).flatMap((a) => (a.buildsOnIds ?? []).map((b) => ({ from: b, to: a.root }))));
  const detail = (session: string, id: string) => {
    const d = bySession.get(session);
    if (d === undefined) return null;
    const chain = d.facts.ctx.rootOf(id);
    const entry = buildEntries((d.all.data?.events ?? []).filter((e) => e.assignment !== undefined && d.facts.ctx.rootOf(e.assignment) === chain), d.facts.ctx)[0];
    return entry === undefined ? null : (
      <ul class="w-act-list">
        <ActivityEntry entry={entry} facts={d.facts} open={!shut.has(entry.id)} then={thenOf(entry)}
          onToggle={() => setShut((o) => { const n = new Set(o); if (!n.delete(entry.id)) n.add(entry.id); return n; })} />
      </ul>
    );
  };

  // --- filters -------------------------------------------------------------------------------------
  const [text, setText] = useState(f.q);
  const sentQ = useRef(f.q);
  useEffect(() => { if (f.q !== sentQ.current) { sentQ.current = f.q; setText(f.q); } }, [f.q]);
  useEffect(() => {
    const q = actFilters(new URLSearchParams({ q: text }).toString(), "highlights").q;
    if (q === sentQ.current) return;
    const t = setTimeout(() => { sentQ.current = q; set({ q }); }, 300);
    return () => clearTimeout(t);
  }, [text]);
  const agents = new Map<string, string>(data.flatMap((d) => [...d.facts.keys].map(([name, key]) => [key, name] as const)));
  const missionNames = new Map(missionsNow.map((m) => [m.id, m.title]));
  // List mode filters nothing; the event type and group filter the Timeline view only
  const { list: _mode, events: onlyType, group: onlyGroup, ...filters } = f;
  const narrowed = actQuery({ ...filters, view: "highlights", ...(f.view === "timeline" ? { ...(onlyType !== undefined ? { events: onlyType } : {}), ...(onlyGroup !== undefined ? { group: onlyGroup } : {}) } : {}) }, "highlights") !== "";
  const timeline = f.view === "timeline"; // its range chips and group select stand for the session and range selects
  const advanced = (timeline ? [f.mission, range === "custom" ? range : undefined, f.q || undefined] : [f.session, f.mission, f.kind, f.range, f.q || undefined]).filter((v) => v !== undefined).length;
  const [openFilters] = useState(advanced > 0);
  const select = (name: string, label: string, value: string, options: readonly (readonly [string, string])[], on: (v: string) => void) => (
    <label class="w-field">
      {label}
      <select data-testid={`activity-${name}`} value={value} onChange={(e) => on((e.currentTarget as HTMLSelectElement).value)}>
        {options.map(([id, t]) => <option key={id} value={id}>{t}</option>)}
        {value !== "" && !options.some(([id]) => id === value) && <option value={value}>{value}</option>}
      </select>
    </label>
  );

  // --- headings: a run of entries of one day and mission ---------------------------------------------
  const runs: { key: string; head: string; items: Entry[] }[] = [];
  for (const e of shown.list) {
    const title = missionTitle(e.session, e.mission) ?? e.oldMission;
    const key = `${dayKey(e.ts)}|${title ?? ""}`;
    const last = runs.at(-1);
    if (last?.key === key) last.items.push(e);
    else runs.push({ key, head: [dayLabel(e.ts, now), ...(title !== undefined ? [title] : [])].join(" / "), items: [e] });
  }
  // a heading keeps its key when new ones arrive above it, so focus inside its section stays
  const seenKeys = new Map<string, number>();
  const runKeys = runs.map((_, i) => runs[runs.length - 1 - i]!.key).map((k) => { const n = seenKeys.get(k) ?? 0; seenKeys.set(k, n + 1); return `${k}|${n}`; }).reverse();
  const count = (n: number): string => `${more ? "at least " : ""}${n} ${n === 1 ? "update" : "updates"}`;

  // By mission: the same journal grouped by mission, then old labels, then the rest (5.6); newest first, so "Older" adds below what is being read
  const groups = new Map<string, { key: string; rank: number; session: string; id?: string; title: string; items: Entry[] }>();
  if (f.view === "mission") {
    for (const e of shown.list) {
      const id = e.mission ?? (e.chain === undefined ? undefined : bySession.get(e.session)!.facts.assignments.get(e.chain)?.mission);
      const label = id === undefined ? e.oldMission : undefined;
      const title = id === undefined ? label ?? "Without a mission" : bySession.get(e.session)!.missions.data?.missions.find((m) => m.id === id)?.title ?? id;
      const key = `${e.session}|${id ?? (label === undefined ? "" : `label:${label}`)}`;
      const g = groups.get(key) ?? { key, rank: id !== undefined ? 0 : label !== undefined ? 1 : 2, session: e.session, ...(id !== undefined && /^m-[0-9a-f]{8}$/.test(id) ? { id } : {}), title, items: [] };
      g.items.push(e);
      groups.set(key, g);
    }
  }
  const ordered = [...groups.values()].sort((a, b) => a.rank - b.rank);

  const dates = (["from", "to"] as const).map((k) => (
    <label class="w-field" key={k}>
      {k === "from" ? (timeline ? "Custom range from" : "From") : (timeline ? "Custom range to" : "To")}
      <input type="date" data-testid={`activity-${k}`} value={range === "custom" ? f[k] ?? "" : ""} onChange={(e) => {
        const v = (e.currentTarget as HTMLInputElement).value || undefined;
        set({ [k]: v, ...(timeline ? { range: v === undefined && f[k === "from" ? "to" : "from"] === undefined ? undefined : "custom" } : {}) });
      }} />
    </label>
  ));
  /** The pill row and "More filters", one line while the latter is shut. */
  const controls = (agent: ComponentChildren, more?: ComponentChildren) => (
    <div class="w-act-filters">
      {!unavailable && <Choices<JournalCategory> variant="pills" label="Kind of update" testid="activity-cat" options={JOURNAL_CATEGORIES.map((id) => ({ id, label: CAT_TEXT[id] }))} value={f.cat} onChange={(cat) => set({ cat })} />}
      {!unavailable && agent}
      <details class="w-more" data-testid="activity-filters" open={openFilters}>
        <summary>More filters{advanced > 0 ? ` (${advanced})` : ""}</summary>
        <div class="w-filter-grid">
          {!timeline && select("session", "Session", f.session ?? "", [["", one === undefined ? "Current" : `Current (${sanitizeLabel(one)})`], ["all", "All sessions"], ...names.map((n) => [n, sanitizeLabel(n)] as const)], (v) => set({ session: v || undefined, agent: undefined, mission: undefined }))}
          {select("mission", "Mission", f.mission ?? "", [["", "All"], ...missionNames], (v) => set({ mission: v || undefined }))}
          {!timeline && select("kind", "Event type", f.kind ?? "", [["", "All"], ...JOURNAL_KINDS.map((k) => [k, KIND_TEXT[k]] as const)], (v) => set({ kind: (v || undefined) as ActFilters["kind"] }))}
          {!timeline && select("range", "Range", range, (Object.keys(RANGE_TEXT) as RangeName[]).map((r) => [r, RANGE_TEXT[r]] as const), (v) => set({ range: v as RangeName }))}
          {(timeline || range === "custom") && dates}
          {more}
          <label class="w-field">
            Search
            <input type="search" data-testid="activity-search" autocomplete="off" maxLength={WORK_SEARCH_MAX} value={text} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} />
          </label>
        </div>
      </details>
    </div>
  );
  const retry = (): void => { for (const s of picked) retryReads(s); };
  return (
    <WorkPage testid="activity-page">
      <PageHead crumbs={[{ label: f.session === "all" ? "All sessions" : one === undefined ? "Herdr Relay" : sanitizeLabel(one) }]} title="Activity">
        <Choices<View> variant="segmented" label="View" testid="activity-tab" options={VIEWS} value={f.view} onChange={(view) => set({ view })} />
      </PageHead>

      {f.view !== "mission" && briefReady && (
        <Hero face={lead === undefined ? { file: "milo" } : { file: lead.avatar }} testid="activity-brief" title={brief.head} class="w-act-brief"
          cap={[lead?.name ?? "The team", since === undefined ? "In the last 24 hours" : "Since your last visit"].join(" · ")}>
          {brief.body !== undefined && <span dir="auto">{brief.body}</span>}
          {links.length > 0 && <span class="w-act-links">{links.map((l) => <a key={l.k} class="w-act-link" href={l.href} data-testid={`activity-link-${l.k}`}>{l.text}</a>)}</span>}
        </Hero>
      )}

      <details class="w-act-data" data-testid="activity-data">
        <summary class={partial ? "w-act-partial" : undefined}>{noticeTitle}</summary>
        <div>
          {flags.includes("partial") && <p data-testid="timeline-partial">Incomplete: some files or lines were skipped or a limit was reached.</p>}
          {flags.includes("reading") && <p data-testid="timeline-reading">Still reading the session files, try again in a moment.</p>}
          {flags.includes("marks") && <p data-testid="timeline-marks-note">Alert markers cover the last 500 alerts.</p>}
          {skipped !== undefined && <p data-testid="timeline-skipped">{skipped}</p>}
          {counts !== undefined && <p data-testid="timeline-counts">{counts}</p>}
          {more && <p>Only the newest records are loaded: counts say "at least".</p>}
          {notes.map((n) => <p key={n} dir="auto">{n}</p>)}
          {f.session === "all" && names.length > SESSIONS_MAX && <p>Only {SESSIONS_MAX} of {names.length} sessions are read.</p>}
          {range === "custom" && f.view === "timeline" && <p>The timeline reaches back 31 days at most; Highlights goes back as far as the records.</p>}
          {oldest !== undefined && <p>The oldest record of the last 30 days shown here is from {fmtWhen(oldest, now)}.</p>}
          <p data-testid="timeline-help">Times are your browser's local time ({zone}); Today starts at the server's midnight. A bar is a stretch of agent activity: a pause of up to 3 minutes after a finished reply, or up to 30 minutes while a tool or the model is running, stays in the bar. A bar is named after an assignment only when it began inside that assignment and no other one of the agent was open.</p>
        </div>
      </details>

      {!timeline && controls(
        <label class="w-act-agent">
          <span class="sr-only">Agent</span>
          <select data-testid="activity-agent" value={f.agent ?? ""} onChange={(e) => set({ agent: (e.currentTarget as HTMLSelectElement).value || undefined })}>
            <option value="">All agents</option>
            {[...agents].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>,
      )}
      {narrowed && <p class="w-clear"><Button size="sm" data-testid="activity-clear" onClick={() => { sentQ.current = ""; setText(""); location.replace(activityHref(actQuery({ view: f.view, cat: "all", q: "", ...(f.list === true ? { list: true } : {}) }, "highlights"))); }}>Clear filters</Button></p>}

      {unavailable ? (
        <p class="w-note" data-testid="activity-unavailable">{readText("unavailable")} <Button data-testid="activity-retry" onClick={retry}>Try again</Button></p>
      ) : failed !== undefined && f.view !== "timeline" && shown.list.length === 0 ? (
        <p class="w-note" role="status">{readText(failed)} <Button data-testid="activity-retry" onClick={retry}>Try again</Button></p>
      ) : null}

      {f.view === "timeline" && (
        <TimelineView
          range={loop} onRange={(r) => set({ range: r })} custom={range === "custom" ? span : undefined} session={f.session === "all" ? undefined : one}
          sessions={new Set(names)} controls={controls}
          groupPick={f.group} onGroup={(group, session) => set({ group, ...(session !== undefined ? { session } : {}) })}
          kind={f.events ?? "all"} onKind={(k) => set({ events: k === "all" ? undefined : k })} list={f.list === true} onList={(on) => set({ list: on ? true : undefined })}
          agent={f.agent} onAgent={(agent) => set({ agent })} info={barInfo} deps={deps} detail={detail}
        />
      )}
      {f.view !== "timeline" && shown.list.length === 0 && !unavailable && failed === undefined && (
        <p class="w-note" role="status" data-testid="activity-none">{loading ? "Loading activity…" : narrowed ? "Nothing matches these filters in this range." : "Nothing recorded in this range."}</p>
      )}
      {f.view === "mission" && shown.held > 0 && <p class="w-note" role="status">{shown.held} new after closing</p>}
      {f.view === "highlights" && shown.list.length > 0 && runs.map((r, i) => (
        <section key={runKeys[i]}>
          <div class="w-act-day"><h3 class="w-cap" dir="auto">{r.head}</h3><span>{count(r.items.length)}{i === 0 && shown.held > 0 ? ` · ${shown.held} new after closing` : ""}</span></div>
          <ul class="w-act-list">{r.items.map(card)}</ul>
        </section>
      ))}
      {f.view === "mission" && ordered.map((g) => (
        <details class="w-act-mission" key={g.key} open data-testid="activity-mission-group">
          <summary><b dir="auto">{g.title}</b><span>{count(g.items.length)}{picked.length > 1 ? ` · ${groupText(sanitizeLabel(g.session))}` : ""}</span></summary>
          {g.id !== undefined && <a class="w-act-open" href={missionsHref(g.session, g.id)} data-testid="activity-mission-open">Open mission</a>}
          <ul class="w-act-list">{g.items.map(card)}</ul>
        </details>
      ))}
      {f.view !== "timeline" && data.some((d) => d.more) && (
        <p class="w-older">
          <Button data-testid="activity-older" onClick={() => setOlder({ of: filterKey, n: olderPages + 1 })}>Older</Button>
        </p>
      )}
    </WorkPage>
  );
}
