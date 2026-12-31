// w114e39fb-t3/t5: connected assistants and remote sign-in in a real browser against the real app, a throwaway herdr
// session and the fake pi of the work rig. Only 127.0.0.1 is contacted; every port, HOME and queue is the harness's own.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type OAuthClientProvider, type OAuthTokens } from "@modelcontextprotocol/client";
import { AGENT_API_SCOPES } from "../../src/shared/agentapi.ts";
import { cleanEnv, cspViolations, guardStreams, openPage, openSettingsTab, sleep, waitUntil } from "./harness.ts";
import { createWorkRig, type WorkRig } from "./workrig.ts";
import { registerWorkHooks } from "./workhelpers.ts";

const PHONE = { width: 390, height: 844 };
const PHONE_360 = { width: 360, height: 740 };
const DESKTOP = { width: 1280, height: 900 };
const TITLE = "Check the guest checkout";
const BRIEF = "Please check the guest checkout for problems and report them.\n";
const OUTCOME = "A short list of problems found.";
const LABEL = "docs";
const LABEL_DESKTOP = "docs desktop";
const REPORT_NAME = "checkout-report.md";
const REPORT_TEXT = "# Checkout report\n\nNo problems found in the guest checkout.\n";
const PUBLIC_NAME = "relay.example";
const PUBLIC_ORIGIN = `https://${PUBLIC_NAME}`;
const CLIENT_LABEL = "My phone";
const CLIENT_STATE = "st-w114-t5";
const SHOTS = process.env.W114_T5_SHOTS;

const contexts: BrowserContext[] = [];
let rig: WorkRig | undefined;
registerWorkHooks(contexts, () => rig, () => { rig = undefined; });

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A free port inside the UI's allowed range (1024..32767); never a fixed port such as 8788. */
async function pickFreePort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 20000 + Math.floor(Math.random() * 10000);
    const free = await new Promise<boolean>((resolve) => {
      const s = createNetServer();
      s.once("error", () => resolve(false));
      s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port in the agent API range");
}

async function alertText(page: Page): Promise<string> {
  return (await page.locator('[role="alert"], .ag-bad').allTextContents()).join(" | ").slice(0, 800);
}

async function waitWithAlerts(page: Page, what: string, fn: () => boolean | Promise<boolean>, timeout = 20_000): Promise<void> {
  try {
    await waitUntil(what, fn, timeout);
  } catch (e) {
    throw new Error(`${(e as Error).message}${await alertText(page) === "" ? "" : `; page alerts: ${await alertText(page)}`}`);
  }
}

async function openTouchPage(r: WorkRig, viewport: { width: number; height: number } = PHONE): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  const context = await r.h.browser.newContext({ viewport, hasTouch: true, isMobile: true, storageState: await r.h.storageState() });
  contexts.push(context);
  await guardStreams(context);
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  return { page, context, problems };
}

/** A 390 px touch phone: no sideways scroll or overflowing controls, every visible control at least 44 px in both directions. */
async function assertTouchScreen(page: Page, where: string): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, `${where}: the phone is a coarse pointer`);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`document scrolls sideways ${doc.scrollWidth}>${innerWidth}`);
    const visible = (x: Element): boolean => {
      const r = x.getBoundingClientRect();
      const cs = getComputedStyle(x);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (el.getClientRects().length === 0 || el.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const name = `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} ${el.dataset.testid ?? ""}`;
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) out.push(`${name} scrolls sideways ${el.scrollWidth}>${el.clientWidth}`);
      if (el.matches("a, button, input, select, textarea, summary, h1, h2, h3, p, li") && el.getBoundingClientRect().right > innerWidth + 1) out.push(`${name} ends at ${Math.round(el.getBoundingClientRect().right)}`);
    }
    for (const x of document.querySelectorAll("button, a[href], select, textarea, input, summary")) {
      if (x.matches('input[type="checkbox"], input[type="radio"], input[type="hidden"]')) continue;
      if (!visible(x) || x.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const r = x.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) {
        const what = `${x.tagName.toLowerCase()} ${x.getAttribute("data-testid") ?? x.getAttribute("aria-label") ?? (x.textContent ?? "").trim().slice(0, 30)}`;
        out.push(`tap target ${what} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return out;
  });
  assert.deepEqual(bad, [], `${where} at ${width} px`);
}

async function assertDesktopLayout(page: Page, where: string, rootSelector: string): Promise<void> {
  const bad = await page.evaluate((sel) => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`document scrolls sideways ${doc.scrollWidth}>${innerWidth}`);
    const root = document.querySelector<HTMLElement>(sel);
    if (root === null) { out.push(`missing ${sel}`); return out; }
    if (root.scrollWidth > root.clientWidth + 1) out.push(`${sel} scrolls sideways ${root.scrollWidth}>${root.clientWidth}`);
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      if (el.getClientRects().length === 0) continue;
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} scrolls sideways ${el.scrollWidth}>${el.clientWidth}`);
    }
    for (const el of root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, summary, h1, h2, h3, p, li")) {
      if (el.getClientRects().length === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.right > innerWidth + 1) out.push(`${el.tagName.toLowerCase()} ${el.dataset.testid ?? (el.textContent ?? "").trim().slice(0, 30)} ends at ${Math.round(r.right)}`);
    }
    return out;
  }, rootSelector);
  assert.deepEqual(bad, [], `${where}: desktop layout fits`);
}

async function openIntegrations(r: WorkRig, page: Page, phone: boolean): Promise<void> {
  if (phone) {
    await page.goto(`${r.h.url}/#/`);
    await page.getByTestId("drawer-toggle").waitFor({ state: "visible" });
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId("more-settings").click();
  } else {
    await page.goto(`${r.h.url}/#/`);
    await page.getByTestId("settings-open").click();
  }
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await openSettingsTab(page, "integrations");
  await page.getByTestId("agents-switch").waitFor({ state: "visible" });
}

/** Fill the login token into the form that carries the named button and submit it once. */
async function confirmLogin(page: Page, label: string, loginToken: string): Promise<void> {
  const form = page.locator("form.ag-confirm").filter({ has: page.getByRole("button", { name: label, exact: true }) });
  const btn = form.getByRole("button", { name: label, exact: true });
  await btn.waitFor({ state: "visible" });
  await form.locator('[data-testid="agents-login"]').fill(loginToken);
  await btn.click();
}

async function savePort(r: WorkRig, page: Page, port: number, publicName?: string): Promise<void> {
  const details = page.locator("details.ag-block").filter({ has: page.locator("summary", { hasText: "Port and proxy" }) });
  await details.locator("summary").click();
  const portBox = details.getByTestId("agents-listen-port");
  await portBox.waitFor({ state: "visible" });
  await portBox.fill(String(port));
  if (publicName !== undefined) await details.getByTestId("agents-listen-name").fill(publicName);
  await confirmLogin(page, "Save port and proxy", r.h.token);
  await waitWithAlerts(page, "the saved port and address", async () => {
    const addr = page.locator(".ag-addr").filter({ hasText: publicName !== undefined ? `https://${publicName}` : `http://127.0.0.1:${port}` });
    return (await addr.count()) > 0 && await addr.first().isVisible();
  });
}

