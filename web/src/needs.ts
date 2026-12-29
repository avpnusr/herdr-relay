// [lc130] Client side of Home's `needs` push: questions, results and the running task of every session. One subscription per connection (there is no unsubscribe):
// asked each time Home is shown, which also refreshes stopped sessions, and replayed after a reconnect only while it shows. An old server answers a bare bad_request.
import { isSessionName } from "../../src/shared/budgets.ts";
import { isValidAvatarId } from "../../src/shared/members.ts";
import type { NeedsRow } from "../../src/shared/protocol.ts";
import { WORK_ASSIGN_ID_RE, WORK_ID_RE } from "../../src/shared/work.ts";
import { connection, needsHooks, replayHooks, send, signal, type Signal } from "./store.ts";

export const NEEDS_ANSWER_MS = 5_000;

/** No `rows` and no `failed` = still checking. */
export interface Needs { rows?: NeedsRow[]; failed?: true }
export const needs: Signal<Needs> = signal<Needs>({});

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000;
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const line = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 200;

function parseRow(r: unknown): NeedsRow | undefined {
  if (!isRec(r) || !isSessionName(r.session) || !count(r.asks) || !count(r.results)) return undefined;
  if (r.state !== "ok" && r.state !== "unreadable" && r.state !== "container") return undefined;
  const { askSince, resultSince, resultId, lead, running, more } = r;
  return {
    session: r.session, state: r.state, asks: r.asks, results: r.results,
    ...(time(askSince) ? { askSince } : {}),
    ...(time(resultSince) ? { resultSince } : {}),
    ...(typeof resultId === "string" && (WORK_ID_RE.test(resultId) || WORK_ASSIGN_ID_RE.test(resultId)) ? { resultId } : {}), // it goes into an address
    ...(isRec(lead) && line(lead.name) && isValidAvatarId(lead.avatar) ? { lead: { name: lead.name, avatar: lead.avatar } } : {}), // the avatar becomes a file name
    ...(isRec(running) && line(running.title) && line(running.member) ? { running: { title: running.title, member: running.member } } : {}),
    ...(more === true ? { more } : {}),
  };
}

/** A bad row is left out: its session then counts as not checked. */
export const parseNeeds = (raw: unknown): NeedsRow[] | undefined =>
  Array.isArray(raw) ? raw.map(parseRow).filter((r): r is NeedsRow => r !== undefined) : undefined;

let shown = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

const settle = (): void => { clearTimeout(timer); timer = undefined; };
const fail = (): void => { settle(); needs.set({ failed: true }); };
function await_(): void {
  settle();
  timer = setTimeout(fail, NEEDS_ANSWER_MS);
  (timer as { unref?(): void }).unref?.();
}

/** Home is shown: ask now. The returned function ends the replay after a reconnect. */
export function wantNeeds(): () => void {
  shown++;
  if (connection.get() === "up" && send({ t: "needs.sub" })) await_();
  let released = false;
  return () => { if (!released) { released = true; shown = Math.max(0, shown - 1); } };
}

replayHooks.push(() => {
  if (shown === 0) return [];
  await_();
  return [{ t: "needs.sub" }];
});
connection.subscribe(() => {
  if (connection.get() !== "down") return;
  settle();
  if (needs.get().failed) needs.set({}); // the next server may know it
});

needsHooks.msg = (raw) => {
  const rows = parseNeeds(raw);
  if (rows === undefined) return;
  settle();
  needs.set({ rows });
};
needsHooks.error = (code) => { if (code === "limit") settle(); else fail(); }; // a limited re-ask leaves the old subscription standing
needsHooks.inFlight = () => timer !== undefined;
needsHooks.reset = () => { shown = 0; settle(); needs.set({}); };
