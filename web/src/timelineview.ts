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

/** Hours per screen that fit the data when a range's first picture arrives: the smallest step covering the earliest bar until `now`, never below 3 h, never above the range's own default; no bars gives the default. */
export function fitZoom(r: TimelineRange, answer: TimelineAnswer | undefined, now: number): number {
  const max = defaultZoom(r);
  let first = Infinity;
  for (const l of answer?.lanes ?? []) for (const b of l.bars) if (b.s < first) first = b.s;
  if (!Number.isFinite(first)) return max;
  const hours = Math.max(now - first, 0) / 3_600_000;
  return ZOOM_HOURS.find((z) => z >= 3 && z >= hours && z <= max) ?? max;
}

/** One ZOOM_HOURS step (+1 = more hours per screen = zoom out); an off-grid zoom snaps to the next step in that direction; clamped at both ends. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const z = ZOOM_HOURS;
  if (dir === 1) return z.find((x) => x > zoom) ?? z[z.length - 1]!;
  return [...z].reverse().find((x) => x < zoom) ?? z[0]!;
}

type Choice = ReturnType<typeof groupChoices>[number];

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
    cost: `$${usd2(b.usd)}`,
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
