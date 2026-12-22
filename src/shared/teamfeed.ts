// lc64 F0: the shared team-conversation constants, entry types and closed shape guards.
// Pure and browser-safe: no fs, no process, no timers; the only imports are the browser-safe team.ts model pattern and ids.ts pane check.
import { TEAM_MODEL_RE } from "./team.ts";
import { isPaneId } from "../server/ids.ts";

export const THREAD_ENTRY_MAX = 4000;
export const THREAD_BUBBLE_MAX = 24_000;
export const THREAD_BLOCKS_MAX = 256;
export const THREAD_TAIL_BYTES = 4 * 1024 * 1024;
export const THREAD_PAGE_TAIL_BYTES = 16 * 1024 * 1024;
export const THREAD_ANSWER_MAX = 192 * 1024;
export const THREAD_ENTRIES = 60;
export const THREAD_PARSER_VERSION = "p3";
export const FEED_FIRST_READ_BYTES = 64 * 1024 * 1024;
export const FEED_MAX_ENTRIES = 200;
export const FEED_WINDOW_MS = 24 * 3600_000;
export const FEED_ANSWER_MAX = 256 * 1024;
export const CARD_WINDOW_MS = 12 * 3600_000;
export const LINE_MAX = 1024 * 1024;
export const SCAN_SESSIONS_MAX = 8;
export const SCAN_FILES_MAX = 32;

export type ThreadEntry =
  | { k: "you" | "assistant"; at: number; text: string; truncated?: true }
  | { k: "tool"; at: number; name: string; gist?: string }
  | { k: "msg-in"; at: number; id: string; from: string; text: string; truncated?: true }
  | { k: "msg-out"; at: number; id: string; to: string; text: string; truncated?: true };

// lc74: display-only markers from the session file (used = last assistant message, home = quota guard).
export const THREAD_PROVIDER_RE = /^[a-z0-9-]{1,40}$/;
export type ThreadUsed = { provider: string; model: string };
export type ThreadHome = { provider: string; model: string; at: number };
export type ThreadMarkers = { used?: ThreadUsed; home?: ThreadHome };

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

const KEYS_TEXT = new Set(["k", "at", "text", "truncated"]);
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
    if (k === "you" || k === "assistant") {
      if (!onlyKeys(v, KEYS_TEXT) || !own(v, "at") || !own(v, "text")) return false;
      if (!isAt(v.at) || !isStr(v.text) || v.text.length > THREAD_BUBBLE_MAX) return false;
      if (own(v, "truncated") && v.truncated !== true) return false;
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
    return { provider, model };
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

/** One pane's effective model [lc76]: `used` = last assistant message, `home` = set while on a quota fallback. Display only. */
export type PaneModel = { pane: string; used?: ThreadUsed; home?: ThreadHome };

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
    if (used === undefined && home === undefined) continue;
    seen.add(item.pane);
    out.push({ pane: item.pane, ...(used !== undefined ? { used } : {}), ...(home !== undefined ? { home } : {}) });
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

export type ThreadFrame =
  | { t: "pane.thread"; session: string; pane: string; entries: ThreadEntry[]; more: boolean; version: string; used?: ThreadUsed; home?: ThreadHome }
  | { t: "pane.thread"; session: string; pane: string; same: true; version: string };

export function threadFrame(
  session: string,
  pane: string,
  a: { entries: ThreadEntry[]; more: boolean; version: string; used?: ThreadUsed; home?: ThreadHome } | { same: true; version: string },
): ThreadFrame {
  if ("same" in a) return { t: "pane.thread", session, pane, same: true, version: a.version };
  const frame: Extract<ThreadFrame, { entries: ThreadEntry[] }> = { t: "pane.thread", session, pane, entries: a.entries, more: a.more, version: a.version };
  if (a.used !== undefined) frame.used = { provider: a.used.provider, model: a.used.model };
  if (a.home !== undefined) frame.home = { provider: a.home.provider, model: a.home.model, at: a.home.at };
  return frame;
}

// --- lc74: the older-messages page frame builder (closed, key-by-key literals) --------------------

export type ThreadPageFrame = { t: "pane.thread.page"; session: string; pane: string; before: number; entries: ThreadEntry[]; more: boolean };

export function threadPageFrame(session: string, pane: string, before: number, a: { entries: ThreadEntry[]; more: boolean }): ThreadPageFrame {
  return { t: "pane.thread.page", session, pane, before, entries: a.entries, more: a.more };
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
