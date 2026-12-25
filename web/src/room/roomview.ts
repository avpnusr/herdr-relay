// The pure view model of the Team Room roster [lc62 A4]: one card per agent pane, built only from data herdr, the queue and the timeline already give. Nothing is guessed (no task from terminal text, no dependency without a declared wait).
import type { DrawerTab } from "./DrawerHeader.tsx";
import { roleLabel } from "./rolelabel.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import { promptAllowed } from "../../../src/shared/prompt.ts";
import { cardState, type CardState as CardTruth, type CardVariant } from "../../../src/shared/cardstate.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { QueueAnswer, RoleFact, WorkerStatus } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { isLeadPane } from "../../../src/shared/push.ts";
import { ageOf, ageText } from "../age.ts";
import { attentionItems, DONE_WINDOW_MS } from "../attention.ts";
import { lastMessageOf, type LastMessage } from "../lastmessage.ts";
import { isAgentPane } from "../panes.ts";
import { PERSONAS, fixedIndex, type Persona } from "./personas.ts";
import { memberOf, personaIn, roleIn } from "../members.ts";
import { isWaitLive } from "./waitlive.ts";
import { mdPlain } from "../md.ts";
import type { AskView } from "../../../src/shared/queueview.ts";
import type { PaneAsk } from "./askview.ts";

export type CardState = "working" | "input" | "waiting" | "idle" | "done" | "blocked" | "paused" | "unknown"; // herdr has no error state; `input` is kept for later; `queued` is retired [lc67 D3b]
/** `cs` is the truth table result (shared cardState); `state` is DERIVED from it in ONE table (STATE_OF), so the app has one truth. */
/** `roleName`: the role label the team record gives this member [lc94]; absent = roleLabel(role). */
export interface Card { roleName?: string; paneId: string; session: string; persona: Persona; role: string; state: CardState; cs: CardTruth; label: string; status?: AgentStatus; agent?: string; task?: string; waiting?: { on: string; text: string; since: number }; sinceMs?: number; model?: string }
export interface Wait { worker: string; on: string; text: string; since: number }

const ROLE_MAX = 32;
const MIN = 60_000;

/** The role of an agent pane: its sanitized, markup-free, clamped agentName; an unnamed agent is the lead (the rule of isLeadPane, accepted and documented). */
function roleOf(p: PaneNode): string {
  const raw = typeof p.agentName === "string" ? p.agentName : "";
  if (raw === "") return "lead";
  return sanitizeLabel(raw).replace(/[<>]/g, "").trim().slice(0, ROLE_MAX) || "agent";
}

function paneStatus(p: PaneNode): WorkerStatus {
  return p.status === "blocked" || p.status === "done" || p.status === "working" || p.status === "idle" ? p.status : "unknown";
}

/** The card state of each truth-table variant: the ONE table (the legacy 9 values are pinned by the hero, the sidebar dots, the avatar halo and the chips). */
export const STATE_OF: Readonly<Record<CardVariant, CardState>> = { working: "working", finished: "done", waiting: "waiting", needs: "blocked", paused: "paused", idle: "idle", unknown: "unknown" };

/** Role names meet by lower-case and trimmed text: the card role is a sanitized agent name, the queue's roles are its own (ROLE_RE). */
const roleKey = (r: string): string => r.trim().toLowerCase();

const liveWait = (waits: readonly Wait[], role: string, now: number): Wait | undefined =>
  waits.find((w) => typeof w.worker === "string" && roleKey(w.worker) === role && isWaitLive(w, now));

/** The facts a card is built from besides the pane: assignments, role start facts, the reported-done and provider-pause lookups, the `today` timeline. All optional; nothing there degrades to the herdr status. */
export interface CardFacts {
  assigns?: readonly AssignmentView[]; roles?: readonly RoleFact[];
  reportedDone?: (paneId: string) => { task: string; at: number } | undefined;
  pausedUntil?: (model: string | undefined) => number | undefined;
  timeline?: TimelineAnswer;
  /** this lead pane waits for an answer (askingLeads): its card is `input` */
  asks?: (paneId: string) => boolean;
}

