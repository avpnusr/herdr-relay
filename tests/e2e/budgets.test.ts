// E2E for the monthly spend limits [lc55 E1, lc115]: the Quota tab's "Monthly limits" block (the limit per herdr session, the state word, the pause, "Continue without limit this month", "Raise limit and resume" and "Re-enable limit").
// The app runs with HOME=<h.home> (a TEMP dir), so the monthly scanner reads <h.home>/.pi/agent/sessions and NEVER the real ~/.pi: the pi files are PLANTED there (invented content only).
// The planted file carries the `herdr-session` marker (the attribution: the marker name is the row's session) and one assistant reply with the invented cost.
// The state file the pi extension obeys lives in the harness's own cache dir (<h.home>/.cache/herdr-webui/budget-state.json).
// Each case uses its OWN attribution name (<the throwaway session>-<letter>): the service remembers the notified and the paused names, so a shared name would make the later
// cases see the earlier ones' events (and their 15-minute retry backoff). The names are invented, like the whole planted content.
// THE AUDIT LINE `budget_alert` IS NOT ASSERTED: the service writes it only when the push delivery really went out (a 2xx from an allowlisted push host), which no offline
// e2e can reach. The fake device here has a p256dh that is NOT a curve point, so the sender fails in the encryption step BEFORE any request (nothing leaves the host) and the
// delivery is counted as `push_sent {kind:"budget", ok:0, failed:1}`: that line is the observable proof that the alert was fired exactly once.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type { BudgetAnswer } from "../../src/shared/budgets.ts";
import { DEFAULT_QUIET } from "../../src/shared/quiet.ts";
import { guardStreams, openPage, rawClient, sleep, startHarness, waitUntil, type Harness, type RawClient } from "./harness.ts";

const ZERO_POINT = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString("base64url"); // 87 chars, not a curve point
const AUTH = Buffer.alloc(16, 3).toString("base64url"); // 22 chars
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e-budget-device-secret";
const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 390, height: 800 };

let h: Harness;
let ctl: RawClient; // the file's own raw connection: the settings puts and the fake device
const contexts: BrowserContext[] = [];

before(async () => {
  h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" } });
  ctl = await rawClient(h);
  ctl.send({ t: "push.add", endpoint: ENDPOINT, p256dh: ZERO_POINT, auth: AUTH });
  await waitUntil("the fake device to be stored", () => ctl.msgs.some((m) => m.t === "push.state" && m.subscribed === true), 10_000);
});
after(async () => { ctl?.close(); await h?.stop(); });
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  await put("budgets", { sessions: {} }); // no case leaves a limit behind
  await put("quietHours", { ...DEFAULT_QUIET, on: false });
});

// ---- the settings ------------------------------------------------------------------------------

let lastPut = 0;
/** One login may put 2 per second: every put waits its turn. */
async function putPace(): Promise<void> {
  const wait = 700 - (Date.now() - lastPut);
  if (wait > 0) await sleep(wait);
  lastPut = Date.now();
}
async function put(key: string, value: unknown): Promise<void> {
  await putPace();
  ctl.send({ t: "settings.put", key, value });
}
/** The stored settings in the harness app's settings.json (the file lags the memory by up to a second: poll it). */
const stored = (): { budgets?: { sessions?: Record<string, { limit?: number; until?: string }> }; quietHours?: { on?: boolean } } => {
  try { return existsSync(join(h.configDir, "settings.json")) ? JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) : {}; } catch { return {}; }
};
/** The limits of a case: the whole value is ONE setting (settings.put replaces it). */
async function putLimits(sessions: Record<string, { limit: number; until?: string }>): Promise<void> {
  await put("budgets", { sessions });
  await waitUntil("the budgets setting to be stored", () => stored().budgets !== undefined, 8000);
}
/** The quiet window covering the current UTC minute (two hours wide). */
function quietNow(on = true): { on: boolean; from: number; to: number; tz: string } {
  const m = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  return { on, from: (m + 1440 - 60) % 1440, to: (m + 60) % 1440, tz: "UTC" };
}
/** The server's current month (the answer's month): YYYY-MM. */
const currentMonth = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

// ---- the planted pi files ----------------------------------------------------------------------

