// The rules of the Activity page [lc98-f4, design 5.1-5.6]: pure. Journal events (names, never role keys) become one entry per assignment chain and day;
// the view and every filter live in the address. Nothing is stated that no event records.
import { isSessionName } from "../../../src/server/ids.ts";
import { briefing, NOTHING_RECORDED } from "../../../src/shared/briefing.ts";
import { VERDICT_TEXT } from "../../../src/shared/journal.ts";
import { ASK_CLOSED_TEXT } from "../../../src/shared/askanswer.ts";
import { blockerOf } from "../../../src/shared/workstate.ts";
import type { TimelineLane } from "../../../src/shared/timeline.ts";
import { JOURNAL_CATEGORIES, parseWorkClientMsg, type JournalCategory, type JournalKind, type WorkAssignmentView, type WorkClientMsg, type WorkJournalEvent } from "../../../src/shared/workproto.ts";
import { EVENT_KINDS, type EventKind } from "../timelinefeed.ts";
import { fmtDuration } from "../timelinelayout.ts";
import { matchBar, type Span } from "./barmatch.ts";

export type View = "highlights" | "timeline" | "mission";
export type RangeName = "today" | "7d" | "30d" | "custom";
export type JournalAsk = Extract<WorkClientMsg, { t: "work.journal" }>;
export interface ActFilters {
  view: View; cat: JournalCategory; q: string;
  /** A session name or "all"; unset: the one the app is on. */
  session?: string;
  /** "lead" or a role key. */
  agent?: string; mission?: string; kind?: JournalKind; range?: RangeName; from?: string; to?: string;
  /** The Timeline view's own [lc98-f8]: the event type, List mode, and the group where the session cannot say it ("all", or "p:<plain group>"). */
  events?: Exclude<EventKind, "all">; list?: true; group?: string;
}

/** The server's own parser decides what is a filter: a bad one would make it refuse the whole read. */
function wire<K extends "member" | "mission" | "kind" | "q">(key: K, v: string | null): JournalAsk[K] | undefined {
  if (v === null || v === "") return undefined;
  return (parseWorkClientMsg(JSON.stringify({ t: "work.journal", session: "a", from: 0, to: 0, [key]: v })) as JournalAsk | undefined)?.[key];
}

const DAY_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
/** Local midnight that starts the day (`plus` days later); undefined: not a real day. */
function dayStart(s: string, plus = 0): number | undefined {
  const m = DAY_RE.exec(s);
  if (m === null) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const real = new Date(y, mo, d);
  return real.getMonth() === mo && real.getDate() === d ? new Date(y, mo, d + plus).getTime() : undefined;
}

export function actFilters(query: string | undefined, fallback: View): ActFilters {
  const p = new URLSearchParams(query ?? "");
  const view = p.get("view"), cat = p.get("cat"), session = p.get("session"), range = p.get("range"), from = p.get("from"), to = p.get("to");
  const out: ActFilters = {
    view: view === "highlights" || view === "timeline" || view === "mission" ? view : fallback,
    cat: (JOURNAL_CATEGORIES as readonly string[]).includes(cat ?? "") ? cat as JournalCategory : "all",
    q: wire("q", p.get("q")) ?? "",
  };
  if (session !== null && (session === "all" || isSessionName(session))) out.session = session;
  const agent = wire("member", p.get("agent")), mission = wire("mission", p.get("mission")), kind = wire("kind", p.get("kind"));
  const events = EVENT_KINDS.find(([id]) => id === p.get("ev"))?.[0], group = p.get("grp");
  if (events !== undefined && events !== "all") out.events = events;
  if (p.get("tm") === "list") out.list = true;
  if (group !== null && (group === "all" || (group.startsWith("p:") && group.length <= 200))) out.group = group; // only ever compared with the groups shown
  if (agent !== undefined) out.agent = agent;
  if (mission !== undefined) out.mission = mission;
  if (kind !== undefined) out.kind = kind;
  if (range === "today" || range === "7d" || range === "30d" || range === "custom") out.range = range;
  if (out.range === "custom") {
    if (from !== null && dayStart(from) !== undefined) out.from = from;
    if (to !== null && dayStart(to) !== undefined) out.to = to;
  }
  return out;
}

/** `fallback`: the view the path opens on (it is not written). */
export function actQuery(f: ActFilters, fallback: View): string {
  const p = new URLSearchParams();
  if (f.view !== fallback) p.set("view", f.view);
  for (const key of ["session", "agent", "cat", "mission", "kind", "q", "range", "from", "to"] as const) {
    const v = f[key];
    if (v !== undefined && v !== "" && !(key === "cat" && v === "all")) p.set(key, v);
  }
  if (f.events !== undefined) p.set("ev", f.events);
  if (f.list === true) p.set("tm", "list");
  if (f.group !== undefined) p.set("grp", f.group);
  return p.toString();
}

