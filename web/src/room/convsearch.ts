// Search and jump targets of the drawer conversation [lc85 D3]: pure. Only the LOADED messages; names and texts are whatever the session file holds, shown as text nodes by the caller.
import type { ThreadItem } from "./threadview.ts";

export interface FindRow { key: string; at: number; from: string; who: string; text: string; error?: true }

/** The messages (no tool rows). `from` tells senders apart: an unconfirmed claim is never the same sender as a confirmed one; what the agent sent is the agent. */
export function findRows(items: readonly ThreadItem[], keys: readonly string[], agent: string, you = "You"): FindRow[] {
  return items.flatMap((it, i): FindRow[] => {
    if (it.kind === "tools") return [];
    const base = { key: keys[i]!, at: it.at, text: it.text };
    if (it.kind === "bubble") return [it.who === "you" ? { ...base, from: "you", who: you } : { ...base, from: "agent", who: agent, ...(it.error === true ? { error: true as const } : {}) }];
    if (it.dir === "out") return [{ ...base, from: "agent", who: agent }];
    const name = it.persona ?? it.name;
    const flag = it.unconfirmed ? " (unconfirmed)" : it.unchecked ? " (not checked)" : "";
    return [{ ...base, from: `in:${name}${flag}`, who: `${name}${flag}` }];
  });
}

export function senderList(rows: readonly FindRow[]): { id: string; label: string }[] {
  return [...new Map(rows.map((r) => [r.from, r.who]))].map(([id, label]) => ({ id, label }));
}

/** Keys of the matching messages, oldest first. No query and no sender: nothing is a match. */
export function matchKeys(rows: readonly FindRow[], query: string, from?: string): string[] {
  const q = query.trim().toLocaleLowerCase();
  if (q === "" && from === undefined) return [];
  return rows.filter((r) => (from === undefined || r.from === from) && r.text.toLocaleLowerCase().includes(q)).map((r) => r.key);
}

/** Where `q` (already lower-cased) stands, as offsets into `text` itself. A text whose lower case has another length (İ) gives none: the offsets would be wrong. */
export function matchSpans(text: string, q: string, max = Infinity): [number, number][] {
  const low = text.toLocaleLowerCase();
  const out: [number, number][] = [];
  if (q === "" || low.length !== text.length) return out;
  for (let i = low.indexOf(q); i >= 0 && out.length < max; i = low.indexOf(q, i + q.length)) out.push([i, i + q.length]);
  return out;
}

/** The next match: `-1` older, `1` newer, wrapping; without a current one it is the newest. */
export function stepHit(hits: readonly string[], current: string | undefined, dir: -1 | 1): string | undefined {
  const i = current === undefined ? -1 : hits.indexOf(current);
  return i < 0 ? hits[hits.length - 1] : hits[(i + dir + hits.length) % hits.length];
}

export interface Jump { id: string; label: string; key?: string; off?: string }

/** Where "Jump to" can go. A time before the loaded messages is not guessed while older ones can still be loaded; "owner decision" is not recorded, so it is not offered. */
export function jumpOptions(o: { rows: readonly FindRow[]; older: boolean; capped?: boolean /* older ones exist but are not kept */; seen?: number; current?: number; done?: number; marks: readonly { key: string; at: number }[]; clock: (at: number) => string }): Jump[] {
  const { rows, older } = o;
  const notLoaded = "In earlier messages, load them first";
  const gone = "No longer available";
  const byTime = (id: string, label: string, t: number): Jump => {
    if ((older || o.capped) && rows[0] !== undefined && rows[0].at > t) return { id, label, off: older ? notLoaded : gone };
    const key = (rows.find((r) => r.at >= t) ?? rows[rows.length - 1])?.key;
    return key === undefined ? { id, label, off: notLoaded } : { id, label, key };
  };
  const out: Jump[] = [{ id: "latest", label: "Latest message" }];
  const unread = o.seen === undefined ? undefined : rows.find((r) => r.at > o.seen!);
  if (unread !== undefined) out.push({ id: "unread", label: "First unread message", key: unread.key });
  if (o.current !== undefined) out.push(byTime("current", "Current assignment", o.current));
  if (o.done !== undefined) out.push(byTime("done", "Last finished task", o.done));
  const mine = [...rows].reverse().find((r) => r.from === "you");
  if (mine !== undefined) out.push({ id: "mine", label: "Your last message", key: mine.key });
  const failed = [...rows].reverse().find((r) => r.error === true);
  if (failed !== undefined) out.push({ id: "error", label: "Last failed reply (loaded messages only)", key: failed.key });
  for (const m of [...o.marks].sort((a, b) => b.at - a.at)) {
    const row = rows.find((r) => r.key === m.key);
    const id = `mark:${m.key}`;
    out.push(row !== undefined ? { id, label: `Saved: ${row.who}, ${o.clock(m.at)}`, key: row.key } : { id, label: `Saved: ${o.clock(m.at)}`, off: older ? notLoaded : gone });
  }
  return out;
}
