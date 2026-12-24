// E2E for lc47: the server-side "needs you" list with ages, and the push-tap reply marker (`#/s/S/t/T?reply=P`).
// Spec docs/superpowers/specs/2026-12-14-needs-you-and-push-reply-design.md. Real app, real chromium, THROWAWAY herdr sessions only.
//
// THE MARKER BELONGS TO THE ROOM NOW [lc63 T6]: the room is the home of a session, so a push tap lands in the room (the hero for a finished agent, the drawer for
// a blocked one) and the terminals' Reply box never opens any more.
//
// Agent fixtures: a new tab (--no-focus, so herdr reports `working -> idle` as `done`, spike facts) with a `sleep` pane marked via
// `herdr pane report-agent`. Every case uses its OWN throwaway session (h.newSession) so rows of earlier cases never mix into an order assertion.
// The file runs in unit mode: the last case restarts the app (all hub memory, so every `since`, is gone) while the herdr session keeps its `done` pane.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, rawClient, sleep, startHarness, tabUrl, waitTabKnown, waitUntil, type Harness, type Throwaway } from "./harness.ts";
import { openOverview } from "./drawertabs.ts";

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
// [lc67] the sidebar has no agent rows any more (no `agent-row`, no `row-age`): the state and the age of a pane live on its card in the room.
const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
// the cards only: the roster also holds a "Message" button per card (`room-card-message-<pane>`)
const cards = (page: Page) => page.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])');
/** The state line of a card: "Finished 1 min ago", "Working for 1 min", "Finished" (no age), ... Only the EXPANDED cards have one. */
const stateOf = async (page: Page, pane: string): Promise<string | undefined> => {
  const l = card(page, pane).locator(".r-act-st");
  return (await l.count()) === 0 ? undefined : (await l.first().innerText()).trim();
};
// [lc67 D4] a FINISHED agent is a compact card (name, role, chip, one line): it has no status line any more. Its status line - with the age - lives in the drawer.
// [lc74] the status line lives in the OVERVIEW tab now (r-ov-status).
const drawerStatus = async (page: Page, pane: string): Promise<string> => {
  await card(page, pane).click();
  const d = page.getByTestId("room-drawer");
  await d.waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  const line = (await d.locator(".r-ov-status").first().innerText()).trim();
  // [lc67 FX5] the drawer's key listener is attached once: ONE Escape closes it
  await page.keyboard.press("Escape");
  await d.waitFor({ state: "detached", timeout: 10_000 });
  return line;
};
// the card's age needs the page's 30 s `now` tick (the age is dropped while `now` is older than the server's `since`): give it a tick
const AGE_WAIT = 45_000;
const waitCards = (page: Page, n: number) => waitUntil(`${n} cards`, async () => (await cards(page).count()) === n, 20_000);
// [lc67 D4] the age of a FINISHED pane: the drawer (a compact card has no status line)
const waitDrawerAge = (page: Page, pane: string, re: RegExp) => waitUntil(`the age of ${pane} in the drawer`, async () => re.test(await drawerStatus(page, pane)), AGE_WAIT);
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const hashOf = (page: Page): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash));
const markerUrl = (t: Throwaway, tab: string, pane: string): string => `${tabUrl(h, t, tab)}?reply=${encodeURIComponent(pane)}`;
/** The room of a session is its home [lc63 T6]. */
const roomHash = (t: Throwaway): string => `#/s/${t.name}/room`;
const roomUrl = (t: Throwaway): string => `${h.url}/${roomHash(t)}`;
/** Nothing may open "later": a short real wait (the marker is consumed in well under a second once its tree is there). */
const settle = () => sleep(1500);

// ---- 1: a done pane the second browser never saw turning done -------------------------------------------------------------------

test("needs-you (1): a pane that turned done shows its age on its card, and a second browser that never saw it turn done shows the same age", async () => {
  const t = await h.newSession();
  await agentTab(t, "ny1-work", "working"); // tree order: first
  const a = await open();
  await a.page.goto(roomUrl(t));
  await waitCards(a.page, 1);
  const d1 = await agentTab(t, "ny1-done1", "done"); // turns done while page A is open
  await waitCards(a.page, 2);
  await sleep(1100); // distinct server times
  const d2 = await agentTab(t, "ny1-done2", "done"); // the newest finish
  await waitCards(a.page, 3);
  // [lc67] the ORDER of the needs-you list has no surface any more (the sidebar list is gone): the age of a pane that just finished does.
  await waitDrawerAge(a.page, d1.pane, /^Finished \d+ min ago$/);
  await waitDrawerAge(a.page, d2.pane, /^Finished \d+ min ago$/);
  assert.match(await drawerStatus(a.page, d1.pane), /^Finished \d+ min ago$/, "the age of a pane that just finished");
  assert.match(await drawerStatus(a.page, d2.pane), /^Finished \d+ min ago$/);

  const b = await open(); // opened afterwards: it never saw a transition
  await b.page.goto(roomUrl(t));
  await waitCards(b.page, 3);
  assert.match(await drawerStatus(b.page, d1.pane), /^Finished \d+ min ago$/, "the second browser shows the age of a pane it never saw finish");
  assert.match(await drawerStatus(b.page, d2.pane), /^Finished \d+ min ago$/);
});

