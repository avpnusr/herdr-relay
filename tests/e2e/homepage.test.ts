// E2E of Home [lc130]: 0, 1 and 50 sessions, one tap into a session, Back restoring filter and scroll, no terminal or
// per-session work subscription from Home, the real server's needs push (questions, results, an unreadable session),
// diagnostics lost then the connection lost, and the 360 px phone layout.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BrowserContext } from "playwright-core";
import type { QueueEvent } from "../../src/shared/queue.ts";
import { appendQueue } from "../../src/server/queuefile.ts";
import { cspViolations, startHarness, waitUntil, type Harness, type Problems } from "./harness.ts";
import { attachHomeFixture, makeHomeFixture, type HomeFixture } from "./homefixture.ts";
import { queueDir } from "./roomteamfixture.ts";
import { installWsFault, type WsFault } from "./wsfault.ts";

const DESKTOP = { width: 1400, height: 600 };
const PHONE = { width: 360, height: 740 };

let h: Harness;
let piDir = "";
let oldPiDir: string | undefined;
before(async () => {
  piDir = mkdtempSync(join(tmpdir(), "hw-homepage-pi-"));
  oldPiDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = piDir;
  h = await startHarness();
});
after(async () => {
  await h?.stop();
  if (oldPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldPiDir;
  if (piDir !== "") rmSync(piDir, { recursive: true, force: true });
});
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

async function openHome(o: { size?: { width: number; height: number }; touch?: boolean; fx?: HomeFixture } = {}) {
  const size = o.size ?? DESKTOP;
  const context = await h.browser.newContext({
    viewport: size, storageState: await h.storageState(),
    ...(o.touch === true ? { hasTouch: true, isMobile: true } : {}),
  });
  contexts.push(context);
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  page.on("console", (m) => {
    if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text());
  });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  const fault = o.fx === undefined ? await installWsFault(page) : await attachHomeFixture(page, o.fx);
  return { context, page, fault, problems };
}

const hashOf = (page: import("playwright-core").Page): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash));
const textOf = async (loc: import("playwright-core").Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();

/** Home only reads: no terminal stream, no session start/new, no prompt, no per-session work.sub; one needs.sub per visit. */
function assertHomeQuiet(fault: WsFault, needsSubs = 1): void {
  const forbidden = fault.sent.filter((m) =>
    m.t === "term.open" || m.t === "session.start" || m.t === "session.new" || m.t === "pane.prompt" || m.t === "work.sub");
  assert.deepEqual(forbidden, [], "Home sends no term.open, session.start, session.new, pane.prompt or per-session work.sub");
  assert.equal(fault.sent.filter((m) => m.t === "needs.sub").length, needsSubs, `${needsSubs} needs.sub for the Home visit${needsSubs === 1 ? "" : "s"}`);
}

async function quiet(page: import("playwright-core").Page, problems: Problems): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
}

test("homepage (1): no sessions on the host: Home says so, offers setup and sends no stream or work subscription", async () => {
  const fx = makeHomeFixture({ count: 0 });
  const { page, fault, problems } = await openHome({ fx });
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await page.getByText("No herdr sessions on this host.").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("home-row").count(), 0);
  await waitUntil("the chip to count 0", async () => /All 0/.test(await textOf(page.getByTestId("home-chip-all"))), 10_000);
  assert.equal(await page.locator('a[href="#/setup"]').count(), 1, "offers provider setup");
  await waitUntil("the one needs.sub", () => fault.sent.filter((m) => m.t === "needs.sub").length === 1, 10_000);
  assertHomeQuiet(fault);
  await quiet(page, problems);
});

test("homepage (2): one real session: all clear hides Needs you, the old line is gone, one tap opens its room", async () => {
  const { page, fault, problems } = await openHome();
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  const row = page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`);
  await row.waitFor({ state: "visible" });
  await waitUntil("the needs answer: chip 0 and Needs you hidden", async () => {
    const chip = await textOf(page.getByTestId("home-chip-needs"));
    const hidden = (await page.locator('section[aria-label="Needs you"]').count()) === 0;
    return / 0$/.test(chip) && hidden;
  }, 20_000);
  const body = await textOf(page.getByTestId("home-page"));
  assert.doesNotMatch(body, /not checked here yet/i, "the old pending line is gone");
  assert.equal(await page.getByTestId("home-need").count(), 0);
  assertHomeQuiet(fault);
  await row.getByTestId("home-open").click();
  await waitUntil("the room route after one tap", async () => (await hashOf(page)) === `#/s/${h.session.name}/room`, 15_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await quiet(page, problems);
});

