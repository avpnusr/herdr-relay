// The GEOMETRY of the new team roster [lc76 1d]: every tile has the SAME size, the SAME inner offsets and NOTHING overflows it.
// The spec: UI-REV2.md §7.2/§7.4/§8 ("Identical worker card dimensions", a mandatory acceptance criterion) and the design "ROSTER CARD"
// (.herdr-team/reports/lc76-design.md). The tile ids are the ones of the frontend brief lc76-1b:
//   room-roster (the grid), .r-tile (the tile root), tile-portrait, tile-name, tile-role, tile-status, tile-footer,
//   tile-logo (the provider logo), card-model (the model line), roster-models (the "Show models" switch),
//   room-card-<pane> (the tile) and room-card-message-<pane> (the Message button).
// The fixture: a THROWAWAY herdr session with a full team - the lead and 12 agents with a long name, a long role, a long model id,
// no model at all and five providers (the planted lane files carry the provider and the model). Nothing of the real home is touched.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startHarness, sleep, waitUntil, type Harness, type Throwaway } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { clean, contexts, open, openRoom, queueDir, terminalOf } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
let s: Throwaway;
/** the panes of the team, by role: the agent name is the herdr agent name (the role of the pane) */
const panes: Record<string, string> = {};

// the viewports of the acceptance run (the brief): the two desktops, the two phones
const VIEWPORTS = [{ width: 2560, height: 1440 }, { width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 360, height: 800 }] as const;
/** the parts whose offset inside the tile must be the same in every tile (the brief) */
const PARTS = ["tile-portrait", "tile-name", "tile-role", "tile-status", "tile-footer", "tile-logo"] as const;
/** the measured parts: the ones of the brief plus the model line (it is only there when the models are on) */
const MEASURED = [...PARTS, "card-model"] as const;
/** the text size 1.3 of the app: the "xlarge" interface scale (web/src/textsize.ts: uiScale) */
const TEXT_13 = "xlarge";

// ---- the fixture ---------------------------------------------------------------------------------------------------------------

/** The lane file of an agent with a model: the REAL JSONL of a pi session file (the assistant turn carries the provider and the model). */
const laneWithModel = (t: Throwaway, role: string, provider: string, model: string): string => {
  const at = Date.now();
  const day = new Date(at).setHours(0, 0, 0, 0); // right after midnight the earlier turns must not fall into yesterday
  const iso = (ms: number): string => new Date(Math.max(day, ms)).toISOString();
  return [
    JSON.stringify({ type: "session", version: 3, id: "lc76-1d", timestamp: iso(at - 120_000), cwd: t.cwd }),
    JSON.stringify({ type: "session_info", name: `${t.name}.${role}`, timestamp: iso(at - 120_000) }),
    JSON.stringify({ type: "message", timestamp: iso(at - 90_000), message: { role: "user" } }),
    JSON.stringify({ type: "message", timestamp: iso(at - 60_000), message: { role: "assistant", stopReason: "stop", provider, model } }),
  ].join("\n") + "\n";
};

/** The team: the lead (the pane without a name) and the twelve agents below. 13 tiles: an odd number, so the last row is partial. */
const AGENTS: { name: string; provider?: string; model?: string; state?: "idle" | "blocked" }[] = [
  { name: "backend", provider: "claude-bridge", model: "claude-opus-5" },
  { name: "frontend", provider: "ollama-cloud", model: "gpt-oss-120b" },
  { name: "tests", provider: "ollama-cloud", model: "qwen3-coder-30b" },
  { name: "architect", provider: "openai", model: "a-very-long-model-identifier-0123456789" }, // the long model id
  { name: "planner" }, // no model at all
  { name: "explorer", provider: "deepseek", model: "deepseek-v3" },
  { name: "reviewer", provider: "minimax", model: "minimax-m2" },
  { name: "secrev" }, // no model at all
  { name: "debugger", provider: "gemini", model: "gemini-2.5-pro", state: "blocked" }, // the "Needs you" tile
  { name: "senior", provider: "ollama-cloud", model: "llama-4-70b" }, // the "Waiting" tile (planted wait below)
  { name: "quality-assurance-and-release", provider: "claude-bridge", model: "claude-sonnet-4-5-20250929" }, // the long name
  { name: "qa" }, // the short name, no model
];