export const rangeName = (f: ActFilters): RangeName => f.range ?? (f.view === "timeline" ? "today" : "7d");

/** Whole local days, both ends inclusive. */
export function rangeOf(f: ActFilters, now: number): { from: number; to: number } {
  const d = new Date(now);
  const day = (plus: number): number => new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus).getTime();
  const name = rangeName(f);
  if (name !== "custom") return { from: day(name === "today" ? 0 : name === "7d" ? -6 : -29), to: day(1) - 1 };
  const to = (f.to === undefined ? undefined : dayStart(f.to, 1)) ?? day(1);
  const from = (f.from === undefined ? undefined : dayStart(f.from)) ?? 0;
  return { from: from < to ? from : (f.to === undefined ? from : dayStart(f.to)!), to: to - 1 };
}

export function journalAsk(session: string, f: ActFilters, now: number, before?: number): JournalAsk {
  const ask: JournalAsk = { t: "work.journal", session, ...rangeOf(f, now) };
  if (before !== undefined) ask.before = before;
  if (f.mission !== undefined) ask.mission = f.mission;
  if (f.agent !== undefined) ask.member = f.agent;
  if (f.kind !== undefined) ask.kind = f.kind;
  if (f.cat !== "all") ask.category = f.cat;
  if (f.q !== "") ask.q = f.q;
  return ask;
}

// --- entries -----------------------------------------------------------------------------------

export type EntryLabel = "work" | "results" | "handoffs" | "decisions";
export interface EntryCtx {
  session: string;
  /** The lead's name, when the team is known. */
  lead?: string | undefined;
  /** Names of the current members (not the lead): only they can prove a handoff. */
  members: ReadonlySet<string>;
  /** The chain an assignment belongs to. */
  rootOf(id: string): string;
}
export interface Entry {
  id: string; session: string; chain?: string; day: string;
  /** Of the newest event. */
  ts: number;
  /** Of the event the headline is about. */
  at: number;
  events: WorkJournalEvent[];
  head: string; label: EntryLabel;
  /** Who the headline is about; unset: no face. */
  who?: string;
  second?: string; mission?: string;
  /** A free-text mission label of an old record, with no mission behind it. */
  oldMission?: string;
}

const isOwner = (name: string): boolean => name === "owner" || name === "You";
const who = (name: string): string => (isOwner(name) ? "You" : name);
const titleOf = (e: WorkJournalEvent): string => e.title ?? (e.kind.startsWith("mission_") ? e.text : undefined) ?? "an assignment";
/** "Already answered" records a fixed text the owner never wrote [lc113-a3fix]: it is not told as an answer. */
const closedAsk = (e: WorkJournalEvent): boolean => e.kind === "decided" && e.text === ASK_CLOSED_TEXT;
const changes = (e: WorkJournalEvent): boolean => e.text?.startsWith(VERDICT_TEXT.changes) === true;
const note = (e: WorkJournalEvent): string | undefined => /^[^:]*: (.+)$/s.exec(e.text ?? "")?.[1];
const handoff = (e: WorkJournalEvent, ctx: EntryCtx): boolean =>
  e.kind === "assigned" && e.to !== undefined && !isOwner(e.actor) && e.actor !== ctx.lead && ctx.members.has(e.actor);

/** Design 5.2: the first match of the day wins. */
const RANK: Record<JournalKind, number> = {
  verdict: 0, owner_review: 1, completed: 2, closed: 2, handed_in: 3, cancelled: 4, decided: 6, asked: 7, started: 8, assigned: 9, mission_completed: 10, mission_created: 11,
};
const rank = (e: WorkJournalEvent, ctx: EntryCtx): number => (handoff(e, ctx) ? 5 : RANK[e.kind]);

/** Shared work is given in one go: everyone who got it, not one of them [lc98-f11]. */
function receivers(best: WorkJournalEvent, events: readonly WorkJournalEvent[]): string[] {
  if (best.kind !== "assigned" || best.replaces !== undefined) return best.to === undefined ? [] : [best.to];
  return [...new Set(events.flatMap((e) => (e.kind === "assigned" && e.actor === best.actor && e.replaces === undefined && e.to !== undefined && Math.abs(e.ts - best.ts) < 60_000 ? [e.to] : [])))];
}
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

