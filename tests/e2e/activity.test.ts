// E2E for the activity feed and the app icon badge (spec docs/superpowers/specs/2026-12-07-activity-feed-and-badge-design.md).
//
// Real app, real chromium, throwaway herdr sessions only (the harness). The harness app watches EVERY herdr session of the host, so the owner's REAL sessions can
// add rows to the same log: every assertion here is FILTERED by the throwaway session name, and every COUNT is computed against the server's own list (the events
// above the cursor the page keeps in IndexedDB, re-read at check time), never against a literal like "activity · 1". Where a foreign row can still interfere (a real
// lead finishing in the same window) the row retries once, like push.test.ts (d): row (e) retries with a FRESH session (the recorder's brake is 10 min per
// session+pane+kind).
//
// The push service needs a subscriber: `deliver` returns before any audit line when there is none (src/server/pushservice.ts). The snooze row therefore copies
// push.test.ts's fake device, so the pushed rows really produce `push_sent` lines and "no push_sent" means something.
//
// NO worker row: T5's spike found the CDP push delivery INCONCLUSIVE (docs/spike-activity-badge.md), so the service worker is covered by the node:vm tests only.
//
// The log lives in the harness HOME (<h.home>/.local/share/herdr-webui/activity/events.jsonl), never in the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type { ActivityEvent } from "../../src/shared/activity.ts";
import { pushRowView } from "../../web/src/pushview.ts";
import {
  openPage, openSettingsTab, rawClient, sleep, startHarness, trackWs, waitUntil,
  type E2EPage, type Harness, type Throwaway, type WsLog,
} from "./harness.ts";

const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 390, height: 800 };

