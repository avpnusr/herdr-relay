// E2E for snooze and quiet hours (spec docs/superpowers/specs/2026-12-05-snooze-quiet-hours-design.md).
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*), ONE harness app for the whole file with `alertDelay: "0"` (the default 2 minutes would outlast the test).
// The lead alert is a `report-agent --state working` then `--state idle` cycle on the throwaway's first pane (an agent pane without a name is a lead). The stored device is FAKE:
// an endpoint on an allowlisted host with a p256dh that is not a curve point, so the sender fails in the encryption step, before any request (`push_sent devices:1 failed:1`): no network.
// The notifier also watches the owner's REAL sessions: a real lead finishing inside a window below can add a `push_dropped` or `push_sent` line of its own. The assertions are written so that
// a foreign line cannot make a test pass for the wrong reason except in the one place noted (b): the window is short and the risk is accepted.
// Settings writes: one login may put 2 per second and 30 per minute; every put (also a click that sends one) is spaced by putPace().
// The logout-all test removes every push subscription and invalidates the login: it runs LAST.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { DEFAULT_QUIET } from "../../src/shared/quiet.ts";
import { login, openPage, openSettingsTab, rawClient, sleep, startHarness, tabUrl, trackWs, waitUntil, type Harness, type RawClient } from "./harness.ts";

const ZERO_POINT = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString("base64url"); // 87 chars, not a curve point
const AUTH = Buffer.alloc(16, 9).toString("base64url"); // 22 chars
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e-snooze-device-secret";
const H = 3600_000;

let h: Harness;
let ctl: RawClient; // the file's own raw connection: puts and the device
before(async () => {
  h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" }, settingsFile: JSON.stringify({ palette: "dark", alertDelay: "0" }) });
  ctl = await rawClient(h);
  ctl.send({ t: "settings.sub" });
  await waitUntil("the first settings push", () => ctl.msgs.some((m) => m.t === "settings"), 10_000);
  ctl.send({ t: "push.add", endpoint: ENDPOINT, p256dh: ZERO_POINT, auth: AUTH });
  await waitUntil("the fake device to be stored", () => ctl.msgs.some((m) => m.t === "push.state" && m.subscribed === true), 10_000);
});
after(async () => { ctl?.close(); await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (leads.length) {
    const l = leads.pop()!;
    try { h.session.herdr("pane", "release-agent", l.pane, "--source", "e2e-snooze", "--agent", "pi"); } catch { /* none */ }
    try { h.session.herdr("tab", "close", l.tab); } catch { /* none */ }
  }
  await clearAll();
});

// ---- puts ----------------------------------------------------------------------------------------------------------------------

const stamps: number[] = [];
async function putPace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 61_000) stamps.shift();
    if (stamps.length < 24 && now - (stamps.at(-1) ?? 0) >= 700) break;
    await sleep(150);
  }
  stamps.push(Date.now());
}
async function put(key: string, value: unknown, c: RawClient = ctl): Promise<void> { await putPace(); c.send({ t: "settings.put", key, value }); }
/** The stored values in the harness app's settings.json (the file lags memory by up to a second: poll). */
const stored = (): { snooze?: { until?: number }; quietHours?: { on?: boolean } } => {
  const file = join(h.configDir, "settings.json");
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { return {}; }
};
/** Snooze off and quiet hours off: what every test leaves behind. */
async function clearAll(): Promise<void> {
  try {
    await put("snooze", { until: 0 });
    await put("quietHours", { ...DEFAULT_QUIET, on: false });
    await sleep(400);
  } catch { /* the control connection is gone (logout-all): nothing left to clear */ }
}

// ---- the alert cycle and the journal -----------------------------------------------------------------------------------------------

const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
const finishedSent = (): number => audit("push_sent").filter((o) => o.kind === "finished" && o.devices === 1).length;
const dropped = (why: string): number => audit("push_dropped").filter((o) => o.why === why).length;
// The notifier keeps a 30 s cooldown per (pane, class) after a SENT alert, so every test that expects an alert uses its OWN lead pane (a new tab with a shell pane marked as an agent).
const leads: { pane: string; tab: string }[] = [];
function newLead(label: string): { pane: string; tab: string } {
  const t = h.session;
  const r = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const lead = { pane: r.result.root_pane.pane_id, tab: r.result.tab.tab_id };
  leads.push(lead);
  return lead;
}
const report = (pane: string, state: "working" | "idle"): string => h.session.herdr("pane", "report-agent", pane, "--source", "e2e-snooze", "--agent", "pi", "--state", state);
/** A lead finishing: working, then idle (the first `working` of a pane is its baseline). */
async function finishCycle(lead: { pane: string }): Promise<void> { report(lead.pane, "working"); await sleep(1500); report(lead.pane, "idle"); }

