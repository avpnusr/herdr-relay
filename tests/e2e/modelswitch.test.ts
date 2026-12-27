// E2E for changing a running pi agent's model from its drawer [lc90-t9/t10c].
// Real app, real chromium, throwaway herdr session. The fake agent is the REAL extension
// (deploy/model-switch/model-switch.ts register()) running in-process against a fake pi ctx,
// listening on the exact unix socket path the server expects. No real pi, no provider, no network.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { register, linkPath } from "../../deploy/model-switch/model-switch.ts";
import type { LinkRef } from "../../src/shared/modellink.ts";
import {
  cspViolations, guardStreams, guardStreamsDroppable, openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil, type Harness, type Problems, type Throwaway, type WsLog,
} from "./harness.ts";
import { createPiFixture, type PiFixture, type PiPane, type PiState } from "./pifixture.ts";
import { askLine, assignLine, card, clean, openRoom, plantQueue, roomUrl, team, writeState, waitTreeStatus, laneFile } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
let CLAUDE = "";
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  const dir = h.mkdir("ms-claude-bin");
  CLAUDE = join(dir, "claude");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), CLAUDE);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the fake agent: the real extension in-process -------------------------------------------------------------

interface Provider { p: string; name: string }
interface ModelSpec { provider: string; id: string; name: string; contextWindow?: number }
const CLAUDE_PROVIDERS: Provider[] = [{ p: "claude-bridge", name: "Claude Bridge" }, { p: "ollama-cloud", name: "Ollama Cloud" }];
const CLAUDE_MODELS: ModelSpec[] = [
  { provider: "claude-bridge", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 1_000_000 },
  { provider: "claude-bridge", id: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 1_000_000 },
  { provider: "claude-bridge", id: "claude-haiku-4-5", name: "Claude Haiku 4.5", contextWindow: 200_000 },
  { provider: "ollama-cloud", id: "glm-5.3", name: "GLM 5.3", contextWindow: 131_072 },
  { provider: "ollama-cloud", id: "glm-5.3-flash", name: "GLM 5.3 Flash", contextWindow: 131_072 },
];
const SONNET: LinkRef = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
const OPUS: LinkRef = { provider: "claude-bridge", model: "claude-opus-5-5" };
const GLM: LinkRef = { provider: "ollama-cloud", model: "glm-5.3" };

/** The session file content the server's feed reads: header, name, a user turn and an assistant reply with the model. */
function sessionBody(s: Throwaway, role: string, current: LinkRef, text = "Ready."): string {
  const now = Date.now();
  const day = new Date(now).setHours(0, 0, 0, 0);
  const iso = (ms: number): string => new Date(Math.max(day, ms)).toISOString();
  return [
    JSON.stringify({ type: "session", version: 3, id: "lc90t10c", timestamp: iso(now - 120_000), cwd: s.cwd }),
    JSON.stringify({ type: "session_info", name: `${s.name}.${role}`, timestamp: iso(now - 120_000) }),
    JSON.stringify({ type: "message", timestamp: iso(now - 90_000), message: { role: "user", content: "Hello" } }),
    JSON.stringify({ type: "message", timestamp: iso(now - 60_000), message: { role: "assistant", stopReason: "stop", provider: current.provider, model: current.model, content: [{ type: "text", text }] } }),
  ].join("\n") + "\n";
}

const linksDir = (): string => {
  const d = join(realpathSync(h.home), ".cache", "herdr-webui", "agent-links");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
};

interface FakeAgent {
  s: Throwaway;
  pane: string; tab: string; file: string;
  name: string; // the role in the room (lead for the unnamed lead)
  socket: string;
  model(): LinkRef;
  settle(): Promise<void>;
  holdNextSet(): () => void;
  stop(): Promise<void>;
}

let fileSeq = 0;
interface AgentOpts {
  s: Throwaway; role?: string; label: string; state: PiState; current: LinkRef;
  providers?: Provider[]; models?: ModelSpec[]; busy?: boolean; tokens?: number;
  mode?: "ok" | "no_auth" | "unknown";
}
async function fakeAgent(o: AgentOpts): Promise<FakeAgent> {
  const models = o.models ?? CLAUDE_MODELS;
  const providers = o.providers ?? CLAUDE_PROVIDERS;
  const name = o.role ?? "lead";
  const file = fx.sessionFile(`ms-${++fileSeq}.jsonl`, sessionBody(o.s, name, o.current));
  const pane: PiPane = o.role === undefined
    ? await fx.plantedPane(o.label, o.state, file, o.s)
    : await fx.namedPlantedPane(o.role, o.state, file, o.s, { fresh: true });

  let model = models.find((m) => m.provider === o.current.provider && m.id === o.current.model);
  assert.ok(model !== undefined, `the fake agent has its current model ${o.current.provider}/${o.current.model}`);
  let idle = o.busy !== true;
  let thinking = "high";
  let stamp = Date.now() - 5_000;
  let hold: Promise<void> | undefined;
  const handlers = new Map<string, (e: any, c: any) => unknown>();
  const now = (): string => new Date((stamp += 1_000)).toISOString();
  const append = (line: unknown): void => { appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 }); };
  const ctx: any = {
    mode: "tui",
    get model() { return model; },
    isIdle: () => idle,
    getContextUsage: () => ({ tokens: o.tokens ?? 12_000 }),
    sessionManager: { getSessionFile: () => file },
    modelRegistry: {
      find: (p: string, id: string) => models.find((m) => m.provider === p && m.id === id),
      getAvailable: () => models,
      getProviderDisplayName: (p: string) => providers.find((x) => x.p === p)?.name ?? p,
    },
  };
  const emit = async (ev: string, e: unknown = {}): Promise<void> => { await handlers.get(ev)?.(e, ctx); };
  const pi = {
    on: (ev: string, fn: (e: any, c: any) => unknown) => { handlers.set(ev, fn); },
    getThinkingLevel: () => thinking,
    setThinkingLevel: (level: string) => { thinking = level; },
    appendEntry: (customType: string, data: unknown) => { append({ type: "custom", timestamp: now(), customType, data }); },
    async setModel(m: any): Promise<boolean> {
      if (hold !== undefined) { const p = hold; hold = undefined; await p; }
      if (o.mode === "no_auth") return false;
      if (o.mode === "unknown") { await emit("session_shutdown"); return true; } // answers no applied, closes the link: the server must call it unconfirmed
      const prev = model;
      model = m;
      append({ type: "model_change", timestamp: now(), provider: m.provider, modelId: m.id });
      if (prev !== undefined && (prev.provider !== m.provider || prev.id !== m.id)) await emit("model_select", { model: m, previousModel: prev });
      return true;
    },
  };
  const dir = linksDir();
  const socket = linkPath(dir, o.s.name, pane.pane);
  register(pi, { paths: { links: dir }, env: { HERDR_SESSION: o.s.name, HERDR_PANE_ID: pane.pane } });
  await emit("session_start");
  await waitUntil(`${o.label}: the fake agent socket to listen`, () => existsSync(socket), 5_000);
  return {
    s: o.s, pane: pane.pane, tab: pane.tab, file, name, socket,
    model: () => ({ provider: model!.provider, model: model!.id }),
    settle: async () => { idle = true; await emit("agent_settled"); },
    holdNextSet: () => {
      let release!: () => void;
      hold = new Promise<void>((done) => { release = done; });
      return () => { release(); };
    },
    stop: async () => { await emit("session_shutdown"); },
  };
}

