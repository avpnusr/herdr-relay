import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentTotals, diskLine, gitLines, uptimeText, gb, quotaReadings, verdict, versionSummary, type VerdictInput , nextStep } from "./diagverdict.ts";
import type { Diag } from "../../src/shared/diag.ts";
import { ACTIVITY_KIND_TEXT } from "../../src/shared/activity.ts";
import type { SessionSummary } from "../../src/shared/protocol.ts";
import type { Usage } from "../../src/shared/usage.ts";

const GB = 1024 ** 3;
const NOW = 1_800_000_000_000;
const disk = (freeGb: number, totalGb: number, id: "home" | "root" = "home") => ({ id, usedB: (totalGb - freeGb) * GB, freeB: freeGb * GB, totalB: totalGb * GB });
const healthy = (over: Partial<Diag> = {}): Diag => ({ uptimeS: 10, versions: {}, disks: [disk(400, 931)], load5: 0.5, cores: 4, memFreeB: 8 * GB, memTotalB: 16 * GB, ...over });
const counts = (working = 0, blocked = 0) => ({ idle: 0, working, blocked, done: 0, unknown: 0 });
const sess = (state: SessionSummary["state"], working = 0, blocked = 0, name = "s"): SessionSummary => ({ name, state, directory: "/x", counts: counts(working, blocked) });
const input = (o: Partial<VerdictInput> = {}): VerdictInput => ({ diag: healthy(), snapshotAt: NOW - 1000, now: NOW, connection: "up", sessions: [sess("running")], usage: undefined, ...o });
const lv = (o: Partial<VerdictInput>) => verdict(input(o)).level;

test("positive control: a healthy snapshot is ready with no reasons", () => {
  assert.deepEqual(verdict(input()), { level: "ready", reasons: [] });
});

test("unknown: connection down, no snapshot, a snapshot older than 45 s (exactly 45 s is still fresh)", () => {
  assert.equal(lv({ connection: "down" }), "unknown");
  assert.equal(lv({ diag: undefined, snapshotAt: undefined }), "unknown");
  assert.equal(lv({ snapshotAt: undefined }), "unknown");
  assert.equal(lv({ snapshotAt: NOW - 45_001 }), "unknown");
  assert.equal(lv({ snapshotAt: NOW - 45_000 }), "ready");
  // unknown beats a bad reading: never a verdict from stale data
  assert.equal(lv({ connection: "down", diag: healthy({ disks: [disk(1, 931)] }) }), "unknown");
});

test("herdr: no running session + a disconnected/incompatible one = notready; stopped alone is not a reason; no session = n/a", () => {
  assert.equal(lv({ sessions: [sess("disconnected")] }), "notready");
  assert.equal(lv({ sessions: [sess("incompatible"), sess("stopped")] }), "notready");
  assert.equal(lv({ sessions: [sess("stopped"), sess("stopped")] }), "ready");
  assert.equal(lv({ sessions: [] }), "ready");
  assert.equal(lv({ sessions: [sess("running")] }), "ready");
});

test("herdr: a lost session next to a running one is busy, not notready", () => {
  assert.equal(lv({ sessions: [sess("running"), sess("disconnected")] }), "busy");
  assert.equal(lv({ sessions: [sess("running"), sess("incompatible")] }), "busy");
  assert.equal(lv({ sessions: [sess("running"), sess("stopped")] }), "ready");
});

test("disk notready: below min(5 GB, 5 %) of the disk", () => {
  assert.equal(lv({ diag: healthy({ disks: [disk(4.99, 931)] }) }), "notready"); // big disk: 5 GB is the smaller limit
  assert.equal(lv({ diag: healthy({ disks: [disk(5, 931)] }) }), "busy", "exactly 5 GB is not below");
  assert.equal(lv({ diag: healthy({ disks: [disk(40, 931)] }) }), "ready", "931 GB disk with 40 GB free: not notready (and above the busy limit of 20 GB). The plan text says busy; the spec thresholds win");
  assert.equal(lv({ diag: healthy({ disks: [disk(4, 100)] }) }), "notready");
  assert.equal(lv({ diag: healthy({ disks: [disk(5, 100)] }) }), "busy", "100 GB: 5 % = 5 GB, exactly is not below");
  assert.equal(lv({ diag: healthy({ disks: [disk(1.9, 40)] }) }), "notready", "small disk: 5 % = 2 GB is the smaller limit");
  assert.equal(lv({ diag: healthy({ disks: [disk(2.1, 40)] }) }), "busy", "small disk: 2.1 GB is above 5 % but below 15 %");
});

