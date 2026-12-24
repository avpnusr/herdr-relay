import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SessionTree } from "../../src/shared/protocol.ts";
import type { TimelineAnswer, TimelineBar, TimelineLane } from "../../src/shared/timeline.ts";
import { cardOf, defaultZoom, fitZoom, groupOptions, noticesOf, linkTouches, openPaneHref, pickGroup, rangeChips, scrollForNow, stepZoom } from "./timelineview.ts";
import { ZOOM_HOURS, groupChoices } from "./timelinelayout.ts";

const bar = (s: number, e: number, o: Partial<TimelineBar> = {}): TimelineBar => ({ s, e, n: 3, usd: 1.234, ...o });
const lane = (group: string, role: string, o: Partial<TimelineLane> = {}): TimelineLane => ({ group, role, bars: [], marks: [], ...o });
const ans = (lanes: TimelineLane[], o: Partial<TimelineAnswer> = {}): TimelineAnswer => ({ from: 0, to: 1, partial: false, reading: false, skipped: 0, lanes, links: [], ...o });
const MIN = 60_000;
const at = (h: number, m = 0) => new Date(2026, 0, 13, h, m).getTime();

test("defaultZoom per range and stepZoom walks ZOOM_HOURS, clamped at both ends, an off-grid zoom snaps to the next step", () => {
  assert.deepEqual([defaultZoom("today"), defaultZoom("7d"), defaultZoom("30d")], [24, 168, 744]);
  assert.equal(stepZoom(24, 1), 72, "zoom out = more hours per screen");
  assert.equal(stepZoom(24, -1), 12);
  assert.equal(stepZoom(1, -1), 1);
  assert.equal(stepZoom(744, 1), 744);
  assert.equal(stepZoom(10, 1), 12);
  assert.equal(stepZoom(10, -1), 6);
  for (const z of ZOOM_HOURS) assert.ok(ZOOM_HOURS.includes(stepZoom(z, 1) as never));
});

test("fitZoom: smallest step covering the earliest bar until now, floor 3 h, ceiling the range default, no bars = default", () => {
  const bar = (s: number) => ({ s, e: s + MIN, n: 1, usd: 0 });
  const lane = (...s: number[]): TimelineLane => ({ group: "g", role: "r", bars: s.map(bar), marks: [] });
  const now = at(12);
  assert.equal(fitZoom("today", ans([lane(at(11))]), now), 3, "1 h of data still opens at 3 h");
  assert.equal(fitZoom("today", ans([lane(at(9))]), now), 3, "exactly 3 h");
  assert.equal(fitZoom("today", ans([lane(at(9) - MIN)]), now), 6);
  assert.equal(fitZoom("today", ans([lane(at(10), at(1))]), now), 12, "the earliest bar of any lane counts");
  assert.equal(fitZoom("today", ans([lane(at(0, 1) - 24 * 3_600_000)]), now), 24, "never above the range default");
  assert.equal(fitZoom("7d", ans([lane(now - 30 * 3_600_000)]), now), 72);
  assert.equal(fitZoom("today", ans([lane()]), now), 24, "no bars");
  assert.equal(fitZoom("30d", undefined, now), 744);
  assert.equal(fitZoom("today", ans([lane(now + 5 * MIN)]), now), 3, "a bar in the future does not break it");
});

test("rangeChips: the three ranges with their labels", () => {
  assert.deepEqual(rangeChips, [{ range: "today", text: "Today" }, { range: "7d", text: "7 days" }, { range: "30d", text: "30 days" }]);
});