let h: Harness;
let hNoPush: Harness | undefined;
const contexts: BrowserContext[] = [];
before(async () => {
  // "Right away" (alertDelay 0): the default 2 min delay would outlast the test. Without a pushSubject the notifier does not exist at all (the empty-feed row).
  h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" }, settingsFile: JSON.stringify({ palette: "teal", alertDelay: "0" }) });
});
after(async () => { await h?.stop(); await hNoPush?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the browser stub of push.test.ts (the fake device): a fake Notification and PushManager, so the server stores a subscription ----

/** Runs in the page before any script of the app (addInitScript): keep it self-contained. */
const initStub = (): void => {
  const KEY = "__e2e";
  const read = () => JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? { permission: "granted", sub: null };
  const write = (s: unknown) => sessionStorage.setItem(KEY, JSON.stringify(s));
  write(read());
  const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  class FakeNotification {
    static get permission() { return read().permission; }
    static requestPermission() { const s = read(); s.permission = "granted"; write(s); return Promise.resolve(s.permission); }
  }
  Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: FakeNotification });
  Object.defineProperty(window, "PushManager", { configurable: true, writable: true, value: function PushManager() {} });
  const wrap = (rec: { endpoint: string; p256dh: string; auth: string }) => ({
    endpoint: rec.endpoint,
    toJSON: () => ({ endpoint: rec.endpoint, keys: { p256dh: rec.p256dh, auth: rec.auth } }),
    unsubscribe: async () => { const s = read(); s.sub = null; write(s); return true; },
  });
  const manager = {
    getSubscription: async () => { const s = read(); return s.sub ? wrap(s.sub) : null; },
    subscribe: async () => {
      const s = read();
      const zeros = new Uint8Array(65); zeros[0] = 4; // not a curve point: the server's encryption step fails before any request is made
      s.sub = { endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${Math.random().toString(36).slice(2)}`, p256dh: b64u(zeros), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) };
      write(s);
      return wrap(s.sub);
    },
  };
  Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { configurable: true, get: () => manager });
};

async function open(size = DESKTOP, opts: { stub?: boolean } = {}): Promise<E2EPage & { log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  if (opts.stub === true) await p.context.addInitScript(initStub);
  return { ...p, log: trackWs(p.page) };
}

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const received = (log: WsLog, t: string) => log.received.filter((m) => m.t === t);

// ---- the server's own list ----

/** The server's activity list (the last events, ascending) and its newest seq. */
async function serverList(): Promise<{ events: ActivityEvent[]; newest: number }> {
  const c = await rawClient(h);
  try {
    c.send({ t: "activity.list" });
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const m = c.msgs.find((x) => x.t === "activity");
      if (m !== undefined) return { events: (m.events as ActivityEvent[]) ?? [], newest: Number(m.newest) };
      await sleep(100);
    }
    throw new Error("the server sent no activity list");
  } finally {
    c.close();
  }
}

/** The events of ONE throwaway session (the app watches every session of the host). */
const eventsOf = (events: ActivityEvent[], session: string): ActivityEvent[] =>
  events.filter((e) => e.kind !== "usage" && e.session === session);

/** Reports the pane's agent state (a lead pane: it has no herdr name), like the pi herdr extension does. */
const report = (t: Throwaway, state: "working" | "idle" | "blocked"): void => {
  t.herdr("pane", "report-agent", t.pane, "--source", "e2e-activity", "--agent", "pi", "--state", state);
};

/** The pane's status in the app's own tree of the session (the same tree the notifier reads). */
async function paneStatus(session: string, pane: string): Promise<string | undefined> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session });
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1); // the LAST tree: the hub sends the current one, but it may arrive empty first
      const p = (m?.tree as { panes?: Record<string, { status?: string }> } | undefined)?.panes?.[pane];
      if (p?.status !== undefined) return p.status;
      await sleep(150);
    }
    return undefined;
  } finally {
    c.close();
  }
}

/**
 * Reports "working" and waits until the app's own tree shows it. The notifier reads the SAME tree: a status it sees for the FIRST time is its baseline (not a
 * transition), and only a transition wakes the alert - so the test must not report the next state before the tree carries the first one.
 */
async function startWorking(t: Throwaway): Promise<void> {
  report(t, "working");
  await waitUntil("the tree to show the working pane", async () => (await paneStatus(t.name, t.pane)) === "working", 20_000);
}

/** Turns the snooze on (or off) through the server's own setting (the server answers a put with a push to its subscribers). */
async function snooze(until: number): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "settings.sub" });
    await waitUntil("the settings", () => c.msgs.some((m) => m.t === "settings"), 15_000);
    const before = c.msgs.filter((m) => m.t === "settings").length;
    c.send({ t: "settings.put", key: "snooze", value: { until } });
    await waitUntil("the snooze to be answered", () => {
      const err = c.msgs.find((m) => m.t === "error");
      if (err !== undefined) throw new Error(`the snooze was refused: ${JSON.stringify(err)}`);
      return c.msgs.filter((m) => m.t === "settings").length > before;
    }, 15_000);
  } finally {
    c.close();
  }
}

/**
 * Waits until the app's session list knows the session: the notifier subscribes to a session with the SAME list event, so only then is its pane baselined
 * (a status seen for the first time is the baseline, not a transition - and a transition is what wakes the alert).
 */
async function waitListed(page: Page, name: string): Promise<void> {
  await waitUntil(`the app to list ${name}`, async () => (await page.locator(`[data-testid="session-row"][data-session="${name}"]`).count()) > 0, 30_000);
}

/** The audit lines of the app's log with this event. */
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });

/** The rows the page shows: the seq, the outcome, the texts and the link of every row. */
interface ViewRow { seq: number; outcome: string; text: string; session: string; tag: string; href: string | null }
const viewRows = async (page: Page): Promise<ViewRow[]> => page.locator('[data-testid="activity-row"]').evaluateAll((els) => els.map((el) => ({
  seq: Number(el.getAttribute("data-seq")),
  outcome: el.getAttribute("data-outcome") ?? "",
  text: el.querySelector(".activity-text")?.textContent?.trim() ?? "",
  session: el.querySelector(".activity-session")?.textContent?.trim() ?? "",
  tag: el.querySelector(".activity-tag")?.textContent?.trim() ?? "",
  href: el.getAttribute("href"),
})));

/** The order of the list items: the seq of every row and "D" for the divider. */
const listOrder = async (page: Page): Promise<(string | number)[]> => page.locator(".activity-list li").evaluateAll((els) => els.map((el) => {
  if (el.getAttribute("data-testid") === "activity-divider") return "D";
  const row = el.querySelector('[data-testid="activity-row"]');
  return row === null ? "?" : Number(row.getAttribute("data-seq"));
}));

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

/** The count the sidebar shows (from its aria-label: it is readable even when the sidebar is closed). */
const sidebarCount = async (page: Page): Promise<number | undefined> => {
  const label = (await page.getByTestId("activity-open").getAttribute("aria-label")) ?? "";
  const m = /(\d+) new/.exec(label);
  return m === null ? undefined : Number(m[1]);
};

/** The sidebar row's aria-label (it carries the count). */
const sidebarLabel = async (page: Page): Promise<string> => (await page.getByTestId("activity-open").getAttribute("aria-label")) ?? "";

/** The visible text of the sidebar row (on a desktop the sidebar is open). */
const sidebarText = async (page: Page): Promise<string> => (await page.getByTestId("activity-open").innerText()).trim();

/** The count the page shows (0 when the row shows none). */
const shownCount = async (page: Page): Promise<number> => (await sidebarCount(page)) ?? 0;

/** The number of events the server has above the cursor: the count the page must show (the server's own list, not a literal). */
const expectedCount = (list: { events: ActivityEvent[]; newest: number }, cursor: number | undefined): number =>
  cursor === undefined ? 0 : Math.max(0, list.events.filter((e) => e.seq > cursor).length);

/** Waits until the page shows a row of this session with this text (the app watches every session of the host: filtered). */
async function waitRow(page: Page, session: string, text: string, timeout = 30_000): Promise<ViewRow[]> {
  let rows: ViewRow[] = [];
  await waitUntil(`the row "${text}" of ${session}`, async () => {
    rows = await viewRows(page);
    return rows.some((r) => r.session === session && r.text === text);
  }, timeout);
  return rows;
}

/** Waits until the server's log holds this many events of this session. */
async function waitEvents(session: string, n: number, timeout = 40_000): Promise<ActivityEvent[]> {
  let events: ActivityEvent[] = [];
  await waitUntil(`${n} event(s) of ${session}`, async () => {
    events = eventsOf((await serverList()).events, session);
    return events.length >= n;
  }, timeout);
  return events;
}

// ---- the tests ----

test("activity (a): the cursors and the divider: a context that connects late sees nothing new, an early one keeps its own count", async () => {
  const t1 = await h.newSession(); // the events of this session
  const t2 = await h.newSession(); // and of this one (a pane has one alert per class per 30 s)

  // the "early" context: opened BEFORE the first event, on the harness session (not the activity view: an open view would move the feed cursor)
  const early = await open();
  await early.page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/t/${encodeURIComponent(h.session.tab)}`);
  await early.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the first head", async () => (await cursorsOf(early.page)).feedSeq !== undefined, 20_000);
  await waitListed(early.page, t1.name);
  await waitListed(early.page, t2.name);

  // a phone opens before the events too: it keeps its own cursor and the drawer dot shows the count
  const phone = await open(PHONE);
  await phone.page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/t/${encodeURIComponent(h.session.tab)}`);
  await phone.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("the phone's first head", async () => (await cursorsOf(phone.page)).feedSeq !== undefined, 20_000);

  // two events of t1 (blocked and finished: two classes, two cooldowns)
  await startWorking(t1);
  report(t1, "blocked");
  await waitEvents(t1.name, 1);
  await startWorking(t1);
  report(t1, "idle");
  await waitEvents(t1.name, 2);

  // the "late" context: opened AFTER the two events -> the missing cursor starts at the newest -> nothing is new
  const late = await open();
  await late.page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/t/${encodeURIComponent(h.session.tab)}`);
  await late.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("its cursor to be the newest", async () => {
    const c = await cursorsOf(late.page);
    return c.feedSeq !== undefined && c.feedSeq >= (await serverList()).newest;
  }, 20_000);
  const lateCursor = (await cursorsOf(late.page)).feedSeq;
  assert.equal(await shownCount(late.page), 0, "a context that connects late shows a count although nothing is new");

  // a third event (of the other session: t1's blocked class is in its 30 s cooldown)
  await startWorking(t2);
  report(t2, "blocked");
  await waitEvents(t2.name, 1);

  const list = await serverList();
  assert.ok(expectedCount(list, lateCursor) > 0, "the third event did not raise the count");
  // the count is checked against the server's OWN list at check time (a foreign row can arrive in between)
  let lateNew = 0;
  await waitUntil("the late context to count its new events", async () => {
    lateNew = expectedCount(await serverList(), lateCursor);
    return (await shownCount(late.page)) === lateNew && lateNew > 0;
  }, 20_000);
  assert.equal(await shownCount(late.page), lateNew, "the sidebar count is not the number of events above the cursor");
  assert.equal(await sidebarLabel(late.page), `activity, ${lateNew} new`, "the sidebar label does not carry the count");
  assert.equal(await sidebarText(late.page), `activity · ${lateNew}`, "the sidebar row does not show the count");

  // the early context keeps its own (older) cursor: it counts more
  const earlyCursor = (await cursorsOf(early.page)).feedSeq;
  const earlyNew = expectedCount(list, earlyCursor);
  assert.ok(earlyNew > lateNew, `the early context counts ${earlyNew}, the late one ${lateNew}: the cursors are not their own`);
  await waitUntil("the early context to count its own events", async () => (await shownCount(early.page)) === earlyNew, 20_000);
  assert.equal(await shownCount(early.page), earlyNew, "the early context does not count the events above its own cursor");

  // the drawer dot on a phone carries the count in its label
  const phoneCursor = (await cursorsOf(phone.page)).feedSeq;
  const phoneNew = expectedCount(await serverList(), phoneCursor);
  await waitUntil("the phone to count its events", async () => (await shownCount(phone.page)) === phoneNew && phoneNew > 0, 20_000);
  assert.equal(await shownCount(phone.page), phoneNew, "the phone does not count the events above its cursor");
  assert.equal(await phone.page.getByTestId("drawer-dot").count(), phoneNew > 0 ? 1 : 0, "the drawer dot does not match the count");
  assert.equal(await phone.page.getByTestId("drawer-toggle").getAttribute("aria-label"), phoneNew > 0 ? `Sessions and agents, ${phoneNew} new in activity` : "Sessions and agents");

  // the divider: the view is opened COLD (a fresh document: the first head AFTER the mount), so the divider comes from the stored cursor
  await late.page.goto("about:blank");
  await late.page.goto(`${h.url}/#/activity`);
  await late.page.getByTestId("activity-view").waitFor();
  await waitUntil("the divider", async () => (await listOrder(late.page)).includes("D"), 20_000);
  const order = await listOrder(late.page);
  assert.equal(order.filter((x) => x === "D").length, 1, `the view shows ${order.filter((x) => x === "D").length} dividers`);
  const cut = order.indexOf("D");
  const above = order.slice(0, cut).filter((x) => x !== "D") as number[];
  assert.ok(above.length > 0, "the divider has no new rows above it");
  assert.ok(above.every((s) => s > (lateCursor ?? 0)), "a row above the divider is not new");
  assert.ok(order.slice(cut + 1).every((x) => x === "D" || (x as number) <= (lateCursor ?? 0)), "an old row is above the divider");

  // leaving and coming back: the cursor moved, so nothing is new any more
  await late.page.goto(`${h.url}/#/s/${encodeURIComponent(h.session.name)}/t/${encodeURIComponent(h.session.tab)}`);
  await late.page.locator(".main .term-wrap").first().waitFor();
  await late.page.goto(`${h.url}/#/activity`);
  await late.page.getByTestId("activity-view").waitFor();
  await waitUntil("the cursor to move", async () => (await cursorsOf(late.page)).feedSeq !== lateCursor, 20_000);
  await sleep(500);
  assert.ok(!(await listOrder(late.page)).includes("D"), "the divider is still there after a second visit");
  assert.equal(await shownCount(late.page), 0, "the sidebar still counts after the view was opened");
});

