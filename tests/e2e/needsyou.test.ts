// E2E for lc47: the server-side "needs you" list with ages, and the push-tap reply marker (`#/s/S/t/T?reply=P`).
// Spec docs/superpowers/specs/2026-12-14-needs-you-and-push-reply-design.md. Real app, real chromium, THROWAWAY herdr sessions only.
//
// Agent fixtures: a new tab (--no-focus, so herdr reports `working -> idle` as `done`, spike facts) with a `sleep` pane marked via
// `herdr pane report-agent`. Every case uses its OWN throwaway session (h.newSession) so rows of earlier cases never mix into an order assertion.
// The file runs in unit mode: the last case restarts the app (all hub memory, so every `since`, is gone) while the herdr session keeps its `done` pane.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, rawClient, sleep, startHarness, tabUrl, waitTabKnown, waitUntil, type Harness, type Throwaway } from "./harness.ts";

let h: Harness;
before(async () => { h = await startHarness({ unit: true }); });
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- fixtures -----------------------------------------------------------------------------------------------------------------

type Final = "done" | "blocked" | "working";
interface Fx { pane: string; tab: string }

/** What the app's hub says about the panes of `t` (a raw client follows the same tree), waiting until `pane` has `status`. */
async function waitStatus(t: Throwaway, pane: string, status: string): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: t.name });
    await waitUntil(`the tree to show ${pane} as ${status}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string }> } } | undefined;
      return m?.tree?.panes?.[pane]?.status === status;
    }, 20_000);
  } finally { c.close(); }
}

const report = (t: Throwaway, pane: string, state: "working" | "idle" | "blocked"): string =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-needs", "--agent", "pi", "--state", state);

/** The pane ends in `final`: `done` = working then idle while the pane is not focused. The hub has seen every step when this returns (its `since` is stamped on the transition it saw). */
async function drive(t: Throwaway, pane: string, final: Final): Promise<void> {
  if (final === "blocked") { report(t, pane, "blocked"); await waitStatus(t, pane, "blocked"); return; }
  report(t, pane, "working");
  await waitStatus(t, pane, "working");
  if (final === "done") { report(t, pane, "idle"); await waitStatus(t, pane, "done"); }
}

/** A new, unfocused tab with one agent pane in `final`. */
async function agentTab(t: Throwaway, label: string, final: Final): Promise<Fx> {
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.run("sleep 3600", fx.pane);
  await waitTabKnown(h, t.name, fx.tab);
  await drive(t, fx.pane, final);
  return fx;
}

/** A second agent pane in the SAME tab as `fx`. */
async function siblingPane(t: Throwaway, fx: Fx, final: Final): Promise<Fx> {
  const created = JSON.parse(t.herdr("pane", "split", fx.pane, "--direction", "right", "--no-focus")) as { result: { pane: { pane_id: string } } };
  const out = { pane: created.result.pane.pane_id, tab: fx.tab };
  t.run("sleep 3600", out.pane);
  await drive(t, out.pane, final);
  return out;
}

async function open(size = { width: 1400, height: 900 }) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  return p;
}

const PHONE = { width: 390, height: 800 };
const rows = (page: Page) => page.locator('[data-testid="agent-row"]');
const rowOrder = (page: Page): Promise<string[]> => rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-pane") ?? ""));
const ageOf = async (page: Page, pane: string): Promise<string | undefined> => {
  const l = page.locator(`[data-testid="agent-row"][data-pane="${pane}"] .row-age`);
  return (await l.count()) === 0 ? undefined : (await l.first().innerText()).trim();
};
const waitRows = (page: Page, n: number) => waitUntil(`${n} agent rows`, async () => (await rows(page).count()) === n, 20_000);
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const hashOf = (page: Page): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash));
const markerUrl = (t: Throwaway, tab: string, pane: string): string => `${tabUrl(h, t, tab)}?reply=${encodeURIComponent(pane)}`;
const zoomHash = (t: Throwaway, tab: string, pane: string): string => `#/s/${t.name}/t/${tab}/p/${pane}`;
/** Nothing may open "later": a short real wait (the marker is consumed in well under a second once its tree is there). */
const settle = () => sleep(1500);

// ---- 1: a done pane the second browser never saw turning done -------------------------------------------------------------------

test("needs-you (1): a pane that turned done is ranked first with an age, and a second browser that never saw it turn done shows the same", async () => {
  const t = await h.newSession();
  const work = await agentTab(t, "ny1-work", "working"); // tree order: first
  const a = await open();
  await a.page.clock.install(); // the page's 30 s ticker is ours (finding F1 in the report: between ticks the order of two fresh done panes is by pane id)
  await a.page.goto(tabUrl(h, t, t.tab));
  await waitRows(a.page, 1);
  const d1 = await agentTab(t, "ny1-done1", "done"); // turns done while page A is open
  await waitRows(a.page, 2);
  await sleep(1100); // distinct server times
  const d2 = await agentTab(t, "ny1-done2", "done"); // the newest finish
  await waitRows(a.page, 3);
  await waitUntil("page A to rank the done panes before the working one", async () => (await rowOrder(a.page)).slice(0, 2).sort().join() === [d1.pane, d2.pane].sort().join(), 15_000);
  assert.equal(await ageOf(a.page, d1.pane), "now", "the age of a pane that just finished");
  assert.equal(await ageOf(a.page, d2.pane), "now");
  await a.page.clock.fastForward(31_000); // one ticker period: the page's `now` catches up with the panes that finished after its last tick
  await waitUntil("page A to list the newest finish first", async () => (await rowOrder(a.page)).join() === [d2.pane, d1.pane, work.pane].join(), 15_000);

  const b = await open(); // opened afterwards: it never saw a transition
  await b.page.goto(tabUrl(h, t, t.tab));
  await waitRows(b.page, 3);
  assert.deepEqual(await rowOrder(b.page), [d2.pane, d1.pane, work.pane], "the second browser lists the same order");
  assert.equal(await ageOf(b.page, d1.pane), "now", "the second browser shows the age of a pane it never saw finish");
  assert.equal(await ageOf(b.page, d2.pane), "now");
});

// Finding F1 (report lc47-e1): the Shell's `now` ticks every 30 s and an age is clamped at 0, so two panes that finished after the last tick both have age 0 and the
// tie falls back to pane id: the OLDER finish can sit above the newer one for up to 30 s. A todo until the app sorts by `since`; it must pass without the fake clock.
test("needs-you (1b): newest finished first, right away (no waiting for the 30 s tick)", async () => {
  const t = await h.newSession();
  const a = await open();
  await a.page.goto(tabUrl(h, t, t.tab));
  await a.page.getByTestId("session-row").first().waitFor();
  const d1 = await agentTab(t, "ny1b-done1", "done");
  await sleep(1100);
  const d2 = await agentTab(t, "ny1b-done2", "done");
  await waitRows(a.page, 2);
  await sleep(1500);
  assert.deepEqual(await rowOrder(a.page), [d2.pane, d1.pane]);
});

// ---- 2: blocked ---------------------------------------------------------------------------------------------------------------

test("needs-you (2): a blocked pane shows an age and is ranked above a done one that is earlier in the tree", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny2-done", "done");
  const blocked = await agentTab(t, "ny2-blocked", "blocked"); // tree order: after the done pane
  const { page } = await open();
  await page.goto(tabUrl(h, t, t.tab));
  await waitRows(page, 2);
  assert.deepEqual(await rowOrder(page), [blocked.pane, d.pane], "blocked first");
  assert.equal(await ageOf(page, blocked.pane), "now");
  assert.equal(await ageOf(page, d.pane), "now");
  await page.locator(`[data-testid="session-row"][data-session="${t.name}"] .badge-wait`).waitFor(); // the blocked badge of the session row
});