// ---- browser + drawer helpers ------------------------------------------------------------------------------------

const open = async (size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems; log: WsLog }> => {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page); // before the first navigation
  return { page: p.page, problems: p.problems, log };
};

/** Like open(), but the page's websocket can be dropped and comes back (a reconnect test). */
const openDroppable = async (size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems; log: WsLog; drop: () => void }> => {
  const context = await h.browser.newContext({ viewport: size, storageState: await h.storageState() });
  contexts.push(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const guard = await guardStreamsDroppable(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("console", (m) => { if (m.type() === "error") problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  const log = trackWs(page); // before the first navigation
  return { page, problems, log, drop: () => guard.drop() };
};

const header = (page: Page) => page.getByTestId("room-drawer-model");
const line = (page: Page) => page.getByTestId("drawer-model-line");
/** The status text without the Cancel / Dismiss buttons beside it. */
const lineText = async (page: Page): Promise<string> => ((await line(page).locator("span").first().innerText().catch(() => "")) ?? "").trim();
const panel = (page: Page) => page.getByTestId("drawer-model-panel");

async function openDrawerOf(page: Page, pane: string): Promise<void> {
  const c = card(page, pane);
  await c.waitFor({ state: "visible", timeout: 30_000 });
  await c.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("room-drawer-body").waitFor({ state: "visible", timeout: 10_000 });
}

const waitHeader = (page: Page, text: string, timeout = 20_000): Promise<void> =>
  waitUntil(`the drawer header to say ${JSON.stringify(text)}`, async () => ((await header(page).textContent().catch(() => "")) ?? "").includes(text), timeout);

// model.get is 1/s per login, model.set and model.cancel are 1/s: pace the tests that share the harness login.
// The margin covers the click's own actionability wait before the request leaves the page.
const RATE_MS = 2000;
let lastGet = 0;
let lastSet = 0;
async function paceGet(): Promise<void> {
  const wait = RATE_MS - (Date.now() - lastGet);
  if (wait > 0) await sleep(wait);
  lastGet = Date.now();
}
async function paceSet(): Promise<void> {
  const wait = RATE_MS - (Date.now() - lastSet);
  if (wait > 0) await sleep(wait);
  lastSet = Date.now();
}

/** Opens the Change panel of the open drawer, waiting out the model.get budget. */
async function openChange(page: Page): Promise<void> {
  await paceGet();
  await page.getByTestId("drawer-model-change").click();
  await panel(page).waitFor({ state: "visible", timeout: 10_000 });
  await panel(page).getByTestId("model-row").first().waitFor({ state: "visible", timeout: 10_000 });
}

/** Picks a model row, waits for the confirm step and returns it. */
async function pickRow(page: Page, provider: string, id: string): Promise<void> {
  await panel(page).locator(`[data-testid="model-row"][data-ref="${provider}/${id}"]`).click();
  await page.getByTestId("drawer-model-confirm").waitFor({ state: "visible", timeout: 10_000 });
}

const confirmCodes = (page: Page) => page.getByTestId("drawer-model-confirm").locator("code");

/** A planted pi pane WITHOUT the model switch extension (the socket is absent). */
async function noExtensionAgent(label: string, text = "Ready."): Promise<FakeAgent> {
  const s = await h.newSession();
  const file = fx.sessionFile(`ms-nolink-${++fileSeq}.jsonl`, sessionBody(s, "lead", SONNET, text));
  const pane = await fx.plantedPane(label, "idle", file, s);
  return {
    s, pane: pane.pane, tab: pane.tab, file, name: "lead", socket: linkPath(linksDir(), s.name, pane.pane),
    model: () => SONNET, settle: async () => {}, holdNextSet: () => () => {}, stop: async () => {},
  };
}

/** The session of a fake agent: we create it first for tests with more than one agent. */
const newSession = (): Promise<Throwaway> => h.newSession();

/** A claude (not pi) pane of another kind: the drawer must refuse to change its model. */
let claudeSeq = 0;
async function otherAgentPane(s: Throwaway, label: string, name: string): Promise<PiPane> {
  const created = JSON.parse(s.herdr("tab", "create", "--workspace", s.workspace, "--cwd", s.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const pane = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  s.run(`${CLAUDE} -v`, pane.pane);
  await waitUntil(`a process named claude in the foreground of ${pane.pane}`, () => {
    try {
      const info = JSON.parse(s.herdr("pane", "process-info", "--pane", pane.pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "claude");
    } catch { return false; }
  }, 15_000);
  await waitTabKnown(h, s.name, pane.tab);
  s.herdr("pane", "report-agent", pane.pane, "--source", "e2e-ms", "--agent", "claude", "--state", "idle", "--seq", String(++claudeSeq));
  await waitTreeStatus(h, s, pane.pane, ["idle"]);
  await waitUntil("herdr to know the agent", () => {
    const agents = (JSON.parse(s.herdr("agent", "list")) as { result: { agents: { pane_id: string }[] } }).result.agents;
    return agents.some((a) => a.pane_id === pane.pane);
  }, 15_000);
  s.herdr("agent", "rename", pane.pane, name);
  await waitUntil(`herdr to name the agent ${name}`, () => {
    const agents = (JSON.parse(s.herdr("agent", "list")) as { result: { agents: { name?: string }[] } }).result.agents;
    return agents.some((a) => a.name === name);
  }, 15_000);
  return pane;
}

// ---- 1: changing an idle agent's model --------------------------------------------------------------------------

test("model switch (1): an idle agent changes model, confirms both exact refs, survives reload and records the change", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms1-idle", state: "idle", current: SONNET });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  assert.equal(await panel(page).locator('[data-testid="model-row"][aria-selected="true"]').getAttribute("data-ref"), "claude-bridge/claude-sonnet-5-5");
  assert.equal((await confirmCodes(page).count()), 0, "no confirm step before a model is picked");
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  assert.deepEqual(await confirmCodes(page).allInnerTexts(), ["claude-bridge/claude-sonnet-5-5", "claude-bridge/claude-opus-5-5"], "confirm shows both exact provider/id refs");
  assert.equal(await page.getByTestId("drawer-model-when-settled").count(), 0, "an idle agent has no When choice");
  assert.equal(await page.getByTestId("drawer-model-when-now").count(), 0, "an idle agent applies at once");
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the confirmed line", async () => (await line(page).getAttribute("data-state")) === "confirmed" && /now uses Opus 5\.5/.test(await line(page).innerText()), 10_000);
  assert.equal(await lineText(page), "Milo now uses Opus 5.5.", "the confirmed line names the new model");
  await waitHeader(page, "claude-bridge · Set to Opus 5.5");
  assert.deepEqual(a.model(), OPUS, "the fake agent is on Opus");
  const saved = readFileSync(a.file, "utf8");
  assert.match(saved, /"type":"model_change"[^\n]*"provider":"claude-bridge","modelId":"claude-opus-5-5"/, "the agent wrote model_change");
  assert.match(saved, /"customType":"herdr-model-switch"[^\n]*"provider":"claude-bridge","model":"claude-opus-5-5"/, "the extension recorded the switch");
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("roster-models").click();
  const chip = card(page, a.pane).getByTestId("card-model");
  await chip.filter({ hasText: "Set to Opus 5.5" }).waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await chip.getAttribute("title"), "claude-opus-5-5", "the card has the new full id");

  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await card(page, a.pane).waitFor({ state: "visible", timeout: 30_000 });
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Set to Opus 5.5");
  assert.deepEqual(a.model(), OPUS, "the agent is still on Opus after the reload");
  // [w8869b8f8-t2] a reply from the new model confirms it: the header drops "Set to".
  appendFileSync(a.file, `${JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", stopReason: "stop", provider: OPUS.provider, model: OPUS.model, content: [{ type: "text", text: "Confirmed." }] } })}\n`, { mode: 0o600 });
  await waitHeader(page, "claude-bridge · Opus 5.5", 40_000);
  assert.equal((await header(page).textContent())?.includes("Set to"), false, "the header no longer says Set to after the reply");
  await clean(page, problems, log);
});

// ---- 2: a busy agent: After this task is the default, pending survives reload, Cancel works -----------------------

test("model switch (2): a busy agent's 'After this task' becomes pending, survives reload and can be cancelled", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms2-busy", state: "working", current: SONNET, busy: true });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  assert.equal(await page.getByTestId("drawer-model-when-settled").isChecked(), true, "After this task is the default for a busy agent");
  assert.equal(await page.getByTestId("drawer-model-when-now").isChecked(), false);
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the pending line", async () => (await line(page).getAttribute("data-state")) === "pending" && /Changes to Opus 5\.5 after this task/.test(await line(page).innerText()), 10_000);
  assert.equal(await lineText(page), "Milo uses Sonnet 5.5. Changes to Opus 5.5 after this task.");
  assert.equal(await page.getByTestId("drawer-model-cancel").isVisible(), true, "the pending line offers Cancel");
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  assert.deepEqual(a.model(), SONNET, "the busy agent still uses Sonnet until it settles");
  assert.equal(readFileSync(a.file, "utf8").includes("claude-opus-5-5"), false, "no model_change was written yet");
  await page.getByTestId("room-drawer-close").click();
  const tile = page.locator(".r-cell, .r-tile").filter({ has: card(page, a.pane) });
  await tile.getByTestId("tile-pending").waitFor({ state: "visible", timeout: 20_000 });

  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await card(page, a.pane).waitFor({ state: "visible", timeout: 30_000 });
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await waitUntil("the pending line after reload", async () => (await line(page).getAttribute("data-state")) === "pending" && /Changes to Opus 5\.5 after this task/.test(await line(page).innerText()), 20_000);
  assert.deepEqual(a.model(), SONNET, "reload does not change the running agent");
  await openChange(page);
  await page.getByTestId("drawer-model-cancel").waitFor({ state: "visible", timeout: 10_000 });
  await paceSet();
  await page.getByTestId("drawer-model-cancel").click();
  await waitUntil("the cancelled line", async () => (await line(page).getAttribute("data-state")) === "confirmed" && /The change was cancelled\. Milo stays on Sonnet 5\.5\./.test(await line(page).innerText()), 10_000);
  assert.equal(await page.getByTestId("drawer-model-cancel").count(), 0, "Cancel is gone after the cancel");
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  assert.deepEqual(a.model(), SONNET, "the agent stays on Sonnet");
  const tile2 = page.locator(".r-cell, .r-tile").filter({ has: card(page, a.pane) });
  await waitUntil("no pending mark after cancel", async () => (await tile2.getByTestId("tile-pending").count()) === 0, 15_000);
  await clean(page, problems, log);
});

// ---- 3: a busy agent: Now applies, old model stays until applied --------------------------------------------------

test("model switch (3): a busy agent's 'Now' keeps the old model until the agent answers applied", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms3-now", state: "working", current: SONNET, busy: true });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await page.getByTestId("drawer-model-when-now").check();
  assert.equal(await page.getByTestId("drawer-model-when-settled").isChecked(), false);
  await page.getByTestId("drawer-model-confirm").filter({ hasText: "finishes the current answer on Claude Sonnet 5.5" }).waitFor({ state: "visible", timeout: 5_000 });
  const release = a.holdNextSet();
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the requested line", async () => (await line(page).getAttribute("data-state")) === "requested", 10_000);
  assert.match(await line(page).innerText(), /Asking Milo to change to Opus 5\.5…/, "the line says the request is in flight");
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  assert.deepEqual(a.model(), SONNET, "the old model stays until applied");
  release();
  await waitUntil("the confirmed line", async () => (await line(page).getAttribute("data-state")) === "confirmed" && /now uses Opus 5\.5/.test(await line(page).innerText()), 10_000);
  await waitHeader(page, "claude-bridge · Set to Opus 5.5");
  assert.deepEqual(a.model(), OPUS);
  await clean(page, problems, log);
});

// ---- 4: the lead's model; two agents keep different models -------------------------------------------------------

test("model switch (4): the lead changes alone while two agents keep different models", async () => {
  const s = await newSession();
  const lead = await fakeAgent({ s, label: "ms4-lead", state: "idle", current: SONNET });
  const backend = await fakeAgent({ s, role: "backend", label: "ms4-backend", state: "idle", current: GLM });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await card(page, lead.pane).waitFor({ state: "visible", timeout: 30_000 });
  await card(page, backend.pane).waitFor({ state: "visible", timeout: 30_000 });
  await openDrawerOf(page, lead.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the lead's confirmed line", async () => (await line(page).getAttribute("data-state")) === "confirmed" && /Milo now uses Opus 5\.5/.test(await line(page).innerText()), 10_000);
  await waitHeader(page, "claude-bridge · Set to Opus 5.5");
  assert.deepEqual(lead.model(), OPUS);
  assert.deepEqual(backend.model(), GLM, "the backend is untouched");
  assert.equal(readFileSync(backend.file, "utf8").includes("claude-opus-5-5"), false, "no change was written to the backend's session");
  await page.getByTestId("room-drawer-close").click();
  await openDrawerOf(page, backend.pane);
  await waitHeader(page, "ollama-cloud · glm-5.3");
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("roster-models").click();
  const cardChip = (pane: string) => page.locator(".r-cell, .r-tile").filter({ has: card(page, pane) }).getByTestId("card-model");
  await waitUntil("both cards to show their own model", async () =>
    (await cardChip(lead.pane).innerText().catch(() => "")).trim() === "Set to Opus 5.5"
    && (await cardChip(backend.pane).innerText().catch(() => "")).trim() === "glm-5.3", 20_000);
  assert.equal(await cardChip(lead.pane).getAttribute("title"), "claude-opus-5-5");
  assert.equal(await cardChip(backend.pane).getAttribute("title"), "glm-5.3");
  await clean(page, problems, log);
});

// ---- 5: failed model change: no_auth -----------------------------------------------------------------------------

test("model switch (5): no sign-in is reported as no_auth and the old model stays", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms5-noauth", state: "idle", current: SONNET, mode: "no_auth" });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the failed line", async () => (await line(page).getAttribute("data-state")) === "failed" && /pi has no sign-in/.test(await line(page).innerText()), 10_000);
  assert.equal(await lineText(page), "pi has no sign-in for that provider. Milo stays on Sonnet 5.5.");
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  assert.deepEqual(a.model(), SONNET, "the agent stays on Sonnet");
  assert.equal(readFileSync(a.file, "utf8").includes("claude-opus-5-5"), false);
  await page.getByTestId("drawer-model-dismiss").click();
  await waitUntil("an empty line after Dismiss", async () => ((await line(page).innerText()) ?? "").trim() === "", 5_000);
  await clean(page, problems, log);
});

// ---- 6: unavailable model change: the extension is not loaded -----------------------------------------------------

test("model switch (6): an agent without the extension names the installer and /reload, Try again asks again", async () => {
  const a = await noExtensionAgent("ms6-nolink");
  const { page, problems, log } = await open();
  await openRoom(page, h, a.s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await paceGet();
  await page.getByTestId("drawer-model-change").click();
  await panel(page).waitFor({ state: "visible", timeout: 10_000 });
  await waitUntil("the not_loaded text", async () => /Run the Relay installer/.test(await panel(page).innerText()), 10_000);
  const text = await panel(page).innerText();
  assert.match(text, /This agent has not loaded model switching\. Run the Relay installer, then restart the agent, or type \/reload in its terminal when it is idle\./);
  assert.equal(await page.getByTestId("drawer-model-retry").isVisible(), true, "Try again is offered");
  const gets = () => log.sent.filter((m) => m.t === "model.get").length;
  const fails = () => log.received.filter((m) => m.t === "model.failed" && m.op === "get").length;
  await waitUntil("the first failed get", () => fails() === 1, 5_000);
  assert.equal(gets(), 1, "one model.get was sent");
  await paceGet();
  await page.getByTestId("drawer-model-retry").click();
  await waitUntil("Try again to ask once more", () => gets() === 2 && fails() === 2, 10_000);
  await waitUntil("the not_loaded text again", async () => /Run the Relay installer/.test(await panel(page).innerText()), 10_000);
  const codes = log.received.filter((m) => m.t === "model.failed" && m.op === "get").map((m) => m.code);
  assert.deepEqual(codes, ["not_loaded", "not_loaded"], "both asks reported not_loaded, not a limit");
  await clean(page, problems, log);
});

// ---- 7: unclear end: unconfirmed asks once ------------------------------------------------------------------------

test("model switch (7): an agent that closes without answering is unconfirmed, claims nothing and checks once", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms7-unknown", state: "idle", current: SONNET, mode: "unknown" });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await paceGet(); // let the automatic check after "unconfirmed" pass the 1/s model.get budget
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  const text = "No answer from the agent. Which model it uses is not known.";
  await waitUntil("the unconfirmed line and its one check", async () =>
    (await line(page).getAttribute("data-state")) === "unknown"
    && (await lineText(page)) === text
    && log.sent.filter((m) => m.t === "model.get").length === 2, 10_000);
  assert.equal(await lineText(page), text, "the line claims no model");
  const checkFail = log.received.find((m) => m.t === "model.failed" && m.op === "get");
  assert.ok(checkFail !== undefined, "the automatic check got an answer from the server");
  assert.equal(checkFail.code, "not_loaded", "the automatic check reached the agent link (no agent socket) and was not rate-limited");
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  assert.deepEqual(a.model(), SONNET, "the agent did not change");
  assert.equal(await page.getByTestId("drawer-model-dismiss").isVisible(), true, "the unknown line can be dismissed");
  await clean(page, problems, log);
});

// ---- 8: an agent that is not pi has no Change button -------------------------------------------------------------

test("model switch (8): a non-pi agent has no Change button and says only pi agents can change their model", async () => {
  const s = await newSession();
  const other = await otherAgentPane(s, "ms8-claude", "mystery-worker");
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await card(page, other.pane).waitFor({ state: "visible", timeout: 30_000 });
  await openDrawerOf(page, other.pane);
  assert.equal(await page.getByTestId("drawer-model-change").count(), 0, "a claude agent has no Change button");
  assert.equal(await page.getByTestId("drawer-model-panel").count(), 0);
  await header(page).click();
  const reason = page.getByText("Only pi agents can change their model here.");
  await reason.waitFor({ state: "visible", timeout: 5_000 });
  assert.equal(await page.getByTestId("drawer-model-panel").count(), 0, "no picker opens for a non-pi agent");
  await clean(page, problems, log);
});

// ---- 9: the phone: no sideways overflow, 44 px targets -----------------------------------------------------------

test("model switch (9): 390x844 and 360x800 touch have no sideways overflow and 44 px targets", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms9-phone", state: "working", current: SONNET, busy: true });
  for (const size of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
    const context = await h.browser.newContext({ viewport: size, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    contexts.push(context);
    await guardStreams(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(roomUrl(h, s));
    await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
    await openDrawerOf(page, a.pane);
    await waitHeader(page, "claude-bridge · Sonnet 5.5");
    const check = async (where: string): Promise<void> => {
      const m = await page.getByTestId("room-drawer").evaluate((el) => {
        const de = el as HTMLElement;
        const body = de.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
        const p = de.querySelector<HTMLElement>('[data-testid="drawer-model-panel"]');
        return {
          winW: window.innerWidth, docW: document.documentElement.scrollWidth,
          deW: de.clientWidth, deSW: de.scrollWidth,
          bodyW: body?.clientWidth ?? 0, bodySW: body?.scrollWidth ?? 0,
          panelW: p?.clientWidth ?? 0, panelSW: p?.scrollWidth ?? 0,
        };
      });
      assert.ok(m.docW <= m.winW, `${where}: the page does not scroll sideways (${m.docW} > ${m.winW})`);
      assert.ok(m.deSW <= m.deW, `${where}: the drawer does not scroll sideways (${m.deSW} > ${m.deW})`);
      assert.ok(m.bodySW <= m.bodyW, `${where}: the drawer body does not scroll sideways (${m.bodySW} > ${m.bodyW})`);
      assert.ok(m.panelSW <= m.panelW, `${where}: the model panel does not scroll sideways (${m.panelSW} > ${m.panelW})`);
      const small = await page.getByTestId("room-drawer").evaluate((el) => {
        const de = el as HTMLElement;
        const visible = (x: Element): boolean => {
          const r = x.getBoundingClientRect();
          const cs = getComputedStyle(x);
          return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
        };
        const out: { what: string; w: number; h: number }[] = [];
        for (const x of de.querySelectorAll('button, input, select, textarea, a[href]')) {
          if (x.matches('input[type="radio"]')) continue;
          if (!visible(x)) continue;
          const r = x.getBoundingClientRect();
          if (r.height < 43.5) out.push({ what: `${x.tagName.toLowerCase()} ${x.getAttribute("data-testid") ?? x.getAttribute("aria-label") ?? (x.textContent ?? "").trim().slice(0, 24)}`, w: Math.round(r.width), h: Math.round(r.height) });
        }
        for (const lab of de.querySelectorAll("label")) {
          if (!lab.querySelector('input[type="radio"]') || !visible(lab)) continue;
          const r = lab.getBoundingClientRect();
          if (r.height < 43.5) out.push({ what: `label ${(lab.textContent ?? "").trim()}`, w: Math.round(r.width), h: Math.round(r.height) });
        }
        return out;
      });
      assert.deepEqual(small, [], `${where}: tap targets are at least 44 px high`);
    };
    // the picker step
    await openChange(page);
    await check(`${size.width}x${size.height} picker`);
    // the confirm step (busy: the When radios)
    await pickRow(page, "claude-bridge", "claude-opus-5-5");
    await page.getByTestId("drawer-model-confirm").waitFor({ state: "visible", timeout: 10_000 });
    await check(`${size.width}x${size.height} confirm`);
    await context.close();
  }
});

// ---- 10: a provider with 300 models -------------------------------------------------------------------------------

test("model switch (10): a custom provider with 300 models offers Show all 300, search and stays inside the drawer", async () => {
  const s = await newSession();
  const models: ModelSpec[] = Array.from({ length: 300 }, (_, i) => ({
    provider: "mystery-lab", id: `m-${String(i).padStart(3, "0")}`, name: `Mystery model ${i}`, contextWindow: 131_072,
  }));
  const providers: Provider[] = [{ p: "mystery-lab", name: "Mystery Lab" }];
  const current: LinkRef = { provider: "mystery-lab", model: "m-000" };
  const a = await fakeAgent({ s, label: "ms10-many", state: "idle", current, providers, models });
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "mystery-lab · m-000");
  await openChange(page);
  assert.equal(await panel(page).getByTestId("model-row").count(), 200, "the picker cuts at 200 rows");
  assert.equal((await panel(page).getByTestId("model-show-all").innerText()).trim(), "Show all 300");
  await panel(page).getByTestId("model-show-all").click();
  await waitUntil("all 300 rows", async () => (await panel(page).getByTestId("model-row").count()) === 300, 10_000);
  const m = await page.getByTestId("room-drawer").evaluate((el) => {
    const de = el as HTMLElement;
    const body = de.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
    return { winW: window.innerWidth, docW: document.documentElement.scrollWidth, bodyW: body?.clientWidth ?? 0, bodySW: body?.scrollWidth ?? 0 };
  });
  assert.ok(m.docW <= m.winW && m.bodySW <= m.bodyW, "300 rows do not make the page or drawer scroll sideways");
  // back to the provider step: a custom provider gets the letter badge
  await panel(page).getByTestId("model-back").click();
  const tile = panel(page).locator('[data-testid="model-provider"][data-p="mystery-lab"]');
  await tile.waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await tile.innerText(), /Mystery Lab[\s\S]*300 models/, "the provider tile names the provider and its count");
  assert.equal((await tile.locator(".ui-mark-letter").innerText()).trim(), "M");
  await tile.click();
  await panel(page).getByTestId("model-search").fill("Mystery model 299");
  await waitUntil("search filters to the one model", async () => {
    const rows = panel(page).getByTestId("model-row");
    return (await rows.count()) === 1 && (await rows.first().getAttribute("data-ref")) === "mystery-lab/m-299";
  }, 10_000);
  await pickRow(page, "mystery-lab", "m-299");
  assert.deepEqual(await confirmCodes(page).allInnerTexts(), ["mystery-lab/m-000", "mystery-lab/m-299"]);
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  await waitUntil("the custom model confirmed", async () => (await line(page).getAttribute("data-state")) === "confirmed" && /now uses m-299/.test(await line(page).innerText()), 10_000);
  await waitHeader(page, "mystery-lab · Set to m-299");
  assert.deepEqual(a.model(), { provider: "mystery-lab", model: "m-299" });
  await clean(page, problems, log);
});

// ---- section 7 gaps: two asks share one banner; long names and assignments stay inside -----------------------------

test("section 7 gap (1): two waiting questions show one banner, a 1 of 2 pager and Show all 2 lists the other", async () => {
  const t = await team(h, fx, { leadState: "idle", workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  writeState(t);
  const now = Date.now();
  plantQueue(h, t, [
    askLine(t, "Which database should the release use?", ["Use Postgres"], "p7-db", now - 2_000),
    askLine(t, "Which cache should the rollout use?", ["Use Redis"], "p7-cache", now - 1_000),
  ]);
  const { page, problems, log } = await open();
  await openRoom(page, h, t.s);
  const hero = page.getByTestId("room-hero");
  await hero.waitFor({ state: "visible", timeout: 40_000 });
  const pager = page.getByTestId("room-hero-pager");
  await pager.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await pager.innerText(), /1 of 2/);
  assert.equal(await page.getByTestId("room-hero").count(), 1, "both questions share the one banner");
  const first = await hero.innerText();
  const q1 = "Which database should the release use?";
  const q2 = "Which cache should the rollout use?";
  const shown = first.includes(q1) ? q1 : q2;
  const other = shown === q1 ? q2 : q1;
  assert.ok(first.includes(shown), "the banner shows one question");
  assert.equal(first.includes(other), false, "the other question is not in the banner at the same time");
  const all = page.getByTestId("room-hero-all");
  assert.equal((await all.innerText()).trim(), "Show all 2");
  await all.click();
  const items = page.getByTestId("room-hero-item");
  await items.first().waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await items.count(), 1, "the list holds the one other question");
  assert.ok((await items.first().innerText()).includes(other), "the list names the other question");
  await items.first().click();
  await waitUntil("the banner to show the other question", async () => (await hero.innerText()).includes(other), 10_000);
  assert.match(await pager.innerText(), /2 of 2/);
  assert.equal(await page.getByTestId("room-hero").count(), 1, "still the one banner");
  await clean(page, problems, log);
});

test("section 7 gap (2): long agent names and a long assignment stay inside the page on desktop and phone", async () => {
  const longName = "extraordinarily-long-checkout-ms";
  const longTitle = "Ship-the-checkout-migration-without-breaking-the-existing-export-tool";
  const t = await team(h, fx, { leadState: "idle", workerState: "working", extraWorkers: [{ name: longName, state: "idle" }] });
  writeState(t);
  plantQueue(h, t, [assignLine(t, "run-long-name", longTitle, Date.now() - 120_000)]);
  const check = async (page: Page, where: string): Promise<void> => {
    const m = await page.evaluate(() => ({ winW: window.innerWidth, docW: document.documentElement.scrollWidth }));
    assert.ok(m.docW <= m.winW, `${where}: the page does not scroll sideways (${m.docW} > ${m.winW})`);
    const cardOverflow = await page.evaluate(() => {
      const out: { what: string; right: number; boxRight: number }[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('[data-testid="card-task-title"], .r-card-name, [data-testid="tile-name"]')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const box = (el.closest(".r-card, .r-cell, .r-tile") ?? document.documentElement).getBoundingClientRect();
        if (r.left < box.left - 1 || r.right > box.right + 1 || r.right > window.innerWidth + 1 || r.left < -1) {
          out.push({ what: `${el.getAttribute("data-testid") ?? el.className} ${(el.textContent ?? "").slice(0, 30)}`, right: Math.round(r.right), boxRight: Math.round(box.right) });
        }
      }
      return out;
    });
    assert.deepEqual(cardOverflow, [], `${where}: long names and assignments do not overflow their boxes`);
  };
  const d = await open();
  await openRoom(d.page, h, t.s);
  await card(d.page, t.worker.pane).waitFor({ state: "visible", timeout: 30_000 });
  const longCard = card(d.page, t.extra[0]!.pane);
  await longCard.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await longCard.locator(".r-card-name").innerText()).trim(), longName, "the long name is shown, wrapped or cut, never dropped");
  const taskTitle = d.page.getByTestId("card-task-title");
  await taskTitle.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await taskTitle.innerText()).trim(), longTitle, "the whole long assignment is there");
  await check(d.page, "desktop");
  await clean(d.page, d.problems, d.log);

  const context = await h.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  contexts.push(context);
  await guardStreams(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(roomUrl(h, t.s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await card(page, t.extra[0]!.pane).waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("card-task-title").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await page.getByTestId("card-task-title").innerText()).trim(), longTitle, "the long assignment is whole on the phone too");
  await check(page, "390x844");
});

