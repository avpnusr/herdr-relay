// E2E for the Diagnostics settings tab [lc49 T9]: the real app (src/server/main.ts, so the REAL diag collector, the real checkout and the real dist/build.json), real chromium,
// throwaway herdr sessions only. The lead builds dist/web and dist/build.json from HEAD before this runs; a commit made after that build is why the versions are asserted
// as "present and 7 hex, browser == build, running == checkout" and never "all four equal".
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, openPage, openSettingsTab, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness } from "./harness.ts";

const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 390, height: 800 };
const OUT = "/tmp/uilook/out";
const REPO = join(import.meta.dirname, "..", "..");
const TABS = ["look", "alerts", "quota", "replies", "models", "diagnostics"] as const;
const HEX7 = /^[0-9a-f]{7}$/;

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); mkdirSync(OUT, { recursive: true }); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const panel = (page: Page) => page.getByTestId("settings-panel");

/** A desktop page, or a touch phone (390 px; the sidebar is a drawer) at the default or the largest text size (the choice is stored in localStorage before the app loads). */
async function open(o: { phone?: boolean; xlarge?: boolean; holdDiag?: boolean } = {}) {
  let context: BrowserContext;
  let page: Page;
  if (o.phone) {
    context = await h.browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    await guardStreams(context); // the app lists the real sessions of the host: never open a stream to one of them
    page = await context.newPage();
  } else {
    ({ context, page } = await openPage(h, true, DESKTOP));
  }
  contexts.push(context);
  if (o.xlarge) await context.addInitScript(() => localStorage.setItem("hw.uitext", "xlarge"));
  // holds every diag.get 800 ms before it leaves the page, so "disabled while waiting" is observable and not a race against a localhost answer
  if (o.holdDiag) await context.addInitScript(() => {
    const orig = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, d: Parameters<WebSocket["send"]>[0]) {
      if (typeof d === "string" && d.includes('"diag.get"')) { setTimeout(() => orig.call(this, d), 800); return; }
      orig.call(this, d);
    };
  });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.setDefaultTimeout(20_000);
  return { page, context, log: trackWs(page), problems };
}

async function openSettings(page: Page, phone: boolean): Promise<void> {
  if (phone) {
    await page.goto(`${h.url}/#/`);
    await page.getByTestId("drawer-toggle").waitFor({ timeout: 20_000 });
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId("more-settings").click(); // the phone: More > Settings [lc85]
  } else {
    await page.goto(`${h.url}/#/`);
    await page.getByTestId("settings-open").waitFor({ timeout: 20_000 });
    await page.getByTestId("settings-open").click();
  }
  await panel(page).waitFor({ state: "visible" });
}

/** Opens Diagnostics and waits for the first snapshot ("Updated ..."). */
async function openDiagnostics(page: Page, phone: boolean): Promise<void> {
  await openSettings(page, phone);
  await openSettingsTab(page, "diagnostics");
  await waitUntil("the first diagnostics snapshot", async () => /^Updated/.test((await page.getByTestId("diag-status").textContent()) ?? ""), 20_000);
}

test("a: desktop: verdict, a real disk row, four 7-hex versions (browser == build, running == checkout)", async () => {
  const { page, problems } = await open();
  await openDiagnostics(page, false);
  const verdict = (await page.getByTestId("diag-verdict").textContent()) ?? "";
  assert.match(verdict, /^(Ready|Busy|Not ready|Unknown)/, verdict);
  assert.notEqual(verdict.startsWith("Unknown"), true, `a fresh snapshot gives a real verdict, got: ${verdict}`);
  const disks = await page.getByTestId("diag-disk").allTextContents();
  assert.ok(disks.length >= 1, "at least one disk row");
  assert.match(disks[0]!, /\d+(\.\d)? GB free of/, disks[0]);
  const v = await page.getByTestId("diag-versions").locator("dd").allTextContents();
  assert.equal(v.length, 4, v.join(","));
  const [running, checkout, build, browser] = v as [string, string, string, string];
  for (const [name, c] of [["running", running], ["checkout", checkout], ["build", build], ["browser", browser]]) assert.match(c!, HEX7, `${name} commit: ${c}`);
  assert.equal(browser, build, "the app this browser loaded came from the build on disk");
  assert.equal(running, checkout, "the server runs the checked-out commit (no commit since the harness started it)");
  assert.deepEqual(problems, []);
});