// ---- 4: the marker ------------------------------------------------------------------------------------------------------------

test("needs-you (4): ?reply=<pane> of a done pane: cold start opens ITS Reply box once, the hash becomes the zoom route, Esc and a reload do not reopen it", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny4-done", "done");
  const other = await agentTab(t, "ny4-other", "done"); // a second agent pane: the box must be for the marked one only
  const { page } = await open();
  await page.goto(markerUrl(t, d.tab, d.pane)); // a cold start
  await dialog(page).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.locator(`[data-pane="${d.pane}"] [data-testid="reply-dialog"]`).count(), 1, "the box is inside the marked pane");
  assert.equal(await page.locator(`[data-pane="${other.pane}"] [data-testid="reply-dialog"]`).count(), 0, "and not inside the other one");
  assert.equal(await hashOf(page), zoomHash(t, d.tab, d.pane), "the address bar holds the zoom route and no ?reply");
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "detached" });
  await settle();
  assert.equal(await dialog(page).count(), 0, "it does not reopen after Esc");
  await page.reload();
  await page.locator(`.main [data-pane="${d.pane}"]`).first().waitFor({ timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0, "it does not reopen after a reload");
  assert.equal(await hashOf(page), zoomHash(t, d.tab, d.pane));
});

test("needs-you (4b): a marker in a RUNNING page (location.hash, like the hw-open message) opens the box of that pane", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny4b-done", "done");
  const { page } = await open();
  await page.goto(tabUrl(h, t, t.tab)); // the page sits on the shell tab and has seen the app
  await waitRows(page, 1);
  assert.equal(await dialog(page).count(), 0);
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(d.tab)}?reply=${encodeURIComponent(d.pane)}`);
  await dialog(page).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.locator(`[data-pane="${d.pane}"] [data-testid="reply-dialog"]`).count(), 1);
  assert.equal(await hashOf(page), zoomHash(t, d.tab, d.pane));
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "detached" });
  await settle();
  assert.equal(await dialog(page).count(), 0, "one shot");
});

// ---- 5: blocked, bad ids, plain shell ---------------------------------------------------------------------------------------

test("needs-you (5): a BLOCKED pane is only zoomed (no box); an unknown pane and a plain shell open nothing and the marker is stripped", async () => {
  const t = await h.newSession();
  const blocked = await agentTab(t, "ny5-blocked", "blocked");
  const { page } = await open();
  await page.goto(markerUrl(t, blocked.tab, blocked.pane));
  await page.locator(`.main [data-pane="${blocked.pane}"]`).first().waitFor({ timeout: 20_000 });
  await waitUntil("the zoom route", async () => (await hashOf(page)) === zoomHash(t, blocked.tab, blocked.pane), 10_000);
  await settle();
  assert.equal(await dialog(page).count(), 0, "a blocked pane gets no Reply box");

  // a well-formed id of a pane that does not exist: nothing opens, the marker is stripped, nothing is zoomed
  await page.goto(markerUrl(t, blocked.tab, "w9:p99"));
  await rows(page).first().waitFor({ timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0);
  assert.ok(!(await hashOf(page)).includes("reply"), `the marker is stripped: ${await hashOf(page)}`);
  assert.ok(!(await hashOf(page)).includes("/p/"), "nothing was zoomed");

  // a plain shell pane (no agent): no Reply box exists for it
  await page.goto(markerUrl(t, t.tab, t.pane));
  await rows(page).first().waitFor({ timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0, "no box for a shell pane");
  assert.ok(!(await hashOf(page)).includes("reply"), `the marker is stripped: ${await hashOf(page)}`);
  assert.ok(!(await hashOf(page)).includes("/p/"), "a shell pane is not zoomed by a marker");
});

test("needs-you (5b): a malformed pane id (?reply=nope) opens nothing and zooms nothing", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny5b-done", "done");
  const { page } = await open();
  await page.goto(markerUrl(t, d.tab, "nope"));
  await rows(page).first().waitFor({ timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0, "a malformed marker opens nothing");
  assert.ok(!(await hashOf(page)).includes("/p/"), "and zooms nothing");
  assert.ok(!(await hashOf(page)).includes("?"), "any query is stripped from the address bar, a malformed marker too");
});

// ---- 6: phone -----------------------------------------------------------------------------------------------------------------

test("needs-you (6): on a phone, after a chip tap to another pane, a marker for the pane the route names opens THAT pane's Reply box", async () => {
  const t = await h.newSession();
  const a = await agentTab(t, "ny6", "done");
  const b = await siblingPane(t, a, "done");
  const { page } = await open(PHONE);
  await page.goto(`${tabUrl(h, t, a.tab, a.pane)}`); // the route names pane A
  await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).waitFor({ timeout: 20_000 });
  await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).click(); // the pin moves to B, the route still names A
  await waitUntil("the chip of B to be the active one", async () => (await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).getAttribute("aria-pressed")) === "true", 10_000);
  assert.equal(await page.locator(`.main [data-pane="${b.pane}"]`).count() > 0, true, "B is the pane shown");
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(a.tab)}?reply=${encodeURIComponent(a.pane)}`);
  await dialog(page).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.locator(`[data-pane="${a.pane}"] [data-testid="reply-dialog"]`).count(), 1, "the box is in pane A, the marked one");
  assert.equal(await page.locator(`[data-pane="${b.pane}"] [data-testid="reply-dialog"]`).count(), 0);
  assert.equal(await dialog(page).count(), 1, "exactly one box");
  assert.equal(await hashOf(page), zoomHash(t, a.tab, a.pane));
});