/** Plants a declared wait: state.json (the role of the waiting pane) and the queue log line. */
const plantWait = (worker: string): void => {
  const proj = realpathSync(s.cwd);
  const dir = join(proj, ".herdr-team");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const statePath = join(dir, "state.json");
  writeFileSync(statePath, JSON.stringify({
    session: s.name, dir: proj, prefix: "lead",
    lead_pane: panes.lead!, lead_terminal: terminalOf(s, panes.lead!),
    roles: { [worker]: { pane: panes[worker]!, terminal: terminalOf(s, panes[worker]!) } },
  }), { mode: 0o600 });
  chmodSync(statePath, 0o600);
  const queuePath = join(queueDir(h), `${s.name}.jsonl`);
  const ts = Date.now() - 120_000; // older than the 30 s grace: the wait is live while the pane does not work
  const line = JSON.stringify({ t: "wait", worker, on: "lead", text: "the checkout contract", dir: proj, by: "worker", ts });
  writeFileSync(queuePath, `${line}\n`, { mode: 0o600 });
  chmodSync(queuePath, 0o600);
};

before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  s = await h.newSession();
  panes.lead = (await fx.plantedPane("lc76-1d-lead", "idle", fx.sessionFile("lc76-1d-lead.jsonl", ""), s)).pane;
  for (const a of AGENTS) {
    const file = a.model === undefined ? undefined : fx.sessionFile(`lc76-1d-${a.name}.jsonl`, laneWithModel(s, a.name, a.provider!, a.model));
    panes[a.name] = (await fx.namedPlantedPane(a.name, a.state ?? "idle", file, s, { fresh: true })).pane;
  }
  await fx.treeOf(panes.debugger!, "blocked", s);
  plantWait("senior");
});
after(async () => {
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- the measurement -----------------------------------------------------------------------------------------------------------

interface PartBox { dx: number; dy: number; w: number; h: number }
interface TileBox { testid: string; x: number; y: number; w: number; h: number; parts: Record<string, PartBox | null>; outside: string[]; clipped: boolean }
interface Geom { tiles: TileBox[]; columns: number; rows: number[]; error?: string }

/** The geometry of every tile of the roster: the box of the tile, the offset of every part inside it and what sticks out. */
const measure = async (page: Page): Promise<Geom> => await page.evaluate((partNames) => {
  const roster = document.querySelector('[data-testid="room-roster"]');
  if (roster === null) return { tiles: [], columns: 0, rows: [], error: "the room has no roster" };
  const tileEls = Array.from(roster.querySelectorAll(".r-tile"));
  if (tileEls.length === 0) return { tiles: [], columns: 0, rows: [], error: "the roster has no .r-tile" };
  const box = (el: Element): { x: number; y: number; w: number; h: number } => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  const round = (n: number): number => Math.round(n * 100) / 100;
  /** The element of a part: inside the tile, else the closest ancestor that holds exactly one of them (the logo and the Message button are siblings of the card button). */
  const find = (tile: Element, sel: string): Element | null => {
    const own = tile.querySelector(sel);
    if (own !== null) return own;
    let p = tile.parentElement;
    while (p !== null && p !== roster) {
      const hits = Array.from(p.querySelectorAll(sel)).filter((x) => { const t = x.closest(".r-tile"); return t === null || t === tile; });
      if (hits.length === 1) return hits[0]!;
      p = p.parentElement;
    }
    return null;
  };
  const tiles = tileEls.map((tile) => {
    const b = box(tile);
    const parts: Record<string, PartBox | null> = {};
    const outside: string[] = [];
    for (const sel of partNames) {
      const el = find(tile, `[data-testid="${sel}"]`);
      if (el === null) { parts[sel] = null; continue; }
      const pb = box(el);
      parts[sel] = { dx: round(pb.x - b.x), dy: round(pb.y - b.y), w: round(pb.w), h: round(pb.h) };
      // a part INSIDE the tile may not stick out of it
      if (tile.contains(el) && (pb.x < b.x - 1 || pb.y < b.y - 1 || pb.x + pb.w > b.x + b.w + 1 || pb.y + pb.h > b.y + b.h + 1)) outside.push(sel);
    }
    const msg = find(tile, '[data-testid^="room-card-message-"]');
    if (msg !== null) {
      const pb = box(msg);
      parts.message = { dx: round(pb.x - b.x), dy: round(pb.y - b.y), w: round(pb.w), h: round(pb.h) };
    } else parts.message = null;
    return {
      testid: tile.getAttribute("data-testid") ?? tile.querySelector('[data-testid^="room-card-"]')?.getAttribute("data-testid") ?? "",
      x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h),
      parts, outside,
      clipped: tile.scrollWidth > tile.clientWidth + 1 || tile.scrollHeight > tile.clientHeight + 1,
    };
  });
  // the rows (the tiles of one row share their y) and the columns (the most tiles in one row)
  const ys = [...new Set(tiles.map((t) => Math.round(t.y)))].sort((a, b) => a - b);
  const rows = ys.map((y) => tiles.filter((t) => Math.round(t.y) === y).length);
  return { tiles, columns: Math.max(...rows), rows, error: undefined };
}, [...MEASURED]);

const spread = (a: number[]): number => (a.length === 0 ? 0 : Math.max(...a) - Math.min(...a));

/** Opens the room and waits for the roster tiles. */
const openRoster = async (page: Page): Promise<void> => {
  await openRoom(page, h, s);
  await waitUntil("the roster tiles", async () => (await page.locator('[data-testid="room-roster"] .r-tile').count()) >= 5, 30_000).catch(async () => {
    const state = await page.evaluate(() => {
      const roster = document.querySelector('[data-testid="room-roster"]');
      if (roster === null) return "the room has no roster";
      return `${roster.querySelectorAll(".r-tile").length} .r-tile and ${roster.querySelectorAll(".r-card").length} .r-card in the roster`;
    });
    throw new Error(`the roster tiles never came: ${state}`);
  });
};

/** The sizes of the tiles must be equal: the same width and the same height, in every row (the last one too). */
const assertSameSize = (g: Geom, where: string): void => {
  assert.equal(g.error, undefined, `${where}: ${g.error ?? ""}`);
  const ws = spread(g.tiles.map((t) => t.w));
  const hs = spread(g.tiles.map((t) => t.h));
  assert.ok(ws <= 1, `${where}: every tile has the same width (spread ${ws.toFixed(2)} px): ${JSON.stringify(g.tiles.map((t) => ({ id: t.testid, w: t.w, h: t.h })))}`);
  assert.ok(hs <= 1, `${where}: every tile has the same height (spread ${hs.toFixed(2)} px): ${JSON.stringify(g.tiles.map((t) => ({ id: t.testid, w: t.w, h: t.h })))}`);
  for (const t of g.tiles) {
    assert.deepEqual(t.outside, [], `${where}: nothing sticks out of the tile ${t.testid}`);
    assert.equal(t.clipped, false, `${where}: the tile ${t.testid} clips its content (scroll ${t.w}x${t.h})`);
  }
};

/** Every part must sit at the same place in every tile. The texts are centred in the tile, so the horizontal anchor is the CENTRE (the left edge of a centred text follows the length of its text); the vertical anchor is the top edge (the baseline row). */
const assertSameOffsets = (g: Geom, where: string, parts: readonly string[] = PARTS): void => {
  for (const part of [...parts, "message"]) {
    const got = g.tiles.map((t) => t.parts[part]).filter((p): p is PartBox => p !== null);
    assert.ok(got.length >= 2, `${where}: the tiles have a ${part} (${got.length} of ${g.tiles.length})`);
    const cx = spread(got.map((p) => p.dx + p.w / 2));
    // the unknown "?" logo carries the word "model" under its mark [lc85]: a taller span, centred in the same button, so the logo is compared by its centre
    const ys = got.map((p) => (part === "tile-logo" ? p.dy + p.h / 2 : p.dy));
    const dy = spread(ys);
    assert.ok(cx <= 1, `${where}: the ${part} is centred at the same x in every tile (spread ${cx.toFixed(2)} px): ${JSON.stringify(got.map((p) => Math.round((p.dx + p.w / 2) * 100) / 100))}`);
    assert.ok(dy <= 1, `${where}: the ${part} is at the same y in every tile (spread ${dy.toFixed(2)} px): ${JSON.stringify(ys)}`);
  }
};

// ---- 1: the same size in every tile, at every viewport -----------------------------------------------------------------------

test("rostergeometry-ui (1): every tile has the same width and height at every viewport (the last row too)", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await sleep(500);
    const g = await measure(page);
    const where = `${vp.width}x${vp.height}`;
    assert.equal(g.error, undefined, `${where}: ${g.error ?? ""}`);
    assert.ok(g.tiles.length >= 5, `${where}: the roster shows the whole team (${g.tiles.length} tiles)`);
    assertSameSize(g, where);
    // the last row is partial (the grid does not stretch it) when the arithmetic allows one
    if (g.tiles.length % g.columns !== 0) {
      assert.ok((g.rows.at(-1) ?? 0) < g.columns, `${where}: the last row is partial (${g.rows.join("+")} tiles in ${g.columns} columns)`);
    }
  }
  await clean(page, problems, log);
});

