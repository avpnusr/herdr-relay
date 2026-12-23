// E2E for the usage rings of the top bar (lc76-1c; they replace the lc52 chips): meter order, popover, the phone and the way to the Usage & budget page.
// The readings are faked in the browser: the server's `usage` frames are rewritten on their way to the page (the mechanism of scripts/shoot-docs.mts), so no real usage file is read or written.
// A page route replaces the harness's context route, so the guard rule (a term.open for a session that is not this run's throwaway is dropped) is repeated here.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { PREFIX, cspViolations, noFill, openPage, openSettingsTab, rawClient, sleep, startHarness, tabUrl, waitUntil, type E2EPage, type Harness, type RawClient } from "./harness.ts";

const THROWAWAY = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`); // the harness's guard rule: only this run's throwaway sessions may be opened
const IDS = ["usage-claude", "usage-ollama", "usage-radius"] as const;
const NOTE = "tick = time elapsed in the window";

let h: Harness;
let ctl: RawClient; // the file's own raw connection: the snooze put
const contexts: BrowserContext[] = [];
before(async () => {
  // the usage files live in the temp dir: the owner's real ones are never read
  h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-usage-${process.pid}.json`) } });
  ctl = await rawClient(h);
});
after(async () => { ctl?.close(); await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the faked readings -------------------------------------------------------------------------------------------------------------

/** Claude 42 % of the 5 h window, Ollama 97 % of the session (crit), Radius 30 % of the allowance; the units are the shared ones (Claude in seconds, the rest in ms). */
function readings(): Record<string, unknown> {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  return {
    claude: { state: "ok", updatedAt: nowSec, windows: { "5h": { utilization: 0.42, resetsAt: nowSec + 7200 }, "7d": { utilization: 0.1, resetsAt: nowSec + 5 * 86400 } } },
    ollama: { state: "ok", plan: "legacy", checkedAt: now, purchasedUsd: 0, session: { remainingPercent: 3, resetsAt: new Date(now + 3 * 3600_000).toISOString() }, weekly: { remainingPercent: 80, resetsAt: new Date(now + 4 * 86400_000).toISOString() } },
    radius: { state: "ok", checkedAt: now, periodEnd: now + 10 * 86400_000, allowance: 100, used: 30, overflow: false, available: 70 },
    radiusPoll: { state: "ok" }, // without it the Radius chip is hidden
  };
}

/** Rewrites the `usage` frames on their way to the page (every one of them: the server pushes again later). Every other frame passes through untouched. */
async function fakeUsage(page: Page): Promise<void> {
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; session?: string };
        if (o.t === "term.open" && !THROWAWAY.test(String(o.session))) return; // the guard rule (this route replaces the context route)
      } catch { /* not JSON: forward, the server rejects it */ }
      server.send(m);
    });
    server.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; usage?: Record<string, unknown> };
        if (o.t === "usage" && o.usage !== undefined) { ws.send(JSON.stringify({ ...o, usage: { ...o.usage, ...readings() } })); return; }
      } catch { /* not what we expected: forward as it came */ }
      ws.send(m);
    });
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
  });
}

// ---- the page --------------------------------------------------------------------------------------------------------------------------

const open = async (size: { width: number; height: number }): Promise<E2EPage> => {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  await fakeUsage(p.page);
  await p.page.goto(noFill(tabUrl(h, h.session, h.session.tab)));
  await p.page.getByTestId("top-bar").waitFor({ timeout: 20_000 }); // [lc67] the status bar is gone: the usage rings live in the top bar
  await p.page.getByTestId("usage-radius").waitFor({ state: "attached", timeout: 20_000 }); // the faked readings arrived
  return p;
};

/** The usage rings that are on screen (a narrow phone may hide them for one ring), in DOM order. */
const visibleRings = (page: Page): Promise<string[]> =>
  page.evaluate(() => Array.from(document.querySelectorAll(".rings > .ring-w")).filter((el) => el.getBoundingClientRect().width > 0).map((el) => el.getAttribute("data-testid") ?? ""));

const stamps: number[] = [];
async function putPace(): Promise<void> { // one put per 700 ms (the server's budget)
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 61_000) stamps.shift();
    if (stamps.length < 24 && now - (stamps.at(-1) ?? 0) >= 700) break;
    await sleep(150);
  }
  stamps.push(Date.now());
}
const put = async (key: string, value: unknown): Promise<void> => { await putPace(); ctl.send({ t: "settings.put", key, value }); };

/** The Usage & budget page (#/usage): the meters live here now [lc67 C2-T1b], not in the Settings panel. */
const usagePage = async (page: Page) => {
  const p = page.getByTestId("usage-page");
  await p.waitFor({ state: "visible", timeout: 20_000 });
  return p;
};

/** The route of the usage page (the entry points are anchors to it). */
const onUsageRoute = (page: Page): Promise<boolean> => page.evaluate(() => location.hash === "#/usage");

// ---- a: a wide top bar ---------------------------------------------------------------------------------------------------------------