test("homepage (3): 50 sessions: one tap, and Back restores the filter and the scroll position", async () => {
  const fx = makeHomeFixture({ count: 50 });
  const { page, fault, problems } = await openHome({ fx });
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await waitUntil("50 rows", async () => (await page.getByTestId("home-row").count()) === 50, 20_000);
  assert.match(await textOf(page.getByTestId("home-chip-all")), /All 50/);
  assertHomeQuiet(fault);

  await page.getByTestId("home-chip-running").click();
  await waitUntil("the running filter", async () => (await page.getByTestId("home-row").count()) === 13, 10_000);
  const box = page.getByTestId("home-page");
  const max = await box.evaluate((el) => { el.scrollTop = el.scrollHeight; const m = el.scrollTop; el.scrollTop = 0; return m; });
  assert.ok(max >= 120, `the filtered list scrolls (max scroll ${max})`);
  await box.evaluate((el) => { el.scrollTop = 300; el.dispatchEvent(new Event("scroll", { bubbles: true })); });
  await waitUntil("the scroll saved", async () => (await box.evaluate((el) => el.scrollTop)) === 300, 5_000);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

  // tap a row that is fully inside the scrolled viewport, so the browser click does not move the list first
  const first = await box.evaluate((el) => {
    const view = el.getBoundingClientRect();
    for (const row of el.querySelectorAll<HTMLElement>('[data-testid="home-row"]')) {
      const r = row.getBoundingClientRect();
      if (r.top >= view.top && r.bottom <= view.bottom) return row.dataset.session ?? null;
    }
    return null;
  });
  assert.ok(first !== null, "a row is visible at the saved scroll position");
  assert.equal(await box.evaluate((el) => el.scrollTop), 300, "the list did not move before the tap");
  await page.locator(`[data-testid="home-row"][data-session="${first}"] [data-testid="home-open"]`).click();
  await waitUntil("the room route after one tap", async () => (await hashOf(page)) === `#/s/${first}/room`, 15_000);

  await page.goBack();
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await waitUntil("the running filter restored", async () => (await page.getByTestId("home-chip-running").getAttribute("aria-pressed")) === "true", 10_000);
  assert.equal(await page.getByTestId("home-row").count(), 13, "the filter is still applied");
  await waitUntil("the scroll restored", async () => (await page.getByTestId("home-page").evaluate((el) => el.scrollTop)) === 300, 10_000);
  await quiet(page, problems);
});

test("homepage (4): diagnostics lost, then the connection lost: the last list stays, nothing is started and Home recovers", async () => {
  const { page, fault, problems } = await openHome();
  fault.drop("diag");
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`).waitFor({ state: "visible" });
  await waitUntil("the diagnostics no answer", async () => /No answer: the server is probably older than this app\./.test(await textOf(page.getByTestId("home-page"))), 15_000);
  assert.equal((await textOf(page.getByTestId("home-verdict"))).startsWith("Unknown"), true, "no reading: the verdict is Unknown");

  await fault.down();
  await page.getByTestId("home-stale").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await textOf(page.getByTestId("home-stale")), "Connection lost. This is the last list received.");
  assert.equal(await page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`).count(), 1, "the last list stays");
  const body = await textOf(page.getByTestId("home-page"));
  assert.match(body, /No connection/);
  assert.match(body, /Connection Lost/);
  assert.doesNotMatch(body, /No agent is blocked and nothing waits\./, "stale data is not shown as an all-clear");
  assert.match(body, /Nothing was waiting when the connection was lost\./, "the stale state is marked as past");
  assert.doesNotMatch(body, /not checked here yet/i);
  assertHomeQuiet(fault, 1);

  // restore diagnostics and the connection: Home reconnects, resubscribes for needs and asks diagnostics again
  fault.allow("diag");
  fault.up();
  await waitUntil("Home back online", async () => (await page.getByTestId("home-stale").count()) === 0, 20_000);
  await waitUntil("a fresh diagnostics reading", async () => {
    const verdict = await textOf(page.getByTestId("home-verdict"));
    const home = await textOf(page.getByTestId("home-page"));
    return !verdict.startsWith("Unknown") && !/No answer:/.test(home);
  }, 20_000);
  const recovered = await textOf(page.getByTestId("home-page"));
  assert.doesNotMatch(recovered, /No connection/, "the connection is back");
  assert.doesNotMatch(recovered, /Connection lost\./, "the stale hint is gone");
  assert.equal(await page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`).count(), 1, "the list stays");
  await waitUntil("the Needs you section hidden again", async () => (await page.locator('section[aria-label="Needs you"]').count()) === 0, 20_000);
  assertHomeQuiet(fault, 2);
  await quiet(page, problems);
});

test("homepage (5): real server needs push: question and result items arrive, an unreadable session is not an all-clear", async () => {
  const bad = await h.newSession();
  const qdir = queueDir(h);
  // a directory where the session's queue log belongs: readQueue refuses it, so the server reports state "unreadable"
  mkdirSync(join(qdir, `${bad.name}.jsonl`), { recursive: true, mode: 0o700 });
  const { page, fault, problems } = await openHome();
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-testid="home-row"][data-session="${bad.name}"]`).waitFor({ state: "visible" });
  const section = page.locator('section[aria-label="Needs you"]');
  await waitUntil("the unreadable session counted", async () => /Could not check 1 session\. This is not an all-clear\./.test(await textOf(section)), 20_000);
  assert.equal(await page.getByTestId("home-need").count(), 0, "nothing waits yet");
  assertHomeQuiet(fault);

  const dir = realpathSync(h.session.cwd);
  const brief = join(dir, ".herdr-team", "briefs", "wready01.md");
  mkdirSync(dirname(brief), { recursive: true, mode: 0o700 });
  writeFileSync(brief, "# Ready\n", { mode: 0o600 });
  const now = Date.now();
  const events: QueueEvent[] = [
    { t: "ask", id: "1111aaaa", text: "Which palette?", task: "wask0001", dir, ts: now - 60_000 },
    { t: "add", id: "aaaa0001", worker: "backend", brief, task: "wready01", dir, by: "lead", ts: now - 5_000, title: "Ready result", approval: true },
    { t: "sent", id: "aaaa0001", ts: now - 4_000 },
    { t: "done", task: "wready01", worker: "backend", by: "worker", ts: now - 2_000 },
  ];
  for (const ev of events) assert.equal(appendQueue(qdir, h.session.name, ev), "ok", `${ev.t} appended`);

  const needs = page.getByTestId("home-need");
  await waitUntil("the question and result items pushed", async () => (await needs.count()) === 2, 25_000);
  const items = await needs.allInnerTexts();
  assert.match(items[0]!.replace(/\s+/g, " "), /1 question/);
  assert.match(items[1]!.replace(/\s+/g, " "), /1 result to review/);
  assert.equal(items.some((t) => t.includes("Which palette?")), false, "question text is never copied into the Home payload");
  const row = await textOf(page.locator(`[data-testid="home-row"][data-session="${h.session.name}"]`));
  assert.match(row, /2 waiting/);
  assert.match(await textOf(page.getByTestId("home-chip-needs")), /2\+/, "no exact number while one session could not be read");
  assert.match(await textOf(section), /Could not check 1 session\. This is not an all-clear\./);
  assert.doesNotMatch(await textOf(section), /not checked here yet/i);
  assertHomeQuiet(fault);
  // leave the real-server state clean for any other test in this file: no queued items, no unreadable log
  rmSync(join(qdir, `${h.session.name}.jsonl`), { force: true });
  rmSync(join(qdir, `${bad.name}.jsonl`), { recursive: true, force: true });
  await quiet(page, problems);
});