// ---- 2: the same offsets in every tile -----------------------------------------------------------------------------------------

test("rostergeometry-ui (2): every part sits at the same place in every tile", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  const g = await measure(page);
  assert.equal(g.error, undefined, g.error ?? "");
  assertSameOffsets(g, "the roster");
  await clean(page, problems, log);
});

// ---- 3: the same with the models on -------------------------------------------------------------------------------------------

test("rostergeometry-ui (3): with the models on every tile is still the same size and every part still sits in the same place", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  const toggle = page.getByTestId("roster-models");
  await toggle.waitFor({ state: "visible", timeout: 20_000 });
  await toggle.click();
  await waitUntil("the model line", async () => (await page.locator('[data-testid="room-roster"] [data-testid="card-model"]').count()) > 0, 20_000);
  await sleep(400);
  const g = await measure(page);
  assert.equal(g.error, undefined, g.error ?? "");
  assertSameSize(g, "the models on");
  assertSameOffsets(g, "the models on", [...PARTS, "card-model"]);
  await clean(page, problems, log);
});

// ---- 4: the text size 1.3 ------------------------------------------------------------------------------------------------------

test("rostergeometry-ui (4): the text size 1.3 keeps the tiles equal (they grow together) and nothing overflows", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  const before = await measure(page);
  assert.equal(before.error, undefined, before.error ?? "");
  await page.evaluate((id) => { localStorage.setItem("hw.uitext", id); }, TEXT_13);
  await page.reload();
  await openRoster(page);
  const after = await measure(page);
  assert.equal(after.error, undefined, after.error ?? "");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.uiText), TEXT_13, "the text size is in effect");
  assertSameSize(after, "the text size 1.3");
  const h0 = before.tiles[0]!.h;
  const h1 = after.tiles[0]!.h;
  assert.ok(h1 >= h0, `the tiles grow with the text size (${h0} -> ${h1})`);
  await clean(page, problems, log);
});

