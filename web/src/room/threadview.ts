// [lc64 F4b] The conversation as items: pure (no DOM, no signals, no clock). Order is the file order. Consecutive tool calls fold into one item. A message's NAME is the one the
// message claims; a persona (avatar) is only given to the FIRST incoming entry of an id whose feed entry is CONFIRMED with the SAME text: a worker can append a second entry with a
// real id and its own text to its own file, and an unconfirmed claim is not authenticated. It is trusted only in the file of the pane it was SENT TO (a copy elsewhere is not). An
// incoming entry an answered feed does not hold (aged out, capped, no feed for this session) is tagged `unchecked`: a new id under any name can be written by any agent. [lc74 fx3]
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry, ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import type { FailWord } from "../../../src/shared/errorwords.ts";
import { personasOf } from "./roomview.ts";

/** [lc130-u3h] A failed reply that needs nothing from the owner: pi went on by itself, or it is still at work. */
export type FailAfter = "retried" | "working";

export type ThreadItem =
  | { kind: "bubble"; who: "you" | "assistant"; at: number; text: string; truncated: boolean; error?: true; why?: FailWord; tries?: number; after?: FailAfter }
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
  const after = failuresAfter(entries, tree?.panes[own]?.status === "working");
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
    } else if (x.k === "assistant" && x.error === true) {
      // pi records every retry of a prompt: empty failures for the same reason, with nothing in between, are one bubble that counts them.
      // It keeps the first try's time, so its row key (bookmarks, read mark) does not move while retries arrive.
      const last = out[out.length - 1];
      const a = after.get(x);
      if (x.text === "" && last?.kind === "bubble" && last.error === true && last.text === "" && last.why === x.why) {
        last.tries = (last.tries ?? 1) + 1;
        if (a === undefined) delete last.after; else last.after = a; // the last try decides
      } else out.push({ kind: "bubble", who: x.k, at: x.at, text: x.text, truncated: x.truncated === true, error: true, ...(x.why !== undefined ? { why: x.why } : {}), ...(a !== undefined ? { after: a } : {}) });
    } else {
      out.push({ kind: "bubble", who: x.k, at: x.at, text: x.text, truncated: x.truncated === true });
    }
  }
  return out;
}

/** [lc130-u3h] pi keeps each failed try and repeats it by itself: "send again" would have the same work done, and paid for, twice. A prompt is the owner's text or an incoming message. */
function failuresAfter(entries: readonly ThreadEntry[], working: boolean): Map<ThreadEntry, FailAfter> {
  const out = new Map<ThreadEntry, FailAfter>();
  const later = new Set<number>(); // when the agent did something after this entry, before the next prompt
  let prompted = false; // a prompt comes after this entry
  for (let i = entries.length - 1; i >= 0; i--) {
    const x = entries[i]!;
    if (x.k === "you" || x.k === "msg-in") { later.clear(); prompted = true; continue; }
    if (x.k === "assistant" && x.error === true) {
      // [lc130-u3i] a cut-off reply keeps its tool calls, at its own time: they are not another try
      if (later.size > (later.has(x.at) ? 1 : 0)) out.set(x, "retried");
      else if (working && !prompted) out.set(x, "working");
    }
    later.add(x.at);
  }
  return out;
}

// the reason, then the next step
const FAIL_TEXT: Record<FailWord, readonly [string, string]> = {
  offline: ["the provider could not be reached", "Check that it runs and the network, then send again."],
  login: ["the provider refused the login or the access", "Check the sign-in and the key in Settings, Providers & models."],
  rate_limited: ["the rate or usage limit was reached", "Wait until it resets, or change the model."],
  no_credit: ["no credit is left", "Add credit, or change the model."],
  model_missing: ["the model was not found", "Change the model."],
};
/** The line of a failed reply: the reason when pi's error named one, and the next step when it is the owner's to take. */
export function failText(why?: FailWord, tries?: number, after?: FailAfter): string {
  const reason = why === undefined ? "" : `: ${FAIL_TEXT[why][0]}`;
  if (after === "retried") return `${tries === undefined ? "A try" : `${tries} tries`} failed${reason}. pi tried again.`;
  const next = why === undefined ? "" : after === "working" ? "." : `. ${FAIL_TEXT[why][1]}`;
  return `Reply failed${reason}${next}${tries === undefined ? "" : ` (${tries} tries)`}`;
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
