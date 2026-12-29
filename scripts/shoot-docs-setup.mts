// Wiki pictures of Home, first-run step 1 and model selection (setup step 4): the real web client, built into a scratch folder,
// with every server answer invented in this file. No app server, no herdr, no pi: nothing of the machine can appear.
// Usage: timeout 250 node scripts/shoot-docs-setup.mts   (no arguments; writes docs/screenshots/{home,setup-welcome,setup-models}-desktop.png and phone-*.png)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(REPO, "docs", "screenshots");
const DIST = mkdtempSync(join(tmpdir(), "relay-shots-"));
const ORIGIN = "http://relay.test"; // never resolved: every request is answered below
const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html", svg: "image/svg+xml", webp: "image/webp", png: "image/png", json: "application/json", woff2: "font/woff2" };

const now = Date.now();
const commit = execFileSync("git", ["-C", REPO, "rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
const GB = 1024 ** 3;
const counts = (working: number, blocked: number, idle: number, done = 0) => ({ working, blocked, idle, done, unknown: 0 });
const sessions = [
  { name: "shop", state: "running", directory: "/srv/demo/shop", counts: counts(2, 1, 0) },
  { name: "docs", state: "running", directory: "/srv/demo/docs", counts: counts(0, 0, 1, 1) },
];
const pane = (n: number, agentName: string, status: string, minutes: number, cwd: string) => ({ paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", agent: "pi", agentName, status, gen: `0000000${n}`, cwd, title: "pi", since: now - minutes * 60_000 });
const tree = (name: string, panes: ReturnType<typeof pane>[]) => ({ name, instance: "demo", focusedTabId: "w1:t1", workspaces: [{ workspaceId: "w1", label: "team", tabs: [{ tabId: "w1:t1", label: "team", paneIds: panes.map((p) => p.paneId) }] }], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) });
const trees: Record<string, unknown> = {
  shop: tree("shop", [pane(1, "lead", "working", 9, "/srv/demo/shop"), pane(2, "backend", "working", 6, "/srv/demo/shop"), pane(3, "tests", "blocked", 4, "/srv/demo/shop")]),
  docs: tree("docs", [pane(1, "lead", "idle", 3, "/srv/demo/docs"), pane(2, "tests", "done", 2, "/srv/demo/docs")]),
};
const needs = [
  { session: "shop", state: "ok", asks: 1, results: 0, askSince: now - 3 * 60_000, lead: { name: "lead", avatar: "milo" }, running: { title: "Add a health check", member: "backend" } },
  { session: "docs", state: "ok", asks: 0, results: 1, resultSince: now - 2 * 60_000, lead: { name: "lead", avatar: "coral" } },
];
const usage = {
  ollama: { state: "unconfigured" },
  claude: { state: "ok", updatedAt: Math.floor(now / 1000) - 60, windows: { "5h": { utilization: 0.42, resetsAt: Math.floor(now / 1000) + 7200 }, "7d": { utilization: 0.18, resetsAt: Math.floor(now / 1000) + 300_000 } } },
};
const diag = { uptimeS: 90_000, versions: { running: commit, checkout: commit, build: commit }, disks: [{ id: "home", usedB: 118 * GB, freeB: 340 * GB, totalB: 458 * GB }], load5: 1.2, cores: 8, memFreeB: 9.4 * GB, memTotalB: 16 * GB };
const month = new Date(now).toISOString().slice(0, 7);

const SONNET = "anthropic/claude-sonnet-5", OPUS = "anthropic/claude-opus-5", LOCAL = "relay-ollama-1a2b3c4d/qwen3-coder:30b";
const providers = [
  { id: "anthropic", name: "Anthropic", kind: "builtin", owner: "pi", login: "subscription", listed: 2, status: "signed_in", models: [SONNET, OPUS], test: "answered", testModel: SONNET, testMs: 1400, reply: { model: SONNET, word: "ok", at: now - 3_600_000, ms: 1400 }, address: "public" },
  { id: "openai", name: "OpenAI", kind: "builtin", owner: "pi", login: "none", listed: 0, status: "not_signed_in", models: [], test: "not_tested", address: "public" },
  { id: "relay-ollama-1a2b3c4d", name: "Local Ollama", kind: "endpoint", owner: "relay", login: "unknown", listed: 1, status: "models_available", models: [LOCAL], test: "not_tested", address: "this_computer" },
];
const models = {
  default: { p: "anthropic", id: "claude-sonnet-5" },
  providers: [{ p: "anthropic", name: "Anthropic" }, { p: "relay-ollama-1a2b3c4d", name: "Local Ollama" }],
  models: [{ p: "anthropic", id: "claude-sonnet-5", name: "Claude Sonnet 5" }, { p: "anthropic", id: "claude-opus-5", name: "Claude Opus 5" }, { p: "relay-ollama-1a2b3c4d", id: "qwen3-coder:30b", name: "qwen3-coder:30b" }],
};
const checks = [
  { id: "os", state: "ok", step: 1, text: "Debian GNU/Linux 13 (trixie)" },
  { id: "node", state: "ok", step: 1, text: "Node.js 22.18.0" },
  { id: "systemd", state: "ok", step: 1, text: "the user manager is running" },
  { id: "herdr-version", state: "ok", step: 1, text: "herdr 0.9.5" },
  { id: "pi", state: "ok", step: 1, text: "pi 1.12.0" },
  { id: "jq", state: "ok", step: 1, text: "jq is installed" },
  { id: "podman", state: "not_checked", step: 1, text: "podman (optional)" },
  { id: "pi-intercom", state: "ok", step: 4, text: "pi-intercom is installed" },
  { id: "pi-claude-bridge", state: "ok", step: 4, text: "pi-claude-bridge is not installed (optional)" },
  { id: "pi-ollama-cloud", state: "ok", step: 4, text: "pi-ollama-cloud is not installed (optional)" },
];

const unknown = new Set<string>();
/** step 0 = setup is finished (Home); 1 or 4 = the unfinished first run on that step. */
async function open(page: Page, step: 0 | 1 | 4): Promise<void> {
  let draft: Record<string, unknown> = step === 0 ? { v: 1, rev: 3, step: 8, features: ["core"], answers: {}, finished: true } : { v: 1, rev: step, step, features: ["core"], answers: step === 4 ? { "setup.intent": "existing" } : {} };
  await page.route(`${ORIGIN}/**`, (r) => {
    const p = new URL(r.request().url()).pathname.slice(1) || "index.html";
    if (p === "api/me") return r.fulfill({ contentType: "application/json", body: JSON.stringify({ browsers: 1 }) });
    if (p.startsWith("api/")) return r.fulfill({ status: 404 });
    try { return r.fulfill({ contentType: TYPES[p.split(".").pop()!] ?? "application/octet-stream", body: readFileSync(join(DIST, p)) }); } catch { return r.fulfill({ status: 404 }); }
  });
  await page.routeWebSocket(/\/ws$/, (ws) => ws.onMessage((raw) => {
    const m = JSON.parse(String(raw));
    const send = (x: unknown) => ws.send(JSON.stringify(x));
    const state = () => send({ t: "setup.state", draft, installed: ["core"] });
    switch (m.t) {
      // a first run is a fresh machine: no sessions, no readings, no spend
      case "list.sub": send({ t: "list", sessions: step === 0 ? sessions : [] }); send({ t: "usage", usage: step === 0 ? usage : { ollama: usage.ollama, claude: { state: "unconfigured" } }, serverNow: Date.now() }); break;
      case "tree.sub": send({ t: "tree", tree: trees[m.session] }); break;
      case "settings.sub": send({ t: "settings", settings: { teamPresets: [], modelDefault: step === 0 ? { mode: "pi" } : { mode: "unset" } } }); break;
      case "settings.put": send({ t: "settings", settings: { teamPresets: [], [m.key]: m.value } }); break;
      case "needs.sub": send({ t: "needs", sessions: step === 0 ? needs : [] }); break;
      case "diag.get": send({ t: "diag", diag }); break;
      case "usage.today": send({ t: "usage.day", day: { totalUsd: step === 0 ? 3.42 : 0, rows: step === 0 ? [{ names: ["shop"], usd: 2.9 }, { names: ["docs"], usd: 0.52 }] : [], otherUsd: 0, partial: false } }); break;
      case "budget.get": send({ t: "budget", month, reading: false, partial: false, rows: [{ session: "shop", spent: 31.2, limit: 80, state: "ok" }] }); break;
      case "setup.get": state(); break;
      case "setup.save": draft = { ...draft, rev: m.rev + 1, step: m.step, features: m.features, answers: m.answers }; state(); break;
      case "setup.check": send({ t: "setup.check", items: checks }); break;
      case "setup.job": send({ t: "setup.job", job: null }); break;
      case "setup.auth": send({ t: "setup.auth", providers }); break;
      case "models.list": send({ t: "models.list", state: "ok", at: now, ...models }); break;
      default: unknown.add(String(m.t));
    }
  }));
  await page.goto(`${ORIGIN}/${step === 0 ? "#/" : "#/setup"}`);
}

const browser = await chromium.launch();
try {
  execFileSync("npx", ["vite", "build", "--config", "web/vite.config.ts", "--outDir", DIST, "--emptyOutDir", "--logLevel", "warn"], { cwd: REPO, stdio: "inherit", timeout: 120_000 });
  for (const phone of [false, true]) {
    const size = phone ? { width: 390, height: 844 } : { width: 1280, height: 800 };
    const file = (name: string) => join(OUT, phone ? `phone-${name}.png` : `${name}-desktop.png`);
    for (const [name, step] of [["home", 0], ["setup-welcome", 1], ["setup-models", 4]] as const) {
      const ctx = await browser.newContext({ viewport: size, colorScheme: "light", serviceWorkers: "block", deviceScaleFactor: phone ? 2 : 1, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await open(page, step);
      if (step === 0) await page.getByTestId("home-need").first().waitFor();
      if (step === 1) await page.getByText("What do you want to do first?").waitFor();
      if (step === 4) {
        await page.getByTestId("setup-model").waitFor();
        // the model question ends the step: show it, with the hint under the choice and the provider rows above it
        await page.getByTestId("setup-model").evaluate((e) => {
          let box = e.parentElement!;
          while (!(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement!;
          e.scrollIntoView({ block: "end" });
          box.scrollTop += 170;
        });
      }
      await page.waitForTimeout(600);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (errors.length > 0 || wide > 0) throw new Error(`${name}: ${errors.join("; ")} sideways ${wide}`);
      await page.screenshot({ path: file(name) });
      console.log("wrote", file(name).slice(REPO.length));
      await ctx.close();
    }
  }
  console.log("unanswered frames:", [...unknown].join(", ") || "none");
} finally {
  await browser.close();
  rmSync(DIST, { recursive: true, force: true });
}
