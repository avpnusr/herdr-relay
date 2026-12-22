// E2E for the app icon badge and the per-device cursors [lc54 E1]: the cases of the old activity e2e that survive the removal of the feed screen
// (spec docs/superpowers/specs/2026-12-16-work-timeline-design.md, plan docs/superpowers/plans/2026-12-16-work-timeline.md, Task E1).
// Real app, real chromium, throwaway herdr sessions only (the harness). There is NO feed view any more: the contract that is left is the two stored cursors
// (IndexedDB "hw-activity" / "cursors"), the `activity.head` over a raw socket and the icon badge. The rows, the divider, the unread count and the clear button are gone.
//
// The harness app watches EVERY herdr session of the host, so a real session can add events in the same window: every assertion is about the CURSORS (numbers), never
// about a row, and the newest seq always comes from the server's own head.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { pushRowView } from "../../web/src/pushview.ts";
import { openPage, openSettingsTab, rawClient, sleep, startHarness, waitUntil, type E2EPage, type Harness, type Throwaway } from "./harness.ts";

const DESKTOP = { width: 1100, height: 800 };

let h: Harness;
let hNoPush: Harness | undefined;
const contexts: BrowserContext[] = [];

before(async () => {
  // "Right away" (alertDelay 0): the default 2 min delay would outlast the test. Without a pushSubject the notifier does not exist at all.
  h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" }, settingsFile: JSON.stringify({ palette: "dark", alertDelay: "0" }) });
});
after(async () => { await h?.stop(); await hNoPush?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the browser stubs ------------------------------------------------------------------------------

/** The Badging API does not exist in a plain chromium: the stub records what the page asks the icon to show. */
const initBadgeStub = (): void => {
  const w = window as unknown as { __badge?: number; __badgeCalls: number[] };
  w.__badgeCalls = [];
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  Object.defineProperty(nav, "setAppBadge", { configurable: true, writable: true, value: (n: number) => { w.__badge = n; w.__badgeCalls!.push(n); return Promise.resolve(); } });
  Object.defineProperty(nav, "clearAppBadge", { configurable: true, writable: true, value: () => { w.__badge = 0; w.__badgeCalls!.push(0); return Promise.resolve(); } });
};

const open = async (size = DESKTOP): Promise<E2EPage> => {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.context.addInitScript(initBadgeStub);
  return p;
};

/** The page's cursors (IndexedDB "hw-activity" / "cursors"); undefined when the key is not there. */
const cursorsOf = (page: Page): Promise<{ badgeSeq?: number; feedSeq?: number }> => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open("hw-activity"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const get = async (k: string): Promise<number | undefined> => {
    try {
      return await new Promise<number | undefined>((res, rej) => {
        const q = db.transaction("cursors", "readonly").objectStore("cursors").get(k);
        q.onsuccess = () => res(q.result as number | undefined);
        q.onerror = () => rej(q.error);
      });
    } catch { return undefined; }
  };
  const out = { badgeSeq: await get("badgeSeq"), feedSeq: await get("feedSeq") };
  db.close();
  return out;
});

/** What the icon was asked to show (the stub) and every call so far. */
const badgeOf = (page: Page): Promise<{ value?: number; calls: number[] }> => page.evaluate(() => {
  const w = window as unknown as { __badge?: number; __badgeCalls?: number[] };
  return { value: w.__badge, calls: w.__badgeCalls ?? [] };
});

/** The server's newest activity seq over a raw socket (the `activity.head` after `activity.sub`). */
const serverHead = async (): Promise<number> => {
  const c = await rawClient(h);
  try {
    c.send({ t: "activity.sub" });
    let newest = 0;
    await waitUntil("the activity head", () => {
      const m = c.msgs.filter((x) => x.t === "activity.head").at(-1) as { newest?: number } | undefined;
      if (m?.newest === undefined) return false;
      newest = m.newest;
      return true;
    }, 20_000);
    return newest;
  } finally {
    c.close();
  }
};

// ---- the server's own alert path ---------------------------------------------------------------------

/** Reports the pane's agent state (a lead pane: it has no herdr name), like the pi herdr extension does. */
const report = (t: Throwaway, state: "working" | "idle" | "blocked"): void => {
  t.herdr("pane", "report-agent", t.pane, "--source", "e2e-badge", "--agent", "pi", "--state", state);
};

/** The pane's status in the app's own tree of the session (the same tree the notifier reads). */
const paneStatus = async (session: string, pane: string): Promise<string | undefined> => {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session });
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1);
      const p = (m?.tree as { panes?: Record<string, { status?: string }> } | undefined)?.panes?.[pane];
      if (p?.status !== undefined) return p.status;
      await sleep(150);
    }
    return undefined;
  } finally {
    c.close();
  }
};

