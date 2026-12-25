// "While you were away" [lc76]: per device and session, when the room was left, and what the queue RECORDED since. Pure (the store and the clock are passed in); nothing is inferred from tool calls.
import { ASSIGN_DONE_SHOWN, type AssignmentView } from "../../../src/shared/assignview.ts";
import type { AskView, QueueWaitView } from "../../../src/shared/queueview.ts";
import { mdPlain } from "../md.ts";

export const AWAY_MIN_MS = 10 * 60_000;
export const AWAY_LINES = 6;
const TEXT_MAX = 140;

type Reader = Pick<Storage, "getItem">;
type Store = Reader & Pick<Storage, "setItem">;
/** `leftAt`: when the page was last hidden or left. `from`: the start of an absence that was not read yet. */
export interface AwayMark { leftAt?: number; from?: number }

const keyOf = (session: string): string => `hw.room.away.${session}`;
const time = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

export function readAway(store: Reader, session: string): AwayMark {
  try {
    const v = JSON.parse(store.getItem(keyOf(session)) ?? "{}") as AwayMark | null;
    const leftAt = time(v?.leftAt), from = time(v?.from);
    return { ...(leftAt !== undefined ? { leftAt } : {}), ...(from !== undefined ? { from } : {}) };
  } catch { return {}; }
}
const write = (store: Store, session: string, m: AwayMark): void => { try { store.setItem(keyOf(session), JSON.stringify(m)); } catch { /* kept for this page only */ } };

export const leftAway = (store: Store, session: string, now: number): void => write(store, session, { ...readAway(store, session), leftAt: now });
export const markRead = (store: Store, session: string): void => write(store, session, {});

/** The start of the unread absence, or undefined: a first visit and a short absence show nothing; an unread one stays until it is read. */
export function cameBack(store: Store, session: string, now: number): number | undefined {
  const m = readAway(store, session);
  if (m.from !== undefined) return m.from;
  if (m.leftAt === undefined || now - m.leftAt < AWAY_MIN_MS) return undefined;
  write(store, session, { ...m, from: m.leftAt });
  return m.leftAt;
}

/** A visit of a page with its own mark [lc98-f7]: what "since your last visit" counts from. An absence under AWAY_MIN_MS (a reload) keeps the
 *  mark the visit before counted from, so it does not swallow what was new. */
export function visitSince(store: Store, key: string, now: number): number | undefined {
  const m = readAway(store, key);
  if (m.leftAt === undefined) return undefined;
  const since = now - m.leftAt < AWAY_MIN_MS ? m.from : m.leftAt;
  write(store, key, { leftAt: m.leftAt, ...(since !== undefined ? { from: since } : {}) });
  return since;
}

export interface AwayLine { role: string; text: string; more: number; ask?: true }
export interface AwayUpdates { count: number; results: number; summary: string; lines: AwayLine[]; hidden: number }

/** May an empty absence be marked read? Only if an answer that came after the return (`at` >= `to`) could read the queue: an older one says nothing about the absence. */
export const provenEmpty = (count: number | undefined, state: string | undefined, at: number | undefined, to: number): boolean =>
  count === 0 && (state === "ok" || state === "none") && at !== undefined && at >= to;

/** The asks the banner does not hold [lc90]: "While you were away" never repeats it. */
export const notInBanner = (all: readonly AskView[], banner: readonly AskView[]): AskView[] => {
  const held = new Set(banner.map((a) => `${a.id} ${a.since}`));
  return all.filter((a) => !held.has(`${a.id} ${a.since}`));
};

export const iso = (s: string): string => `\u2068${s}\u2069`; // agent text inside our sentence keeps its own direction
const clamp = (s: string): string => { const c = Array.from(mdPlain(s)); return c.length <= TEXT_MAX ? c.join("") : `${c.slice(0, TEXT_MAX - 1).join("").trimEnd()}…`; };

function doneText(a: AssignmentView): string {
  if (a.verdict === "approved") return `approved “${iso(a.title)}”`;
  if (a.verdict === "changes") return `asked for changes on “${iso(a.title)}”`;
  return a.doneSummary !== undefined ? `finished “${iso(a.title)}”: ${iso(clamp(a.doneSummary))}` : `finished “${iso(a.title)}”`;
}

/** What was recorded after `from` up to `to`: one line per agent, decisions first, then blockers, results, assignments. The server keeps only the newest done records, so this is never "everything". */
export function awayUpdates(i: { from: number; to: number; nameOf: (role: string) => string; asks?: readonly AskView[]; waits?: readonly QueueWaitView[]; assignments?: readonly AssignmentView[] }): AwayUpdates {
  const inside = (at: number | undefined): at is number => at !== undefined && at > i.from && at <= i.to;
  const newest = <T>(list: readonly T[], at: (x: T) => number | undefined): T[] => list.filter((x) => inside(at(x))).sort((a, b) => at(b)! - at(a)!);
  const all = i.assignments ?? [];
  const asks = newest(i.asks ?? [], (a) => a.since);
  const waits = newest(i.waits ?? [], (w) => w.since);
  const shown = all.filter((a) => a.state === "done");
  const done = newest(shown, (a) => a.doneAt);
  const added = newest(all.filter((a) => a.state !== "done" && !(a.worker === "lead" && a.from === "lead")), (a) => a.at);
  const items: Array<{ role: string; text: string; ask?: true }> = [
    ...asks.map((a) => ({ role: "lead", text: `asks you: “${iso(clamp(a.text))}”`, ask: true as const })),
    ...waits.map((w) => ({ role: w.worker, text: `is waiting for ${i.nameOf(w.on)}${w.text === "" ? "" : `: ${iso(clamp(w.text))}`}` })),
    ...done.map((a) => ({ role: a.worker, text: doneText(a) })),
    ...added.map((a) => ({ role: a.worker, text: a.state === "queued" ? `has a new task waiting: “${iso(a.title)}”` : `got the task “${iso(a.title)}”` })),
  ];
  // the server shows only the newest done records: if all of them are new, older new ones may be missing
  const atLeast = shown.length >= ASSIGN_DONE_SHOWN && done.length === shown.length ? "at least " : "";
  const part = (n: number, one: string, many: string, prefix = ""): string[] => (n === 0 ? [] : [`${prefix}${n} ${n === 1 ? one : many}`]);
  const summary = [
    ...part(done.filter((a) => a.verdict === undefined).length, "assignment finished", "assignments finished", atLeast),
    ...part(done.filter((a) => a.verdict === "approved").length, "review approved", "reviews approved", atLeast),
    ...part(done.filter((a) => a.verdict === "changes").length, "review asked for changes", "reviews asked for changes", atLeast),
    ...part(added.length, "new task", "new tasks"),
    ...part(asks.length, "new question for you", "new questions for you"),
    ...part(waits.length, "agent waiting", "agents waiting"),
  ].join(", ");
  const byAgent = new Map<string, AwayLine>();
  for (const x of items) {
    const key = x.role.trim().toLowerCase();
    const line = byAgent.get(key);
    if (line === undefined) byAgent.set(key, { ...x, more: 0 });
    else line.more += 1;
  }
  const lines = [...byAgent.values()];
  return { count: items.length, results: done.length, summary, lines: lines.slice(0, AWAY_LINES), hidden: Math.max(0, lines.length - AWAY_LINES) };
}
