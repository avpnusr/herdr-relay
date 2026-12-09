import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("source: useNow re-reads the time on an interval and gives a refresh; StatusBar and both usage controls of the Settings panel use it (no copy of the interval, no Date.now() at render in the usage controls)", () => {
  const hook = read("useNow.ts");
  assert.match(hook, /export function useNow\(intervalMs: number\): \[number, \(\) => void\]/);
  assert.match(hook, /setInterval\(\(\) => setNow\(Date\.now\(\)\), intervalMs\)/);
  assert.match(hook, /return \(\) => clearInterval\(t\)/);
  const bar = read("StatusBar.tsx");
  assert.match(bar, /const \[now, refreshNow\] = useNow\(30_000\)/);
  assert.doesNotMatch(bar, /setInterval/);
  const panel = read("SettingsPanel.tsx");
  assert.match(panel, /function ClaudeUsageControl\(\) \{\s*const u = useSignal\(usage\)\.claude;\s*const \[now\] = useNow\(30_000\);/);
  assert.match(panel, /function OllamaUsageControl\(\) \{\s*const u = useSignal\(usage\)\.ollama;\s*const \[now\] = useNow\(30_000\);/);
  assert.doesNotMatch(panel.slice(panel.indexOf("function ClaudeUsageControl"), panel.indexOf("/** The alert delay")), /Date\.now\(\)/);
  assert.match(panel, /import \{[^}]*localTime[^}]*\} from "\.\/usageformat\.ts"/, "one reset-time format, from usageformat.ts");
  assert.doesNotMatch(panel, /const localTime = /);
});
