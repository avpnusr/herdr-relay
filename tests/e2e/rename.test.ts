// E2E for the tab rename (spike docs/spike-tab-rename-trace.md).
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*). Team scripts of the owner find tabs by label, so ONLY tabs this file creates in the
// throwaway session are ever renamed (every raw message names h.session.name explicitly) and each test closes its tabs in `finally`.
// Spike decisions used: herdr stores any label unchanged (our normaliser is the only gate), tab ids are not reused (RENAME_NEEDS_FROM = false: no `from` key anywhere),
// the label is read back with `herdr --session <throwaway> tab list --workspace <ws>` (field `label`).
// Budget: one LOGIN (the harness cookie) may rename 10 times a minute and once a second; pace() books every rename that reaches that limiter (test h breaks the spacing on purpose).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import {
  guardStreams, noFill, openPage, rawClient, sleep, startHarness, tabUrl, trackWs, waitMode, waitTabKnown, waitUntil, takeControl,
  type Harness, type RawClient, type WsLog,
} from "./harness.ts";

let h: Harness;
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
const tabsToClose: string[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
  while (tabsToClose.length) { try { h.session.herdr("tab", "close", tabsToClose.pop()!); } catch { /* already gone */ } }
});

// ---- pacing -------------------------------------------------------------------------------------------------------------------

const stamps: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 61_000) stamps.shift();
    if (stamps.length < 8 && now - (stamps.at(-1) ?? 0) >= 1300) break;
    await sleep(250);
  }
  stamps.push(Date.now());
}

// ---- fixtures ---------------------------------------------------------------------------------------------------------------

interface Tab { id: string; pane: string }
/** A new tab (one shell pane) in the throwaway's workspace, known to the app's hub when this returns. Closed after the test. */
async function newTab(label: string): Promise<Tab> {
  const t = h.session;
  const r = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const tab = { id: r.result.tab.tab_id, pane: r.result.root_pane.pane_id };
  tabsToClose.push(tab.id);
  await waitTabKnown(h, t.name, tab.id);
  return tab;
}
/** herdr's own view of the labels (the D6 command): tab id -> label. */
function labels(): Record<string, string> {
  const r = JSON.parse(h.session.herdr("tab", "list", "--workspace", h.session.workspace)) as { result: { tabs: { tab_id: string; label: string }[] } };
  return Object.fromEntries(r.result.tabs.map((x) => [x.tab_id, x.label]));
}
async function instance(): Promise<string> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: h.session.name });
    let inst = "";
    await waitUntil("the app's tree of the throwaway", () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string } } | undefined;
      inst = m?.tree?.instance ?? "";
      return inst !== "";
    }, 20_000);
    return inst;
  } finally { c.close(); }
}
async function raw(): Promise<RawClient> { const c = await rawClient(h); raws.push(c); return c; }
const ref = (tab: string): string => `tab:${h.session.name}/${tab}`;
const rawRename = (c: RawClient, tab: string, inst: string, label: string): void =>
  c.send({ t: "tab.rename", session: h.session.name, tab, instance: inst, label });
const errorFor = (c: RawClient, tab: string): Record<string, unknown> | undefined => c.msgs.find((m) => m.t === "error" && m.ref === ref(tab));

async function open(url: string, opts: { phone?: boolean } = {}) {
  let context: BrowserContext;
  let page: Page;
  if (opts.phone) {
    context = await h.browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    await guardStreams(context);
    page = await context.newPage();
  } else {
    ({ context, page } = await openPage(h, true, { width: 1100, height: 800 }));
  }
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  const log = trackWs(page);
  const consoleText: string[] = [];
  page.on("console", (m) => consoleText.push(m.text()));
  await page.goto(url);
  await page.locator('[data-testid="tab"].active').waitFor({ timeout: 20_000 });
  return { page, log, consoleText };
}
const routeOf = (tab: Tab, fill = false): string => (fill ? tabUrl(h, h.session, tab.id) : noFill(tabUrl(h, h.session, tab.id)));

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const tabLink = (page: Page, id: string) => page.locator(`a[data-testid="tab"][data-tab="${id}"]`);
const pencil = (page: Page) => page.getByTestId("tab-rename");
const form = (page: Page) => page.getByTestId("tab-rename-form");
const input = (page: Page) => page.getByTestId("tab-rename-input");
const save = (page: Page) => page.getByTestId("tab-rename-save");
const reason = (page: Page) => page.getByTestId("tab-rename-reason");
const inputFocused = (page: Page): Promise<boolean> => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "tab-rename-input");
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });

