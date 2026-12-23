// [lc64 F4b] The conversation as items: pure (no DOM, no signals, no clock). Order is the file order. Consecutive tool calls fold into one item. A message's NAME is the one the
// message claims; a persona (avatar) is only given to the FIRST incoming entry of an id whose feed entry is CONFIRMED with the SAME text: a worker can append a second entry with a
// real id and its own text to its own file, and an unconfirmed claim is not authenticated. It is trusted only in the file of the pane it was SENT TO (a copy elsewhere is not). An
// incoming entry an answered feed does not hold (aged out, capped, no feed for this session) is tagged `unchecked`: a new id under any name can be written by any agent. [lc74 fx3]
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry, ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { personasOf } from "./roomview.ts";

export type ThreadItem =
  | { kind: "bubble"; who: "you" | "assistant"; at: number; text: string; truncated: boolean; error?: true }
  | { kind: "tools"; at: number; count: number; summary: string; items: { name: string; gist?: string }[] }
  | { kind: "msg"; dir: "in" | "out"; at: number; id: string; name: string; text: string; truncated: boolean; persona?: string; pane?: string; unconfirmed: boolean; unchecked?: true };

const summaryOf = (names: readonly string[]): string => {
  const counts = new Map<string, number>(); // a Map: a tool called `constructor` is a plain name
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ");
};

export function threadItems(entries: readonly ThreadEntry[], feed: FeedState | undefined, tree: SessionTree | undefined, own: string): ThreadItem[] {
  const personas = tree === undefined ? new Map<string, { name: string }>() : personasOf(tree);
  const ok = feed?.status === "ok";
  const byId = new Map<string, FeedEntry>();
  if (ok) for (const x of feed.entries) byId.set(x.id, x);
  const out: ThreadItem[] = [];
  const seenIn = new Set<string>();
  for (const x of entries) {
    if (x.k === "tool") {
      const item = { name: x.name, ...(x.gist !== undefined ? { gist: x.gist } : {}) };
      const last = out[out.length - 1];
      if (last?.kind === "tools") { last.items.push(item); last.count++; last.summary = summaryOf(last.items.map((i) => i.name)); }
      else out.push({ kind: "tools", at: x.at, count: 1, summary: summaryOf([x.name]), items: [item] });
    } else if (x.k === "msg-in" || x.k === "msg-out") {
      const f = byId.get(x.id);
      const incoming = x.k === "msg-in";
      const first = incoming && !seenIn.has(x.id);
      if (incoming) seenIn.add(x.id);
      const trusted = f?.state === "confirmed" && first && f.text === x.text && f.toPane === own;
      const pane = incoming ? (trusted ? f.fromPane : undefined) : (f?.state === "confirmed" || f?.state === "sent") && f.fromPane === own ? f.toPane : undefined;
      const persona = pane === undefined ? undefined : personas.get(pane)?.name;
      out.push({
        kind: "msg", dir: incoming ? "in" : "out", at: x.at, id: x.id, name: x.k === "msg-in" ? x.from : x.to, text: x.text, truncated: x.truncated === true,
        ...(persona !== undefined && pane !== undefined ? { persona, pane } : {}), unconfirmed: incoming && f !== undefined && !trusted,
        ...(incoming && f === undefined && (ok || feed?.status === "none") ? { unchecked: true as const } : {}),
      });
    } else {
      out.push({ kind: "bubble", who: x.k, at: x.at, text: x.text, truncated: x.truncated === true, ...(x.k === "assistant" && x.error === true ? { error: true as const } : {}) });
    }
  }
  return out;
}

const HEAD_GAP_MS = 300_000;
/** Which items start a group: another sender, or the same one more than 5 minutes later. Tool rows neither get a header nor end a group. */
export function groupHeads(items: readonly ThreadItem[]): boolean[] {
  let by = "";
  let at = 0;
  return items.map((it) => {
    if (it.kind === "tools") return false;
    const who = it.kind === "bubble" ? it.who : `${it.dir}:${it.pane ?? ""}:${it.persona ?? it.name}:${it.unconfirmed}:${it.unchecked === true}`;
    const head = who !== by || it.at - at > HEAD_GAP_MS;
    by = who;
    at = it.at;
    return head;
  });
}

/** "10:42" for today, else with the day; "" for a time no date can hold (the session file is agent-writable). */
export function clock(at: number, now: number): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return "";
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}