function headline(e: WorkJournalEvent, ctx: EntryCtx, all: readonly string[] = e.to === undefined ? [] : [e.to]): string {
  const by = who(e.actor), title = titleOf(e), to = all.length === 0 ? undefined : listed(all.map(who));
  switch (e.kind) {
    case "verdict": return changes(e) ? `${by} requested changes to ${title}` : `${by} approved ${title}`;
    case "owner_review": return !changes(e) ? `You approved ${title}` : to === undefined ? `You asked for changes to ${title}` : `You asked ${to} for changes to ${title}`;
    case "completed": return `${by} completed ${title}`;
    case "closed": return `${by} marked ${title} as done`; // the owner's close: no completed line beside it
    case "handed_in": return `${by} handed in files for ${title}`;
    case "cancelled": return `${title} was cancelled`;
    case "decided": return `${closedAsk(e) ? "You closed a question" : `You answered ${to ?? "a question"}`}${e.title === undefined ? "" : ` about ${e.title}`}`;
    case "asked": return e.title === undefined ? `${by} asked you a question` : `${by} asked you about ${e.title}`;
    case "started": return `${by} started ${title}`;
    case "assigned": return handoff(e, ctx) ? `${by} handed ${title} to ${to}` : to === undefined ? `${by} took on ${title}` : `${by} gave ${title} to ${to}`;
    case "mission_completed": return `Mission completed: ${title}`;
    case "mission_created": return `You created the mission ${title}`;
  }
}

/** The headline inside its own entry, where the title is already said. */
function shortHead(e: WorkJournalEvent, ctx: EntryCtx): string {
  const by = who(e.actor), to = e.to === undefined ? undefined : who(e.to);
  switch (e.kind) {
    case "verdict": return changes(e) ? `${by} requested changes` : `${by} approved`;
    case "owner_review": return !changes(e) ? "You approved" : to === undefined ? "You asked for changes" : `You asked ${to} for changes`;
    case "completed": return `${by} completed it`;
    case "closed": return `${by} marked it as done`;
    case "handed_in": return `${by} handed in ${e.text ?? "files"}`;
    case "cancelled": return "Cancelled";
    case "decided": return closedAsk(e) ? "You closed a question" : `You answered ${to ?? "a question"}`;
    case "asked": return `${by} asked you`;
    case "started": return `${by} started`;
    case "assigned": return handoff(e, ctx) ? `${by} handed it to ${to}` : to === undefined ? `${by} took it on` : `${by} gave it to ${to}`;
    default: return headline(e, ctx); // a mission event is its own entry
  }
}

/** One event as a sentence. `inEntry`: it stands under its entry, so the title is left out, and so is a text the entry already shows. */
export function eventText(e: WorkJournalEvent, ctx: EntryCtx, inEntry?: { second?: string | undefined }): string {
  const head = inEntry === undefined ? headline(e, ctx) : shortHead(e, ctx);
  const tail = e.kind === "verdict" || e.kind === "owner_review" ? note(e)
    : e.kind === "asked" || e.kind === "decided" || e.kind === "completed" || e.kind === "handed_in" ? e.text : undefined;
  if (tail === undefined || closedAsk(e) || (inEntry !== undefined && (tail === inEntry.second || e.kind === "handed_in"))) return head;
  if (e.kind === "asked") return `${who(e.actor)} asked you: ${tail}`;
  return `${head}: ${tail}`;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
export const dayKey = (ts: number): string => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
/** "Today", "Yesterday", else "Mon 22 Dec" (fixed English, like the axis). */
export function dayLabel(ts: number, now: number): string {
  const n = new Date(now);
  if (dayKey(ts) === dayKey(now)) return "Today";
  if (dayKey(ts) === dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1).getTime())) return "Yesterday";
  const d = new Date(ts);
  return `${d.toDateString().slice(0, 3)} ${d.getDate()} ${d.toDateString().slice(4, 7)}`;
}

function second(events: readonly WorkJournalEvent[]): string | undefined {
  const newest = (kind: JournalKind): WorkJournalEvent | undefined => [...events].reverse().find((e) => e.kind === kind && e.text !== undefined && !closedAsk(e));
  return newest("completed")?.text
    ?? [newest("verdict"), newest("owner_review")].map((e) => e && note(e)).find((t) => t !== undefined)
    ?? newest("handed_in")?.text ?? newest("decided")?.text ?? newest("asked")?.text;
}

