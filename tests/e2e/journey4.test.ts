// Journey 4 (lc130-e1): the rest of the owner's paths. Real app, real chromium, temp HOME only, throwaway herdr sessions.
// (a) Setup failures with a synthetic sentinel credential present: bad credentials, interrupted setup whose previous
//     configuration is restored, and a concurrent setup edit in two browsers (wizardrig, real setup.sh web/engine).
// (b) The login form then a cold push tap to the exact reply field; Home keyboard, search and the owner's order; Start
//     from Home; and a stale model catalogue that keeps the last good list and offers Refresh (harness).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, afterEach, before, describe, test } from "node:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { cleanEnv, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness, type RawClient } from "./harness.ts";
import { startRig, type Rig } from "./wizardrig.ts";
import { SENTINELS, assertNoSecret } from "./sentinels.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { attachHomeFixture, makeHomeFixture } from "./homefixture.ts";
import { installWsFault } from "./wsfault.ts";

const DESKTOP = { width: 1280, height: 860 };
const LOGGED_OUT = { cookies: [], origins: [] as { origin: string; localStorage: { name: string; value: string }[] }[] };

// ---- (a) setup failures (wizardrig) -------------------------------------------------------------------------------------

const setupSentinels = {
  texts(rig: Rig) {
    return { "app log": rig.log("app"), "engine log": rig.log("engine"), "pi log": rig.log("pi-input") };
  },
  dirs(rig: Rig) {
    return {
      "config dir": join(rig.home, ".config", "herdr-webui"),
      "setup data": join(rig.home, ".local", "share", "herdr-webui", "setup"),
    };
  },
};

/** A synthetic expired login is on disk; it must never reach the page, logs or Relay's files. */
function plantBadCredential(rig: Rig): void {
  const dir = join(rig.home, ".pi", "agent");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: SENTINELS.apiKey } }) + "\n", { mode: 0o600 });
  writeFileSync(join(rig.stateDir, "openai-key"), "");
  writeFileSync(join(rig.stateDir, "badcred"), "");
  copyFileSync(join(rig.stateDir, "openai-models"), join(rig.stateDir, "models"));
}

async function gateIn(page: Page, rig: Rig): Promise<void> {
  await page.goto(rig.url);
  await page.getByTestId("setup-code").fill(rig.code);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await page.getByTestId("setup-token").waitFor();
  await page.getByTestId("setup-saved").check();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("setup-page").waitFor();
  await page.locator(".setup-progress", { hasText: "Step 1 of 8" }).waitFor();
  await page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
}

async function openRigPage(rig: Rig): Promise<{ browser: Browser; context: BrowserContext; page: Page; errors: string[] }> {
  const browser = await chromium.launch({ env: cleanEnv() });
  const context = await browser.newContext({ viewport: DESKTOP, storageState: LOGGED_OUT });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { browser, context, page, errors };
}

async function toConnectProvider(page: Page): Promise<void> {
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const check = (text: string | RegExp) => page.locator("li.setup-check").filter({ hasText: text });
  const settled = () => page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
  await button(/Connect a provider/).click();
  const stepNow = async (): Promise<number> => Number(/Step (\d) of 8/.exec(await page.locator(".setup-progress").innerText())?.[1]);
  await waitUntil("the provider intent moves to step 2 or 4", async () => [2, 4].includes(await stepNow()), 10_000);
  if ((await stepNow()) === 2) {
    await check("herdr's pi integration is missing").waitFor();
    await button("Add herdr's pi integration").click();
    await button("Yes, continue").click();
    await check("herdr's pi integration is installed").waitFor();
    await settled();
    await button("Next").click();
    await page.locator(".setup-progress", { hasText: "Step 3 of 8" }).waitFor();
    await settled();
    await page.getByLabel(/This computer/).check();
    await button("Next").click();
    await page.locator(".setup-progress", { hasText: "Step 4 of 8" }).waitFor();
    await settled();
  }
  await page.locator(".setup-progress", { hasText: "Step 4 of 8" }).waitFor();
  await settled();
}

