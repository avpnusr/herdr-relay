// [lc130-e2] The local-only journey in a browser with the REAL pi: connect a server on 127.0.0.1, tool test, make it the Relay default, start a Pair, talk to the
// lead, stop the server, start it again. A fake pi cannot prove any of this (it already hid a fault in the tool test), so this file needs the pi install and SKIPS
// with one line without it; only pi's code is read, never its settings or logins (the app and every pane run with the harness's temp HOME).
// "Nothing leaves the computer" is measured: every node process of the app and of pi preloads a guard that records and refuses each non-loopback connect and lookup.
// The model server is this file's own: tests/e2e/fakeserver.ts answers with a fixed text, and Relay's tool test wants the tool's random word back.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright-core";
import { chooseTeam, cleanEnv, configRoot, openPage, sleep, startHarness, throwawayName, waitUntil, type Harness } from "./harness.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

// ---- the real pi (code only) -----------------------------------------------------------------------------------------------------------------------------
function findPi(): string | undefined {
  const install = join(homedir(), ".pi", "agent", "install");
  try {
    const version = readFileSync(join(install, "current-version"), "utf8").split("\n")[0]!.trim();
    const cli = join(install, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
    return existsSync(cli) ? cli : undefined;
  } catch { return undefined; }
}
const PI_CLI = findPi();
const skip = PI_CLI === undefined ? "no managed pi install on this host (the journey needs the real pi)" : false;

const guardSource = (log: string) => `const fs = require("fs"), net = require("net"), dns = require("dns");
const note = (s, file = ${JSON.stringify(log)}) => { try { fs.appendFileSync(file, s + "\\n"); } catch {} };
note(process.argv[1] ?? "", ${JSON.stringify(log + ".loaded")});
const local = (h) => h === undefined || h === "" || h === "localhost" || h === "::1" || /^127\\./.test(h);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  let o = a[0]; if (Array.isArray(o)) o = o[0];
  const host = typeof o === "object" ? (o.path ? "" : o.host) : /^\\d+$/.test(String(o)) && typeof a[1] === "string" ? a[1] : "";
  if (local(host)) return connect.apply(this, a);
  note(host);
  process.nextTick(() => this.destroy(new Error("lc130 guard: not loopback")));
  return this;
};
for (const [o, promised] of [[dns, false], [dns.promises, true]]) {
  const real = o.lookup;
  o.lookup = function (name, ...rest) {
    if (local(name) || net.isIP(name)) return real.call(this, name, ...rest);
    note(name);
    const err = Object.assign(new Error("lc130 guard: no lookup of " + name), { code: "ENOTFOUND" });
    if (promised) return Promise.reject(err);
    process.nextTick(rest.at(-1), err);
  };
}
require("module").syncBuiltinESMExports();
`;
/** pi's own startup calls (version check; fd and ripgrep downloads when they are missing): known, refused here, reported as lc130-v1 F3. No model provider. */
const PI_STARTUP_HOSTS = new Set(["pi.dev", "github.com"]);

// ---- the model server ------------------------------------------------------------------------------------------------------------------------------------
const MODEL = "lab-model";
const ANSWER = "The local model answers.";
interface Seen { path: string; model?: string }
function modelServer() {
  const seen: Seen[] = [];
  let server: Server | undefined;
  let port = 0;
  const start = () => new Promise<void>((resolve) => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        let j: { model?: string; tools?: { function?: { name?: string } }[]; messages?: { role: string; content?: unknown }[] } = {};
        try { j = JSON.parse(body || "{}"); } catch { /* a GET */ }
        seen.push({ path: req.url ?? "", ...(j.model !== undefined ? { model: j.model } : {}) });
        if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model" }] })); return; }
        if (req.url !== "/v1/chat/completions") { res.writeHead(404); res.end(); return; }
        const last = j.messages?.at(-1);
        const text = Array.isArray(last?.content) ? (last.content as { text?: string }[]).map((c) => c.text ?? "").join("") : String(last?.content ?? "");
        const check = (j.tools ?? []).some((t) => t.function?.name === "relay_check");
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
        if (check && last?.role !== "tool") { chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "relay_check", arguments: "{}" } }] }); chunk({}, "tool_calls"); }
        else { chunk({ role: "assistant", content: check ? text.trim() : ANSWER }); chunk({}, "stop"); }
        res.end("data: [DONE]\n\n");
      });
    });
    server.listen(port, "127.0.0.1", () => { port = (server!.address() as AddressInfo).port; resolve(); });
  });
  return {
    seen, start,
    url: () => `http://127.0.0.1:${port}/v1`,
    completions: () => seen.filter((r) => r.path === "/v1/chat/completions").length,
    stop: () => new Promise<void>((r) => { if (server === undefined) { r(); return; } server.close(() => r()); server.closeAllConnections(); server = undefined; }),
  };
}