// [lc67] DELETED: "needs-you (1b): newest finished first, right away". The order of the needs-you list was a property of the sidebar's agent rows; the rows are gone
// and the room's hero paginates the items without naming the pane, so the order has no e2e surface any more.

// ---- 2: blocked ---------------------------------------------------------------------------------------------------------------

test("needs-you (2): a blocked pane says that it needs the owner, the session row shows the blocked badge, and the done pane shows its age", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny2-done", "done");
  const blocked = await agentTab(t, "ny2-blocked", "blocked"); // tree order: after the done pane
  const { page } = await open();
  await page.goto(roomUrl(t));
  await waitCards(page, 2);
  // [lc67] the rank of the blocked pane (it was above the done one in the sidebar's list) has no surface any more.
  // [lc90] the blocked agent is a roster tile (one-word chip, no task box); the banner carries the reason
  assert.equal((await card(page, blocked.pane).locator(".r-chip").innerText()).trim(), "Waiting for input", "the blocked pane says that it needs the owner");
  assert.equal(await page.locator(".r-tile").filter({ has: card(page, blocked.pane) }).count(), 1, "the blocked agent is a roster tile");
  assert.equal(await card(page, blocked.pane).getByTestId("card-task").count(), 0, "a roster tile carries no task text");
  assert.equal(await card(page, blocked.pane).getByTestId("card-task-title").count(), 0, "no task title is invented");
  const banner = page.getByTestId("room-hero");
  await banner.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await banner.getAttribute("aria-label"), "Needs your approval", "the banner announces the blocked item");
  const bannerText = await banner.innerText();
  assert.match(bannerText, /Needs your approval/, "the banner says why the agent is blocked");
  assert.match(bannerText, /Waiting for your approval in the terminal/, "the banner names what the blocked agent waits for");
  await waitDrawerAge(page, d.pane, /^Finished \d+ min ago$/);
  assert.match(await drawerStatus(page, d.pane), /^Finished \d+ min ago$/, "the done pane shows its age");
  await page.locator(`[data-testid="session-row"][data-session="${t.name}"] .badge-wait`).waitFor(); // the blocked badge of the session row
});

// ---- 4: the marker ------------------------------------------------------------------------------------------------------------

test("needs-you (4): ?reply=<pane> of a done pane: the cold start lands in the room of the session, no Reply box opens, and a reload does not reopen it", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny4-done", "done");
  const { page } = await open();
  await page.goto(markerUrl(t, d.tab, d.pane)); // a cold start
  await waitUntil("the room route", async () => (await hashOf(page)) === roomHash(t), 20_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await dialog(page).count(), 0, "the terminals' Reply box stays closed");
  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0, "it does not reopen after a reload");
  assert.equal(await hashOf(page), roomHash(t));
});

