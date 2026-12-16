// E2E for the status-bar usage chips (lc52 Task 6): the order (worst level first), the CSS-only overflow and the `+N` chip.
// The readings are faked in the browser: the server's `usage` frames are rewritten on their way to the page (the mechanism of scripts/shoot-docs.mts), so no real usage file is read or written.
// A page route replaces the harness's context route, so the guard rule (a term.open for a session that is not this run's throwaway is dropped) is repeated here.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { PREFIX, cspViolations, noFill, openPage, rawClient, sleep, startHarness, tabUrl, waitUntil, type E2EPage, type Harness, type RawClient } from "./harness.ts";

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
  await p.page.getByTestId("status-bar").waitFor({ timeout: 20_000 });
  await p.page.getByTestId("usage-radius").waitFor({ state: "attached", timeout: 20_000 }); // the faked readings arrived
  return p;
};

/** The meter chips that are on screen (the CSS hides the rest), in DOM order. */
const visibleChips = (page: Page): Promise<string[]> =>
  page.evaluate(() => Array.from(document.querySelectorAll(".meter-chips > .usage-chip")).filter((el) => el.getBoundingClientRect().width > 0).map((el) => el.getAttribute("data-testid") ?? ""));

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

/** The settings panel, opened at the Quota tab (the meter chips ask for it). */
const quotaPanel = async (page: Page) => {
  const panel = page.getByTestId("settings-panel");
  await panel.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the Quota tab", async () => (await page.getByTestId("settings-tab-quota").getAttribute("aria-selected")) === "true", 10_000);
  return panel;
};

// ---- a: a wide status bar ---------------------------------------------------------------------------------------------------------------

test("usage meters (a): a wide status bar shows the three chips, the worst level first, and no +N chip", async () => {
  const { page, problems } = await open({ width: 1280, height: 800 });
  for (const id of IDS) assert.equal(await page.getByTestId(id).isVisible(), true, `${id} is on screen`);
  assert.equal(await page.getByTestId("usage-more-phone").isVisible(), false, "the phone +N chip is hidden on a wide screen");
  assert.equal(await page.getByTestId("usage-more-wide").count(), 0, "three meters fit: no wide +N chip");
  const order = await page.evaluate(() => Array.from(document.querySelectorAll(".meter-chips > .usage-chip")).map((el) => el.getAttribute("data-testid")));
  assert.deepEqual(order, ["usage-ollama", "usage-claude", "usage-radius"], "the crit meter (97 % used) comes first");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- b: a phone -------------------------------------------------------------------------------------------------------------------------

test("usage meters (b): a phone shows two chips and a +1 chip, the third meter is hidden", async () => {
  const { page, problems } = await open({ width: 390, height: 844 });
  assert.deepEqual(await visibleChips(page), ["usage-ollama", "usage-claude"], "the two worst chips fit");
  assert.equal(await page.getByTestId("usage-radius").count(), 1, "the third chip is in the DOM");
  assert.equal(await page.getByTestId("usage-radius").isVisible(), false, "the third chip is hidden");
  const more = page.getByTestId("usage-more-phone");
  assert.equal(await more.isVisible(), true, "the +N chip shows");
  assert.equal(await more.innerText(), "+1", "one meter does not fit");
  assert.equal(await page.getByTestId("usage-more-wide").isVisible(), false, "the wide +N chip is hidden on a phone");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- c: the alert chip takes no meter slot -----------------------------------------------------------------------------------------------

test("usage meters (c): with the alert chip a phone still shows two meter chips", async () => {
  await put("snooze", { until: Date.now() + 3600_000 });
  try {
    const { page, problems } = await open({ width: 390, height: 844 });
    await page.getByTestId("alert-chip").waitFor({ state: "visible", timeout: 20_000 });
    assert.deepEqual(await visibleChips(page), ["usage-ollama", "usage-claude"], "the alert chip takes no meter slot");
    assert.equal(await page.getByTestId("usage-more-phone").innerText(), "+1", "one meter does not fit");
    assert.deepEqual(await cspViolations(page), [], "no CSP violation");
    assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
  } finally {
    await put("snooze", { until: 0 });
  }
});

// ---- d: the +N chip opens the Quota tab ---------------------------------------------------------------------------------------------------

test("usage meters (d): a tap on the +N chip opens the Settings panel at the Quota tab", async () => {
  const { page, problems } = await open({ width: 390, height: 844 });
  await page.getByTestId("usage-more-phone").click();
  const panel = await quotaPanel(page);
  for (const id of ["usage-panel-claude", "usage-panel-ollama", "usage-panel-radius"]) await panel.getByTestId(id).waitFor({ state: "visible", timeout: 20_000 });
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- e: the pace footnote ------------------------------------------------------------------------------

test("usage meters (e): the pace footnote is in the Claude, Ollama and Radius panels (each has a window length and a future reset)", async () => {
  const { page, problems } = await open({ width: 1280, height: 800 });
  await page.getByTestId("usage-claude").click();
  const panel = await quotaPanel(page);
  for (const id of ["usage-panel-claude", "usage-panel-ollama", "usage-panel-radius"]) await panel.getByTestId(id).waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await panel.getByTestId("usage-panel-claude").innerText(), new RegExp(NOTE), "Claude has a window length and a future reset");
  assert.match(await panel.getByTestId("usage-panel-ollama").innerText(), new RegExp(NOTE), "Ollama has a window length and a future reset");
  assert.match(await panel.getByTestId("usage-panel-radius").innerText(), new RegExp(NOTE), "Radius: a fixed 31-day period, the reset is 10 days ahead");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});
