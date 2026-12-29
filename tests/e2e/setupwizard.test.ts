// [w99197bf0-t1] The first-run wizard end to end: `deploy/setup.sh web` on a fresh HOME, then a real browser through the gate and every step
// against the real server and the real engine (stubs: wizardrig.ts). First walk on a phone (360x740), the rerun on a desktop (1280).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import WebSocket from "ws";
import { cleanEnv, openSettingsTab, waitUntil as until } from "./harness.ts";
import { startRig, type Rig } from "./wizardrig.ts";

// on purpose without a login: a fresh install has none, and the second browser signs in itself
const LOGGED_OUT = { cookies: [], origins: [] };
const PHONE = { width: 360, height: 740 };
const DESKTOP = { width: 1280, height: 800 };
const EXTRA_FOLDER = "/usr/local/bin"; // root's own folder: trusted, and not on the rig's tool path
const SHOTS = process.env.WIZARD_SHOTS;

let rig: Rig;
let browser: Browser;
let page: Page;
let token = "";
const errors: string[] = [];

before(async () => {
  rig = await startRig();
  browser = await chromium.launch({ env: cleanEnv() });
  page = await (await browser.newContext({ viewport: PHONE, storageState: LOGGED_OUT })).newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close();
  rig?.cleanup();
});

/** On a failure the page is saved when WIZARD_SHOTS names a folder. */
// registered without await: top-level awaits would let node:test run `after` between two steps
function step(name: string, run: () => Promise<void>): void {
  test(name, async () => {
    try {
      await run();
      assert.deepEqual(errors, [], "no page errors");
    } catch (err) {
      if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: join(SHOTS, `${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}.png`), fullPage: true }).catch(() => {});
        console.log((await page.locator("body").innerText().catch(() => "")).slice(0, 3000));
        console.log("--- engine\n", rig.log("engine").slice(-2000), "\n--- app\n", rig.log("app").slice(-3000));
      }
      throw err;
    }
  });
}

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const check = (text: string | RegExp) => page.locator("li.setup-check").filter({ hasText: text });
const progress = (n: number) => page.locator(".setup-progress", { hasText: `Step ${n} of 8` }).waitFor();
/** No check or plan is running any more. */
const settled = () => page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
async function noOverflow(): Promise<void> {
  const [wide, view] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(wide! <= view!, `the page is ${wide} wide in a ${view} viewport`);
}
async function next(n: number): Promise<void> {
  await settled();
  await noOverflow();
  await button("Next").click();
  await progress(n);
  await settled();
}
const config = () => JSON.parse(rig.read(".config/herdr-webui/config.json")) as Record<string, unknown>;

step("a hostile Origin cannot claim the code", async () => {
  const claim = await fetch(`${rig.url}/api/setup/claim`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ code: rig.code.replaceAll("-", "") }) });
  assert.equal(claim.status, 403);
});

step("code, token, login: the wizard opens by itself", async () => {
  await page.goto(rig.url);
  await page.getByTestId("setup-code").fill(rig.code);
  await button("Unlock").click();
  token = (await page.getByTestId("setup-token").innerText()).trim();
  await noOverflow();
  await page.getByTestId("setup-saved").check();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("setup-page").waitFor();
  await progress(1);
  await settled();
});

step("step 1: the system checks, pi named first", async () => {
  await page.getByText("pi is the agent needed to fully work with the web UI.").first().waitFor();
  await check("XDG_RUNTIME_DIR").waitFor();
  await next(2);
});

step("step 2: herdr, pi and herdr's pi integration", async () => {
  await check("herdr's pi integration is missing").waitFor();
  await button("Add herdr's pi integration").click();
  await button("Yes, continue").click();
  await check("herdr's pi integration is installed").waitFor();
  await check(/herdr 0\.9\.5 at /).waitFor();
  await check(/pi found at /).waitFor();
  await next(3);
});

step("step 3: this computer only; a reload resumes here", async () => {
  await page.getByLabel(/This computer/).check();
  await settled();
  await page.reload();
  await progress(3);
  await settled();
  assert.ok(await page.getByLabel(/This computer/).isChecked(), "the answer is still there");
  await next(4);
});

