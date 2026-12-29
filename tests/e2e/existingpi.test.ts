// [lc130-e4 P1-2] Existing Pi setup journey: a seeded temp Pi home (login, extension, unrelated settings, pi-intercom),
// the real wizard door from wizardrig.ts (real app, real setup.sh web, real herdr, fake pi and npm/systemd stubs), the real
// browser. Presses "Use my existing Pi setup", sees the saved login and an answered reply test, applies and restarts,
// then checks every seeded Pi file is byte-identical. Temp HOME only; no real provider, key or network.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { cleanEnv, waitUntil as until } from "./harness.ts";
import { startRig, type Rig } from "./wizardrig.ts";

const DESKTOP = { width: 1280, height: 860 };
const LOGGED_OUT = { cookies: [], origins: [] };
const AUTH_KEY = "sk-SENTINEL-lc130-existing-auth";

let rig: Rig;
let browser: Browser;
let page: Page;
const errors: string[] = [];
let seeded = new Map<string, Buffer>();
let agentDir = "";

/** Every regular file under the seeded Pi home, keyed by its relative path. */
function snapshot(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(dir, p), readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

/** Models the existing Pi login lists: Anthropic is the one provider this journey has. */
function seedModels(): void {
  const models = {
    default: { p: "anthropic", id: "claude-sonnet-4-5" },
    providers: [{ p: "anthropic", name: "Anthropic", n: 1 }],
    models: [{ p: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", ctx: 200000 }],
  };
  writeFileSync(join(rig.stateDir, "models"), `HERDR-MODELS ${JSON.stringify(models)}\n`, { mode: 0o600 });
}

/** A seeded Pi home that is already set up: a saved login, a user extension, unrelated settings, models.json and pi-intercom. */
function seedPiHome(): void {
  agentDir = join(rig.home, ".pi", "agent");
  for (const d of [join(rig.home, ".pi"), agentDir, join(agentDir, "extensions"), join(agentDir, "agents")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  // the real herdr integration install against this temp HOME (so step 2 needs no fix and is skipped)
  rig.herdr("integration", "install", "pi");
  assert.ok(existsSync(join(agentDir, "extensions", "herdr-agent-state.ts")), "herdr installed its pi integration into the temp HOME");
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", refresh: AUTH_KEY, access: AUTH_KEY, expires: 4102444800000 } }) + "\n", { mode: 0o600 });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark", compaction: { enabled: true }, keepMe: "lc130" }, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(join(agentDir, "models.json"), '{\n  "providers": {}\n}\n', { mode: 0o600 });
  writeFileSync(join(agentDir, "extensions", "lc130-existing.ts"), "export default function () {}\n", { mode: 0o600 });
  writeFileSync(join(agentDir, "agents", "mine.md"), "# my own persona\n", { mode: 0o600 });
  const pkg = join(agentDir, "npm", "node_modules", "pi-intercom");
  mkdirSync(pkg, { recursive: true, mode: 0o755 });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "pi-intercom", version: "0.19.0" }) + "\n", { mode: 0o644 });
  seeded = snapshot(agentDir);
  assert.ok(seeded.has("auth.json") && seeded.has("extensions/lc130-existing.ts") && seeded.has("extensions/herdr-agent-state.ts"), "the seed took the files to compare");
}

before(async () => {
  rig = await startRig();
  seedPiHome();
  seedModels();
  browser = await chromium.launch({ env: cleanEnv() });
  page = await (await browser.newContext({ viewport: DESKTOP, storageState: LOGGED_OUT })).newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close();
  rig?.cleanup();
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const progress = (n: number) => page.locator(".setup-progress", { hasText: `Step ${n} of 8` }).waitFor();
const settled = () => page.waitForFunction(() => !/Checking…|Planning…|Loading setup…/.test(document.body.innerText));
async function next(n: number): Promise<void> { await settled(); await button("Next").click(); await progress(n); await settled(); }
const job = (): { id: string; state: string } | undefined => { try { return JSON.parse(rig.read(".local/share/herdr-webui/setup/job.json")) as { id: string; state: string }; } catch { return undefined; } };
const restarts = () => rig.log("systemctl").split("\n").filter((l) => l.includes("restart herdr-webui")).length;
const flat = async (loc: { innerText(): Promise<string> }): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();

test("existing Pi setup: Login saved, reply test Answered, Apply restarts, every seeded Pi file is byte-identical", async () => {
  // Gate -> step 1 -> "Use my existing Pi setup".
  await page.goto(rig.url);
  await page.getByTestId("setup-code").fill(rig.code);
  await button("Unlock").click();
  await page.getByTestId("setup-token").waitFor();
  await page.getByTestId("setup-saved").check();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("setup-page").waitFor();
  await progress(1);
  await settled();

  const existing = button(/Use my existing Pi setup/);
  await existing.waitFor({ state: "visible" });
  await until("the existing-Pi choice is enabled", () => existing.isEnabled(), 15_000);
  await existing.click();
  // The seeded Pi home already has herdr's integration and pi: step 2 needs no fix.
  await progress(4);
  await settled();
  assert.equal(await page.locator(".setup-progress").innerText().then((t) => t.includes("Step 4 of 8")), true);

  // The seeded login is reported as saved and its model is listed.
  const row = page.getByTestId("provider-row-anthropic");
  await row.waitFor({ state: "visible", timeout: 30_000 });
  await until("Anthropic shows the saved login and its listed model", async () => {
    const t = await flat(row);
    return /Login saved/.test(t) && /1 model listed/.test(t);
  }, 30_000);
  assert.match(await flat(row), /Anthropic/);

  // Reply test: confirm, send, Answered.
  await row.getByRole("button", { name: "Test: Anthropic", exact: true }).click();
  const testGroup = row.getByRole("group", { name: "Test Anthropic", exact: true });
  await testGroup.waitFor({ state: "visible" });
  assert.match(await flat(testGroup), /Sends one short message to anthropic\/claude-sonnet-4-5\./);
  await testGroup.getByRole("button", { name: "Yes, send it" }).click();
  await until("the reply test is Answered", async () => /Reply test Answered/.test(await flat(row)), 30_000);

  // Leave step 4 with Pi's default (no default click needed) and keep the default team so Apply changes the config and restarts.
  await next(5);
  await page.getByText("Start a team from the browser?").waitFor();
  await page.getByTestId("team-picker").waitFor({ timeout: 30_000 });
  await next(6);
  await next(7);
  await page.getByTestId("setup-plan").waitFor();
  for (const box of await page.getByTestId("setup-plan").getByRole("checkbox").all()) await box.check();
  const beforeJob = job()?.id;
  const beforeRestarts = restarts();
  await page.getByTestId("setup-plan").getByRole("button", { name: /^Apply/ }).click();
  await until("the apply job ends", () => { const j = job(); return j !== undefined && j.id !== beforeJob && j.state !== "running"; }, 90_000);
  assert.equal(job()!.state, "done", `apply job: ${JSON.stringify(job())}`);
  await page.getByTestId("setup-job").locator('[role="status"] strong').getByText("Done", { exact: true }).waitFor();
  assert.ok(restarts() > beforeRestarts, "the service restarted after the config changed");
  await settled();
  await next(8);
  await settled();
  await button("Finish").click();
  await page.waitForURL((u) => u.hash === "#/", { timeout: 30_000 });
  await page.getByTestId("home-page").waitFor();

  // Every file the owner's Pi home held before the wizard is still byte-identical after the restart.
  for (const [rel, want] of seeded) {
    const p = join(agentDir, rel);
    assert.ok(existsSync(p), `seeded Pi file is still there: ${rel}`);
    assert.equal(Buffer.compare(want, readFileSync(p)), 0, `seeded Pi file changed byte for byte: ${rel}`);
  }
  assert.equal((await page.locator("body").innerText()).includes(AUTH_KEY), false, "the seeded login is not on the page");
  assert.deepEqual(errors, [], "no page errors");
});