export function buildEntries(events: readonly WorkJournalEvent[], ctx: EntryCtx): Entry[] {
  const groups = new Map<string, { chain?: string; day: string; events: WorkJournalEvent[] }>();
  // at the same moment the files are handed in before the work is completed [lc98-f11]
  for (const e of [...events].sort((a, b) => a.ts - b.ts || Number(a.kind === "completed") - Number(b.kind === "completed"))) {
    const chain = e.assignment === undefined ? undefined : ctx.rootOf(e.assignment);
    const day = dayKey(e.ts);
    const key = chain ?? (e.kind.startsWith("mission_") && e.mission !== undefined ? e.mission : `${e.kind}.${e.ts}`);
    const id = `${ctx.session}|${key}|${day}`;
    const g = groups.get(id);
    if (g === undefined) groups.set(id, { ...(chain !== undefined ? { chain } : {}), day, events: [e] });
    else g.events.push(e);
  }
  return [...groups].map(([id, g]): Entry => {
    const best = g.events.reduce((a, b) => (rank(b, ctx) <= rank(a, ctx) ? b : a)); // oldest first: the newest of a rank wins
    const r = rank(best, ctx);
    // an assignment is about who got it, a handoff about who handed it on [lc98-f11]
    const to = receivers(best, g.events);
    // an owner's close is about the role whose row it was, never the lead
    const about = best.kind === "closed" ? best.to
      : best.kind === "assigned" && !handoff(best, ctx) && to[0] !== undefined && !isOwner(to[0]) ? to[0] : isOwner(best.actor) ? ctx.lead ?? best.to : best.actor;
    const line = second(g.events);
    const mission = g.events.find((e) => e.mission !== undefined)?.mission;
    const oldMission = g.events.find((e) => e.missionLabel !== undefined)?.missionLabel;
    return {
      id, session: ctx.session, ...(g.chain !== undefined ? { chain: g.chain } : {}), day: g.day,
      ts: g.events[g.events.length - 1]!.ts, at: best.ts, events: g.events, head: headline(best, ctx, to),
      label: r === 1 || r === 6 || r === 7 ? "decisions" : r <= 3 || r === 10 ? "results" : r === 5 ? "handoffs" : "work",
      ...(about !== undefined ? { who: about } : {}), ...(line !== undefined ? { second: line } : {}), ...(mission !== undefined ? { mission } : {}), ...(oldMission !== undefined ? { oldMission } : {}),
    };
  }).sort((a, b) => b.ts - a.ts);
}

/** What came after the headline (design 5.2, R178): the next recorded event of the chain, else the assignment that builds on it. */
export function thenText(entry: Entry, chainEvents: readonly WorkJournalEvent[], ctx: EntryCtx, dependents: readonly { title: string; who: string }[], now: number): string | undefined {
  const next = chainEvents.filter((e) => e.ts > entry.at).sort((a, b) => a.ts - b.ts)[0];
  if (next !== undefined) return `Then${dayKey(next.ts) === entry.day ? "" : ` (${dayLabel(next.ts, now)})`}: ${eventText(next, ctx, {})}`;
  const d = dependents[0];
  return d === undefined ? undefined : `Builds on this: ${d.title} (${d.who})`;
}

/** A rework the owner asked for is recorded in the same instant as the review (workwrites `review.changes`): that joins its id to the reviewed chain.
 *  shortcut: a rework the lead records with the CLI is joined only once it is the newest; the journal carries no `revises`. */
export function reworkRoots(events: readonly WorkJournalEvent[]): Map<string, string> {
  const asked = new Map(events.flatMap((e) => (e.kind === "owner_review" && changes(e) && e.assignment !== undefined ? [[e.ts, e.assignment] as const] : [])));
  return new Map(events.flatMap((e) => {
    const root = e.kind === "assigned" && isOwner(e.actor) && e.assignment !== undefined ? asked.get(e.ts) : undefined;
    return root === undefined || root === e.assignment ? [] : [[e.assignment!, root] as const];
  }));
}

/** The first page and `older` more, each asked before the end of the page before it: a new event moves every boundary with it, so nothing falls between two pages. */
export function pagedAsks(first: JournalAsk, older: number, pageOf: (a: JournalAsk, index: number) => { events: readonly { ts: number }[]; more?: true } | undefined): JournalAsk[] {
  const out = [first];
  while (out.length <= older) {
    const page = pageOf(out[out.length - 1]!, out.length - 1);
    const last = page?.more === true ? page.events[page.events.length - 1] : undefined;
    if (last === undefined) break;
    out.push({ ...first, before: last.ts });
  }
  return out;
}

