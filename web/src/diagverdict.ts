// [lc49 T7] The pure verdict and version summary of the Diagnostics tab. No signals, no DOM, no clock of its own: `now` is the corrected clock, passed in.
// The quota percent is derived like the quota tab does it (usageformat.ts), so the two never disagree.
import type { Diag } from "../../src/shared/diag.ts";
import type { QueueAnswer } from "../../src/shared/queueview.ts";
import { ACTIVITY_KIND_TEXT } from "../../src/shared/activity.ts";
import type { SessionSummary } from "../../src/shared/protocol.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { creditsUsed, openAiIsStale, radiusIsStale, windowAt } from "./usageformat.ts";

export type Level = "ready" | "busy" | "notready" | "unknown";
export interface Verdict { level: Level; reasons: string[] }
export interface VerdictInput {
  diag: Diag | undefined; snapshotAt: number | undefined; now: number; // epoch ms, the corrected clock
  connection: "up" | "down"; sessions: SessionSummary[]; usage: Usage | undefined;
}

const GB = 1024 ** 3; // as df: 1 GB = 2^30 bytes
const SNAPSHOT_MAX_AGE_MS = 45_000;
const clamp = (n: number): number => Math.min(100, Math.max(0, n));

/** One provider's reading: percent used and whether money is left to spend past 100 %. undefined = no usable reading (unconfigured, stale, broken). */
export interface Quota { percent: number; moneyLeft: boolean }

function claudeQuota(c: Usage["claude"], now: number): Quota | undefined {
  if (c.state !== "ok") return undefined; // stale = n/a
  const ps = (["5h", "7d"] as const).flatMap((k) => { const w = windowAt(c.windows[k], now); return w ? [clamp(w.utilization * 100)] : []; }); // a reset window counts as 0
  return ps.length ? { percent: Math.max(...ps), moneyLeft: false } : undefined;
}

function ollamaQuota(o: Usage["ollama"]): Quota | undefined {
  if (o.state !== "ok") return undefined;
  const percent = o.plan === "credits" ? creditsUsed(o) : Math.max(100 - clamp(o.session.remainingPercent), 100 - clamp(o.weekly.remainingPercent));
  return { percent, moneyLeft: o.purchasedUsd > 0 };
}

function radiusQuota(r: Usage["radius"], now: number): Quota | undefined {
  if (r === undefined || r.state === "unconfigured" || radiusIsStale(r, now)) return undefined;
  return { percent: r.allowance > 0 ? clamp((r.used * 100) / r.allowance) : 0, moneyLeft: r.overflow && r.available > 0 };
}

function openaiQuota(o: Usage["openai"], now: number): Quota | undefined {
  if (o === undefined || o.state === "unconfigured" || openAiIsStale(o, now) || o.windows.length === 0) return undefined;
  const percent = o.limitReached === true ? 100 : Math.max(...o.windows.map((w) => (w.resetsAt <= now ? 0 : clamp(w.usedPercent))));
  return { percent, moneyLeft: false };
}

/** The providers' readings, derived once for the verdict AND the tab, so the two never disagree. */
export function quotaReadings(u: Usage | undefined, now: number): { claude?: Quota; ollama?: Quota; radius?: Quota; openai?: Quota } {
  const claude = claudeQuota(u?.claude ?? { state: "unconfigured" }, now);
  const ollama = ollamaQuota(u?.ollama ?? { state: "unconfigured" });
  const radius = radiusQuota(u?.radius, now);
  const openai = openaiQuota(u?.openai, now);
  return { ...(claude ? { claude } : {}), ...(ollama ? { ollama } : {}), ...(radius ? { radius } : {}), ...(openai ? { openai } : {}) };
}

const NEXT_STEPS: readonly (readonly [RegExp, string])[] = [
  [/^No connection$/, "Check this device's network."],
  [/^No reading yet$/, "Wait a moment or press Refresh."],
  [/^Reading is old$/, "Press Refresh. If it stays old, restart the relay server."],
  [/herdr session/, "Open its terminals or start it again from the sidebar."],
  [/^Disk /, "Free space on that disk."],
  [/^High load$/, "Let running work finish before you start more."],
  [/^Low free memory$/, "Stop agents or programs you do not need."],
  [/quota/i, "See Usage & budget for when the limit resets."],
  [/^A container project/, "Check the project listed below before you start it again."],
];
/** What to do about one of `verdict`'s reasons [lc85 D7]; an unknown reason gets no advice. */
export const nextStep = (reason: string): string | undefined => NEXT_STEPS.find(([re]) => re.test(reason))?.[1];