/** Writes the four t5 screenshots only when W114_T5_SHOTS names a folder; gate runs leave no files behind. */
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined || SHOTS === "") return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

interface HttpsAnswer { status: number; headers: IncomingHttpHeaders; text: string }
function tlsRequest(port: number, cert: Buffer, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<HttpsAnswer> {
  return new Promise((resolve, reject) => {
    const h: Record<string, string> = { ...headers, host: PUBLIC_NAME };
    if (body !== undefined) { h["content-length"] = String(Buffer.byteLength(body)); }
    const req = httpsRequest({ host: "127.0.0.1", port, method, path, headers: h, ca: cert, servername: PUBLIC_NAME, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => { text += d; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

interface TlsStandIn {
  readonly port: number;
  readonly cert: Buffer;
  /** fetch for the SDK client: goes through the loopback TLS proxy, trusts only its test certificate, talks only to PUBLIC_ORIGIN. */
  readonly fetch: (url: string | URL, init?: RequestInit) => Promise<Response>;
  close(): Promise<void>;
}

/** The loopback TLS stand-in: terminates https for PUBLIC_NAME and forwards to the agent port as the public proxy does. */
async function startTlsStandIn(agentPort: number, dir: string): Promise<TlsStandIn> {
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${PUBLIC_NAME}`,
    "-addext", `subjectAltName=DNS:${PUBLIC_NAME}`, "-addext", "basicConstraints=critical,CA:TRUE",
    "-keyout", keyPath, "-out", certPath], { stdio: "ignore", timeout: 30_000 });
  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath);
  const server = createHttpsServer({ key, cert }, (req, res) => {
    const upstream = httpRequest({
      host: "127.0.0.1", port: agentPort, method: req.method, path: req.url,
      headers: { ...req.headers, host: PUBLIC_NAME, "x-forwarded-proto": "https" }, agent: false,
    }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address !== "object") throw new Error("TLS stand-in has no port");
  const port = address.port;
  const fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.href);
    if (url.origin !== PUBLIC_ORIGIN) throw new Error(`test client refuses ${url.origin}`);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k.toLowerCase()] = v; });
    headers.host = PUBLIC_NAME;
    let body: Buffer | undefined;
    const raw = init.body;
    if (raw !== undefined && raw !== null) {
      if (typeof raw === "string") body = Buffer.from(raw);
      else if (raw instanceof URLSearchParams) body = Buffer.from(raw.toString());
      else if (raw instanceof Uint8Array) body = Buffer.from(raw);
      else if (raw instanceof ArrayBuffer) body = Buffer.from(raw);
      else throw new Error("test TLS fetch: unsupported body type");
      headers["content-length"] = headers["content-length"] ?? String(body.length);
    }
    return await new Promise<Response>((resolve, reject) => {
      const req = httpsRequest({
        host: "127.0.0.1", port, method: init.method ?? "GET", path: url.pathname + url.search,
        headers, ca: cert, servername: PUBLIC_NAME, agent: false,
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const data = Buffer.concat(chunks);
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            if (Array.isArray(v)) for (const x of v) out.append(k, x);
            else out.set(k, v);
          }
          const empty = data.length === 0 || res.statusCode === 204 || res.statusCode === 304;
          resolve(new Response(empty ? null : data, { status: res.statusCode ?? 0, headers: out }));
        });
      });
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  };
  return {
    port, cert, fetch,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** A loopback OAuth redirect receiver: takes the browser callback and returns 200. */
async function startCallbackServer(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(req.url?.startsWith("/callback") === true ? "callback received" : "not found");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address !== "object") throw new Error("callback server has no port");
  return {
    url: `http://127.0.0.1:${address.port}/callback`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

async function turnOn(r: WorkRig, page: Page): Promise<void> {
  await confirmLogin(page, "Turn on", r.h.token);
  await waitWithAlerts(page, "Integrations to be on", async () => {
    const off = page.getByTestId("agents-off");
    return (await off.count()) > 0 && await off.isVisible();
  });
  assert.match(await page.getByTestId("agents-switch").innerText(), /\bOn\b/);
}

async function addAssistant(r: WorkRig, page: Page, label: string, session: string): Promise<string> {
  await page.getByTestId("agents-add").click();
  const form = page.locator(".ag-form").filter({ has: page.getByTestId("agents-add-label") });
  await form.getByTestId("agents-add-label").waitFor({ state: "visible" });
  await form.getByTestId("agents-add-label").fill(label);
  for (const scope of AGENT_API_SCOPES) {
    const box = form.getByTestId(`agents-grant-${session}-${scope}`);
    await waitWithAlerts(page, `the session ${session} to be offered for ${scope}`, async () => (await box.count()) > 0 && await box.isVisible());
    await box.check();
    assert.equal(await box.isChecked(), true, `${scope} is ticked`);
  }
  await confirmLogin(page, "Add assistant", r.h.token);
  const tokenBox = page.getByTestId("agents-token");
  await waitWithAlerts(page, "the one-time token box", async () => (await tokenBox.count()) > 0 && await tokenBox.isVisible(), 20_000);
  const token = (await tokenBox.innerText()).trim();
  assert.match(token, /^hrat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/, "one-time token format");
  return token;
}

const cardFor = (page: Page, label: string) =>
  page.locator(".ag-card").filter({ has: page.locator("p.ag-head strong", { hasText: new RegExp(`^${escapeRe(label)}$`) }) });

async function copyOnceAndClose(page: Page, token: string): Promise<void> {
  const box = page.locator(".ag-token").filter({ has: page.getByTestId("agents-token") });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await box.getByTestId("agents-token-copy").click();
  await waitWithAlerts(page, "the token to be copied", async () => (await box.locator('[role="status"]').filter({ hasText: "Copied." }).count()) > 0, 10_000);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), token, "Copy put the token on the clipboard");
  await box.getByTestId("agents-token-done").click();
  await waitWithAlerts(page, "the token box to close", async () => (await page.getByTestId("agents-token").count()) === 0);
  assert.equal((await page.content()).includes(token), false, "the token is gone from the page after Done");
  const stored = await page.evaluate(() => `${Object.values(localStorage).join("\n")}\n${Object.values(sessionStorage).join("\n")}`);
  assert.equal(stored.includes(token), false, "the token is not kept in browser storage");
}

interface HttpResult { status: number; headers: IncomingHttpHeaders; text: string }

function agentRequest(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1", port, method, path,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }) },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => { text += d; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function listSessions(port: number, token: string): Promise<{ items: { id: string; name: string; readiness: string; actions: string[] }[] }> {
  const res = await agentRequest(port, "GET", "/api/v1/sessions", { Authorization: `Bearer ${token}` });
  assert.equal(res.status, 200, `GET /api/v1/sessions: ${res.status} ${res.text.slice(0, 300)}`);
  assert.match(String(res.headers["cache-control"] ?? ""), /no-store/, "no-store on API answers");
  assert.match(String(res.headers["relay-correlation-id"] ?? ""), /^[0-9a-f-]{36}$/, "correlation id on API answers");
  return JSON.parse(res.text) as { items: { id: string; name: string; readiness: string; actions: string[] }[] };
}

async function submitRequest(port: number, token: string, sid: string): Promise<{ id: string; state: string; statusUrl: string; pollAfterSeconds: number | null }> {
  const res = await agentRequest(port, "POST", `/api/v1/sessions/${encodeURIComponent(sid)}/assignments`, {
    Authorization: `Bearer ${token}`,
    "Idempotency-Key": randomUUID(),
  }, JSON.stringify({ title: TITLE, brief: BRIEF, expectedOutcome: OUTCOME, priority: "normal", review: false }));
  assert.equal(res.status, 202, `POST assignment: ${res.status} ${res.text.slice(0, 400)}`);
  const body = JSON.parse(res.text) as { id: string; state: string; statusUrl: string; pollAfterSeconds: number | null };
  assert.match(body.id, /^req_[A-Za-z0-9_-]{22}$/, "request id");
  assert.equal(body.state, "pending_approval", "a new request waits for the owner");
  assert.equal(body.statusUrl, `/api/v1/requests/${body.id}`);
  assert.equal(String(res.headers.location ?? ""), body.statusUrl, "Location points at the request");
  assert.match(String(res.headers["cache-control"] ?? ""), /no-store/);
  assert.match(String(res.headers["relay-correlation-id"] ?? ""), /^[0-9a-f-]{36}$/);
  return body;
}

async function portClosed(port: number): Promise<boolean> {
  try {
    await agentRequest(port, "GET", "/api/v1/sessions", {});
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ECONNREFUSED";
  }
}

test("agents (t3): phone 390x844: turn on, add an assistant with one session, copy its token once, submit, see Home and the request, approve, lead receives it once, revoke, turn off, port closed", async () => {
  rig = await createWorkRig();
  const r = rig;
  const { page, problems } = await openTouchPage(r);
  const port = await pickFreePort();
  await openIntegrations(r, page, true);
  assert.match(await page.getByTestId("agents-switch").innerText(), /Off/);
  await assertTouchScreen(page, "Integrations off");

  await savePort(r, page, port);
  await turnOn(r, page);
  const token = await addAssistant(r, page, LABEL, r.s.name);
  await assertTouchScreen(page, "Integrations with a one-time token");
  await copyOnceAndClose(page, token);
  const card = cardFor(page, LABEL);
  await waitWithAlerts(page, "the assistant card", async () => (await card.count()) > 0 && await card.first().isVisible());
  assert.match(await card.first().innerText(), new RegExp(r.s.name));
  assert.match(await card.first().innerText(), /Active/);
  await assertTouchScreen(page, "Integrations with the assistant");

  r.setPlan("lead", { report: { name: REPORT_NAME, text: REPORT_TEXT }, summary: "Checked the guest checkout" });

  // The agent port answers with the copied token and lists the one granted session.
  const listed = await listSessions(port, token);
  const item = listed.items.find((s) => s.name === r.s.name);
  assert.ok(item !== undefined, `the granted session is listed: ${JSON.stringify(listed.items)}`);
  assert.equal(item.readiness, "ready", "the work-rig session is ready");
  assert.deepEqual(item.actions, ["submit"], "the granted scopes allow a submission");
  const accepted = await submitRequest(port, token, item.id);

  // Home shows the waiting request from the assistant.
  await page.goto(`${r.h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  const homeRow = page.locator('[data-testid="home-agent"]').filter({ hasText: TITLE });
  await waitWithAlerts(page, "the request on Home", async () => (await homeRow.count()) > 0 && await homeRow.first().isVisible());
  const homeText = await homeRow.first().innerText();
  assert.ok(homeText.includes(LABEL), `Home names the assistant: ${JSON.stringify(homeText)}`);
  assert.ok(homeText.includes(r.s.name), `Home names the session: ${JSON.stringify(homeText)}`);
  assert.match(homeText, /Waiting for your approval/, `Home shows the state: ${JSON.stringify(homeText)}`);
  await assertTouchScreen(page, "Home with a waiting request");

  // Open the request page from Home and approve.
  await homeRow.first().click();
  await page.getByTestId("agents-page").waitFor({ state: "visible" });
  await page.locator('[data-testid="agents-page"] h2', { hasText: TITLE }).waitFor({ state: "visible" });
  const pendingText = await page.getByTestId("agents-page").innerText();
  assert.ok(pendingText.includes(BRIEF.trim()), "the brief is shown");
  assert.ok(pendingText.includes(OUTCOME), "the expected outcome is shown");
  assert.ok(pendingText.includes(LABEL), "the request names the assistant");
  assert.match(pendingText, /Waiting for your approval/);
  assert.equal(await page.getByTestId("agents-approve").isVisible(), true, "Approve is offered");
  await assertTouchScreen(page, "Request page waiting for approval");
  await page.getByTestId("agents-approve").click();
  await waitWithAlerts(page, "the approval to be recorded", async () => {
    const text = await page.getByTestId("agents-page").innerText();
    return text.includes("Approved ") && (await page.getByTestId("agents-approve").count()) === 0;
  });

  // The real worker queue and approval gate send one GO line to the lead, and only to the lead.
  await waitUntil("the lead to receive the approved request", () => r.typed("lead").length > 0, 120_000);
  const typed = r.typed("lead");
  assert.equal(typed.length, 1, `one GO line typed to the lead: ${JSON.stringify(typed.map((l) => l.text))}`);
  const go = /^GO (w[0-9a-f]{8}): a connected assistant asked for this and the owner approved it\. Read (\/[^\s]+) and coordinate it\.$/.exec(typed[0]!.text);
  assert.ok(go !== null, `outside GO text: ${JSON.stringify(typed[0]!.text)}`);
  const task = go[1]!;
  const briefPath = go[2]!;
  assert.ok(briefPath.startsWith(join(r.project, ".herdr-team", "briefs") + "/"), `brief path is in the project: ${briefPath}`);
  assert.ok(readFileSync(briefPath, "utf8").includes(TITLE), "the brief file carries the request title");
  assert.equal(r.typed("backend").length, 0, "no worker got the outside request");
  assert.equal(r.typed("frontend").length, 0, "no worker got the outside request");
  // The fake lead hands in the report through the real queue CLI; the done line is the lead's own.
  await waitUntil("the fake lead to hand in the report", () => r.actions("lead").some((a) => a.action === "done"), 30_000);
  assert.equal(r.actions("lead").filter((a) => a.action === "ignored").length, 0, "the fake lead understood the outside GO form");
  assert.equal(r.actions("lead").find((a) => a.action === "done")?.status, 0, `lead done output: ${JSON.stringify(r.actions("lead"))}`);
  // Let two queue ticks pass: the same request must not be sent again.
  await sleep(12_000);
  assert.equal(r.typed("lead").length, 1, "the lead received the approved request once");
  const events = readFileSync(join(r.queue, `${r.s.name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(events.filter((e) => e.t === "add" && e.ext === accepted.id).length, 1, "one queue entry for the request");
  assert.equal(events.filter((e) => e.t === "sent" && e.id === task.slice(1)).length, 1, "one sent event for the entry");

  // The request page turns Completed with the handed-in file; release exactly that file from the UI.
  const releaseButton = page.getByTestId("agents-release");
  await waitWithAlerts(page, "the file to release on the request page", async () => (await releaseButton.count()) > 0 && await releaseButton.isVisible(), 40_000);
  const readyText = await page.getByTestId("agents-page").innerText();
  assert.match(readyText, /Completed/, `request state after the report: ${JSON.stringify(readyText.slice(0, 600))}`);
  assert.ok(readyText.includes(REPORT_NAME), "the handed-in file is listed");
  const boxes = page.locator('[data-testid="agents-page"] .ag-release input[type="checkbox"]');
  assert.equal(await boxes.count(), 1, "one file can be released");
  await boxes.first().check();
  assert.equal(await boxes.first().isChecked(), true);
  await assertTouchScreen(page, "Request page with a file to release");
  await releaseButton.click();
  await waitWithAlerts(page, "the released file row", async () => (await page.locator('[data-testid="agents-page"] [data-testid^="agents-withdraw-"]').count()) === 1, 20_000);
  const releasedText = await page.getByTestId("agents-page").innerText();
  assert.match(releasedText, /Released/);
  assert.ok(releasedText.includes(REPORT_NAME), "the released row names the file");
  const withdraw = page.locator('[data-testid="agents-page"] [data-testid^="agents-withdraw-"]').first();
  const artifactId = ((await withdraw.getAttribute("data-testid")) ?? "").slice("agents-withdraw-".length);
  assert.match(artifactId, /^art_[A-Za-z0-9_-]{22}$/, "released artifact id in the row");
  await assertTouchScreen(page, "Request page with a released file");

  // The agent port status shows the active result; the download returns exactly the handed-in bytes.
  const statusRes = await agentRequest(port, "GET", accepted.statusUrl, { Authorization: `Bearer ${token}` });
  assert.equal(statusRes.status, 200, `GET status: ${statusRes.status} ${statusRes.text.slice(0, 300)}`);
  const status = JSON.parse(statusRes.text) as { state: string; requiredAction: string | null; results: { artifactId: string; name: string; size: number; mediaType: string; version: number; releasedAt: string }[] };
  assert.equal(status.state, "completed");
  assert.equal(status.requiredAction, null, "an active release leaves nothing for the owner to do");
  assert.deepEqual(status.results.map((r) => [r.artifactId, r.name, r.size, r.version]), [[artifactId, REPORT_NAME, Buffer.byteLength(REPORT_TEXT), 1]]);
  const download = await agentRequest(port, "GET", `/api/v1/requests/${accepted.id}/deliverables/${encodeURIComponent(artifactId)}`, { Authorization: `Bearer ${token}` });
  assert.equal(download.status, 200, `GET deliverable: ${download.status} ${download.text.slice(0, 300)}`);
  assert.equal(download.text, REPORT_TEXT, "the downloaded bytes are the handed-in report");
  assert.match(String(download.headers["content-disposition"] ?? ""), /^attachment; filename="checkout-report\.md"/);
  assert.match(String(download.headers["content-type"] ?? ""), /^text\/plain; charset=utf-8$/);
  assert.equal(download.headers["x-content-type-options"], "nosniff");
  assert.equal(download.headers["content-security-policy"], "default-src 'none'; sandbox");
  assert.match(String(download.headers["cache-control"] ?? ""), /no-store/);

  // Revoke: the card becomes Revoked and the old token stops working at once.
  await page.getByTestId("agents-back").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await openSettingsTab(page, "integrations");
  await card.first().waitFor({ state: "visible" });
  await sleep(1_100); // the owner surface allows 4 messages a second; leave one window between release and revoke
  await card.first().getByTestId("agents-revoke").click();
  await card.first().getByTestId("agents-confirm").click();
  await waitWithAlerts(page, "the assistant to be revoked", async () => (await card.first().locator(".ag-tag").first().innerText()).trim() === "Revoked");
  const revoked = await agentRequest(port, "GET", "/api/v1/sessions", { Authorization: `Bearer ${token}` });
  assert.equal(revoked.status, 401, `a revoked token is refused: ${revoked.status} ${revoked.text.slice(0, 200)}`);
  assert.equal(await page.getByTestId("agents-off").isVisible(), true, "Integrations is still on after a revoke");
  await assertTouchScreen(page, "Integrations with a revoked assistant");

  // Turn off: the listener closes the agent port.
  await page.getByTestId("agents-off").click();
  await waitWithAlerts(page, "Integrations to be off", async () => {
    const sw = page.getByTestId("agents-switch");
    return (await sw.innerText()).includes("Off") && (await page.getByTestId("agents-add").count()) === 0;
  });
  await waitUntil("the agent port to close", () => portClosed(port), 20_000);
  await assertTouchScreen(page, "Integrations off after the journey");
  assert.deepEqual(problems, [], "no browser console errors or page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
});

test("agents (t3): desktop 1280x900 layout pass over Integrations, Home with an assistant request and the request page", async () => {
  rig = await createWorkRig();
  const r = rig;
  const opened = await openPage(r.h, true, DESKTOP);
  contexts.push(opened.context);
  const page = opened.page;
  const port = await pickFreePort();
  await openIntegrations(r, page, false);
  await assertDesktopLayout(page, "Integrations off", '[data-testid="settings-panel"]');
  await savePort(r, page, port);
  await turnOn(r, page);
  const token = await addAssistant(r, page, LABEL_DESKTOP, r.s.name);
  await copyOnceAndClose(page, token);
  const card = cardFor(page, LABEL_DESKTOP);
  await waitWithAlerts(page, "the desktop assistant card", async () => (await card.count()) > 0 && await card.first().isVisible());
  await assertDesktopLayout(page, "Integrations with the assistant", '[data-testid="settings-panel"]');

  const listed = await listSessions(port, token);
  const item = listed.items.find((s) => s.name === r.s.name);
  assert.ok(item !== undefined, `the granted session is listed: ${JSON.stringify(listed.items)}`);
  await submitRequest(port, token, item.id);

  await page.goto(`${r.h.url}/#/`);
  await page.getByTestId("home-page").waitFor({ state: "visible" });
  const homeRow = page.locator('[data-testid="home-agent"]').filter({ hasText: TITLE });
  await waitWithAlerts(page, "the request on desktop Home", async () => (await homeRow.count()) > 0 && await homeRow.first().isVisible());
  await assertDesktopLayout(page, "Home with a waiting request", '[data-testid="home-page"]');

  await homeRow.first().click();
  await page.getByTestId("agents-page").waitFor({ state: "visible" });
  await page.locator('[data-testid="agents-page"] h2', { hasText: TITLE }).waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("agents-approve").isVisible(), true, "Approve is offered on desktop");
  await assertDesktopLayout(page, "Request page waiting for approval", '[data-testid="agents-page"]');

  await page.getByTestId("agents-back").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await openSettingsTab(page, "integrations");
  await card.first().waitFor({ state: "visible" });
  await assertDesktopLayout(page, "Integrations after Back", '[data-testid="settings-panel"]');

  await page.getByTestId("agents-off").click();
  await waitWithAlerts(page, "Integrations to be off on desktop", async () => (await page.getByTestId("agents-switch").innerText()).includes("Off"));
  await waitUntil("the agent port to close on desktop", () => portClosed(port), 20_000);
  assert.deepEqual(opened.problems.pageErrors, []);
  assert.deepEqual(opened.problems.console, []);
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
});

test("agents (t5): phone 360x740 remote access: public name, remote on, register client, consent, SDK list, MCP request approved on phone, report released and read over MCP, sign-in count, remove client, revoke, remote off", async () => {
  rig = await createWorkRig();
  const r = rig;
  const { page, problems } = await openTouchPage(r, PHONE_360);
  const port = await pickFreePort();
  await openIntegrations(r, page, true);
  assert.match(await page.getByTestId("agents-switch").innerText(), /Off/);

  // Public name set in Port and proxy, with no proxy addresses: the server's local TLS proxy mode, exercised by a loopback TLS stand-in.
  await savePort(r, page, port, PUBLIC_NAME);
  assert.ok((await page.locator(".ag-addr").filter({ hasText: `https://${PUBLIC_NAME}` }).count()) > 0, "the settings show the public address");
  await turnOn(r, page);
  const token = await addAssistant(r, page, LABEL, r.s.name);
  await copyOnceAndClose(page, token);

  const remote = page.getByTestId("agents-remote");
  await waitWithAlerts(page, "the remote assistants block", async () => (await remote.count()) > 0 && await remote.isVisible());
  const remoteOff = await remote.innerText();
  assert.match(remoteOff, /Off/);
  assert.ok(remoteOff.includes(`${PUBLIC_ORIGIN}/mcp`), "the remote block names the public address");
  await confirmLogin(page, "Turn on remote sign-in", r.h.token);
  await waitWithAlerts(page, "remote sign-in to be on", async () => {
    const t = await remote.innerText();
    return /On\b/.test(t) && (await remote.getByTestId("agents-remote-off").count()) > 0
      && (await remote.getByTestId("agents-client-add").count()) > 0;
  });
  const remoteOn = await remote.innerText();
  assert.match(remoteOn, /On/);
  assert.ok(remoteOn.includes(`${PUBLIC_ORIGIN}/mcp`), "the remote block shows the public address");
  assert.match(remoteOn, /Registered clients \(0\)/);
  assert.ok(remoteOn.includes("None yet."));

  const callback = await startCallbackServer();
  const tls = await startTlsStandIn(port, r.h.mkdir("remote-tls"));
  let consentBrowser: Browser | undefined;
  let sdk: Client | undefined;
  let firstTransport: StreamableHTTPClientTransport | undefined;
  let clientId = "";
  try {
    // Register the client through the phone UI.
    await remote.getByTestId("agents-client-add").click();
    const form = page.locator(".ag-form").filter({ has: page.getByTestId("agents-client-for") });
    await form.getByTestId("agents-client-for").waitFor({ state: "visible" });
    await form.getByTestId("agents-client-for").selectOption({ label: LABEL });
    await form.getByTestId("agents-client-label").fill(CLIENT_LABEL);
    await form.getByTestId("agents-client-redirect").fill(callback.url);
    await confirmLogin(page, "Register client", r.h.token);
    const registered = page.getByRole("group", { name: "Client registered" });
    await waitWithAlerts(page, "the registered client box", async () => (await registered.count()) > 0 && await registered.isVisible());
    const regText = await registered.innerText();
    assert.ok(regText.includes(`${CLIENT_LABEL} is registered.`), `registered box: ${JSON.stringify(regText.slice(0, 200))}`);
    assert.ok(regText.includes(`${PUBLIC_ORIGIN}/mcp`), "the registered box names the remote address");
    const found = /cli_[A-Za-z0-9_-]{22}/.exec(regText);
    assert.ok(found !== null, `client id in registered box: ${JSON.stringify(regText.slice(0, 300))}`);
    clientId = found[0];
    await registered.getByTestId("agents-client-done").click();
    await waitWithAlerts(page, "the registered client row", async () => (await page.getByTestId(`agents-client-${clientId}`).count()) > 0
      && await page.getByTestId(`agents-client-${clientId}`).isVisible());
    const rowText = await page.getByTestId(`agents-client-${clientId}`).innerText();
    assert.ok(rowText.includes(CLIENT_LABEL), "the row names the client");
    assert.ok(rowText.includes(LABEL), "the row names the assistant it signs in as");
    assert.ok(rowText.includes(callback.url), "the row shows the redirect address");
    assert.match(await remote.innerText(), /Registered clients \(1\)/);
    await assertTouchScreen(page, "Integrations with remote client at 360 px");

    // SDK client: first connect asks for authorization, the browser signs in through the consent page.
    consentBrowser = await chromium.launch({
      env: cleanEnv(),
      args: [`--host-resolver-rules=MAP ${PUBLIC_NAME}:443 127.0.0.1:${tls.port}`],
    });
    // Deliberately empty: the sign-in page must work without the Relay login.
    const consentContext = await consentBrowser.newContext({ viewport: PHONE_360, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
    await consentContext.addInitScript(() => {
      const w = window as unknown as { __csp: string[] };
      w.__csp = [];
      addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    const consentPage = await consentContext.newPage();
    consentPage.setDefaultTimeout(20_000);
    const consentProblems: string[] = [];
    consentPage.on("console", (m) => { if (m.type() === "error") consentProblems.push(m.text()); });
    consentPage.on("pageerror", (e) => consentProblems.push(e.message));

    let kept: OAuthTokens | undefined;
    let authUrl: URL | undefined;
    let verifier = "";
    const provider: OAuthClientProvider = {
      get redirectUrl() { return callback.url; },
      get clientMetadata() { return { redirect_uris: [callback.url], client_name: "w114-t5-sdk", token_endpoint_auth_method: "none" }; },
      clientInformation: () => ({ client_id: clientId }),
      tokens: () => kept,
      saveTokens: (t) => { kept = t; },
      redirectToAuthorization: (u) => { authUrl = new URL(u.href); },
      saveCodeVerifier: (v) => { verifier = v; },
      codeVerifier: () => verifier,
      state: () => CLIENT_STATE,
    };
    const transport = () => new StreamableHTTPClientTransport(new URL(`${PUBLIC_ORIGIN}/mcp`), { fetch: tls.fetch, authProvider: provider });
    firstTransport = transport();
    await assert.rejects(new Client({ name: "w114-t5-sdk", version: "1.0.0" }).connect(firstTransport), UnauthorizedError, "the SDK client must sign in first");
    assert.ok(authUrl !== undefined, "the SDK client asked for authorization");

    await consentPage.goto(authUrl.href);
    await consentPage.getByRole("heading", { name: "Connect an assistant?" }).waitFor({ state: "visible" });
    const before = await consentPage.locator("main").innerText();
    assert.ok(before.includes(CLIENT_LABEL), "the registered client name is shown before the login token");
    assert.equal(before.includes(r.s.name), false, "the session name is not shown before the login token");
    assert.equal(before.includes(`Acts as ${LABEL}`), false, "the assistant name is not shown before the login token");

    await consentPage.fill("#token", "not-the-login-token");
    await consentPage.click("button[type=submit]");
    await consentPage.getByText("That is not the login token.").waitFor({ state: "visible" });
    const afterWrong = await consentPage.locator("main").innerText();
    assert.equal(afterWrong.includes(r.s.name), false, "a wrong login token still shows no session name");
    assert.equal(afterWrong.includes(`Acts as ${LABEL}`), false, "a wrong login token still shows no assistant name");

    await consentPage.fill("#token", r.h.token);
    await consentPage.click("button[type=submit]");
    await consentPage.getByRole("button", { name: "Allow" }).waitFor({ state: "visible" });
    const named = await consentPage.locator("main").innerText();
    assert.ok(named.includes(`Acts as ${LABEL}`), `the assistant name is shown after the login token: ${JSON.stringify(named.slice(0, 300))}`);
    assert.ok(named.includes(`${r.s.name}: `), "the session name is shown after the login token");
    assert.ok(named.includes(AGENT_API_SCOPES.join(", ")), "the rights list is shown after the login token");
    assert.equal(await consentPage.locator("#token").isVisible(), false, "the token field is hidden after the token was checked");
    assert.equal(await consentPage.locator("label[for=token]").isVisible(), false, "the token label is hidden after the token was checked");
    assert.equal(await consentPage.evaluate(() => (document.querySelector<HTMLInputElement>("#token")?.value ?? "") === ""), true, "the login token is not kept in the field");
    assert.equal(named.includes(r.h.token), false, "the login token is not on the page");
    await assertTouchScreen(consentPage, "Consent page with names at 360 px");
    await shot(consentPage, "w114e39fb-t5-consent-360x740.png");
    await consentPage.setViewportSize({ width: 1280, height: 900 });
    await shot(consentPage, "w114e39fb-t5-consent-1280x900.png");
    await consentPage.setViewportSize(PHONE_360);

    const [callbackRequest] = await Promise.all([
      consentPage.waitForRequest((req) => req.url().startsWith(callback.url), { timeout: 20_000 }),
      consentPage.getByRole("button", { name: "Allow" }).click(),
    ]);
    const callbackUrl = new URL(callbackRequest.url());
    assert.equal(callbackUrl.origin + callbackUrl.pathname, callback.url, "the browser returned to the registered redirect address");
    assert.equal(callbackUrl.searchParams.get("state"), CLIENT_STATE, "the OAuth state comes back");
    assert.equal(callbackUrl.searchParams.get("error"), null, "the sign-in was not refused");
    assert.ok(callbackUrl.searchParams.get("code"), "the callback code is present");
    await consentPage.waitForLoadState("domcontentloaded").catch(() => {});

    // Finish the SDK sign-in and call the tools through the OAuth token. Calls are paced: one client gets 5 tool calls a second.
    await firstTransport.finishAuth(callbackUrl.searchParams);
    sdk = new Client({ name: "w114-t5-sdk", version: "1.0.0" });
    await sdk.connect(transport());
    type McpResult = { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: Record<string, any> };
    const callMcp = async (name: string, args: Record<string, unknown>): Promise<McpResult> => {
      await sleep(1_100);
      const out = await sdk!.callTool({ name, arguments: args });
      assert.notEqual(out.isError, true, `MCP ${name} failed: ${JSON.stringify(out)}`);
      return out as McpResult;
    };
    const listed = await callMcp("relay_list_sessions", {});
    const listedItems = (listed.structuredContent as { items: { id: string; name: string; readiness: string; actions: string[] }[] } | undefined)?.items;
    assert.ok(Array.isArray(listedItems), "the remote tool lists sessions");
    const item = listedItems.find((s) => s.name === r.s.name);
    assert.ok(item !== undefined, `the remote tool lists the granted session: ${JSON.stringify(listedItems)}`);
    assert.equal(item.readiness, "ready", "the work-rig session is ready");
    assert.deepEqual(item.actions, ["submit"], "the granted scopes allow a submission");
    assert.equal(typeof kept?.access_token, "string", "the SDK saved an OAuth access token");
    const accessToken = kept!.access_token;
    const beforeRemove = await tlsRequest(tls.port, tls.cert, "POST", "/mcp", {
      authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    }, '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}');
    assert.equal(beforeRemove.status, 200, `the OAuth token works before removal: ${beforeRemove.status} ${beforeRemove.text.slice(0, 200)}`);
    // The deliberate wrong-token POST answers 403; Chromium logs that one failed fetch as a console error.
    const unexpectedConsent = consentProblems.filter((x) => !x.includes("Failed to load resource: the server responded with a status of 403 (Forbidden)"));
    assert.deepEqual(unexpectedConsent, [], "no other browser console errors or page errors on the consent page");
    assert.deepEqual(await cspViolations(consentPage), [], "no CSP violations on the consent page");

    // The owner sees the sign-in count on the client row; screenshots at 360x740 and 1280x900.
    const clientRow = page.getByTestId(`agents-client-${clientId}`);
    await waitWithAlerts(page, "the sign-in count on the client row", async () => {
      const t = await clientRow.innerText();
      return /Sign-ins: 1/.test(t);
    }, 20_000);
    assert.match(await clientRow.innerText(), /Sign-ins: 1 · last one /, "the row shows the sign-in count and last sign-in time");
    await page.getByTestId("agents-remote").scrollIntoViewIfNeeded();
    await shot(page, "w114e39fb-t5-settings-360x740.png");

    const desktop = await openPage(r.h, true, DESKTOP);
    contexts.push(desktop.context);
    try {
      await openIntegrations(r, desktop.page, false);
      const desktopRow = desktop.page.getByTestId(`agents-client-${clientId}`);
      await waitWithAlerts(desktop.page, "the desktop client row with its sign-in count", async () => (await desktopRow.count()) > 0
        && /Sign-ins: 1/.test(await desktopRow.innerText()), 20_000);
      await desktop.page.getByTestId("agents-remote").scrollIntoViewIfNeeded();
      await shot(desktop.page, "w114e39fb-t5-settings-1280x900.png");
      await assertDesktopLayout(desktop.page, "Integrations remote with sign-in count", '[data-testid="settings-panel"]');
      assert.deepEqual(desktop.problems.pageErrors, [], "no desktop page errors");
      assert.deepEqual(desktop.problems.console, [], "no desktop console errors");
      assert.deepEqual(await cspViolations(desktop.page), [], "no desktop CSP violations");
    } finally {
      await desktop.context.close().catch(() => {});
    }

    // The signed-in SDK client submits a request over MCP; the phone approves it; the fake worker reports; the owner releases it.
    r.setPlan("lead", { report: { name: REPORT_NAME, text: REPORT_TEXT }, summary: "Checked the guest checkout" });
    const submitted = await callMcp("relay_submit_assignment", {
      session_id: item.id,
      idempotency_key: randomUUID(),
      title: TITLE,
      brief: BRIEF,
      expectedOutcome: OUTCOME,
      priority: "normal",
      review: false,
    });
    const accepted = submitted.structuredContent as { id: string; state: string; statusUrl: string; pollAfterSeconds: number | null } | undefined;
    assert.ok(accepted !== undefined, "the MCP submission answers with the request");
    assert.match(accepted.id, /^req_[A-Za-z0-9_-]{22}$/, "MCP request id");
    assert.equal(accepted.state, "pending_approval", "the MCP request waits for approval");
    assert.equal(accepted.statusUrl, `/api/v1/requests/${accepted.id}`);
    const requestId = accepted.id;
    const pending = await callMcp("relay_get_request", { request_id: requestId });
    assert.equal(pending.structuredContent?.state, "pending_approval", "the MCP status shows the pending request");
    assert.equal(pending.structuredContent?.requiredAction, "owner_approval", "the MCP status asks for the owner approval");

    // Phone: Home shows the MCP request, open it and approve.
    await page.goto(`${r.h.url}/#/`);
    await page.getByTestId("home-page").waitFor({ state: "visible" });
    const homeRow = page.locator('[data-testid="home-agent"]').filter({ hasText: TITLE });
    await waitWithAlerts(page, "the MCP request on Home", async () => (await homeRow.count()) > 0 && await homeRow.first().isVisible());
    const homeText = await homeRow.first().innerText();
    assert.ok(homeText.includes(LABEL), `Home names the assistant: ${JSON.stringify(homeText)}`);
    assert.ok(homeText.includes(r.s.name), `Home names the session: ${JSON.stringify(homeText)}`);
    assert.match(homeText, /Waiting for your approval/, `Home shows the state: ${JSON.stringify(homeText)}`);
    await homeRow.first().click();
    await page.getByTestId("agents-page").waitFor({ state: "visible" });
    await page.locator('[data-testid="agents-page"] h2', { hasText: TITLE }).waitFor({ state: "visible" });
    const pendingText = await page.getByTestId("agents-page").innerText();
    assert.ok(pendingText.includes(BRIEF.trim()), "the brief is shown on the request page");
    assert.ok(pendingText.includes(OUTCOME), "the expected outcome is shown on the request page");
    assert.ok(pendingText.includes(LABEL), "the request names the assistant");
    assert.match(pendingText, /Waiting for your approval/);
    assert.equal(await page.getByTestId("agents-approve").isVisible(), true, "Approve is offered");
    await assertTouchScreen(page, "Request page waiting for approval at 360 px");
    await page.getByTestId("agents-approve").click();
    await waitWithAlerts(page, "the approval to be recorded", async () => {
      const text = await page.getByTestId("agents-page").innerText();
      return text.includes("Approved ") && (await page.getByTestId("agents-approve").count()) === 0;
    });

    // The real worker queue and approval gate send exactly one GO line to the lead and create exactly one queue entry.
    await waitUntil("the lead to receive the MCP-approved request", () => r.typed("lead").length > 0, 120_000);
    const typed = r.typed("lead");
    assert.equal(typed.length, 1, `one GO line typed to the lead: ${JSON.stringify(typed.map((l) => l.text))}`);
    const go = /^GO (w[0-9a-f]{8}): a connected assistant asked for this and the owner approved it\. Read (\/[^\s]+) and coordinate it\.$/.exec(typed[0]!.text);
    assert.ok(go !== null, `outside GO text: ${JSON.stringify(typed[0]!.text)}`);
    const task = go[1]!;
    const briefPath = go[2]!;
    assert.ok(briefPath.startsWith(join(r.project, ".herdr-team", "briefs") + "/"), `brief path is in the project: ${briefPath}`);
    assert.ok(readFileSync(briefPath, "utf8").includes(TITLE), "the brief file carries the request title");
    assert.equal(r.typed("backend").length, 0, "no worker got the MCP request");
    assert.equal(r.typed("frontend").length, 0, "no worker got the MCP request");
    await waitUntil("the fake lead to hand in the report", () => r.actions("lead").some((a) => a.action === "done"), 30_000);
    assert.equal(r.actions("lead").filter((a) => a.action === "ignored").length, 0, "the fake lead understood the outside GO form");
    assert.equal(r.actions("lead").find((a) => a.action === "done")?.status, 0, `lead done output: ${JSON.stringify(r.actions("lead"))}`);
    // Let two queue ticks pass: the same MCP request must not be sent again.
    await sleep(12_000);
    assert.equal(r.typed("lead").length, 1, "the lead received the approved MCP request once");
    const events = readFileSync(join(r.queue, `${r.s.name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(events.filter((e) => e.t === "add").length, 1, "exactly one queue entry for the MCP request");
    assert.equal(events.filter((e) => e.t === "add" && e.ext === requestId).length, 1, "the queue entry carries the request id");
    assert.equal(events.filter((e) => e.t === "sent" && e.id === task.slice(1)).length, 1, "one sent event for the entry");

    // The request page turns Completed with the handed-in file; release exactly that file from the phone.
    const releaseButton = page.getByTestId("agents-release");
    await waitWithAlerts(page, "the file to release on the request page", async () => (await releaseButton.count()) > 0 && await releaseButton.isVisible(), 40_000);
    const readyText = await page.getByTestId("agents-page").innerText();
    assert.match(readyText, /Completed/, `request state after the report: ${JSON.stringify(readyText.slice(0, 600))}`);
    assert.ok(readyText.includes(REPORT_NAME), "the handed-in file is listed");
    const boxes = page.locator('[data-testid="agents-page"] .ag-release input[type="checkbox"]');
    assert.equal(await boxes.count(), 1, "one file can be released");
    await boxes.first().check();
    assert.equal(await boxes.first().isChecked(), true);
    await assertTouchScreen(page, "Request page with a file to release at 360 px");
    await releaseButton.click();
    await waitWithAlerts(page, "the released file row", async () => (await page.locator('[data-testid="agents-page"] [data-testid^="agents-withdraw-"]').count()) === 1, 20_000);
    const releasedText = await page.getByTestId("agents-page").innerText();
    assert.match(releasedText, /Released/);
    assert.ok(releasedText.includes(REPORT_NAME), "the released row names the file");
    const withdraw = page.locator('[data-testid="agents-page"] [data-testid^="agents-withdraw-"]').first();
    const artifactId = ((await withdraw.getAttribute("data-testid")) ?? "").slice("agents-withdraw-".length);
    assert.match(artifactId, /^art_[A-Za-z0-9_-]{22}$/, "released artifact id in the row");

    // The signed-in SDK client reads the completed status and downloads the released file over MCP.
    const statusResult = await callMcp("relay_get_request", { request_id: requestId });
    const status = statusResult.structuredContent as {
      state: string; terminal: boolean; requiredAction: string | null;
      results: { artifactId: string; name: string; size: number; mediaType: string; version: number; releasedAt: string }[];
    } | undefined;
    assert.ok(status !== undefined, "the MCP status answers with the request");
    assert.equal(status.state, "completed", "the MCP request reached completed");
    assert.equal(status.terminal, true, "the MCP request is terminal");
    assert.equal(status.requiredAction, null, "an active release leaves nothing for the owner to do");
    assert.deepEqual(status.results.map((x) => [x.artifactId, x.name, x.size, x.version]), [[artifactId, REPORT_NAME, Buffer.byteLength(REPORT_TEXT), 1]]);
    assert.equal(status.results[0]!.mediaType, "text/plain; charset=utf-8");
    assert.equal(typeof status.results[0]!.releasedAt, "string");
    const fileResult = await callMcp("relay_get_deliverable", { request_id: requestId, artifact_id: artifactId });
    assert.equal(fileResult.structuredContent, undefined, "a small text file comes as content blocks only");
    assert.equal(fileResult.content.length, 3, "the file answer has a note, the file and a closing note");
    assert.match(fileResult.content[0]?.text ?? "", /untrusted content/i, "the file note calls the content untrusted");
    assert.equal(fileResult.content[1]?.type, "text");
    assert.equal(fileResult.content[1]?.text, REPORT_TEXT, "the released file bytes are returned over MCP");
    assert.match(fileResult.content[2]?.text ?? "", /released file ends here/i, "the closing note ends the file block");

    // Back on the phone: remove the client, then revoke the assistant; both stop access at once.
    await openIntegrations(r, page, true);
    const clientRowAfter = page.getByTestId(`agents-client-${clientId}`);
    await waitWithAlerts(page, "the client row after returning to Integrations", async () => (await clientRowAfter.count()) > 0 && await clientRowAfter.isVisible());
    await page.getByTestId("agents-remote").scrollIntoViewIfNeeded();
    await sleep(1_100);
    await clientRowAfter.getByTestId("agents-client-remove").click();
    await clientRowAfter.getByTestId("agents-client-confirm").click();
    await waitWithAlerts(page, "the client to be removed", async () => (await page.getByTestId(`agents-client-${clientId}`).count()) === 0);
    assert.equal(await remote.getByText("None yet.").isVisible(), true, "no client remains registered");
    const afterRemove = await tlsRequest(tls.port, tls.cert, "POST", "/mcp", {
      authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    }, '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}');
    assert.equal(afterRemove.status, 401, `the removed client's token is refused: ${afterRemove.status} ${afterRemove.text.slice(0, 200)}`);
    assert.match(String(afterRemove.headers["www-authenticate"] ?? ""), /Bearer/i, "the refusal names Bearer auth");

    const card = cardFor(page, LABEL);
    await waitWithAlerts(page, "the assistant card after the journey", async () => (await card.count()) > 0 && await card.first().isVisible());
    await sleep(1_100);
    await card.first().getByTestId("agents-revoke").click();
    await card.first().getByTestId("agents-confirm").click();
    await waitWithAlerts(page, "the assistant to be revoked", async () => (await card.first().locator(".ag-tag").first().innerText()).trim() === "Revoked");
    const revoked = await agentRequest(port, "GET", "/api/v1/sessions", { Authorization: `Bearer ${token}` });
    assert.equal(revoked.status, 401, `a revoked assistant token is refused: ${revoked.status} ${revoked.text.slice(0, 200)}`);
    await assertTouchScreen(page, "Integrations with a revoked assistant at 360 px");

    // Turn remote sign-in off: it needs no login token, and the remote paths are gone.
    await sleep(1_100);
    await page.getByTestId("agents-remote-off").click();
    await waitWithAlerts(page, "remote sign-in to be off", async () => {
      const t = await remote.innerText();
      return /Off\b/.test(t) && (await remote.getByTestId("agents-remote-off").count()) === 0
        && (await remote.getByRole("button", { name: "Turn on remote sign-in" }).count()) > 0;
    });
    const meta = await tlsRequest(tls.port, tls.cert, "GET", "/.well-known/oauth-authorization-server");
    assert.equal(meta.status, 404, `the sign-in metadata is gone after remote off: ${meta.status} ${meta.text.slice(0, 200)}`);
    const mcpOff = await tlsRequest(tls.port, tls.cert, "POST", "/mcp", {
      authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream",
    }, '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}');
    assert.equal(mcpOff.status, 404, `the remote MCP path is gone after remote off: ${mcpOff.status} ${mcpOff.text.slice(0, 200)}`);
    await assertTouchScreen(page, "Integrations with remote sign-in off at 360 px");
    assert.equal(await page.getByTestId("agents-off").isVisible(), true, "Integrations stays on after remote is turned off");
    assert.deepEqual(problems, [], "no browser console errors or page errors");
    assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  } finally {
    await sdk?.close().catch(() => {});
    await firstTransport?.close().catch(() => {});
    await consentBrowser?.close().catch(() => {});
    await tls.close();
    await callback.close();
  }
});