test("activity (b): a blocked lead appears live, and so does a finished one", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  await waitListed(p.page, t.name);

  await startWorking(t);
  report(t, "blocked");
  let rows = await waitRow(p.page, t.name, "Needs your input");
  const blocked = rows.find((r) => r.session === t.name && r.text === "Needs your input")!;
  assert.equal(blocked.outcome, "pushed", "the blocked row has the wrong outcome");
  assert.equal(blocked.tag, "", "the pushed row carries a tag");
  assert.equal(blocked.href, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`, "the row does not link to the session's tab");

  await startWorking(t);
  report(t, "idle");
  rows = await waitRow(p.page, t.name, "Finished, waiting for you");
  const finished = rows.find((r) => r.session === t.name && r.text === "Finished, waiting for you")!;
  assert.equal(finished.outcome, "pushed");
  assert.equal(finished.href, `#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`);

  // the tap opens that session's tab
  await p.page.locator(`[data-testid="activity-row"][data-seq="${finished.seq}"]`).click();
  await waitUntil("the session's tab to open", async () => p.page.url().includes(`#/s/${encodeURIComponent(t.name)}/t/`), 20_000);
});

test("activity (c): a reload restores the rows, and the log file holds only ids and the fixed vocabulary", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  const before = await waitRow(p.page, t.name, "Needs your input");

  await p.page.reload();
  await p.page.getByTestId("activity-view").waitFor();
  await waitUntil("the rows to be back", async () => (await viewRows(p.page)).some((r) => r.session === t.name && r.text === "Needs your input"), 20_000);
  const after = await viewRows(p.page);
  assert.deepEqual(after.filter((r) => r.session === t.name).map((r) => r.seq), before.filter((r) => r.session === t.name).map((r) => r.seq), "the rows changed after the reload");

  // the log file: the harness home, 0600 in a 0700 dir, and nothing but the fixed fields
  const dir = join(h.home, ".local", "share", "herdr-webui", "activity");
  const file = join(dir, "events.jsonl");
  assert.ok(existsSync(file), "the log file does not exist");
  assert.equal(statSync(dir).mode & 0o777, 0o700, "the log dir is not 0700");
  assert.equal(statSync(file).mode & 0o777, 0o600, "the log file is not 0600");
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").filter((l) => l !== "");
  assert.ok(lines.length > 0, "the log file is empty");
  for (const line of lines) {
    assert.ok(line.length <= 512, `a log line is ${line.length} bytes`);
    const e = JSON.parse(line) as Record<string, unknown>;
    const keys = Object.keys(e).sort();
    const kind = e.kind === "usage" ? ["kind", "outcome", "pct", "seq", "ts", "v", "window"] : ["kind", "outcome", "pane", "seq", "session", "tab", "ts", "v"];
    assert.deepEqual(keys, kind, `a log line has the keys ${keys.join(",")}`);
    assert.ok(["pushed", "snooze", "quiet_hours"].includes(String(e.outcome)), "an unknown outcome in the log");
  }
  assert.equal(text.includes("Plan: discount codes"), false, "the log holds terminal text");
  assert.equal(text.includes(h.token), false, "the log holds the login token");
});

