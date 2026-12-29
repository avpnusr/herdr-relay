// Journey 3 (lc130-e1): monitor only. On a clean host with an existing herdr session and no Pi login, the first-run
// choice "Monitor existing sessions" confirms, finishes without touching pi/provider settings or the model list, lands
// on Home with the existing session visible, and later visits stay on Home. Real app, fake pi (wizardrig clean mode),
// real herdr, temp HOME only.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { after, before, test } from "node:test";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { cleanEnv, openSettingsTab, waitUntil as until } from "./harness.ts";
import { startRig, type Rig } from "./wizardrig.ts";
import { SENTINELS, assertNoSecret } from "./sentinels.ts";

const DESKTOP = { width: 1280, height: 860 };

let rig: Rig;
let browser: Browser;
let page: Page;
let server: ChildProcess | undefined;
const errors: string[] = [];
const socket = () => join(rig.home, ".config", "herdr", "sessions", "mon", "herdr.sock");

before(async () => {
  rig = await startRig({ clean: true });
  const project = join(rig.base, "shop");
  mkdirSync(project, { mode: 0o755 });
  // An existing herdr session (no Pi, no model) the monitor-only visitor must still be able to see.
  const env = { HOME: rig.home, XDG_CONFIG_HOME: join(rig.home, ".config"), PATH: `${join(rig.home, ".local", "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, LANG: "C.UTF-8" };
  server = spawn(rig.herdrBin, ["--session", "mon", "server"], { env, stdio: "ignore" });
  await until("the planted herdr socket", () => existsSync(socket()), 15_000);
  const out = rig.herdr("--session", "mon", "workspace", "create", "--cwd", project, "--label", "mon", "--no-focus");
  const pane = (JSON.parse(out) as { result?: { root_pane?: { pane_id?: string } } }).result?.root_pane?.pane_id;
  assert.ok(pane !== undefined, `workspace create: ${out.slice(0, 300)}`);
  browser = await chromium.launch({ env: cleanEnv() });
  page = await (await browser.newContext({ viewport: DESKTOP, storageState: { cookies: [], origins: [] } })).newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close().catch(() => {});
  if (server?.pid !== undefined) { try { process.kill(-server.pid, "SIGKILL"); } catch { /* gone */ } try { server.kill("SIGKILL"); } catch { /* gone */ } }
  rig?.cleanup();
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const progress = (n: number) => page.locator(".setup-progress", { hasText: `Step ${n} of 8` }).waitFor();
const settled = () => page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));

test("monitor only: existing session stays visible on Home without Pi, no provider settings written, no reopening", async () => {
  await page.goto(rig.url);
  await page.getByTestId("setup-code").fill(rig.code);
  await button("Unlock").click();
  await page.getByTestId("setup-token").waitFor();
  await page.getByTestId("setup-saved").check();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("setup-page").waitFor();
  await progress(1);
  await settled();

  // Four ways are offered; monitor works before a provider exists and shows no model picker/provider rows.
  for (const v of ["existing", "provider", "local", "monitor"]) assert.equal(await page.locator(`button.setup-way[data-intent="${v}"]`).count(), 1, `way ${v}`);
  assert.equal(await page.getByTestId("setup-model").count(), 0, "no default model chosen yet");
  assert.equal(await page.getByTestId("provider-row-openai").count(), 0, "no provider rows on step 1");
  await page.locator('button.setup-way[data-intent="monitor"]').click();
  const confirm = page.getByRole("group", { name: "Monitor existing sessions" });
  await confirm.waitFor();
  assert.match((await confirm.innerText()).replace(/\s+/g, " "), /Setup ends here and nothing about pi or a provider is set up\. To add pi later: Settings, System health, Run setup again\./);
  assert.equal(await page.getByTestId("setup-model").count(), 0, "still no model picker");

  // Nothing was written to Relay's settings or to Pi before finishing.
  const settingsFile = join(rig.home, ".config", "herdr-webui", "settings.json");
  assert.equal(existsSync(settingsFile), false, "no settings.json before finish");
  assert.equal(existsSync(join(rig.home, ".pi", "agent", "auth.json")), false, "no Pi login");
  assert.equal(existsSync(join(rig.home, ".pi", "agent", "settings.json")), false, "no Pi settings");

  await confirm.getByRole("button", { name: "Finish without a model" }).click();
  await page.waitForURL((u) => u.hash === "#/", { timeout: 30_000 });
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  const row = page.locator('[data-testid="home-row"][data-session="mon"]');
  await row.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await row.getAttribute("data-state"), "running", "the existing session is listed while running");
  assert.match(await row.innerText(), /running/i, "its state is readable");
  assert.equal(await page.getByTestId("home-finish-setup").count(), 0, "a finished draft offers no finish-setup banner");

  // The draft is finished and carries no first-run choice; settings and pi remain untouched.
  const draft = JSON.parse(rig.read(".local/share/herdr-webui/setup/draft.json")) as { finished?: boolean; answers?: Record<string, unknown> };
  assert.equal(draft.finished, true, "draft is finished");
  assert.equal(draft.answers?.["setup.intent"], undefined, "the intent is removed before finish");
  assert.equal(existsSync(settingsFile), false, "finish wrote no settings.json");
  assert.equal(existsSync(join(rig.home, ".pi", "agent", "auth.json")), false, "no Pi auth written");
  assert.equal(existsSync(join(rig.home, ".pi", "agent", "settings.json")), false, "no Pi settings written");

  // The wizard does not reopen on later visits or reloads; the session row opens straight into its room.
  await page.goto(`${rig.url}/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  assert.ok(["", "#/"].includes(new URL(page.url()).hash), `root stays on Home: ${page.url()}`);
  assert.equal(await page.getByTestId("setup-page").count(), 0, "no first-run setup on a later visit");
  await page.reload();
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("setup-page").count(), 0, "no first-run setup on reload");

  // A monitoring-only user can still open the session room and add Pi later from Settings -> System health.
  await page.locator('[data-testid="home-row"][data-session="mon"] [data-testid="home-open"]').click();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor();
  await openSettingsTab(page, "diagnostics");
  assert.match(await page.getByTestId("settings-panel").innerText(), /Run setup again/, "the health tab shows how to add Pi later");
  assert.deepEqual(errors, [], "no page errors");
  await assertNoSecret([SENTINELS.apiKey], {
    page,
    texts: { "app log": rig.log("app"), "engine log": rig.log("engine"), "pi log": rig.log("pi-input") },
    dirs: {
      "config dir": join(rig.home, ".config", "herdr-webui"),
      "setup data": join(rig.home, ".local", "share", "herdr-webui", "setup"),
    },
  });
});
