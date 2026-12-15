// E2E for "Today by session" [lc50 T7]: the Quota tab's block that shows every herdr session's share of today's pi spend.
// The app runs with HOME=<h.home> (a TEMP dir), so the scanner reads <h.home>/.pi/agent/sessions and NEVER the real ~/.pi: the pi files are PLANTED there (invented content only).
// The planted files carry the cwd the APP sees on a real pane of the throwaway session, so the directory -> session mapping is really exercised (not faked).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, openPage, openSettingsTab, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness } from "./harness.ts";

const OUT = "/tmp/uilook/out";
const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 390, height: 800 };
const OTHER_CWD = "/nonexistent-lc50/x"; // a directory no herdr session works in: its spend is "Other"

interface Day { totalUsd: number; rows: { names: string[]; usd: number }[]; otherUsd: number; partial: boolean }

let h: Harness;
const contexts: BrowserContext[] = [];
const sessionsRoot = (): string => join(h.home, ".pi", "agent", "sessions");

before(async () => {
  h = await startHarness();
  mkdirSync(OUT, { recursive: true });
  mkdirSync(sessionsRoot(), { recursive: true }); // an empty root: the walk is clean, the answer is not "incomplete"
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// --- the fake pi files ---------------------------------------------------------------------------------------------------------
const iso = (ms: number): string => new Date(ms).toISOString();
const headerLine = (cwd: string, at = Date.now()): string => JSON.stringify({ type: "session", version: 3, id: "lc50", timestamp: iso(at), cwd });
const replyLine = (cost: number, at = Date.now()): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", usage: { cost: { total: cost } } } });
/** A custom (tps) entry that looks like a reply: only its type keeps it out of the sum. */
const customLine = (cost: number, at = Date.now()): string => JSON.stringify({ type: "custom", customType: "tps", timestamp: iso(at), message: { role: "assistant", usage: { cost: { total: cost } } } });

/** Writes one fake pi session file (header + lines) under the sessions root. */
const plant = (dir: string, name: string, lines: string[]): string => {
  const d = join(sessionsRoot(), dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, name);
  writeFileSync(p, `${lines.join("\n")}\n`);
  return p;
};

/** The cwd the APP sees on the throwaway session's pane (the real one: the mapping must really match). */
const appPaneCwd = async (session: string): Promise<string> => {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session });
    let cwd = "";
    await waitUntil(`the app's tree of ${session}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree" && (x as { tree?: { name?: string } }).tree?.name === session).at(-1) as { tree?: { panes?: Record<string, { cwd?: string }> } } | undefined;
      const pane = m?.tree?.panes?.[h.session.pane] ?? (m?.tree?.panes ? Object.values(m.tree.panes)[0] : undefined);
      if (pane?.cwd === undefined || pane.cwd === "") return false;
      cwd = pane.cwd;
      return true;
    }, 20_000);
    return cwd;
  } finally { c.close(); }
};

/** Asks the server until the answer satisfies `ok`: the scanner caches its result for 5 s, so a fresh scan needs a moment. */
const askUntil = async (ok: (day: Day) => boolean, timeout = 45_000): Promise<Day> => {
  const c = await rawClient(h);
  try {
    let seen = 0;
    let last: Day | undefined;
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      c.send({ t: "usage.today" });
      await waitUntil("a usage.day answer", () => c.msgs.filter((x) => x.t === "usage.day").length > seen, 5_000).catch(() => {});
      const frames = c.msgs.filter((x) => x.t === "usage.day");
      if (frames.length > seen) {
        seen = frames.length;
        last = (frames.at(-1) as { day: Day }).day;
        if (ok(last)) return last;
      }
      await sleep(300);
    }
    throw new Error(`the answer never satisfied the condition: ${JSON.stringify(last)}`);
  } finally { c.close(); }
};

// --- the pages ------------------------------------------------------------------------------
async function openDesktop(): Promise<{ page: Page; log: ReturnType<typeof trackWs>; problems: { console: string[]; pageErrors: string[] } }> {
  const { page, context, problems } = await openPage(h, true, DESKTOP);
  contexts.push(context);
  const log = trackWs(page);
  page.setDefaultTimeout(20_000);
  return { page, log, problems };
}

async function openPhone(xlarge: boolean): Promise<{ page: Page; log: ReturnType<typeof trackWs>; problems: string[] }> {
  const context = await h.browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  await guardStreams(context); // the app lists the real sessions of the host: never open a stream to one of them
  const page = await context.newPage();
  contexts.push(context);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  if (xlarge) await context.addInitScript(() => localStorage.setItem("hw.uitext", "xlarge"));
  const log = trackWs(page);
  page.setDefaultTimeout(20_000);
  return { page, log, problems };
}

/** Opens the settings panel (on a phone: through the drawer). */
async function openSettings(page: Page, phone: boolean): Promise<void> {
  await page.goto(`${h.url}/#/`);
  if (phone) {
    await page.getByTestId("drawer-toggle").waitFor({ timeout: 20_000 });
    await page.getByTestId("drawer-toggle").click();
  } else {
    await page.getByTestId("settings-open").waitFor({ timeout: 20_000 });
  }
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
}

/** The percents of the rendered rows, as numbers. */
const percentsOf = async (page: Page): Promise<number[]> =>
  (await page.getByTestId("today-row").locator(".today-pct").allTextContents()).map((t) => Number(t.replace("%", "").trim()));

// --- the cases --------------------------------------------------------------------------------
test("a: nothing planted: the Quota tab shows the block and 'No usage yet today', no rows", async () => {
  const { page, problems } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  await waitUntil("the empty state", async () => ((await page.getByTestId("today-status").textContent()) ?? "").includes("No usage yet today"), 20_000);
  assert.equal(await page.getByTestId("today-row").count(), 0, "no rows without usage");
  assert.deepEqual(problems.pageErrors, []);
});

test("b: two planted files: the session's share, 'Other' last, the percents add up to 100", async () => {
  const cwd = await appPaneCwd(h.session.name);
  plant("proj-a", "2026-12-14T09-00-00_lc50a.jsonl", [headerLine(cwd), replyLine(0.30), replyLine(0.30)]);
  plant("proj-b", "2026-12-14T09-00-00_lc50b.jsonl", [headerLine(OTHER_CWD), replyLine(0.40)]);

  const day = await askUntil((d) => d.rows.length === 1 && d.totalUsd > 0);
  assert.equal(day.totalUsd, 1);
  assert.equal(day.otherUsd, 0.4);
  assert.deepEqual(day.rows, [{ names: [h.session.name], usd: 0.6 }]);
  assert.equal(day.partial, false, "a clean tree is not incomplete");

  const { page, problems } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  await waitUntil("two rows", async () => await page.getByTestId("today-row").count() === 2, 20_000);
  assert.deepEqual(await page.getByTestId("today-row").locator(".today-label").allTextContents(), [h.session.name, "Other"], "the session's row first, 'Other' last");
  const pcts = await percentsOf(page);
  assert.deepEqual(pcts, [60, 40]);
  assert.equal(pcts.reduce((a, b) => a + b, 0), 100, "the shares add up to exactly 100");
  assert.equal(await page.locator('[data-testid="today-usage"] .today-total').textContent(), "$1.00");
  const values = await page.getByTestId("today-row").locator("progress").evaluateAll((els) => els.map((e) => (e as HTMLProgressElement).value));
  assert.deepEqual(values, [60, 40], "the bar carries the percent");
  assert.deepEqual(problems.pageErrors, []);
  await page.getByTestId("today-usage").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/today-desktop.png` });
});

test("c: a yesterday reply, a custom entry, a symlink and a FIFO change nothing", async () => {
  const file = plant("proj-c", "2026-12-14T09-00-00_lc50c.jsonl", [headerLine(OTHER_CWD), replyLine(5.00, Date.now() - 30 * 3600_000), customLine(9.00)]);
  symlinkSync(file, join(sessionsRoot(), "proj-c", "link.jsonl")); // a link is never followed
  spawnSync("mkfifo", [join(sessionsRoot(), "proj-c", "fifo.jsonl")]); // not a regular file

  // the scanner caches its result for 5 s: wait it out, so the next answer comes from a scan that really saw the new files
  await sleep(6500);
  const day = await askUntil((d) => d.totalUsd === 1);
  assert.equal(day.totalUsd, 1, "the old reply and the custom entry are not counted");
  assert.equal(day.otherUsd, 0.4);
  assert.deepEqual(day.rows, [{ names: [h.session.name], usd: 0.6 }]);
  assert.equal(day.partial, false, "the refused files do not make the answer incomplete");

  const { page, problems } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  await waitUntil("the same two rows", async () => await page.getByTestId("today-row").count() === 2, 20_000);
  assert.equal(await page.locator('[data-testid="today-usage"] .today-total').textContent(), "$1.00", "the page still answers the same total");
  assert.deepEqual(problems.pageErrors, [], "the page stays responsive");
});

test("d: a new reply in the planted file shows up (the slow one: the client polls every 30 s)", async () => {
  appendFileSync(join(sessionsRoot(), "proj-a", "2026-12-14T09-00-00_lc50a.jsonl"), `${replyLine(0.40)}\n`);
  const { page, problems } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  await waitUntil("the new total", async () => (await page.locator('[data-testid="today-usage"] .today-total').textContent()) === "$1.40", 45_000);
  assert.deepEqual(await percentsOf(page), [71, 29], "the new share (largest remainder)");
  assert.deepEqual(problems.pageErrors, []);
});

test("e: the block lives only in the Quota tab, and leaving it stops the asks", async () => {
  const { page, log } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  for (const id of ["look", "alerts", "replies", "diagnostics"] as const) {
    await openSettingsTab(page, id);
    assert.equal(await page.getByTestId("today-usage").count(), 0, `the block is not in the ${id} tab`);
  }
  await openSettingsTab(page, "quota");
  await page.getByTestId("today-usage").waitFor({ state: "visible" });
  const asks = (): number => log.sent.filter((m) => m.t === "usage.today").length;
  await openSettingsTab(page, "look"); // leaving the tab unmounts the control
  const before = asks();
  await sleep(32_000); // longer than the 30 s poll: a loop that still ran would ask in this window
  assert.equal(asks(), before, "no new usage.today ask after leaving the Quota tab");
});

for (const xlarge of [false, true]) {
  test(`f: phone 390 px${xlarge ? " at the largest text size" : ""}: no horizontal overflow, every row whole; screenshot`, async () => {
    const { page, problems } = await openPhone(xlarge);
    await openSettings(page, true);
    await openSettingsTab(page, "quota");
    await page.getByTestId("today-usage").waitFor({ state: "visible" });
    await waitUntil("two rows", async () => await page.getByTestId("today-row").count() === 2, 20_000);
    const m = await page.evaluate(() => {
      const el = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!;
      const p = el('[data-testid="settings-panel"]'), u = el('[data-testid="today-usage"]');
      const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="today-row"]')];
      return {
        panel: { sw: p.scrollWidth, cw: p.clientWidth },
        usage: { sw: u.scrollWidth, cw: u.clientWidth },
        rows: rows.map((r) => ({ sw: r.scrollWidth, cw: r.clientWidth, right: Math.round(r.getBoundingClientRect().right) })),
        doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
        vw: window.innerWidth,
      };
    });
    assert.ok(m.panel.sw <= m.panel.cw, `the panel overflows: ${JSON.stringify(m)}`);
    assert.ok(m.usage.sw <= m.usage.cw, `the block overflows: ${JSON.stringify(m)}`);
    assert.ok(m.doc.sw <= m.doc.cw, `the page overflows: ${JSON.stringify(m)}`);
    for (const r of m.rows) {
      assert.ok(r.sw <= r.cw, `a row overflows: ${JSON.stringify(r)}`);
      assert.ok(r.right <= m.vw + 1, `a row is cut off at the right edge: ${JSON.stringify(r)}`);
    }
    assert.deepEqual(problems, [], "nothing on the console");
    await page.getByTestId("today-usage").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/today-phone${xlarge ? "-xlarge" : ""}.png` });
  });
}