test("activity (d): a flapping lead under snooze logs exactly ONE held-back row", async () => {
  const t = await h.newSession(); // a FRESH pane: the recorder's brake is 10 min per (session, pane, kind)
  await snooze(Date.now() + 3600_000);
  try {
    const p = await open();
    await p.page.goto(`${h.url}/#/activity`);
    await p.page.getByTestId("activity-view").waitFor();
    await waitListed(p.page, t.name);
    for (let i = 0; i < 3; i++) { // three SNOOZED FIRES: every "blocked" waits out the 3 s debounce, so the alert really fires (and the recorder's brake is what keeps it to one row)
      report(t, "blocked");
      await sleep(3500);
      report(t, "working");
      await sleep(300);
    }
    await waitUntil("the held-back row", async () => (await viewRows(p.page)).some((r) => r.session === t.name && r.outcome === "snooze"), 30_000);
    await sleep(4000); // the debounce is 3 s: give a second row the chance to appear
    const rows = await viewRows(p.page);
    const held = rows.filter((r) => r.session === t.name && r.outcome === "snooze");
    assert.equal(held.length, 1, `the flapping pane logged ${held.length} held-back rows`);
    assert.equal(held[0]!.tag, "held back: snooze", "the held-back row has no tag");
  } finally {
    await snooze(0);
  }
});

