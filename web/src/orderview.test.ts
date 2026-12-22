import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { focusAfterMove, movedText, orderRowView } from "./orderview.ts";

test("orderRowView: the first row cannot go up, the last cannot go down, a single row neither", () => {
  assert.deepEqual(orderRowView(0, 3), { upDisabled: true, downDisabled: false });
  assert.deepEqual(orderRowView(1, 3), { upDisabled: false, downDisabled: false });
  assert.deepEqual(orderRowView(2, 3), { upDisabled: false, downDisabled: true });
  assert.deepEqual(orderRowView(0, 1), { upDisabled: true, downDisabled: true });
});

test("focusAfterMove: the same direction button unless it is now disabled, then the other one (index = the NEW 0-based position)", () => {
  assert.equal(focusAfterMove(2, 5, -1), "up", "moved up with room above");
  assert.equal(focusAfterMove(0, 5, -1), "down", "moved to the top");
  assert.equal(focusAfterMove(2, 5, 1), "down", "moved down with room below");
  assert.equal(focusAfterMove(4, 5, 1), "up", "moved to the bottom");
  assert.equal(focusAfterMove(1, 2, -1), "up", "moved up to the second of two rows");
});

test("movedText is 1-based", () => {
  assert.equal(movedText(1, 7), "moved to 2 of 7");
  assert.equal(movedText(0, 2), "moved to 1 of 2");
});

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("Sidebar edit mode: the test ids exist, the edit rows are plain divs (no href), no style attribute, no raw HTML", () => {
  const src = read("SessionList.tsx"); // [lc63 T1a-1] the session section moved out of Sidebar.tsx
  for (const id of ["order-edit", "order-done", "order-reset", "order-up", "order-down", "order-live", "order-status"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
  assert.match(src, /\{loaded && known && sessions\.length >= 2 && <button[^>]*data-testid="order-edit"/, "Reorder only after the sessions AND the settings have arrived");
  assert.match(src, /const known = useSignal\(settingsLoaded\)/);
  assert.match(src, /aria-live="polite"/);
  assert.match(src, /data-testid="order-edit" aria-label="Edit the order of the sessions" onClick=\{beginEdit\}>Reorder</, "short label that fits next to `new`");
  assert.match(src, /data-testid="order-reset" aria-label="Reset to automatic order" onClick=\{resetOrder\}>Reset</, "short label, the long name stays for screen readers");
  assert.match(src, /aria-label=\{`Move \$\{name\} up`\}/);
  assert.match(src, /aria-label=\{`Move \$\{name\} down`\}/);
  assert.doesNotMatch(src, /\bstyle=/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
  const a = src.indexOf("function OrderRow");
  const b = src.indexOf("export interface SessionListProps"); // OrderRow ends where the list props begin
  assert.ok(a > 0 && b > a, "an OrderRow component exists");
  const edit = src.slice(a, b);
  assert.doesNotMatch(edit, /href=|<a[ >]|session-menu|onNavigate/, "an edit row is no link, has no menu and never navigates");
  assert.match(edit, /<div class="row" data-testid="session-row"/);
});