test("disk busy: below min(20 GB, 15 %)", () => {
  assert.equal(lv({ diag: healthy({ disks: [disk(19.9, 931)] }) }), "busy");
  assert.equal(lv({ diag: healthy({ disks: [disk(20, 931)] }) }), "ready");
  assert.equal(lv({ diag: healthy({ disks: [disk(14.9, 100)] }) }), "busy");
  assert.equal(lv({ diag: healthy({ disks: [disk(15, 100)] }) }), "ready");
  assert.equal(lv({ diag: healthy({ disks: [disk(5.9, 40)] }) }), "busy", "40 GB: 15 % = 6 GB is the smaller limit");
  assert.equal(lv({ diag: healthy({ disks: [disk(6, 40)] }) }), "ready");
});

test("disk: the worst of two disks counts; no disk is not a reason", () => {
  assert.equal(lv({ diag: healthy({ disks: [disk(400, 931), disk(3, 100, "root")] }) }), "notready");
  assert.equal(lv({ diag: healthy({ disks: [disk(400, 931), disk(10, 100, "root")] }) }), "busy");
  assert.equal(lv({ diag: healthy({ disks: [] }) }), "ready");
  assert.equal(lv({ diag: healthy({ disks: [{ id: "home", usedB: 0, freeB: 0, totalB: 0 }] }) }), "ready", "a zero-size disk does not divide by zero");
});

test("load: load5 / cores > 1 is busy (exactly 1 is not); absent load or zero cores never worsens", () => {
  assert.equal(lv({ diag: healthy({ load5: 4.01, cores: 4 }) }), "busy");
  assert.equal(lv({ diag: healthy({ load5: 4, cores: 4 }) }), "ready");
  const { load5: _l, ...noLoad } = healthy();
  assert.equal(lv({ diag: noLoad as Diag }), "ready");
  assert.equal(lv({ diag: healthy({ load5: 9, cores: 0 }) }), "ready");
});

test("memory: free / total < 10 % is busy (exactly 10 % is not); zero total never worsens", () => {
  assert.equal(lv({ diag: healthy({ memFreeB: 1.59 * GB, memTotalB: 16 * GB }) }), "busy");
  assert.equal(lv({ diag: healthy({ memFreeB: 1.6 * GB, memTotalB: 16 * GB }) }), "ready");
  assert.equal(lv({ diag: healthy({ memFreeB: 0, memTotalB: 0 }) }), "ready");
});

const claude = (state: "ok" | "stale", u5: number | undefined, resetsAt?: number, u7?: number): Usage["claude"] => ({
  state, updatedAt: NOW / 1000, windows: { ...(u5 !== undefined ? { "5h": { utilization: u5, ...(resetsAt !== undefined ? { resetsAt } : {}) } } : {}), ...(u7 !== undefined ? { "7d": { utilization: u7 } } : {}) },
});
const ollamaCredits = (balanceUsd: number, purchasedUsd = 0): Usage["ollama"] => ({ state: "ok", plan: "credits", checkedAt: NOW, balanceUsd, allowanceUsd: 100, purchasedUsd, from: "2026-12-01T00:00:00Z", until: "2027-01-01T00:00:00Z" });
const radius = (used: number, o: { overflow?: boolean; available?: number; state?: "ok" | "stale"; checkedAt?: number } = {}): Usage["radius"] => ({ state: o.state ?? "ok", checkedAt: o.checkedAt ?? NOW - 1000, periodEnd: NOW + 1e9, allowance: 100, used, overflow: o.overflow ?? false, available: o.available ?? 0 });
const usage = (u: Partial<Usage>): Usage => ({ ollama: { state: "unconfigured" }, claude: { state: "unconfigured" }, ...u });