step("step 4: a missing package is installed, a provider answers a test, the default model", async () => {
  const pkg = check("pi-intercom is not installed");
  await pkg.getByRole("button", { name: "Install pi-intercom" }).click();
  await button("Yes, continue").click();
  await check(/pi-intercom 0\.19\.0 is installed/).waitFor();
  await check("pi-claude-bridge is not installed").getByRole("button", { name: "Install pi-claude-bridge" }).click();
  await button("Yes, continue").click();
  await check(/pi-claude-bridge \S+ is installed/).waitFor();
  await check(/Anthropic[^]*Login saved/).waitFor();
  await button("Test: Claude Code (claude-bridge)").click();
  await button("Yes, send it").click();
  await check("Claude Code (claude-bridge)").filter({ hasText: /Answered/ }).waitFor();
  await page.getByTestId("setup-model").click();
  await page.locator('[data-testid="model-provider"][data-p="claude-bridge"]').click();
  await page.locator('[data-testid="model-row"][data-ref="claude-bridge/claude-sonnet-5-5"]').click();
  await page.getByTestId("setup-model").filter({ hasText: /sonnet/i }).waitFor();
});

step("step 4: sign in opens a session of the wizard with /login, and back", async () => {
  await button(/^Sign in: /).first().click();
  await page.waitForURL(/#\/s\/setup-[0-9a-f]{8}\/terminals/);
  await page.getByText("/login anthropic").first().waitFor();
  await page.getByRole("link", { name: "Back to setup" }).or(button("Back to setup")).click();
  await progress(4);
  await settled();
  await next(5);
});

step("step 5: a team from the browser, saved as the default team", async () => {
  await page.getByText("Start a team from the browser?").waitFor();
  await button('Save as team preset "Default team"').click();
  await page.getByText('The team preset "Default team" is saved.').waitFor();
  await next(6);
});

const job = (): { id: string; state: string } | undefined => { try { return JSON.parse(rig.read(".local/share/herdr-webui/setup/job.json")) as { id: string; state: string }; } catch { return undefined; } };
const HEADLINE: Record<string, string> = { done: "Done", failed: "Failed", rolled_back: "Failed: the previous configuration was put back" };

/** every consent ticked, Apply, and the headline the job ends with */
async function apply(): Promise<string> {
  await page.getByTestId("setup-plan").waitFor();
  await noOverflow();
  for (const box of await page.getByTestId("setup-plan").getByRole("checkbox").all()) await box.check();
  const before = job()?.id;
  await page.getByTestId("setup-plan").getByRole("button", { name: /^Apply/ }).click();
  // the last job's card stays on the page until the new job arrives: wait for the server's job first, then for its headline
  await until("the new apply job ends", () => { const j = job(); return j !== undefined && j.id !== before && j.state !== "running"; }, 90_000);
  const head = HEADLINE[job()!.state]!;
  await page.getByTestId("setup-job").locator('[role="status"] strong').getByText(head, { exact: true }).waitFor();
  await settled();
  return head;
}
const restarts = () => rig.log("systemctl").split("\n").filter((l) => l.includes("restart herdr-webui")).length;

step("step 6 skipped; step 7: the plan, one tick per consent, apply and the restart", async () => {
  await next(7);
  const before = restarts();
  assert.equal(await apply(), "Done", await page.getByTestId("setup-job").innerText());
  assert.ok(restarts() > before, "the service was restarted");
  assert.ok(typeof config().teamSetupDir === "string", "the team feature is configured");
  assert.equal(config().port, rig.port, "nobody asked for another port");
  await next(8);
});

step("step 8: the final checks and a test session", async () => {
  await settled();
  await check("the service runs this version").waitFor();
  await check("The server sent its session list").waitFor();
  await button("Start a test session").click();
  await button("Yes, continue").click();
  await check("pi started in your working folder, without a model call").waitFor({ timeout: 60_000 });
  await noOverflow();
});

step("step 8: the first team starts from the filled dialog", async () => {
  await page.waitForTimeout(2600); // the server's cooldown between session operations: the test session was one
  await button("Create your first team").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Session name").fill("shop");
  await dlg.getByTestId("team-picker").waitFor();
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByTestId("team-confirm-start").click();
  await dlg.getByTestId("team-result").waitFor({ timeout: 90_000 });
});

step("step 8: the team takes its first task, and the lead answers", async () => {
  await page.getByTestId("team-open").click();
  await button("Give the team its first task").click();
  const task = page.getByTestId("assign-dialog");
  await task.getByTestId("assign-lead").click();
  await task.getByTestId("assign-text").fill("Add a health check to the shop");
  await task.getByTestId("assign-submit").click();
  await page.getByTestId("assign-receipt").waitFor({ timeout: 20_000 });
  // the server types the GO line into the lead's empty input box; the stub lead answers with `herdr-queue done`
  await until("the lead got the task and closed it", () => /^ok \S+ done$/m.test(rig.log("pi-input")), 40_000);
  assert.match(rig.log("pi-input"), /^GO \S+: the owner gave you an objective\./m);
  await page.getByTestId("assign-receipt").getByRole("link", { name: "Open assignment" }).click();
  await page.getByText("the health check is in").first().waitFor();
  await noOverflow();
});

step("Finish closes the wizard and deletes its sessions", async () => {
  await page.goto(`${rig.url}/#/setup`);
  await progress(8);
  await settled();
  await button("Finish").click();
  await page.waitForURL((u) => u.hash === "#/");
  await until("the wizard's sessions are gone", () => !/setup-(check-)?[0-9a-f]{8}/.test(rig.herdr("session", "list", "--json")), 30_000);
});

/** A second browser, logging in with the token on the install that is now there. */
async function freshLogin(): Promise<Page> {
  const p = await (await browser.newContext({ viewport: DESKTOP, storageState: LOGGED_OUT })).newPage();
  p.setDefaultTimeout(30_000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(rig.url);
  await p.getByLabel("Token").fill(token);
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.getByTestId("settings-open").waitFor();
  return p;
}
/** The wizard is asked for once the socket is up: give the answer time to arrive before saying it did not open. */
async function staysHome(p: Page): Promise<void> {
  await p.waitForTimeout(2500);
  assert.ok(!new URL(p.url()).hash.startsWith("#/setup"), `the wizard opened by itself: ${p.url()}`);
  assert.equal(await p.getByTestId("setup-page").count(), 0);
}

step("an existing install never opens the wizard", async () => {
  await page.context().close();
  page = await freshLogin();
  await staysHome(page);
});

step("a logged-in browser on a hostile Origin gets no socket, so no setup message", async () => {
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const status = (origin: string) => new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(`${rig.url.replace("http", "ws")}/ws`, { headers: { Origin: origin, Cookie: cookie } });
    ws.on("open", () => { ws.close(); resolve(101); });
    ws.on("unexpected-response", (_req, res) => { ws.terminate(); resolve(res.statusCode!); });
    ws.on("error", reject);
  });
  assert.equal(await status(rig.url), 101, "the same cookie is good on the app's own origin");
  assert.equal(await status("https://evil.example"), 403);
});

