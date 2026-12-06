// E2E: "Take control" keeps the pane's REAL pty size.
//
// herdr's `terminal session control` ALWAYS applies --cols/--rows to the pane's pty. So a control start
// that asks for the app's LAYOUT ESTIMATE silently resizes the user's pane. This test proves with a real
// herdr session that the pty keeps the size it had before "Take control" (and after a Release + a second
// "Take control"), and that the app's audit says where the size came from (size_source=pty).
//
// The size is measured from /proc (the pane shell's controlling terminal), NOT from the app: the app's own
// helper must not be able to mark its own homework. The pane's own `stty size` is checked too.
// Only a throwaway session (webui-test-<run>-*) is used.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { noFill, openPage, ptySize, rawClient, startHarness, tabUrl, waitUntil, type Harness, type Throwaway } from "./harness.ts";

const COLS = 173; // an unusual width: no layout estimate is this wide
const ROWS = 31;

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

/** The rows herdr reports for the pane (the app's estimate uses them). */
const paneRows = (t: Throwaway, pane: string): number =>
  (JSON.parse(t.herdr("pane", "get", pane)) as { result: { pane: { scroll: { viewport_rows: number } } } }).result.pane.scroll.viewport_rows;

/** Sets the pty to cols x rows through herdr's own control (and releases it); herdr keeps the size. */
async function widenUntil(t: Throwaway, pane: string, cols: number, rows: number, tries = 4): Promise<void> {
  for (let i = 0; i < tries; i++) {
    await t.widen(pane, cols, rows);
    const s = ptySize(t, pane);
    if (s.rows === rows && s.cols === cols) return;
  }
  throw new Error(`herdr did not keep the pty of ${pane} at ${cols}x${rows} (it is ${JSON.stringify(ptySize(t, pane))})`);
}

/** The size the app would use WITHOUT the fix: the layout rect (cols) and the pane's viewport rows. */
async function appEstimate(t: Throwaway, pane: string): Promise<{ cols: number; rows: number; source: string }> {
  const rows = paneRows(t, pane);
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    let w: number | undefined;
    await waitUntil("the app's tree with the pane", () => {
      for (const m of c.msgs) {
        if (m.t !== "tree") continue;
        const tree = (m as { tree?: { workspaces?: { tabs?: { layout?: { panes?: { paneId: string; w: number }[] } }[] }[] } }).tree;
        for (const ws of tree?.workspaces ?? []) for (const tab of ws.tabs ?? []) for (const r of tab.layout?.panes ?? []) if (r.paneId === pane) w = r.w;
      }
      return w !== undefined;
    }, 20_000);
    if (w === undefined) return { cols: 80, rows: rows || 24, source: "fallback" }; // no layout: the app's FALLBACK_SIZE
    return { cols: w - 1, rows: rows || 24, source: "layout" }; // a single-pane tab: the app's cols are rect.width - 1
  } finally {
    c.close();
  }
}

/** The JSON lines of the app's audit log (the app logs them to stdout). */
const auditLines = (log: string): Record<string, string | number>[] =>
  log.split("\n").map((l) => {
    try {
      return JSON.parse(l) as Record<string, string | number>;
    } catch {
      return undefined;
    }
  }).filter((l): l is Record<string, string | number> => l !== undefined && typeof l.event === "string");

async function open(): Promise<Page> {
  const p = await openPage(h, true, { width: 1400, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  return p.page;
}

/** Clicks "Take control" and waits until the pane really controls it. */
async function takeControl(page: Page): Promise<void> {
  await page.locator('.main [data-testid="take-control"]:not([disabled])').first().click();
  await page.locator('.main [data-testid="pane"][data-mode="control"]').first().waitFor({ timeout: 20_000 });
}

test("Take control keeps the pane's real pty size (31x173) - also after a Release and a second Take control", async () => {
  const t = h.session;
  const pane = t.pane;

  // 1. the fixture: a pane whose pty is an unusual 173x31 (herdr's own control sets it; the release keeps it)
  await widenUntil(t, pane, COLS, ROWS);
  assert.deepEqual(ptySize(t, pane), { rows: ROWS, cols: COLS }, "the fixture's pty is 31x173");
  t.run("clear; stty size", pane); // the pane's own view of its size
  await waitUntil("stty size in the pane", () => /\b31 173\b/.test(t.read(pane, 12)), 15_000);

  // 2. the browser: the single (one-pane tab) view of the pane, fill mode OFF (with fill ON the single view sizes the real pane to the stage by design)
  const page = await open();
  await page.goto(noFill(tabUrl(h, t, t.tab)));
  await page.locator(`.main [data-pane="${pane}"] .term-wrap`).first().waitFor({ timeout: 20_000 });
  await page.locator('.main [data-testid="take-control"]:not([disabled])').first().waitFor({ timeout: 20_000 });

  // 3. the app's layout estimate must differ from the pty size, else the test would prove nothing
  const est = await appEstimate(t, pane);
  assert.notEqual(est.cols, COLS, `the layout estimate (${est.cols} cols) is the pty width: the test would prove nothing`);
  console.log(`KEEPSIZE estimate=${est.cols}x${est.rows} (${est.source}) pty=${ROWS}x${COLS}`);

  // 4. Take control: the pty keeps its size
  await takeControl(page);
  const after1 = ptySize(t, pane);
  console.log(`KEEPSIZE after the first Take control: ${after1.rows}x${after1.cols}`);
  assert.deepEqual(after1, { rows: ROWS, cols: COLS }, `the pty changed on Take control (estimate was ${est.cols} cols)`);

  // 5. Release and Take control again: still the same size
  await page.locator('.main [data-testid="release"]').first().click();
  await waitUntil("the release", async () => (await page.locator('.main [data-testid="pane"][data-mode="control"]').count()) === 0, 15_000);
  await takeControl(page);
  const after2 = ptySize(t, pane);
  console.log(`KEEPSIZE after Release + the second Take control: ${after2.rows}x${after2.cols}`);
  assert.deepEqual(after2, { rows: ROWS, cols: COLS }, `the pty changed on the second Take control (estimate was ${est.cols} cols)`);

  // 6. the audit says where the size came from
  const takes = auditLines(h.serverLog()).filter((l) => (l.event === "take_control" || l.event === "takeover") && l.pane === pane);
  assert.ok(takes.length >= 2, `the app logged ${takes.length} take_control lines for ${pane}: ${JSON.stringify(takes)}`);
  for (const l of takes) assert.equal(l.size_source, "pty", `the audit line does not say size_source=pty: ${JSON.stringify(l)}`);
});