/** The model of the latest bar of the role's lane(s) in this session's group. */
function modelOf(t: TimelineAnswer | undefined, session: string, role: string): string | undefined {
  let best: { e: number; model?: string } | undefined;
  for (const l of t?.lanes ?? []) {
    if (l.group !== session || l.role !== role) continue;
    for (const b of l.bars) if (best === undefined || b.e > best.e) best = b;
  }
  return best?.model;
}

/** The agent panes of a session in the room's order (the lead and the fixed roles first), each with its role. */
function orderedAgents(tree: SessionTree): { p: PaneNode; role: string }[] {
  const rank = (role: string): number => { const i = fixedIndex(role); return i < 0 ? PERSONAS.length : i; };
  return Object.values(tree.panes)
    .filter((p) => p.agent !== undefined)
    .map((p) => { const role = roleOf(p); return { p, role, rank: rank(role) }; })
    .sort((x, y) => x.rank - y.rank || x.p.paneId.localeCompare(y.p.paneId, undefined, { numeric: true }));
}

/** paneId -> the person of that agent pane: the ONE mapping of the app (room cards, pane headers); `taken` grows in output order, so two agents never share a spare. */
export function personasOf(tree: SessionTree): Map<string, Persona> {
  const agents = orderedAgents(tree);
  const taken = new Set<string>(agents.flatMap(({ role }) => memberOf(tree.name, role)?.avatar ?? [])); // chosen faces are not handed out again [lc94]
  const out = new Map<string, Persona>();
  for (const { p, role } of agents) {
    const persona = personaIn(tree.name, role, taken);
    taken.add(persona.file);
    out.set(p.paneId, persona);
  }
  return out;
}

/** Assignments with a lower-case worker (the queue's roles are lower-case already: a copy only when one is not). Dependencies look at the whole list, so every worker is matched the same way. */
const keyedAssigns = (list: readonly AssignmentView[]): AssignmentView[] =>
  list.map((x) => (x !== null && typeof x === "object" && typeof x.worker === "string" && roleKey(x.worker) !== x.worker ? { ...x, worker: roleKey(x.worker) } : x));

export function buildCards(a: { tree: SessionTree; queue?: QueueAnswer; waits?: ReadonlyArray<Wait>; now: number; timeline?: TimelineAnswer; facts?: CardFacts }): Card[] {
  const agents = orderedAgents(a.tree);
  const personas = personasOf(a.tree);
  const q = a.queue?.state === "ok" ? a.queue : undefined;
  const f = a.facts;
  const listOf = <T,>(v: readonly T[] | undefined): readonly T[] => (Array.isArray(v) ? v : []); // a wire value that is no list is no facts
  const assigns = keyedAssigns(listOf(f?.assigns ?? q?.assignments));
  const roles = listOf(f?.roles ?? q?.roles).filter((x) => x !== null && typeof x === "object" && typeof x.role === "string");
  const timeline = f?.timeline ?? a.timeline;
  return agents.map(({ p, role }): Card => {
    const persona = personas.get(p.paneId) ?? personaIn(a.tree.name, role);
    const roleName = memberOf(a.tree.name, role)?.role;
    const key = roleKey(role);
    const w = q?.workers.find((x) => roleKey(x.worker) === key);
    const wait = liveWait(a.waits ?? [], key, a.now);
    const fact = roles.find((x) => roleKey(x.role) === key);
    const task = w?.relaunched === true ? undefined : w?.running?.task; // the pane was relaunched after the brief was sent: the running entry is no longer what it works on
    const model = modelOf(timeline, a.tree.name, role);
    const reported = f?.reportedDone?.(p.paneId);
    const until = f?.pausedUntil?.(model);
    const truth = cardState({
      status: paneStatus(p), now: a.now, role: key, assigns,
      ...(task !== undefined ? { runningTask: task } : {}),
      ...(wait !== undefined ? { wait } : {}),
      ...(fact?.started !== undefined ? { relaunchedAt: fact.started } : {}),
      ...(fact?.workedAt !== undefined ? { startedAt: fact.workedAt } : {}),
      ...(reported !== undefined ? { reportedDone: reported } : {}),
      ...(until !== undefined ? { providerPausedUntil: until } : {}),
      ...(p.since !== undefined ? { since: p.since } : {}),
      doneWindowMs: DONE_WINDOW_MS,
    });
    const asks = f?.asks?.(p.paneId) === true; // a lead that waits for the owner's answer is `input` whatever herdr says (done or idle) ...
    const cs = asks ? { ...truth, bucket: "needs" as const } : truth; // ... and counts under "Needs me" [lc85]
    const state: CardState = asks ? "input" : STATE_OF[cs.variant];
    const waiting = cs.variant === "waiting" && cs.waitingFor?.via === "wait" ? { on: cs.waitingFor.role, text: cs.waitingFor.text ?? "", since: cs.waitingFor.since } : undefined; // a declared wait only (the card's own words); a dependency shows through `cs`
    return {
      paneId: p.paneId, session: a.tree.name, persona, role, state, cs, label: persona.name,
      ...(roleName !== undefined ? { roleName } : {}),
      ...(p.status !== undefined ? { status: p.status } : {}), // the raw herdr status and agent kind: the message gate reads them, not the derived `state`
      ...(typeof p.agent === "string" ? { agent: p.agent } : {}),
      ...(task !== undefined ? { task } : {}),
      ...(waiting !== undefined ? { waiting } : {}),
      ...(typeof p.since === "number" && Number.isFinite(p.since) && p.since >= 0 && p.since <= a.now ? { sinceMs: p.since } : {}),
      ...(model !== undefined ? { model } : {}),
    };
  });
}


