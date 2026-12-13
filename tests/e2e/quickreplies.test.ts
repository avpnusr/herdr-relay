// E2E for the quick replies (spec docs/superpowers/specs/2026-12-05-quick-replies-design.md).
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*). `agent.prompt` TYPES into a pane, so every prompt goes to a fixture pane of the throwaway session:
// a process literally named `pi` (a symlink to cat, see pifixture.ts) marked as an agent. Panes open with ?fill=off (fill mode would take the lease).
// Budget: one LOGIN (the harness cookie) may send 1 prompt per 1.5 s and 6 per minute (pace()) and write settings 2 per second and 30 per minute (puts are spaced).
// Every test that changes the stored list puts the starters back in `finally`. Test (f) needs its own harness (a seeded settings file) and runs LAST: the two harnesses share
// RUN_ID and stop() sweeps the run's throwaways, so the first one is stopped before the second starts.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { STARTER_QUICK_REPLIES } from "../../src/shared/quickreplies.ts";
import { openPage, openPane, openSettingsTab, rawClient, sleep, startHarness, trackWs, waitMode, waitScreen, waitUntil, type Harness, type RawClient, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";

let h: Harness;
let fx: PiFixture;
let stopped = false;
before(async () => { h = await startHarness(); fx = createPiFixture(h); });
after(async () => { if (!stopped) await h?.stop(); });
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

const STARTERS = [...STARTER_QUICK_REPLIES];

// ---- the stored list and the settings limiter ---------------------------------------------------------------------------------------

const putStamps: number[] = [];
async function putPace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (putStamps.length > 0 && now - putStamps[0] > 61_000) putStamps.shift();
    if (putStamps.length < 24 && now - (putStamps.at(-1) ?? 0) >= 700) break;
    await sleep(150);
  }
  putStamps.push(Date.now());
}
/** The list in the harness app's settings.json (the file lags memory by up to a second: poll). */
const storedList = (): string[] | undefined => {
  const file = join(h.configDir, "settings.json");
  if (!existsSync(file)) return undefined;
  try { return (JSON.parse(readFileSync(file, "utf8")) as { quickReplies?: string[] }).quickReplies; } catch { return ["<corrupt>"]; }
};
const sameList = (a: readonly string[] | undefined, b: readonly string[]): boolean => (a ?? STARTERS).join("\n") === b.join("\n");
async function raw(): Promise<RawClient> { const c = await rawClient(h); raws.push(c); return c; }
/** A raw put, answered or not (an unchanged list gets no answer); the caller polls the file. */
async function rawPut(c: RawClient, list: unknown): Promise<void> { await putPace(); c.send({ t: "settings.put", key: "quickReplies", value: list }); }
async function restoreStarters(): Promise<void> {
  if (sameList(storedList(), STARTERS)) { await sleep(1100); if (sameList(storedList(), STARTERS)) return; }
  const c = await rawClient(h);
  try {
    await rawPut(c, STARTERS);
    await waitUntil("the starters to be stored again", () => sameList(storedList(), STARTERS), 6000);
  } finally { c.close(); }
}

// ---- the page --------------------------------------------------------------------------------------------------------------------------

async function open() {
  const p = await openPage(h, true, { width: 1100, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  return { ...p, log, consoleText };
}
const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const noInput = (log: WsLog) => assert.deepEqual([...sent(log, "term.input"), ...sent(log, "term.control"), ...sent(log, "term.takeover")], [], "no term.input / term.control / term.takeover");
const replyBtn = (page: Page) => page.locator('[data-testid="pane-reply"]').first();
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const textarea = (page: Page) => page.getByTestId("reply-text");
const chips = (page: Page) => page.getByTestId("quick-reply");
const chipTexts = (page: Page) => chips(page).allInnerTexts();
const chip = (page: Page, text: string) => chips(page).filter({ hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });
const paneText = (pane: string): string => h.session.read(pane, 30);
const openDialog = async (page: Page): Promise<void> => { await replyBtn(page).click(); await dialog(page).waitFor({ state: "visible" }); };
const panel = (page: Page) => page.getByTestId("settings-panel");
const openSettings = async (page: Page): Promise<void> => { await page.getByTestId("settings-open").click(); await panel(page).waitFor({ state: "visible" }); await openSettingsTab(page, "replies"); }; // the quick replies are on the Replies tab [lc46]
const closeSettings = async (page: Page): Promise<void> => { await page.getByTestId("settings-close").click(); await panel(page).waitFor({ state: "detached" }); };
const rows = (page: Page) => page.getByTestId("quick-row");
const rowValues = (page: Page): Promise<string[]> => rows(page).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
const qStatus = (page: Page) => page.getByTestId("quick-status");
const waitSaved = (page: Page) => waitUntil('the quick replies status to say "Saved"', async () => (await qStatus(page).innerText().catch(() => "")).includes("Saved"), 10_000);
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });

// ---- a: the starters and a tap ------------------------------------------------------------------------------------------------------

test("quick replies (a): a fresh config shows the four starters; a tap sends the text, keeps the draft and the page read-only", async () => {
  const pane = await fx.agentPane("qr-a", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await waitMode(page, "observe");
  await openDialog(page);
  assert.deepEqual(await chipTexts(page), STARTERS, "the four starters");
  await textarea(page).fill("QR-E2E-DRAFT");
  await fx.pace();
  await chip(page, "continue").click();
  await waitScreen(page, /continue/, 20_000);
  await dialog(page).waitFor({ state: "detached", timeout: 1100 }); // it closes the moment the delivery is confirmed
  await openDialog(page);
  assert.equal(await textarea(page).inputValue(), "QR-E2E-DRAFT", "the draft typed beforehand stayed");
  assert.equal(await page.locator('.main [data-testid="pane"]').first().getAttribute("data-mode"), "observe", "the page stays read-only");
  assert.equal(await page.getByText("Controlling").count(), 0, "no controller badge");
  noInput(log);
  assert.equal(sent(log, "pane.prompt").length, 1, "exactly one prompt frame");
  assert.equal(sent(log, "pane.prompt")[0].text, "continue");
});

// ---- b: two chips within 1.5 s --------------------------------------------------------------------------------------------------------

test("quick replies (b): a second chip within 1.5 s is refused and the pane shows only one of the two", async () => {
  const pane = await fx.agentPane("qr-b", "idle");
  const { page, context } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  const page2 = await context.newPage(); // the same login: the 1.5 s gap is per login
  page2.setDefaultTimeout(15_000);
  await openPane(h, page2, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await openDialog(page2);
  await fx.pace();
  await chip(page, "continue").click(); // a chip closes its dialog once delivered, so the two taps go to two pages with their dialogs already open
  await chip(page2, "run the tests").click();
  const refused = async (pg: Page): Promise<boolean> => (await pg.getByTestId("reply-error").innerText().catch(() => "")) === "Too many prompts. Wait a moment.";
  await waitUntil("the refusal on one of the pages", async () => (await refused(page)) || (await refused(page2)), 5000);
  await sleep(1000);
  const text = paneText(pane.pane);
  assert.equal([text.includes("continue"), text.includes("run the tests")].filter(Boolean).length, 1, "exactly one of the two reached the pane");
});

// ---- c: working and blocked ---------------------------------------------------------------------------------------------------------------

test("quick replies (c): a working and a blocked pane disable every chip and the dialog says why", async () => {
  const working = await fx.agentPane("qr-c-working", "working");
  const blocked = await fx.agentPane("qr-c-blocked", "blocked");
  const { page } = await open();
  for (const [p, reason] of [[working, /working/i], [blocked, /blocked/i]] as const) {
    await openPane(h, page, { pane: p.pane, fill: "off" });
    await openDialog(page);
    const n = await chips(page).count();
    assert.equal(n, STARTERS.length);
    for (let i = 0; i < n; i++) assert.equal(await chips(page).nth(i).isDisabled(), true, `chip ${i} is disabled`);
    assert.match(await page.getByTestId("reply-note").innerText(), reason, "the dialog's own reason line");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "detached" });
  }
});

// ---- d: the editor ---------------------------------------------------------------------------------------------------------------------------