describe("journey 4 (a): setup failures", { concurrency: 1 }, () => {
  test("bad credentials: a saved key that pi refuses shows the refusal and never leaks the synthetic key", async () => {
    const rig = await startRig({ clean: true });
    const { browser, context, page, errors } = await openRigPage(rig);
    try {
      plantBadCredential(rig);
      await gateIn(page, rig);
      await toConnectProvider(page);
      const row = page.getByTestId("provider-row-openai");
      await row.waitFor({ state: "visible", timeout: 30_000 });
      await waitUntil("the row says the login is not verified and lists two models", async () => {
        const t = await row.innerText().catch(() => "");
        return /Login not verified/.test(t) && /2 models listed/.test(t);
      }, 30_000);
      await row.getByRole("button", { name: "Test: OpenAI", exact: true }).click();
      await row.getByRole("button", { name: "Yes, send it" }).click();
      await waitUntil("the refused login is named on the row", async () => {
        const t = await row.innerText().catch(() => "");
        return /The last test was refused: sign in, then test again/.test(t) && /Login refused: sign in again/.test(t);
      }, 45_000);
      const body = (await page.getByTestId("setup-page").innerText()).replace(/\s+/g, " ");
      assert.doesNotMatch(body, /Answered/, "an expired login never reads as a successful test");
      assert.equal(errors.length, 0, "no page errors");
      await assertNoSecret([SENTINELS.apiKey], { page, texts: setupSentinels.texts(rig), dirs: setupSentinels.dirs(rig) });
      assert.equal(readFileSync(join(rig.home, ".pi", "agent", "auth.json"), "utf8").includes(SENTINELS.apiKey), true, "the synthetic credential is still only in the fixture's auth file");
    } finally {
      await browser.close().catch(() => {});
      rig.cleanup();
    }
  });

  test("interrupted setup: the job is named interrupted and Restore the previous configuration repairs it", async () => {
    const rig = await startRig({ clean: true });
    const { browser, context, page, errors } = await openRigPage(rig);
    try {
      // A synthetic auth file exists on disk throughout; it is never part of setup output.
      const piDir = join(rig.home, ".pi", "agent");
      mkdirSync(piDir, { recursive: true, mode: 0o700 });
      chmodSync(piDir, 0o700);
      writeFileSync(join(piDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: SENTINELS.apiKey } }) + "\n", { mode: 0o600 });

      const cfgPath = join(rig.home, ".config", "herdr-webui", "config.json");
      const instPath = join(rig.home, ".config", "herdr-webui", "install.json");
      const cfgText = readFileSync(cfgPath, "utf8");
      const inst = existsSync(instPath) ? { existed: true, text: readFileSync(instPath, "utf8") } : { existed: false, text: "" };
      const setupDir = join(rig.home, ".local", "share", "herdr-webui", "setup");
      mkdirSync(setupDir, { recursive: true, mode: 0o700 });
      chmodSync(setupDir, 0o700);
      writeFileSync(join(setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: cfgText }, install: inst }), { mode: 0o600 });
      writeFileSync(join(setupDir, "job.json"), JSON.stringify({
        v: 1, id: "deadbeef", op: "apply", state: "running",
        steps: [{ label: "Write the configuration", state: "running" }],
        startedAt: Date.now(), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 },
      }), { mode: 0o600 });

      await gateIn(page, rig);
      // Setup is shown for the running job: interrupted and restorable from the setup page itself.
      await waitUntil("the interrupted apply is named", async () => (await page.getByTestId("setup-job").innerText().catch(() => "")).includes("Interrupted: run it again."), 20_000);
      const restoreRow = page.locator("li.setup-check").filter({ hasText: "The last Apply did not finish." });
      await restoreRow.waitFor({ state: "visible" });
      const before = JSON.parse(rig.read(".local/share/herdr-webui/setup/job.json")) as { id: string };
      await restoreRow.getByRole("button", { name: "Restore the previous configuration", exact: true }).click();
      const confirm = page.getByRole("group", { name: "Restore the previous configuration" });
      await confirm.waitFor();
      assert.match((await confirm.innerText()).replace(/\s+/g, " "), /Put the previous configuration back and restart the service\?/);
      await confirm.getByRole("button", { name: "Yes, continue" }).click();

      const job = (): { id: string; state: string } | undefined => { try { return JSON.parse(rig.read(".local/share/herdr-webui/setup/job.json")) as { id: string; state: string }; } catch { return undefined; } };
      await waitUntil("the restore job ends", () => { const j = job(); return j !== undefined && j.id !== before.id && j.state !== "running"; }, 90_000);
      assert.equal(job()!.state, "done", `restore job: ${JSON.stringify(job())}`);
      await waitUntil("the restore row is gone once the rollback file is removed", async () => existsSync(join(setupDir, "rollback.json")) === false && (await restoreRow.count()) === 0, 30_000);
      assert.equal(readFileSync(cfgPath, "utf8"), cfgText, "the previous configuration is back byte for byte");
      assert.equal(existsSync(join(setupDir, "rollback.json")), false, "the rollback record is cleared after the good verify");
      assert.deepEqual(errors, [], "no page errors");
      await assertNoSecret([SENTINELS.apiKey], { page, texts: setupSentinels.texts(rig), dirs: setupSentinels.dirs(rig) });
    } finally {
      await browser.close().catch(() => {});
      rig.cleanup();
    }
  });

  test("concurrent edit: a second browser gets the conflict notice, is shown the newer draft, and can go on", async () => {
    const rig = await startRig({ clean: true });
    const { browser, context, page: pageA, errors } = await openRigPage(rig);
    try {
      const piDir = join(rig.home, ".pi", "agent");
      mkdirSync(piDir, { recursive: true, mode: 0o700 });
      chmodSync(piDir, 0o700);
      writeFileSync(join(piDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: SENTINELS.apiKey } }) + "\n", { mode: 0o600 });
      await gateIn(pageA, rig);

      const pageB = await context.newPage();
      pageB.setDefaultTimeout(30_000);
      const fault = await installWsFault(pageB);
      await pageB.goto(`${rig.url}/#/setup`);
      await pageB.locator(".setup-progress", { hasText: "Step 1 of 8" }).waitFor();
      await pageB.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));

      // B's view of the server stays on the first draft while A moves ahead.
      fault.hold("setup.state");
      await pageA.getByRole("button", { name: "Next", exact: true }).click();
      await pageA.locator(".setup-progress", { hasText: "Step 2 of 8" }).waitFor();
      await pageB.getByRole("button", { name: "Next", exact: true }).click();
      const notice = pageB.locator('[role="alert"]', { hasText: "Setup was changed in another browser" });
      await notice.waitFor({ state: "visible", timeout: 15_000 });
      assert.equal((await notice.innerText()).trim(), "Setup was changed in another browser. The newer version is shown; check it and go on.");
      fault.release();
      await pageB.locator(".setup-progress", { hasText: "Step 2 of 8" }).waitFor({ timeout: 15_000 });
      await notice.waitFor({ state: "visible" });
      // B continues from the newer draft; the server takes B's next save normally.
      await pageB.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
      await pageB.getByRole("button", { name: "Next", exact: true }).click();
      await pageB.locator(".setup-progress", { hasText: "Step 3 of 8" }).waitFor({ timeout: 15_000 });
      const saved = JSON.parse(rig.read(".local/share/herdr-webui/setup/draft.json")) as { step?: number; rev?: number };
      assert.equal(saved.step, 3, "the server holds the newer step B went on to");
      assert.deepEqual(errors, [], "no page errors");
      await assertNoSecret([SENTINELS.apiKey], { page: pageA, texts: setupSentinels.texts(rig), dirs: setupSentinels.dirs(rig) });
      await assertNoSecret([SENTINELS.apiKey], { page: pageB });
    } finally {
      await browser.close().catch(() => {});
      rig.cleanup();
    }
  });
});

