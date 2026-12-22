import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("source: useNow re-reads the time on an interval and gives a refresh; UsageRings and the Usage page use it (no copy of the interval, no Date.now() at render in the usage control)", () => {
  const hook = read("useNow.ts");
  assert.match(hook, /export function useNow\(intervalMs: number\): \[number, \(\) => void\]/);
  assert.match(hook, /setInterval\(\(\) => setNow\(nowMs\(\)\), intervalMs\)/);
  assert.doesNotMatch(hook, /Date\.now/, "the server clock only (clock.ts)");
  assert.match(hook, /return \(\) => clearInterval\(t\)/);
  const bar = read("UsageRings.tsx");
  assert.match(bar, /const \[now, refreshNow\] = useNow\(30_000\)/);
  assert.doesNotMatch(bar, /setInterval/);
  const panel = read("SettingsPanel.tsx");
  assert.doesNotMatch(panel, /useNow|Date\.now\(\)/, "the Settings panel has no meter readouts (and no clock) since the Usage page [lc67 C2-T1c]");
  assert.equal(read("UsagePage.tsx").match(/useNow\(30_000\)/g)?.length, 1, "one clock for the page");
  assert.match(read("UsageBar.tsx"), /import \{[^}]*localTime[^}]*\} from "\.\/usageformat\.ts"/, "one reset-time format, from usageformat.ts (the bar moved to UsageBar.tsx)");
  assert.doesNotMatch(panel + read("UsageBar.tsx"), /const localTime = /);
});

test("source: the usage rings arm the one-shot at the next reset, the store feeds the server clock before the usage signal", () => {
  assert.match(read("UsageRings.tsx"), /useEffect\(\(\) => refreshAtNextReset\(u\.claude, nowMs\(\), refreshNow\), \[u\.claude, now\]\)/);
  assert.match(read("store.ts"), /if \(isUsage\(m\.usage\)\) \{ setServerNow\(m\.serverNow\); usage\.set\(m\.usage\); \}/);
});