test("activity (e): under snooze the row is held back and no push goes out", async () => {
  const p = await open(DESKTOP, { stub: true });
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  // the fake device: without a subscriber the server never audits a push (and "no push_sent" would mean nothing)
  await p.page.getByTestId("settings-open").click();
  await p.page.getByTestId("settings-panel").waitFor();
  await openSettingsTab(p.page, "alerts"); // the push row is on the Alerts tab [lc46]
  await p.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await waitUntil("the push row to ask the server", () => sent(p.log, "push.sub").length >= 1 && received(p.log, "push.state").length >= 1, 20_000);
  await p.page.getByTestId("push-toggle").click();
  await waitUntil("the server to confirm the subscription", () => received(p.log, "push.state").some((m) => m.subscribed === true), 20_000);
  await p.page.getByTestId("settings-close").click();
  await p.page.getByTestId("settings-panel").waitFor({ state: "detached" });

  /**
   * One attempt: a FRESH session (the recorder's brake is 10 min per session+pane+kind, so a second attempt needs its own pane), a pushed row first (the alert
   * goes out: the fake key cannot be delivered, but the server audits it), then the snooze: the alert is held back and NOTHING is pushed.
   * The audit carries no session and the harness watches every session of the host, so a real lead finishing in the window fails the attempt - it is retried once.
   */
  const attempt = async (): Promise<{ ok: boolean; why: string }> => {
    const t = await h.newSession();
    await waitListed(p.page, t.name);
    const pushedBefore = audit("push_sent").length;
    await startWorking(t);
    report(t, "blocked");
    const pushed = await waitUntil("the pushed row", async () => (await viewRows(p.page)).some((r) => r.session === t.name && r.outcome === "pushed"), 30_000)
      .then(() => true).catch(() => false);
    if (!pushed) return { ok: false, why: "no pushed row" };
    const audited = await waitUntil("the push to be audited", () => audit("push_sent").length > pushedBefore, 20_000).then(() => true).catch(() => false);
    if (!audited) return { ok: false, why: "the push was not audited" };
    await snooze(Date.now() + 3600_000);
    try {
      const sentBefore = audit("push_sent").length;
      await startWorking(t);
      report(t, "blocked");
      const held = await waitUntil("the held-back row", async () => (await viewRows(p.page)).some((r) => r.session === t.name && r.outcome === "snooze"), 30_000)
        .then(() => true).catch(() => false);
      if (!held) return { ok: false, why: "no held-back row" };
      await sleep(4000); // the debounce is 3 s: a push would have been audited by now
      const rows = (await viewRows(p.page)).filter((r) => r.session === t.name && r.outcome === "snooze");
      if (rows.length !== 1) return { ok: false, why: `${rows.length} held-back rows` };
      if (rows[0]!.tag !== "held back: snooze") return { ok: false, why: `the tag is "${rows[0]!.tag}"` };
      if (audit("push_sent").length !== sentBefore) return { ok: false, why: "a push went out although the alert was held back" };
      return { ok: true, why: "" };
    } finally {
      await snooze(0);
    }
  };

  const first = await attempt();
  const second = first.ok ? first : await attempt(); // retry once: a foreign push_sent in the window fails the attempt
  assert.ok(second.ok, `under snooze the alert was not held back: ${second.why}`);
});

test("activity (f): the cursors are stored per device and the logout wipes them", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  await waitUntil("the row", async () => (await viewRows(p.page)).some((r) => r.session === t.name), 30_000);
  const list = await serverList();
  await waitUntil("the cursors to move to the newest", async () => {
    const c = await cursorsOf(p.page);
    return c.feedSeq !== undefined && c.feedSeq >= list.newest;
  }, 20_000);
  const cursors = await cursorsOf(p.page);
  assert.equal(cursors.feedSeq, list.newest, "feedSeq is not the newest seq");
  assert.equal(cursors.badgeSeq, list.newest, "badgeSeq is not the newest seq");

  // the logout wipes both cursors (hygiene)
  await p.page.getByRole("button", { name: /^log out$/i }).click();
  await p.page.getByLabel("Token").waitFor({ timeout: 20_000 }); // back at the login form
  h.invalidateState(); // the cached login of the harness is dead now
  await waitUntil("the cursors to be gone", async () => {
    const c = await cursorsOf(p.page);
    return c.badgeSeq === undefined && c.feedSeq === undefined;
  }, 20_000);
});

