// [lc66 A] The card's "Current task": pure. The title is a short description of the lead's latest CONFIRMED message to this agent (nothing invented), shown only while the agent is working.
import { ageLabel } from "../lastmessage.ts";
import { blockPlain, parseMd, type MdBlock } from "../md.ts";
import type { CardMsg } from "./cardlines.ts";
import type { Card } from "./roomview.ts";

export const TASK_TITLE_MAX = 90;

/** The text of a block for a title: a list gives its first item only (its items are not one sentence). */
function textOf(b: MdBlock): string {
  if (b.t === "ul" || b.t === "ol") return (b.items[0] ?? []).map(blockPlain).join(" ");
  return blockPlain(b);
}

/** First sentence: up to the first newline, or the first `. `, `? `, `! ` (a final `.` is dropped; `?` and `!` stay). */
function firstSentence(raw: string): string {
  const nl = raw.indexOf("\n");
  let s = nl < 0 ? raw : raw.slice(0, nl);
  const m = /[.?!](?=\s|$)/.exec(s);
  if (m !== null) s = s.slice(0, m.index + (m[0] === "." ? 0 : 1));
  return s.split(/\s+/).filter((w) => w !== "").join(" ");
}

function clamp(s: string): string {
  if (s.length <= TASK_TITLE_MAX) return s;
  let cut = s.slice(0, TASK_TITLE_MAX - 1);
  const c = cut.charCodeAt(cut.length - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** A short description of the message: the first heading, else the first sentence of the first paragraph (code and rules never); at most 90 UTF-16 units; undefined when there is no text. */
export function taskTitle(full: string): string | undefined {
  for (const b of parseMd(full)) {
    if (b.t === "code" || b.t === "hr") continue;
    const s = b.t === "h" ? blockPlain(b).split(/\s+/).filter((w) => w !== "").join(" ") : firstSentence(textOf(b));
    if (s !== "") return clamp(s);
  }
  return undefined;
}

export interface CardTask { title: string; src?: string }

/** What the card (and the drawer) say about the current task: only while working. The message is the lead's latest, not proof of what the agent really does, so the small line says whose it is. */
export function cardTask(card: Pick<Card, "state" | "task">, fromLead: CardMsg | undefined, leadName: string, now: number): CardTask | undefined {
  if (card.state !== "working") return undefined;
  const title = fromLead !== undefined ? taskTitle(fromLead.full) : undefined;
  if (fromLead === undefined || title === undefined) return card.task !== undefined ? { title: `Task ${card.task}` } : undefined;
  const age = ageLabel(fromLead.at, now);
  const src = [...(card.task !== undefined ? [`Task ${card.task}`] : []), `from ${leadName}${age !== undefined ? ` · ${age}` : ""}`].join(" · ");
  return { title, src };
}