test("groupOptions: All first except on a phone; one per group, value = index, plain groups labelled; pickGroup resolves it", () => {
  const a = ans([lane("team", "lead"), lane("home", "pi", { plain: true }), lane("home", "lead")]);
  const ch = groupChoices(a);
  assert.deepEqual(groupOptions(ch, false), [{ value: "all", label: "All" }, { value: "0", label: "home" }, { value: "1", label: "team" }, { value: "2", label: "home (plain)" }]);
  assert.equal(groupOptions(ch, true)[0]!.value, "0", "no All on a phone");
  assert.equal(groupOptions(ch, true).length, ch.length);
  assert.equal(pickGroup("all", ch, false), undefined);
  assert.deepEqual(pickGroup("1", ch, false), ch[1]);
  assert.deepEqual(pickGroup("all", ch, true), ch[0], "a phone never shows All: the first group");
  assert.deepEqual(pickGroup("99", ch, true), ch[0], "a stale index falls back");
  assert.equal(pickGroup("99", ch, false), undefined);
  assert.equal(pickGroup("0", [], true), undefined);
});

test("cardOf: from-to, duration, replies, cost, model, delegated / cancelled", () => {
  const c = cardOf(bar(at(9, 5), at(9, 5) + 75 * MIN, { model: "claude-opus-4", delegated: true }), lane("team", "lead"));
  assert.deepEqual(c, { title: "team.lead", when: "09:05-10:20", duration: "1h 15m", replies: "3 replies", cost: "$1.23", model: "claude-opus-4", flags: ["delegated"] });
  const d = cardOf(bar(at(9), at(9) + MIN, { n: 1, usd: 0, cancelled: true, delegated: true }), lane("g", "pi", { plain: true }));
  assert.equal(d.title, "pi in g");
  assert.equal(d.replies, "1 reply");
  assert.equal(d.cost, "$0.00");
  assert.equal(d.model, undefined);
  assert.deepEqual(d.flags, ["delegated", "cancelled"]);
  assert.equal("model" in d, false);
  assert.equal(cardOf(bar(1, 2, { usd: Number.NaN }), lane("g", "r")).cost, "$?");
});

test("noticesOf: loading until the first answer; noanswer wins; empty only when nothing is still being read; partial, reading and the marks note ride along", () => {
  const empty = ans([lane("g", "r")]);
  const some = ans([lane("g", "r", { bars: [bar(1, 2)], marks: [{ ts: 1, kind: "blocked" }] })]);
  assert.deepEqual(noticesOf(undefined, "waiting"), ["loading"]);
  assert.deepEqual(noticesOf(undefined, "idle"), ["loading"]);
  assert.deepEqual(noticesOf(undefined, "noanswer"), ["noanswer"]);
  assert.deepEqual(noticesOf(some, "noanswer"), ["noanswer", "marks"], "the old picture stays, with the skew wording above it");
  assert.deepEqual(noticesOf(empty, "idle"), ["empty"]);
  assert.deepEqual(noticesOf({ ...empty, reading: true }, "idle"), ["reading"], "no 'no work' while the files are still being read");
  assert.deepEqual(noticesOf({ ...some, partial: true }, "idle"), ["partial", "marks"]);
  assert.deepEqual(noticesOf({ ...some, partial: true, reading: true }, "idle"), ["partial", "reading", "marks"]);
  assert.deepEqual(noticesOf(some, "waiting"), ["marks"]);
  assert.deepEqual(noticesOf(ans([]), "idle"), ["empty"]);
});

const tree = (name: string, panes: Record<string, { agentName?: string; status?: "idle" }>, tabs: Record<string, string[]>): SessionTree => ({
  name, instance: "i",
  workspaces: [{ workspaceId: "w1", label: "w", tabs: Object.entries(tabs).map(([tabId, paneIds]) => ({ tabId, label: tabId, paneIds })) }],
  panes: Object.fromEntries(Object.entries(panes).map(([id, p]) => [id, { paneId: id, tabId: "", workspaceId: "w1", cwd: "/", title: "t", ...p }])) as never,
});