// ---- (b) login + push tap, Home keyboard/search/order, Start from Home, stale catalogue (harness) ---------------------

let h: Harness;
let fxPi: PiFixture;
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
before(async () => {
  h = await startHarness();
  fxPi = createPiFixture(h);
});
after(async () => {
  while (raws.length) raws.pop()!.close();
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

async function raw(): Promise<RawClient> {
  const c = await rawClient(h);
  raws.push(c);
  return c;
}

const buttonNamed = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const hashOf = (page: Page): Promise<string> => page.evaluate(() => decodeURIComponent(location.hash));

async function anonymousLogin(): Promise<Page> {
  const context = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: LOGGED_OUT });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(h.url);
  await page.getByLabel("Token").fill(h.token);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  return page;
}

const assistantLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

test("login form then cold push tap: the exact agent's reply field gets the focus", async () => {
  const t = await h.newSession();
  const leadFile = fxPi.sessionFile("journey4-lead.jsonl", assistantLine("P4: shall we ship the release?"));
  const lead = await fxPi.namedPlantedPane("lead", "working", leadFile, t);
  // The working -> idle transition is herdr's "finished" (done): the lead is a hero item before the message file is read.
  fxPi.markWithSession(t, lead.pane, "idle", leadFile);
  await fxPi.treeOf(lead.pane, "done", t);
  const blocked = await fxPi.namedPlantedPane("backend", "blocked", undefined, t, { fresh: true });
  assert.notEqual(lead.pane, blocked.pane);

  // No stored cookie: the login form comes first (as after an expiry or a cold phone tap).
  const page = await anonymousLogin();
  await page.getByTestId("home-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("Home lists the session after the form login", async () => (await page.getByTestId("home-row").count()) > 0, 15_000);

  const marker = `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(lead.tab)}?reply=${encodeURIComponent(lead.pane)}`;
  await page.goto(marker);
  await waitUntil("the room route without a terminal detour", async () => (await hashOf(page)) === `#/s/${t.name}/room`, 20_000);
  await page.getByTestId("room-hero-reply").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the tapped pane's composer has the focus", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 15_000);
  await waitUntil("the hero shows the lead's last message", async () => /P4: shall we ship the release\?/.test(await page.getByTestId("room-hero").innerText().catch(() => "")), 15_000);
  const hero = (await page.getByTestId("room-hero").innerText()).replace(/\s+/g, " ");
  assert.match(hero, /P4: shall we ship the release\?/, "the hero shows the tapped agent's last message");
  const leadName = /^([^·]+?)\s*·\s*Lead/.exec(hero)?.[1]?.trim();
  assert.ok(leadName !== undefined && leadName !== "", `the hero names the lead: ${hero.slice(0, 80)}`);
  assert.equal(await page.getByTestId("room-hero-reply").getAttribute("aria-label"), `Prompt for ${leadName}`, "the reply field is the lead's own");
  assert.notEqual(await page.getByTestId("room-hero-reply").getAttribute("aria-label"), "Prompt for Kit", "not the blocked backend worker's field");
  assert.equal(await page.getByTestId("room-drawer").count(), 0, "the blocked worker's drawer did not open for the lead's tap");
  assert.equal(await page.getByTestId("reply-dialog").count(), 0, "the terminals' reply dialog stays closed");
});

test("Home keyboard, search and order: Tab reaches search, Enter opens a row, order puts the owner's choice first", async () => {
  const fx = makeHomeFixture({ count: 12 });
  const context = await h.browser.newContext({ viewport: { width: 1400, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const fault = await attachHomeFixture(page, fx);
  const log = trackWs(page);
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await waitUntil("12 rows", async () => (await page.getByTestId("home-row").count()) === 12, 20_000);
  assert.equal(fault.sent.filter((m) => m.t === "term.open" || m.t === "session.start" || m.t === "session.new" || m.t === "pane.prompt").length, 0, "Home starts and attaches nothing");

  // Keyboard: Tab from the first control to the search field, type, then Tab to Reset and Enter clears it.
  const docs = fx.sessions.filter((s) => s.name.startsWith("docs-")).map((s) => s.name);
  assert.equal(docs.length, 2, "two docs sessions in the fixture");
  await page.getByTestId("home-new").focus();
  let reached = false;
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "home-search")) { reached = true; break; }
    await page.keyboard.press("Tab");
  }
  assert.equal(reached, true, "Tab reaches the search field");
  await page.keyboard.type("docs");
  await waitUntil("only the docs sessions remain", async () => (await page.getByTestId("home-row").count()) === 2 && (await page.getByTestId("home-row").evaluateAll((els) => els.every((e) => (e.getAttribute("data-session") ?? "").startsWith("docs-")))), 10_000);
  assert.equal(await page.getByTestId("home-reset").isVisible(), true, "Reset appears for a filtered list");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "home-reset", "Tab moves from search to Reset");
  await page.keyboard.press("Enter");
  await waitUntil("all rows back after Reset", async () => (await page.getByTestId("home-row").count()) === 12, 10_000);

  // Keyboard: Tab to a row link and Enter opens its room.
  await page.getByTestId("home-search").focus();
  let opened: string | undefined;
  for (let i = 0; i < 30; i++) {
    const cur = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el?.getAttribute("data-testid") === "home-open") return el.closest<HTMLElement>('[data-testid="home-row"]')?.getAttribute("data-session") ?? "";
      return undefined;
    });
    if (cur !== undefined) { opened = cur; break; }
    await page.keyboard.press("Tab");
  }
  assert.ok(opened !== undefined && opened !== "", "Tab reaches a session row link");
  await page.keyboard.press("Enter");
  await waitUntil("Enter opens the focused row's room", async () => (await hashOf(page)) === `#/s/${opened}/room`, 15_000);
  await page.goBack();
  await page.getByTestId("home-page").waitFor({ state: "visible" });

  // Order: the owner's order wins over the automatic running-before-stopped order.
  const stopped = fx.sessions.find((s) => s.state === "stopped")!;
  const running = fx.sessions.find((s) => s.state === "running")!;
  const c = await raw();
  c.send({ t: "settings.order", order: [stopped.name, running.name] });
  await waitUntil("the owner's order at the top of Home", async () => {
    const names = await page.getByTestId("home-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-session")));
    return names.length === 12 && names[0] === stopped.name && names[1] === running.name;
  }, 10_000);
  assert.equal(stopped.state, "stopped");
  assert.equal(running.state, "running");
  assert.equal(log.sent.filter((m) => m.t === "term.open" || m.t === "session.new").length, 0, "Home still sent no stream or new session");
});

