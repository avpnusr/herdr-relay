// The model of Home [lc130]: all sessions with their counts, what needs the owner (blocked agents, then questions, then results), the search and the filters. Pure.
// Never a pane's terminal title or herdr's session folder. A session without a tree counts by the server's summary, so the totals match the sidebar.
import type { AvatarId } from "../../src/shared/members.ts";
import type { AgentStatus, NeedsRow, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { isLeadPane } from "../../src/shared/push.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { ageOf, ageText } from "./age.ts";
import { agentTotals } from "./diagverdict.ts";
import { stepText } from "./lifecycle.ts";
import { deliverablesHref, roomDecisionsHref, roomHref, tabHref, terminalsHref } from "./route.ts";
import { canStart, pendingRows, projectDirs, sortSessions } from "./sessions.ts";
import type { HomeFilter, Progress } from "./store.ts";

export type NeedKind = "blocked" | "question" | "result";
export interface NeedItem { key: string; session: string; kind: NeedKind; label: string; agent?: string; face?: AvatarId; reason: string; age?: string; href?: string; note?: string }
export interface HomeRow {
  name: string; label: string; state: SessionState; summary?: string; needs: number; waiting?: string; current?: string; project?: string; latest?: string;
  room?: string; terminals?: string; start: boolean; step?: string; note?: string; diagnostics: boolean;
}
export interface HomeModel {
  total: number; running: number; working: number;
  /** blocked agents, question and result items, waiting requests */
  needs: number;
  /** questions and results: still asked for, not available from this server, or answered */
  check: "pending" | "cannot" | "done";
  /** sessions that were not fully read (disconnected, incompatible, no readable row, a row with `more`): no all-clear with one of these */
  unchecked: number;
  /** every session was read and none of them waits (requests from assistants are not looked at) */
  clear: boolean;
  items: NeedItem[]; rows: HomeRow[]; pending: { name: string; step: string }[];
}
export interface HomeInput {
  sessions: SessionSummary[]; order: readonly string[]; trees: ReadonlyMap<string, SessionTree>; progress: ReadonlyMap<string, Progress>;
  now: number; query: string; filter: HomeFilter;
  needs?: readonly NeedsRow[]; needsFailed?: boolean;
  /** requests from assistants that wait for the owner [w114e39fb-f3]; they are listed apart, not among `items` */
  requests?: readonly { session: string; requiredAction: string | null }[];
}

const DOING: Partial<Record<AgentStatus, string>> = { blocked: "blocked", working: "working", done: "finished", idle: "idle" };
const agentName = (p: PaneNode): string => sanitizeLabel(p.agentName ?? "") || (isLeadPane(p) ? "lead" : sanitizeLabel(p.agent ?? "") || "agent");

/** The newest state change of an agent, as far as the server recorded one. */
function latestOf(panes: PaneNode[], now: number): string | undefined {
  let best: { p: PaneNode; ms: number; doing: string } | undefined;
  for (const p of panes) {
    const ms = ageOf(p, now);
    const doing = p.status === undefined ? undefined : DOING[p.status];
    if (ms !== undefined && doing !== undefined && (best === undefined || ms < best.ms)) best = { p, ms, doing };
  }
  return best === undefined ? undefined : `${agentName(best.p)} ${best.doing} · ${ageText(best.ms)}`;
}

function summaryOf(s: SessionSummary): string {
  const { working, blocked } = s.counts;
  const parts = [...(working > 0 ? [`${working} working`] : []), ...(blocked > 0 ? [`${blocked} blocked`] : [])];
  if (parts.length > 0) return parts.join(" · ");
  return Object.values(s.counts).some((n) => n > 0) ? "no agent working" : "no agents";
}

function noteOf(s: SessionSummary): string | undefined {
  if (s.state === "disconnected") return "Connection to this session was lost; the app keeps retrying.";
  if (s.state !== "incompatible") return undefined;
  const v = sanitizeLabel(s.version ?? "");
  return `Runs ${v === "" ? "a herdr version" : `herdr ${v}, which`} this app cannot read. Update herdr or restart the session with a supported version.`;
}

const KINDS: readonly NeedKind[] = ["blocked", "question", "result"];
/** The age of a server time, or undefined: the same rule as for a pane's `since`. */
const sinceAge = (since: number | undefined, now: number): number | undefined => (since === undefined ? undefined : ageOf({ since } as PaneNode, now));
const plural = (n: number, more: boolean, one: string): string => `${n}${more ? "+" : ""} ${one}${n === 1 && !more ? "" : "s"}`;

export function homeModel(o: HomeInput): HomeModel {
  const found: (NeedItem & { ms: number; agents: number })[] = [];
  const add = (item: NeedItem, ms: number | undefined, agents = 1) => found.push({ ...item, ...(ms === undefined ? {} : { age: ageText(ms) }), ms: ms ?? -1, agents });
  const check = o.needsFailed ? "cannot" : o.needs === undefined ? "pending" : "done";
  const read = new Map((check === "done" ? o.needs! : []).filter((r) => r.state === "ok").map((r) => [r.session, r]));
  let unchecked = 0;
  // a question or a result of outside work is already in the session's `asks` or `results`: one request, counted once
  const requests = (o.requests ?? []).filter((q) => {
    const row = read.get(q.session);
    return !(q.requiredAction === "owner_decision" && (row?.asks ?? 0) > 0) && !(q.requiredAction === "owner_review" && (row?.results ?? 0) > 0);
  });
  const rows = sortSessions(o.sessions, o.order).map((s): HomeRow => {
    const up = s.state === "running" || s.state === "disconnected";
    const t = up ? o.trees.get(s.name) : undefined;
    const tree = t !== undefined && t.instance !== "" ? t : undefined; // the server's empty tree says nothing
    const panes = Object.values(tree?.panes ?? {});
    const label = sanitizeLabel(s.name);
    const row = read.get(s.name);
    if (s.state === "disconnected" || s.state === "incompatible" || (check === "done" && row === undefined) || row?.more) unchecked++; // `more`: counts cut short or records skipped
    const asks = row?.asks ?? 0, results = row?.results ?? 0;
    let blocked = 0, leadBlocked = false;
    if (s.state === "running") {
      if (tree === undefined) {
        blocked = s.counts.blocked;
        if (blocked > 0) add({ key: s.name, session: s.name, kind: "blocked", label, reason: blocked === 1 ? "Blocked, waiting in the terminal" : `${blocked} agents blocked`, href: roomHref(s.name) }, undefined, blocked);
      } else {
        for (const p of panes) {
          if (p.status !== "blocked") continue;
          if (asks > 0 && isLeadPane(p)) { leadBlocked = true; continue; } // one request: it is said on the lead's question
          blocked++;
          add({ key: `${s.name}/${p.paneId}`, session: s.name, kind: "blocked", label, agent: agentName(p), reason: "Blocked, waiting in the terminal", href: tabHref(s.name, p.tabId, p.paneId) }, ageOf(p, o.now));
        }
      }
    }
    if (row !== undefined && asks + results > 0) {
      const more = row.more === true;
      const lead = row.lead === undefined ? {} : { agent: sanitizeLabel(row.lead.name), face: row.lead.avatar as AvatarId };
      const way = (href: string) => (up ? { href } : { note: s.state === "stopped" ? "Start it to answer." : "This app cannot read the session." });
      if (asks > 0) add({ key: `${s.name}?`, session: s.name, kind: "question", label, ...lead, reason: plural(asks, more, "question") + (leadBlocked ? " · also waits in the terminal" : ""), ...way(roomDecisionsHref(s.name)) }, sinceAge(row.askSince, o.now));
      if (results > 0) add({ key: `${s.name}!`, session: s.name, kind: "result", label, ...lead, reason: `${plural(results, more, "result")} to review`, ...way(row.resultId === undefined ? roomDecisionsHref(s.name) : deliverablesHref(s.name, row.resultId)) }, sinceAge(row.resultSince, o.now));
    }
    const needs = blocked + asks + results + requests.filter((q) => q.session === s.name).length;
    const running = s.state === "running" && s.counts.working > 0 ? row?.running : undefined; // with nobody working, a task never closed would show for weeks
    const step = o.progress.get(s.name)?.step;
    const starting = step !== undefined && step !== "failed";
    const dir = projectDirs(tree).dirs[0]?.split("/").filter(Boolean).at(-1);
    const latest = latestOf(panes, o.now);
    const note = noteOf(s);
    return {
      name: s.name, label, state: s.state, needs,
      ...(needs === 0 ? {} : { waiting: `${needs}${row?.more ? "+" : ""} waiting` }),
      ...(running === undefined ? {} : { current: `${sanitizeLabel(running.member)}: ${sanitizeLabel(running.title, 120)}` }),
      ...(s.state === "running" ? { summary: summaryOf(s) } : {}),
      ...(dir === undefined ? {} : { project: dir }),
      ...(latest === undefined ? {} : { latest }),
      ...(up ? { room: roomHref(s.name), terminals: terminalsHref(s.name) } : {}),
      start: canStart(s) && !starting,
      ...(starting ? { step: stepText(step) } : {}),
      ...(note === undefined ? {} : { note }),
      diagnostics: note !== undefined,
    };
  });
  const q = o.query.trim().toLowerCase();
  const byState = new Map(o.sessions.map((s) => [s.name, s]));
  const keep = (r: HomeRow): boolean =>
    o.filter === "running" ? r.state === "running" : o.filter === "working" ? r.state === "running" && byState.get(r.name)!.counts.working > 0 : o.filter === "needs" ? r.needs > 0 : true;
  return {
    total: o.sessions.length,
    running: o.sessions.filter((s) => s.state === "running").length,
    working: agentTotals(o.sessions).working,
    needs: found.reduce((n, i) => n + i.agents, requests.length),
    check, unchecked,
    clear: check === "done" && found.length === 0 && unchecked === 0,
    // blocked, questions, results; inside a kind the longest waiting first, unknown age last (equal ages keep the session order)
    items: found.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.ms - a.ms).map(({ ms: _ms, agents: _agents, ...item }) => item),
    rows: rows.filter((r) => keep(r) && (q === "" || r.label.toLowerCase().includes(q) || (r.project ?? "").toLowerCase().includes(q))),
    pending: pendingRows(o.progress, o.sessions).map((r) => ({ name: r.name, step: stepText(r.step) })),
  };
}