// ---- a: the pencil ------------------------------------------------------------------------------------------------------------

test("rename (a): the pencil opens a focused field with the name selected; Enter saves, herdr and a second page show it", async () => {
  const tab = await newTab("E2E-REN-A0");
  const { page, log } = await open(routeOf(tab));
  const second = await open(routeOf(tab));
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  assert.equal(await tabLink(page, tab.id).count(), 0, "the field replaces the link");
  assert.equal(await inputFocused(page), true, "the input has the focus");
  const sel = await input(page).evaluate((i: HTMLInputElement) => ({ s: i.selectionStart, e: i.selectionEnd, n: i.value.length, v: i.value }));
  assert.equal(sel.v, "E2E-REN-A0");
  assert.deepEqual([sel.s, sel.e], [0, sel.n], "the whole name is selected");
  await page.keyboard.type("E2E-REN-1");
  await pace();
  await page.keyboard.press("Enter");
  await form(page).waitFor({ state: "detached" });
  await waitUntil("the strip to show the new name", async () => (await tabLink(page, tab.id).innerText()).includes("E2E-REN-1"), 10_000);
  await waitUntil("herdr to show the new name", () => labels()[tab.id] === "E2E-REN-1", 5000);
  await waitUntil("a second page to show it live", async () => (await tabLink(second.page, tab.id).innerText()).includes("E2E-REN-1"), 10_000);
  assert.equal(sent(log, "tab.rename").length, 1, "exactly one tab.rename frame");
});

// ---- b: double click ---------------------------------------------------------------------------------------------------------

test("rename (b): a double click on the ACTIVE tab opens the field, on an inactive tab it only navigates", async () => {
  const x = await newTab("E2E-REN-BX");
  const y = await newTab("E2E-REN-BY");
  const { page, log } = await open(routeOf(x));
  await tabLink(page, y.id).dblclick();
  await waitUntil("the route to move to the other tab", () => page.evaluate((id) => location.hash.includes(`/t/${encodeURIComponent(id)}`), y.id), 10_000);
  await sleep(500);
  assert.equal(await form(page).count(), 0, "a double click on an inactive tab opens no field");
  // now y is the active tab: a double click on it opens the field
  await tabLink(page, y.id).dblclick();
  await form(page).waitFor({ state: "visible" });
  assert.equal(await inputFocused(page), true);
  await page.keyboard.press("Escape");
  await form(page).waitFor({ state: "detached" });
  assert.equal(sent(log, "tab.rename").length, 0);
});

// ---- c: Esc ------------------------------------------------------------------------------------------------------------------

test("rename (c): Esc cancels with no frame and does not close the phone drawer", async () => {
  const tab = await newTab("E2E-REN-C0");
  const { page, log } = await open(routeOf(tab), { phone: true });
  await page.getByTestId("drawer-toggle").click();
  await waitUntil("the drawer to be open", async () => (await page.getByTestId("drawer-toggle").getAttribute("aria-expanded")) === "true", 5000);
  // the scrim covers the strip: open the field by the double-click path with a dispatched event (the same handler), the drawer stays open
  // a synthetic event is delivered once: if the handler was not attached yet (a render still settling after the drawer opened) it is lost, so retry until the field opens
  for (let i = 0; i < 6 && (await form(page).count()) === 0; i++) { await tabLink(page, tab.id).dispatchEvent("dblclick"); await sleep(600); }
  await form(page).waitFor({ state: "visible" });
  await page.keyboard.type("E2E-REN-C-draft");
  await page.keyboard.press("Escape");
  await form(page).waitFor({ state: "detached" });
  assert.equal(await page.getByTestId("drawer-toggle").getAttribute("aria-expanded"), "true", "the drawer's Escape handler did not fire");
  assert.equal(sent(log, "tab.rename").length, 0, "no tab.rename frame");
  assert.equal(labels()[tab.id], "E2E-REN-C0", "nothing changed in herdr");
});

// ---- d: empty and whitespace ------------------------------------------------------------------------------------------------------