test("activity (g): #/activity is not redirected to a session", async () => {
  const p = await open();
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  await sleep(1500); // the shell resolves the route once: give it the time
  assert.ok(p.page.url().endsWith("#/activity"), `the URL is "${p.page.url()}", not #/activity`);
  assert.equal(await p.page.getByTestId("activity-view").count(), 1, "the Activity view is not there");
});

test("activity (i): a row of a vanished session shows the empty state and the URL settles (no redirect loop)", async () => {
  const t = await h.newSession();
  const p = await open();
  await p.page.goto(`${h.url}/#/activity`);
  await p.page.getByTestId("activity-view").waitFor();
  await waitListed(p.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  const rows = await waitRow(p.page, t.name, "Needs your input");
  const row = rows.find((r) => r.session === t.name && r.text === "Needs your input")!;

  // the session is gone (the log keeps the row: the names of deleted sessions stay until they are trimmed)
  h.herdr(t.name, "session", "stop", t.name, "--json");
  h.herdr(t.name, "session", "delete", t.name, "--json");
  await waitUntil("the app to forget the session", async () => (await p.page.locator(`[data-testid="session-row"][data-session="${t.name}"]`).count()) === 0, 30_000);

  // the tap opens the row's link: the session is gone, so the app shows its empty state
  await p.page.locator(`[data-testid="activity-row"][data-seq="${row.seq}"]`).click();
  await p.page.getByTestId("empty-message").waitFor({ timeout: 20_000 });
  const message = await p.page.getByTestId("empty-message").innerText();
  assert.match(message, new RegExp(t.name), `the empty state does not name the session: "${message}"`);
  const url = p.page.url();
  assert.ok(url.includes(`#/s/${encodeURIComponent(t.name)}/`), `the URL is "${url}"`);
  await sleep(3000); // a redirect loop would keep moving it
  assert.equal(p.page.url(), url, "the URL moved again (a redirect loop)");
});

// ---- lc48: the "clear all" button (spec docs/superpowers/specs/2026-12-14-clear-activity-design.md) ----
// Same filtering rules as above: a foreign row of a real session may arrive at any time, so rows are matched by throwaway session and counts are computed
// against the server's own list; the exact "empty" and "size 0" checks only apply while the server's list really is empty.

const logFile = (): string => join(h.home, ".local", "share", "herdr-webui", "activity", "events.jsonl");
/** The lines of events.jsonl (read from the file, not from the app). */
const fileLines = (): { seq: number; session?: string }[] => (existsSync(logFile()) ? readFileSync(logFile(), "utf8") : "").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { seq: number; session?: string });
const fileSeqs = (): number[] => fileLines().map((l) => l.seq);
const clearBtn = (page: Page) => page.getByTestId("activity-clear");
const clearText = async (page: Page): Promise<string> => (await clearBtn(page).innerText()).trim();
const tabUrlOf = (t: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`;

/** A fresh throwaway lead that is blocked: one event of that session in the server's log. */
async function leadEvent(): Promise<Throwaway> {
  const t = await h.newSession();
  const probe = await open(); // the app must list the session before the baseline (see waitListed)
  await probe.page.goto(`${h.url}/#/activity`);
  await waitListed(probe.page, t.name);
  await startWorking(t);
  report(t, "blocked");
  await waitEvents(t.name, 1);
  await probe.context.close();
  return t;
}

