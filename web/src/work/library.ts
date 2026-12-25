// The rules of the Deliverables library [lc98-f3]: pure. The filters live in the address (`#/s/<s>/deliverables?...`), so a reload keeps them.
// The server filters all but the start date: the wire has no field for it, so it is applied to what is loaded.
import { parseWorkClientMsg, type WorkClientMsg, type WorkDeliverableSummary } from "../../../src/shared/workproto.ts";
import type { ReviewState } from "./types.ts";

export type LibraryAsk = Extract<WorkClientMsg, { t: "work.deliverables" }>;
export type Filters = Pick<LibraryAsk, "q" | "mission" | "assignment" | "member" | "state" | "type"> & { /** Days, `YYYY-MM-DD`, in local time. */ from?: string; to?: string };

const SERVER = ["q", "mission", "assignment", "member", "state", "type"] as const;
const COUNTED = ["mission", "assignment", "member", "type", "from", "to"] as const;

/** Local midnight that starts the day (`plus` days later); undefined: not a real day. */
function dayStart(s: string, plus = 0): number | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (m === null) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const real = new Date(y, mo, d);
  return real.getMonth() === mo && real.getDate() === d ? new Date(y, mo, d + plus).getTime() : undefined;
}

export function parseFilters(query: string | undefined): Filters {
  const p = new URLSearchParams(query ?? "");
  const out: Record<string, string> = {};
  for (const key of SERVER) {
    const v = p.get(key);
    // the server's own parser decides what is a filter: a bad one would make it refuse the whole read
    const ok = v === null || v === "all" ? undefined : parseWorkClientMsg(JSON.stringify({ t: "work.deliverables", session: "a", [key]: v })) as LibraryAsk | undefined;
    if (ok?.[key] !== undefined && ok[key] !== "") out[key] = ok[key];
  }
  const from = p.get("from"), to = p.get("to");
  if (from !== null && dayStart(from) !== undefined) out.from = from;
  if (to !== null && dayStart(to) !== undefined) out.to = to;
  return out as Filters;
}

export const filtersQuery = (f: Filters): string =>
  new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== "")).toString();

/** Of the filters behind "More filters". */
export const filterCount = (f: Filters): number => COUNTED.filter((k) => f[k] !== undefined).length;

/** One page; `before`: the time of the last item of the page before it. */
export function askFor(session: string, f: Filters, before?: number): LibraryAsk {
  const ask: LibraryAsk = { t: "work.deliverables", session };
  for (const key of SERVER) if (f[key] !== undefined) Object.assign(ask, { [key]: f[key] });
  const end = before ?? (f.to === undefined ? undefined : dayStart(f.to, 1));
  if (end !== undefined) ask.before = end;
  return ask;
}

export function shownItems(pages: readonly (readonly WorkDeliverableSummary[])[], f: Filters): WorkDeliverableSummary[] {
  const start = f.from === undefined ? undefined : dayStart(f.from);
  const seen = new Set<string>();
  return pages.flat().filter((i) => {
    if (seen.has(i.id)) return false;
    seen.add(i.id);
    return start === undefined || i.ts >= start;
  });
}

/** The page already reaches back past the start date: nothing older can match. */
export function olderThanFrom(page: readonly WorkDeliverableSummary[], f: Filters): boolean {
  const start = f.from === undefined ? undefined : dayStart(f.from);
  const last = page.at(-1);
  return start !== undefined && last !== undefined && last.ts < start;
}

/** The library's word (design 3.4): the owner's verdict on the shown revision wins over the state of the work. */
export function reviewStateOf(i: WorkDeliverableSummary): ReviewState {
  const own = i.history.filter((r) => r.rev === i.rev && (i.digest === undefined || r.digest === i.digest)).sort((a, b) => a.ts - b.ts).at(-1);
  if (own !== undefined) return own.verdict === "approved" ? "approved" : "changes";
  if (i.state === "ready_for_review") return "ready";
  if (i.state === "in_review") return "in_review";
  if (i.state === "changes_requested") return "changes";
  return i.digest === undefined && i.state !== "done" && i.state !== "cancelled" ? "working" : "none";
}