test("quota busy: any known provider above 90 % (exactly 90 is not); positive control at 90", () => {
  assert.equal(lv({ usage: usage({ claude: claude("ok", 0.9) }) }), "ready");
  assert.equal(lv({ usage: usage({ claude: claude("ok", 0.91) }) }), "busy");
  assert.equal(lv({ usage: usage({ claude: claude("ok", 0.2, undefined, 0.95) }) }), "busy", "the highest window of the provider counts");
  assert.equal(lv({ usage: usage({ ollama: ollamaCredits(9) }) }), "busy"); // 91 % used
  assert.equal(lv({ usage: usage({ ollama: ollamaCredits(10) }) }), "ready"); // 90 %
  assert.equal(lv({ usage: usage({ ollama: { state: "ok", plan: "legacy", checkedAt: NOW, purchasedUsd: 0, session: { remainingPercent: 50, resetsAt: "2027-01-01T00:00:00Z" }, weekly: { remainingPercent: 5, resetsAt: "2027-01-01T00:00:00Z" } } }) }), "busy", "legacy: week 95 % used");
  assert.equal(lv({ usage: usage({ radius: radius(91) }) }), "busy");
  assert.equal(lv({ usage: usage({ radius: radius(90) }) }), "ready");
});

test("quota notready: EVERY known provider exhausted; one exhausted next to a fine one is only busy", () => {
  const full = { claude: claude("ok", 1), ollama: ollamaCredits(0), radius: radius(100) };
  assert.equal(lv({ usage: usage(full) }), "notready");
  assert.equal(lv({ usage: usage({ claude: full.claude }) }), "notready", "a single known provider that is exhausted");
  assert.equal(lv({ usage: usage({ claude: full.claude, ollama: ollamaCredits(50) }) }), "busy", "one exhausted + one fine = busy, not notready");
  assert.equal(lv({ usage: usage({ claude: claude("ok", 0.99), ollama: ollamaCredits(0) }) }), "busy", "99 % is not exhausted");
  assert.equal(lv({ usage: usage({ claude: claude("ok", 1), ollama: ollamaCredits(0), radius: radius(50) }) }), "busy");
});

test("quota: money left means not exhausted (Ollama purchasedUsd > 0, Radius overflow with available > 0)", () => {
  assert.equal(lv({ usage: usage({ ollama: ollamaCredits(0, 5) }) }), "busy", "100 % but purchased credit left: busy (over 90), not notready");
  assert.equal(lv({ usage: usage({ ollama: ollamaCredits(0, 0) }) }), "notready", "positive control: no purchased credit");
  assert.equal(lv({ usage: usage({ radius: radius(100, { overflow: true, available: 20 }) }) }), "busy");
  assert.equal(lv({ usage: usage({ radius: radius(100, { overflow: true, available: 0 }) }) }), "notready", "overflow without money available");
  assert.equal(lv({ usage: usage({ radius: radius(100, { overflow: false, available: 20 }) }) }), "notready", "available without overflow is not money to spend");
});

test("quota: a Claude window past its resetsAt counts as 0; a stale or unconfigured or too-old reading is ignored", () => {
  const past = NOW / 1000 - 10;
  const future = NOW / 1000 + 3600;
  assert.equal(lv({ usage: usage({ claude: claude("ok", 1, past) }) }), "ready", "reset window = 0 %, not exhausted");
  assert.equal(lv({ usage: usage({ claude: claude("ok", 1, future) }) }), "notready", "positive control: same reading before the reset");
  assert.equal(lv({ usage: usage({ claude: claude("stale", 1, future) }) }), "ready");
  assert.equal(lv({ usage: usage({ claude: { state: "unconfigured" } }) }), "ready");
  assert.equal(lv({ usage: usage({ radius: radius(100, { state: "stale" }) }) }), "ready");
  assert.equal(lv({ usage: usage({ radius: radius(100, { checkedAt: NOW - 3 * 3600_000 }) }) }), "ready", "an old reading marked ok is stale by the page's age check");
  assert.equal(lv({ usage: usage({ radius: { state: "unconfigured" } }) }), "ready");
  assert.equal(lv({ usage: usage({ ollama: { state: "unavailable" } }) }), "ready");
  assert.equal(lv({ usage: usage({ claude: claude("ok", undefined) }) }), "ready", "no readable window = unknown");
  assert.equal(lv({ usage: undefined }), "ready");
});