test("needs-you (4b): a marker in a RUNNING page (location.hash, like the hw-open message) lands in the room of that session", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny4b-done", "done");
  const { page } = await open();
  await page.goto(tabUrl(h, t, t.tab)); // the page sits on the shell tab and has seen the app
  await page.getByTestId("session-row").first().waitFor(); // [lc67] no agent rows any more: the sessions list is the ready signal
  assert.equal(await dialog(page).count(), 0);
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(d.tab)}?reply=${encodeURIComponent(d.pane)}`);
  await waitUntil("the room route", async () => (await hashOf(page)) === roomHash(t), 20_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await dialog(page).count(), 0, "one shot: the terminals' Reply box stays closed");
});

// ---- 5: blocked, bad ids, plain shell ---------------------------------------------------------------------------------------

test("needs-you (5): a BLOCKED pane opens the drawer of the room; an unknown pane and a plain shell open nothing and the marker is stripped", async () => {
  const t = await h.newSession();
  const blocked = await agentTab(t, "ny5-blocked", "blocked");
  const { page } = await open();
  await page.goto(markerUrl(t, blocked.tab, blocked.pane));
  await waitUntil("the room route", async () => (await hashOf(page)) === roomHash(t), 20_000);
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await settle();
  assert.equal(await dialog(page).count(), 0, "a blocked pane gets no Reply box");

  // a well-formed id of a pane that does not exist: nothing opens, the marker is stripped, and the room of the session is opened (the tap's address is
  // replaced by the room before the pane is even looked at [lc63 T8]: the marker itself is dropped inside the room)
  await page.goto(markerUrl(t, blocked.tab, "w9:p99"));
  await page.getByTestId("top-bar").waitFor({ state: "visible", timeout: 20_000 }); // [lc67] no agent rows any more: the top bar is the app's ready signal
  await settle();
  assert.equal(await dialog(page).count(), 0);
  assert.ok(!(await hashOf(page)).includes("reply"), `the marker is stripped: ${await hashOf(page)}`);
  assert.equal(await page.getByTestId("room-drawer").count(), 0, "no drawer for an unknown pane");
  assert.equal(await page.getByTestId("room-hero-reply").count(), 0, "no composer for an unknown pane");

  // a plain shell pane (no agent): nothing opens for it
  await page.goto(markerUrl(t, t.tab, t.pane));
  await page.getByTestId("top-bar").waitFor({ state: "visible", timeout: 20_000 }); // [lc67] no agent rows any more: the top bar is the app's ready signal
  await settle();
  assert.equal(await dialog(page).count(), 0, "no box for a shell pane");
  assert.ok(!(await hashOf(page)).includes("reply"), `the marker is stripped: ${await hashOf(page)}`);
  assert.equal(await page.getByTestId("room-drawer").count(), 0, "a shell pane opens no drawer");
  assert.equal(await page.getByTestId("room-hero-reply").count(), 0, "a shell pane gets no composer");
});

test("needs-you (5b): a malformed pane id (?reply=nope) opens nothing and zooms nothing", async () => {
  const t = await h.newSession();
  const d = await agentTab(t, "ny5b-done", "done");
  const { page } = await open();
  await page.goto(markerUrl(t, d.tab, "nope"));
  await page.getByTestId("top-bar").waitFor({ state: "visible", timeout: 20_000 }); // [lc67] no agent rows any more: the top bar is the app's ready signal
  await settle();
  assert.equal(await dialog(page).count(), 0, "a malformed marker opens nothing");
  assert.equal(await page.getByTestId("room-drawer").count(), 0, "and no drawer");
  assert.equal(await page.getByTestId("room-hero-reply").count(), 0, "and no composer");
  assert.ok(!(await hashOf(page)).includes("?"), "any query is stripped from the address bar, a malformed marker too");
});

// ---- 6: phone -----------------------------------------------------------------------------------------------------------------

test("needs-you (6): on a phone a marker lands in the room and opens the drawer of the marked pane", async () => {
  const t = await h.newSession();
  const a = await agentTab(t, "ny6", "done");
  const b = await siblingPane(t, a, "done");
  const { page } = await open(PHONE);
  await page.goto(`${tabUrl(h, t, a.tab, a.pane)}`); // the route names pane A
  await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).waitFor({ timeout: 20_000 });
  await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).click(); // the pin moves to B, the route still names A
  await waitUntil("the chip of B to be the active one", async () => (await page.locator(`[data-testid="pane-chip"][data-pane="${b.pane}"]`).getAttribute("aria-pressed")) === "true", 10_000);
  assert.equal(await page.locator(`.main [data-pane="${b.pane}"]`).count() > 0, true, "B is the pane shown");
  // the marker wins: the room of the session, with the DRAWER of the MARKED pane (A) [lc74 T9b: the phone shows the drawer, the chat sheet is gone]
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(a.tab)}?reply=${encodeURIComponent(a.pane)}`);
  await waitUntil("the room route", async () => (await hashOf(page)) === roomHash(t), 20_000);
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await dialog(page).count(), 0, "the terminals' Reply box stays closed");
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
  await waitUntil("the room route", async () => (await hashOf(page)) === roomHash(t), 20_000);
  await page.getByTestId("room-hero").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await dialog(page).count(), 0, "the room takes the tap, the terminals' Reply box stays closed");
});

// ---- 3 (last: it restarts the app): a pane that was already done before the service started -----------------------------------------

test("needs-you (3): after a service restart a pane that was already done has no age; one that finishes afterwards has one", async () => {
  const t = await h.newSession();
  const old = await agentTab(t, "ny3-old", "done"); // tree order: first
  {
    const { page } = await open(); // positive control: before the restart the same pane has an age
    await page.goto(roomUrl(t));
    await waitCards(page, 1);
    await waitDrawerAge(page, old.pane, /^Finished \d+ min ago$/);
  }
  await h.restartApp(); // the hub's memory is gone; the herdr session (and its done pane) is not
  const { page } = await open();
  await page.goto(roomUrl(t));
  await waitCards(page, 1);
  await sleep(1500);
  // [lc67] the rank of the fresh pane (it was above the old one in the sidebar's list) has no surface any more.
  assert.equal(await drawerStatus(page, old.pane), "Available", "a done pane whose transition the service never saw is not called freshly finished [lc94]");
  const fresh = await agentTab(t, "ny3-fresh", "done"); // finishes after the start: tree order is old, fresh
  await waitCards(page, 2);
  await waitDrawerAge(page, fresh.pane, /^Finished \d+ min ago$/);
  assert.equal(await drawerStatus(page, old.pane), "Available", "still no age for the old one");
});