test("Start from Home: a stopped row starts on its explicit Start, shows progress and then opens into its room", async () => {
  await sleep(2600);
  const s = await h.newSession();
  const c = await raw();
  c.send({ t: "session.stop", name: s.name, typedName: s.name });
  await waitUntil("the throwaway session stopped", () => h.sessionList()[s.name]?.running === false, 30_000);
  const startsBefore = h.piStarts().length;
  await sleep(2600); // cooldown between session operations

  const context = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  const row = page.locator(`[data-testid="home-row"][data-session="${s.name}"]`);
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the stopped row", async () => (await row.getAttribute("data-state")) === "stopped", 10_000);
  assert.equal(await row.getByTestId("home-open").count(), 0, "a stopped row is not a link: tapping the row cannot start it");
  const start = row.getByTestId("home-start");
  await start.waitFor({ state: "visible" });
  assert.equal(await start.getAttribute("aria-label"), `Start ${s.name}`);
  await start.click();
  await waitUntil("the row is running again", async () => (await row.getAttribute("data-state")) === "running", 60_000);
  await row.getByTestId("home-open").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await row.getByTestId("home-start").count(), 0, "Start is gone once the session runs");
  assert.equal(h.piStarts().length, startsBefore, "restoring a session starts no pi");
  await row.getByTestId("home-open").click();
  await waitUntil("the room route after the row opens", async () => (await hashOf(page)) === `#/s/${s.name}/room`, 15_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
});