export function verdict(i: VerdictInput): Verdict {
  if (i.connection === "down") return { level: "unknown", reasons: ["No connection"] };
  if (i.diag === undefined || i.snapshotAt === undefined) return { level: "unknown", reasons: ["No reading yet"] };
  if (i.now - i.snapshotAt > SNAPSHOT_MAX_AGE_MS) return { level: "unknown", reasons: ["Reading is old"] };
  const d = i.diag;
  const notready: string[] = [];
  const busy: string[] = [];

  const running = i.sessions.some((s) => s.state === "running");
  const lost = i.sessions.some((s) => s.state === "disconnected" || s.state === "incompatible");
  if (lost) (running ? busy : notready).push(running ? "A herdr session is lost" : "No herdr session is running");

  for (const k of d.disks) {
    if (k.freeB < Math.min(5 * GB, 0.05 * k.totalB)) notready.push(`Disk ${k.id} is almost full`);
    else if (k.freeB < Math.min(20 * GB, 0.15 * k.totalB)) busy.push(`Disk ${k.id} is getting full`);
  }
  if (d.load5 !== undefined && d.cores > 0 && d.load5 / d.cores > 1) busy.push("High load");
  if (d.memTotalB > 0 && d.memFreeB / d.memTotalB < 0.1) busy.push("Low free memory");

  const quotas = Object.values(quotaReadings(i.usage, i.now));
  if (quotas.length && quotas.every((q) => q.percent >= 100 && !q.moneyLeft)) notready.push("All quotas are used up");
  else if (quotas.some((q) => q.percent > 90)) busy.push("A quota is nearly used up");

  if (d.git !== undefined && d.git.tamper.length > 0) notready.push("A container project was flagged: review it before its next start");
  if (d.git !== undefined && d.git.unverified.length > 0) busy.push("A container project could not be checked: review it before its next start");

  const reasons = [...notready, ...busy];
  return { level: notready.length ? "notready" : busy.length ? "busy" : "ready", reasons };
}

/** The flagged container projects for the Diagnostics tab: tamper first, then unverified; a name in both lists once, as tamper. Names are returned as given (the view shows text nodes). */
export function gitLines(d: Diag | undefined): { name: string; text: string }[] {
  const tamper = d?.git?.tamper ?? [];
  const unverified = (d?.git?.unverified ?? []).filter((n) => !tamper.includes(n));
  return [...tamper.map((name) => ({ name, text: ACTIVITY_KIND_TEXT.git_tamper })), ...unverified.map((name) => ({ name, text: ACTIVITY_KIND_TEXT.git_unverified }))];
}

/** The selected session's queue answer in one line [lc89]; undefined without a readable answer. */
export function queueLine(a: QueueAnswer): string | undefined {
  if (a.state !== "ok" && a.state !== "none") return undefined;
  const sent = a.workers.filter((w) => w.running !== undefined && w.running.dropped !== true).length; // direct assignments are not in `running`
  const queued = a.workers.reduce((n, w) => n + w.queuedCount, 0);
  const held = a.workers.filter((w) => w.held).length;
  const hold = a.holdAll ? ", all on hold" : held > 0 ? `, ${held} on hold` : "";
  return `${sent} sent from the queue, ${queued} queued${hold}${a.skipped > 0 ? `, ${a.skipped} entries skipped` : ""}`;
}

/** Agents working / blocked, summed over the running sessions (the hub fills counts for every session). */
export function agentTotals(sessions: SessionSummary[]): { working: number; blocked: number } {
  let working = 0, blocked = 0;
  for (const s of sessions) if (s.state === "running") { working += s.counts.working; blocked += s.counts.blocked; }
  return { working, blocked };
}

export type VersionSummary = "unreadable" | "restart" | "rebuild" | "reload" | "same";
/** One line when several differ at once: absent, then checkout != running, then build != running, then browser != build. An absent value is never equal. */
export function versionSummary(v: { running?: string; checkout?: string; build?: string; browser?: string }): VersionSummary {
  if (!v.running || !v.checkout || !v.build || !v.browser) return "unreadable";
  if (v.checkout !== v.running) return "restart";
  if (v.build !== v.running) return "rebuild";
  if (v.browser !== v.build) return "reload";
  return "same";
}

export const gb = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;

/** `412.3 GB free of 931.5 GB (519.2 GB used, 56 %)`; the percent is used / (used + free), as df. */
export function diskLine(d: { usedB: number; freeB: number; totalB: number }): string {
  const pct = d.usedB + d.freeB > 0 ? Math.round((d.usedB * 100) / (d.usedB + d.freeB)) : 0;
  return `${gb(d.freeB)} free of ${gb(d.totalB)} (${gb(d.usedB)} used, ${pct} %)`;
}

/** Uptime in its two biggest units: 42s, 7m, 3h 20m, 2d 4h. */
export function uptimeText(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
