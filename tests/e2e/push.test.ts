// E2E for push notifications.
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*). Chromium cannot receive a real push here, so the
// page gets stubs (an init script): a fake `Notification` and a fake `ServiceWorkerRegistration.pushManager`. The fake subscription
// has a valid-looking endpoint on an allowlisted host but a p256dh that is NOT a curve point, so the server's sender fails in the
// encryption step, before any request is made: no traffic leaves the host. The stub keeps its state (the subscription, the calls) in
// sessionStorage, so it survives a reload like a real browser subscription does.
//
// Not testable here (spec "Testing"): real APNs/FCM delivery, the iOS permission prompt, iOS suspend timing, Focus modes.
// Two harnesses run one after the other (they share RUN_ID and stop() sweeps the run's throwaways): the default one (no https origin,
// no pushSubject: push unavailable) first, then one with a pushSubject.
// Caveat: the app lists the REAL sessions of the host and the notifier watches their leads too; a real lead finishing inside a window
// below can add a `push_sent` (failed:1 against the fake key). The "no push_sent" window therefore retries once.
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { pushRowView } from "../../web/src/pushview.ts";
import { cspViolations, login, openPage, openPane, openSettingsTab, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness, type WsLog } from "./harness.ts";

const contexts: BrowserContext[] = [];
let h2: Harness | undefined;
after(async () => { await h2?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the browser stubs ------------------------------------------------------------------------------------------------------

interface StubArg { mode: "stub" | "nopush" | "ios"; permission: string; focus: boolean }
/** Runs in the page before any script of the app (addInitScript): keep it self-contained. */
const initStub = (m: StubArg): void => {
  const w = window as any;
  if (m.focus) Document.prototype.hasFocus = () => true; // headless focus is not guaranteed; the view reporter only reports a focused page
  if (m.mode === "ios") {
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" });
  }
  if (m.mode !== "stub") { delete w.PushManager; return; } // no PushManager: what an iOS Safari tab (or an old browser) looks like
  const KEY = "__e2e";
  const read = () => JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? { permission: m.permission, order: [], subscribes: [], unsubscribes: 0, sub: null };
  const write = (s: unknown) => sessionStorage.setItem(KEY, JSON.stringify(s));
  write(read());
  const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  class FakeNotification {
    static get permission() { return read().permission; }
    static requestPermission() {
      const s = read();
      s.order.push("requestPermission");
      if (s.permission === "default") s.permission = "granted";
      write(s);
      return Promise.resolve(s.permission);
    }
  }
  Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: FakeNotification });
  Object.defineProperty(window, "PushManager", { configurable: true, writable: true, value: function PushManager() {} });
  const wrap = (rec: { endpoint: string; p256dh: string; auth: string }) => ({
    endpoint: rec.endpoint,
    toJSON: () => ({ endpoint: rec.endpoint, keys: { p256dh: rec.p256dh, auth: rec.auth } }),
    unsubscribe: async () => { const s = read(); s.order.push("unsubscribe"); s.unsubscribes += 1; s.sub = null; write(s); return true; },
  });
  const manager = {
    getSubscription: async () => { const s = read(); return s.sub ? wrap(s.sub) : null; },
    subscribe: async (o: { userVisibleOnly: boolean; applicationServerKey: ArrayBuffer | Uint8Array }) => {
      const s = read();
      s.order.push("subscribe");
      s.subscribes.push({ userVisibleOnly: o.userVisibleOnly, keyLength: o.applicationServerKey.byteLength });
      const zeros = new Uint8Array(65); zeros[0] = 4; // 0x04 + 64 zero bytes: 87 base64url chars, not a curve point
      const rec = {
        endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${Math.random().toString(36).slice(2)}`,
        p256dh: b64u(zeros),
        auth: b64u(crypto.getRandomValues(new Uint8Array(16))),
      };
      s.sub = rec;
      write(s);
      return wrap(rec);
    },
  };
  Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { configurable: true, get: () => manager });
};

interface StubState { permission: string; order: string[]; subscribes: { userVisibleOnly: boolean; keyLength: number }[]; unsubscribes: number; sub: { endpoint: string; p256dh: string; auth: string } | null }
const stubState = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("__e2e") ?? "null") as StubState | null);

/** Pretends the page went to the background: what a phone does when the owner switches app (the view reporter listens to visibilitychange). */
const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  document.dispatchEvent(new Event("visibilitychange"));
});

async function open(h: Harness, mode: "stub" | "nopush" | "ios", opts: { permission?: string; focus?: boolean } = {}) {
  const p = await openPage(h, true, { width: 1100, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  await p.context.addInitScript(initStub, { mode, permission: opts.permission ?? "granted", focus: opts.focus ?? false });
  const log = trackWs(p.page);
  return { ...p, log };
}

// ---- helpers ----------------------------------------------------------------------------------------------------------------

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const received = (log: WsLog, t: string) => log.received.filter((m) => m.t === t);
/** The newest `view` the page sent: `{t:"view"}` alone means "looking at nothing". */
const lastView = (log: WsLog) => sent(log, "view").at(-1);
const isEmptyView = (m: Record<string, unknown> | undefined): boolean => m !== undefined && Object.keys(m).length === 1;
const panel = (page: Page) => page.getByTestId("settings-panel");
const status = (page: Page) => page.getByTestId("push-status");

const openSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-open").click();
  await panel(page).waitFor({ state: "visible" });
  await openSettingsTab(page, "alerts"); // the push row is on the Alerts tab (the panel opens on Look) [lc46]
};
const closeSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-close").click();
  await panel(page).waitFor({ state: "detached" });
};
/** The row has loaded the registration and asked the server (prepare() sends push.sub once the service worker is ready). */
const settingsReady = async (page: Page, log: WsLog, asked = 1): Promise<void> => {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await waitUntil("the row to ask the server (push.sub)", () => sent(log, "push.sub").length >= asked && received(log, "push.state").length >= asked, 15_000);
};
const waitStatus = (page: Page, ui: Parameters<typeof pushRowView>[0]) =>
  waitUntil(`the Notifications row to say ${ui}`, async () => (await status(page).innerText().catch(() => "")) === pushRowView(ui).text, 15_000);

/** One JSON object per audit line of the app's log with this event. */
const audit = (h: Harness, event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });

const storedSubs = (h: Harness): { endpoint: string }[] => {
  const file = join(h.configDir, "push.json");
  return existsSync(file) ? ((JSON.parse(readFileSync(file, "utf8")) as { subs?: { endpoint: string }[] }).subs ?? []) : [];
};
/** Removes every stored subscription through a raw connection: each test leaves the shared store empty. */
async function purge(h: Harness): Promise<void> {
  const subs = storedSubs(h);
  if (subs.length === 0) return;
  const c = await rawClient(h);
  try {
    for (const s of subs) c.send({ t: "push.remove", endpoint: s.endpoint });
    await waitUntil("push.json to be empty", () => storedSubs(h).length === 0, 10_000);
  } finally { c.close(); }
}

const secondHarness = async (): Promise<Harness> => (h2 ??= await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" }, settingsFile: JSON.stringify({ palette: "dark", alertDelay: "0" }) /* "Right away": the default 2 min delay would outlast the test */ }));

/** Taps Off -> On and waits until the row says On. */
async function turnOn(page: Page, log: WsLog): Promise<void> {
  await waitStatus(page, "off");
  await page.getByTestId("push-toggle").click();
  await waitStatus(page, "on");
  await waitUntil("the server to confirm the subscription", () => received(log, "push.state").some((m) => m.subscribed === true), 10_000);
}

// ---- (a) unavailable -------------------------------------------------------------------------------------------------------

test("push (a): no https origin and no pushSubject -> Settings says unavailable and nothing can be added", async () => {
  const h1 = await startHarness();
  try {
    const { page, log } = await open(h1, "stub");
    await h1.openWorkspace(page, h1.session);
    await openSettings(page);
    await settingsReady(page, log);
    await waitStatus(page, "unavailable");
    assert.ok(received(log, "push.state").some((m) => m.available === false), "the server said push.state {available:false}");
    assert.equal(received(log, "push.state").some((m) => m.publicKey !== undefined), false, "no VAPID key is offered");
    assert.equal(await page.getByTestId("push-toggle").isDisabled(), true, "the switch is disabled");
    assert.equal(await page.getByTestId("push-test").count(), 0, "no test button");
    assert.equal(sent(log, "push.add").length, 0, "nothing was added");
    assert.equal((await stubState(page))?.subscribes.length, 0, "the browser was never asked to subscribe");
    assert.ok(h1.serverLog().includes('"push_unavailable"'), "the journal says push is unavailable (once, at start)");
  } finally {
    await h1.stop();
  }
});

// ---- (b) the other states ---------------------------------------------------------------------------------------------------

test("push (b): unsupported, needs-install and denied states", async () => {
  const h = await secondHarness();
  // no PushManager: unsupported
  const a = await open(h, "nopush");
  await h.openWorkspace(a.page, h.session);
  await openSettings(a.page);
  await waitStatus(a.page, "unsupported");
  assert.equal(await a.page.getByTestId("push-toggle").isDisabled(), true);
  // an iPhone that is not installed: needs-install wins over unsupported (an iOS tab has no PushManager either)
  const b = await open(h, "ios");
  await h.openWorkspace(b.page, h.session);
  await openSettings(b.page);
  await waitStatus(b.page, "needs-install");
  assert.notEqual(await status(b.page).innerText(), pushRowView("unsupported").text);
  assert.equal(await b.page.getByTestId("push-toggle").isDisabled(), true);
  // permission denied
  const c = await open(h, "stub", { permission: "denied" });
  await h.openWorkspace(c.page, h.session);
  await openSettings(c.page);
  await settingsReady(c.page, c.log);
  await waitStatus(c.page, "denied");
  assert.equal(await c.page.getByTestId("push-toggle").isDisabled(), true);
  assert.equal(sent(c.log, "push.add").length, 0);
  assert.equal((await stubState(c.page))?.subscribes.length, 0);
});

// ---- (c) the subscribe flow --------------------------------------------------------------------------------------------------

test("push (c): subscribe, reload, switch off, subscribe again, test button", async () => {
  const h = await secondHarness();
  try {
    const { page, log } = await open(h, "stub");
    await h.openWorkspace(page, h.session);
    await openSettings(page);
    await settingsReady(page, log);
    assert.equal(received(log, "push.state").at(-1)?.available, true, "push is available with a pushSubject");
    assert.equal(typeof received(log, "push.state").at(-1)?.publicKey, "string", "the VAPID public key is offered");

    await turnOn(page, log);
    const adds = sent(log, "push.add");
    assert.equal(adds.length, 1, "exactly one push.add");
    assert.equal(String(adds[0].p256dh).length, 87);
    assert.equal(String(adds[0].auth).length, 22);
    assert.ok(String(adds[0].endpoint).startsWith("https://fcm.googleapis.com/fcm/send/e2e-"));
    let st = (await stubState(page))!;
    assert.deepEqual(st.subscribes, [{ userVisibleOnly: true, keyLength: 65 }], "userVisibleOnly and a 65-byte application server key");
    assert.deepEqual(st.order, ["requestPermission", "subscribe"], "the permission was requested before subscribing");
    assert.equal(storedSubs(h).length, 1, "the server stored it");
    const endpoint = st.sub!.endpoint;

    // a reload keeps it On (browser subscription + server both know it)
    await page.reload();
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    await openSettings(page);
    await waitStatus(page, "on");
    assert.equal((await stubState(page))!.subscribes.length, 1, "no second subscribe after the reload");

    // switch off: push.remove first, then the local unsubscribe
    const before = log.sent.length;
    await page.getByTestId("push-toggle").click();
    await waitStatus(page, "off");
    await waitUntil("the browser to unsubscribe", async () => (await stubState(page))!.unsubscribes === 1, 10_000);
    const afterOff = log.sent.slice(before).filter((m) => m.t === "push.remove");
    assert.equal(afterOff.length, 1);
    assert.equal(afterOff[0].endpoint, endpoint);
    assert.deepEqual((await stubState(page))!.order.slice(-1), ["unsubscribe"]);
    await waitUntil("the server to forget it", () => storedSubs(h).length === 0, 10_000);

    // subscribe again, then the test button: one push.test; the fake key cannot be delivered, so the row reports the failure
    await page.getByTestId("push-toggle").click();
    await waitStatus(page, "on");
    st = (await stubState(page))!;
    assert.equal(st.subscribes.length, 2);
    const tests = sent(log, "push.test").length;
    await page.getByTestId("push-test").click();
    await waitUntil("one push.test", () => sent(log, "push.test").length === tests + 1, 10_000);
    assert.equal(sent(log, "push.test").at(-1)?.endpoint, st.sub!.endpoint);
    await waitUntil("the failure answer", () => received(log, "error").some((m) => m.ref === "push" && m.code === "failed"), 10_000);
    await waitStatus(page, "error"); // belongs to the row, not to the page: no banner
    assert.equal(await page.locator(".banner").count(), 0, "no page banner");
    await waitUntil("the test alert in the journal", () => audit(h, "push_sent").some((o) => o.kind === "test" && o.devices === 1 && o.failed === 1), 10_000);

    // the test cooldown is server-wide (e841892): another connection's push.test right after the page's is refused with `limit`
    const c = await rawClient(h);
    try {
      c.send({ t: "push.test", endpoint: st.sub!.endpoint });
      await waitUntil("the raw test refused", () => c.msgs.some((m) => m.t === "error" && m.ref === "push" && m.code === "limit"), 10_000);
    } finally { c.close(); }

    assert.deepEqual(await cspViolations(page), [], "no CSP violation");
    const log2 = h.serverLog();
    assert.equal(log2.includes(endpoint) || log2.includes(st.sub!.endpoint), false, "the journal never contains an endpoint");
    assert.equal(log2.includes(st.sub!.auth) || log2.includes(st.sub!.p256dh), false, "the journal never contains a key");
  } finally {
    await purge(h);
  }
});

test("push (c2): logout-all leaves the device off: no auto re-subscribe, push.json empty", async () => {
  const h = await secondHarness();
  try {
    const { page, log } = await open(h, "stub");
    await h.openWorkspace(page, h.session);
    await openSettings(page);
    await settingsReady(page, log);
    await turnOn(page, log);
    assert.equal(storedSubs(h).length, 1);
    await closeSettings(page);

    // [lc67 C1] the logout buttons live in the sidebar's account menu now
    await page.getByTestId("side-account").click();
    await page.getByTestId("side-logout-all").click();
    await page.getByLabel("Token").waitFor({ timeout: 15_000 }); // back at the login form
    h.invalidateState(); // the cached login of the harness is dead now
    await waitUntil("push.json to be empty", () => storedSubs(h).length === 0, 10_000);

    await login(h, page);
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    await openSettings(page);
    await waitUntil("the row to ask the server again", () => sent(log, "push.sub").length >= 2, 15_000);
    await waitStatus(page, "off");
    const st = (await stubState(page))!;
    assert.equal(sent(log, "push.add").length, 1, "no new push.add after the login");
    assert.equal(st.subscribes.length, 1, "no new browser subscribe call");
    assert.equal(st.sub, null, "the browser subscription is gone");
    assert.equal(st.unsubscribes, 1);
    assert.equal(storedSubs(h).length, 0, "push.json is empty");
  } finally {
    h.invalidateState();
    await purge(h);
  }
});

// ---- (d) the alert path and (e) view frames ----------------------------------------------------------------------------------

/** A lead agent reports through herdr's own CLI, like pi's herdr extension does. */
const report = (h: Harness, state: "working" | "idle"): string =>
  h.session.herdr("pane", "report-agent", h.session.pane, "--source", "e2e-push", "--agent", "pi", "--state", state);

const tabRoute = (h: Harness) => ({ session: h.session.name, tab: h.session.tab });

test("push (d): alert path: dropped while the lead's tab is viewed, sent once the page is hidden", async () => {
  const h = await secondHarness();
  try {
    const { page, log } = await open(h, "stub", { focus: true });
    await openPane(h, page, { fill: "off" }); // the throwaway's tab route
    await openSettings(page);
    await settingsReady(page, log);
    await turnOn(page, log);
    await closeSettings(page);
    const st = (await stubState(page))!;
    const click = () => page.mouse.click(700, 400); // activity: a view is only reported for an owner who interacted in the last 60 s

    // 1. viewing: working -> idle is dropped with why:"viewing" and nothing is sent
    let viewed = false;
    for (let attempt = 0; attempt < 2 && !viewed; attempt++) { // retry once: a REAL lead finishing meanwhile adds a foreign push_sent (see the file header)
      await click();
      await waitUntil("the page to report the lead's tab", () => sent(log, "view").some((m) => m.session === tabRoute(h).session && m.tab === tabRoute(h).tab), 10_000);
      const sentBefore = audit(h, "push_sent").length;
      const droppedBefore = audit(h, "push_dropped").filter((o) => o.why === "viewing").length;
      report(h, "working");
      await sleep(1500);
      await click();
      report(h, "idle");
      await waitUntil("push_dropped viewing", () => audit(h, "push_dropped").filter((o) => o.why === "viewing").length === droppedBefore + 1, 12_000);
      await sleep(3000); // no push_sent within the debounce + 3 s
      viewed = audit(h, "push_sent").length === sentBefore;
      if (!viewed && attempt === 1) assert.fail("a push_sent while the lead's tab was viewed (twice in a row)");
    }

    // 2. hidden: the page sends {t:"view"} and the next finish is sent to the one (fake) device
    await hide(page);
    await waitUntil("an empty view", () => isEmptyView(lastView(log)), 10_000);
    const sentBefore = audit(h, "push_sent").length;
    report(h, "working");
    await sleep(1500);
    report(h, "idle");
    await waitUntil("a push_sent finished", () => audit(h, "push_sent").length > sentBefore, 15_000);
    const line = audit(h, "push_sent").slice(sentBefore).find((o) => o.kind === "finished");
    assert.ok(line, "a finished alert was sent");
    assert.equal(line.devices, 1);
    assert.equal(line.ok, 0);
    assert.equal(line.failed, 1, "the fake key cannot be delivered: failed, no network");
    const text = h.serverLog();
    assert.equal(text.includes(st.sub!.endpoint), false, "the journal never contains the endpoint");
    assert.equal(text.includes(st.sub!.p256dh) || text.includes(st.sub!.auth), false, "the journal never contains a key");
  } finally {
    try { h.session.herdr("pane", "release-agent", h.session.pane, "--source", "e2e-push", "--agent", "pi"); } catch { /* the pane is gone: fine */ }
    await purge(h);
  }
});

test("push (e): view frames follow the route and the visibility", async () => {
  const h = await secondHarness();
  const { page, log } = await open(h, "stub", { focus: true });
  await openPane(h, page, { fill: "off" });
  await page.mouse.click(700, 400);
  await waitUntil("a view with the tab", () => sent(log, "view").some((m) => m.session === tabRoute(h).session && m.tab === tabRoute(h).tab && Object.keys(m).length === 3), 10_000);
  const withTab = sent(log, "view").filter((m) => m.session !== undefined);
  assert.ok(withTab.every((m) => m.session === tabRoute(h).session && m.tab === tabRoute(h).tab), "only the lead's tab is ever reported");
  await hide(page);
  await waitUntil("an empty view", () => isEmptyView(lastView(log)), 10_000);
  // visible again and the owner interacts: the tab is reported again
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.mouse.click(700, 400);
  await waitUntil("the tab to be reported again", () => lastView(log)?.tab === tabRoute(h).tab, 10_000);
  // no "off a tab route" step: `#/` and `#/s/<session>` are entry points the shell resolves to a tab route at once (route.ts), so the page never rests on one;
  // the route -> message rule is covered by web/src/viewreport.test.ts
});