test("usage meters (a): the top bar shows the three rings; a ring's popover has every window and why it is near the limit, and Escape closes it", async () => {
  const { page, problems } = await open({ width: 1280, height: 800 });
  assert.deepEqual(await visibleRings(page), [...IDS], "three rings in meter order");
  const ollama = page.getByTestId("usage-ollama");
  assert.equal(await ollama.getAttribute("data-level"), "crit", "97 % of the session is used");
  assert.match(await ollama.locator(".ui-pop-btn").innerText(), /97%\s*5h/, "the ring shows the percent and the window");
  const hash = await page.evaluate(() => location.hash);
  await ollama.locator(".ui-pop-btn").click();
  const pop = ollama.getByTestId("usage-pop");
  await pop.waitFor({ state: "visible" });
  const text = await pop.innerText();
  assert.match(text, /almost used up/, "the near-limit explanation");
  assert.match(text, /Session/);
  assert.match(text, /Week/);
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => location.hash), hash, "Escape closed the popover only");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- b: a phone -------------------------------------------------------------------------------------------------------------------------

test("usage meters (b): a phone shows the three rings without texts, and the navigation stays", async () => {
  const { page, problems } = await open({ width: 390, height: 844 });
  assert.deepEqual(await visibleRings(page), [...IDS], "three rings fit at 390 px");
  assert.equal(await page.locator(".top-usage .ring-txt:visible").count(), 0, "no text beside the rings");
  assert.equal(await page.locator(".top-usage .ring-one").isVisible(), false, "no single ring while all fit");
  for (const id of ["top-session", "palette-open"]) assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is on screen`);
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- c: the alert chip takes no ring -----------------------------------------------------------------------------------------------

test("usage meters (c): with the alert chip all three rings are still there", async () => {
  await put("snooze", { until: Date.now() + 3600_000 });
  try {
    const { page, problems } = await open({ width: 1280, height: 800 });
    await page.getByTestId("alert-chip").waitFor({ state: "visible", timeout: 20_000 });
    assert.deepEqual(await visibleRings(page), [...IDS], "the alert chip takes no ring's place");
    assert.deepEqual(await cspViolations(page), [], "no CSP violation");
    assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
  } finally {
    await put("snooze", { until: 0 });
  }
});

// ---- d: the drawer's entry point opens the Usage & budget page -----------------------------------------------------------------------

test("usage meters (d): the drawer's 'Usage & budget' opens the Usage & budget page", async () => {
  const { page, problems } = await open({ width: 390, height: 844 });
  // [lc67 C2-T1c] the readouts left the Settings panel: the drawer's "Usage & budget" is an anchor to the page #/usage
  await page.getByTestId("drawer-toggle").click();
  await page.getByTestId("sidebar").waitFor({ state: "visible" });
  await page.getByTestId("side-usage").click();
  await waitUntil("the usage route", () => onUsageRoute(page), 15_000);
  const p = await usagePage(page);
  for (const id of ["usage-panel-claude", "usage-panel-ollama", "usage-panel-radius"]) await p.getByTestId(id).waitFor({ state: "visible", timeout: 20_000 });
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- e: the pace footnote ------------------------------------------------------------------------------

test("usage meters (e): the tick note is on the Usage & budget page, in each card's Details (each has a window length and a future reset)", async () => {
  const { page, problems } = await open({ width: 1280, height: 800 });
  // [lc76-1c] a ring opens a popover; its link leads to the page and closes it
  await page.getByTestId("usage-claude").locator(".ui-pop-btn").click();
  const pop = page.getByTestId("usage-claude").getByTestId("usage-pop");
  await pop.getByRole("link", { name: /View usage/ }).click();
  await pop.waitFor({ state: "hidden" });
  await waitUntil("the usage route", () => onUsageRoute(page), 15_000);
  const p = await usagePage(page);
  for (const id of ["usage-panel-claude", "usage-panel-ollama", "usage-panel-radius"]) {
    const card = p.getByTestId(id);
    await card.waitFor({ state: "visible", timeout: 20_000 });
    await card.locator("details summary").click(); // [lc85 D5] the tick help and raw readings live inside Details
  }
  assert.match(await p.getByTestId("usage-panel-claude").innerText(), new RegExp(NOTE), "Claude has a window length and a future reset");
  assert.match(await p.getByTestId("usage-panel-ollama").innerText(), new RegExp(NOTE), "Ollama has a window length and a future reset");
  assert.match(await p.getByTestId("usage-panel-radius").innerText(), new RegExp(NOTE), "Radius: a fixed 31-day period, the reset is 10 days ahead");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- f: the Settings link closes the panel and lands on the page ----------------------------------------------------------------------

test("usage meters (f): the Settings link closes the panel and lands on #/usage; Back from there finds no empty panel", async () => {
  const { page, problems } = await open({ width: 1280, height: 800 });
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await openSettingsTab(page, "quota");
  const link = page.getByTestId("settings-usage-link");
  await link.waitFor({ state: "visible", timeout: 20_000 });
  await link.click();
  await waitUntil("the usage route", () => onUsageRoute(page), 15_000);
  await usagePage(page);
  assert.equal(await page.getByTestId("settings-panel").count(), 0, "the panel is closed");
  // Back: the link popped the panel's marker entry first, so Back lands on the page before the panel and not on an empty marker
  await page.goBack();
  await waitUntil("the page before the usage page", async () => !(await onUsageRoute(page)), 15_000);
  assert.equal(await page.getByTestId("settings-panel").count(), 0, "no empty panel after Back");
  const st = await page.evaluate(() => history.state as { hwSettings?: unknown } | null);
  assert.ok(st?.hwSettings !== true, "no panel marker left in the history");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});
