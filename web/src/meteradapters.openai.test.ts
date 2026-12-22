// lc68-T5: the OpenAI meter adapter (4th meter, only with a `usage.openai` key) and its status texts. The three old adapter test files stay untouched: without `openai` the three meters are exactly the old ones (RF7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAI_STALE_MS, type OpenAiPollState, type OpenAiUsage, type OpenAiWindow, type Usage } from "../../src/shared/usage.ts";
import { metersOf } from "./meteradapters.ts";
import { meterChip, meterRows } from "./meters.ts";
import { mostCritical, ringsOf } from "./usagerings.ts";
import { formatAsOf, OPENAI_RESET_NOTE, openAiStatusText } from "./usageformat.ts";
import { UNKNOWN_USAGE } from "./store.ts";

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const D = 86_400_000;
const w5 = (used: number, resetsAt = NOW + 2 * H): OpenAiWindow => ({ seconds: 18_000, usedPercent: used, resetsAt });
const wk = (used: number, resetsAt = NOW + 3 * D): OpenAiWindow => ({ seconds: 604_800, usedPercent: used, resetsAt });
const reading = (windows: OpenAiWindow[], o: Partial<{ state: "ok" | "stale"; checkedAt: number; limitReached: true; plan: string }> = {}): OpenAiUsage =>
  ({ state: o.state ?? "ok", checkedAt: o.checkedAt ?? NOW - 60_000, windows, ...(o.limitReached ? { limitReached: true as const } : {}), ...(o.plan !== undefined ? { plan: o.plan } : {}) });
const poll = (state: OpenAiPollState): Usage["openaiPoll"] => ({ state, checkedAt: NOW });
const usage = (o: Partial<Usage> = {}): Usage => ({ ...UNKNOWN_USAGE, ...o });
const oai = (openai: OpenAiUsage | undefined, p?: Usage["openaiPoll"], now = NOW) => metersOf(usage({ ...(openai ? { openai } : {}), ...(p ? { openaiPoll: p } : {}) }), now)[3]!;

const NOTE = {
  no_credentials: "OpenAI login not found: sign in with pi (openai-codex) and check openaiAuthFile in config.json",
  token_expired: "OpenAI login expired: use pi with openai-codex to renew",
  unauthorized: "OpenAI login rejected (401): sign in again with pi (openai-codex)",
  rate_limited: "OpenAI rate limit reached; trying again later",
  unavailable: "OpenAI usage is unavailable right now",
} as const;

test("RF7: without the openai key metersOf is exactly the three old meters, even with a stray poll state", () => {
  assert.deepEqual(metersOf(UNKNOWN_USAGE, NOW).map((m) => m.id), ["claude", "ollama", "radius"]);
  assert.equal(metersOf(usage({ openaiPoll: poll("ok") }), NOW).length, 3);
});

test("with the key: the 4th meter openai, title, provider, source; unconfigured gives no chip and 'No OpenAI reading yet'", () => {
  const ms = metersOf(usage({ openai: { state: "unconfigured" } }), NOW);
  assert.deepEqual(ms.map((m) => m.id), ["claude", "ollama", "radius", "openai"]);
  const m = ms[3]!;
  assert.deepEqual([m.title, m.providers, m.source, m.state, m.windows], ["OpenAI", ["openai-codex"], "api", "unconfigured", []]);
  assert.equal(m.note, "No OpenAI reading yet");
  assert.equal(meterChip(m, NOW), undefined);
  assert.deepEqual(meterRows(m, NOW), []);
});