// ---- the rig ---------------------------------------------------------------------------------------------------------------------------------------------
let h: Harness;
let page: Page;
let context: BrowserContext;
let own = "";
let netLog = "";
const server = modelServer();
const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
const refused = () => lines(netLog);
/** The script of every node process that loaded the guard. */
const guarded = () => lines(`${netLog}.loaded`);
const piRuns = () => guarded().filter((s) => s === PI_CLI).length;

before(async () => {
  if (skip !== false) return;
  // no key or provider setting of whoever runs the tests may reach the app or a pane
  for (const k of Object.keys(process.env)) if (/(_API_KEY|_TOKEN|_SECRET)$|^(PI_|CLAUDE|ANTHROPIC|OPENAI)|_PROXY$/i.test(k)) delete process.env[k];
  process.umask(0o022); // Relay refuses a group-writable team directory
  own = mkdtempSync(join(tmpdir(), "hw-local-"));
  netLog = join(own, "net.log");
  const bin = join(own, "bin"), teamDir = join(own, "team-setup");
  mkdirSync(bin, { mode: 0o755 });
  cpSync(join(REPO, "team-setup"), teamDir, { recursive: true });
  spawnSync("chmod", ["-R", "go-w", teamDir]);
  // the app reads the role catalogue while it starts and keeps it for a minute, and the HOME it reads only exists then: the script waits for the personas,
  // or it lists half of them as "not available on this server" now and then
  const script = join(teamDir, "herdr-team-full.sh");
  const [shebang, ...rest] = readFileSync(script, "utf8").split("\n");
  writeFileSync(script, [shebang, 'for _ in $(seq 100); do [ -e "$HOME/.personas-ready" ] && break; sleep 0.1; done', ...rest].join("\n"));
  const guard = join(own, "guard.cjs");
  writeFileSync(guard, guardSource(netLog));
  symlinkSync(process.execPath, join(bin, "node"));
  // the guard is part of the `pi` command: panes, the model list and Relay's tests (which get a cleaned environment) all run this
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec ${process.execPath} --require ${guard} ${PI_CLI} "$@"\n`, { mode: 0o755 });
  // the guard itself, once: without this an empty log could mean it never blocked anything
  spawnSync(process.execPath, ["--require", guard, "-e", "require('net').connect(9, '192.0.2.1').on('error', () => {})"], { timeout: 10_000 });
  assert.deepEqual(refused(), ["192.0.2.1"], "the guard refuses and records a non-loopback connect");
  rmSync(netLog);
  const herdr = [join(homedir(), ".local", "bin", "herdr"), "/usr/local/bin/herdr", "/usr/bin/herdr"].find(existsSync)!;
  cpSync(herdr, join(bin, "herdr"), { dereference: true });
  chmodSync(join(bin, "herdr"), 0o755);
  process.env.NODE_OPTIONS = `--require ${guard}`; // the app process
  await server.start();
  h = await startHarness({ config: { teamSetupDir: teamDir, sessionPath: `${bin}:/usr/local/bin:/usr/bin:/bin`, teamAgentCap: 30 } });

  // the harness fakes pi twice (its probe stub and the panes' PATH): both are pointed at the real one, in its temp directories only
  writeFileSync(join(dirname(h.home), "probe-bin", "systemd-run"), `#!/bin/sh\nexec /usr/bin/systemd-run "$@"\n`, { mode: 0o700 });
  const path = `${join(h.home, ".local", "bin")}:${bin}:/usr/bin:/bin`;
  writeFileSync(join(h.home, ".bashrc"), `export PATH=${path}\nPS1='e2e$ '\n`);
  // what the setup wizard installs: the team personas, herdr-queue, Relay's pi extensions and herdr's pi integration
  const agent = join(h.home, ".pi", "agent");
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  cpSync(join(REPO, "team-setup", "personas"), join(agent, "agents"), { recursive: true });
  spawnSync("chmod", ["-R", "go-w", agent]);
  writeFileSync(join(h.home, ".personas-ready"), "");
  const env = cleanEnv({ HOME: h.home, XDG_CONFIG_HOME: configRoot, PATH: path, HERDR_WEBUI_CONFIG: join(h.configDir, "config.json") });
  for (const [cmd, args] of [["bash", [join(REPO, "deploy/ideas/install.sh")]], ["bash", [join(REPO, "deploy/quota-guard/install.sh")]], [join(bin, "herdr"), ["integration", "install", "pi"]]] as const) {
    const r = spawnSync(cmd, [...args], { env, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, `${args.join(" ")}: ${(r.stdout + r.stderr).slice(-600)}`);
  }
  const opened = await openPage(h, true, { width: 1200, height: 900 });
  page = opened.page;
  context = opened.context;
  page.setDefaultTimeout(30_000);
});

after(async () => {
  await context?.close().catch(() => {});
  await h?.stop();
  await server.stop();
  if (own !== "") rmSync(own, { recursive: true, force: true });
});

// ---- the journey -----------------------------------------------------------------------------------------------------------------------------------------
const session = throwawayName("local");
let provider = "";
let ref = "";
let roomPage = "";

const openProviders = async () => {
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("settings-open").first().click();
  await page.getByTestId("settings-tab-models").click();
};
const row = () => page.getByTestId(`provider-row-${provider}`);
const rowText = async () => (await row().innerText()).replace(/\s+/g, " ");
const say = async (text: string) => {
  const box = page.getByTestId("room-drawer").getByTestId("room-hero-reply");
  await box.fill(text);
  await sleep(2000); // one login may send one prompt per 1.5 s
  await page.getByTestId("room-drawer").getByTestId("room-hero-send").click();
};
const conversation = () => page.getByTestId("room-drawer").getByTestId("conv-view");

test("local only (1): connect the server, the real pi lists its model and the tool test passes", { skip }, async () => {
  await openProviders();
  await page.getByRole("button", { name: "Add LM Studio, vLLM or another server" }).click();
  await page.locator("#ep-label").fill("Lab");
  await page.locator("#ep-url").fill(server.url());
  await page.getByRole("button", { name: "Find models" }).click();
  await page.locator("#ep-found").selectOption(MODEL);
  await page.locator("#ep-context").fill("32768");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Yes, connect" }).click();
  const said = page.getByText(/^Connected as/);
  await said.waitFor();
  provider = (await said.locator("code").first().innerText()).trim();
  ref = `${provider}/${MODEL}`;
  await row().getByRole("button", { name: /^Tool test: / }).click();
  await row().getByRole("button", { name: "Yes, send it" }).click();
  await waitUntil("the tool test to pass", async () => (await rowText()).includes("Tool call worked"), 90_000);
});

test("local only (2): the model becomes the Relay default and a Pair starts on it", { skip }, async () => {
  await page.getByTestId("setup-model").click();
  const picker = page.getByTestId("model-picker");
  await picker.waitFor();
  if (await picker.locator(`[data-testid="model-row"][data-ref="${ref}"]`).count() === 0) await picker.locator(`[data-testid="model-provider"][data-p="${provider}"]`).click();
  await picker.locator(`[data-testid="model-row"][data-ref="${ref}"]`).click();
  await waitUntil("the default to be saved", async () => (await page.getByTestId("setup-model").innerText()).includes(MODEL));
  await page.getByTestId("settings-close").click();

  await page.goto(`${h.url}/#/`);
  await page.getByTestId("session-new").first().click();
  const dlg = page.getByTestId("new-session-dialog");
  const cwd = join(h.home, "shop");
  mkdirSync(cwd, { recursive: true });
  await dlg.getByLabel("Start directory").fill(cwd);
  await dlg.getByLabel("Session name").fill(session);
  await chooseTeam(dlg, "team-mode-team");
  await dlg.getByTestId("team-preset-pair").click();
  const before = server.completions();
  await dlg.getByTestId("new-session-submit").click();
  await dlg.locator('[data-testid="team-confirm-start"], [data-testid="team-result"]').first().waitFor({ timeout: 90_000 });
  if (await dlg.getByTestId("team-confirm-start").count() > 0) await dlg.getByTestId("team-confirm-start").click();
  await dlg.getByTestId("team-result").waitFor({ timeout: 90_000 });
  const models = dlg.getByTestId("team-models").locator("li");
  await models.first().waitFor({ timeout: 40_000 });
  assert.deepEqual(await models.evaluateAll((li) => li.map((x) => (x as HTMLElement).dataset.state)), ["same", "same"], `lead and reviewer report the chosen model: ${await dlg.getByTestId("team-models").innerText()}`);
  assert.equal(server.completions(), before, "starting a team sends no model request");
  await dlg.getByTestId("team-open").click();
});

test("local only (3): the lead answers from the local server", { skip }, async () => {
  await page.getByTestId("room-page").waitFor();
  roomPage = page.url();
  const card = page.locator('[data-testid^="room-card-"]').first(); // the lead stands first
  await card.click();
  await page.getByTestId("room-drawer").waitFor();
  const before = server.completions();
  await say("Are you there?");
  await conversation().getByText(ANSWER).first().waitFor({ timeout: 60_000 });
  assert.equal(server.completions(), before + 1, "one prompt, one request, to this server");
});

test("local only (4): server stopped: the reply fails where the user looks, the test says so, and nothing else is asked", { skip }, async () => {
  await server.stop();
  const outside = refused().length;
  const runs = piRuns();
  const before = server.completions();
  await say("Still there?");
  await conversation().locator(".r-conv-fail").first().waitFor({ timeout: 90_000 });
  // pi retries by itself; only when it has given up may the server come back, or a retry would pass for the next answer
  await waitUntil("pi to stop retrying", async () => !/\bWorking\b/.test(await page.getByTestId("room-drawer").innerText()), 90_000);
  assert.equal(server.completions(), before);
  await openProviders();
  await row().getByRole("button", { name: /^Test: / }).click();
  await row().getByRole("button", { name: "Yes, send it" }).click();
  await waitUntil("the reply test to say the server is not reachable", async () => (await rowText()).includes("Not reachable"), 90_000);
  await page.getByTestId("settings-close").click();
  assert.ok(piRuns() > runs, "the reply test's pi ran with the guard, so the next line covers it too");
  assert.deepEqual(refused().slice(outside), [], "no other address was tried: no fallback to another provider");
});

test("local only (5): server back: the same lead answers again; only pi's own startup calls ever tried to leave", { skip }, async () => {
  await server.start();
  await page.goto(roomPage);
  await page.getByTestId("room-page").waitFor();
  await page.locator('[data-testid^="room-card-"]').first().click();
  await page.getByTestId("room-drawer").waitFor();
  const before = server.completions();
  await say("And now?");
  await waitUntil("the answer in the conversation", async () => (await conversation().getByText(ANSWER).count()) >= 2, 60_000);
  assert.equal(server.completions(), before + 1, "one prompt, one request, to the restarted server");
  assert.ok(server.seen.every((r) => r.model === undefined || r.model === MODEL), "every completion named the local model");
  assert.ok(guarded().some((s) => s.endsWith("/src/server/main.ts")), "the app process ran with the guard");
  assert.deepEqual([...new Set(refused())].filter((host) => !PI_STARTUP_HOSTS.has(host)), [], "nothing tried to reach a model provider or any other host");
});
