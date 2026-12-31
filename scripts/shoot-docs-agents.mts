// Pictures of the agent API on a phone: Settings > Integrations with one assistant, and a request waiting for approval.
// As in shoot-docs-setup.mts: the real web client, built into a scratch folder, with every server answer invented in this file.
// No app server, no herdr, no pi: nothing of the machine can appear. Each answer must pass the client's strict parser.
// Usage: timeout 250 node scripts/shoot-docs-agents.mts   (writes docs/screenshots/phone-{integrations,request-approval}.png)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { AGENT_API_SCOPES } from "../src/shared/agentapi.ts";
import { parseAgentsServerMsg } from "../src/shared/agentui.ts";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(REPO, "docs", "screenshots");
const ORIGIN = "http://relay.test"; // never resolved: every request is answered below
const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html", svg: "image/svg+xml", webp: "image/webp", png: "image/png", json: "application/json", woff2: "font/woff2" };

const now = Date.now();
const HOUR = 3_600_000, DAY = 24 * HOUR;
const id = (prefix: string, c: string) => `${prefix}_${c.repeat(22)}`;
const INT = id("int", "a"), SID = id("ses", "b"), REQ = id("req", "c");
const TITLE = "Check the guest checkout";
const PRIORITY = "normal";

const state = {
  t: "agents.state", on: true,
  listen: { port: 8788, publicName: "relay.example", proxies: [] },
  remote: { on: false, url: "https://relay.example/mcp", clients: [] },
  proxy: { address: "127.0.0.1", usable: false, why: "loopback" },
  limits: { openAll: 20, openNow: 1, perDayAll: 100, dayNow: 2 },
  integrations: [{
    id: INT, rev: 1, label: "docs", createdAt: now - 6 * DAY, expiresAt: now + 84 * DAY, revokedAt: null,
    lastUse: { at: now - 4 * 60_000, peer: "proxy" }, limits: { open: 5, perDay: 20 }, openNow: 1, dayNow: 2,
    grants: [{ sid: SID, session: "shop", scopes: [...AGENT_API_SCOPES], state: "ready" }],
  }],
  sessions: [{ name: "shop", ready: true }, { name: "docs", ready: true }],
  requests: [{
    id: REQ, rev: 1, integration: INT, label: "docs", sid: SID, session: "shop", title: TITLE, state: "pending_approval",
    createdAt: now - 4 * 60_000, updatedAt: now - 4 * 60_000, expiresAt: now + 72 * HOUR, requiredAction: "owner_approval", released: 0,
  }],
  audit: [],
};
const request = {
  t: "agents.request", id: REQ, rev: 1, integration: INT, label: "docs", sid: SID, session: "shop", state: "pending_approval",
  createdAt: now - 4 * 60_000, updatedAt: now - 4 * 60_000, expiresAt: now + 72 * HOUR,
  content: {
    title: TITLE,
    brief: "Please check the guest checkout for problems:\n- an order without an account\n- a declined card, then a retry\n",
    expectedOutcome: "A short list of the problems found, each with the steps to see it.",
    priority: PRIORITY, review: true,
  },
  digest: "d".repeat(64),
  reviewers: [{ key: "reviewer", name: "Remy", role: "Reviewer" }],
  actions: ["approve", "reject"], requiredAction: "owner_approval", delivery: null, files: [], releases: [],
};
for (const m of [state, request]) if (parseAgentsServerMsg(JSON.stringify(m)) === undefined) throw new Error(`the client would refuse ${m.t}`);

const DIST = mkdtempSync(join(tmpdir(), "relay-shots-"));

const unknown = new Set<string>();
async function open(page: Page, hash: string): Promise<void> {
  await page.route(`${ORIGIN}/**`, (r) => {
    const p = new URL(r.request().url()).pathname.slice(1) || "index.html";
    if (p === "api/me") return r.fulfill({ contentType: "application/json", body: JSON.stringify({ browsers: 1 }) });
    if (p.startsWith("api/")) return r.fulfill({ status: 404 });
    try { return r.fulfill({ contentType: TYPES[p.split(".").pop()!] ?? "application/octet-stream", body: readFileSync(join(DIST, p)) }); } catch { return r.fulfill({ status: 404 }); }
  });
  await page.routeWebSocket(/\/ws$/, (ws) => ws.onMessage((raw) => {
    const m = JSON.parse(String(raw));
    const send = (x: unknown) => ws.send(JSON.stringify(x));
    switch (m.t) {
      case "list.sub": send({ t: "list", sessions: [] }); break;
      case "settings.sub": send({ t: "settings", settings: { teamPresets: [], modelDefault: { mode: "pi" } } }); break;
      case "needs.sub": send({ t: "needs", sessions: [] }); break;
      case "setup.get": send({ t: "setup.state", draft: { v: 1, rev: 3, step: 8, features: ["core"], answers: {}, finished: true }, installed: ["core"] }); break;
      case "agents.sub": send(state); break;
      case "agents.request": send(request); break;
      default: unknown.add(String(m.t));
    }
  }));
  await page.goto(`${ORIGIN}/${hash}`);
}

const browser = await chromium.launch();
try {
  execFileSync("npx", ["vite", "build", "--config", "web/vite.config.ts", "--outDir", DIST, "--emptyOutDir", "--logLevel", "warn"], { cwd: REPO, stdio: "inherit", timeout: 120_000 });
  for (const [name, hash] of [["integrations", "#/"], ["request-approval", `#/agents/${REQ}`]] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light", serviceWorkers: "block", deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await open(page, hash);
    if (name === "integrations") {
      await page.getByTestId("drawer-toggle").click();
      await page.getByTestId("more-settings").click();
      await page.getByTestId("settings-tab-integrations").click();
      const card = page.getByTestId(`agents-card-${INT}`);
      await card.waitFor();
      await card.evaluate((e) => e.scrollIntoView({ block: "end" })); // the whole card: its grant and its buttons
    } else await page.getByTestId("agents-approve").waitFor();
    await page.waitForTimeout(600);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (errors.length > 0 || wide > 0) throw new Error(`${name}: ${errors.join("; ")} sideways ${wide}`);
    if ((await page.content()).includes("hrat_")) throw new Error(`${name}: a token is in the page`);
    const file = join(OUT, `phone-${name}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file.slice(REPO.length));
    await ctx.close();
  }
  console.log("unanswered frames:", [...unknown].join(", ") || "none");
} finally {
  await browser.close();
  rmSync(DIST, { recursive: true, force: true });
}
