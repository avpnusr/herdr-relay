// [lc130-e3] Settings key entry, replace, manage connection and disconnect in a real browser:
// fake pi package and fake systemd-run (no network), synthetic sentinels only, real app + WebSocket + chromium,
// throwaway herdr session and temp HOME from the harness. No product file is changed here.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { openPage, sleep, startHarness, waitUntil, type Harness } from "./harness.ts";
import { SENTINELS, assertNoSecret, makeSentinel } from "./sentinels.ts";

const KEY1 = SENTINELS.providerKey;
const KEY2 = makeSentinel("provider-key-two");
const KEYA = makeSentinel("endpoint-key-one");
const KEYB = makeSentinel("endpoint-key-two");
const DESKTOP = { width: 1280, height: 900 };

const fakePackageSource = (): string => `
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
export class ModelRuntime {
  static async create(opts) {
    if (opts.refreshOnCreate !== false) throw new Error("refreshOnCreate");
    if (opts.allowModelNetwork !== false) throw new Error("network");
    return new ModelRuntime(opts);
  }
  constructor(opts) { this.authPath = opts.authPath; }
  read() {
    if (!existsSync(this.authPath)) return {};
    try { const j = JSON.parse(readFileSync(this.authPath, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
  }
  write(j) { mkdirSync(dirname(this.authPath), { recursive: true, mode: 0o700 }); writeFileSync(this.authPath, JSON.stringify(j) + "\\n", { mode: 0o600 }); }
  async login(provider, type, interaction) {
    if (type !== "api_key") throw new Error("type");
    const key = await interaction.prompt({ type: "secret", message: "API key" });
    if (JSON.stringify(process.argv).includes(key) || JSON.stringify(process.env).includes(key)) throw new Error("LEAK");
    const j = this.read(); j[provider] = { type: "api_key", key }; this.write(j);
    return { type: "api_key", key };
  }
  async logout(provider) {
    const j = this.read(); delete j[provider]; this.write(j);
  }
}
`;

const fakeSystemdRun = (): string => `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
const home = process.env.HOME || "";
const authFile = path.join(home, ".pi", "agent", "auth.json");
const modelsFile = path.join(home, ".pi", "agent", "models.json");
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const auth = readJson(authFile, {});
const models = readJson(modelsFile, { providers: {} });
if (args.some((a) => a.endsWith("modelprobe-ext.ts"))) {
  const providers = [], list = [];
  if (auth && Object.prototype.hasOwnProperty.call(auth, "openai")) {
    providers.push({ p: "openai", name: "OpenAI", n: 1 });
    list.push({ p: "openai", id: "gpt-5.2", name: "GPT-5.2", ctx: 128000 });
  }
  const blocks = models && models.providers && typeof models.providers === "object" ? models.providers : {};
  for (const [id, block] of Object.entries(blocks)) {
    if (!/^relay-[a-z0-9][a-z0-9-]{0,11}-[0-9a-f]{8}$/.test(id)) continue;
    const entry = auth && Object.prototype.hasOwnProperty.call(auth, id) ? auth[id] : undefined;
    const savedKey = entry && entry.type === "api_key";
    const blockKey = block && typeof block === "object" && typeof block.apiKey === "string";
    const bmodels = block && Array.isArray(block.models) ? block.models : [];
    if (bmodels.length === 0) continue;
    const name = block && typeof block.name === "string" && block.name ? block.name : id;
    providers.push({ p: id, name, n: savedKey || blockKey ? bmodels.length : 0 });
    if (savedKey || blockKey) for (const m of bmodels) {
      if (!m || typeof m.id !== "string" || typeof m.name !== "string") continue;
      list.push({ p: id, id: m.id, name: m.name, ...(typeof m.contextWindow === "number" ? { ctx: m.contextWindow } : {}) });
    }
  }
  process.stdout.write("HERDR-MODELS " + JSON.stringify({ providers, models: list }) + "\\n");
  process.exit(0);
}
if (args.includes("auth") && args.includes("check")) {
  const i = args.indexOf("--provider");
  const p = i >= 0 ? args[i + 1] : "";
  const entry = auth && p && Object.prototype.hasOwnProperty.call(auth, p) ? auth[p] : undefined;
  if (entry && typeof entry === "object" && (entry.type === "api_key" || entry.type === "oauth")) {
    process.stdout.write(JSON.stringify({ status: "ready", provider: p, authType: entry.type === "oauth" ? "oauth" : "api_key" }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ status: "not_ready", reason: "credentials_not_configured" }) + "\\n");
  }
  process.exit(0);
}
if (args.includes("--mode") && args.includes("json")) {
  const pi = args.indexOf("--provider"), mi = args.indexOf("--model");
  const p = pi >= 0 ? args[pi + 1] : "", m = mi >= 0 ? args[mi + 1] : "";
  process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", provider: p, model: m, stopReason: "stop", content: [{ type: "text", text: "OK" }] } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "agent_end", willRetry: false }) + "\\n");
  process.exit(0);
}
const { spawnSync } = require("node:child_process");
const r = spawnSync("/usr/bin/systemd-run", args, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`;