test("openPaneHref: exactly one live agent pane named like the role in the session named like the group; plain lanes, no session, no pane, two panes: no link", () => {
  const trees = new Map([["team", tree("team", { "w1:p1": { agentName: "lead", status: "idle" }, "w1:p2": { agentName: "backend", status: "idle" }, "w1:p3": { agentName: "lead" } }, { "w1:t1": ["w1:p1", "w1:p2"], "w1:t2": ["w1:p3"] })]]);
  assert.equal(openPaneHref(lane("team", "lead"), trees), "#/s/team/t/w1%3At1");
  assert.equal(openPaneHref(lane("team", "backend"), trees), "#/s/team/t/w1%3At1");
  assert.equal(openPaneHref(lane("team", "architect"), trees), undefined, "no such pane");
  assert.equal(openPaneHref(lane("other", "lead"), trees), undefined, "no such session");
  assert.equal(openPaneHref(lane("team", "lead", { plain: true }), trees), undefined, "a plain lane's group is a directory, not a session");
  const two = new Map([["team", tree("team", { "w1:p1": { agentName: "lead", status: "idle" }, "w1:p2": { agentName: "lead", status: "idle" } }, { "w1:t1": ["w1:p1"], "w1:t2": ["w1:p2"] })]]);
  assert.equal(openPaneHref(lane("team", "lead"), two), undefined, "ambiguous: no guess");
  assert.equal(openPaneHref(lane("team", "lead"), new Map([["team", "wait" as never]])), undefined, "a tree that is not loaded");
});

test("scrollForNow puts now at three quarters of the viewport and never scrolls below 0", () => {
  assert.equal(scrollForNow(2000, 800), 1400);
  assert.equal(scrollForNow(100, 800), 0);
  assert.equal(scrollForNow(Number.NaN, 800), 0);
});

test("linkTouches: a send or a receive end inside the bar of its own lane (edges included); another lane or time does not", () => {
  const b = bar(100, 200);
  assert.equal(linkTouches({ a: 0, as: 150, b: 1, bs: 900 }, 0, b), true);
  assert.equal(linkTouches({ a: 0, as: 900, b: 1, bs: 100 }, 1, b), true, "the receiving end");
  assert.equal(linkTouches({ a: 0, as: 200, b: 1, bs: 900 }, 0, b), true, "edge");
  assert.equal(linkTouches({ a: 0, as: 201, b: 1, bs: 99 }, 0, b), false);
  assert.equal(linkTouches({ a: 0, as: 150, b: 1, bs: 150 }, 2, b), false, "other lane");
});

test("[lc76 3c/p2] timeline rows use the roster portrait, the persona name and the role beside each lane, and readable tick labels", () => {
  const view = readFileSync(new URL("TimelineView.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("pages.css", import.meta.url), "utf8");
  assert.match(view, /import \{ Avatar \} from "\.\/room\/Avatar\.tsx"/);
  assert.match(view, /import \{ roleLine \} from "\.\/room\/rolelabel\.ts"/);
  assert.match(view, /const l = laneLabel\(answer\.lanes\[r\.lane\]\?\.role \?\? "", laneSession\(answer\.lanes\[r\.lane\]\)\);/);
  assert.match(view, /<span class="tl-lane-av" aria-hidden="true"><Avatar card=\{l\.card\} size=\{24\} \/><\/span>/);
  assert.match(view, /<span class="tl-lane-name"><span class="tl-lane-person">\{l\.name\}<\/span>\{l\.role !== undefined && <> <span class="tl-lane-role">\{l\.role\}<\/span><\/>\}<\/span>/);
  assert.match(css, /\.tl-lane-person\s*{[^}]*font-weight:/);
  assert.match(css, /\.tl-lane-role\s*{[^}]*color:\s*var\(--muted\)/);
  assert.match(css, /\.tl-label-lane\s*{[^}]*display:\s*flex/);
  assert.match(css, /\.tl-lane-name\s*{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.tl-tick-label\s*{[^}]*font-size:\s*13px/);
  assert.match(css, /\.tl-tick-label\s*{[^}]*font-weight:\s*600/);
});