const iso = (ms: number): string => new Date(ms).toISOString();
const sessionsRoot = (): string => join(h.home, ".pi", "agent", "sessions");
/** The attribution name of a case: the throwaway session's name plus the case letter (invented, never a real session of the host). */
const caseName = (c: string): string => `${h.session.name}-${c}`;
/** The cwd in the planted header: invented, and it never leaves the server. */
const caseCwd = (name: string): string => `/tmp/lc55-${name}`;

/** Plants one fake pi session file: the header, the herdr-session marker (the attribution) and the replies of this month. Returns the file's path. */
function plant(name: string, usd: number, extra: string[] = []): string {
  const dir = join(sessionsRoot(), `lc55-${name.slice(-1)}`);
  mkdirSync(dir, { recursive: true });
  const at = Date.now();
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: `lc55-${name}`, timestamp: iso(at), cwd: caseCwd(name) }),
    JSON.stringify({ type: "custom", customType: "herdr-session", timestamp: iso(at), data: { name } }),
    ...extra,
    JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", usage: { cost: { total: usd } } } }),
  ];
  const file = join(dir, `${iso(at).replace(/[:.]/g, "-")}_${name}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** The server's answer, asked raw (the client's own poll is 30 s: the raw ask is the fast way to force a fresh scan). */
async function askBudget(timeout = 45_000): Promise<BudgetAnswer> {
  const c = await rawClient(h);
  try {
    const before = c.msgs.length;
    c.send({ t: "budget.get" });
    await waitUntil("a budget answer", () => c.msgs.slice(before).some((m) => m.t === "budget"), timeout);
    return c.msgs.slice(before).filter((m) => m.t === "budget").at(-1) as unknown as BudgetAnswer;
  } finally { c.close(); }
}

// ---- the state file and the journal -------------------------------------------------------------

const stateFile = (): string => join(h.home, ".cache", "herdr-webui", "budget-state.json");
const stateJson = (): { v: number; at: number; month: string; paused: string[]; notified: Record<string, unknown> } | undefined => {
  try { return JSON.parse(readFileSync(stateFile(), "utf8")); } catch { return undefined; }
};
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
/** The budget pushes the service attempted so far (the fake device's encryption fails: the attempt is counted, nothing is delivered). */
const budgetPushes = (): number => audit("push_sent").filter((o) => o.kind === "budget").length;

// ---- the page -----------------------------------------------------------------------------------

interface Pg { page: Page; context: BrowserContext; problems: { console: string[]; pageErrors: string[]; csp: string[] } }

/** A logged-in page (desktop or phone) with the problems collected. */
async function openPageFor(phone: boolean): Promise<Pg> {
  if (!phone) {
    const p = await openPage(h, true, DESKTOP);
    contexts.push(p.context);
    p.page.setDefaultTimeout(20_000);
    return p;
  }
  const context = await h.browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  await guardStreams(context); // the app lists the real sessions of the host: never open a stream to one of them
  const page = await context.newPage();
  contexts.push(context);
  const problems: Pg["problems"] = { console: [], pageErrors: [], csp: [] };
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.console.push(m.text()); });
  page.setDefaultTimeout(20_000);
  return { page, context, problems };
}

/** The Usage & budget page (#/usage): the monthly limits live here now [lc67 C2-T1b], not in the Settings panel. */
async function openUsagePage(page: Page): Promise<void> {
  await page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("budget-limits").waitFor({ state: "visible", timeout: 20_000 });
}

/** The Usage & budget page, fresh: the block asks at once, so a reload is the fast way to see a new answer. */
async function openQuota(phone = false): Promise<Pg> {
  const p = await openPageFor(phone);
  await p.page.goto(`${h.url}/#/usage`);
  await openUsagePage(p.page);
  return p;
}

/** The row of one session (the name is the full, unique attribution name). */
const rowOf = (page: Page, name: string) => page.locator('[data-testid="budget-row"]').filter({ has: page.locator(".budget-name", { hasText: name }) });
/** The state word of a row ("ok", "80 % used", "PAUSED", "limit off until the 1st of next month", "no limit"). */
const stateOf = async (page: Page, name: string): Promise<string> => (await rowOf(page, name).locator(".budget-state").innerText()).trim();

