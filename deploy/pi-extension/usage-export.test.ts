// Unit tests of the usage-export pi extension against a stub pi object.
// The header values are fakes; nothing here touches the network or real secrets. HOME is a temp dir for the
// whole file, so the fallback path can never reach the real home. Fixtures are 0600 via chmod (umask-proof).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeWindows, readHeaders, register, type PiLike } from "./usage-export.ts";

const dirs: string[] = [];
const fakeHome = mkdtempSync(join(tmpdir(), "hw-ext-home-"));
const savedHome = process.env.HOME;
process.env.HOME = fakeHome;
after(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  for (const d of [...dirs, fakeHome]) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-ext-"));
  dirs.push(d);
  return d;
};
const stubPi = (): { pi: PiLike; fire: (e: unknown) => void } => {
  const handlers: Array<(e: unknown) => void> = [];
  return { pi: { on: (_ev, fn) => handlers.push(fn) }, fire: (e) => { for (const h of [...handlers]) h(e); } };
};
const H = "anthropic-ratelimit-unified-";
const NOW_S = 1767174000;
const put = (file: string, v: unknown, mode = 0o600): void => {
  writeFileSync(file, typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
  chmodSync(file, mode);
};
const readJson = (file: string): any => JSON.parse(readFileSync(file, "utf8"));

test("readHeaders maps the unified headers to the file shape (fractions, clamp, ms resets)", () => {
  const r = readHeaders({ [`${H}5h-utilization`]: "0.42", [`${H}5h-reset`]: "1767192000", [`${H}7d-utilization`]: 0.18, [`${H}status`]: "allowed" });
  assert.deepEqual(r, { status: "allowed", windows: { "5h": { utilization: 0.42, resetsAt: 1767192000 }, "7d": { utilization: 0.18 } } });
  // an ms-range reset becomes seconds; a utilization over 1 is CLAMPED to 1 (no percent guessing)
  const p = readHeaders({ [`${H}5h-utilization`]: "62", [`${H}5h-reset`]: 1767192000000 });
  assert.equal(p?.windows["5h"]?.utilization, 1);
  assert.equal(p?.windows["5h"]?.resetsAt, 1767192000);
  assert.equal(readHeaders({ [`${H}5h-utilization`]: 1.02 })?.windows["5h"]?.utilization, 1);
  assert.equal(readHeaders({ [`${H}5h-utilization`]: -0.3 })?.windows["5h"]?.utilization, 0);
  // headers are matched case-insensitively
  assert.ok(readHeaders({ "Anthropic-RateLimit-Unified-5h-Utilization": 0.5 }));
  // no unified headers or garbage: nothing to write
  assert.equal(readHeaders(undefined), undefined);
  assert.equal(readHeaders({}), undefined);
  assert.equal(readHeaders({ "content-type": "text/html" }), undefined);
  assert.equal(readHeaders({ [`${H}5h-utilization`]: "x" }), undefined);
  assert.equal(readHeaders({ [`${H}5h-utilization`]: Number.NaN }), undefined);
  assert.equal(readHeaders("nope" as unknown as Record<string, unknown>), undefined);
});

test("readHeaders: the status fields (rejected, overage, top-level reset) and a status-only event", () => {
  const r = readHeaders({ [`${H}status`]: "rejected", [`${H}overage-status`]: "rejected", [`${H}reset`]: "1767192000", [`${H}5h-utilization`]: 1 });
  assert.deepEqual(r, { status: "rejected", overageStatus: "rejected", statusResetsAt: 1767192000, windows: { "5h": { utilization: 1 } } });
  assert.deepEqual(readHeaders({ [`${H}status`]: "allowed_warning" }), { status: "allowed_warning", windows: {} });
  assert.equal(readHeaders({ [`${H}status`]: "Rejected!", [`${H}overage-status`]: "a b" }), undefined, "bad words are dropped, nothing left");
  assert.deepEqual(readHeaders({ [`${H}status`]: "Rejected!", [`${H}7d-utilization`]: 0.2 }), { windows: { "7d": { utilization: 0.2 } } });
  assert.equal(readHeaders({ [`${H}status`]: "x".repeat(33) }), undefined);
  assert.equal(readHeaders({ [`${H}status`]: "allowed", [`${H}reset`]: "-5" })?.statusResetsAt, undefined);
  assert.equal(readHeaders({ [`${H}status`]: "rejected", [`${H}reset`]: 1767192000000 })?.statusResetsAt, 1767192000, "ms reset -> seconds");
  assert.ok(!JSON.stringify(readHeaders({ [`${H}status`]: "allowed", [`${H}representative-claim`]: "five_hour" })).includes("five_hour"), "representativeClaim is never written");
});

test("the hook writes the file atomically (0600, no temp left) with the new fields and readAt, and never throws", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  const { pi, fire } = stubPi();
  const clock = { t: NOW_S * 1000 };
  register(pi, { file, now: () => clock.t });
  fire({ headers: { [`${H}5h-utilization`]: 0.42, [`${H}5h-reset`]: 1767192000, [`${H}status`]: "allowed", [`${H}overage-status`]: "rejected", [`${H}reset`]: 1767192000, "x-secret-header": "SECRET-VALUE" } });
  const written = readJson(file);
  assert.deepEqual(written, { updatedAt: NOW_S, status: "allowed", overageStatus: "rejected", statusResetsAt: 1767192000, windows: { "5h": { utilization: 0.42, resetsAt: 1767192000, readAt: NOW_S } } });
  assert.ok(!JSON.stringify(written).includes("SECRET-VALUE"), "headers are never written verbatim");
  assert.equal(statSync(file).mode & 0o777, 0o600, "the file is private");
  assert.deepEqual(readdirSync(dir), ["claude-usage.json"], "no temp file left behind");
  // unrelated events and garbage never write and never throw
  const before = statSync(file).mtimeMs;
  fire({ headers: { "content-type": "text/html" } });
  fire("not even an object");
  fire(undefined);
  fire(null);
  assert.equal(statSync(file).mtimeMs, before, "nothing was written for unrelated events");
});

