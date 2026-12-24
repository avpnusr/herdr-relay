// lc85 F1: what waits for the owner's decision, derived from what the server reports NOW (nothing is kept): the open asks of the OPEN session (only that queue answer is here) and the
// blocked agents of every running session (their trees are followed). Longest waiting first. Pure.
import type { PaneNode, SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { paneLabel } from "../panes.ts";
import { askKeyOf, asksFor, asksOf } from "./askview.ts";
import { personaIn } from "../members.ts";
import type { Persona } from "./personas.ts";

export interface Decision { key: string; kind: "ask" | "blocked"; session: string; pane?: string; since?: number; ask?: AskView }
type Qa = { a: QueueAnswer; session: string } | undefined;

export function decisionsOf({ session, qa, leadPane, trees, sessions, hidden }: { session: string; qa: Qa; leadPane?: string; trees: ReadonlyMap<string, SessionTree>; sessions: readonly SessionSummary[]; hidden?: ReadonlySet<string> }): Decision[] {
  const paired = asksFor(qa, session, trees.get(session), leadPane, hidden); // all or none: without a known lead pane the question is still shown, with no answer and no conversation
  const asks = asksOf(qa, session, hidden).map((ask): Decision => ({ key: `ask:${askKeyOf(ask)}`, kind: "ask", session, since: ask.since, ask, ...(paired.length > 0 ? { pane: paired[0]!.paneId } : {}) }));
  const blocked = sessions.filter((s) => s.state === "running").flatMap((s) => Object.values(trees.get(s.name)?.panes ?? {})
    .filter((p) => p.status === "blocked")
    .map((p): Decision => ({ key: `blocked:${s.name}:${p.paneId}`, kind: "blocked", session: s.name, pane: p.paneId, ...(typeof p.since === "number" ? { since: p.since } : {}) })));
  return [...asks, ...blocked].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** May an empty (or complete) list be claimed? Only on a live connection with a readable answer of this session, the open session running and a real tree of every running session. */
export const inboxKnown = ({ qa, session, asked, conn, loaded, sessions, trees }: { qa: Qa; session: string; asked: "idle" | "waiting" | "noanswer"; conn: "up" | "down"; loaded: boolean; sessions: readonly SessionSummary[]; trees: ReadonlyMap<string, SessionTree> }): boolean =>
  conn === "up" && asked !== "noanswer" && qa?.session === session && (qa.a.state === "ok" || qa.a.state === "none")
  && loaded && sessions.some((s) => s.name === session && s.state === "running")
  && sessions.every((s) => s.state !== "running" || (trees.get(s.name)?.instance ?? "") !== "");

/** What the tap guard watches: anything that moves a button or puts one under the finger. */
export const guardKey = (items: readonly Decision[], known: boolean): string | undefined =>
  items.length === 0 ? undefined : [known, ...items.map((d) => `${d.key}:${d.pane ?? ""}`)].join();

/** Who an item is from. A question is the lead's; a blocked agent nobody has a persona for keeps its pane's name. */
export function whoOf(kind: Decision["kind"], persona: Persona | undefined, pane: PaneNode | undefined, session?: string): { persona: Persona; name: string } {
  const p = persona ?? (kind === "ask" ? personaIn(session, "lead") : undefined);
  return p !== undefined ? { persona: p, name: p.name } : { persona: personaIn(undefined, undefined), name: pane === undefined ? "agent" : paneLabel(pane) };
}