test("stale catalogue: a failed Refresh keeps the last good model list, names its age and offers Refresh", async () => {
  const context = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const log = trackWs(page);
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor();
  const tab = page.getByTestId("settings-tab-models");
  await tab.click();
  await waitUntil("the providers tab selected", async () => (await tab.getAttribute("aria-selected")) === "true", 10_000);
  const choose = page.getByTestId("setup-model");
  await choose.waitFor({ state: "visible", timeout: 20_000 });
  await choose.click();
  const picker = page.getByTestId("model-picker");
  await picker.waitFor({ state: "visible" });
  const claude = picker.locator('[data-testid="model-provider"][data-p="claude-bridge"]');
  await claude.waitFor({ state: "visible", timeout: 30_000 });
  await claude.click();
  const rows = picker.getByTestId("model-row");
  await rows.first().waitFor({ state: "visible" });
  const refsBefore = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-ref")));
  assert.ok(refsBefore.includes("claude-bridge/claude-sonnet-5-5"), `initial list: ${JSON.stringify(refsBefore)}`);
  const status = picker.locator(".mp-status span");
  await waitUntil("the fresh list status and Refresh", async () => /^List from \d\d:\d\d\.$/.test((await status.innerText()).trim()) && (await picker.getByTestId("model-refresh").count()) === 1, 20_000);

  // The server's refresh gap is 30 s: wait it out, then the probe fails while the old list was good.
  await sleep(31_000);
  h.setProbeMode("fail");
  await picker.getByTestId("model-refresh").click();
  await waitUntil("the stale list answer", () => log.received.some((m) => m.t === "models.list" && m.state === "ok" && m.stale === true), 15_000);
  await waitUntil("the stale status still names when the list was read", async () => /^List from \d\d:\d\d\.$/.test((await status.innerText()).trim()) && (await picker.getByTestId("model-refresh").count()) === 1, 10_000);
  assert.deepEqual(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-ref"))), refsBefore, "the last good list is kept, not emptied or replaced");
  assert.equal(await picker.getByTestId("model-refresh").innerText(), "Refresh", "Refresh is still offered");
  assert.equal(await page.getByText(/The model list could not be read/).count(), 0, "a stale list is not called a failed read");
  await choose.click(); // the settings model button toggles the picker
  await picker.waitFor({ state: "detached" });
  await assertNoSecret([SENTINELS.apiKey], { page, texts: { "app log": h.serverLog() }, dirs: { "config dir": h.configDir } });
});