test("throttle: an UNCHANGED reading waits 10 s, a changed status or integer percent writes at once", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  const { pi, fire } = stubPi();
  const clock = { t: NOW_S * 1000 };
  register(pi, { file, now: () => clock.t });
  const ev = (u: number, status = "allowed", extra: Record<string, unknown> = {}): unknown => ({ headers: { [`${H}5h-utilization`]: u, [`${H}5h-reset`]: NOW_S + 3600, [`${H}status`]: status, ...extra } });
  fire(ev(0.42));
  assert.equal(readJson(file).updatedAt, NOW_S);
  clock.t += 5_000;
  fire(ev(0.425)); // same integer percent: throttled
  assert.equal(readJson(file).updatedAt, NOW_S, "unchanged: skipped");
  clock.t += 1_000;
  fire(ev(0.43)); // a changed integer percent writes at once
  assert.equal(readJson(file).windows["5h"].utilization, 0.43);
  assert.equal(readJson(file).updatedAt, NOW_S + 6);
  clock.t += 1_000;
  fire(ev(0.43, "allowed_warning")); // a changed status writes at once
  assert.equal(readJson(file).status, "allowed_warning");
  clock.t += 1_000;
  fire(ev(0.43, "allowed_warning", { [`${H}reset`]: NOW_S + 7200 })); // a changed statusResetsAt writes at once
  assert.equal(readJson(file).statusResetsAt, NOW_S + 7200);
  const stamp = readJson(file).updatedAt;
  clock.t += 3_000;
  fire(ev(0.43, "allowed_warning", { [`${H}reset`]: NOW_S + 7200 }));
  assert.equal(readJson(file).updatedAt, stamp, "unchanged within 10 s: skipped");
  clock.t += 7_001;
  fire(ev(0.43, "allowed_warning", { [`${H}reset`]: NOW_S + 7200 }));
  assert.equal(readJson(file).updatedAt, Math.floor(clock.t / 1000), "unchanged after 10 s: written");
});

