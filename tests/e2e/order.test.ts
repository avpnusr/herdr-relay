// E2E for the session order.
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*). The app lists ALL sessions of the host, the owner's included, so:
//   * only rows whose data-session starts with PREFIX are read or moved; a real session's row, menu or stop button is never clicked (the order buttons of
//     a throwaway row move only the harness app's own draft: the only thing written is the harness app's settings.json),
//   * pages open with h.openWorkspace(page, <throwaway>), never `#/`,
//   * every test puts the order back to automatic in `finally` (raw client, `settings.order []`).
// Budget: one LOGIN (the harness cookie) may send 2 orders per second and 30 per minute; pace() books every order this file sends (test e breaks the spacing on purpose).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import {
  guardStreams, openPage, PREFIX, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness, type RawClient, type Throwaway,
} from "./harness.ts";

let h: Harness;
let A: Throwaway;
let B: Throwaway;
before(async () => {
  h = await startHarness();
  A = await h.newSession();
  B = await h.newSession();
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

// ---- pacing and the stored order ---------------------------------------------------------------------------------------------

const stamps: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 61_000) stamps.shift();
    if (stamps.length < 26 && now - (stamps.at(-1) ?? 0) >= 900) break;
    await sleep(200);
  }
  stamps.push(Date.now());
}

const storedOrder = (): string[] => {
  const file = join(h.configDir, "settings.json");
  if (!existsSync(file)) return [];
  try { return (JSON.parse(readFileSync(file, "utf8")) as { sessionOrder?: string[] }).sessionOrder ?? []; } catch { return ["<corrupt>"]; }
};
const stored = (): string => storedOrder().join("\n");

async function raw(): Promise<RawClient> {
  const c = await rawClient(h);
  raws.push(c);
  return c;
}
/** Back to the automatic order (what every test leaves behind). */
async function resetOrder(): Promise<void> {
  if (storedOrder().length === 0) return;
  const c = await rawClient(h);
  try {
    await pace();
    c.send({ t: "settings.order", order: [] });
    await waitUntil("the stored order to be empty", () => storedOrder().length === 0, 10_000);
  } finally { c.close(); }
}

// ---- the page ----------------------------------------------------------------------------------------------------------------

async function open(opts: { phone?: boolean } = {}) {
  let context: BrowserContext;
  let page: Page;
  if (opts.phone) {
    context = await h.browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    await guardStreams(context); // never open a stream to one of the owner's sessions
    page = await context.newPage();
  } else {
    ({ context, page } = await openPage(h, true, { width: 1100, height: 800 }));
  }
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  const log = trackWs(page);
  return { page, log };
}

const edit = (page: Page) => page.getByTestId("order-edit");
const done = (page: Page) => page.getByTestId("order-done");
/** The run's throwaway rows, in the order the sidebar shows them (a real session's row is never read for anything else). */
const rowNames = (page: Page): Promise<string[]> =>
  page.evaluate((prefix) => [...document.querySelectorAll<HTMLElement>('[data-testid="session-row"]')].map((r) => r.dataset.session ?? "").filter((n) => n.startsWith(prefix)), PREFIX);
const waitRows = (page: Page, want: string[], what: string, timeout = 15_000) =>
  waitUntil(what, async () => JSON.stringify((await rowNames(page)).filter((n) => want.includes(n))) === JSON.stringify(want), timeout);
const btn = (page: Page, which: "up" | "down", name: string) => page.locator(`[data-testid="order-${which}"][data-session="${name}"]`);

/** The two extra throwaways in the order the sidebar shows them now: [upper, lower]. */
async function pair(page: Page): Promise<[string, string]> {
  await waitUntil("both extra throwaways to be listed", async () => (await rowNames(page)).filter((n) => n === A.name || n === B.name).length === 2, 15_000);
  const rows = (await rowNames(page)).filter((n) => n === A.name || n === B.name);
  assert.equal(rows.length, 2, "both extra throwaways are listed");
  return [rows[0], rows[1]];
}
/** Moves `name` up (with its own ▲ button only) until it stands above `above`. */
async function moveAbove(page: Page, name: string, above: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const names = await rowNames(page);
    if (names.indexOf(name) < names.indexOf(above)) return;
    const up = btn(page, "up", name);
    assert.equal(await up.isDisabled(), false, `${name} cannot move up any further`);
    await up.click();
    await page.waitForTimeout(80);
  }
  assert.fail(`${name} never got above ${above}`);
}
const mark = (t: Throwaway, state: "blocked" | "idle"): string => t.herdr("pane", "report-agent", t.pane, "--source", "e2e-order", "--agent", "pi", "--state", state);
const release = (t: Throwaway): void => { try { t.herdr("pane", "release-agent", t.pane, "--source", "e2e-order", "--agent", "pi"); } catch { /* gone */ } };

// ---- a: edit mode and the move ------------------------------------------------------------------------------------------------