test("quick replies (d): the editor adds, moves and deletes; it persists, follows live, flags duplicates and holds at 12", async () => {
  const pane = await fx.agentPane("qr-d", "idle");
  const a = await open();
  const b = await open();
  try {
    await openPane(h, b.page, { pane: pane.pane, fill: "off" });
    await openDialog(b.page); // page B watches the chips live
    await openPane(h, a.page, { pane: pane.pane, fill: "off" });
    await openSettings(a.page);
    assert.deepEqual(await rowValues(a.page), STARTERS);

    // add one, Enter commits, move it up
    await a.page.getByTestId("quick-add").click();
    const last = rows(a.page).last();
    await last.fill("QR-E2E-ADDED");
    await putPace();
    await last.press("Enter");
    await waitSaved(a.page);
    await waitUntil("page B to show the new chip live", async () => (await chipTexts(b.page)).includes("QR-E2E-ADDED"), 10_000);
    await putPace();
    await a.page.getByTestId("quick-up").last().click();
    await waitUntil("the moved order", async () => (await rowValues(a.page)).join("|") === ["continue", "yes", "no", "QR-E2E-ADDED", "run the tests"].join("|"), 10_000);
    await waitUntil("the move to be saved", () => { const l = storedList(); return l?.[3] === "QR-E2E-ADDED"; }, 5000);

    // a reload keeps it (the file is polled up to 3 s)
    await waitUntil("the list in settings.json", () => sameList(storedList(), ["continue", "yes", "no", "QR-E2E-ADDED", "run the tests"]), 3500);
    await a.page.reload();
    await openSettings(a.page);
    await waitUntil("the reloaded rows", async () => (await rowValues(a.page)).includes("QR-E2E-ADDED"), 10_000);

    // a duplicate is flagged and nothing is saved
    const before = storedList()?.join("\n");
    await a.page.getByTestId("quick-add").click();
    await rows(a.page).last().fill("yes");
    await rows(a.page).last().press("Enter");
    await a.page.getByTestId("quick-dup").first().waitFor({ state: "visible" });
    await sleep(1500);
    assert.equal(storedList()?.join("\n"), before, "nothing was saved for a duplicate");
    await a.page.getByTestId("quick-del").last().click(); // drop the duplicate row again
    await sleep(900);

    // the 13th Add is disabled
    for (let i = 0; i < 12; i++) { if (await a.page.getByTestId("quick-add").isDisabled()) break; await a.page.getByTestId("quick-add").click(); }
    assert.equal(await rows(a.page).count(), 12);
    assert.equal(await a.page.getByTestId("quick-add").isDisabled(), true, "the 13th Add is disabled");

    // a draft is not overwritten by another page's change
    await rows(a.page).first().focus();
    await rows(a.page).first().fill("QR-E2E-MY-DRAFT");
    const c = await raw();
    await rawPut(c, ["from-another-device"]);
    await waitUntil("the other device's list stored", () => sameList(storedList(), ["from-another-device"]), 4000);
    await sleep(800);
    assert.equal((await rowValues(a.page))[0], "QR-E2E-MY-DRAFT", "the typed draft was not overwritten");
    assert.equal(await rows(a.page).count(), 12, "the draft rows stay");

    // delete all rows -> []
    await a.page.keyboard.press("Escape"); // closing the panel flushes the draft (that put must land BEFORE the restore below, or it would overwrite it)
    await waitUntil("the flushed draft to be stored", () => storedList()?.[0] === "QR-E2E-MY-DRAFT", 4000);
    await restoreStarters();
    await a.page.reload();
    await openSettings(a.page);
    while ((await rows(a.page).count()) > 0) { await a.page.getByTestId("quick-del").first().click(); await sleep(60); }
    await waitUntil("[] saved", () => storedList()?.length === 0, 6000);
    await openDialog(b.page).catch(() => {}); // B's dialog may still be open
    await waitUntil("the chip row to disappear on page B", async () => (await b.page.getByTestId("quick-reply-row").count()) === 0, 10_000);
  } finally { await restoreStarters(); }
});

// ---- e: a hostile client ---------------------------------------------------------------------------------------------------------------------

