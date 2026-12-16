import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("source: useNow re-reads the time on an interval and gives a refresh; StatusBar and the meters control of the Settings panel uses it (no copy of the interval, no Date.now() at render in the usage control)", () => {
  const hook = read("useNow.ts");
  assert.match(hook, /export function useNow\(intervalMs: number\): \[number, \(\) => void\]/);
  assert.match(hook, /setInterval\(\(\) => setNow\(nowMs\(\)\), intervalMs\)/);
  assert.doesNotMatch(hook, /Date\.now/, "the server clock only (clock.ts)");
  assert.match(hook, /return \(\) => clearInterval\(t\)/);
  const bar = read("StatusBar.tsx");
  assert.match(bar, /const \[now, refreshNow\] = useNow\(30_000\)/);
  assert.doesNotMatch(bar, /setInterval/);
  const panel = read("SettingsPanel.tsx");
  assert.match(panel, /function MetersControl\(\) \{\s*const u = useSignal\(usage\);\s*const \[now\] = useNow\(30_000\);/);
  assert.equal(panel.match(/useNow\(30_000\)/g)?.length, 1, "one clock for the whole control");
  const from = panel.indexOf("function MetersControl");
  const to = panel.indexOf("/** The alert delay");
  assert.ok(from > 0 && to > from, "the slice exists (an indexOf of -1 would pass vacuously)");
  assert.doesNotMatch(panel.slice(from, to), /Date\.now\(\)/);
  assert.match(panel, /import \{[^}]*localTime[^}]*\} from "\.\/usageformat\.ts"/, "one reset-time format, from usageformat.ts");
  assert.doesNotMatch(panel, /const localTime = /);
});

test("source: the status bar arms the one-shot at the next reset, the store feeds the server clock before the usage signal", () => {
  assert.match(read("StatusBar.tsx"), /useEffect\(\(\) => refreshAtNextReset\(u\.claude, nowMs\(\), refreshNow\), \[u\.claude, now\]\)/);
  assert.match(read("store.ts"), /if \(isUsage\(m\.usage\)\) \{ setServerNow\(m\.serverNow\); usage\.set\(m\.usage\); \}/);
});