test("order (a): Edit order shows plain rows with move buttons; moving B above A and Done stores the order", async () => {
  try {
    const { page } = await open();
    await h.openWorkspace(page, A);
    await h.openWorkspace(page, B);
    const [upper, lower] = await pair(page);
    await edit(page).click();
    await done(page).waitFor({ state: "visible" });
    // edit mode: no links, no menus, big enough buttons
    assert.equal(await page.locator('a[data-testid="session-row"]').count(), 0, "no session row is a link while editing");
    assert.equal(await page.getByTestId("session-menu").count(), 0, "no session menu while editing");
    for (const name of [upper, lower]) {
      for (const which of ["up", "down"] as const) {
        const box = await btn(page, which, name).boundingBox();
        assert.ok(box && box.width >= 28 && box.height >= 28, `${which} of ${name} is a real target (${box?.width}x${box?.height}; 44 px on touch is test g)`);
      }
    }
    await pace();
    await moveAbove(page, lower, upper);
    await waitRows(page, [lower, upper], "the draft to show the moved pair");
    await done(page).click();
    await edit(page).waitFor({ state: "visible" });
    await waitRows(page, [lower, upper], "the rows to read lower, upper after Done");
    await waitUntil("settings.json to hold the order", () => storedOrder().includes(upper) && storedOrder().includes(lower), 3000);
    const o = storedOrder();
    assert.ok(o.indexOf(lower) < o.indexOf(upper), "the stored order has the moved one first");
  } finally { await resetOrder(); }
});

// ---- b: reload and the floating blocked session ---------------------------------------------------------------------------------

test("order (b): the order survives a reload and a blocked session does not float above it", async () => {
  try {
    const { page } = await open();
    await h.openWorkspace(page, A);
    await h.openWorkspace(page, B);
    const [upper, lower] = await pair(page);
    await edit(page).click();
    await pace();
    await moveAbove(page, lower, upper);
    await done(page).click();
    await waitUntil("the stored order", () => stored() !== "", 3000);
    await page.reload();
    await h.openWorkspace(page, A);
    await h.openWorkspace(page, B);
    await waitRows(page, [lower, upper], "lower before upper after a reload");
    // the upper one gets a blocked agent: without an order it would float, with one it stays
    const blockedT = upper === A.name ? A : B;
    mark(blockedT, "blocked");
    try {
      await waitUntil("the blocked badge on the row", () => page.locator(`[data-testid="session-row"][data-session="${upper}"] .badge-wait`).count().then((n) => n > 0), 20_000);
      await sleep(1500);
      assert.deepEqual((await rowNames(page)).filter((n) => n === upper || n === lower), [lower, upper], "the blocked session did not lift itself");
      assert.equal(await page.locator(`[data-testid="session-row"][data-session="${upper}"] .badge-wait`).count(), 1, "the badge is still there");
    } finally { release(blockedT); }
  } finally { await resetOrder(); }
});

// ---- c: several pages of one login -----------------------------------------------------------------------------------------------

test("order (c): a second page follows live, a page in edit mode keeps its draft until its own Done", async () => {
  try {
    const p1 = await open();
    const p2 = await open();
    const p3 = await open();
    for (const p of [p1, p2, p3]) { await h.openWorkspace(p.page, A); await h.openWorkspace(p.page, B); }
    const [upper, lower] = await pair(p1.page);
    await edit(p3.page).click(); // page 3 is editing and never touches anything
    await done(p3.page).waitFor({ state: "visible" });
    const draftBefore = (await rowNames(p3.page)).filter((n) => n === upper || n === lower);
    assert.deepEqual(draftBefore, [upper, lower]);

    await edit(p1.page).click();
    await pace();
    await moveAbove(p1.page, lower, upper);
    await done(p1.page).click();
    await waitRows(p2.page, [lower, upper], "the second page to follow live");
    await sleep(500);
    assert.deepEqual((await rowNames(p3.page)).filter((n) => n === upper || n === lower), draftBefore, "the editing page kept its draft");

    await done(p3.page).click();
    await waitRows(p3.page, [lower, upper], "page 3 to show the server order after its own Done");
    assert.ok(storedOrder().indexOf(lower) < storedOrder().indexOf(upper));
  } finally { await resetOrder(); }
});

// ---- d: reset ------------------------------------------------------------------------------------------------------------------

