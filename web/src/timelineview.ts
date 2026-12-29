// [lc54] Pure helpers of the Work timeline page (TimelineView.tsx cannot be imported in a test): zoom steps, the group select, the bar card, which notices show and the "Open pane" link.
import type { SessionTree } from "../../src/shared/protocol.ts";
import type { TimelineAnswer, TimelineBar, TimelineLane, TimelineLink, TimelineRange } from "../../src/shared/timeline.ts";
import { isAgentPane } from "./panes.ts";
import { tabHref } from "./route.ts";
import { usd2 } from "./usageformat.ts";
import { fmtClock, fmtDuration, ZOOM_HOURS, type groupChoices } from "./timelinelayout.ts";

export const rangeChips: { range: TimelineRange; text: string }[] = [{ range: "today", text: "Today" }, { range: "7d", text: "7 days" }, { range: "30d", text: "30 days" }];

/** Hours per screen when a range opens: the whole window fits. */
export const defaultZoom = (r: TimelineRange): number => (r === "today" ? 24 : r === "7d" ? 168 : 744);

/** Where the first picture ends: the last work of the range; work that stopped just now (3 min or 5 % of the span) ends at `now`, so the Now line shows. */
export function fitEnd(answer: TimelineAnswer | undefined, now: number): number {
  let first = Infinity, last = -Infinity;
  for (const l of answer?.lanes ?? []) for (const b of l.bars) { first = Math.min(first, b.s); last = Math.max(last, b.e); }
  return !Number.isFinite(last) || now - last <= Math.max(180_000, (now - first) * 0.05) ? now : last;
}

/** Hours per screen that fit the data when a range's first picture arrives (G23): first to last work, never below 1 h, never above the range's own default; no bars gives the default. */
export function fitZoom(r: TimelineRange, answer: TimelineAnswer | undefined, now: number): number {
  const max = defaultZoom(r);
  let first = Infinity;
  for (const l of answer?.lanes ?? []) for (const b of l.bars) if (b.s < first) first = b.s;
  if (!Number.isFinite(first)) return max;
  const hours = Math.max(fitEnd(answer, now) - first, 0) * 1.125 / 3_600_000; // an eighth spare: room for a tick before the first bar
  return Math.min(max, Math.max(1, Math.ceil(hours * 100) / 100));
}

/** One ZOOM_HOURS step (+1 = more hours per screen = zoom out); an off-grid zoom snaps to the next step in that direction; clamped at both ends. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const z = ZOOM_HOURS;
  if (dir === 1) return z.find((x) => x > zoom) ?? z[z.length - 1]!;
  return [...z].reverse().find((x) => x < zoom) ?? z[0]!;
}

type Choice = ReturnType<typeof groupChoices>[number];

/** A custom range cuts the answer (design 5.5): bars and marks that reach into it stay whole, so a bar is still matched by its real start. `older`: the range ends before the data begins. */
export function cutAnswer(answer: TimelineAnswer, range: { from: number; to: number }): { answer: TimelineAnswer; older: boolean } {
  const older = range.to < answer.from;
  const lanes = answer.lanes.map((l) => ({
    ...l,
    bars: l.bars.filter((b) => b.e >= range.from && b.s <= range.to),
    marks: l.marks.filter((m) => m.ts >= range.from && m.ts <= range.to),
  }));
  const inside = (ts: number): boolean => ts >= range.from && ts <= range.to;
  const bars = lanes.flatMap((l) => l.bars);
  const from = older ? range.from : Math.min(Math.max(range.from, answer.from), ...bars.map((b) => b.s));
  const to = older ? range.to : Math.max(Math.min(range.to, answer.to), ...bars.map((b) => b.e));
  return { answer: { ...answer, from, to, lanes, links: answer.links.filter((l) => inside(l.as) && inside(l.bs)) }, older };
}

/** Which team the chart shows: the group select's own pick ("all" or a plain group), else the page's session. A session without work of its own shows
 *  everything, labelled "All"; a phone has no All and takes the first group that is not another session's team. */
export function chartGroup(choices: Choice[], o: { session?: string | undefined; pick?: string | undefined; phone: boolean; sessions: ReadonlySet<string> }): Choice | "all" | "none" {
  if (o.pick === "all" && !o.phone) return "all";
  const picked = o.pick === undefined ? undefined : pickGroup(o.pick, choices, false);
  const own = picked ?? choices.find((c) => !c.plain && c.group === o.session);
  if (own !== undefined) return own;
  if (!o.phone) return "all";
  return choices.find((c) => o.session === undefined || c.plain || !o.sessions.has(c.group)) ?? "none";
}