test("b: Refresh is disabled while the ask is in flight, asks again, and the status stays fresh", async () => {
  const { page, log } = await open({ holdDiag: true });
  await openDiagnostics(page, false);
  const btn = page.getByTestId("diag-refresh");
  await waitUntil("Refresh enabled after the first answer", async () => await btn.isEnabled(), 10_000);
  const asked = () => log.sent.filter((m) => m.t === "diag.get").length;
  const before = asked();
  await btn.click();
  await waitUntil("Refresh disabled while waiting", async () => await btn.isDisabled(), 5_000);
  await waitUntil("a new diag.get left the page", () => asked() > before, 10_000);
  await waitUntil("Refresh enabled again", async () => await btn.isEnabled(), 10_000);
  assert.match((await page.getByTestId("diag-status").textContent()) ?? "", /^Updated just now$/);
});

/** Measurements of the settings tab strip and the panel. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-testid^="settings-tab-"]')].map((b) => ({ id: b.dataset.testid!, sw: b.scrollWidth, cw: b.clientWidth, top: b.offsetTop, h: b.offsetHeight, text: b.textContent }));
    const el = (sel: string) => document.querySelector<HTMLElement>(sel)!;
    const p = el('[data-testid="settings-panel"]'), body = el(".settings-body"), strip = el(".settings-tabs");
    return { tabs, panel: { sw: p.scrollWidth, cw: p.clientWidth }, body: { sw: body.scrollWidth, cw: body.clientWidth }, strip: { sw: strip.scrollWidth, cw: strip.clientWidth }, doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth } };
  });
}
type M = Awaited<ReturnType<typeof measure>>;
// the harness type predates the sixth tab; at run time the helper only builds the test id from it
const openTab = (page: Page, id: (typeof TABS)[number]): Promise<void> => openSettingsTab(page, id as Exclude<typeof id, "models">);
/** The number of tabs in each row, top to bottom. */
const rowSizes = (m: M): number[] => { const by = new Map<number, number>(); for (const t of m.tabs) by.set(t.top, (by.get(t.top) ?? 0) + 1); return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n); };
function assertNoOverflow(m: M, what: string): void {
  const note = JSON.stringify(m);
  assert.equal(m.tabs.length, 6, `${what}: six tab buttons ${note}`);
  for (const t of m.tabs) assert.ok(t.sw <= t.cw, `${what}: tab ${t.id} label truncated (scrollWidth ${t.sw} > clientWidth ${t.cw}) ${note}`);
  assert.ok(m.strip.sw <= m.strip.cw, `${what}: tab strip overflows ${note}`);
  assert.ok(m.body.sw <= m.body.cw, `${what}: .settings-body overflows ${note}`);
  assert.ok(m.panel.sw <= m.panel.cw, `${what}: the panel overflows ${note}`);
  assert.ok(m.doc.sw <= m.doc.cw, `${what}: the page overflows ${note}`);
}

test("c: desktop: the six tabs wrap in balanced rows (3 + 3), nothing overflows on any tab; screenshot", async () => {
  const { page } = await open();
  await openDiagnostics(page, false);
  for (const id of TABS) {
    await openTab(page, id);
    const m = await measure(page);
    assertNoOverflow(m, `desktop ${id}`);
    // [lc85 D7] the tabs wrap to two rows, no row with a single orphan tab
    assert.deepEqual(rowSizes(m), [3, 3], `desktop ${id}: the tabs wrap 3 + 3 ${JSON.stringify(m.tabs)}`);
  }
  await openSettingsTab(page, "diagnostics");
  await page.screenshot({ path: `${OUT}/diag-desktop.png` });
});

for (const xlarge of [false, true]) {
  test(`d: phone 390 px${xlarge ? " at the largest text size" : ""}: every settings tab is whole and a finger-sized target, no horizontal overflow on any tab; screenshot`, async () => {
    const { page } = await open({ phone: true, xlarge });
    await openDiagnostics(page, true);
    if (xlarge) assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-ui-text")), "xlarge");
    for (const id of TABS) {
      await openTab(page, id);
      const m = await measure(page);
      assertNoOverflow(m, `phone${xlarge ? " xlarge" : ""} ${id}`);
      assert.deepEqual(rowSizes(m), [2, 2, 2], `phone${xlarge ? " xlarge" : ""} ${id}: the tabs wrap two per row ${JSON.stringify(m.tabs)}`);
      for (const t of m.tabs) assert.ok(t.cw >= 44 && t.h >= 44, `phone${xlarge ? " xlarge" : ""} ${id}: the tab ${t.id} is a 44 px target (${t.cw}x${t.h})`);
    }
    await openSettingsTab(page, "diagnostics");
    await page.screenshot({ path: `${OUT}/diag-phone${xlarge ? "-xlarge" : ""}.png`, fullPage: false });
  });
}

/** A GET with the path sent as written (fetch would collapse `/../` before it leaves). */
const rawGet = (path: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const u = new URL(h.url);
  const req = httpRequest({ host: u.hostname, port: u.port, path, method: "GET" }, (res) => {
    let body = "";
    res.on("data", (d) => { body += d; });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
  });
  req.on("error", reject);
  req.end();
});