test("order (d): Reset to automatic stores an empty order and the rows return to the automatic order", async () => {
  const blockedT = A;
  try {
    const { page } = await open();
    await h.openWorkspace(page, A);
    await h.openWorkspace(page, B);
    const [upper, lower] = await pair(page);
    await edit(page).click();
    await pace();
    await moveAbove(page, lower, upper);
    await done(page).click();
    await waitUntil("the stored order", () => stored() !== "", 3000);
    // A blocked: in the automatic order it floats above B, whatever the order was
    mark(blockedT, "blocked");
    await waitUntil("the blocked badge", () => page.locator(`[data-testid="session-row"][data-session="${A.name}"] .badge-wait`).count().then((n) => n > 0), 20_000);
    await edit(page).click();
    await pace();
    await page.getByTestId("order-reset").click();
    await waitUntil("the stored order to be empty", () => storedOrder().length === 0, 5000);
    assert.ok(existsSync(join(h.configDir, "settings.json")), "settings.json exists");
    assert.deepEqual(JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")).sessionOrder, [], "the file holds sessionOrder: []");
    await done(page).click();
    await waitRows(page, [A.name, B.name], "the blocked session A above B again (automatic order)");
  } finally { release(blockedT); await resetOrder(); }
});

// ---- e: a hostile or fast client -------------------------------------------------------------------------------------------------

test("order (e): duplicates, 201 names and an extra key are bad_request; a third order inside one second is limit; the stored order stays", async () => {
  try {
    const c = await raw();
    await pace();
    c.send({ t: "settings.order", order: [B.name, A.name] });
    await waitUntil("the order to be stored", () => storedOrder().join(",") === [B.name, A.name].join(","), 5000);
    const good = stored();
    const errors = () => c.msgs.filter((m) => m.t === "error");
    for (const bad of [
      { t: "settings.order", order: [A.name, A.name] },
      { t: "settings.order", order: Array.from({ length: 201 }, (_, i) => `e2e-name-${i}`) },
      { t: "settings.order", order: [A.name], extra: 1 },
    ]) {
      const n = errors().length;
      c.send(bad);
      await waitUntil("a refusal", () => errors().length > n, 5000);
      const e = errors().at(-1)!;
      assert.equal(e.code, "bad_request");
      assert.equal(e.ref, "settings:order");
    }
    await sleep(500);
    assert.equal(stored(), good, "the stored order did not change");

    // three valid orders inside one second: 2 per second per login
    await sleep(1200);
    c.msgs.length = 0;
    const o1 = [A.name, B.name], o2 = [B.name, A.name];
    c.send({ t: "settings.order", order: o1 });
    c.send({ t: "settings.order", order: o2 });
    c.send({ t: "settings.order", order: o1 });
    stamps.push(Date.now(), Date.now());
    await waitUntil("the limit", () => errors().some((m) => m.code === "limit" && m.ref === "settings:order"), 5000);
    assert.equal(errors().filter((m) => m.code === "limit").length, 1, "exactly the third was refused");
    // the store writes at most once a second: the file may lag the memory, so poll (the refused third must never show up)
    await waitUntil("the second order to reach the file", () => stored() === o2.join("\n"), 4000);
    await sleep(1500);
    assert.equal(stored(), o2.join("\n"), "the second order stands, the third (refused) did not apply");
  } finally { await resetOrder(); }
});

// ---- f: the audit ------------------------------------------------------------------------------------------------------------------

test("order (f): the audit has settings_change {key, count} and never a session name", async () => {
  try {
    const c = await raw();
    await pace();
    c.send({ t: "settings.order", order: [B.name, A.name] });
    await waitUntil("the order stored", () => storedOrder().length === 2, 5000);
    await waitUntil("a settings_change line", () => h.serverLog().split("\n").some((l) => l.includes("settings_change") && l.includes("sessionOrder")), 5000);
    const lines = h.serverLog().split("\n").filter((l) => l.includes("settings_change") && l.includes("sessionOrder"));
    for (const l of lines) {
      const o = JSON.parse(l) as Record<string, unknown>;
      assert.equal(o.key, "sessionOrder");
      assert.equal(typeof o.count, "number");
    }
    assert.ok(lines.some((l) => (JSON.parse(l) as { count: number }).count === 2));
    const names = Object.keys(h.sessionList());
    for (const l of lines) for (const n of names) assert.equal(l.includes(n), false, `a settings_change line contains a session name (${n === A.name ? "A" : n === B.name ? "B" : "a real session"})`);
    assert.equal(lines.some((l) => l.includes(PREFIX)), false, "no throwaway prefix in the lines");
  } finally { await resetOrder(); }
});

// ---- g: a phone -----------------------------------------------------------------------------------------------------------------

test("order (g): on a 390 px touch phone the entry is in More > Sessions, the buttons are 44 px and the focus follows the moved row", async () => {
  try {
    const { page } = await open({ phone: true });
    await page.goto(`${h.url}/#/s/${encodeURIComponent(A.name)}`);
    await page.getByTestId("drawer-toggle").waitFor({ timeout: 20_000 });
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId("more-sessions").click(); // the phone: the session list is in the More sheet [lc85]
    await edit(page).waitFor({ state: "visible" });
    await edit(page).click();
    await done(page).waitFor({ state: "visible" });
    const [upper] = await pair(page);
    for (const which of ["up", "down"] as const) {
      const box = await btn(page, which, upper).boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `${which} button is at least 44 px (${box?.width}x${box?.height})`);
    }
    await pace();
    const which = (await btn(page, "up", upper).isDisabled()) ? "down" : "up";
    await btn(page, which, upper).click();
    await waitUntil("the focus to sit on a move button of the moved row", () => page.evaluate((name) => {
      const a = document.activeElement as HTMLElement | null;
      return a?.dataset.testid?.startsWith("order-") === true && a.dataset.session === name;
    }, upper), 5000);
    await done(page).click();
  } finally { await resetOrder(); }
});