// ---- the page ----------------------------------------------------------------------------------------------------------------------

async function open(url = tabUrl(h, h.session, h.session.tab)) {
  const p = await openPage(h, true, { width: 1100, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  await p.page.goto(url);
  await p.page.getByTestId("top-bar").waitFor({ timeout: 20_000 }); // [lc67] the status bar is gone: the top bar holds the snooze chip now
  return { ...p, log };
}
const chip = (page: Page) => page.getByTestId("alert-chip");
const chipText = (page: Page): Promise<string> => chip(page).innerText().catch(() => "");
const panel = (page: Page) => page.getByTestId("settings-panel");
const openSettings = async (page: Page, tab?: "look" | "alerts" | "quota" | "replies"): Promise<void> => { await page.getByTestId("settings-open").click(); await panel(page).waitFor({ state: "visible" }); if (tab !== undefined) await openSettingsTab(page, tab); }; // the panel opens on Look [lc46]
const closeSettings = async (page: Page): Promise<void> => { await page.getByTestId("settings-close").click(); await panel(page).waitFor({ state: "detached" }); };
const SNOOZED = /^Alerts snoozed until (\w{3} )?\d\d:\d\d$/;

/** The quiet window covering the current UTC minute (two hours wide), as a raw put value. */
function quietNow(on = true) {
  const m = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  return { on, from: (m + 1440 - 60) % 1440, to: (m + 60) % 1440, tz: "UTC" };
}

// ---- a: the chip ------------------------------------------------------------------------------------------------------------------

test("snooze (a): 1 h shows the chip on both pages, a tap opens Settings, Cancel removes it on both", async () => {
  const one = await open();
  const two = await open();
  assert.equal(await chip(one.page).count(), 0, "no chip before");
  await openSettings(one.page, "alerts");
  await putPace();
  await one.page.getByTestId("snooze-1h").click();
  await waitUntil("the chip on page one", async () => SNOOZED.test(await chipText(one.page)), 10_000);
  await waitUntil("the chip on page two, live", async () => SNOOZED.test(await chipText(two.page)), 10_000);
  assert.equal(await chip(two.page).getAttribute("data-kind"), "snoozed");
  await closeSettings(one.page);
  await chip(one.page).click(); // a tap opens Settings at Notifications
  await panel(one.page).waitFor({ state: "visible" });
  await one.page.getByTestId("snooze-cancel").waitFor({ state: "visible" });
  assert.equal(await one.page.getByTestId("snooze-cancel").isDisabled(), false, "Cancel is armed while snoozed");
  await putPace();
  await one.page.getByTestId("snooze-cancel").click();
  await waitUntil("the chip gone on page one", async () => (await chip(one.page).count()) === 0, 10_000);
  await waitUntil("the chip gone on page two", async () => (await chip(two.page).count()) === 0, 10_000);
});

// ---- b: a finish during a snooze ----------------------------------------------------------------------------------------------------

test("snooze (b): a lead finishing during a snooze is dropped (snoozed), nothing is sent; after Cancel the next cycle sends", async () => {
  await put("snooze", { until: Date.now() + H });
  await sleep(900); // the put is applied in memory at once; the notifier reads it at fire time
  const lead = newLead("sn-b");
  const sentBefore = finishedSent();
  const droppedBefore = dropped("snoozed");
  await finishCycle(lead);
  await waitUntil("push_dropped snoozed", () => dropped("snoozed") > droppedBefore, 12_000);
  await sleep(8000);
  assert.equal(finishedSent(), sentBefore, "no push_sent finished during the snooze");
  await put("snooze", { until: 0 });
  await sleep(800);
  await finishCycle(lead);
  await waitUntil("a finished alert after Cancel", () => finishedSent() > sentBefore, 15_000);
  const line = audit("push_sent").filter((o) => o.kind === "finished").at(-1)!;
  assert.equal(line.devices, 1);
  assert.equal(line.failed, 1, "the fake key cannot be delivered: failed, no network");
});

// ---- c: quiet hours ------------------------------------------------------------------------------------------------------------------

test("snooze (c): quiet hours covering now show the chip, drop the alert (quiet); switching them off restores alerts", async () => {
  const { page } = await open();
  await put("quietHours", quietNow(true));
  await waitUntil("the chip says Quiet hours now", async () => (await chipText(page)) === "Quiet hours now", 10_000);
  assert.equal(await chip(page).getAttribute("data-kind"), "quiet");
  const lead = newLead("sn-c");
  const sentBefore = finishedSent();
  const droppedBefore = dropped("quiet");
  await finishCycle(lead);
  await waitUntil("push_dropped quiet", () => dropped("quiet") > droppedBefore, 12_000);
  await sleep(6000);
  assert.equal(finishedSent(), sentBefore, "nothing sent during quiet hours");
  // switch off through the page's own switch
  await openSettings(page, "alerts");
  assert.equal(await page.getByTestId("quiet-switch").getAttribute("aria-pressed"), "true");
  await putPace();
  await page.getByTestId("quiet-switch").click();
  await waitUntil("the chip gone", async () => (await chip(page).count()) === 0, 10_000);
  await closeSettings(page);
  await sleep(800);
  await finishCycle(lead);
  await waitUntil("a finished alert again", () => finishedSent() > sentBefore, 15_000);
});

// ---- d: the test notification --------------------------------------------------------------------------------------------------------

test("snooze (d): a test notification still sends during a snooze", async () => {
  await put("snooze", { until: Date.now() + H });
  await sleep(800);
  const before = audit("push_sent").filter((o) => o.kind === "test").length;
  ctl.send({ t: "push.test", endpoint: ENDPOINT }); // the same server path as the Settings button
  await waitUntil("push_sent kind test", () => audit("push_sent").filter((o) => o.kind === "test").length > before, 10_000);
  assert.equal(audit("push_sent").filter((o) => o.kind === "test").at(-1)!.devices, 1);
});

// ---- f: a hostile client ----------------------------------------------------------------------------------------------------------------

test("snooze (f): a snooze 8 days ahead is stored as 0; a 17 h quiet window is bad_request with the key ref", async () => {
  const c = await rawClient(h);
  try {
    await put("snooze", { until: Date.now() + 8 * 24 * H }, c);
    await sleep(2200);
    assert.equal(stored().snooze?.until ?? 0, 0, "8 days normalises to 0");
    const errors = () => c.msgs.filter((m) => m.t === "error");
    await put("quietHours", { on: true, from: 0, to: 17 * 60, tz: "UTC" }, c);
    await waitUntil("a refusal", () => errors().length > 0, 5000);
    assert.equal(errors().at(-1)!.code, "bad_request");
    assert.equal(errors().at(-1)!.ref, "settings:quietHours");
    await sleep(1500);
    assert.notEqual(stored().quietHours?.on, true, "the refused window was not stored");
  } finally { c.close(); }
});

// ---- g: the timer -------------------------------------------------------------------------------------------------------------------------

test("snooze (g): a snooze of 3 s shows the chip and removes it by itself; a finish afterwards alerts", async () => {
  const { page } = await open();
  await put("snooze", { until: Date.now() + 3500 });
  await waitUntil("the chip appears", async () => SNOOZED.test(await chipText(page)), 5000);
  await waitUntil("the chip disappears by itself", async () => (await chip(page).count()) === 0, 10_000);
  const lead = newLead("sn-g");
  const before = finishedSent();
  await sleep(500);
  await finishCycle(lead);
  await waitUntil("a finished alert after the snooze", () => finishedSent() > before, 15_000);
});

// ---- h: no leaks ---------------------------------------------------------------------------------------------------------------------------

test("snooze (h): the journal and the frames never contain the endpoint or a key", async () => {
  const log = h.serverLog();
  const frames = JSON.stringify(ctl.msgs);
  for (const secret of [ENDPOINT, "e2e-snooze-device-secret", ZERO_POINT, AUTH]) {
    assert.equal(log.includes(secret), false, "the journal holds no endpoint or key");
    assert.equal(frames.includes(secret), false, "no frame holds the endpoint or a key");
  }
  assert.ok(audit("push_sent").length > 0, "the journal did have push lines to scan");
});

// ---- e: logout-all (LAST) ------------------------------------------------------------------------------------------------------------------

test("snooze (e): log out all browsers clears the snooze and keeps the quiet hours", async () => {
  const away = { on: true, from: ((new Date().getUTCHours() * 60 + 12 * 60) % 1440), to: ((new Date().getUTCHours() * 60 + 14 * 60) % 1440), tz: "UTC" }; // 2 h, about 12 h from now
  await put("quietHours", away);
  await put("snooze", { until: Date.now() + H });
  const { page } = await open();
  await waitUntil("the snooze chip", async () => SNOOZED.test(await chipText(page)), 10_000);
  // [lc67] the logout buttons live in the sidebar's account menu now
  await page.getByTestId("side-account").click();
  await page.getByTestId("side-logout-all").click();
  await page.getByLabel("Token").waitFor({ timeout: 15_000 });
  h.invalidateState();
  await login(h, page);
  await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
  assert.equal(await chip(page).count(), 0, "the chip is gone after logging in again");
  await waitUntil("settings.json to hold snooze.until 0 and the quiet hours", () => stored().snooze?.until === 0 && stored().quietHours?.on === true, 4000);
});