test("the throttle key comes from the MERGED windows: a changed kept 7d does not matter, a changed 7d does", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  const { pi, fire } = stubPi();
  const clock = { t: NOW_S * 1000 };
  register(pi, { file, now: () => clock.t });
  fire({ headers: { [`${H}5h-utilization`]: 0.5, [`${H}5h-reset`]: NOW_S + 3600, [`${H}7d-utilization`]: 0.9, [`${H}7d-reset`]: NOW_S + 86_400 } });
  clock.t += 1_000;
  fire({ headers: { [`${H}5h-utilization`]: 0.5, [`${H}5h-reset`]: NOW_S + 3600 } }); // 7d kept: key unchanged
  assert.equal(readJson(file).updatedAt, NOW_S, "skipped (merged key unchanged)");
  clock.t += 1_000;
  fire({ headers: { [`${H}5h-utilization`]: 0.5, [`${H}5h-reset`]: NOW_S + 3600, [`${H}7d-utilization`]: 0.95, [`${H}7d-reset`]: NOW_S + 86_400 } });
  assert.equal(readJson(file).windows["7d"].utilization, 0.95, "a changed 7d percent writes at once");
});

test("merge: an event with only the 5h window keeps the 7d window of the file (with its own readAt)", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  put(file, { updatedAt: NOW_S - 600, status: "allowed", windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000, readAt: NOW_S - 600 }, "7d": { utilization: 0.995, resetsAt: NOW_S + 3 * 86_400, readAt: NOW_S - 30 * 3600 } } });
  const { pi, fire } = stubPi();
  register(pi, { file, now: () => NOW_S * 1000 });
  fire({ headers: { [`${H}5h-utilization`]: 0.5, [`${H}5h-reset`]: NOW_S + 3600 } });
  const w = readJson(file);
  assert.deepEqual(w.windows["7d"], { utilization: 0.995, resetsAt: NOW_S + 3 * 86_400, readAt: NOW_S - 30 * 3600 }, "kept untouched, old readAt kept");
  assert.deepEqual(w.windows["5h"], { utilization: 0.5, resetsAt: NOW_S + 3600, readAt: NOW_S });
  assert.equal(w.status, undefined, "an event without a status writes none");
  // a status-only event writes (and keeps both windows)
  const { pi: pi2, fire: fire2 } = stubPi();
  register(pi2, { file, now: () => (NOW_S + 60) * 1000 });
  fire2({ headers: { [`${H}status`]: "rejected", [`${H}overage-status`]: "rejected", [`${H}reset`]: NOW_S + 3600 } });
  const s = readJson(file);
  assert.equal(s.status, "rejected");
  assert.equal(s.statusResetsAt, NOW_S + 3600);
  assert.equal(s.windows["5h"].utilization, 0.5);
  assert.equal(s.windows["7d"].utilization, 0.995);
});

test("mergeWindows: a window without a readAt falls back to the file's updatedAt; the kept window gets it written", () => {
  const prev = { updatedAt: NOW_S - 100, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400 } } };
  assert.deepEqual(mergeWindows(prev, { windows: {} }, NOW_S), { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 100 } });
});