test("rename (d): an empty or whitespace name keeps Save disabled; a raw client sending one gets bad_request with the tab ref", async () => {
  const tab = await newTab("E2E-REN-D0");
  const { page, log } = await open(routeOf(tab));
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  await page.keyboard.press("Delete"); // the whole name is selected
  assert.equal(await input(page).inputValue(), "");
  assert.equal(await save(page).isDisabled(), true, "empty: Save is disabled");
  await page.keyboard.type("   ");
  assert.equal(await save(page).isDisabled(), true, "whitespace only: Save is disabled");
  await page.keyboard.type("E2E-REN-D1");
  assert.equal(await save(page).isDisabled(), false, "a real name enables Save again");
  await page.keyboard.press("Escape");
  assert.equal(sent(log, "tab.rename").length, 0);

  const inst = await instance();
  const c = await raw();
  for (const label of ["", "   "]) {
    c.msgs.length = 0;
    rawRename(c, tab.id, inst, label);
    await waitUntil("the refusal", () => errorFor(c, tab.id) !== undefined, 10_000);
    assert.equal(errorFor(c, tab.id)!.code, "bad_request");
  }
  assert.equal(labels()[tab.id], "E2E-REN-D0");
});

// ---- e: duplicates ----------------------------------------------------------------------------------------------------------------

test("rename (e): another tab's name in another case keeps the field open with the reason and the text", async () => {
  const a = await newTab("E2E-REN-EA");
  const b = await newTab("E2E-REN-EB");
  const { page } = await open(routeOf(b));
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  await page.keyboard.type("e2e-ren-ea");
  await pace();
  await page.keyboard.press("Enter");
  await waitUntil("the duplicate reason", async () => /already has that name/.test(await reason(page).innerText().catch(() => "")), 10_000);
  assert.equal(await form(page).count(), 1, "the field stays open");
  assert.equal(await input(page).inputValue(), "e2e-ren-ea", "the text is kept");
  assert.equal(labels()[b.id], "E2E-REN-EB", "herdr did not change");
  assert.equal(labels()[a.id], "E2E-REN-EA");
});

// ---- f: a hostile client --------------------------------------------------------------------------------------------------------

test("rename (f): hidden characters are stripped, 41 code points are bad_request, a wrong instance is not_found; nothing else changes", async () => {
  const tab = await newTab("E2E-REN-F0");
  const other = await newTab("E2E-REN-F1");
  const inst = await instance();
  const c = await raw();
  const before = labels();

  await pace();
  rawRename(c, tab.id, inst, "\u200b\u202e\u{E0041}a\u200b\u202e\u{E0041}b\u200b\u202e\u{E0041}");
  await waitUntil("the rename result", () => c.msgs.some((m) => m.t === "tab.rename.result" && m.tab === tab.id), 10_000);
  await waitUntil("herdr to hold the clean name", () => labels()[tab.id] === "ab", 5000);

  c.msgs.length = 0;
  rawRename(c, tab.id, inst, "x".repeat(41));
  await waitUntil("the too-long refusal", () => errorFor(c, tab.id) !== undefined, 10_000);
  assert.equal(errorFor(c, tab.id)!.code, "bad_request");

  c.msgs.length = 0;
  await pace();
  rawRename(c, tab.id, "no-such-instance", "E2E-REN-F2");
  await waitUntil("the wrong-instance refusal", () => errorFor(c, tab.id) !== undefined, 10_000);
  assert.equal(errorFor(c, tab.id)!.code, "not_found");

  await sleep(500);
  assert.deepEqual(labels(), { ...before, [tab.id]: "ab" }, "only the one clean rename happened");
  assert.equal(labels()[other.id], "E2E-REN-F1");
});

// ---- g: a tree push and a vanishing tab ---------------------------------------------------------------------------------------------

test("rename (g): a status flip leaves the typed text alone; closing the tab closes the field with the notice", async () => {
  const tab = await newTab("E2E-REN-G0");
  await newTab("E2E-REN-G1"); // a neighbour, so the app has somewhere to go when the tab closes
  const { page } = await open(routeOf(tab));
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  await page.keyboard.type("E2E-REN-G-typing");
  // tree pushes: a pane of this tab flips its reported status
  for (const state of ["working", "idle"]) {
    h.session.herdr("pane", "report-agent", tab.pane, "--source", "e2e-rename", "--agent", "pi", "--state", state);
    await sleep(900);
  }
  try {
    assert.equal(await form(page).count(), 1, "the field is still open");
    assert.equal(await input(page).inputValue(), "E2E-REN-G-typing", "the typed text was not overwritten");
  } finally { try { h.session.herdr("pane", "release-agent", tab.pane, "--source", "e2e-rename", "--agent", "pi"); } catch { /* gone */ } }
  // the tab disappears while the field is open
  h.session.herdr("tab", "close", tab.id);
  await form(page).waitFor({ state: "detached", timeout: 15_000 });
  assert.match(await reason(page).innerText(), /The tab changed, not renamed/);
});

// ---- h: the rate limit ----------------------------------------------------------------------------------------------------------------