/** Who a waiting card waits for: the declared wait's target, else the role of the open dependency. */
export const waitingOn = (c: Card): string | undefined => c.waiting?.on ?? c.cs.waitingFor?.role;

const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
/** The status words [lc94], shared by statusLabel and roomchip.ts. A member without a running agent has no card: Offline, Joining and Leaving are in sidebarteam.ts. */
export const idleWord = (c: Card): string => (c.cs.assigned === true ? "Assigned, not started" : "Available");
export const blockedUntil = (c: Card): string => (c.cs.paused === undefined ? "Blocked" : `Blocked until ${hhmm(c.cs.paused.until)}`);

/** The status line of a card: "Working for 12 min", "Finished 4 min ago" (under a minute reads as 1 min), "Waiting for <the role's label>". */
export function statusLabel(c: Card, now: number): string {
  const mins = c.sinceMs === undefined ? undefined : ageText(Math.max(MIN, now - c.sinceMs));
  switch (c.state) {
    case "working": return mins === undefined ? "Working" : `Working for ${mins}`;
    case "done": return mins === undefined ? "Finished" : `Finished ${mins} ago`;
    case "waiting": { const on = waitingOn(c); return on === undefined ? "Waiting" : `${c.cs.stuck === true ? "Blocked, waiting" : "Waiting"} for ${roleLabel(roleIn(c.session, on))}`; }
    case "blocked": case "input": return "Waiting for input";
    case "paused": return blockedUntil(c);
    case "idle": return idleWord(c);
    case "unknown": return "Unknown";
  }
}

// ---- the hero [lc62 C2] ----
export interface HeroItem {
  session: string; paneId: string; kind: "blocked" | "done" | "ask" | "review"; ask?: AskView;
  /** A recorded result that waits for the owner's approval [lc98-f8]; it has no pane of its own. */
  review?: { id: string; title: string; href: string; member: { name: string; avatar: string }; /** a reviewer asked for changes: the owner decides [lc98-f10] */ changes?: true };
}

const TEAM_ROLES: ReadonlySet<string> = new Set([...PERSONAS.map((x) => x.role), "builder"]);
const byPaneId = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });

const isTeamTree = (agents: readonly PaneNode[]): boolean => agents.some((p) => typeof p.agentName === "string" && TEAM_ROLES.has(p.agentName));

/**
 * The lead panes that wait for the owner's answer [lc67 fx9]: a team tree, a lead (isLeadPane) that is idle or done, and its REAL last message (`last`, the text the briefing quotes) ends with a question.
 * No time window: it holds until the lead works again (a reply makes it work; its next finish is judged by its next message). A text that is not loaded (loading, none, empty) is no claim.
 * Limit: a request without a question mark is invisible here (the explicit `herdr-queue ask` protocol covers it).
 */