// After a clear the numbering restarts at 1 (the head 0 resets every online cursor to 0, so one new event must count as ONE): a new event is NOT numbered above the old ones.
test("activity (j): the first tap only arms, the second clears the log on every device at once, and the next event counts as one", async () => {
  const t1 = await h.newSession();
  const A = await open();
  await A.page.goto(`${h.url}/#/activity`);
  await A.page.getByTestId("activity-view").waitFor();
  await waitListed(A.page, t1.name);
  const B = await open();
  await B.page.goto(`${h.url}/#/activity`);
  await B.page.getByTestId("activity-view").waitFor();
  const C = await open(); // not on the Activity view (that would move its cursor): its sidebar count is what the clear must remove
  await C.page.goto(tabUrlOf(h.session));
  await C.page.locator(".main .term-wrap").first().waitFor();
  await waitUntil("C's first head", async () => (await cursorsOf(C.page)).feedSeq !== undefined, 20_000);

  await startWorking(t1);
  report(t1, "blocked");
  await waitRow(A.page, t1.name, "Needs your input");
  await waitRow(B.page, t1.name, "Needs your input");
  await waitUntil("C to count the new event", async () => (await shownCount(C.page)) > 0, 20_000);
  const oldNewest = (await serverList()).newest;
  assert.ok(oldNewest > 0 && fileSeqs().length > 0, "there is something to clear");
  await B.page.evaluate(() => { (window as unknown as { __kept: boolean }).__kept = true; }); // a reload would drop it: B must follow live

  // the first tap only arms
  assert.equal(await clearText(A.page), "clear all");
  await clearBtn(A.page).click();
  assert.equal(await clearText(A.page), "tap again to clear all");
  await sleep(800);
  assert.ok((await viewRows(A.page)).some((r) => r.session === t1.name), "the first tap cleared the view");
  assert.ok(eventsOf((await serverList()).events, t1.name).length > 0, "the first tap cleared the server's log");
  assert.equal(audit("activity_cleared").length, 0, "the first tap sent the clear");

  // the second tap clears
  await clearBtn(A.page).click();
  await A.page.getByTestId("activity-empty").waitFor();
  await B.page.getByTestId("activity-empty").waitFor();
  assert.equal(await B.page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept === true), true, "B reloaded instead of following live");
  if ((await serverList()).events.length === 0) assert.equal(await clearBtn(A.page).count(), 0, "the chip stays on an empty log");
  await waitUntil("the audit line", () => audit("activity_cleared").length === 1, 10_000);
  const after = await serverList();
  assert.deepEqual(eventsOf(after.events, t1.name), [], "the server still holds the old events");
  assert.equal(fileLines().filter((l) => l.session === t1.name).length, 0, "events.jsonl still holds an old line");
  if (after.events.length === 0) assert.equal(statSync(logFile()).size, 0, "events.jsonl is not empty");
  for (const p of [A, B, C]) {
    await waitUntil("the sidebar count to follow the server", async () => (await shownCount(p.page)) === expectedCount(await serverList(), (await cursorsOf(p.page)).badgeSeq), 20_000);
    if ((await serverList()).events.length === 0) assert.equal(await sidebarText(p.page), "activity", "the sidebar still shows a count");
  }

  // the chip is only there while there is something to clear
  if ((await serverList()).events.length === 0) assert.equal(await clearBtn(A.page).count(), 0, "the chip shows on an empty log");

  // a new event afterwards: on both open views, the same seq, and the unread count of C (cursor above the new seq before the clear) is exactly the new events
  const t2 = await h.newSession();
  await waitListed(A.page, t2.name);
  await startWorking(t2);
  report(t2, "blocked");
  const rowsA = await waitRow(A.page, t2.name, "Needs your input");
  const rowsB = await waitRow(B.page, t2.name, "Needs your input");
  const seqA = rowsA.find((r) => r.session === t2.name)!.seq;
  assert.equal(rowsB.find((r) => r.session === t2.name)!.seq, seqA, "the two pages show different seqs");
  assert.ok(fileSeqs().includes(seqA), "the file does not hold the new line");
  assert.equal(fileLines().filter((l) => l.session === t1.name).length, 0, "an old line is back in the file");
  const total = (await serverList()).events.length; // everything in the log was written after the clear: 1 (more only when a foreign lead fired meanwhile)
  assert.ok(total >= 1);
  await waitUntil("C to count exactly the new events", async () => (await shownCount(C.page)) === total, 20_000);
  if (total === 1) assert.equal(await sidebarText(C.page), "activity · 1", "one new event must show as 1, not as the old counter minus the cursor");
  assert.equal((await viewRows(A.page)).filter((r) => r.session === t1.name).length, 0, "an old row came back");
});

test("activity (k): the arming expires after 4 s, and the next single tap only arms again", async () => {
  const t = await leadEvent();
  const A = await open();
  await A.page.goto(`${h.url}/#/activity`);
  await A.page.getByTestId("activity-view").waitFor();
  await waitRow(A.page, t.name, "Needs your input");
  await clearBtn(A.page).click();
  assert.equal(await clearText(A.page), "tap again to clear all");
  await sleep(4600);
  assert.equal(await clearText(A.page), "clear all", "the arming did not expire");
  await clearBtn(A.page).click(); // one tap: arms, never clears
  assert.equal(await clearText(A.page), "tap again to clear all");
  await sleep(1000);
  assert.ok((await viewRows(A.page)).some((r) => r.session === t.name), "a single tap after the expiry cleared the view");
  assert.ok(eventsOf((await serverList()).events, t.name).length > 0, "a single tap after the expiry cleared the log");
});