test("5h + week: two windows in server order, chip openai 5h with value, tick and pace from fits, the week row has a reset and a tick", () => {
  const m = oai(reading([w5(37), wk(20)], { plan: "plus" }));
  assert.equal(m.state, "ok");
  assert.deepEqual(m.windows.map((w) => [w.id, w.label, w.chipLabel, w.windowSec]), [["5h", "5-hour", "openai 5h", 18_000], ["7d", "Week", "openai 7d", 604_800]]);
  const chip = meterChip(m, NOW)!;
  assert.equal(chip.label, "openai 5h");
  assert.equal(chip.value, "37%");
  assert.equal(chip.percent, 37);
  assert.equal(chip.level, "ok");
  assert.ok(chip.tick !== undefined && Math.abs(chip.tick - (18_000_000 - 2 * H) / 18_000_000) < 0.01, `tick ${chip.tick}`);
  assert.match(chip.aria, /^OpenAI 5-hour limit 37 % used, resets in 2h 0m\./);
  const rows = meterRows(m, NOW);
  assert.deepEqual(rows.map((r) => [r.label, r.percent, r.text]), [["5-hour", 37, "37% used"], ["Week", 20, "20% used"]]);
  assert.equal(rows[1]!.resetAtMs, NOW + 3 * D);
  assert.ok(rows[1]!.tick !== undefined && rows[1]!.tick > 0.5 && rows[1]!.tick < 0.6, `week tick ${rows[1]!.tick}`); // 4 of 7 days gone
  assert.deepEqual(m.lines, [`checked ${formatAsOf(NOW, NOW - 60_000)}`, "plan: plus"]);
});

test("a reset further away than one window after the reading draws no tick (fits)", () => {
  const rows = meterRows(oai(reading([w5(10, NOW + 6 * H), wk(10, NOW + 9 * D)])), NOW);
  assert.equal(rows[0]!.tick, undefined);
  assert.equal(rows[1]!.tick, undefined);
  assert.ok(rows[0]!.resetAtMs !== undefined, "the reset time is still shown");
});

test("weekly alone (Team plan): one window, chip openai 7d, no plan line without a plan", () => {
  const m = oai(reading([wk(55)]));
  assert.deepEqual(m.windows.map((w) => w.id), ["7d"]);
  assert.equal(meterChip(m, NOW)!.label, "openai 7d");
  assert.deepEqual(m.lines, [`checked ${formatAsOf(NOW, NOW - 60_000)}`]);
});

test("an unknown window length is labelled from its seconds and has no windowSec (no tick, no pace)", () => {
  const m = oai(reading([{ seconds: 7200, usedPercent: 40, resetsAt: NOW + H }, { seconds: 172_800, usedPercent: 5, resetsAt: NOW + D }, { seconds: 1800, usedPercent: 5, resetsAt: NOW + H / 4 }]));
  assert.deepEqual(m.windows.map((w) => [w.id, w.label, w.chipLabel, w.windowSec]), [["7200s", "2-hour", "openai 2h", undefined], ["172800s", "2-day", "openai 2d", undefined], ["1800s", "30-minute", "openai 30m", undefined]]);
  const chip = meterChip(m, NOW)!;
  assert.equal(chip.tick, undefined);
  assert.doesNotMatch(chip.aria, /pace/i);
});

test("a window whose reset time has passed shows 0% · reset with the reset note", () => {
  const m = oai(reading([w5(80, NOW - 1000), wk(20)]));
  assert.equal(m.windows[0]!.usedPercent, 0);
  assert.deepEqual(meterChip(m, NOW), { label: "openai 5h", value: "0% · reset", percent: 0, level: "ok", dim: false, aria: m.windows[0]!.aria });
  assert.equal(meterRows(m, NOW)[0]!.pace, OPENAI_RESET_NOTE);
  assert.equal(meterRows(m, NOW)[1]!.percent, 20);
});

test("stale by age (15 min + 1 ms) and by state: dim chip 'NN% · <as of>', note with the age; exactly 15 min is still ok", () => {
  const age = (ms: number) => oai(reading([w5(37)], { checkedAt: NOW - ms }));
  assert.equal(age(OPENAI_STALE_MS).state, "ok");
  const m = age(OPENAI_STALE_MS + 1);
  assert.equal(m.state, "stale");
  const asOf = formatAsOf(NOW, NOW - OPENAI_STALE_MS - 1);
  assert.deepEqual(meterChip(m, NOW), { label: "openai 5h", value: `37% · ${asOf}`, percent: 37, level: "ok", dim: true, aria: `OpenAI 5-hour limit 37 % used, resets in 2h 0m, as of ${asOf}` });
  assert.equal(m.note, `Last reading as of ${asOf} ago`);
  const s = oai(reading([w5(37)], { state: "stale" }));
  assert.equal(s.state, "stale");
  assert.equal(meterChip(s, NOW)!.dim, true);
});