test("quota: a stale/unknown provider is not 'known', so the rest decide (exhausted + stale = notready)", () => {
  assert.equal(lv({ usage: usage({ claude: claude("ok", 1, NOW / 1000 + 3600), radius: radius(10, { state: "stale" }) }) }), "notready");
});

test("reasons are short fixed strings (no session names, no herdr text) and the worst level wins with all reasons listed", () => {
  const v = verdict(input({ sessions: [sess("running", 0, 0, "secret-name"), sess("disconnected", 0, 0, "other-name")], diag: healthy({ disks: [disk(3, 100)], load5: 9 }) }));
  assert.equal(v.level, "notready");
  assert.ok(v.reasons.length >= 3, String(v.reasons));
  for (const r of v.reasons) { assert.ok(r.length <= 60, r); assert.ok(!/secret-name|other-name|\//.test(r), r); }
  assert.equal(new Set(v.reasons).size, v.reasons.length);
  // the disk below both limits gives ONE disk reason
  assert.equal(verdict(input({ diag: healthy({ disks: [disk(3, 100)] }) })).reasons.length, 1);
});

test("verdict takes time as a parameter: the snapshot age follows `now`, not the wall clock", () => {
  assert.equal(verdict(input({ now: NOW + 60_000 })).level, "unknown");
  assert.equal(verdict(input({ snapshotAt: 1, now: 1 + 1000 })).level, "ready");
});

test("agentTotals sums working and blocked over RUNNING sessions only", () => {
  assert.deepEqual(agentTotals([sess("running", 2, 1), sess("running", 1, 0), sess("stopped", 5, 5), sess("disconnected", 7, 7)]), { working: 3, blocked: 1 });
  assert.deepEqual(agentTotals([]), { working: 0, blocked: 0 });
});

test("versionSummary: precedence absent > restart > rebuild > reload > same", () => {
  const a = "aaaaaaa", b = "bbbbbbb", c = "ccccccc";
  assert.equal(versionSummary({ running: a, checkout: a, build: a, browser: a }), "same");
  for (const k of ["running", "checkout", "build", "browser"] as const) {
    assert.equal(versionSummary({ running: a, checkout: a, build: a, browser: a, [k]: undefined }), "unreadable", k);
  }
  assert.equal(versionSummary({ running: a, checkout: b, build: a, browser: a }), "restart");
  assert.equal(versionSummary({ running: a, checkout: a, build: b, browser: b }), "rebuild");
  assert.equal(versionSummary({ running: a, checkout: a, build: a, browser: b }), "reload");
  // several at once: the first rule wins
  assert.equal(versionSummary({ running: a, checkout: b, build: c, browser: a }), "restart");
  assert.equal(versionSummary({ running: a, checkout: a, build: b, browser: c }), "rebuild");
  assert.equal(versionSummary({ running: a, checkout: b, build: undefined, browser: c }), "unreadable", "absent beats a difference");
  assert.equal(versionSummary({}), "unreadable");
});

test("gb: one decimal, 1 GB = 1024^3 bytes", () => {
  assert.equal(gb(GB), "1.0 GB");
  assert.equal(gb(412.3 * GB), "412.3 GB");
  assert.equal(gb(1e9), "0.9 GB");
  assert.equal(gb(0), "0.0 GB");
});

test("diskLine: free of total (used, percent of used+free); a zero disk does not divide by zero", () => {
  assert.equal(diskLine({ usedB: 519.2 * GB, freeB: 412.3 * GB, totalB: 931.5 * GB }), "412.3 GB free of 931.5 GB (519.2 GB used, 56 %)");
  assert.equal(diskLine({ usedB: 0, freeB: 0, totalB: 0 }), "0.0 GB free of 0.0 GB (0.0 GB used, 0 %)");
});

test("quotaReadings: the tab's percent per provider is the one the verdict uses; unusable readings are absent", () => {
  const r = quotaReadings(usage({ claude: claude("ok", 0.4, undefined, 0.7), ollama: ollamaCredits(25), radius: radius(10) }), NOW);
  assert.equal(r.claude?.percent, 70);
  assert.equal(r.ollama?.percent, 75);
  assert.equal(r.radius?.percent, 10);
  assert.deepEqual(quotaReadings(usage({ claude: claude("stale", 0.4) }), NOW), {});
  assert.deepEqual(quotaReadings(undefined, NOW), {});
  assert.equal(quotaReadings(usage({ claude: claude("ok", 1, NOW / 1000 - 5) }), NOW).claude?.percent, 0, "a reset window counts as 0");
});

test("uptimeText: two biggest units, boundaries at 60 s, 60 min, 24 h", () => {
  assert.deepEqual([0, 59, 60, 3599, 3600, 12_000, 86_399, 86_400, 90_000, -5].map(uptimeText), ["0s", "59s", "1m", "59m", "1h 0m", "3h 20m", "23h 59m", "1d 0h", "1d 1h", "0s"]);
});

test("source pin: no Date.now, no DOM, no signals in the verdict module", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./diagverdict.ts", import.meta.url), "utf8");
  assert.ok(!/Date\.now|document\.|window\.|@preact/.test(src));
});

// ---- [lc54 F4] flagged container projects ----
const TAMPER_REASON = "A container project was flagged: review it before its next start";
const UNVERIFIED_REASON = "A container project could not be checked: review it before its next start";
const withGit = (tamper: string[], unverified: string[]) => verdict(input({ diag: healthy({ git: { tamper, unverified } }) }));

test("git: a tamper flag is notready with its reason; positive control: no git key is ready with no reasons", () => {
  assert.deepEqual(verdict(input()), { level: "ready", reasons: [] });
  assert.deepEqual(withGit(["shop"], []), { level: "notready", reasons: [TAMPER_REASON] });
});

test("git: unverified alone is busy with its reason; both is notready with both reasons (tamper first)", () => {
  assert.deepEqual(withGit([], ["lab"]), { level: "busy", reasons: [UNVERIFIED_REASON] });
  assert.deepEqual(withGit(["shop"], ["lab"]), { level: "notready", reasons: [TAMPER_REASON, UNVERIFIED_REASON] });
});

test("git: empty lists add nothing, and the git reasons come after the other reasons of their level", () => {
  assert.deepEqual(withGit([], []), { level: "ready", reasons: [] });
  const v = verdict(input({ diag: healthy({ load5: 8, git: { tamper: [], unverified: ["lab"] } }) }));
  assert.deepEqual(v, { level: "busy", reasons: ["High load", UNVERIFIED_REASON] });
});

test("gitLines: tamper names first, then unverified; a name in both only once (as tamper); the texts are the fixed ACTIVITY_KIND_TEXT lines", () => {
  const d = healthy({ git: { tamper: ["b", "a"], unverified: ["c", "a", "d"] } });
  assert.deepEqual(gitLines(d), [
    { name: "b", text: ACTIVITY_KIND_TEXT.git_tamper }, { name: "a", text: ACTIVITY_KIND_TEXT.git_tamper },
    { name: "c", text: ACTIVITY_KIND_TEXT.git_unverified }, { name: "d", text: ACTIVITY_KIND_TEXT.git_unverified },
  ]);
});

test("gitLines: nothing without a snapshot, without git, with empty lists; hostile names come back as given (the view renders text nodes)", () => {
  assert.deepEqual(gitLines(undefined), []);
  assert.deepEqual(gitLines(healthy()), []);
  assert.deepEqual(gitLines(healthy({ git: { tamper: [], unverified: [] } })), []);
  const hostile = "<img src=x onerror=alert(1)>";
  assert.equal(gitLines(healthy({ git: { tamper: [hostile], unverified: [] } }))[0]!.name, hostile);
});

test("[lc85 D7] every problem has a next step; an unknown reason claims nothing", () => {
  for (const r of ["No connection", "No reading yet", "Reading is old", "A herdr session is lost", "No herdr session is running", "Disk root is almost full", "Disk home is getting full", "High load", "Low free memory", "All quotas are used up", "A quota is nearly used up", "A container project was flagged: review it before its next start", "A container project could not be checked: review it before its next start"]) assert.match(nextStep(r) ?? "", /^[A-Z].*\.$/, r);
  assert.equal(nextStep("something else"), undefined);
  assert.match(readFileSync(new URL("DiagnosticsTab.tsx", import.meta.url), "utf8"), /nextStep\(r\)/);
});