test("activity (l): a reload after the clear is empty, and the stored cursor does not miscount the next event", async () => {
  const t = await leadEvent();
  const P = await open();
  await P.page.goto(`${h.url}/#/activity`); // the chip lives on the Activity view
  await P.page.getByTestId("activity-view").waitFor();
  await waitRow(P.page, t.name, "Needs your input");
  const before = audit("activity_cleared").length;
  await clearBtn(P.page).click();
  await clearBtn(P.page).click();
  await waitUntil("the clear", () => audit("activity_cleared").length === before + 1, 10_000);
  await P.page.reload(); // still on the Activity view
  await P.page.getByTestId("activity-view").waitFor();
  const list = await serverList();
  assert.deepEqual(eventsOf(list.events, t.name), [], "the server's log still holds the old event");
  if (list.events.length === 0) await P.page.getByTestId("activity-empty").waitFor(); // the server log is empty: so is the view after a reload
  assert.equal((await viewRows(P.page)).filter((r) => r.session === t.name).length, 0, "the reloaded view shows the old row");

  // the cursor is above the server's (restarted) newest: only the NEW event may count
  await P.page.goto(tabUrlOf(h.session));
  await P.page.locator(".main .term-wrap").first().waitFor();
  await sleep(1000);
  const newestBefore = (await serverList()).newest;
  const t2 = await h.newSession();
  await waitListed(P.page, t2.name);
  await startWorking(t2);
  report(t2, "blocked");
  await waitEvents(t2.name, 1);
  const fresh = (await serverList()).events.filter((e) => e.seq > newestBefore).length; // the number of new events (1; more only when a foreign lead fired meanwhile)
  assert.ok(fresh >= 1);
  await waitUntil("the unread count to equal the new events", async () => (await shownCount(P.page)) === fresh, 20_000);
  assert.equal(await shownCount(P.page), fresh, "the count is not the number of new events");
  if (fresh === 1) assert.equal(await sidebarText(P.page), "activity · 1");
});

test("activity (m): on a 390 px phone the chip is reachable in the Activity header and the header does not overflow", async () => {
  const t = await leadEvent();
  const P = await open(PHONE);
  await P.page.goto(`${h.url}/#/activity`);
  await P.page.getByTestId("activity-view").waitFor();
  await waitRow(P.page, t.name, "Needs your input");
  const measure = () => P.page.evaluate(() => {
    const b = document.querySelector('[data-testid="activity-clear"]') as HTMLElement;
    const head = b.closest(".activity-head") as HTMLElement;
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { hit: hit === b || b.contains(hit), left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, headOverflow: head.scrollWidth - head.clientWidth, height: r.height, text: b.textContent?.trim() };
  });
  for (const armed of [false, true]) {
    if (armed) await clearBtn(P.page).click(); // the longer text "tap again to clear all" must fit as well
    await sleep(300);
    const m = await measure();
    assert.equal(m.text, armed ? "tap again to clear all" : "clear all");
    assert.equal(m.hit, true, `the chip is covered or clipped (armed=${armed})`);
    assert.ok(m.left >= 0 && m.right <= m.vw && m.top >= 0 && m.bottom <= m.vh, `the chip is outside the viewport: ${JSON.stringify(m)}`);
    assert.ok(m.height >= 30, `the tap target is too small: ${m.height}px`);
    assert.ok(m.headOverflow <= 0, `the header overflows horizontally by ${m.headOverflow}px (armed=${armed})`);
  }
});

// (h) stays last: its second harness's stop() sweeps EVERY throwaway session of this run (same run id), h.session included.
test("activity (h): without push there is no feed, no crash and no count", async () => {
  hNoPush = await startHarness(); // no pushSubject: the notifier does not exist at all
  try {
    const ctx = await hNoPush.browser.newContext({ viewport: DESKTOP, storageState: await hNoPush.storageState() });
    contexts.push(ctx);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${hNoPush.url}/#/activity`);
    await page.getByTestId("activity-view").waitFor();
    await page.getByTestId("activity-empty").waitFor({ timeout: 20_000 });
    // the app only asks the server for the push state when the Settings row does it: then the empty text names it
    await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor();
    await openSettingsTab(page, "alerts"); // the push row is on the Alerts tab [lc46]
    await waitUntil("the push row to say unavailable", async () => (await page.getByTestId("push-status").innerText().catch(() => "")) === pushRowView("unavailable").text, 20_000);
    await page.getByTestId("settings-close").click();
    await page.getByTestId("settings-panel").waitFor({ state: "detached" });
    await waitUntil("the empty text to name the push", async () => (await page.getByTestId("activity-empty").innerText()).includes("Needs push to be set up"), 20_000);
    const empty = await page.getByTestId("activity-empty").innerText();
    assert.match(empty, /^Nothing yet\./, `the empty state is "${empty}"`);
    assert.match(empty, /\(Needs push to be set up\.\)/, `the empty state does not name the missing push: "${empty}"`);
    const text = (await page.getByTestId("activity-open").innerText()).trim();
    assert.equal(text, "activity", `the sidebar row shows "${text}"`);
    assert.deepEqual(errors, [], "the page raised an error");
  } finally {
    await hNoPush.stop();
    hNoPush = undefined;
  }
});
