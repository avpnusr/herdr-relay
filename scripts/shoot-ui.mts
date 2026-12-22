// Screenshots of the workspace UI against a THROWAWAY herdr session (same harness as the e2e). Needs `npm run build`.
// Usage: timeout 300 node scripts/shoot-ui.mts <outdir>
// Writes sessions.png (1400x850, sidebar open), grid-2x2.png, single.png, zoomed-agent.png, phone.png (390x800), new-session-dialog.png and
// sidebar-narrow.png / sidebar-wide.png (the sidebar at its minimum and maximum width, 1400x850) and grid-fill.png (1715x660, 2x2 grid of ~105x23 panes:
// the fill mode: every cell fills its stage and sizes the real pane) and grid-tail.png (the same grid with ?fill=off: the tail view, the bottom of every pane, one cell switched to the whole pane)
// and palette-light.png / palette-dark.png / palette-contrast.png (the settings panel over the grid, 1400x850) and palette-light-phone.png / palette-dark-phone.png / palette-contrast-phone.png (the same sheet on a 390x800 phone).
// The palette is a server setting (auto | light | dark | contrast): the script puts it back to auto before it stops.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { login, noFill, openPage, openPaneMenu, PREFIX, sleep, startHarness, tabUrl, waitTabKnown, waitUntil } from "../tests/e2e/harness.ts";

const outArg = process.argv[2];
if (!outArg) { console.error("usage: node scripts/shoot-ui.mts <outdir>"); process.exit(2); }
const out = resolve(outArg);
mkdirSync(out, { recursive: true });