function installFakePi(h: Harness): { authFile: string } {
  const agent = join(h.home, ".pi", "agent");
  const install = join(agent, "install");
  const version = "1.12.0";
  const rel = join(install, "releases", version);
  const pkg = join(rel, "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  mkdirSync(join(agent, "bin"), { recursive: true });
  chmodSync(h.home, 0o700);
  for (const d of [join(h.home, ".pi"), agent, join(agent, "bin"), install, join(install, "releases"), rel, join(rel, "node_modules"), join(rel, "node_modules", "@earendil-works"), pkg, join(pkg, "dist")]) chmodSync(d, 0o755);
  writeFileSync(join(agent, "bin", "pi"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(join(agent, "bin", "pi"), 0o755);
  writeFileSync(join(install, "managed-install.json"), JSON.stringify({ kind: "managed", layout: "releases" }) + "\n", { mode: 0o644 });
  writeFileSync(join(install, "current-version"), version + "\n", { mode: 0o644 });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version, type: "module" }) + "\n", { mode: 0o644 });
  writeFileSync(join(pkg, "dist", "index.js"), fakePackageSource(), { mode: 0o644 });
  return { authFile: join(agent, "auth.json") };
}

let h: Harness;
let context: BrowserContext;
let page: Page;
let authFile = "";
let problems: { console: string[]; pageErrors: string[]; csp: string[] };

before(async () => {
  h = await startHarness();
  const pi = installFakePi(h);
  authFile = pi.authFile;
  // Replace the harness's static probe stub: the fake pi reads only the temp HOME it is given.
  writeFileSync(join(dirname(h.home), "probe-bin", "systemd-run"), fakeSystemdRun(), { mode: 0o700 });
  chmodSync(join(dirname(h.home), "probe-bin", "systemd-run"), 0o700);
  const opened = await openPage(h, true, DESKTOP);
  context = opened.context;
  page = opened.page;
  problems = opened.problems;
  page.setDefaultTimeout(30_000);
});

after(async () => {
  await context?.close().catch(() => {});
  await h?.stop();
});

