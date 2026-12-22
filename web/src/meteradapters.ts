// lc52: the existing usage sources (Claude headers, Ollama API, Radius API) as provider-neutral Meters. A copy of what the retired per-provider chip and row functions said
// today (their output is the oracle, see meteradapters.test.ts); the only new behaviour is the Ollama tick and pace. Units: Meter.checkedAt and resetsAt are epoch ms; Claude's file is in seconds.
import type { ClaudeUsage, OllamaUsage, OpenAiUsage, RadiusUsage, Usage } from "../../src/shared/usage.ts";
import type { Meter, MeterWindow } from "./meters.ts";
import {
  claudeStatusText, clampPct, creditsUsed, formatAsOf, formatResetIn, localTime, ollamaStatusText, OPENAI_RESET_NOTE, openAiIsStale, openAiStatusText, radiusIsStale, radiusStatusText, RESET_NOTE, usd, usd2, windowAt,
} from "./usageformat.ts";

const CLAUDE_WINDOWS = [
  { id: "5h", label: "5-hour window", long: "5-hour", windowSec: 18_000 },
  { id: "7d", label: "7-day window", long: "7-day", windowSec: 604_800 },
] as const;

const finiteMs = (ms: number): number | undefined => (Number.isFinite(ms) ? ms : undefined);
const opt = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]?: V }));

function claudeMeter(c: ClaudeUsage, nowMs: number): Meter {
  const stale = c.state === "stale";
  const windows: MeterWindow[] = [];
  if (c.state !== "unconfigured") {
    const asOf = formatAsOf(nowMs, c.updatedAt * 1000);
    for (const k of CLAUDE_WINDOWS) {
      const w = c.windows[k.id];
      const x = windowAt(w, nowMs);
      if (!w || !x) continue;
      const base = { id: k.id, label: k.label, chipLabel: `claude ${k.id}`, windowSec: k.windowSec, ...opt("resetsAt", x.resetsAt === undefined ? undefined : finiteMs(x.resetsAt * 1000)) };
      if (x.reset) { // known to have reset: the old reading no longer counts (see windowAt)
        windows.push({ ...base, usedPercent: 0, reset: true, chipValue: "0% · reset", resetNote: RESET_NOTE, aria: `Claude ${k.long} limit reset at ${localTime((x.resetsAt as number) * 1000)}, new reading with the next request` });
        continue;
      }
      const pct = Math.round(clampPct(x.utilization * 100));
      const reset = x.resetsAt === undefined ? "" : `, resets ${formatResetIn(nowMs, x.resetsAt * 1000)}`;
      windows.push({
        ...base, usedPercent: x.utilization * 100, raw: String(w.utilization), aria: `Claude ${k.long} limit ${pct} % used${reset}${stale ? `, as of ${asOf}` : ""}`,
        ...(stale ? { chipValue: `${pct}% · ${asOf}` } : {}),
      });
    }
  }
  const note = claudeStatusText(c, nowMs);
  return {
    id: "claude", providers: ["claude-bridge"], title: "Claude", source: "headers", state: c.state, windows,
    ...(c.state !== "unconfigured" ? { checkedAt: c.updatedAt * 1000 } : {}),
    ...(c.state === "ok" ? { lines: [`as of ${formatAsOf(nowMs, c.updatedAt * 1000)}${c.status ? ` · ${c.status}` : ""}`] } : {}),
    ...opt("note", note),
  };
}

/** A window length only when the reset lies inside one window after the READING (a lapsed period or another plan length must not draw a wrong tick) and is still ahead of NOW (a reading can stay ok past its reset between polls). */
const fits = (resetsAt: number | undefined, checkedAt: number, windowSec: number, nowMs: number): { windowSec?: number } =>
  resetsAt !== undefined && resetsAt > checkedAt && resetsAt > nowMs && resetsAt - checkedAt <= windowSec * 1000 ? { windowSec } : {};