const h = await startHarness();
try {
  const t = h.session;
  const f = await t.splitFixture();
  // something to look at: an ls in the root pane, short outputs and two simulated agents in the grid
  t.run("ls -la /home | head -15; echo hello from the throwaway session");
  f.panes.forEach((p, i) => t.run(`echo pane ${i + 1}; seq 1 12`, p));
  t.herdr("pane", "report-agent", f.panes[1], "--source", "shoot", "--agent", "claude", "--state", "working");
  t.herdr("pane", "report-agent", f.panes[2], "--source", "shoot", "--agent", "pi", "--state", "blocked");
  await waitTabKnown(h, t.name, f.tab);
  await sleep(1000);

  const shot = async (page: import("playwright-core").Page, name: string) => {
    await sleep(1500); // let the frames paint and the fonts fit
    const path = join(out, `${name}.png`);
    await page.screenshot({ path });
    console.log(path);
  };

  // desktop, logged in through the UI once (also screenshots the real login flow's result)
  const { page, context } = await openPage(h, false, { width: 1400, height: 850 });
  page.setDefaultTimeout(20_000);
  await login(h, page);
  await h.openWorkspace(page, t);
  await shot(page, "sessions");

  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("four cells", async () => (await page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  await shot(page, "grid-2x2");

  await page.goto(tabUrl(h, t, t.tab));
  await waitUntil("one cell", async () => (await page.locator(".main .cell[data-pane]").count()) === 1, 20_000);
  await shot(page, "single");

  await page.goto(tabUrl(h, t, f.tab));
  await page.locator(`[data-testid="agent-row"][data-pane="${f.panes[2]}"]`).click();
  await waitUntil("zoomed pane", async () => (await page.locator(".main [data-pane]").count()) === 1, 20_000);
  await shot(page, "zoomed-agent");

  // the new-session dialog (filled in, not submitted) and the sidebar at its two extremes (End/Home on the resize handle)
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("four cells", async () => (await page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.getByLabel("Start directory").fill(t.cwd);
  await dlg.getByLabel("Session name").fill(`${PREFIX}shot`);
  await shot(page, "new-session-dialog");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId("sidebar-handle").focus();
  await page.keyboard.press("Home");
  await shot(page, "sidebar-narrow");
  await page.keyboard.press("End");
  await shot(page, "sidebar-wide");
  await page.keyboard.press("Home");
  await page.getByTestId("sidebar-handle").dblclick(); // back to the default width
  await context.close();

  // the user's grid: 1715x660, four panes of about 105 columns x 23 rows with output; each cell must fill its stage (independent fit per cell)
  for (const p of f.panes) await t.widen(p, 105, 23);
  f.panes.forEach((p, i) => t.run(i === 1 ? "clear; echo short; seq 1 12" : "clear; for i in $(seq 1 16); do head -c 96 /dev/zero | tr '\\0' x; echo; done", p));
  await sleep(1000);
  const fill = await openPage(h, true, { width: 1715, height: 660 });
  fill.page.setDefaultTimeout(20_000);
  await fill.page.goto(tabUrl(h, t, f.tab));
  await waitUntil("four cells", async () => (await fill.page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  await shot(fill.page, "grid-fill");
  await fill.context.close();

  // the tail view (the fallback of the grid, with fill mode off): every cell shows the bottom of its pane (the rows above are cut, the chip reads "V of N rows").
  // The first cell is switched to the whole pane, so the shot shows both chip states.
  const tail = await openPage(h, true, { width: 1715, height: 660 });
  tail.page.setDefaultTimeout(20_000);
  await tail.page.goto(noFill(tabUrl(h, t, f.tab)));
  await waitUntil("four cells", async () => (await tail.page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  await openPaneMenu(tail.page.locator(".main .cell[data-pane]").first()); // the size chip lives in the "⋯" pane menu
  await tail.page.locator('.main .cell[data-pane] [data-testid="pane-size"]').first().click();
  await sleep(1500);
  await shot(tail.page, "grid-tail");
  await tail.context.close();

  const phone = await openPage(h, true, { width: 390, height: 800 });
  phone.page.setDefaultTimeout(20_000);
  await phone.page.goto(tabUrl(h, t, f.tab));
  await phone.page.getByTestId("drawer-toggle").waitFor();
  await waitUntil("one pane", async () => (await phone.page.locator(".main [data-pane]:visible").count()) === 1, 20_000);
  await shot(phone.page, "phone");
  await phone.context.close();

  // the settings panel with the palettes: the panel over the grid (desktop) and as a full-screen sheet (phone).
  // The palette is a server setting (global to the instance): it is put back to auto before the script ends.
  const pickPalette = async (page: import("playwright-core").Page, id: "auto" | "light" | "dark" | "contrast") => {
    await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor();
    await page.getByTestId(`palette-${id}`).click();
    await waitUntil(`the palette ${id}`, async () =>
      (await page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === id, 15_000);
  };
  for (const id of ["light", "dark", "contrast"] as const) {
    const pal = await openPage(h, true, { width: 1400, height: 850 });
    pal.page.setDefaultTimeout(20_000);
    await pal.page.goto(tabUrl(h, t, f.tab));
    await waitUntil("four cells", async () => (await pal.page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
    await pickPalette(pal.page, id);
    await shot(pal.page, `palette-${id}`);
    await pal.context.close();
  }
  for (const id of ["light", "dark", "contrast"] as const) {
    const pal = await openPage(h, true, { width: 390, height: 800 });
    pal.page.setDefaultTimeout(20_000);
    await pal.page.goto(tabUrl(h, t, f.tab));
    await pal.page.getByTestId("drawer-toggle").waitFor();
    await pal.page.getByTestId("drawer-toggle").click(); // the entry lives in the drawer on a phone
    await pal.page.getByTestId("settings-open").click();
    await pal.page.getByTestId("settings-panel").waitFor();
    await pal.page.getByTestId(`palette-${id}`).click();
    await waitUntil(`the palette ${id}`, async () =>
      (await pal.page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === id, 15_000);
    await shot(pal.page, `palette-${id}-phone`);
    await pal.context.close();
  }
  { // back to auto (the setting lives on the server)
    const back = await openPage(h, true, { width: 1400, height: 850 });
    back.page.setDefaultTimeout(20_000);
    await back.page.goto(tabUrl(h, t, f.tab));
    await pickPalette(back.page, "auto");
    await back.context.close();
  }
  console.log("shots ok");
} finally {
  await h.stop(); // stops and deletes every throwaway session, removes the temp dir
}