const flat = async (loc: Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();
const authEntries = (): Record<string, { type?: string; key?: string }> => {
  try { return JSON.parse(readFileSync(authFile, "utf8")) as Record<string, { type?: string; key?: string }>; } catch { return {}; }
};

async function openProviders(): Promise<void> {
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("settings-open").first().click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await page.getByTestId("settings-tab-models").click();
}

async function enterKey(row: Locator, key: string, name: string): Promise<void> {
  await row.getByRole("button", { name: `Enter API key: ${name}` }).click();
  const input = row.locator('input[type="password"]');
  await input.waitFor({ state: "visible" });
  await input.fill(key);
  await row.getByRole("button", { name: "Save key", exact: true }).click();
  await row.getByRole("button", { name: "Yes, save it", exact: true }).waitFor({ state: "visible" });
  await sleep(1200); // provider-key limiter: 2 per second per login
  await row.getByRole("button", { name: "Yes, save it", exact: true }).click();
}

async function addEndpoint(label: string, url: string, model: string, context: number): Promise<string> {
  await page.getByRole("button", { name: "Add LM Studio, vLLM or another server" }).click();
  await page.locator("#ep-label").fill(label);
  await page.locator("#ep-url").fill(url);
  const keyBox = page.locator("#ep-key");
  if (!(await keyBox.isChecked())) await keyBox.check();
  await page.locator("#ep-model").fill(model);
  await page.locator("#ep-context").fill(String(context));
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page.getByText(/^Runs on this computer/).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Yes, connect", exact: true }).click();
  const connected = page.getByText(/^Connected as/);
  await connected.waitFor({ state: "visible", timeout: 30_000 });
  const id = (await connected.locator("code").first().innerText()).trim();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  return id;
}

test("key entry, replace, manage connection and disconnect: models follow the key, keys stay out of Relay", async () => {
  await openProviders();

  // Settings -> Providers & models: OpenAI starts without a login or model.
  const openai = page.getByTestId("provider-row-openai");
  await openai.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("OpenAI row shows no login", async () => /No login saved/.test(await flat(openai)), 20_000);
  assert.match(await flat(openai), /No models listed/);
  assert.equal(await openai.getByRole("button", { name: "Test: OpenAI", exact: true }).count(), 0, "no test button before a model exists");

  // Enter the key in Settings: no Check again click, the row gets its model and Test reply becomes ready.
  await enterKey(openai, KEY1, "OpenAI");
  await waitUntil("the key saved note", async () => (await flat(openai)).includes("Key saved. Use Test reply to check that it works."), 20_000);
  await waitUntil("OpenAI lists its model after the save", async () => {
    const t = await flat(openai);
    return /Login saved \(API key\)/.test(t) && /1 model listed/.test(t);
  }, 20_000);
  assert.ok(await openai.getByRole("button", { name: "Test: OpenAI", exact: true }).isVisible(), "Test reply is offered without another click");
  assert.deepEqual(authEntries().openai, { type: "api_key", key: KEY1 });

  // Test reply works.
  await openai.getByRole("button", { name: "Test: OpenAI", exact: true }).click();
  const testGroup = openai.getByRole("group", { name: "Test OpenAI", exact: true });
  await testGroup.waitFor({ state: "visible" });
  assert.match(await flat(testGroup), /Sends one short message to openai\/gpt-5\.2\./);
  await testGroup.getByRole("button", { name: "Yes, send it" }).click();
  await waitUntil("OpenAI reply test answered", async () => /Answered/.test(await flat(openai)), 30_000);
  assert.match(await flat(openai), /Reply test Answered/);
  const marksFile = join(h.configDir, "provider-marks.json");
  const marks = JSON.parse(readFileSync(marksFile, "utf8")) as { marks?: { openai?: { reply?: { word?: string } } } };
  assert.equal(marks.marks?.openai?.reply?.word, "ok", "the reply mark is saved");

  // Replace the key: first refused as exists, then confirmed, the old key is gone and the old test mark is cleared.
  await openai.getByRole("button", { name: /^Enter API key: OpenAI$/ }).click();
  const input1 = openai.locator('input[type="password"]');
  await input1.waitFor({ state: "visible" });
  await sleep(1200);
  await input1.fill(KEY2);
  await openai.getByRole("button", { name: "Save key", exact: true }).click();
  await openai.getByRole("button", { name: "Yes, save it", exact: true }).waitFor({ state: "visible" });
  await sleep(1200);
  await openai.getByRole("button", { name: "Yes, save it", exact: true }).click();
  await waitUntil("exists refusal asks for the key again", async () => (await flat(openai)).includes("A key is already saved for OpenAI. To replace it, paste the new key again."), 15_000);
  assert.equal(await input1.inputValue(), "", "the field is cleared after the exists refusal");
  await sleep(1200);
  await input1.fill(KEY2);
  await openai.getByRole("button", { name: "Save key", exact: true }).click();
  await openai.getByRole("button", { name: "Yes, replace it", exact: true }).waitFor({ state: "visible" });
  assert.match(await flat(openai), /Replace the saved key for OpenAI\? It cannot be brought back\./);
  await sleep(1200);
  await openai.getByRole("button", { name: "Yes, replace it", exact: true }).click();
  await waitUntil("the replacement key saved", async () => (await flat(openai)).includes("Key saved. Use Test reply to check that it works."), 20_000);
  await waitUntil("auth.json holds only the new key", () => JSON.stringify(authEntries().openai) === JSON.stringify({ type: "api_key", key: KEY2 }), 10_000);
  assert.equal(JSON.stringify(authEntries()).includes(KEY1), false, "the replaced key is gone from auth.json");
  await waitUntil("OpenAI shows the old test mark cleared and its model again", async () => {
    const t = await flat(openai);
    return /Login saved \(API key\)/.test(t) && /1 model listed/.test(t) && /Reply test Not verified/.test(t);
  }, 20_000);

  // Endpoint 1: connect a server that needs a key; give it a key; disconnect WITHOUT removing the key.
  const id1 = await addEndpoint("Lab One", "http://127.0.0.1:11434/v1", "lab-model", 32768);
  assert.match(id1, /^relay-lab-one-[0-9a-f]{8}$/);
  const row1 = page.getByTestId(`provider-row-${id1}`);
  await row1.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("endpoint 1 has no model listed yet", async () => (await flat(row1)).includes("No models listed"), 15_000);
  await enterKey(row1, KEYA, "Lab One");
  await waitUntil("endpoint 1 lists its model after the key save", async () => {
    const t = await flat(row1);
    return t.includes("Key saved. Use Test reply to check that it works.") && /1 model listed/.test(t);
  }, 20_000);
  assert.deepEqual(authEntries()[id1], { type: "api_key", key: KEYA });

  await row1.getByRole("button", { name: "Manage connection: Lab One", exact: true }).click();
  const conn1 = row1.getByRole("group", { name: "Connection Lab One" });
  await conn1.waitFor({ state: "visible" });
  await conn1.getByText(/No default, preset, template or running session listed here uses it\./).waitFor({ state: "visible", timeout: 15_000 });
  await conn1.getByRole("button", { name: "Disconnect…", exact: true }).click();
  const box1 = conn1.getByRole("checkbox");
  await box1.waitFor({ state: "visible" });
  assert.match(await flat(conn1), /Also remove the key Relay saved for it/);
  assert.equal(await box1.isChecked(), false, "the key removal box starts unticked");
  await sleep(1200); // providers.detach limiter 1/s
  await conn1.getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await waitUntil("disconnect without removing the key says the key stays in pi", async () => {
    const t = await page.locator("body").innerText();
    return t.includes(`Disconnected Lab One. A key for it is still saved in pi: to remove it, type /logout in pi and choose ${id1}.`);
  }, 20_000);
  await row1.waitFor({ state: "detached", timeout: 15_000 });
  assert.deepEqual(authEntries()[id1], { type: "api_key", key: KEYA }, "the key is still in pi after disconnect without removal");
  assert.equal(existsSync(join(h.configDir, "providers.json")) ? (JSON.parse(readFileSync(join(h.configDir, "providers.json"), "utf8")).endpoints?.[id1] !== undefined) : false, false, "the endpoint record is gone");

  // Endpoint 2: connect a second server; give it a key; disconnect WITH the key removal box ticked.
  await sleep(1200);
  const id2 = await addEndpoint("Lab Two", "http://127.0.0.1:12345/v1", "lab-model-two", 16384);
  assert.match(id2, /^relay-lab-two-[0-9a-f]{8}$/);
  const row2 = page.getByTestId(`provider-row-${id2}`);
  await row2.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("endpoint 2 has no model listed yet", async () => (await flat(row2)).includes("No models listed"), 15_000);
  await enterKey(row2, KEYB, "Lab Two");
  await waitUntil("endpoint 2 lists its model after the key save", async () => {
    const t = await flat(row2);
    return t.includes("Key saved. Use Test reply to check that it works.") && /1 model listed/.test(t);
  }, 20_000);
  assert.deepEqual(authEntries()[id2], { type: "api_key", key: KEYB });

  await row2.getByRole("button", { name: "Manage connection: Lab Two", exact: true }).click();
  const conn2 = row2.getByRole("group", { name: "Connection Lab Two" });
  await conn2.waitFor({ state: "visible" });
  await conn2.getByText(/No default, preset, template or running session listed here uses it\./).waitFor({ state: "visible", timeout: 15_000 });
  await conn2.getByRole("button", { name: "Disconnect…", exact: true }).click();
  const box2 = conn2.getByRole("checkbox");
  await box2.waitFor({ state: "visible" });
  await box2.check();
  assert.equal(await box2.isChecked(), true);
  await sleep(1200);
  await conn2.getByRole("button", { name: "Yes, disconnect", exact: true }).click();
  await waitUntil("disconnect with key removal says only Disconnected", async () => {
    const t = await page.locator("body").innerText();
    return t.includes("Disconnected Lab Two.") && !t.includes("Disconnected Lab Two. A key for it is still saved");
  }, 20_000);
  await row2.waitFor({ state: "detached", timeout: 15_000 });
  assert.equal(Object.hasOwn(authEntries(), id2), false, "the removed key is gone from auth.json");
  assert.deepEqual(authEntries()[id1], { type: "api_key", key: KEYA }, "the other endpoint's key stays");
  assert.equal(JSON.stringify(authEntries()).includes(KEYB), false, "the removed endpoint key is not anywhere in auth.json");

  // No sentinel on the page, in console errors, the server log or any Relay/pi file except pi's own auth.json.
  await assertNoSecret([KEY1, KEY2, KEYA, KEYB], {
    page,
    texts: { "server log": h.serverLog() },
    dirs: { "config dir": h.configDir },
    problems,
  });
  const scanned: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && p !== authFile) scanned.push(p);
    }
  };
  walk(dirname(h.home));
  await assertNoSecret([KEY1, KEY2, KEYA, KEYB], { files: scanned, problems });
  assert.deepEqual(problems.pageErrors, [], "no page errors");
});