// ---- 11: reconnect while pending and after applied ---------------------------------------------------------------

test("model switch (11): a reconnect while pending and after applied shows the server truth with no stale Changes line", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms11-reconnect", state: "working", current: SONNET, busy: true });
  const { page, problems, log, drop } = await openDroppable();
  await openRoom(page, h, s);
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await openChange(page);
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await paceSet();
  await page.getByTestId("drawer-model-apply").click();
  const pendingText = "Milo uses Sonnet 5.5. Changes to Opus 5.5 after this task.";
  await waitUntil("the pending line", async () => (await line(page).getAttribute("data-state")) === "pending" && (await lineText(page)) === pendingText, 10_000);
  await page.getByTestId("room-drawer-close").click();
  const tile = page.locator(".r-cell, .r-tile").filter({ has: card(page, a.pane) });
  await tile.getByTestId("tile-pending").waitFor({ state: "visible", timeout: 20_000 });

  const subs = (): number => log.sent.filter((m) => m.t === "tree.sub").length;
  const reconnect = async (why: string): Promise<void> => {
    const before = subs();
    drop();
    await waitUntil(`the page to notice the dropped socket (${why})`, async () => (await page.getByText("Disconnected").count()) > 0, 15_000);
    await waitUntil(`the page to reconnect (${why})`, async () => (await page.getByText("Disconnected").count()) === 0, 30_000);
    await waitUntil(`the read subscriptions to replay (${why})`, () => subs() > before, 30_000);
  };

  // while pending: the card and the drawer keep the server's pending switch after the reconnect
  await reconnect("pending");
  await waitUntil("the card pending mark after reconnect", async () => (await tile.getByTestId("tile-pending").count()) === 1, 20_000);
  await sleep(1200); // let the server's 1 s thread cooldown pass before the drawer asks again
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  await waitUntil("the pending line after reconnect", async () => (await line(page).getAttribute("data-state")) === "pending" && (await lineText(page)) === pendingText, 20_000);
  assert.deepEqual(a.model(), SONNET, "the agent still uses Sonnet while the switch is pending");

  // drop again while pending; let the agent settle and apply the switch while the page is disconnected
  const beforeDrop = subs();
  drop();
  await waitUntil("the page to notice the second drop", async () => (await page.getByText("Disconnected").count()) > 0, 15_000);
  await a.settle();
  assert.deepEqual(a.model(), OPUS, "the fake agent applied the pending switch on settle");
  await waitUntil("the page to reconnect after the change", async () => (await page.getByText("Disconnected").count()) === 0, 30_000);
  await waitUntil("the read subscriptions to replay again", () => subs() > beforeDrop, 30_000);
  await waitHeader(page, "claude-bridge · Set to Opus 5.5", 30_000);
  const emptyLine = async (): Promise<boolean> => ((await line(page).innerText().catch(() => "")) ?? "").trim() === "";
  await waitUntil("the pending line to clear", async () => ((await line(page).getAttribute("data-state")) ?? "") === "" && (await emptyLine()), 20_000);
  assert.equal(((await line(page).innerText().catch(() => "")) ?? "").trim(), "", "no stale Changes line after the applied switch");
  assert.equal(await line(page).getAttribute("data-state"), null, "the line has no stale state");

  // the card follows the server's truth too
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("roster-models").click();
  const chip = tile.getByTestId("card-model");
  await waitUntil("the card chip to show Opus", async () => ((await chip.innerText().catch(() => "")) ?? "").trim() === "Set to Opus 5.5", 20_000);
  assert.equal(await chip.getAttribute("title"), "claude-opus-5-5", "the card carries the new full id");
  await waitUntil("no pending mark after applied", async () => (await tile.getByTestId("tile-pending").count()) === 0, 20_000);

  // one more reconnect after the switch was applied: still the server's truth, never the old pending line
  await sleep(1200); // let the server's 1 s thread cooldown pass before the drawer asks again
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Set to Opus 5.5");
  await reconnect("after applied");
  await waitHeader(page, "claude-bridge · Set to Opus 5.5", 30_000);
  await waitUntil("the line to stay empty after the reconnect", async () => ((await line(page).getAttribute("data-state")) ?? "") === "" && (await emptyLine()), 20_000);
  assert.equal(((await line(page).innerText().catch(() => "")) ?? "").trim(), "", "no stale Changes line after a reconnect");
  await page.getByTestId("room-drawer-close").click();
  await waitUntil("the card chip to stay Opus after reconnect", async () => ((await chip.innerText().catch(() => "")) ?? "").trim() === "Set to Opus 5.5", 20_000);
  assert.equal(await chip.getAttribute("title"), "claude-opus-5-5");
  assert.equal(await tile.getByTestId("tile-pending").count(), 0, "still no pending mark");
  assert.deepEqual(a.model(), OPUS);
  // The read pollers can hit the server's own cooldown right after a reconnect or rapid reopen; those harmless `limit`
  // frames are not page errors. No console/page/CSP fault and no other error frame is allowed.
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error");
  for (const e of errors) {
    assert.equal(e.code, "limit", `only a read-poller cooldown limit may appear after the reconnect: ${JSON.stringify(e)}`);
    assert.match(String(e.ref ?? ""), /^(thread|teamactivity|feed):/, `only the read pollers are rate-limited, never a model action: ${JSON.stringify(e)}`);
  }
});