test("quick replies (e): U+202E is stored without it and the chip shows the stored text; !ls and 201 units are bad_request with the key ref", async () => {
  const pane = await fx.agentPane("qr-e", "idle");
  const c = await raw();
  try {
    await rawPut(c, ["QR-E2E-\u202eRLO"]);
    await waitUntil("the cleaned text stored", () => sameList(storedList(), ["QR-E2E-RLO"]), 4000);
    const { page } = await open();
    await openPane(h, page, { pane: pane.pane, fill: "off" });
    await openDialog(page);
    assert.deepEqual(await chipTexts(page), ["QR-E2E-RLO"], "the chip shows the stored text");
    const errors = () => c.msgs.filter((m) => m.t === "error");
    for (const bad of [["!ls"], ["x".repeat(201)]]) {
      const n = errors().length;
      await rawPut(c, bad);
      await waitUntil("a refusal", () => errors().length > n, 5000);
      const e = errors().at(-1)!;
      assert.equal(e.code, "bad_request");
      assert.equal(e.ref, "settings:quickReplies");
    }
    await sleep(1200);
    assert.ok(sameList(storedList(), ["QR-E2E-RLO"]), "the stored list did not change");
  } finally { await restoreStarters(); }
});

// ---- g: audit and secrecy ----------------------------------------------------------------------------------------------------------------------

test("quick replies (g): settings_change carries key and count; the reply text is in no log, no console line and no frame but settings and the request", async () => {
  const pane = await fx.agentPane("qr-g", "idle");
  const MARKER = "QR-E2E-G-secret-7f3a";
  const { page, log, consoleText } = await open();
  try {
    await openPane(h, page, { pane: pane.pane, fill: "off" });
    const before = audit("settings_change").filter((o) => o.key === "quickReplies").length;
    await openSettings(page);
    await page.getByTestId("quick-add").click();
    await rows(page).last().fill(MARKER);
    await putPace();
    await rows(page).last().press("Enter");
    await waitSaved(page);
    await waitUntil("the audit line", () => audit("settings_change").filter((o) => o.key === "quickReplies").length > before, 5000);
    const line = audit("settings_change").filter((o) => o.key === "quickReplies").at(-1)!;
    assert.equal(line.count, STARTERS.length + 1);
    await closeSettings(page);
    await openDialog(page);
    await fx.pace();
    await chip(page, MARKER).click();
    await waitUntil("the prompt delivered", () => log.received.some((m) => m.t === "prompt.result"), 15_000);
    await waitScreen(page, /QR-E2E-G-secret-7f3a/, 20_000);
    assert.ok(JSON.stringify(log.sent).includes(MARKER), "the request frames carry the text");
    assert.equal(h.serverLog().includes(MARKER), false, "the server log never contains the text");
    assert.equal(consoleText.join("\n").includes(MARKER), false, "the page console never contains the text");
    const others = log.received.filter((m) => m.t !== "settings" && m.t !== "term.frame");
    assert.equal(JSON.stringify(others).includes(MARKER), false, "no frame but settings (and the terminal stream) contains the text");
    assert.ok(log.received.some((m) => m.t === "settings" && JSON.stringify(m).includes(MARKER)), "the settings push is where it travels");
  } finally { await restoreStarters(); }
});

// ---- f: an empty list (own harness, LAST) ----------------------------------------------------------------------------------------------------------

test("quick replies (f): a settings file with an empty list shows no chips", async () => {
  await h.stop();
  stopped = true;
  const h2 = await startHarness({ settingsFile: JSON.stringify({ quickReplies: [] }) });
  try {
    const fx2 = createPiFixture(h2);
    const pane = await fx2.agentPane("qr-f", "idle");
    const p = await openPage(h2, true, { width: 1100, height: 800 });
    contexts.push(p.context);
    p.page.setDefaultTimeout(15_000);
    await openPane(h2, p.page, { pane: pane.pane, fill: "off" });
    await p.page.locator('[data-testid="pane-reply"]').first().click();
    await p.page.getByTestId("reply-dialog").waitFor({ state: "visible" });
    await sleep(1500); // a late settings push must not add chips either
    assert.equal(await p.page.getByTestId("quick-reply-row").count(), 0, "no chip row");
    assert.equal(await p.page.getByTestId("quick-reply").count(), 0, "no chips");
    assert.equal(await p.page.getByTestId("reply-text").isVisible(), true, "the plain reply box still works");
  } finally {
    while (contexts.length) await contexts.pop()!.close().catch(() => {});
    await h2.stop();
  }
});