// ---- the cases ---------------------------------------------------------------------------------

test("budget (a): a limit of 10 with 8.50 spent: the row says 80 % used and the alert fires exactly once", async () => {
  const name = caseName("a");
  plant(name, 8.5);
  await sleep(6500); // the scanner caches its result for 5 s
  const pushes = budgetPushes();
  const { page, problems } = await openQuota();
  const row = rowOf(page, name);
  await row.waitFor({ timeout: 30_000 });
  // the owner types the limit into the row's own input
  await row.getByTestId("budget-input").fill("10");
  await row.getByTestId("budget-input").press("Enter");
  await waitUntil("the limit to be stored", () => stored().budgets?.sessions?.[name]?.limit === 10, 10_000);
  await page.reload();
  await openUsagePage(page); // [lc67 C2-T1b] the limits live on the Usage & budget page now
  await waitUntil("the warn state", async () => (await stateOf(page, name)).includes("80 %"), 30_000);
  assert.equal((await rowOf(page, name).locator(".budget-spent").innerText()).trim(), "$8.50", "the row shows the planted spend");
  await waitUntil("the budget push", () => budgetPushes() > pushes, 30_000);
  assert.equal(budgetPushes() - pushes, 1, "exactly one budget alert");
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (b): 12.00 spent against a limit of 10: the row says PAUSED and the state file lists the name (0600 in a 0700 dir)", async () => {
  const name = caseName("b");
  plant(name, 12);
  await sleep(6500);
  await askBudget(); // a fresh scan: the snapshot must know the spend before the limit lands
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  await waitUntil("the paused state", async () => (await stateOf(page, name)) === "PAUSED", 30_000);
  assert.equal((await rowOf(page, name).locator(".budget-spent").innerText()).trim(), "$12.00");
  await waitUntil("the state file to list the paused name", () => (stateJson()?.paused ?? []).includes(name), 30_000);
  assert.equal(statSync(stateFile()).mode & 0o777, 0o600, "the state file is 0600");
  assert.equal(statSync(join(h.home, ".cache", "herdr-webui")).mode & 0o777, 0o700, "its dir is 0700");
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (c): 'Continue without limit this month' lifts the pause and the setting carries until = this month", async () => {
  const name = caseName("c");
  plant(name, 12);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  await waitUntil("the paused row", async () => (await stateOf(page, name)) === "PAUSED", 30_000);
  await rowOf(page, name).getByTestId("budget-continue").click();
  await waitUntil("the until in the setting", () => stored().budgets?.sessions?.[name]?.until !== undefined, 15_000);
  assert.equal(stored().budgets!.sessions![name]!.until, currentMonth(), "the until is the answer's month");
  await waitUntil("the pause to be lifted in the state file", () => !(stateJson()?.paused ?? []).includes(name), 30_000);
  await page.reload();
  await openUsagePage(page); // [lc67 C2-T1b] the limits live on the Usage & budget page now
  await waitUntil("the continued state", async () => (await stateOf(page, name)) === "limit off until the 1st of next month", 30_000);
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (d): clearing the limit (empty + Enter) makes the row say 'no limit'", async () => {
  const name = caseName("d");
  plant(name, 3);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  const row = rowOf(page, name);
  await row.waitFor({ timeout: 30_000 });
  await row.getByTestId("budget-input").fill("");
  await row.getByTestId("budget-input").press("Enter");
  await waitUntil("the entry to leave the setting", () => stored().budgets?.sessions?.[name] === undefined, 15_000);
  await page.reload();
  await openUsagePage(page); // [lc67 C2-T1b] the limits live on the Usage & budget page now
  await waitUntil("the no limit state", async () => (await stateOf(page, name)) === "no limit", 30_000);
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (e): a limit lowered below the spend pauses the session again", async () => {
  const name = caseName("e");
  plant(name, 5);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  await waitUntil("the ok state", async () => (await stateOf(page, name)) === "ok", 30_000);
  await putLimits({ [name]: { limit: 2 } }); // below the 5.00 spent
  await page.reload();
  await openUsagePage(page); // [lc67 C2-T1b] the limits live on the Usage & budget page now
  await waitUntil("the paused state", async () => (await stateOf(page, name)) === "PAUSED", 30_000);
  await waitUntil("the state file to list the paused name", () => (stateJson()?.paused ?? []).includes(name), 30_000);
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (f): quiet hours on: the pause is written but no alert fires; quiet hours off: the alert fires exactly once", async () => {
  const name = caseName("f");
  plant(name, 12);
  await sleep(6500);
  await askBudget();
  await put("quietHours", quietNow(true));
  await waitUntil("the quiet hours to be stored", () => stored().quietHours?.on === true, 10_000);
  const pushes = budgetPushes();
  await putLimits({ [name]: { limit: 10 } });
  await waitUntil("the paused name in the state file", () => (stateJson()?.paused ?? []).includes(name), 30_000);
  assert.equal(budgetPushes() - pushes, 0, "no alert during quiet hours");
  await put("quietHours", { ...DEFAULT_QUIET, on: false });
  await waitUntil("the budget push", () => budgetPushes() > pushes, 30_000);
  assert.equal(budgetPushes() - pushes, 1, "exactly one budget alert");
});