export function askingLeads(tree: SessionTree, last?: ReadonlyMap<string, LastMessage>): Set<string> {
  const out = new Set<string>();
  const agents = Object.values(tree.panes).filter(isAgentPane);
  if (last === undefined || !isTeamTree(agents)) return out;
  for (const p of agents) {
    if ((p.status !== "done" && p.status !== "idle") || !isLeadPane(p)) continue;
    const m = lastMessageOf(last, tree.name, p.paneId);
    if (m?.status === "ok" && m.text !== "" && endsAsking(m.text)) out.add(p.paneId);
  }
  return out;
}

const sinceOf = (p: PaneNode): number => (typeof p.since === "number" && Number.isFinite(p.since) ? p.since : 0);

/**
 * What needs you in a session. A tree that is not a team (no agent named like a team role) keeps the old rule (attentionItems). In a team: every blocked agent of any role,
 * then the LEAD that finished within the done window, or that waits for an answer (askingLeads: no window); a finished worker is never an item. `isLeadPane` counts an agent with no herdr name as the lead, so an unnamed
 * hand-started agent in a team session takes the hero when done (accepted, listed under Known limits).
 */
function heroBase(tree: SessionTree, now: number, doneWindowMs: number, last?: ReadonlyMap<string, LastMessage>): HeroItem[] {
  const agents = Object.values(tree.panes).filter(isAgentPane);
  if (!isTeamTree(agents)) {
    return attentionItems([tree], { doneWindowMs, now }).map((i) => ({ session: tree.name, paneId: i.pane.paneId, kind: i.pane.status === "blocked" ? "blocked" : "done" }));
  }
  const blocked = agents.filter((p) => p.status === "blocked").sort((a, b) => byPaneId(a.paneId, b.paneId));
  const asking = askingLeads(tree, last);
  const done = agents
    .filter((p) => {
      if (asking.has(p.paneId)) return true;
      if (p.status !== "done" || !isLeadPane(p)) return false;
      const age = ageOf(p, now); // no valid `since`: not listed
      return age !== undefined && age <= doneWindowMs;
    })
    .sort((a, b) => sinceOf(b) - sinceOf(a) || byPaneId(a.paneId, b.paneId)); // newest finished first
  return [...blocked, ...done].map((p) => ({ session: tree.name, paneId: p.paneId, kind: p.status === "blocked" ? "blocked" : "done" }));
}

/**
 * The hero with the owner's asks [lc67 p5]: first the asks (newest first, ties by id), then blocked, then done. An ask whose pane is not an agent pane of the tree is dropped; an ask on a lead
 * replaces that lead's own `done` item (the finish window or the fx9 question: ONE item per need; a blocked lead keeps its blocked item too). Without asks the result is heroBase's, unchanged.
 */
export function heroItems(tree: SessionTree, now: number, doneWindowMs: number = DONE_WINDOW_MS, last?: ReadonlyMap<string, LastMessage>, asks: readonly PaneAsk[] = []): HeroItem[] {
  const live = asks.filter((a) => Object.hasOwn(tree.panes, a.paneId) && isAgentPane(tree.panes[a.paneId]));
  const base = heroBase(tree, now, doneWindowMs, last);
  if (live.length === 0) return base;
  const asked = new Set(live.map((a) => a.paneId));
  const items = [...live].sort((a, b) => b.ask.since - a.ask.since || (a.ask.id < b.ask.id ? -1 : a.ask.id > b.ask.id ? 1 : 0)).map((a): HeroItem => ({ session: tree.name, paneId: a.paneId, kind: "ask", ask: a.ask }));
  return [...items, ...base.filter((i) => !(i.kind === "done" && asked.has(i.paneId)))];
}

const HEAD_MAX = 160;
const REST_MAX = 4000;
/** At most `n` UTF-16 units, never ending in half of a surrogate pair, `…` when cut. */
function clampText(s: string, n: number): string {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return `${s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n)}…`;
}
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const paragraphsOf = (text: string): string[] =>
  String(text).replace(LONE_SURROGATE, "\ufffd").replace(/\r\n/g, "\n").split(/\n[ \t\f\v]*\n/).map((x) => x.trim()).filter((x) => x !== "");
