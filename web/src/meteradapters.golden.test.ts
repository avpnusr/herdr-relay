// Generated once from `782d76d^:web/src/usageformat.ts` by a one-off script (the generator asserted new == legacy before writing); the `intended` entries (3 Ollama, 14 Radius with the fixed 31-day period) record the NEW output and are pinned by their own tests in meteradapters.test.ts (Ollama: legacy 65% left, 65%/40% 2 h / 3.5 d, credits a day ago to 3 d ahead; Radius: the tick, pace and 31 d boundary tests).
// lc52 T7: the output of the retired per-provider chip and row functions (Claude, Ollama, Radius; deleted from usageformat.ts), frozen once as data.
// Every entry is a Usage reading + a clock and what the legacy code showed for it; `intended` entries record the NEW Ollama and Radius output (tick and pace) where the legacy one differs on purpose.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Usage } from "../../src/shared/usage.ts";
import { metersOf } from "./meteradapters.ts";
import { meterChip, meterRows } from "./meters.ts";
import { localTime } from "./usageformat.ts";

type Entry = { name: string; meter: "claude" | "ollama" | "radius"; usage: Usage; nowMs: number; chip: unknown; rows: unknown; intended?: true };
const FROZEN = 191; // a lower bound: an emptied or truncated file cannot pass
const revive = (_k: string, v: unknown) => (v && typeof v === "object" && "$num" in v ? Number((v as { $num: string }).$num) : v); // NaN/Infinity do not survive JSON
// localTime() depends on the machine's locale and zone: the file keeps a <T:ms> marker where the text carries a clock time
const text = readFileSync(new URL("meteradapters.golden.json", import.meta.url), "utf8").replace(/<T:(\d+)>/g, (_m, ms: string) => JSON.stringify(localTime(Number(ms))).slice(1, -1));
const golden = JSON.parse(text, revive) as Entry[];
const norm = <T>(x: T): T | null => (x === undefined ? null : (JSON.parse(JSON.stringify(x)) as T));
const idx = { claude: 0, ollama: 1, radius: 2 } as const;

test("the golden file holds every frozen case, for all three meters", () => {
  assert.ok(golden.length >= FROZEN, `${golden.length} entries`);
  for (const m of ["claude", "ollama", "radius"] as const) assert.ok(golden.filter((e) => e.meter === m).length >= 20, m);
  assert.equal(new Set(golden.map((e) => e.name)).size, golden.length, "names are unique");
  assert.ok(golden.filter((e) => e.intended).length >= 1);
});

test("metersOf + meterChip/meterRows give the frozen legacy output for every case", () => {
  for (const e of golden) {
    const m = metersOf(e.usage, e.nowMs)[idx[e.meter]]!;
    assert.deepEqual(norm(meterChip(m, e.nowMs)), e.chip, `chip: ${e.name}`);
    assert.deepEqual(norm(meterRows(m, e.nowMs)), e.rows, `rows: ${e.name}`);
  }
});
