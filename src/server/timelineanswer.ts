// [lc54 B5b] The PURE answer builder: a ScanSnapshot (B5a) + the alert rows + now + a range
// become the wire TimelineAnswer. No fs, no clock, no I/O. Every output must survive the
// client validator (parseTimelineAnswer); hostile input is ignored, never thrown.
import { TEAM_MODEL_RE } from "../shared/team.ts";
import { TIMELINE_ANSWER_MAX, TIMELINE_MAX_BARS, TIMELINE_MAX_LANES, TIMELINE_MAX_LINKS, TIMELINE_PROVIDER_RE, TIMELINE_SPLIT_MAX, type TimelineAnswer, type TimelineBar, type TimelineLink, type TimelineMark, type TimelineRange, type TimelineSplit } from "../shared/timeline.ts";
import type { ScanSnapshot } from "./worktimeline.ts";
import type { Period } from "./timelinefold.ts";

export type Rows = ReadonlyArray<{ kind: string; ts: number; session?: string }>; // the alert rows, loosely typed: only blocked/finished with a string session and finite ts count

export interface Caps { lanes: number; bars: number; links: number; bytes: number }

const DAY = 86_400_000;
const MARKS_MAX = 1000; // per lane (the client validator's rule)

export function localMidnight(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); // the server's local midnight, DST-safe
}

export function windowOf(range: TimelineRange, now: number): { from: number; to: number } {
  if (range === "7d") return { from: now - 7 * DAY, to: now };
  if (range === "30d") return { from: now - 30 * DAY, to: now };
  return { from: localMidnight(now), to: now }; // today (and the safest default for an unknown range)
}

// a period is in the answer when it TOUCHES the window; it is not clipped (the client clips by drawing)
const inWindow = (p: Period, from: number, to: number): boolean => p.e >= from && p.s <= to;

const barOf = (p: Period): TimelineBar => {
  const bar: TimelineBar = { s: p.s, e: p.e, n: p.n, usd: Math.round(p.usd * 10_000) / 10_000 };
  if (p.model !== undefined && TEAM_MODEL_RE.test(p.model)) bar.model = p.model;
  if (Array.isArray(p.split)) {
    const split: TimelineSplit[] = [];
    for (const e of p.split) {
      if (split.length >= TIMELINE_SPLIT_MAX) break;
      if (e === null || typeof e !== "object") continue;
      if (typeof e.provider !== "string" || !TIMELINE_PROVIDER_RE.test(e.provider)) continue;
      if (typeof e.model !== "string" || !TEAM_MODEL_RE.test(e.model)) continue;
      if (typeof e.usd !== "number" || !Number.isFinite(e.usd) || e.usd < 0) continue;
      split.push({ provider: e.provider, model: e.model, usd: Math.round(e.usd * 10_000) / 10_000 });
    }
    if (split.length > 0) bar.split = split;
  }
  if (p.delegated === true) bar.delegated = true; // the flags are present only when set
  if (p.cancelled === true) bar.cancelled = true;
  return bar;
};

// the working lane shape while the caps cut things down
interface W { group: string; role: string; plain?: true; bars: TimelineBar[]; marks: TimelineMark[]; sent: Map<string, number>; recv: Map<string, number> }