// ---- 12: tablet size 820x1180 -------------------------------------------------------------------------------------

test("model switch (12): 820x1180 touch drawer picker has no sideways overflow and 44 px tap targets", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms12-tablet", state: "working", current: SONNET, busy: true });
  const context = await h.browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  contexts.push(context);
  await guardStreams(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(roomUrl(h, s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Sonnet 5.5");
  const check = async (where: string): Promise<void> => {
    const m = await page.getByTestId("room-drawer").evaluate((el) => {
      const de = el as HTMLElement;
      const body = de.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
      const p = de.querySelector<HTMLElement>('[data-testid="drawer-model-panel"]');
      return {
        winW: window.innerWidth, docW: document.documentElement.scrollWidth,
        deW: de.clientWidth, deSW: de.scrollWidth,
        bodyW: body?.clientWidth ?? 0, bodySW: body?.scrollWidth ?? 0,
        panelW: p?.clientWidth ?? 0, panelSW: p?.scrollWidth ?? 0,
      };
    });
    assert.ok(m.docW <= m.winW, `${where}: the page does not scroll sideways (${m.docW} > ${m.winW})`);
    assert.ok(m.deSW <= m.deW, `${where}: the drawer does not scroll sideways (${m.deSW} > ${m.deW})`);
    assert.ok(m.bodySW <= m.bodyW, `${where}: the drawer body does not scroll sideways (${m.bodySW} > ${m.bodyW})`);
    assert.ok(m.panelSW <= m.panelW, `${where}: the model panel does not scroll sideways (${m.panelSW} > ${m.panelW})`);
    const small = await page.getByTestId("room-drawer").evaluate((el) => {
      const de = el as HTMLElement;
      const visible = (x: Element): boolean => {
        const r = x.getBoundingClientRect();
        const cs = getComputedStyle(x);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
      };
      const out: { what: string; w: number; h: number }[] = [];
      for (const x of de.querySelectorAll('button, input, select, textarea, a[href]')) {
        if (x.matches('input[type="radio"]')) continue;
        if (!visible(x)) continue;
        const r = x.getBoundingClientRect();
        if (r.height < 43.5) out.push({ what: `${x.tagName.toLowerCase()} ${x.getAttribute("data-testid") ?? x.getAttribute("aria-label") ?? (x.textContent ?? "").trim().slice(0, 24)}`, w: Math.round(r.width), h: Math.round(r.height) });
      }
      for (const lab of de.querySelectorAll("label")) {
        if (!lab.querySelector('input[type="radio"]') || !visible(lab)) continue;
        const r = lab.getBoundingClientRect();
        if (r.height < 43.5) out.push({ what: `label ${(lab.textContent ?? "").trim()}`, w: Math.round(r.width), h: Math.round(r.height) });
      }
      return out;
    });
    assert.deepEqual(small, [], `${where}: tap targets are at least 44 px high`);
  };
  await openChange(page);
  await check("820x1180 picker");
  await pickRow(page, "claude-bridge", "claude-opus-5-5");
  await page.getByTestId("drawer-model-confirm").waitFor({ state: "visible", timeout: 10_000 });
  await check("820x1180 confirm");
  await context.close();
});

// ---- 13: the panel in the dark palette ---------------------------------------------------------------------------

test("model switch (13): the panel opens in the dark palette and its text differs from its background", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms13-dark", state: "idle", current: SONNET });
  const { page, problems, log } = await open();
  try {
    await h.openWorkspace(page);
    await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("palette-dark").click();
    await waitUntil("the dark palette", async () => (await page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === "dark", 15_000);
    await waitUntil('the settings status to say "Saved"', async () => (await page.getByTestId("settings-status").innerText().catch(() => "")).includes("Saved"), 15_000);
    await page.getByTestId("settings-close").click();
    await page.getByTestId("settings-panel").waitFor({ state: "detached", timeout: 10_000 });

    await openRoom(page, h, s);
    await waitUntil("the room page in dark", async () => (await page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === "dark", 10_000);
    await openDrawerOf(page, a.pane);
    await waitHeader(page, "claude-bridge · Sonnet 5.5");
    await openChange(page);
    assert.match(await panel(page).innerText(), /change model/i, "the panel opens in the dark palette");

    const seen = await panel(page).evaluate((root) => {
      const transparent = (c: string): boolean => c === "transparent" || c.endsWith(", 0)");
      const bg = (el: Element): string => {
        for (let n: Element | null = el; n !== null; n = n.parentElement) {
          const c = getComputedStyle(n).backgroundColor;
          if (!transparent(c)) return c;
        }
        return getComputedStyle(document.body).backgroundColor;
      };
      const items: [string, Element | null][] = [
        ["panel title", root.querySelector(".r-ms-head h3")],
        ["current model row", root.querySelector(".r-ms-row")],
        ["current model id", root.querySelector(".r-ms-row code")],
        ["picker row name", root.querySelector('[data-testid="model-row"] .mp-name')],
        ["picker row id", root.querySelector('[data-testid="model-row"] .mp-id')],
      ];
      return {
        palette: document.documentElement.getAttribute("data-palette"),
        checks: items.map(([what, el]) => {
          if (el === null) return { what, missing: true, color: "", bg: "" };
          const cs = getComputedStyle(el);
          return { what, missing: false, color: cs.color, bg: bg(el) };
        }),
      };
    });
    assert.equal(seen.palette, "dark", "the page is in the dark palette");
    for (const c of seen.checks) {
      assert.equal(c.missing, false, `${c.what} is present`);
      assert.match(c.color, /^rgba?\(/, `${c.what}: a computed text colour`);
      assert.match(c.bg, /^rgba?\(/, `${c.what}: a computed background colour`);
      assert.notEqual(c.color, c.bg, `${c.what}: the text colour differs from its background`);
    }
    await clean(page, problems, log);
  } finally {
    const c = await rawClient(h);
    try {
      c.send({ t: "settings.set", key: "palette", value: "auto" });
      await waitUntil("the auto palette to be stored", () => {
        try { return (JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as { palette?: string }).palette === "auto"; } catch { return false; }
      }, 15_000);
    } finally { c.close(); }
  }
});

// ---- 14: a new agent has no session file yet: only its own answer names the model, and only while the drawer is on it -----

test("model switch (14): an agent without a session file shows what it answers, keeps it over the polls and is asked again on reopen", async () => {
  const s = await newSession();
  const a = await fakeAgent({ s, label: "ms10-new", state: "idle", current: SONNET });
  rmSync(a.file); // pi writes the file with its first message
  const { page, problems, log } = await open();
  await openRoom(page, h, s);
  const gets = (): number => log.sent.filter((m) => m.t === "model.get").length;
  await paceGet();
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Set to Sonnet 5.5");
  await sleep(11_000); // two feed polls
  await waitHeader(page, "claude-bridge · Set to Sonnet 5.5", 500);
  assert.equal(gets(), 1, "one ask per drawer open");
  await page.getByTestId("room-drawer-close").click();
  await paceGet();
  await openDrawerOf(page, a.pane);
  await waitHeader(page, "claude-bridge · Set to Sonnet 5.5");
  assert.equal(gets(), 2, "an answer is not a record: reopening asks again");
  assert.deepEqual([...problems.console, ...problems.pageErrors], [], "no console or page errors");
  // without a session file the drawer asks for the last message twice; the server's one-a-second refusal of it is silent
  const odd = log.received.filter((m: any) => m.t === "error" && m.code !== "no_conversation" && !(m.code === "limit" && String(m.ref).startsWith("lastmessage:")));
  assert.deepEqual(odd, [], "no other error frames");
});