// ---- 7: expiry / never available -------------------------------------------------------------------------------------------------

test("needs-you (7): a marker for a session that does not exist leaves nothing open, even 25 s later (fake clock)", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny7", "done");
  const { page } = await open();
  await page.clock.install(); // the page's Date and timers are ours: the 20 s expiry can be crossed without waiting
  const ghost = `${h.url}/#/s/webui-test-no-such-session/t/w1:t1?reply=${encodeURIComponent(d.pane)}`;
  await page.goto(ghost);
  await sleep(1500);
  await page.clock.fastForward(25_000);
  await sleep(1500);
  assert.equal(await dialog(page).count(), 0, "nothing opened");
  // the page is still alive and a real marker afterwards works (the expired one did not jam the slot)
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(d.tab)}?reply=${encodeURIComponent(d.pane)}`);
  await dialog(page).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.locator(`[data-pane="${d.pane}"] [data-testid="reply-dialog"]`).count(), 1);
});

// ---- 3 (last: it restarts the app): a pane that was already done before the service started -----------------------------------------

test("needs-you (3): after a service restart a pane that was already done has no age and is not ranked as recent; one that finishes afterwards is", async () => {
  const t = await h.newSession();
  const old = await agentTab(t, "ny3-old", "done"); // tree order: first
  {
    const { page } = await open(); // positive control: before the restart the same pane has an age
    await page.goto(tabUrl(h, t, t.tab));
    await waitRows(page, 1);
    await waitUntil("the age before the restart", async () => (await ageOf(page, old.pane)) === "now", 10_000);
  }
  await h.restartApp(); // the hub's memory is gone; the herdr session (and its done pane) is not
  const { page } = await open();
  await page.goto(tabUrl(h, t, t.tab));
  await waitRows(page, 1);
  await sleep(1500);
  assert.equal(await ageOf(page, old.pane), undefined, "no age for a pane whose transition the service never saw");
  const fresh = await agentTab(t, "ny3-fresh", "done"); // finishes after the start: tree order is old, fresh
  await waitRows(page, 2);
  await waitUntil("the age of the fresh pane", async () => (await ageOf(page, fresh.pane)) === "now", 15_000);
  assert.deepEqual(await rowOrder(page), [fresh.pane, old.pane], "only the pane that finished after the start is ranked as recent");
  assert.equal(await ageOf(page, old.pane), undefined, "still no age for the old one");
});