export function buildAnswer(snap: ScanSnapshot, range: TimelineRange, now: number, alerts: Rows, caps?: Partial<Caps>): TimelineAnswer {
  try {
    const c: Caps = {
      lanes: caps?.lanes ?? TIMELINE_MAX_LANES,
      bars: caps?.bars ?? TIMELINE_MAX_BARS,
      links: caps?.links ?? TIMELINE_MAX_LINKS,
      bytes: caps?.bytes ?? TIMELINE_ANSWER_MAX,
    };
    const { from, to } = windowOf(range, now);
    if (!snap || typeof snap !== "object" || !Array.isArray(snap.lanes)) throw new Error("hostile snapshot"); // degrade below
    let partial = snap.partial === true;
    const inW = (t: number): boolean => typeof t === "number" && Number.isFinite(t) && t >= from && t <= to;

    // 1. the window filter: a lane with no period in the window is left out
    let lanes: W[] = [];
    for (const ld of snap.lanes) {
      if (typeof ld?.id?.group !== "string" || typeof ld?.id?.role !== "string") continue;
      const bars = (Array.isArray(ld.periods) ? ld.periods : [])
        .filter((p) => !!p && typeof p.s === "number" && typeof p.e === "number" && inWindow(p, from, to))
        .sort((a, b) => a.s - b.s)
        .map(barOf);
      if (bars.length === 0) continue;
      lanes.push({ group: ld.id.group, role: ld.id.role, ...(ld.id.plain === true ? { plain: true as const } : {}), bars, marks: [], sent: ld.sent ?? new Map(), recv: ld.recv ?? new Map() });
    }
    // the final lane order (group, role, plain last); link indexes refer to it
    const laneOrder = (a: W, b: W): number =>
      a.group < b.group ? -1 : a.group > b.group ? 1 : a.role < b.role ? -1 : a.role > b.role ? 1 : (a.plain === true ? 1 : 0) - (b.plain === true ? 1 : 0);

    // 2. the lane cap: keep the lanes whose NEWEST bar is latest
    if (lanes.length > c.lanes) {
      partial = true;
      lanes = [...lanes].sort((a, b) => b.bars[b.bars.length - 1]!.e - a.bars[a.bars.length - 1]!.e).slice(0, c.lanes);
      lanes.sort(laneOrder);
    } else {
      lanes.sort(laneOrder);
    }

    // 3. links: a sent id of lane A received by a DIFFERENT lane of the answer, sent time in the window, each id once
    let links: TimelineLink[] = [];
    for (let a = 0; a < lanes.length; a++) {
      for (const [id, as] of lanes[a]!.sent) {
        if (typeof id !== "string" || !inW(as)) continue;
        for (let b = 0; b < lanes.length; b++) {
          if (b === a) continue; // a self-link is not a handoff
          const bs = lanes[b]!.recv.get(id);
          if (typeof bs !== "number" || !Number.isFinite(bs)) continue;
          if (Math.abs(bs - as) > 31 * 86_400_000) continue; // a receiver timestamp absurdly far from the send is corrupt (B7.3)
          links.push({ a, as, b, bs });
          break; // each id once
        }
      }
    }
    links.sort((x, y) => x.as - y.as);
    if (links.length > c.links) {
      partial = true;
      links = links.slice(links.length - c.links); // the newest survive
    }

    // 4. marks: blocked/finished rows go to the NON-plain lead lane of the session, else dropped
    for (const row of alerts ?? []) {
      if (!row || typeof row !== "object") continue;
      if (row.kind !== "blocked" && row.kind !== "finished") continue;
      if (!inW(row.ts)) continue;
      if (typeof row.session !== "string" || row.session.length === 0) continue;
      const lane = lanes.find((l) => l.plain !== true && l.role === "lead" && l.group === row.session);
      if (lane === undefined) continue; // no lead lane = no marker
      lane.marks.push({ ts: row.ts, kind: row.kind });
    }
    for (const l of lanes) {
      l.marks.sort((a, b) => a.ts - b.ts);
      if (l.marks.length > MARKS_MAX) l.marks = l.marks.slice(l.marks.length - MARKS_MAX); // the newest kept
    }

    // drop the `count` oldest bars globally (by s); lanes left without bars are removed,
    // links re-indexed and re-filtered, marks of removed lanes go with the lane
    const dropOldestBars = (count: number): void => {
      const all: { lane: W; bar: TimelineBar }[] = [];
      for (const l of lanes) for (const b of l.bars) all.push({ lane: l, bar: b });
      all.sort((x, y) => x.bar.s - y.bar.s);
      const doomed = new Set<TimelineBar>(all.slice(0, count).map((x) => x.bar));
      const survivors: Array<{ old: W; w: W }> = [];
      for (const l of lanes) {
        const bars = l.bars.filter((b) => !doomed.has(b));
        if (bars.length > 0) survivors.push({ old: l, w: { ...l, bars } }); // lanes left without bars are removed
      }
      const idx = new Map<W, number>(); // OLD object -> NEW index (the copies have no identity link)
      survivors.forEach((s, i) => idx.set(s.old, i));
      links = links
        .filter((k) => idx.has(lanes[k.a]!) && idx.has(lanes[k.b]!))
        .map((k) => ({ ...k, a: idx.get(lanes[k.a]!)!, b: idx.get(lanes[k.b]!)! }));
      lanes = survivors.map((s) => s.w);
    };

    // 5. the bars cap: the oldest first, globally
    const totalBars = (): number => lanes.reduce((a, l) => a + l.bars.length, 0);
    if (totalBars() > c.bars) {
      partial = true;
      dropOldestBars(totalBars() - c.bars);
    }

    const assemble = (): TimelineAnswer => ({
      from,
      to,
      partial,
      reading: snap?.reading === true,
      skipped: typeof snap?.skipped === "number" && Number.isFinite(snap.skipped) ? snap.skipped : 0,
      lanes: lanes.map((l) => ({ group: l.group, role: l.role, ...(l.plain === true ? { plain: true as const } : {}), bars: l.bars, marks: l.marks })),
      links,
    });

    // 6. the bytes cap: the drop count comes from the MEASURED size so it converges in 1-2 rounds (B7.9a)
    let answer = assemble();
    let size = JSON.stringify(answer).length;
    while (totalBars() > 0 && size > c.bytes) {
      partial = true;
      dropOldestBars(Math.max(1, Math.ceil(totalBars() * (1 - c.bytes / size)) + 1));
      answer = assemble();
      size = JSON.stringify(answer).length;
    }
    return answer;
  } catch {
    // never throws: a hostile snapshot degrades to an empty incomplete answer
    const { from, to } = windowOf(range, now);
    return { from, to, partial: true, reading: false, skipped: 0, lanes: [], links: [] };
  }
}