step("Run setup again opens the wizard on what is installed, and a rerun left open does not open by itself", async () => {
  await page.getByTestId("settings-open").click();
  await openSettingsTab(page, "diagnostics");
  await page.getByRole("link", { name: "Run setup again" }).click();
  await progress(1);
  await settled();
  await next(2);
  const other = await freshLogin();
  await staysHome(other);
  await other.context().close();
});

step("a rerun changes one value; a restart that fails puts the old configuration back", async () => {
  await page.locator("#setup-folder").fill(EXTRA_FOLDER);
  await button("Add a folder").click();
  await page.getByRole("button", { name: `Remove ${EXTRA_FOLDER}` }).waitFor();
  for (const n of [3, 4, 5, 6, 7]) await next(n);
  const before = config();
  rig.failNextStart();
  assert.equal(await apply(), "Failed: the previous configuration was put back", await page.getByTestId("setup-job").innerText());
  assert.deepEqual(config(), before);
});

step("the same change applies on the second try", async () => {
  const before = config();
  await button("Review again").click();
  await settled();
  assert.equal(await apply(), "Done", await page.getByTestId("setup-job").innerText());
  const now = config();
  assert.ok(String(now.sessionPath).split(":").includes(EXTRA_FOLDER), String(now.sessionPath));
  assert.deepEqual({ ...now, sessionPath: before.sessionPath }, before, "nothing else changed");
});