test("mergeWindows drops a kept window whose reset is past, beyond the cap, missing, or whose reading is of another window", () => {
  const w = (k: "5h" | "7d", resetsAt: number | undefined, readAt: number): any => ({
    updatedAt: NOW_S, windows: { [k]: { utilization: 0.9, ...(resetsAt !== undefined ? { resetsAt } : {}), readAt } },
  });
  const kept = (p: any): boolean => Object.keys(mergeWindows(p, { windows: {} }, NOW_S)).length > 0;
  // 5h: the reachable edge is now + 5 h (+ 5 min of skew): a reading cannot be from the future, so the
  // belongs-to-window rule binds before the 6 h cap does; the cap stays as defense in depth
  assert.ok(kept(w("5h", NOW_S + 5 * 3600, NOW_S)));
  assert.ok(kept(w("5h", NOW_S + 5 * 3600 + 300, NOW_S + 300)));
  assert.ok(!kept(w("5h", NOW_S + 5 * 3600 + 1, NOW_S)), "read before the window began");
  assert.ok(!kept(w("5h", NOW_S + 6 * 3600 + 1, NOW_S + 3600)), "beyond the cap (and a future reading)");
  assert.ok(!kept(w("5h", NOW_S, NOW_S)), "reset == now: over");
  assert.ok(!kept(w("5h", NOW_S - 1, NOW_S)), "reset in the past");
  assert.ok(!kept(w("5h", undefined, NOW_S)), "no reset");
  // 7d: cap 8 days; a planted window ending in 20 days or in 2100 is never kept
  assert.ok(kept(w("7d", NOW_S + 7 * 86_400, NOW_S)));
  assert.ok(!kept(w("7d", NOW_S + 7 * 86_400 + 1, NOW_S)), "read before the window began");
  assert.ok(!kept(w("7d", NOW_S + 8 * 86_400 + 1, NOW_S + 86_400)));
  assert.ok(!kept(w("7d", NOW_S + 20 * 86_400, NOW_S)));
  assert.ok(!kept(w("7d", 4_102_444_800, NOW_S)), "year 2100");
  assert.ok(!kept(w("7d", 1e300, NOW_S)));
  // the reading must belong to the window: readAt >= resetsAt - windowLength
  assert.ok(kept(w("7d", NOW_S + 86_400, NOW_S + 86_400 - 7 * 86_400)));
  assert.ok(!kept(w("7d", NOW_S + 86_400, NOW_S + 86_400 - 7 * 86_400 - 1)), "read before the window began");
  assert.ok(!kept(w("5h", NOW_S + 3600, NOW_S + 3600 - 5 * 3600 - 1)));
  // a fresh event window always wins over the old one and gets readAt = now
  const both = mergeWindows(w("5h", NOW_S + 3600, NOW_S), { windows: { "5h": { utilization: 0.2, resetsAt: NOW_S + 7200 } } }, NOW_S + 5);
  assert.deepEqual(both, { "5h": { utilization: 0.2, resetsAt: NOW_S + 7200, readAt: NOW_S + 5 } });
  assert.deepEqual(mergeWindows(undefined, { windows: {} }, NOW_S), {});
});

test("mergeWindows drops a kept window whose reading lies in the FUTURE (a planted updatedAt/readAt never survives a rewrite)", () => {
  const kept = (p: unknown): boolean => Object.keys(mergeWindows(p as never, { windows: {} }, NOW_S)).length > 0;
  // the repro: updatedAt 3 days ahead, a 7d window ending in 7 days, no readAt (the updatedAt fallback is used)
  assert.ok(!kept({ updatedAt: NOW_S + 3 * 86_400, windows: { "7d": { utilization: 1, resetsAt: NOW_S + 7 * 86_400 } } }));
  assert.ok(!kept({ updatedAt: NOW_S, windows: { "7d": { utilization: 1, resetsAt: NOW_S + 7 * 86_400, readAt: NOW_S + 3 * 86_400 } } }), "a future readAt");
  assert.ok(!kept({ updatedAt: NOW_S, windows: { "5h": { utilization: 1, resetsAt: NOW_S + 3600, readAt: NOW_S + 301 } } }), "5 minutes plus one second ahead");
  assert.ok(kept({ updatedAt: NOW_S, windows: { "5h": { utilization: 1, resetsAt: NOW_S + 3600, readAt: NOW_S + 300 } } }), "5 minutes of clock skew are tolerated");
  // and through the hook: the planted window is not kept in the rewritten file
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  put(file, { updatedAt: NOW_S + 3 * 86_400, windows: { "7d": { utilization: 1, resetsAt: NOW_S + 7 * 86_400 } } });
  const { pi, fire } = stubPi();
  register(pi, { file, now: () => NOW_S * 1000 });
  fire({ headers: { [`${H}5h-utilization`]: 0.3, [`${H}5h-reset`]: NOW_S + 100 } });
  assert.deepEqual(Object.keys(readJson(file).windows), ["5h"]);
});

test("an expired kept window is dropped from the written file", () => {
  const dir = tmp();
  const file = join(dir, "claude-usage.json");
  put(file, { updatedAt: NOW_S - 100, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S - 1, readAt: NOW_S - 200 } } });
  const { pi, fire } = stubPi();
  register(pi, { file, now: () => NOW_S * 1000 });
  fire({ headers: { [`${H}5h-utilization`]: 0.3, [`${H}5h-reset`]: NOW_S + 100 } });
  assert.deepEqual(Object.keys(readJson(file).windows), ["5h"]);
});