test("g: the answer carries names and dollars only: no path", async () => {
  const { page, log } = await openDesktop();
  await openSettings(page, false);
  await openSettingsTab(page, "quota");
  await waitUntil("a usage.day frame", () => log.received.some((m) => m.t === "usage.day"), 20_000);
  const frame = log.received.filter((m) => m.t === "usage.day").at(-1) as { day: Day };
  assert.deepEqual(Object.keys(frame.day).sort(), ["otherUsd", "partial", "rows", "totalUsd"], "only the four keys");
  const text = JSON.stringify(frame);
  assert.doesNotMatch(text, /\//, `no path in the answer: ${text}`);
  assert.ok(!text.includes(OTHER_CWD), "the planted directory never leaves the server");
});

test("h: the raw ws surface: 4 usage.today + activity.list + diag.get all answer, the 5th usage.today is the limit", async () => {
  const c = await rawClient(h);
  try {
    const before = c.msgs.length;
    for (let i = 0; i < 5; i++) c.send({ t: "usage.today" }); // one burst: the first ask opens the 1 s window
    c.send({ t: "activity.list" });
    c.send({ t: "diag.get" });
    await waitUntil("the answers of the burst", () => c.msgs.slice(before).some((m) => m.t === "error" && m.ref === "usage.today") && c.msgs.slice(before).some((m) => m.t === "activity") && c.msgs.slice(before).some((m) => m.t === "diag"), 20_000);
    const fresh = c.msgs.slice(before);
    assert.equal(fresh.filter((m) => m.t === "usage.day").length, 4, "four answers");
    const lim = fresh.find((m) => m.t === "error" && m.ref === "usage.today") as { code?: string };
    assert.equal(lim.code, "limit", "the 5th ask in the window is refused");
    assert.equal(fresh.filter((m) => m.t === "error" && m.ref === "activity").length, 0, "the activity window is its own");
    assert.equal(fresh.filter((m) => m.t === "error" && m.ref === "diag").length, 0, "the diag window is its own");
  } finally { c.close(); }
});