// ---- 5: a tap on the provider logo does not open the drawer ------------------------------------------------------------------

test("rostergeometry-ui (5): a tap on the provider logo does not open the drawer (the name does)", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  await page.getByTestId("tile-logo").first().click();
  await sleep(800);
  assert.equal(await page.getByTestId("room-drawer").count(), 0, "a tap on the provider logo does not open the drawer");
  await page.keyboard.press("Escape"); // the popover of the logo, if it opened
  await sleep(300);
  await page.getByTestId("tile-name").first().click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await clean(page, problems, log);
});

// ---- 6: the mutation check: the measurement sees a broken tile ----------------------------------------------------------------

test("rostergeometry-ui (6): the check is not vacuous: a broken tile is seen", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  const good = await measure(page);
  assert.equal(good.error, undefined, good.error ?? "");
  // a tile that is 40 px narrower: the widths must differ now
  await page.evaluate(() => {
    const tile = document.querySelectorAll<HTMLElement>('[data-testid="room-roster"] .r-tile')[2];
    if (tile !== undefined) tile.style.width = `${Math.round(tile.getBoundingClientRect().width) - 40}px`;
  });
  await sleep(300);
  const broken = await measure(page);
  assert.ok(spread(broken.tiles.map((t) => t.w)) > 1, "the width spread is seen when one tile is narrower");
  // a name that is pushed to the right: the offsets must differ now
  await page.evaluate(() => {
    const tile = document.querySelectorAll<HTMLElement>('[data-testid="room-roster"] .r-tile')[2];
    tile.style.width = "";
    const name = tile.querySelector<HTMLElement>('[data-testid="tile-name"]');
    if (name !== null) name.style.marginLeft = "30px";
  });
  await sleep(300);
  const moved = await measure(page);
  const dxs = moved.tiles.map((t) => t.parts["tile-name"]).filter((p): p is PartBox => p !== null).map((p) => p.dx + p.w / 2);
  assert.ok(spread(dxs) > 1, `the offset spread is seen when one name is pushed to the right: ${JSON.stringify(dxs.map((v) => Math.round(v * 100) / 100))}`);
  await clean(page, problems, log);
});