/** "working" and waits until the app's own tree carries it: a status seen for the first time is the baseline, not a transition. */
const startWorking = async (t: Throwaway): Promise<void> => {
  report(t, "working");
  await waitUntil("the tree to show the working pane", async () => (await paneStatus(t.name, t.pane)) === "working", 20_000);
};

/** Waits until the app's session list knows the session (the notifier's baseline). */
const waitListed = async (page: Page, name: string): Promise<void> => {
  await waitUntil(`the app to list ${name}`, async () => (await page.locator(`[data-testid="session-row"][data-session="${name}"]`).count()) > 0, 30_000);
};

const tabUrlOf = (t: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`;

// ---- the cases ---------------------------------------------------------------------------------------

test("badge (a): the cursors are per device and a context that connects late starts at the newest", async () => {
  const t = await h.newSession(); // the event of this session

  // the "early" context: opened BEFORE the event (no view any more: the cursor rules run without one)
  const early = await open();
  await early.page.goto(tabUrlOf(h.session));
  await early.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the early cursor", async () => (await cursorsOf(early.page)).feedSeq !== undefined, 20_000);
  const earlyCursor = (await cursorsOf(early.page)).feedSeq!;
  await waitListed(early.page, t.name);

  // the event: the server's head moves
  await startWorking(t);
  report(t, "blocked");
  await waitUntil("the head to move", async () => (await serverHead()) > earlyCursor, 40_000);
  const newest = await serverHead();

  // the "late" context: opened AFTER the event -> a missing cursor starts at the newest -> nothing is new
  const late = await open();
  await late.page.goto(tabUrlOf(h.session));
  await late.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the late cursors", async () => {
    const c = await cursorsOf(late.page);
    return c.feedSeq !== undefined && c.badgeSeq !== undefined;
  }, 20_000);
  const lateCursors = await cursorsOf(late.page);
  assert.equal(lateCursors.feedSeq, newest, "a context that connects late does not start at the newest");
  assert.equal(lateCursors.badgeSeq, newest, "the badge cursor of a context that connects late does not start at the newest");

  // the early context keeps its own (older) cursor: the feed cursor never moves, the badge cursor follows the head while the app is open
  const earlyNow = await cursorsOf(early.page);
  assert.equal(earlyNow.feedSeq, earlyCursor, "the feed cursor of the early context moved");
  assert.ok(earlyNow.badgeSeq! >= newest, `the badge cursor of the open early context is ${earlyNow.badgeSeq}, not the newest ${newest}`);
  assert.ok(earlyCursor < newest, "the early context did not keep its own cursor");

  // the raw surface: the head over a socket of its own
  assert.ok((await serverHead()) >= newest, "the raw head is older than the newest event");
});

test("badge (b): the icon badge is cleared while the app is open, and the page never shows a count", async () => {
  const p = await open();
  await p.page.goto(tabUrlOf(h.session));
  await p.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the badge to be cleared", async () => (await badgeOf(p.page)).calls.length > 0, 20_000);
  const badge = await badgeOf(p.page);
  assert.equal(badge.value, 0, `the icon badge shows ${badge.value}`);
  assert.ok(badge.calls.every((n) => n === 0), `the page set a badge count: ${JSON.stringify(badge.calls)}`);

  // an event while the app is open: the icon stays clear (the owner looks at the app)
  const t = await h.newSession();
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  await waitUntil("the head to move", async () => (await cursorsOf(p.page)).badgeSeq! >= (await serverHead()), 40_000);
  const after = await badgeOf(p.page);
  assert.equal(after.value, 0, `the icon badge shows ${after.value} although the app is open`);
});

test("badge (f): the cursors are stored per device and the logout wipes them", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(tabUrlOf(h.session));
  await p.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the cursors", async () => (await cursorsOf(p.page)).feedSeq !== undefined, 20_000);
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  await waitUntil("the badge cursor to follow the head", async () => (await cursorsOf(p.page)).badgeSeq! >= (await serverHead()), 40_000);
  const before = await cursorsOf(p.page);
  assert.ok(before.badgeSeq !== undefined && before.feedSeq !== undefined, "the cursors are not stored");

  // the logout wipes both cursors (hygiene)
  // [lc67] the logout button lives in the sidebar's account menu now
  await p.page.getByTestId("side-account").click();
  await p.page.getByTestId("side-logout").click();
  await p.page.getByLabel("Token").waitFor({ timeout: 20_000 }); // back at the login form
  h.invalidateState(); // the cached login of the harness is dead now
  await waitUntil("the cursors to be gone", async () => {
    const c = await cursorsOf(p.page);
    return c.badgeSeq === undefined && c.feedSeq === undefined;
  }, 20_000);
});

test("badge (i): the activity log file: 0600 in a 0700 dir, only the fixed vocabulary, no terminal text and no token", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(tabUrlOf(h.session));
  await p.page.locator(".main .term-wrap").first().waitFor();
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");

  // the real log file of the harness HOME (never the real one)
  const dir = join(h.home, ".local", "share", "herdr-webui", "activity");
  const file = join(dir, "events.jsonl");
  await waitUntil("the log line of the session", async () => existsSync(file) && readFileSync(file, "utf8").includes(t.name), 30_000);

  // a secret-looking terminal text really is on the pane: a leaky producer would log it
  const secret = "Plan: discount codes";
  t.run(`printf '%s\\n' '${secret}'`);
  await waitUntil("the secret on the pane", async () => t.read(t.pane).includes(secret), 15_000);

  // the modes
  assert.equal(statSync(dir).mode & 0o777, 0o700, "the log dir is not 0700");
  assert.equal(statSync(file).mode & 0o777, 0o600, "the log file is not 0600");

  // the lines: only the fixed keys and the fixed vocabulary
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").filter((l) => l !== "");
  assert.ok(lines.length > 0, "the log file is empty");
  for (const line of lines) {
    assert.ok(line.length <= 512, `a log line is ${line.length} bytes`);
    const e = JSON.parse(line) as Record<string, unknown>;
    const keys = Object.keys(e).sort();
    const kind = e.kind === "usage"
      ? ["kind", "outcome", "pct", "seq", "ts", "v", "window"]
      : e.kind === "git_unverified" || e.kind === "git_tamper"
        ? ["kind", "outcome", "seq", "session", "ts", "v"]
        : ["kind", "outcome", "pane", "seq", "session", "tab", "ts", "v"];
    assert.deepEqual(keys, kind, `a log line has the keys ${keys.join(",")}`);
    assert.ok(["pushed", "snooze", "quiet_hours"].includes(String(e.outcome)), `an unknown outcome in the log: ${String(e.outcome)}`);
  }

  // no terminal text and no token
  assert.equal(text.includes(secret), false, "the log holds terminal text");
  assert.equal(text.includes(h.token), false, "the log holds the login token");
  assert.equal(text.includes(h.home), false, "the log holds a path");
});

// (h) stays last: its second harness's stop() sweeps EVERY throwaway session of this run (same run id), h.session included.
test("badge (h): without push there is no crash and no count", async () => {
  hNoPush = await startHarness(); // no pushSubject: the notifier does not exist at all
  try {
    const ctx = await hNoPush.browser.newContext({ viewport: DESKTOP, storageState: await hNoPush.storageState() });
    contexts.push(ctx);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${hNoPush.url}/#/`);
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    // the app only asks the server for the push state when the Settings row does it
    await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor();
    await openSettingsTab(page, "alerts"); // the push row is on the Alerts tab [lc46]
    await waitUntil("the push row to say unavailable", async () => (await page.getByTestId("push-status").innerText().catch(() => "")) === pushRowView("unavailable").text, 20_000);
    await page.getByTestId("settings-close").click();
    await page.getByTestId("settings-panel").waitFor({ state: "detached" });
    // the sidebar row carries no count (the feed and its count are gone)
    const text = (await page.getByTestId("timeline-open").innerText()).trim();
    assert.equal(text, "Activity", `the sidebar row shows "${text}"`); // [lc67 C2-T0] the row is "Activity" now
    assert.deepEqual(errors, [], "the page raised an error");
  } finally {
    await hNoPush.stop();
    hNoPush = undefined;
  }
});
