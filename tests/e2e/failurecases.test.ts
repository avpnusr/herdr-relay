// [lc130-e4 P2-2] Browser cases for the failure paths that had only unit tests:
// 1. a provider that answers without calling the tool: the tool test says "No tool call" and never marks a pass;
// 2. assistant replies without a price: today's total is "Price unknown" and the replies are counted, never $0.00;
// 3. a team in a container with a chosen default model is refused in the dialog before anything is sent.
// Fake pi (systemd-run stub) and synthetic values only; temp HOME, real app and browser, throwaway harness; no network.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import {
  chooseTeam, openPage, PREFIX, rawClient, sleep, startHarness, tickRole, trackWs, waitUntil,
  type Harness, type RawClient, type WsLog,
} from "./harness.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

const DESKTOP = { width: 1280, height: 900 };
const THROWAWAY = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`);

let h: Harness;
let stub: TeamStub;
let ctl: RawClient;
let context: BrowserContext;
let problems: { console: string[]; pageErrors: string[]; csp: string[] };

/** The fake pi behind systemd-run: model probe, auth status, reply/tool test. Everything else goes to the real systemd-run. */
const fakeSystemdRun = (): string => `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (args.some((a) => a.endsWith("modelprobe-ext.ts"))) {
  const models = {
    default: { p: "anthropic", id: "claude-sonnet-4-5" },
    providers: [{ p: "anthropic", name: "Anthropic", n: 1 }],
    models: [{ p: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", ctx: 200000 }],
  };
  process.stdout.write("HERDR-MODELS " + JSON.stringify(models) + "\\n");
  process.exit(0);
}
if (args.includes("auth") && args.includes("check")) {
  const i = args.indexOf("--provider");
  const p = i >= 0 ? args[i + 1] : "";
  if (p === "anthropic") out({ status: "ready", provider: "anthropic", authType: "oauth" });
  else out({ status: "not_ready", reason: "credentials_not_configured" });
  process.exit(0);
}
if (args.includes("--mode") && args.includes("json")) {
  const pi = args.indexOf("--provider"), mi = args.indexOf("--model");
  const p = pi >= 0 ? args[pi + 1] : "", m = mi >= 0 ? args[mi + 1] : "";
  if (args.includes("--tools")) {
    // answers normally, but never calls relay_check
    out({ type: "message_end", message: { role: "assistant", provider: p, model: m, stopReason: "stop", content: [{ type: "text", text: "I cannot call tools." }] } });
  } else {
    out({ type: "message_end", message: { role: "assistant", provider: p, model: m, stopReason: "stop", content: [{ type: "text", text: "OK" }] } });
  }
  out({ type: "agent_end", willRetry: false });
  process.exit(0);
}
const r = spawnSync("/usr/bin/systemd-run", args, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`;

before(async () => {
  stub = makeTeamStub();
  h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
  stub.installPersonas(h.home);
  const fake = join(dirname(h.home), "probe-bin", "systemd-run");
  writeFileSync(fake, fakeSystemdRun(), { mode: 0o700 });
  ctl = await rawClient(h);
});

after(async () => {
  await context?.close().catch(() => {});
  ctl?.close();
  await h?.stop();
  stub?.cleanup();
});

const flat = async (loc: Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();
const stored = (): Record<string, unknown> => {
  try { return JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as Record<string, unknown>; } catch { return {}; }
};
async function putModelDefault(value: unknown): Promise<void> {
  await sleep(800); // the settings put limiter: 2 per second per login
  ctl.send({ t: "settings.put", key: "modelDefault", value });
  await waitUntil("modelDefault is stored", () => JSON.stringify(stored().modelDefault) === JSON.stringify(value), 10_000);
}

async function openProviderPage(): Promise<{ page: Page; context: BrowserContext; problems: { console: string[]; pageErrors: string[]; csp: string[] } }> {
  const opened = await openPage(h, true, DESKTOP);
  opened.page.setDefaultTimeout(30_000);
  await opened.page.goto(`${h.url}/#/`);
  await opened.page.getByTestId("settings-open").first().click();
  await opened.page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await opened.page.getByTestId("settings-tab-models").click();
  return opened;
}

test("failure (tools): a model that answers without calling the tool says No tool call and saves no reply mark", async () => {
  const opened = await openProviderPage();
  context = opened.context;
  problems = opened.problems;
  try {
    const row = opened.page.getByTestId("provider-row-anthropic");
    await row.waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("Anthropic has its login and model", async () => {
      const t = await flat(row);
      return /Login saved \(subscription\)/.test(t) && /1 model listed/.test(t);
    }, 30_000);
    assert.match(await flat(row), /Reply test Not verified/);

    await row.getByRole("button", { name: "Tool test: Anthropic", exact: true }).click();
    const group = row.getByRole("group", { name: "Test Anthropic", exact: true });
    await group.waitFor({ state: "visible" });
    assert.match(await flat(group), /Asks anthropic\/claude-sonnet-4-5 to call one harmless test tool in an empty folder\./);
    await group.getByRole("button", { name: "Yes, send it" }).click();
    await waitUntil("the tool test reports No tool call", async () => (await flat(row)).includes("No tool call: choose a model with tool support"), 30_000);
    const text = await flat(row);
    assert.match(text, /Tool test No tool call: choose a model with tool support/);
    assert.match(text, /Reply test Not verified/);

    const marksFile = join(h.configDir, "provider-marks.json");
    assert.ok(existsSync(marksFile), "a marks file was written");
    const marks = JSON.parse(readFileSync(marksFile, "utf8")) as { marks?: { anthropic?: { tools?: { word?: string }; reply?: { word?: string } } } };
    assert.equal(marks.marks?.anthropic?.tools?.word, "no_tools", "the failed tool test is saved with its fixed word");
    assert.equal(marks.marks?.anthropic?.reply, undefined, "no reply pass is invented for a tool test");
    assert.deepEqual(opened.problems.pageErrors, [], "no page errors");
  } finally {
    await context.close().catch(() => {});
  }
});

test("failure (usage): replies without a price read Price unknown and are counted, never $0.00", async () => {
  const at = new Date().toISOString();
  const dir = join(h.home, ".pi", "agent", "sessions", "lc130-unpriced");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "today.jsonl"), [
    JSON.stringify({ type: "session", version: 3, id: "lc130-unpriced", timestamp: at, cwd: "/tmp/lc130-unpriced" }),
    JSON.stringify({ type: "custom", customType: "herdr-session", timestamp: at, data: { name: h.session.name } }),
    JSON.stringify({ type: "message", timestamp: at, message: { role: "assistant", stopReason: "stop" } }),
    JSON.stringify({ type: "message", timestamp: at, message: { role: "assistant", stopReason: "stop", usage: {} } }),
  ].join("\n") + "\n", { mode: 0o600 });

  await sleep(6000); // the today scanner caches for 5 s: an earlier page (Home) may have scanned before this file was planted
  const opened = await openPage(h, true, DESKTOP);
  context = opened.context;
  problems = opened.problems;
  try {
    await opened.page.goto(`${h.url}/#/usage`);
    await opened.page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 20_000 });
    const day = opened.page.getByTestId("today-usage");
    await waitUntil("today's block says Price unknown", async () => {
      const t = await flat(day);
      return t.includes("Price unknown") && t.includes("2 replies: price unknown, not in the total");
    }, 20_000);
    const text = await flat(day);
    assert.equal(await opened.page.getByTestId("usage-page").locator(".today-total").innerText(), "Price unknown");
    assert.match(text, /2 replies: price unknown, not in the total/);
    assert.equal(text.includes("$0.00"), false, "unpriced replies never read as zero dollars");
    assert.equal(await opened.page.getByTestId("today-status").innerText(), "", "the block is loaded, not empty or loading");

    const todayStat = opened.page.getByTestId("usage-stat-today");
    await waitUntil("the summary says Estimated today is price unknown", async () => (await flat(todayStat)).includes("Price unknown"), 15_000);
    const summary = await flat(todayStat);
    assert.match(summary, /Estimated today Price unknown Since midnight · 2 replies: price unknown/);
    assert.equal(summary.includes("$0.00"), false, "the summary never shows zero dollars for unpriced replies");
    await waitUntil("the month summary also says price unknown", async () => (await flat(opened.page.getByTestId("usage-stat-month"))).includes("Price unknown"), 15_000);
    assert.equal((await flat(opened.page.getByTestId("usage-stat-month"))).includes("$0.00"), false, "the month summary never shows zero dollars for unpriced replies");
    assert.deepEqual(opened.problems.pageErrors, [], "no page errors");
  } finally {
    await context.close().catch(() => {});
  }
});