test("a corrupt, symlinked, FIFO, directory, loose or oversize current file is written over without a merge and without a throw", () => {
  const good = { updatedAt: NOW_S - 10, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 10 } } };
  const run = (prep: (file: string, dir: string) => void): any => {
    const dir = tmp();
    const file = join(dir, "claude-usage.json");
    prep(file, dir);
    const { pi, fire } = stubPi();
    register(pi, { file, now: () => NOW_S * 1000 });
    fire({ headers: { [`${H}5h-utilization`]: 0.3, [`${H}5h-reset`]: NOW_S + 100 } });
    return readJson(file);
  };
  assert.equal(run((f) => put(f, good)).windows["7d"].utilization, 0.9, "control: the good file merges");
  assert.equal(run((f) => put(f, "not json")).windows["7d"], undefined, "corrupt");
  assert.equal(run((f, d) => { put(join(d, "real"), good); symlinkSync(join(d, "real"), f); }).windows["7d"], undefined, "symlink (the write replaces the link, not its target)");
  assert.equal(run((f) => execFileSync("mkfifo", [f])).windows["7d"], undefined, "FIFO");
  assert.equal(run((f) => put(f, good, 0o666)).windows["7d"], undefined, "world writable");
  assert.equal(run((f) => put(f, `${JSON.stringify(good)}${" ".repeat(9 * 1024)}`)).windows["7d"], undefined, "9 KiB");
  {
    const dir = tmp();
    mkdirSync(join(dir, "claude-usage.json"));
    const { pi, fire } = stubPi();
    register(pi, { file: join(dir, "claude-usage.json"), now: () => NOW_S * 1000 });
    fire({ headers: { [`${H}5h-utilization`]: 0.3 } }); // a directory in the way: the rename fails, nothing throws
    assert.deepEqual(readdirSync(dir), ["claude-usage.json"], "no temp file left behind");
  }
});

test("a first write creates the directory with 0700", () => {
  const dir = tmp();
  const file = join(dir, "nested", "deep", "claude-usage.json");
  const { pi, fire } = stubPi();
  register(pi, { file, now: () => 1767174000_000 });
  fire({ headers: { [`${H}7d-utilization`]: 0.2 } });
  const nested = join(dir, "nested");
  assert.equal(statSync(nested).mode & 0o777, 0o700, "the created directory is private");
  assert.equal(readJson(file).windows["7d"].utilization, 0.2);
});

test("the default export has no env override: HERDR_WEBUI_CLAUDE_USAGE_FILE steers nothing; the fallback is under HOME", async () => {
  const dir = tmp();
  const decoy = join(dir, "decoy.json");
  const mod = await import("./usage-export.ts");
  assert.equal(typeof mod.default, "function", "export default function (pi)");
  const prev = process.env.HERDR_WEBUI_CLAUDE_USAGE_FILE;
  process.env.HERDR_WEBUI_CLAUDE_USAGE_FILE = decoy;
  try {
    const { pi, fire } = stubPi();
    mod.default(pi);
    fire({ headers: { [`${H}5h-utilization`]: 0.3 } });
    assert.ok(!existsSync(decoy), "the env variable is ignored");
    const fallback = join(fakeHome, ".cache", "herdr-webui", "claude-usage.json");
    assert.equal(readJson(fallback).windows["5h"].utilization, 0.3, "the repo stub has no baked path: ~/.cache/herdr-webui under the fake HOME");
  } finally {
    if (prev === undefined) delete process.env.HERDR_WEBUI_CLAUDE_USAGE_FILE;
    else process.env.HERDR_WEBUI_CLAUDE_USAGE_FILE = prev;
  }
});

test("source: no env variable is read, no u > 1 heuristic, only the headers' numbers and words are written", () => {
  const src = readFileSync(new URL("./usage-export.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.ok(!/process\.env/.test(src), "no environment access");
  assert.ok(!/u\s*>\s*1\b/.test(src), "the percent heuristic is gone");
  assert.ok(!/representative/i.test(src), "representativeClaim is not written");
  assert.deepEqual([...src.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]), ["node:fs", "node:crypto", "node:path", "node:os", "../lib/readbounded.ts", "../../src/shared/quotaguard.ts", "../../src/shared/usage.ts", "../../src/shared/usage.ts", "./paths.ts"]);
  assert.ok(!/\b(6|8|5|7)\s*\*\s*(3600|86_?400)/.test(src), "the caps and window lengths come from quotaguard.ts, no copy");
});
