// lc85 F1: what waits for the owner's decision, derived from what the server reports NOW (nothing is kept). Pure.
// [lc116] "This session" or all of them: the open session's questions come from its queue answer, every other session's and all results from one `work.decisions` read each (at most 16); the
// blocked agents come from the followed trees of running sessions. A gap is named (coverageOf) and never counts as "nothing waits".
import type { PaneNode, SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { leadPaneOf } from "../../../src/shared/teamnames.ts";
import type { WorkDecisionResult } from "../../../src/shared/workproto.ts";
import { paneLabel } from "../panes.ts";
import type { ReadState } from "../work/workclient.ts";
import { askKeyOf, asksFor, asksOf } from "./askview.ts";
import { personaIn } from "../members.ts";
import type { Persona } from "./personas.ts";

export const SESSIONS_READ_MAX = 16;
const NAMES_MAX = 8;

export interface Decision {
  key: string; kind: "ask" | "blocked" | "result"; session: string; pane?: string; since?: number;
  ask?: AskView; result?: WorkDecisionResult;
  lead?: { name: string; avatar: string }; // of another session's question, as its records say
  unreachable?: true; // a question whose lead pane is not certain: no answer from here
  stopped?: true; // its session has no pages to open
}
type Qa = { a: QueueAnswer; session: string } | undefined;

export interface Source {
  open: string; all: boolean;
  qa: Qa; asked: "idle" | "waiting" | "noanswer"; leadPane?: string; fed: boolean; // `fed`: the open session's feed (it names the lead pane) is there
  conn: "up" | "down"; loaded: boolean;
  sessions: readonly SessionSummary[]; trees: ReadonlyMap<string, SessionTree>;
  read: (session: string) => ReadState<"work.decisions">;
  hidden: (session: string) => ReadonlySet<string>;
}

/** The room and deliverable pages exist only for these (nav.ts). */
const live = (s: SessionSummary): boolean => s.state === "running" || s.state === "disconnected";

const rank = (s: SessionSummary, open: string): number => (s.name === open ? 0 : s.state === "running" ? 1 : 2);
const ordered = (open: string, sessions: readonly SessionSummary[]): SessionSummary[] => [...sessions].sort((a, b) => rank(a, open) - rank(b, open)); // stable: the list's order inside a rank

/** The sessions "All sessions" reads: the open one first, then running ones, then the rest, at most 16. */
export const readSessions = (open: string, sessions: readonly SessionSummary[]): string[] => ordered(open, sessions).slice(0, SESSIONS_READ_MAX).map((s) => s.name);

const byWait = (a: Decision, b: Decision): number => (a.since ?? Infinity) - (b.since ?? Infinity) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function blockedOf(session: string, trees: ReadonlyMap<string, SessionTree>): Decision[] {
  return Object.values(trees.get(session)?.panes ?? {}).filter((p) => p.status === "blocked")
    .map((p): Decision => ({ key: `blocked:${session}:${p.paneId}`, kind: "blocked", session, pane: p.paneId, ...(typeof p.since === "number" ? { since: p.since } : {}) }));
}

function questionsOf(src: Source, session: string): Decision[] {
  const one = (ask: AskView, more: Partial<Decision>): Decision => ({ key: `ask:${session === src.open ? "" : `${session}:`}${askKeyOf(ask)}`, kind: "ask", session, since: ask.since, ask, ...more });
  if (session === src.open) {
    const paired = asksFor(src.qa, session, src.trees.get(session), src.leadPane, src.hidden(session)); // all or none
    const where: Partial<Decision> = paired.length > 0 ? { pane: paired[0]!.paneId } : src.fed ? { unreachable: true } : {};
    return asksOf(src.qa, session, src.hidden(session)).map((ask) => one(ask, where));
  }
  const d = src.read(session).data;
  if (d?.state !== "ok") return [];
  const hidden = src.hidden(session);
  const certain = d.leadPane !== undefined && leadPaneOf(src.trees.get(session), session) === d.leadPane; // the server's pane AND the live tree's
  const where: Partial<Decision> = { ...(certain ? { pane: d.leadPane! } : { unreachable: true }), ...(d.lead !== undefined ? { lead: d.lead } : {}) };
  return d.asks.filter((a) => !hidden.has(askKeyOf(a))).map((ask) => one(ask, where));
}

function itemsOf(src: Source, session: string, running: boolean, read: boolean): Decision[] {
  const d = read ? src.read(session).data : undefined;
  return [
    ...(read ? questionsOf(src, session) : []),
    ...(running ? blockedOf(session, src.trees) : []),
    ...(d?.state === "ok" ? d.results.map((r): Decision => ({ key: `result:${session}:${r.id}`, kind: "result", session, result: r, ...(r.at !== undefined ? { since: r.at } : {}) })) : []),
  ].sort(byWait);
}

/** The items in display order: the open session first, then the sessions by their longest-waiting item; inside one the longest-waiting first. */
export function decisionsOf(src: Source): Decision[] {
  const read = new Set(src.all ? readSessions(src.open, src.sessions) : [src.open]);
  const listed = src.all ? src.sessions : src.sessions.filter((s) => s.name === src.open);
  const groups = listed.map((s) => {
    const items = itemsOf(src, s.name, s.state === "running", read.has(s.name));
    return { session: s.name, items: live(s) ? items : items.map((d): Decision => ({ ...d, stopped: true })) };
  }).filter((g) => g.items.length > 0);
  const first = (g: { session: string; items: Decision[] }): number => (g.session === src.open ? -Infinity : g.items[0]!.since ?? Infinity);
  return groups.sort((a, b) => first(a) - first(b) || (a.session < b.session ? -1 : 1)).flatMap((g) => g.items);
}

export function groupsOf(items: readonly Decision[]): { session: string; items: Decision[] }[] {
  const out: { session: string; items: Decision[] }[] = [];
  for (const d of items) {
    if (out.at(-1)?.session !== d.session) out.push({ session: d.session, items: [] });
    out.at(-1)!.items.push(d);
  }
  return out;
}

/** Blocked agents of the running sessions that "This session" does not show. */
export const othersBlocked = (src: Source): number => src.sessions.reduce((n, s) => n + (s.name !== src.open && s.state === "running" ? blockedOf(s.name, src.trees).length : 0), 0);

export interface CoverageLine { session?: string; text: string; retry?: true }
export interface Coverage { state: "loading" | "complete" | "gaps"; head: string; lines: CoverageLine[]; sessions: number }

/** One read session: is it still loading, and what of it could not be read. */
function gapsOf(src: Source, s: SessionSummary): { loading: boolean; lines: CoverageLine[] } {
  const mine = s.name === src.open;
  const lines: CoverageLine[] = [];
  const gap = (text: string, more: Partial<CoverageLine> = {}): void => { lines.push({ session: s.name, text, ...more }); };
  if (s.state === "disconnected" || s.state === "incompatible" || (s.state === "running" && (src.trees.get(s.name)?.instance ?? "") === "")) gap("its agents cannot be read right now.");
  const r = src.read(s.name), d = r.data;
  const q = mine && src.qa?.session === s.name ? src.qa.a : undefined;
  const queueFailed = mine && (src.asked === "noanswer" || (q !== undefined && q.state !== "ok" && q.state !== "none"));
  const loading = r.phase === "loading" || (mine && q === undefined && !queueFailed); // after a reconnect the data is the old one
  if (d?.state === "container") { gap("container session. Only its blocked agents can be read."); return { loading, lines }; }
  if (queueFailed || r.error !== undefined || d?.state === "unreadable") gap("its records could not be read.", { retry: true });
  if (d?.notice !== undefined) gap("some records were skipped, so something may be missing.");
  if (d?.state === "ok") {
    // The open session's questions come from its queue answer: all of them, or none when its lead is not there (then the read's count stands). No answer yet: loading, nothing is claimed.
    const n = mine && (q === undefined || (q.asks?.length ?? 0) > 0) ? 0 : d.unpaired ?? 0;
    if (n > 0) gap(`${n} open question${n === 1 ? "" : "s"} cannot be shown, its lead is not there.`);
    if (d.more === true) gap(`not every item is shown. ${live(s) ? "Open the session" : "Start the session and open it"} for the rest.`);
  }
  return { loading, lines };
}

/** May an empty list be claimed, and what stands against it. "This session" looks at the open one only. */
export function coverageOf(src: Source): Coverage {
  const listed = src.all ? ordered(src.open, src.sessions) : src.sessions.filter((s) => s.name === src.open);
  const read = listed.slice(0, SESSIONS_READ_MAX).map((s) => gapsOf(src, s));
  const loading = read.filter((r) => r.loading).length;
  const lines = read.flatMap((r) => r.lines);
  const over = listed.slice(SESSIONS_READ_MAX).map((s) => s.name);
  if (over.length > 0) {
    const names = over.slice(0, NAMES_MAX).join(", ") + (over.length > NAMES_MAX ? ` and ${over.length - NAMES_MAX} more` : "");
    lines.push({ text: `${over.length} more session${over.length === 1 ? " is" : "s are"} not read: ${names}.` });
  }
  const online = src.conn === "up" && src.loaded && listed.length > 0; // offline: what is shown is old
  const whole = online ? read.filter((r) => !r.loading && r.lines.length === 0).length : 0;
  const out = (state: Coverage["state"], head: string): Coverage => ({ state, head, lines, sessions: listed.length });
  if (online && loading > 0) return out("loading", `Reading sessions: ${read.length - loading} of ${read.length}.`);
  if (online && lines.length === 0) return out("complete", listed.length === 1 ? "The session was read." : `All ${listed.length} sessions were read.`);
  return out("gaps", `${whole} of ${listed.length} session${listed.length === 1 ? " was" : "s were"} read completely.`);
}

/** The header link: what of this session waits plus every running session's blocked agents; `+` after a failed or incomplete read (never while loading), `(?)` when only that stands. Undefined: no link. */
export function headerOf(src: Source): { label: string; all: boolean } | undefined {
  const here = { ...src, all: false };
  const elsewhere = othersBlocked(here);
  const n = decisionsOf(here).length + elsewhere;
  const gap = coverageOf(here).lines.length > 0;
  if (n === 0 && !gap && src.sessions.length <= 1) return undefined;
  const count = n > 0 ? `${n}${gap ? "+" : ""}` : gap ? "?" : "";
  return { label: count === "" ? "Decision inbox" : `Decision inbox (${count})`, all: elsewhere > 0 };
}

/** What the tap guard watches: anything that moves a button or puts one under the finger. */
export const guardKey = (items: readonly Decision[], known: boolean, all = false, gaps = 0, others = false): string | undefined =>
  items.length === 0 ? undefined : [known, all, gaps, others, ...items.map((d) => `${d.key}:${d.pane ?? ""}:${d.unreachable === true}`)].join();

/** Who an item is from. A question is the lead's; a blocked agent nobody has a persona for keeps its pane's name. */
export function whoOf(kind: Decision["kind"], persona: Persona | undefined, pane: PaneNode | undefined, session?: string): { persona: Persona; name: string } {
  const p = persona ?? (kind === "ask" ? personaIn(session, "lead") : undefined);
  return p !== undefined ? { persona: p, name: p.name } : { persona: personaIn(undefined, undefined), name: pane === undefined ? "agent" : paneLabel(pane) };
}