test("e: /build.json and the dot-dot spellings on the served origin (no cookie) never answer the commit", async () => {
  assert.ok(existsSync(join(REPO, "dist", "build.json")), "the lead's build wrote dist/build.json: without it this test proves nothing");
  assert.equal((await rawGet("/")).status, 200, "positive control: the app itself is served without a cookie");
  for (const path of ["/build.json", "/../build.json", "/%2e%2e/build.json", "/web/../build.json", "/assets/../../build.json", "/..%2fbuild.json"]) {
    const { status, body } = await rawGet(path);
    assert.doesNotMatch(body, /"commit"/, `${path} leaked the commit (status ${status})`);
    assert.ok(status === 404 || !body.trimStart().startsWith("{") || /not_found/.test(body), `${path}: ${status} ${body.slice(0, 80)}`);
  }
  assert.equal((await rawGet("/build.json")).status, 404);
});

test("f: a raw client: 4 diag.get + 1 activity.list in one second still gets the list; the 5th diag.get gets limit ref diag", async () => {
  const c = await rawClient(h);
  try {
    for (let i = 0; i < 4; i++) c.send({ t: "diag.get" });
    c.send({ t: "activity.list" });
    c.send({ t: "diag.get" });
    await waitUntil("the activity list and the limit error", () => c.msgs.some((m) => m.t === "activity") && c.msgs.some((m) => m.t === "error" && m.ref === "diag"), 10_000);
    assert.equal(c.msgs.filter((m) => m.t === "diag").length, 4, "exactly four snapshots");
    const lim = c.msgs.find((m) => m.t === "error" && m.ref === "diag") as Record<string, unknown>;
    assert.equal(lim.code, "limit");
    assert.equal(c.msgs.filter((m) => m.t === "error" && m.ref === "activity").length, 0, "the activity window was never touched");
    // no path, host or command output in the snapshot: only the Diag keys
    const snap = c.msgs.find((m) => m.t === "diag") as { diag: Record<string, unknown> };
    assert.deepEqual(Object.keys(snap.diag).sort(), ["cores", "disks", "load5", "memFreeB", "memTotalB", "uptimeS", "versions"].filter((k) => k in snap.diag).sort());
    assert.doesNotMatch(JSON.stringify(snap), /\/home|\/tmp|klein/);
  } finally {
    c.close();
  }
  await sleep(1100); // the window of this connection is gone with it; nothing to wait for, but keep the next test clear of any shared server-side state
});

test("g: the four existing settings tabs still open and show their sections", async () => {
  const { page } = await open();
  await openSettings(page, false);
  for (const id of ["look", "alerts", "quota", "replies"] as const) {
    await openSettingsTab(page, id);
    assert.ok((await page.locator('[data-testid="settings-panel"] [role="tabpanel"] [data-section]').count()) >= 1, id);
  }
  await openSettingsTab(page, "diagnostics");
  assert.equal(await page.getByTestId("diag-verdict").isVisible(), true);
});

test("h: the Diagnostics list shows the OpenAI row and the Worker queue row of the selected session", async () => {
  const { page } = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/terminals`);
  await page.locator(`[data-testid="session-row"][data-session="${h.session.name}"]`).waitFor({ timeout: 20_000 });
  await page.getByTestId("settings-open").click();
  await panel(page).waitFor({ state: "visible" });
  await openSettingsTab(page, "diagnostics");
  await waitUntil("the first diagnostics snapshot", async () => /^Updated/.test((await page.getByTestId("diag-status").textContent()) ?? ""), 20_000);

  const openai = page.locator(".diag-row").filter({ has: page.locator("dt", { hasText: /^OpenAI$/ }) });
  assert.equal(await openai.count(), 1, "exactly one OpenAI row");
  assert.equal((await openai.locator("dt").innerText()).trim(), "OpenAI");
  const openaiValue = (await openai.locator("dd").innerText()).trim();
  assert.match(openaiValue, /^(n\/a|\d+ %)$/, `the OpenAI row carries a reading or n/a: ${JSON.stringify(openaiValue)}`);

  const queue = page.getByTestId("diag-queue");
  await queue.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await queue.locator("dt").innerText()).trim(), "Worker queue");
  const queueValue = (await queue.locator("dd").innerText()).trim();
  assert.match(queueValue, new RegExp(`^${h.session.name}: \\d+ sent from the queue, \\d+ queued(?:, .*)? \\((?:just now|\\d+[smh] ago|1 day ago|\\d+ days ago)\\)$`), `the Worker queue row names the selected session and its counts: ${JSON.stringify(queueValue)}`);
});
