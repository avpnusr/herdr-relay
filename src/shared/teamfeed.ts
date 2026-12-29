// lc64 F0: the shared team-conversation constants, entry types and closed shape guards.
// Pure and browser-safe: no fs, no process, no timers; the only imports are the browser-safe team.ts model pattern and ids.ts pane check.
import { TEAM_MODEL_RE } from "./team.ts";
import { isFailWord, type FailWord } from "./errorwords.ts";
import { isPaneId } from "../server/ids.ts";

export const THREAD_ENTRY_MAX = 4000;
export const THREAD_BUBBLE_MAX = 24_000;
export const THREAD_BLOCKS_MAX = 256;
export const THREAD_TAIL_BYTES = 4 * 1024 * 1024;
export const THREAD_PAGE_TAIL_BYTES = 16 * 1024 * 1024;
export const THREAD_ANSWER_MAX = 192 * 1024;
export const THREAD_ENTRIES = 60;
export const THREAD_SWITCHES_MAX = 10; // [lc89-s1] newest model switches kept per agent
export const THREAD_PARSER_VERSION = "p5"; // [w8869] model_change used carries set; p4 was lc90-t5a owner direction
export const FEED_FIRST_READ_BYTES = 64 * 1024 * 1024;
export const FEED_MAX_ENTRIES = 200;
export const FEED_WINDOW_MS = 24 * 3600_000;
export const FEED_ANSWER_MAX = 256 * 1024;
export const CARD_WINDOW_MS = 12 * 3600_000;
export const LINE_MAX = 1024 * 1024;
export const SCAN_SESSIONS_MAX = 8;
export const SCAN_FILES_MAX = 32;

export type ThreadEntry =
  | { k: "you"; at: number; text: string; truncated?: true }
  // [lc89-s1] error = stopReason "error"; never the error text. [lc130-f4] why = one fixed word; on the wire it travels in `failures`, beside the entries (splitFailures)
  | { k: "assistant"; at: number; text: string; truncated?: true; error?: true; why?: FailWord }
  | { k: "tool"; at: number; name: string; gist?: string }
  | { k: "msg-in"; at: number; id: string; from: string; text: string; truncated?: true }
  | { k: "msg-out"; at: number; id: string; to: string; text: string; truncated?: true };

// lc74: display-only markers from the session file (used = newer of last assistant message and last model_change, home = quota guard).
export const THREAD_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/; // [lc90-t5a] accepts LocalAI, still ASCII only
/** `set`: chosen (a model change), no reply from it yet. */
export type ThreadUsed = { provider: string; model: string; set?: true };
export type ThreadHome = { provider: string; model: string; at: number };
/** [lc89-s1] one recorded model switch; direction is present only when a marker recorded it ("owner" = changed through Relay). */
export type ThreadSwitch = { at: number; provider: string; model: string; direction?: "fallback" | "home" | "owner" };
export type ThreadMarkers = { used?: ThreadUsed; home?: ThreadHome; switches?: ThreadSwitch[]; switchesPartial?: true };

export type FeedEntry = {
  id: string;
  at: number;
  from: string;
  to?: string;
  fromPane?: string;
  toPane?: string;
  text: string;
  truncated?: true;
  state: "confirmed" | "unconfirmed" | "sent";
};

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: Rec, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isAt = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === "string";

const KEYS_YOU = new Set(["k", "at", "text", "truncated"]);
const KEYS_ASSISTANT = new Set(["k", "at", "text", "truncated", "error"]);
const KEYS_TOOL = new Set(["k", "at", "name", "gist"]);
const KEYS_IN = new Set(["k", "at", "id", "from", "text", "truncated"]);
const KEYS_OUT = new Set(["k", "at", "id", "to", "text", "truncated"]);
const KEYS_FEED = new Set(["id", "at", "from", "to", "fromPane", "toPane", "text", "truncated", "state"]);
const FEED_STATES = new Set(["confirmed", "unconfirmed", "sent"]);
const onlyKeys = (v: Rec, allowed: ReadonlySet<string>): boolean => Object.keys(v).every((k) => allowed.has(k));