test("homepage (6): 360 px phone: no overflow, tap targets at least 44 px, health and spend folded, verdict visible", async () => {
  const fx = makeHomeFixture({ count: 50 });
  const { page, fault, problems } = await openHome({ size: PHONE, touch: true, fx });
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await waitUntil("50 rows", async () => (await page.getByTestId("home-row").count()) === 50, 20_000);
  const m = await page.evaluate(() => {
    const root = document.documentElement;
    const home = document.querySelector<HTMLElement>('[data-testid="home-page"]')!;
    const health = document.querySelector<HTMLDetailsElement>("details.home-health");
    const spend = document.querySelector<HTMLDetailsElement>("details.home-spend");
    const verdict = document.querySelector<HTMLElement>('[data-testid="home-verdict"]');
    const small: { what: string; h: number }[] = [];
    for (const el of home.querySelectorAll<HTMLElement>("a[href], button, summary, input")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.height < 43.5) small.push({ what: `${el.tagName.toLowerCase()}[${el.dataset.testid ?? el.className}]`, h: Math.round(r.height * 10) / 10 });
    }
    return {
      docWidth: root.scrollWidth, viewWidth: root.clientWidth,
      homeWidth: home.scrollWidth, homeClient: home.clientWidth,
      healthTag: health?.tagName ?? null, healthOpen: health?.open ?? null,
      spendTag: spend?.tagName ?? null, spendOpen: spend?.open ?? null,
      verdictVisible: verdict !== null && verdict.getBoundingClientRect().height > 0 && (verdict.innerText.trim().length > 0),
      small,
    };
  });
  assert.ok(m.docWidth <= m.viewWidth + 1, `no page overflow (${m.docWidth} > ${m.viewWidth})`);
  assert.ok(m.homeWidth <= m.homeClient + 1, `no Home overflow (${m.homeWidth} > ${m.homeClient})`);
  assert.equal(m.healthTag, "DETAILS");
  assert.equal(m.healthOpen, false, "health starts folded on a phone");
  assert.equal(m.spendTag, "DETAILS");
  assert.equal(m.spendOpen, false, "spend starts folded on a phone");
  assert.equal(m.verdictVisible, true, "the verdict stays visible in the folded summary");
  assert.deepEqual(m.small, [], "every visible tap target is at least 44 px high");
  assert.doesNotMatch(await textOf(page.getByTestId("home-page")), /not checked here yet/i);
  await waitUntil("the one needs.sub", () => fault.sent.filter((m) => m.t === "needs.sub").length === 1, 10_000);
  assertHomeQuiet(fault);
  await quiet(page, problems);
});
