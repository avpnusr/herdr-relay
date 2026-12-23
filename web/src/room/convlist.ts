// The global Conversations page as data [lc85 D4]: pure. Rows come from `messageRows` (oldest first); an agent is a party of a row only through the server's panes, never through a claim.
// An unconfirmed message belongs to the pane it was DELIVERED to, and to no sender.
// "New" is per device: newer than the last time this device opened that agent on this page.
import type { FeedState } from "../feedstore.ts";
import type { MsgRow } from "./messagesview.ts";
import { formOf } from "./reporteddone.ts";

export type ConvRow = MsgRow & { panes: string[]; form?: "result" | "assignment" };
export interface ConvFilter { seen: (pane: string) => number | undefined; attention: ReadonlySet<string>; query: string }
export interface AgentEntry { pane: string; name: string; preview: string; time: string; isNew: boolean; attention: boolean }

export function convRows(rows: readonly MsgRow[], feed: FeedState | undefined): ConvRow[] {
  const entries = new Map((feed?.status === "ok" ? feed.entries : []).map((e) => [e.id, e]));
  const lead = feed?.status === "ok" ? feed.leadPane : undefined;
  return rows.map((r) => {
    const e = entries.get(r.id);
    const panes = e === undefined ? [] : [...(e.state === "unconfirmed" ? [] : [e.fromPane]), e.toPane].filter((p): p is string => p !== undefined);
    const form = e === undefined ? undefined : formOf(e, lead);
    return { ...r, panes, ...(form !== undefined ? { form } : {}) };
  });
}

export const isNewRow = (r: ConvRow, seen: ConvFilter["seen"]): boolean => r.panes.length > 0 && r.panes.every((p) => r.at > (seen(p) ?? -Infinity));

const matches = (r: ConvRow, query: string): boolean => {
  const q = query.trim().toLocaleLowerCase();
  return q === "" || `${r.head}\n${r.text}`.toLocaleLowerCase().includes(q);
};

/** `sel`: "all", "new", "attention", "results", "assignments" or a pane id. */
export function filterRows(rows: readonly ConvRow[], sel: string, f: ConvFilter): ConvRow[] {
  return rows.filter((r) => matches(r, f.query) && (sel === "all" || (sel === "new" ? isNewRow(r, f.seen) : sel === "attention" ? r.panes.some((p) => f.attention.has(p)) : sel === "results" ? r.form === "result" : sel === "assignments" ? r.form === "assignment" : r.panes.includes(sel))));
}

const PREVIEW_MAX = 120;
/** One line of a message: no headings, bold or code marks; the text stays the writer's. */
export const previewLine = (text: string): string => text.slice(0, 600).replace(/^\s*#+\s*/gm, "").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().slice(0, PREVIEW_MAX);

/** The agents of the list, in the chips' order. While searching, only those with a match. */
export function agentEntries(chips: readonly { pane: string; name: string }[], rows: readonly ConvRow[], f: ConvFilter): AgentEntry[] {
  return chips.flatMap(({ pane, name }): AgentEntry[] => {
    const own = rows.filter((r) => r.panes.includes(pane));
    const hit = own.filter((r) => matches(r, f.query));
    if (f.query.trim() !== "" && hit.length === 0) return [];
    const last = hit[hit.length - 1];
    return [{ pane, name, preview: last === undefined ? "" : `${last.tag === "unconfirmed" ? "unconfirmed · " : ""}${last.head}: ${previewLine(last.text)}`, time: last?.time ?? "", isNew: own.some((r) => isNewRow(r, f.seen)), attention: f.attention.has(pane) }];
  });
}

export function dayLabel(at: number, now: number): string {
  const day = new Date(at).toDateString();
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  return day === new Date(now).toDateString() ? "Today" : day === before.toDateString() ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