test("rename (h): two renames inside one second from one login: the second is limit", async () => {
  const tab = await newTab("E2E-REN-H0");
  const inst = await instance();
  const a = await raw(); // two connections of ONE login: the budget belongs to the login
  const b = await raw();
  await pace();
  rawRename(a, tab.id, inst, "E2E-REN-H1");
  rawRename(b, tab.id, inst, "E2E-REN-H2");
  await waitUntil("the first rename answered", () => a.msgs.some((m) => m.t === "tab.rename.result"), 10_000);
  await waitUntil("the second rename refused", () => errorFor(b, tab.id) !== undefined, 10_000);
  assert.equal(errorFor(b, tab.id)!.code, "limit");
  await waitUntil("herdr to hold the first name", () => labels()[tab.id] === "E2E-REN-H1", 5000);
  await sleep(500);
  assert.equal(labels()[tab.id], "E2E-REN-H1", "the second never applied");
});

// ---- i: the terminal never takes the focus -----------------------------------------------------------------------------------------

test("rename (i): the terminal never takes focus while the field is open, also on a controlled pane and after a re-grant", async () => {
  const tab = await newTab("E2E-REN-I0");
  const { page } = await open(routeOf(tab, true)); // fill ON: the single view takes the control lease by itself
  await page.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor({ timeout: 20_000 });
  try { await waitMode(page, "control", 6000); } catch { await takeControl(page); }
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  assert.equal(await inputFocused(page), true, "the input has the focus on a controlled pane");
  await page.keyboard.type("E2E-REN-I-typing");
  // a resize makes the fill re-grant its lease: that path must not steal the focus either
  await page.setViewportSize({ width: 1000, height: 700 });
  await sleep(2500);
  assert.equal(await form(page).count(), 1, "the field is still open");
  assert.equal(await inputFocused(page), true, "the focus is still in the input");
  assert.equal(await input(page).inputValue(), "E2E-REN-I-typing");
  assert.ok(!h.session.read(tab.pane, 30).includes("E2E-REN-I-typing"), "nothing reached the terminal");
  await page.keyboard.press("Escape");
  await form(page).waitFor({ state: "detached" });
});

// ---- j: the audit ------------------------------------------------------------------------------------------------------------------

test("rename (j): tab_rename carries chars and result; the label is in no log, no console line and no non-tree frame", async () => {
  const tab = await newTab("E2E-REN-J0");
  const { page, log, consoleText } = await open(routeOf(tab));
  const MARKER = "E2E-REN-J-secret";
  const before = audit("tab_rename").length;
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  await page.keyboard.type(MARKER);
  await pace();
  await page.keyboard.press("Enter");
  await form(page).waitFor({ state: "detached" });
  await waitUntil("the audit line", () => audit("tab_rename").length > before, 10_000);
  const line = audit("tab_rename").at(-1)!;
  assert.equal(line.chars, MARKER.length);
  assert.equal(line.result, "ok");
  assert.equal(line.session, h.session.name);
  assert.equal(line.tab, tab.id);
  assert.ok(JSON.stringify(log.sent).includes(MARKER), "the request frame carries the label");
  assert.equal(h.serverLog().includes(MARKER), false, "the server log never contains the label");
  // the tree legitimately carries the tab's new name (it IS the tab's label); every other frame must not
  const others = log.received.filter((m) => m.t !== "tree");
  assert.equal(JSON.stringify(others).includes(MARKER), false, "no result, error or other frame contains the label");
  assert.equal(consoleText.join("\n").includes(MARKER), false, "the page console never contains the label");
});

// ---- k: a phone ---------------------------------------------------------------------------------------------------------------------

test("rename (k): on a 390 px touch phone the pencil and the check/cancel buttons are 44 px and the input is at least 16 px", async () => {
  const tab = await newTab("E2E-REN-K0");
  const { page } = await open(routeOf(tab), { phone: true });
  const pb = await pencil(page).boundingBox();
  assert.ok(pb && pb.width >= 44 && pb.height >= 44, `the pencil is at least 44 px (${pb?.width}x${pb?.height})`);
  await pencil(page).click();
  await form(page).waitFor({ state: "visible" });
  for (const id of ["tab-rename-save", "tab-rename-cancel"]) {
    const b = await page.getByTestId(id).boundingBox();
    assert.ok(b && b.width >= 44 && b.height >= 44, `${id} is at least 44 px (${b?.width}x${b?.height})`);
  }
  const font = await input(page).evaluate((i) => parseFloat(getComputedStyle(i).fontSize));
  assert.ok(font >= 16, `the input font-size is ${font}px (iOS zoom below 16)`);
  await page.keyboard.press("Escape");
});
