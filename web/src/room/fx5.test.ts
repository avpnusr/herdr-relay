// lc67 FX5: (1) the "N updates" pill is inside the freeze zone, (2) a document key listener is attached once and calls the latest onClose.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const roster = read("Roster.tsx");
const hook = read("useStableLayout.ts");
const drawer = read("AgentDrawer.tsx");
const dismiss = read("../useDismiss.ts");
const latest = read("../useLatest.ts");

test("Roster: ONE zone holds the heading with the pill, the chips and the grid: a pointer going from the grid to the pill never leaves it", () => {
  assert.match(roster, /<div class="r-zone" ref=\{zone\}>[\s\S]*<div class="r-sec">[\s\S]*room-updates[\s\S]*<FilterChips [^>]*\/>\s*<\/div>\s*<div class="r-team">[\s\S]*<\/div>\s*<\/div>\s*<\/>/);
  assert.match(roster, /useStableLayout\(\{ cards, filter, scope: session, hold, zoneRef: zone \}\)/);
  assert.doesNotMatch(roster, /ref=\{grid\}/);
});
test("useStableLayout: the pointer/focus freeze is bindInside on the zone (no own enter/leave handlers)", () => {
  assert.match(hook, /import \{ bindInside \} from "\.\/inside\.ts";/);
  assert.match(hook, /bindInside\(el, /);
  assert.match(hook, /zoneRef/);
  assert.doesNotMatch(hook, /addEventListener\("pointerenter"/);
});
test("useLatest: the ref is updated in every render", () => {
  assert.match(latest, /const r = useRef\(value\);\s*r\.current = value;\s*return r;/);
});
test("AgentDrawer: the key listener is attached ONCE and reads the latest onClose through a ref", () => {
  for (const [name, src] of [["AgentDrawer", drawer]] as const) {
    assert.match(src, /const closeRef = useLatest\(onClose\);/, name);
    assert.match(src, /e\.key === "Escape"\) \{ e\.preventDefault\(\); closeRef\.current\(\); return; \}/, name);
    assert.doesNotMatch(src, /\[onClose\]/, `${name}: a changing identity re-attaches the listener every render (a key pressed in between is lost)`);
    assert.match(src, /document\.removeEventListener\("keydown", onKey\);\s*\}, \[\]\);/, name);
  }
});
test("useDismiss: attached while open only, onClose through the ref (callers pass a new function every render)", () => {
  assert.match(dismiss, /const closeRef = useLatest\(onClose\);/);
  assert.match(dismiss, /closeRef\.current\(\)/);
  assert.match(dismiss, /\}, \[open, ref\]\);/);
});