function ollamaMeter(o: OllamaUsage, nowMs: number): Meter {
  const windows: MeterWindow[] = [];
  if (o.state === "ok" && o.plan === "credits") {
    const p = creditsUsed(o);
    const until = finiteMs(Date.parse(o.until));
    const len = (Date.parse(o.until) - Date.parse(o.from)) / 1000;
    windows.push({
      id: "credits", label: "Included credits", usedPercent: p, text: `${usd(o.balanceUsd)} of ${usd(o.allowanceUsd)} left`, chipLabel: "ollama", chipValue: usd(o.balanceUsd),
      aria: `Ollama credits ${usd(o.balanceUsd)} of ${usd(o.allowanceUsd)} left`, ...opt("resetsAt", until), ...(Number.isFinite(len) && len > 0 ? fits(until, o.checkedAt, len, nowMs) : {}),
    });
  } else if (o.state === "ok") {
    for (const [id, label, w, sec] of [["session", "Session", o.session, 18_000], ["week", "Week", o.weekly, 604_800]] as const) {
      const left = clampPct(w.remainingPercent);
      const resetsAt = finiteMs(Date.parse(w.resetsAt));
      windows.push({
        id, label, usedPercent: 100 - left, text: `${Math.round(left)}% left`, ...opt("resetsAt", resetsAt), ...fits(resetsAt, o.checkedAt, sec, nowMs),
        ...(id === "session" ? { chipLabel: "ollama", aria: `Ollama session limit ${Math.round(100 - left)} % used${resetsAt !== undefined ? `, resets ${formatResetIn(nowMs, resetsAt)}` : ""}` } : {}),
      });
    }
  }
  const note = ollamaStatusText(o);
  return {
    id: "ollama", providers: ["ollama-cloud"], title: "Ollama", source: "api", state: o.state, windows,
    ...opt("checkedAt", o.checkedAt),
    ...(o.state === "ok" ? { lines: [`checked ${formatAsOf(nowMs, o.checkedAt)}${o.purchasedUsd > 0 ? ` · purchased ${usd(o.purchasedUsd)}` : ""}`] } : {}),
    ...opt("note", note),
  };
}

const RADIUS_PERIOD_SEC = 31 * 86_400; // shortcut: a fixed 31-day Radius period (the owner's statement), upgrade when the API gives current_period_start

function radiusMeter(r: RadiusUsage | undefined, poll: Usage["radiusPoll"], nowMs: number): Meter {
  const reading = r !== undefined && r.state !== "unconfigured" ? r : undefined;
  const stale = reading !== undefined && radiusIsStale(reading, nowMs);
  const ps = poll?.state;
  const state: Meter["state"] = ps === "unauthorized" || ps === "rate_limited" || ps === "unavailable" ? ps : ps === "no_key" || reading === undefined ? "unconfigured" : stale ? "stale" : "ok";
  const note = radiusStatusText(r, poll, nowMs);
  return {
    id: "radius", providers: ["radius"], title: "Radius", source: "api", state, // the client reading has periodEnd only: the window length is the fixed period, kept only where `fits` says so
    windows: reading === undefined ? [] : [{
      id: "credit", label: "Plan credit", usedPercent: reading.allowance > 0 ? (reading.used * 100) / reading.allowance : 0, resetsAt: reading.periodEnd, ...fits(reading.periodEnd, reading.checkedAt, RADIUS_PERIOD_SEC, nowMs), chipLabel: "radius",
      text: `${usd2(reading.used)} / ${usd2(reading.allowance)} USD${stale ? " (stale)" : ""}`,
      aria: `Radius plan credit ${usd(reading.used)} of ${usd(reading.allowance)} used, resets ${formatResetIn(nowMs, reading.periodEnd)}${stale ? ", reading is old" : ""}`,
    }],
    ...(reading !== undefined ? { checkedAt: reading.checkedAt, lines: [`checked ${formatAsOf(nowMs, reading.checkedAt)}`] } : {}),
    ...opt("note", note),
  };
}