// ---- 7: the "Needs you" and "Waiting" tiles keep the geometry on desktop and phone, with and without the models ---------------

test("rostergeometry-ui (7): a 'Needs you' and a 'Waiting' tile keep the geometry on desktop and phone, with and without the models", async () => {
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoster(page);
  const waiting = page.getByTestId(`room-card-${panes.senior}`);
  const blocked = page.getByTestId(`room-card-${panes.debugger}`);
  await waitUntil("the waiting tile", async () => (await waiting.locator('[data-testid="tile-status"]').innerText()).trim() === "Waiting", 30_000);
  assert.equal((await blocked.locator('[data-testid="tile-status"]').innerText()).trim(), "Waiting for input", "the blocked tile says that it needs the owner");
  assert.equal(await page.locator(".r-tile").filter({ has: waiting }).count(), 1, "the waiting agent is a roster tile");
  assert.equal(await page.locator(".r-tile").filter({ has: blocked }).count(), 1, "the blocked agent is a roster tile");
  const toggle = page.getByTestId("roster-models");
  await toggle.waitFor({ state: "visible", timeout: 20_000 });
  for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await sleep(500);
    for (const modelsOn of [false, true]) {
      if (((await toggle.getAttribute("aria-pressed")) === "true") !== modelsOn) await toggle.click();
      await waitUntil(`${modelsOn ? "the model line" : "no model line"} at ${vp.name}`, async () => ((await page.locator('[data-testid="room-roster"] [data-testid="card-model"]').count()) > 0) === modelsOn, 20_000);
      await sleep(400);
      const g = await measure(page);
      const where = `${vp.name} ${vp.width}x${vp.height}, models ${modelsOn ? "on" : "off"}`;
      assertSameSize(g, where);
      assertSameOffsets(g, where, modelsOn ? [...PARTS, "card-model"] : PARTS);
    }
  }
  await clean(page, problems, log);
});