test("failure (container/model): a team in a container with a chosen default is refused in the dialog; unset lets it proceed", async () => {
  await putModelDefault({ mode: "pi" });
  const opened = await openPage(h, true, DESKTOP);
  context = opened.context;
  problems = opened.problems;
  const log: WsLog = trackWs(opened.page); // before the page loads
  try {
    // The harness app has no container config: rewrite the containers answer to the passing state so the dialog offers the box.
    await opened.page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        try {
          const o = JSON.parse(String(m)) as { t?: string; session?: string };
          if (o.t === "term.open" && !THROWAWAY.test(String(o.session))) return; // the guard rule (this route replaces the context route)
        } catch { /* not JSON: forward */ }
        server.send(m);
      });
      server.onMessage((m) => {
        try {
          const o = JSON.parse(String(m)) as { t?: string };
          if (o.t === "containers") { ws.send(JSON.stringify({ ...o, status: { enabled: true, ok: true, containerSessions: [] } })); return; }
        } catch { /* forward */ }
        ws.send(m);
      });
      ws.onClose((code, reason) => { void server.close({ code, reason }); });
      server.onClose((code, reason) => { void ws.close({ code, reason }); });
    });
    await h.openWorkspace(opened.page);
    await opened.page.getByTestId("session-new").click();
    const dlg = opened.page.getByTestId("new-session-dialog");
    await dlg.waitFor();
    await dlg.getByLabel("Start directory").fill(h.mkdir("proj-container"));
    await dlg.getByLabel("Session name").fill(`${PREFIX}ctr`);
    await chooseTeam(dlg, "team-mode-team");
    await dlg.getByTestId("team-picker").waitFor();
    await tickRole(dlg, "backend");
    await dlg.getByTestId("new-container").waitFor({ state: "visible", timeout: 30_000 });
    await dlg.getByTestId("new-container").check();
    assert.equal(await flat(dlg.getByTestId("team-container-models-hint")), "Models can't be chosen for containers yet.");
    const refused = dlg.getByTestId("team-container-refused");
    await refused.waitFor({ state: "visible" });
    assert.equal(await flat(refused), 'A team in a container cannot use your default model yet. Run it on this machine, or choose "Keep the current model mix" in Settings, Providers & models.');

    await dlg.getByTestId("new-session-submit").click();
    await sleep(300);
    assert.equal(await dlg.getByTestId("team-confirm").count(), 0, "the refused team does not reach the confirm screen");
    assert.equal(log.sent.some((m) => m.t === "session.new"), false, "nothing was sent for the refused team");

    // "Keep the current model mix" (unset) lifts the refusal: the same form reaches the confirm screen (and is not started).
    await putModelDefault({ mode: "unset" });
    await waitUntil("the refusal disappears", async () => (await dlg.getByTestId("team-container-refused").count()) === 0, 10_000);
    await dlg.getByTestId("new-session-submit").click();
    await dlg.getByTestId("team-confirm").waitFor({ state: "visible" });
    assert.equal(log.sent.some((m) => m.t === "session.new"), false, "the confirm screen sent nothing yet");
    await dlg.getByTestId("team-confirm-back").click();
    assert.deepEqual(opened.problems.pageErrors, [], "no page errors");
  } finally {
    await context.close().catch(() => {});
  }
});
