// E2E of the balanced roster grid [lc85 d1/d1g]: with 4, 7 and 11 agents at 1440x900 and 1024x768 every tile has the SAME size,
// no row is left with a single orphan tile, filtering never resizes the tiles and the Compact view shows every agent.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { startHarness, sleep, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { clean, contexts, open, openRoom, team, waitCards, writeState } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

const ROLES = ["frontend", "tests", "architect", "planner", "explorer", "reviewer", "secrev", "debugger", "senior"];
const SIZES = [{ width: 1440, height: 900 }, { width: 1024, height: 768 }] as const;

interface Tile { w: number; h: number }
interface Geom { tiles: Tile[]; rows: number[]; error?: string }

/** The tile boxes of the grid and the number of tiles in each row (by their top edge). */
const measure = (page: Page): Promise<Geom> => page.evaluate(() => {
  const roster = document.querySelector('[data-testid="room-roster"]');
  if (roster === null) return { tiles: [], rows: [], error: "no room-roster" };
  const els = [...roster.querySelectorAll(".r-tile")];
  if (els.length === 0) return { tiles: [], rows: [], error: "no .r-tile in the room-roster" };
  const tiles = els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const by = new Map<number, number>();
  for (const t of tiles) by.set(Math.round(t.y), (by.get(Math.round(t.y)) ?? 0) + 1);
  return { tiles: tiles.map(({ w, h }) => ({ w, h })), rows: [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n), error: undefined };
});
const spread = (ns: number[]): number => (ns.length === 0 ? 0 : Math.max(...ns) - Math.min(...ns));

test("rostergrid-ui: with 4, 7 and 11 agents the grid has equal tiles, no orphan row, a stable tile size under a filter and a Compact view with everyone", async () => {
  for (const n of [4, 7, 11]) {
    const t = await team(h, fx, { leadState: "idle", workerState: "done", extraWorkers: ROLES.slice(0, n - 2).map((name) => ({ name, state: "idle" as const })) });
    writeState(t);
    const { page, problems, log } = await open(h, SIZES[0]);
    await openRoom(page, h, t.s);
    await waitCards(page, n);
    for (const size of SIZES) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await sleep(500);
      const g = await measure(page);
      const where = `${n} agents at ${size.width}x${size.height}`;
      assert.equal(g.error, undefined, `${where}: ${g.error ?? ""}`);
      assert.equal(g.tiles.length, n, `${where}: every agent is a tile`);
      assert.ok(spread(g.tiles.map((x) => x.w)) <= 1, `${where}: every tile has the same width ${JSON.stringify(g.tiles)}`);
      assert.ok(spread(g.tiles.map((x) => x.h)) <= 1, `${where}: every tile has the same height ${JSON.stringify(g.tiles)}`);
      assert.equal(g.rows.reduce((a, b) => a + b, 0), n, `${where}: the rows add up to the team`);
      assert.ok(g.rows.every((c) => c >= 2), `${where}: no row is left with one tile (${g.rows.join("+")})`);
      const before = g.tiles[0]!;
      // filtering narrows the roster to the one finished agent, but the tile keeps the size of the whole team
      await page.getByTestId("room-filter-finished").click();
      await waitCards(page, 1);
      const filtered = await measure(page);
      assert.equal(filtered.error, undefined, `${where} filtered: ${filtered.error ?? ""}`);
      assert.equal(filtered.tiles.length, 1, `${where}: the finished filter shows the one finished agent`);
      const only = filtered.tiles[0]!;
      assert.ok(Math.abs(only.w - before.w) <= 1 && Math.abs(only.h - before.h) <= 1, `${where}: the filter does not change the tile size (${only.w}x${only.h} vs ${before.w}x${before.h})`);
      await page.getByTestId("room-filter-all").click();
      await waitCards(page, n);
      // Compact shows every agent
      await page.getByTestId("roster-view-compact").click();
      await page.locator('[data-testid="room-roster"] .r-mini').first().waitFor({ state: "visible", timeout: 15_000 });
      assert.equal(await page.locator('[data-testid="room-roster"] .r-mini').count(), n, `${where}: the Compact view shows every agent`);
      await page.getByTestId("roster-view-grid").click();
      await page.locator('[data-testid="room-roster"] .r-tile').first().waitFor({ state: "visible", timeout: 15_000 });
    }
    await clean(page, problems, log);
  }
});