/** The index of the LAST paragraph that ends with `?` or `？`, or -1. */
const lastQuestion = (paras: readonly string[]): number => { for (let i = paras.length - 1; i >= 0; i--) if (/[?？]$/.test(mdPlain(paras[i]))) return i; return -1; };
/** True when the paragraph questionOf picks really is a question (a cut headline loses its `?`). */
export const hasQuestion = (text: string): boolean => lastQuestion(paragraphsOf(text)) >= 0;
/** The message ENDS with a question: its last paragraph does (an earlier question followed by a closing note is no open question). */
const endsAsking = (text: string): boolean => { const p = paragraphsOf(text); return p.length > 0 && lastQuestion(p) === p.length - 1; };

/** The question of an agent's last message: the LAST paragraph that ends with `?` (else the last paragraph) as a one-line headline, the other paragraphs as `rest`. Data only; never throws. */
export function questionOf(text: string): { headline: string; rest: string } {
  const paras = paragraphsOf(text);
  if (paras.length === 0) return { headline: "", rest: "" };
  const q = lastQuestion(paras);
  const at = q >= 0 ? q : paras.length - 1;
  const cand = paras[at];
  const line = mdPlain(cand);
  const headline = clampText(line, HEAD_MAX);
  const others = paras.filter((_, i) => i !== at);
  const rest = line.length > HEAD_MAX ? [cand, ...others] : others; // a cut headline loses nothing: the full candidate leads the rest
  return { headline, rest: clampText(rest.join("\n\n"), REST_MAX) };
}

export type HeroView =
  | { kind: "terminal"; name: string; headline: string }
  | { kind: "reply"; name: string; headline: string; rest: string; hasQuestion: boolean; quick: string[] };

/** What the hero shows for one item: a blocked agent only asks you to open the terminal (replies to an approval are refused, so no reply and no quick replies); a finished one shows its question. */
export function heroView(item: HeroItem, last: ReadonlyMap<string, LastMessage>, quick: readonly string[], name: string): HeroView {
  if (item.kind === "ask" && item.ask !== undefined) return { kind: "reply", name, headline: item.ask.text, rest: "", hasQuestion: true, quick: [...(item.ask.options ?? [])] }; // the lead's own words and options; saved replies are not mixed in
  if (item.kind === "blocked") return { kind: "terminal", name, headline: "Waiting for your approval in the terminal" };
  if (item.review !== undefined) return { kind: "reply", name, headline: item.review.title, rest: "", hasQuestion: false, quick: [] };
  const m = lastMessageOf(last, item.session, item.paneId);
  if (m?.status === "ok" && m.text !== "") {
    const q = questionOf(m.text);
    if (q.headline !== "") return { kind: "reply", name, headline: q.headline, rest: q.rest, hasQuestion: hasQuestion(m.text), quick: [...quick] };
  }
  return { kind: "reply", name, headline: `Reply to ${name}`, rest: "", hasQuestion: false, quick: [...quick] };
}

/** The text of the delivery toast. */
export const toastText = (label: string): string => `Sent to ${sanitizeLabel(label)}`;

/** How the hero lets the owner answer: a blocked agent only has the terminal; a finished one has the inline composer, or the chat sheet on a phone. */
export const chatMode = (narrow: boolean, item: HeroItem): "inline" | "chat" | "terminal" => (item.kind === "blocked" ? "terminal" : narrow ? "chat" : "inline");

/** The Message action: a running session, a pane that is still there, and the one shared prompt gate (idle/done; working only for a pi agent). Blocked and unknown never. */
export const canMessage = (card: Card | undefined, sessionRunning: boolean): boolean => sessionRunning && card !== undefined && promptAllowed(card.status, card.agent);

/** Which tab a click inside a card asks for [lc74 T9b]: the task block Overview, the activity block Activity, everything else (and the keyboard) Conversation. */
export const cardTab = (target: unknown): DrawerTab => {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return el?.closest?.(".r-task") != null ? "overview" : el?.closest?.(".r-act") != null ? "activity" : "conversation";
};

/** The hint under the composer of a working agent: neutral, no promise it is read at once (pi reads it after the current step). */
export const workingHint = (label: string, status: AgentStatus | undefined, agent: string | undefined): string | undefined =>
  status === "working" && agent === "pi" ? `${sanitizeLabel(label)} is working. Your message is queued and read after its current step.` : undefined;