test("budget (g): a 390 px phone: the usage page does not overflow horizontally", async () => {
  const name = caseName("g");
  plant(name, 8.5);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota(true);
  await page.getByTestId("budget-row").first().waitFor({ timeout: 30_000 });
  const m = await page.evaluate(() => {
    const el = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!;
    const block = el('[data-testid="budget-limits"]');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="budget-row"]')];
    return {
      block: { sw: block.scrollWidth, cw: block.clientWidth },
      rows: rows.map((r) => ({ sw: r.scrollWidth, cw: r.clientWidth, right: Math.round(r.getBoundingClientRect().right) })),
      doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
      vw: window.innerWidth,
    };
  });
  assert.ok(m.block.sw <= m.block.cw, `the block overflows: ${JSON.stringify(m)}`);
  assert.ok(m.doc.sw <= m.doc.cw, `the page overflows: ${JSON.stringify(m)}`);
  for (const r of m.rows) {
    assert.ok(r.sw <= r.cw, `a row overflows: ${JSON.stringify(r)}`);
    assert.ok(r.right <= m.vw + 1, `a row is cut off at the right edge: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (h): the page shows no path, no file name and no prompt text", async () => {
  const name = caseName("h");
  const secret = "the secret order number is 4711";
  const at = Date.now();
  const file = plant(name, 8.5, [JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "user", content: secret } })]);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  await page.getByTestId("budget-row").first().waitFor({ timeout: 30_000 });
  const text = await page.getByTestId("usage-page").innerText();
  assert.ok(!text.includes("/home"), `no home path in the page: ${text}`);
  assert.ok(!text.includes(".jsonl"), `no file name in the page: ${text}`);
  assert.ok(!text.includes(".pi/"), `no sessions path in the page: ${text}`);
  assert.ok(!text.includes(caseCwd(name)), `no planted directory in the page: ${text}`);
  assert.ok(!text.includes(secret), "the planted prompt text never shows");
  assert.ok(!text.includes(file.split("/").at(-1)!), "the planted file name never shows");
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (i): a cold tap on a limit alert lands on that session's row, and a meter tap lands on its card", async () => {
  const name = caseName("i");
  plant(name, 8.5);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });

  // The service worker's cold openWindow target: a fresh page at the alert's hash.
  const first = await openPageFor(false);
  await first.page.goto(`${h.url}/#/usage?limit=${encodeURIComponent(name)}`);
  await openUsagePage(first.page);
  const row = rowOf(first.page, name);
  await row.waitFor({ timeout: 30_000 });
  await waitUntil("the limit row to be focused", () => first.page.evaluate((n) => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute("data-testid") === "budget-row" && el.getAttribute("data-session") === n;
  }, name), 20_000);
  await waitUntil("the address to drop the query after landing", async () => (await first.page.evaluate(() => location.hash)) === "#/usage", 10_000);
  assert.equal(await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight + 1;
  }), true, "the landed limit row is in the viewport");
  assert.deepEqual(first.problems.pageErrors, []);

  // A meter alert's cold target lands on the provider's card.
  const second = await openPageFor(false);
  await second.page.goto(`${h.url}/#/usage?meter=claude`);
  await openUsagePage(second.page);
  const card = second.page.getByTestId("usage-panel-claude");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the meter card to be focused", () => second.page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "usage-panel-claude"), 20_000);
  await waitUntil("the address to drop the meter query after landing", async () => (await second.page.evaluate(() => location.hash)) === "#/usage", 10_000);
  assert.equal(await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight + 1;
  }), true, "the landed meter card is in the viewport");
  assert.deepEqual(second.problems.pageErrors, []);
});