/** A bar's name cut to its width: an SVG text has no ellipsis of its own. About 7 px a character at the bar's size, 10 px in from the edge. */
export function fitLabel(label: string, width: number): string {
  const room = Math.floor((width - 14) / 7);
  const chars = Array.from(label);
  return chars.length <= room ? label : room < 2 ? "" : `${chars.slice(0, room - 1).join("").trimEnd()}…`;
}

const LABEL_PX = 46; // a tick's label: 3 px in, five monospace characters

/** The first scroll position: a whole tick just before the first work, when the end of the work still fits; else the end at the right edge. */
export function openScroll(ticks: readonly { x: number }[], firstX: number, endX: number, viewportPx: number): number {
  const want = Math.max(0, Math.round(endX - viewportPx));
  const whole = ticks.find((t) => t.x >= want && t.x <= firstX - 4)?.x;
  if (whole !== undefined) return whole;
  const cut = ticks.find((t) => t.x < want && want < t.x + LABEL_PX); // its label would be cut by the left edge
  return cut !== undefined && cut.x + LABEL_PX <= firstX - 4 ? cut.x + LABEL_PX : want;
}

/** The group select: "All" first (not on a phone), then one option per group; the value is the index into the choices. */
export function groupOptions(choices: Choice[], phone: boolean): { value: string; label: string }[] {
  const opts = choices.map((c, i) => ({ value: String(i), label: c.plain ? `${c.group} (plain)` : c.group }));
  return phone ? opts : [{ value: "all", label: "All" }, ...opts];
}

/** The chosen group, or undefined for All. A phone never shows All and a stale value (the group vanished) falls back to the first group. */
export function pickGroup(value: string, choices: Choice[], phone: boolean): Choice | undefined {
  const c = /^\d+$/.test(value) ? choices[Number(value)] : undefined;
  return c ?? (phone ? choices[0] : undefined);
}

export interface Card { title: string; when: string; duration: string; replies: string; cost: string; model?: string; flags: string[] }

/** The text of the card under the chart (all plain strings, shown as text nodes). */
export function cardOf(b: TimelineBar, l: TimelineLane): Card {
  return {
    title: l.plain === true ? `${l.role} in ${l.group}` : `${l.group}.${l.role}`,
    when: `${fmtClock(b.s)}-${fmtClock(b.e)}`,
    duration: fmtDuration(b.e - b.s),
    replies: `${b.n} ${b.n === 1 ? "reply" : "replies"}`,
    cost: b.usd === 0 ? "no cost recorded" : `$${usd2(b.usd)}`, // [lc130-u3g] a reply without a price counts 0 dollars here
    ...(b.model !== undefined ? { model: b.model } : {}),
    flags: [...(b.delegated ? ["delegated"] : []), ...(b.cancelled ? ["cancelled"] : [])],
  };
}

export type Notice = "loading" | "noanswer" | "empty" | "partial" | "reading" | "marks";

/** Which notices show, in order. noanswer wins over loading; "no work" never shows while the files are still being read; the marks note only with a mark. */
export function noticesOf(a: TimelineAnswer | undefined, state: "idle" | "waiting" | "noanswer"): Notice[] {
  const out: Notice[] = [];
  if (state === "noanswer") out.push("noanswer");
  if (a === undefined) return state === "noanswer" ? out : ["loading"];
  if (a.lanes.every((l) => l.bars.length === 0) && !a.reading) out.push("empty");
  if (a.partial) out.push("partial");
  if (a.reading) out.push("reading");
  if (a.lanes.some((l) => l.marks.length > 0)) out.push("marks");
  return out;
}

/** The tab of the ONE live agent pane named like the lane's role in the session named like its group; undefined for a plain lane, no match or an ambiguous one (never a guess). */
export function openPaneHref(l: TimelineLane, trees: ReadonlyMap<string, SessionTree | "wait" | "empty">): string | undefined {
  if (l.plain === true) return undefined;
  const t = trees.get(l.group);
  if (t === undefined || typeof t === "string") return undefined;
  const hits = Object.values(t.panes).filter((p) => isAgentPane(p) && p.agentName === l.role);
  if (hits.length !== 1) return undefined;
  const pane = hits[0]!;
  const tab = t.workspaces.flatMap((w) => w.tabs).find((x) => x.paneIds.includes(pane.paneId));
  return tab === undefined ? undefined : tabHref(t.name, tab.tabId);
}

/** The scroll position that puts `x` at three quarters of the viewport (now is in view with room to the left). */
export const scrollForNow = (x: number, viewportPx: number): number => (Number.isFinite(x) ? Math.max(0, Math.round(x - viewportPx * 0.75)) : 0);

/** A link end sits inside the selected bar (lane and time): the connector is highlighted with it. */
export const linkTouches = (l: TimelineLink, lane: number, b: TimelineBar): boolean =>
  (l.a === lane && l.as >= b.s && l.as <= b.e) || (l.b === lane && l.bs >= b.s && l.bs <= b.e);