/** Closed shape guard for a thread entry: extra keys, wrong types, non-finite/negative at,
 *  an unknown k or a missing required field -> false. Never reads an untrusted key as a lookup. */
export function isThreadEntry(v: unknown): v is ThreadEntry {
  try {
    if (!isRec(v) || !own(v, "k")) return false;
    const k = v.k;
    if (k === "you") {
      if (!onlyKeys(v, KEYS_YOU) || !own(v, "at") || !own(v, "text")) return false;
      if (!isAt(v.at) || !isStr(v.text) || v.text.length > THREAD_BUBBLE_MAX) return false;
      if (own(v, "truncated") && v.truncated !== true) return false;
      return true;
    }
    if (k === "assistant") {
      if (!onlyKeys(v, KEYS_ASSISTANT) || !own(v, "at") || !own(v, "text")) return false;
      if (!isAt(v.at) || !isStr(v.text) || v.text.length > THREAD_BUBBLE_MAX) return false;
      if (own(v, "truncated") && v.truncated !== true) return false;
      if (own(v, "error") && v.error !== true) return false;
      return true;
    }
    if (k === "tool") {
      if (!onlyKeys(v, KEYS_TOOL) || !own(v, "at") || !own(v, "name")) return false;
      if (!isAt(v.at) || !isStr(v.name)) return false;
      if (own(v, "gist") && !isStr(v.gist)) return false;
      return true;
    }
    if (k === "msg-in") {
      if (!onlyKeys(v, KEYS_IN) || !own(v, "at") || !own(v, "id") || !own(v, "from") || !own(v, "text")) return false;
      if (!isAt(v.at) || !isStr(v.id) || !isStr(v.from) || !isStr(v.text) || v.text.length > THREAD_ENTRY_MAX) return false;
      if (own(v, "truncated") && v.truncated !== true) return false;
      return true;
    }
    if (k === "msg-out") {
      if (!onlyKeys(v, KEYS_OUT) || !own(v, "at") || !own(v, "id") || !own(v, "to") || !own(v, "text")) return false;
      if (!isAt(v.at) || !isStr(v.id) || !isStr(v.to) || !isStr(v.text) || v.text.length > THREAD_ENTRY_MAX) return false;
      if (own(v, "truncated") && v.truncated !== true) return false;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// The marker validators read OWN keys only and return fresh literals (extra keys never leak).
const isPlainRec = (v: unknown): v is Rec => isRec(v) && Object.getPrototypeOf(v) === Object.prototype;

export function markerUsed(v: unknown): ThreadUsed | undefined {
  try {
    if (!isPlainRec(v) || !own(v, "provider") || !own(v, "model")) return undefined;
    const provider = v.provider;
    const model = v.model;
    if (typeof provider !== "string" || !THREAD_PROVIDER_RE.test(provider)) return undefined;
    if (typeof model !== "string" || !TEAM_MODEL_RE.test(model)) return undefined;
    return own(v, "set") && v.set === true ? { provider, model, set: true } : { provider, model };
  } catch {
    return undefined;
  }
}

/** [lc89-s1] strict guard for a thread switch list: non-empty, bounded, fresh literals; any bad item rejects the list. */
export function validThreadSwitches(v: unknown): ThreadSwitch[] | undefined {
  try {
    if (!Array.isArray(v) || v.length === 0 || v.length > THREAD_SWITCHES_MAX) return undefined;
    const out: ThreadSwitch[] = [];
    for (const item of v) {
      if (!isPlainRec(item) || !own(item, "at") || !own(item, "provider") || !own(item, "model")) return undefined;
      if (!isAt(item.at) || typeof item.provider !== "string" || !THREAD_PROVIDER_RE.test(item.provider)) return undefined;
      if (typeof item.model !== "string" || !TEAM_MODEL_RE.test(item.model)) return undefined;
      const sw: ThreadSwitch = { at: item.at, provider: item.provider, model: item.model };
      if (own(item, "direction")) {
        if (item.direction !== "fallback" && item.direction !== "home" && item.direction !== "owner") return undefined;
        sw.direction = item.direction;
      }
      out.push(sw);
    }
    return out;
  } catch {
    return undefined;
  }
}

export function markerHome(v: unknown): ThreadHome | undefined {
  try {
    if (!isPlainRec(v) || !own(v, "provider") || !own(v, "model") || !own(v, "at")) return undefined;
    const provider = v.provider;
    const model = v.model;
    const at = v.at;
    if (typeof provider !== "string" || !THREAD_PROVIDER_RE.test(provider)) return undefined;
    if (typeof model !== "string" || !TEAM_MODEL_RE.test(model)) return undefined;
    if (!isAt(at)) return undefined;
    return { provider, model, at };
  } catch {
    return undefined;
  }
}

/** [lc90-t5a] a model switch the Relay asked for and the agent has not applied yet; same strict shape as ThreadHome. */
export type ThreadPending = { provider: string; model: string; at: number };
export const markerPending = markerHome;

/** One pane's effective model [lc76]: `used` = confirmed model, `home` = set while on a quota fallback, `pending` = requested switch. Display only. */
export type PaneModel = { pane: string; used?: ThreadUsed; home?: ThreadHome; pending?: ThreadPending };

/** Server and client: a bad item or field is dropped alone, a repeated pane is refused, the list is capped. */
export function validPaneModels(v: unknown): PaneModel[] {
  const out: PaneModel[] = [];
  if (!Array.isArray(v)) return out;
  const seen = new Set<string>();
  for (const item of v) {
    if (out.length >= SCAN_FILES_MAX) break;
    if (!isRec(item) || !own(item, "pane") || !isPaneId(item.pane) || seen.has(item.pane)) continue;
    const used = own(item, "used") ? markerUsed(item.used) : undefined;
    const home = own(item, "home") ? markerHome(item.home) : undefined;
    const pending = own(item, "pending") ? markerPending(item.pending) : undefined;
    if (used === undefined && home === undefined && pending === undefined) continue;
    seen.add(item.pane);
    out.push({ pane: item.pane, ...(used !== undefined ? { used } : {}), ...(home !== undefined ? { home } : {}), ...(pending !== undefined ? { pending } : {}) });
  }
  return out;
}

/** Closed shape guard for a feed entry: same rules as isThreadEntry. */
export function isFeedEntry(v: unknown): v is FeedEntry {
  try {
    if (!isRec(v) || !onlyKeys(v, KEYS_FEED)) return false;
    if (!own(v, "id") || !own(v, "at") || !own(v, "from") || !own(v, "text") || !own(v, "state")) return false;
    if (!isStr(v.id) || !isAt(v.at) || !isStr(v.from) || !isStr(v.text) || v.text.length > THREAD_ENTRY_MAX) return false;
    if (!isStr(v.state) || !FEED_STATES.has(v.state)) return false;
    if (own(v, "to") && !isStr(v.to)) return false;
    if (own(v, "fromPane") && !isStr(v.fromPane)) return false;
    if (own(v, "toPane") && !isStr(v.toPane)) return false;
    if (own(v, "truncated") && v.truncated !== true) return false;
    return true;
  } catch {
    return false;
  }
}

// --- lc64 F2b: the shared pane.thread frame builder (closed, key-by-key literals) ----------

/** [lc130-f4] Which failed reply (by its time) failed for which reason. */
export type ThreadFailure = { at: number; why: FailWord };

// A page that was loaded before the server was updated checks entries key by key and drops one it does not know: the word goes beside them, in a frame key that page never reads.
function splitFailures(entries: ThreadEntry[]): { entries: ThreadEntry[]; failures?: ThreadFailure[] } {
  const failures: ThreadFailure[] = [];
  const bare = entries.map((e) => {
    if (!isRec(e) || e.k !== "assistant" || e.why === undefined) return e;
    const { why, ...rest } = e;
    failures.push({ at: e.at, why });
    return rest;
  });
  return failures.length === 0 ? { entries } : { entries: bare, failures };
}

/** The client's side of splitFailures. `failures` is untrusted: anything but a known word for a failed reply in `entries` is ignored. */
export function joinFailures(entries: ThreadEntry[], failures: unknown): ThreadEntry[] {
  if (!Array.isArray(failures) || failures.length === 0) return entries;
  const words = new Map<unknown, FailWord>();
  for (const f of failures.slice(-THREAD_ENTRIES)) if (isRec(f) && isFailWord(f.why)) words.set(f.at, f.why);
  return entries.map((e) => {
    const why = e.k === "assistant" && e.error === true ? words.get(e.at) : undefined;
    return why === undefined ? e : { ...e, why };
  });
}

export type ThreadFrame =
  | { t: "pane.thread"; session: string; pane: string; former?: string; entries: ThreadEntry[]; failures?: ThreadFailure[]; more: boolean; version: string; used?: ThreadUsed; home?: ThreadHome; switches?: ThreadSwitch[]; switchesPartial?: true }
  | { t: "pane.thread"; session: string; pane: string; former?: string; same: true; version: string };
type ThreadFrameOut = Omit<Extract<ThreadFrame, { entries: ThreadEntry[] }>, "pane" | "former"> & { pane?: string; former?: string };
type ThreadFrameSameOut = Omit<Extract<ThreadFrame, { same: true }>, "pane" | "former"> & { pane?: string; former?: string };

type ThreadBody = { entries: ThreadEntry[]; more: boolean; version: string; used?: ThreadUsed; home?: ThreadHome; switches?: ThreadSwitch[]; switchesPartial?: true } | { same: true; version: string };
function threadFrameWith(key: { pane: string } | { former: string }, session: string, a: ThreadBody): ThreadFrame {
  if ("same" in a) return { t: "pane.thread", session, ...key, same: true, version: a.version } as unknown as ThreadFrame;
  const frame: ThreadFrameOut = { t: "pane.thread", session, ...key, ...splitFailures(a.entries), more: a.more, version: a.version };
  if (a.used !== undefined) frame.used = { provider: a.used.provider, model: a.used.model, ...(a.used.set === true ? { set: true as const } : {}) };
  if (a.home !== undefined) frame.home = { provider: a.home.provider, model: a.home.model, at: a.home.at };
  const switches = a.switches !== undefined ? validThreadSwitches(a.switches) : undefined;
  if (switches !== undefined) frame.switches = switches;
  if (a.switchesPartial === true) frame.switchesPartial = true;
  return frame as ThreadFrame;
}
export function threadFrame(session: string, pane: string, a: ThreadBody): ThreadFrame {
  return threadFrameWith({ pane }, session, a);
}
export function formerThreadFrame(session: string, former: string, a: ThreadBody): ThreadFrame {
  return threadFrameWith({ former }, session, a);
}

// --- lc74: the older-messages page frame builder (closed, key-by-key literals) --------------------

export type ThreadPageFrame = { t: "pane.thread.page"; session: string; pane: string; before: number; entries: ThreadEntry[]; failures?: ThreadFailure[]; more: boolean };

export function threadPageFrame(session: string, pane: string, before: number, a: { entries: ThreadEntry[]; more: boolean }): ThreadPageFrame {
  return { t: "pane.thread.page", session, pane, before, ...splitFailures(a.entries), more: a.more };
}

// --- lc64 F3c: the shared team.messages feed frame builder (closed, key-by-key literals) ---

export type FeedFrame =
  | { t: "team.messages"; session: string; entries: FeedEntry[]; leadPane?: string; models?: PaneModel[]; version: string }
  | { t: "team.messages"; session: string; same: true; version: string };

export function feedFrame(
  session: string,
  a: { entries: FeedEntry[]; leadPane?: string; models?: PaneModel[]; version: string } | { same: true; version: string },
): FeedFrame {
  if ("same" in a) return { t: "team.messages", session, same: true, version: a.version };
  return {
    t: "team.messages", session, entries: a.entries,
    ...(a.leadPane !== undefined ? { leadPane: a.leadPane } : {}), ...(a.models !== undefined ? { models: a.models } : {}),
    version: a.version,
  };
}