test("each poll state wins or explains: the error states win on the chip and keep the rows, with the pinned notes", () => {
  for (const [ps, chip] of [["unauthorized", "openai login rejected"], ["rate_limited", "openai busy"], ["unavailable", "openai unavailable"]] as const) {
    const m = oai(reading([w5(37)]), poll(ps));
    assert.equal(m.state, ps);
    assert.equal(m.note, NOTE[ps]);
    assert.equal(meterChip(m, NOW)!.label, chip);
    assert.equal(meterRows(m, NOW).length, 1, `${ps} keeps the last reading drawn`);
  }
  const none = oai({ state: "unconfigured" }, poll("unauthorized"));
  assert.deepEqual([none.state, none.windows], ["unauthorized", []]);
});

test("token_expired: with a reading it is stale + note (chip dim); without one unconfigured + note, no chip", () => {
  const m = oai(reading([w5(37)]), poll("token_expired"));
  assert.equal(m.state, "stale");
  assert.equal(m.note, NOTE.token_expired);
  assert.equal(meterChip(m, NOW)!.dim, true);
  assert.equal(meterChip(m, NOW)!.label, "openai 5h");
  const n = oai({ state: "unconfigured" }, poll("token_expired"));
  assert.deepEqual([n.state, n.note, meterChip(n, NOW)], ["unconfigured", NOTE.token_expired, undefined]);
});

test("no_credentials: without a reading unconfigured + note; a poll state ok + a reading is ok without a note", () => {
  const n = oai({ state: "unconfigured" }, poll("no_credentials"));
  assert.deepEqual([n.state, n.note, meterChip(n, NOW)], ["unconfigured", NOTE.no_credentials, undefined]);
  const ok = oai(reading([w5(37)]), poll("ok"));
  assert.deepEqual([ok.state, ok.note], ["ok", undefined]);
  const absent = oai(reading([w5(37)]));
  assert.deepEqual([absent.state, absent.note], ["ok", undefined]);
});

test("limitReached: the first window is shown at 100 % (crit chip) and the note says so; a lower used value never lowers it", () => {
  const m = oai(reading([w5(62), wk(10)], { limitReached: true }));
  const chip = meterChip(m, NOW)!;
  assert.deepEqual([chip.percent, chip.level, chip.value], [100, "crit", "100% ▲"]);
  assert.match(m.note ?? "", /^OpenAI limit reached/);
  assert.equal(meterRows(m, NOW)[1]!.percent, 10, "only the first window is forced");
  assert.equal(oai(reading([w5(100)], { limitReached: true })).windows[0]!.usedPercent, 100);
});

test("openAiStatusText: the same notes without a meter; undefined while all is well", () => {
  assert.equal(openAiStatusText(undefined, undefined, NOW), "No OpenAI reading yet");
  assert.equal(openAiStatusText(reading([w5(1)]), undefined, NOW), undefined);
  assert.equal(openAiStatusText(reading([w5(1)]), { state: "ok" }, NOW), undefined);
  for (const ps of ["no_credentials", "token_expired", "unauthorized", "rate_limited", "unavailable"] as const) assert.equal(openAiStatusText(reading([w5(1)]), { state: ps }, NOW), NOTE[ps]);
});

test("rings: openai after claude in the meter order, the worst one is the most critical", () => {
  const u = usage({
    claude: { state: "ok", updatedAt: (NOW - 60_000) / 1000, windows: { "5h": { utilization: 0.1, resetsAt: (NOW + H) / 1000 } } },
    openai: reading([w5(10)]),
  });
  assert.deepEqual(ringsOf(metersOf(u, NOW), NOW).map((r) => r.id), ["claude", "openai"]);
  const all = ringsOf(metersOf({ ...u, openai: reading([w5(95)]) }, NOW), NOW);
  assert.equal(mostCritical(all)!.id, "openai", "95% is the worst");
});