/** A window length the app has no name for: from its seconds, whole days, else whole hours, else minutes. */
function unknownLen(sec: number): { id: string; label: string; chip: string; noun: string } {
  const [n, unit, short] = sec % 86_400 === 0 ? [sec / 86_400, "day", "d"] : sec % 3600 === 0 ? [sec / 3600, "hour", "h"] : [Math.max(1, Math.round(sec / 60)), "minute", "m"];
  return { id: `${sec}s`, label: `${n}-${unit}`, chip: `${n}${short}`, noun: `${n}-${unit}` };
}

function openAiMeter(o: OpenAiUsage, poll: Usage["openaiPoll"], nowMs: number): Meter {
  const reading = o.state !== "unconfigured" ? o : undefined;
  const ps = poll?.state;
  const state: Meter["state"] = ps === "unauthorized" || ps === "rate_limited" || ps === "unavailable" ? ps
    : reading === undefined ? "unconfigured" : ps === "token_expired" || openAiIsStale(reading, nowMs) ? "stale" : "ok";
  const stale = state === "stale";
  const windows: MeterWindow[] = [];
  if (reading !== undefined) {
    const asOf = formatAsOf(nowMs, reading.checkedAt);
    reading.windows.forEach((w, i) => {
      const known = w.seconds === 18_000 ? { id: "5h", label: "5-hour", chip: "5h", noun: "5-hour" } : w.seconds === 604_800 ? { id: "7d", label: "Week", chip: "7d", noun: "7-day" } : unknownLen(w.seconds);
      const base = { id: known.id, label: known.label, chipLabel: `openai ${known.chip}`, resetsAt: w.resetsAt, ...(known.id === "5h" || known.id === "7d" ? fits(w.resetsAt, reading.checkedAt, w.seconds, nowMs) : {}) };
      const name = `OpenAI ${known.noun}`;
      if (w.resetsAt <= nowMs) { // known to have reset: the old reading no longer counts
        windows.push({ ...base, usedPercent: 0, reset: true, chipValue: "0% · reset", resetNote: OPENAI_RESET_NOTE, aria: `${name} limit reset at ${localTime(w.resetsAt)}, new reading with the next poll` });
        return;
      }
      const used = i === 0 && reading.limitReached === true ? Math.max(w.usedPercent, 100) : w.usedPercent;
      const pct = Math.round(clampPct(used));
      windows.push({ ...base, usedPercent: used, aria: `${name} limit ${pct} % used, resets ${formatResetIn(nowMs, w.resetsAt)}${stale ? `, as of ${asOf}` : ""}`, ...(stale ? { chipValue: `${pct}% · ${asOf}` } : {}) });
    });
  }
  return {
    id: "openai", providers: ["openai-codex"], title: "OpenAI", source: "api", authWord: "login", state, windows,
    ...(reading !== undefined ? { checkedAt: reading.checkedAt, lines: [`checked ${formatAsOf(nowMs, reading.checkedAt)}`, ...(reading.plan !== undefined ? [`plan: ${reading.plan}`] : [])] } : {}),
    ...opt("note", openAiStatusText(o, poll, nowMs)),
  };
}

/** The three meters, always in this order and always all three (the Settings block renders even while unconfigured), plus OpenAI as the 4th ONLY when the payload has an `openai` key (never a card for users without openaiAuthFile). `claudePoll` is ignored on purpose. */
export function metersOf(u: Usage, nowMs: number): Meter[] {
  const ms = [claudeMeter(u.claude, nowMs), ollamaMeter(u.ollama, nowMs), radiusMeter(u.radius, u.radiusPoll, nowMs)];
  return u.openai === undefined ? ms : [...ms, openAiMeter(u.openai, u.openaiPoll, nowMs)];
}
