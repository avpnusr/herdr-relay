// Journey 1 (lc130-e1): a clean host with one API key. Fake pi (wizardrig clean mode) emits the real pi 1.12.0 event
// shapes, saves its own synthetic credential on /login openai, reports its session and model tokens to herdr, and writes
// the first task's report. Real app, real deploy/setup.sh web, real team script, real herdr, temp HOME only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { chooseTeam, cleanEnv, waitUntil as until } from "./harness.ts";
import { startRig, type Rig } from "./wizardrig.ts";
import { SENTINELS, assertNoSecret } from "./sentinels.ts";

const DESKTOP = { width: 1280, height: 860 };
const SAMPLE_TASK = "Read this project's README, check the setup instructions against the files, and hand in a short report with three findings. Do not change project files.";

let rig: Rig;
let browser: Browser;
let page: Page;
const errors: string[] = [];

before(async () => {
  rig = await startRig({ clean: true });
  browser = await chromium.launch({ env: cleanEnv() });
  page = await (await browser.newContext({ viewport: DESKTOP, storageState: { cookies: [], origins: [] } })).newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close();
  rig?.cleanup();
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const check = (text: string | RegExp) => page.locator("li.setup-check").filter({ hasText: text });
const progress = (n: number) => page.locator(".setup-progress", { hasText: `Step ${n} of 8` }).waitFor();
const settled = () => page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
async function showModels(): Promise<void> {
  const b = page.getByTestId("roster-models");
  await b.waitFor({ state: "visible", timeout: 30_000 });
  if ((await b.getAttribute("aria-pressed")) !== "true") await b.click();
}
async function next(n: number): Promise<void> { await settled(); await button("Next").click(); await progress(n); await settled(); }
const job = (): { id: string; state: string } | undefined => { try { return JSON.parse(rig.read(".local/share/herdr-webui/setup/job.json")) as { id: string; state: string }; } catch { return undefined; } };

async function apply(): Promise<void> {
  await page.getByTestId("setup-plan").waitFor();
  for (const box of await page.getByTestId("setup-plan").getByRole("checkbox").all()) await box.check();
  const before = job()?.id;
  await page.getByTestId("setup-plan").getByRole("button", { name: /^Apply/ }).click();
  await until("the apply job ends", () => { const j = job(); return j !== undefined && j.id !== before && j.state !== "running"; }, 90_000);
  assert.equal(job()!.state, "done", `apply job: ${JSON.stringify(job())}`);
  await page.getByTestId("setup-job").locator('[role="status"] strong').getByText("Done", { exact: true }).waitFor();
  await settled();
}

test("clean host, one API key: finish setup, Solo and Pair start, sample task, deliverable opened, reported model", async () => {
  const project = join(rig.base, "shop");
  mkdirSync(project, { mode: 0o755 });

  // Gate -> step 1 -> "Connect a provider".
  await page.goto(rig.url);
  await page.getByTestId("setup-code").fill(rig.code);
  await button("Unlock").click();
  await page.getByTestId("setup-token").waitFor();
  await page.getByTestId("setup-saved").check();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("setup-page").waitFor();
  await progress(1);
  await settled();
  await button(/Connect a provider/).click();
  const stepNow = async (): Promise<number> => Number(/Step (\d) of 8/.exec(await page.locator(".setup-progress").innerText())?.[1]);
  await until("the provider intent moves to step 2 or 4", async () => [2, 4].includes(await stepNow()), 10_000);
  if ((await stepNow()) === 2) {
    await check("herdr's pi integration is missing").waitFor();
    await button("Add herdr's pi integration").click();
    await button("Yes, continue").click();
    await check("herdr's pi integration is installed").waitFor();
    await next(3);
    await page.getByLabel(/This computer/).check();
    await next(4);
  }
  await progress(4);

  // P2-1: the one-provider journey installs only the package a team needs; no other provider package is clicked.
  const intercom = page.getByRole("button", { name: "Install pi-intercom", exact: true });
  if ((await intercom.count()) > 0) {
    await intercom.click();
    await button("Yes, continue").click();
    await check(/pi-intercom .* is installed/).waitFor();
  }

  // Sign in OpenAI with the API key through pi's own /login (no key is typed or sent by the UI).
  const row = page.getByTestId("provider-row-openai");
  await row.waitFor({ state: "visible", timeout: 30_000 });
  await until("OpenAI has no login yet", async () => /No login saved/.test(await row.innerText()), 15_000);
  await row.getByRole("button", { name: "Sign in: OpenAI" }).click();
  await page.waitForURL(/#\/s\/setup-[0-9a-f]{8}\/terminals/);
  await page.getByText("/login openai").first().waitFor();
  await page.locator(".main .term-wrap .xterm-screen").first().click();
  await page.keyboard.type("/login openai");
  await page.keyboard.press("Enter");
  await until("pi saved its fake OpenAI credential", () => existsSync(join(rig.stateDir, "openai-key")), 15_000);
  await page.getByRole("link", { name: "Back to setup" }).or(page.getByRole("button", { name: "Back to setup" })).click();
  await progress(4);
  await settled();
  // The model probe has a 30 s refresh gap: wait it out, then Check again pulls the list the new login sees.
  await page.waitForTimeout(31_000);
  await button("Check again").click();
  await until("OpenAI row shows the saved key and listed models", async () => {
    const t = await row.innerText().catch(() => "");
    return /Login saved \(API key\)/.test(t) && /2 models listed/.test(t);
  }, 45_000);
  await row.getByRole("button", { name: "Test: OpenAI", exact: true }).click();
  await row.getByRole("button", { name: "Yes, send it" }).click();
  await until("OpenAI reply test answered", async () => /Answered/.test(await row.innerText().catch(() => "")), 45_000);
  assert.match(await row.innerText(), /Answered/);

  // Choose the Relay default model openai/gpt-5.2.
  await page.getByTestId("setup-model").click();
  await page.locator('[data-testid="model-provider"][data-p="openai"]').click();
  await page.locator('[data-testid="model-row"][data-ref="openai/gpt-5.2"]').click();
  await page.getByTestId("setup-model").filter({ hasText: /gpt-5\.2/i }).waitFor();
  await next(5);
  // The settings write limiter allows two per second; saving the preset right after the default-model choice can be refused once, so retry like an owner would.
  const savedText = page.getByText('The team preset "Default team" is saved.');
  const savePresetBtn = button('Save as team preset "Default team"');
  await savePresetBtn.waitFor();
  let saved = false;
  for (let i = 0; i < 4 && !saved; i++) {
    if (await savePresetBtn.count() > 0) await savePresetBtn.click();
    saved = await savedText.waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false);
    if (!saved) await page.waitForTimeout(1200);
  }
  assert.equal(saved, true, "the team preset is confirmed by the server");
  await next(6);
  await next(7);
  await apply();
  await next(8);
  await settled();
  await button("Finish").click();
  await page.waitForURL((u) => u.hash === "#/", { timeout: 30_000 });
  await page.getByTestId("home-page").waitFor();
  await page.waitForTimeout(2600); // the server's 2 s cooldown after the setup session delete

  // The credential is a synthetic sentinel; it must not reach the page, logs or config.
  await assertNoSecret([SENTINELS.apiKey], {
    page,
    texts: { "app log": rig.log("app"), "engine log": rig.log("engine"), "pi log": rig.log("pi-input") },
    dirs: {
      "config dir": join(rig.home, ".config", "herdr-webui"),
      "setup data": join(rig.home, ".local", "share", "herdr-webui", "setup"),
      "queue data": join(rig.home, ".local", "share", "herdr-webui", "queue"),
      "work data": join(rig.home, ".local", "share", "herdr-webui", "work"),
    },
  });

  // Solo with the Relay default openai/gpt-5.2, reporting its model to herdr.
  await page.getByTestId("home-new").click();
  let dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(project);
  await dlg.getByLabel("Session name").fill("solo-e1");
  await until("Solo model shows the Relay default", async () => /gpt-5\.2/i.test(await dlg.getByTestId("solo-model").innerText()), 10_000);
  await dlg.getByTestId("new-session-submit").click();
  await until("the Solo room opens", async () => (await page.evaluate(() => decodeURIComponent(location.hash))) === "#/s/solo-e1/room", 60_000);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 30_000 });
  await until("the Solo pi was launched with openai/gpt-5.2", () => rig.log("pi").split("\n").some((l) => /--provider openai --model gpt-5\.2\b/.test(l)), 30_000);
  await showModels();
  await until("the Solo card reports the model", async () => {
    const chips = page.locator('[data-testid="card-model"]');
    const n = await chips.count();
    for (let i = 0; i < n; i++) if ((await chips.nth(i).getAttribute("title").catch(() => "")) === "gpt-5.2") return true;
    return false;
  }, 30_000);

  // Pair from Home: the team result panel offers the sample task; copy it, then give it as the first task.
  await page.goto(`${rig.url}/#/`);
  await page.waitForTimeout(2600); // cooldown after the Solo start
  await page.getByTestId("home-new").click();
  dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(project);
  await dlg.getByLabel("Session name").fill("pair-e1");
  await dlg.getByTestId("team-mode-team").waitFor({ state: "visible", timeout: 20_000 });
  await chooseTeam(dlg, "team-mode-team");
  await dlg.getByTestId("team-picker").waitFor();
  await until("Pair: 1 worker", async () => (await dlg.getByTestId("team-status").innerText()).trim() === "Pair: 1 worker.", 10_000);
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByTestId("team-confirm").waitFor();
  await dlg.getByTestId("team-confirm-start").click();
  await dlg.getByTestId("team-result").waitFor({ timeout: 90_000 });
  assert.equal((await dlg.getByTestId("team-sample").locator(".team-sample-text").innerText()).trim(), SAMPLE_TASK, "the sample task text is shown");
  assert.equal(await dlg.getByTestId("team-sample-copy").count(), 1, "the sample task has its copy button");
  await dlg.getByTestId("team-open").click();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 30_000 });
  await until("the Pair lead was launched with openai/gpt-5.2", () => rig.log("pi").split("\n").filter((l) => /--provider openai --model gpt-5\.2\b/.test(l)).length >= 3, 45_000);
  await showModels();
  await until("the Pair cards report the model", async () => {
    const chips = page.locator('[data-testid="card-model"]');
    const n = await chips.count();
    if (n < 2) return false;
    for (let i = 0; i < n; i++) if ((await chips.nth(i).getAttribute("title").catch(() => "")) !== "gpt-5.2") return false;
    return true;
  }, 45_000);

  // First task with the sample text: the fake lead writes first-task.md and closes it with --report.
  await button("Give the team its first task").click();
  const assign = page.getByTestId("assign-dialog");
  await assign.waitFor();
  await assign.getByTestId("assign-lead").click();
  await assign.getByTestId("assign-text").fill(SAMPLE_TASK);
  await assign.getByTestId("assign-submit").click();
  await page.getByTestId("assign-receipt").waitFor({ timeout: 20_000 });
  await until("the lead closed the task with the report", () => /^ok \S+ done$/m.test(rig.log("pi-input")), 45_000);
  await page.getByTestId("assign-receipt").getByRole("button", { name: "Close" }).click();

  // Open the deliverable from the library and read the file.
  await page.goto(`${rig.url}/#/s/pair-e1/deliverables`);
  const drow = page.getByTestId("deliverable-row").first();
  await drow.waitFor({ state: "visible", timeout: 30_000 });
  await drow.click();
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await until("the report text in the deliverable viewer", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("FIRST-TASK-REPORT"), 30_000);

  // P2-4: the same first deliverable opens at a phone viewport too, without sideways scroll.
  const phone = await (await browser.newContext({ viewport: { width: 360, height: 740 }, storageState: await page.context().storageState() })).newPage();
  phone.setDefaultTimeout(30_000);
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.goto(`${rig.url}/#/s/pair-e1/deliverables`);
  const phoneRow = phone.getByTestId("deliverable-row").first();
  await phoneRow.waitFor({ state: "visible", timeout: 30_000 });
  await phoneRow.click();
  const phoneViewer = phone.getByTestId("deliverable-viewer");
  await phoneViewer.waitFor({ state: "visible", timeout: 30_000 });
  await until("the report text in the deliverable viewer on a phone", async () => (await phoneViewer.innerText()).includes("FIRST-TASK-REPORT"), 30_000);
  const [sw, cw] = await phone.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(sw <= cw, `the deliverable viewer is ${sw} wide in a ${cw} phone viewport`);
  await phone.context().close();

  // P2-1: only pi-intercom was installed and every launch line names the one provider, openai.
  const piLog = rig.log("pi");
  const launches = piLog.split("\n").filter((l) => l !== "" && !l.startsWith("--version") && !l.startsWith("auth ") && !l.startsWith("install "));
  assert.ok(launches.some((l) => /--provider openai\b/.test(l)), "the openai provider was launched");
  for (const line of launches) {
    const m = /(?:^|\s)--provider\s+(\S+)/.exec(line);
    if (m !== null) assert.equal(m[1], "openai", `a launch names another provider: ${line}`);
    assert.equal(/--provider\s+(?:claude-bridge|ollama-cloud)\b/.test(line), false, `a launch names another provider: ${line}`);
  }
  assert.equal(piLog.split("\n").some((l) => /^install npm:pi-(claude-bridge|ollama-cloud)/.test(l)), false, "no other provider package was installed");
  assert.equal(existsSync(join(rig.home, ".pi", "agent", "npm", "node_modules", "pi-claude-bridge")), false, "pi-claude-bridge was not installed");

  assert.deepEqual(errors, [], "no page errors");
  await assertNoSecret([SENTINELS.apiKey], {
    page,
    texts: { "app log": rig.log("app"), "engine log": rig.log("engine"), "pi log": rig.log("pi-input"), "pi argv": rig.log("pi") },
    dirs: {
      "config dir": join(rig.home, ".config", "herdr-webui"),
      "setup data": join(rig.home, ".local", "share", "herdr-webui", "setup"),
      "queue data": join(rig.home, ".local", "share", "herdr-webui", "queue"),
      "work data": join(rig.home, ".local", "share", "herdr-webui", "work"),
    },
  });
});