test("budget (j): a paused row: Raise limit and resume lifts the pause, writes no until and says Resumed", async () => {
  const name = caseName("j");
  plant(name, 12);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  const row = rowOf(page, name);
  await waitUntil("the paused row", async () => (await stateOf(page, name)) === "PAUSED", 30_000);
  await row.getByTestId("budget-raise").click();
  const form = row.getByTestId("budget-form");
  await form.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await row.getByTestId("budget-form-amount").inputValue(), "10", "the form starts with the current limit");
  await waitUntil("the raise note", async () => (await row.getByTestId("budget-form-note").innerText()).includes("Spent this month: $12.00. Enter more than $12.00."), 15_000);
  await row.getByTestId("budget-form-amount").fill("20");
  assert.equal(await row.getByTestId("budget-form-save").isDisabled(), false, "an amount above the spend and the current limit can be saved");
  await row.getByTestId("budget-form-save").click();
  await waitUntil("the raised limit in the setting", () => stored().budgets?.sessions?.[name]?.limit === 20, 15_000);
  assert.equal(stored().budgets?.sessions?.[name]?.until, undefined, "a raise stores no until");
  await waitUntil("the pause to be lifted in the state file", () => !(stateJson()?.paused ?? []).includes(name), 30_000);
  await waitUntil("the row to show ok", async () => (await stateOf(page, name)) === "ok", 20_000);
  await waitUntil("the status line to say Resumed", async () => (await page.getByTestId("budget-status").innerText()).includes("Resumed. Waiting turns go on within 30 seconds."), 20_000);
  assert.deepEqual(problems.pageErrors, []);
});

test("budget (k): a continued row: Re-enable limit below the spend warns before saving, then the session pauses again", async () => {
  const name = caseName("k");
  plant(name, 12);
  await sleep(6500);
  await askBudget();
  await putLimits({ [name]: { limit: 10 } });
  const { page, problems } = await openQuota();
  await waitUntil("the paused row", async () => (await stateOf(page, name)) === "PAUSED", 30_000);
  await rowOf(page, name).getByTestId("budget-continue").click();
  await waitUntil("the until in the setting", () => stored().budgets?.sessions?.[name]?.until !== undefined, 15_000);
  await page.reload();
  await openUsagePage(page);
  const row = rowOf(page, name);
  await waitUntil("the continued row", async () => (await stateOf(page, name)) === "limit off until the 1st of next month", 30_000);
  await row.getByTestId("budget-enable").click();
  await row.getByTestId("budget-form").waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await row.getByTestId("budget-form-amount").inputValue(), "10", "the form starts with the saved limit");
  const note = row.getByTestId("budget-form-note");
  await waitUntil("the warning before saving", async () => (await note.innerText()).includes("Already spent: $12.00 of $10. The session pauses at each agent's next turn."), 15_000);
  assert.match(await note.innerText(), /Enter more than \$12\.00 to keep it running\./, "the note says what would keep the session running");
  assert.equal(await row.getByTestId("budget-form-save").innerText(), "Re-enable and pause", "the button names the consequence before saving");
  await row.getByTestId("budget-form-save").click();
  await waitUntil("the until to leave the setting", () => stored().budgets?.sessions?.[name]?.until === undefined && stored().budgets?.sessions?.[name]?.limit === 10, 15_000);
  await waitUntil("the state file to list the paused name again", () => (stateJson()?.paused ?? []).includes(name), 30_000);
  await waitUntil("the row to say PAUSED", async () => (await stateOf(page, name)) === "PAUSED", 20_000);
  await waitUntil("the status line to say the session is paused", async () => (await page.getByTestId("budget-status").innerText()).includes("Limit is on again. The session is paused."), 20_000);
  assert.deepEqual(problems.pageErrors, []);
});