/** Pages may overlap while one of them is being read again. */
export function mergeEvents(pages: readonly (readonly WorkJournalEvent[])[]): WorkJournalEvent[] {
  const seen = new Set<string>();
  return pages.flat().filter((e) => {
    const key = JSON.stringify([e.ts, e.kind, e.actor, e.to, e.assignment, e.mission, e.text]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What is waiting on the owner or cannot move, in and outside missions; each counted once.
 *  shortcut: for a session other than the app's own, a mission-level question without a task is not in `work.missions`. */
export function outstanding(missions: readonly { blockers: readonly { id: string }[] }[], rows: readonly Pick<WorkAssignmentView, "id" | "state" | "mission" | "parts" | "decisions">[]): { questions: number; blockers: number } {
  const questions = new Set(rows.flatMap((r) => r.decisions.filter((d) => d.answered === undefined).map((d) => d.id)));
  const blockers = new Set(missions.flatMap((m) => m.blockers.map((b) => b.id)));
  for (const r of rows) if (r.mission === undefined && blockerOf({ state: r.state, reason: r.parts[0]?.reason ?? null }) !== undefined) blockers.add(r.id);
  return { questions: questions.size, blockers: blockers.size };
}

/** While an entry is open the order stays and new entries wait (G22). `frozen`: the ids on screen then. */
export function freeze<E extends { id: string; ts: number }>(frozen: readonly string[] | undefined, entries: readonly E[]): { list: E[]; held: number } {
  if (frozen === undefined) return { list: [...entries], held: 0 };
  const now = new Map(entries.map((e) => [e.id, e]));
  const list = frozen.flatMap((id) => now.get(id) ?? []);
  const known = new Set(frozen), oldest = Math.min(...list.map((e) => e.ts));
  list.push(...entries.filter((e) => !known.has(e.id) && e.ts < oldest)); // loaded by "Older": nothing above moves
  return { list, held: entries.length - list.length };
}

/** G21: work periods that match no assignment, one entry per agent and day. */
export function idleEntries(lanes: readonly TimelineLane[], o: { session: string; nameOf(role: string): string | undefined; spans: readonly Span[]; from: number; to: number; now: number }): Entry[] {
  const out = new Map<string, { name: string; ms: number; ts: number; day: string }>();
  for (const lane of lanes) {
    const name = lane.plain === true || lane.group !== o.session ? undefined : o.nameOf(lane.role);
    if (name === undefined) continue;
    for (const b of lane.bars) {
      if (b.e < o.from || b.s > o.to || matchBar(o.spans, name, b, o.now) !== "none") continue;
      const day = dayKey(b.e);
      const id = `${o.session}|idle.${lane.role}|${day}`;
      const x = out.get(id) ?? { name, ms: 0, ts: 0, day };
      out.set(id, { name, ms: x.ms + (b.e - b.s), ts: Math.max(x.ts, b.e), day });
    }
  }
  return [...out].map(([id, x]): Entry => ({
    id, session: o.session, day: x.day, ts: x.ts, at: x.ts, events: [], who: x.name, label: "work",
    head: `${x.name} worked ${fmtDuration(x.ms)} without a recorded assignment`,
  }));
}

// --- briefing ------------------------------------------------------------------------------------

/** "In progress", queued and open, counted as the mission page counts them (`workMissionCounts`). */
export function openWork(rows: readonly { state: string }[]): { running: number; queued: number; open: number } {
  const n = (...states: string[]): number => rows.filter((r) => states.includes(r.state)).length;
  return { running: n("working", "delivered", "stopping", "in_review"), queued: n("queued"), open: n("open") };
}

/** The card on top (C4): the newest result recorded after `since` is the headline, then the shared fixed sentences. */
export function briefingOf(i: {
  events: readonly WorkJournalEvent[]; since: number; ready: number; questions: number; blockers: number; running: number; queued?: number; open?: number; missionsDone: readonly string[];
}): { head: string; body?: string } {
  const newest = i.events.filter((e) => e.kind === "completed" && e.ts > i.since).sort((a, b) => b.ts - a.ts)[0];
  const records = briefing({
    results: [], objectives: i.missionsDone.map((title) => ({ title })), ready: i.ready, questions: i.questions, blockers: i.blockers, running: i.running, queued: i.queued ?? 0, open: i.open ?? 0,
  }).records!;
  const rest = records === NOTHING_RECORDED ? "" : records;
  if (newest === undefined) return rest === "" ? { head: i.events.length === 0 ? NOTHING_RECORDED : "No new results" } : { head: "No new results", body: rest };
  const said = newest.text === undefined || newest.text === "" || /[.!?]$/.test(newest.text) ? newest.text : `${newest.text}.`; // agents often leave the full stop out
  const body = [said, rest].filter((s) => s !== undefined && s !== "").join(" ");
  return { head: headline(newest, { session: "", members: new Set(), rootOf: (id) => id }), ...(body !== "" ? { body } : {}) };
}
