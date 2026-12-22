// E2E for the session lifecycle, the resizable sidebar and the pane frames (plan Task 10; spec 2026-11-28-session-lifecycle-and-pane-frames).
// Real app, real chromium, REAL systemd-run units and herdr servers, throwaway names `webui-test-<run id>-e2e<alnum>` only (the app is configured with
// sessionNamePrefix "webui-test-<run id>-", so parallel runs never see each other's sessions, and runs with the stub `pi` of tests/e2e/stubs, see harness.ts and docs/e2e.md). The user's sessions are only listed.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { configRoot, noFill, openPage, openPaneMenu, pgrep, PREFIX, rawClient, sleep, startHarness, tabUrl, throwawayName, trackWs, unfoldStopped, waitTabKnown, waitUntil, type Harness, type RawClient, type Throwaway } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
const clients: RawClient[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => {
  h?.setPiMode("ready");
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (clients.length) clients.pop()!.close();
});

const DESKTOP = { width: 1400, height: 850 };
const uniq = () => throwawayName();
const GAP = 2400; // the lifecycle has a global 2 s cooldown between operations
const gap = () => sleep(GAP);
const sessionDir = (name: string) => join(configRoot, "herdr", "sessions", name);

async function open(size = DESKTOP, workspace = true) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  if (workspace) await h.openWorkspace(p.page);
  return p;
}
async function client(): Promise<RawClient> { const c = await rawClient(h); clients.push(c); return c; }

const progressOf = (c: RawClient, name: string) => c.msgs.filter((m) => m.t === "session.progress" && m.name === name) as unknown as { step: string; code?: string; path?: string }[];
const finalOf = (c: RawClient, name: string) => progressOf(c, name).find((p) => p.step === "done" || p.step === "failed");
async function finished(c: RawClient, name: string, timeout = 90_000) {
  await waitUntil(`session.progress done/failed for ${name}`, () => finalOf(c, name) !== undefined, timeout);
  return finalOf(c, name)!;
}
/** The app's audit lines of the last operations (session_new ... with code, step, cleanup): attached to failures so a flake can be diagnosed. */
const auditTail = () => h.serverLog().split("\n").filter((l) => l.includes("session_")).slice(-8).join("\n");
/** State of a session an operation hangs on (units, herdr's view, the first pane's process and screen): for failure messages only. */
function diag(name: string): string {
  const out: Record<string, unknown> = { units: unitsOf(name), session: h.sessionList()[name] };
  try {
    const pane = panesOf(name)[0]?.pane_id;
    if (pane) {
      out.process = JSON.parse(h.herdr(name, "pane", "process-info", "--pane", pane)).result.process_info.foreground_processes.map((p: { name: string }) => p.name);
      out.screen = readPane(name, pane).trimEnd().split("\n").slice(-4);
    }
  } catch (e) { out.err = String(e).slice(0, 120); }
  return JSON.stringify(out);
}
const unitsOf = (name: string) => h.testUnits().filter((u) => u.startsWith(`herdr-webui-${name}-`));
const panesOf = (name: string) => (JSON.parse(h.herdr(name, "pane", "list")) as { result: { panes: { pane_id: string; cwd: string; tab_id: string }[] } }).result.panes;
const readPane = (name: string, pane: string) => h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "40");
const row = (page: Page, name: string, state?: string) => page.locator(`[data-testid="session-row"][data-session="${name}"]${state ? `[data-state="${state}"]` : ""}`);

/** New session through the websocket (the dialog has its own tests); waits for done. */
async function createViaWs(name: string, cwd: string, c?: RawClient): Promise<RawClient> {
  await gap();
  const k = c ?? (await client());
  k.send({ t: "session.new", name, cwd });
  const r = await finished(k, name);
  assert.equal(r.step, "done", `creating ${name} failed: ${JSON.stringify(progressOf(k, name))}`);
  await waitUntil(`${name} to be running`, () => h.sessionList()[name]?.running === true, 20_000);
  return k;
}
async function stopViaWs(name: string): Promise<void> {
  await gap();
  const k = await client();
  k.send({ t: "session.stop", name, typedName: name });
  await waitUntil(`${name} to be stopped`, () => h.sessionList()[name]?.running === false, 30_000);
}

let firstName = ""; // the session the first test creates through the dialog; later tests reuse it

test("new session: dialog -> progress -> opens the tab, the stub pi marker exists, the session appears running", async () => {
  const dir = h.mkdir("new-dir");
  const name = (firstName = uniq());
  const { page, problems } = await open(DESKTOP, false);
  const log = trackWs(page); // before the first navigation: the progress is asserted from the websocket, not sampled from the DOM
  await h.openWorkspace(page);
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(dir);
  assert.match(await dlg.getByLabel("Session name").inputValue(), /^new-dir/, "the name is suggested from the directory");
  await dlg.getByLabel("Session name").fill(name);
  const startsBefore = h.piStarts().length;
  await gap();
  await dlg.getByTestId("new-session-submit").click();

  // progress: the dialog stays open and shows the steps; the sidebar shows a pending row meanwhile
  let pending = false;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && (await page.getByTestId("new-session-dialog").count()) > 0) {
    if ((await page.locator(`[data-testid="session-pending"][data-session="${name}"]`).count()) > 0) pending = true;
    await sleep(60);
  }
  assert.equal(await page.getByTestId("new-session-dialog").count(), 0, "the dialog closes on done");
  assert.ok(pending, "the sidebar showed a pending row while the session started");
  const steps = log.received.filter((m) => m.t === "session.progress" && m.name === name).map((m) => m.step as string);
  assert.deepEqual(steps.filter((x, i) => x !== steps[i - 1]), ["server", "workspace", "agent", "done"], `progress steps received: ${steps.join(",")}`);

  // the new session opens in its room [lc63 T6]; the terminals are one click away
  await waitUntil("the route of the new session", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name}/room`, 20_000);
  await row(page, name, "running").waitFor();
  await page.getByTestId("room-page").waitFor({ timeout: 20_000 });
  await page.getByTestId("nav-terminals").click();
  await page.locator(".main .cell[data-pane]").first().waitFor();
  const starts = h.piStarts();
  assert.equal(starts.length, startsBefore + 1, "the stub pi was started exactly once");
  assert.ok(starts.at(-1)!.includes(realpathSync(dir)), `the stub ran in the chosen directory: ${starts.at(-1)}`);
  assert.equal(unitsOf(name).length, 1, "one transient unit for the session");
  assert.equal(panesOf(name).length, 1);
  assert.equal(panesOf(name)[0].cwd, realpathSync(dir));
  const agents = JSON.parse(h.herdr(name, "agent", "list")) as { result: { agents: { agent: string }[] } };
  assert.deepEqual(agents.result.agents.map((a) => a.agent), ["pi"], "herdr sees the stub as agent pi");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

test("new session with an existing name is refused (exists) and nothing is deleted", async () => {
  assert.ok(firstName, "needs the session of the first test");
  const before = { units: unitsOf(firstName), dir: existsSync(sessionDir(firstName)), panes: panesOf(firstName).map((p) => p.pane_id) };
  assert.equal(before.units.length, 1);
  // the dialog pre-checks the name against the list
  const { page } = await open();
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.getByLabel("Start directory").fill(h.mkdir("exists-dir"));
  await dlg.getByLabel("Session name").fill(firstName);
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByRole("alert").filter({ hasText: /./ }).first().waitFor();
  assert.equal(await dlg.getByTestId("new-session-steps").count(), 0, "nothing was sent: the form stays");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  // the server refuses it too (a client with a stale list, a second browser): exists, for a web-started and for a terminal-started session
  const c = await client();
  for (const name of [firstName, h.session.name]) {
    await gap();
    c.send({ t: "session.new", name, cwd: h.mkdir("exists-dir2") });
    const r = await finished(c, name, 30_000);
    assert.deepEqual([r.step, r.code], ["failed", "exists"], `${name}: ${JSON.stringify(progressOf(c, name))}`);
  }
  assert.deepEqual(unitsOf(firstName), before.units, "the existing session's unit is untouched");
  assert.equal(existsSync(sessionDir(firstName)), true);
  assert.deepEqual(panesOf(firstName).map((p) => p.pane_id), before.panes);
  assert.equal(h.sessionList()[firstName]?.running, true);
  assert.equal(h.sessionList()[h.session.name]?.running, true, "the harness session is still running");
  // a name without the configured prefix is refused as forbidden, never started
  await gap();
  c.send({ t: "session.new", name: "no-prefix-e2e", cwd: h.mkdir("exists-dir2") });
  const f = await finished(c, "no-prefix-e2e", 30_000);
  assert.deepEqual([f.step, f.code], ["failed", "forbidden"]);
  assert.equal(h.sessionList()["no-prefix-e2e"], undefined);
});

test("a symlinked directory asks for confirmation and the resolved path works", async () => {
  const real = realpathSync(h.mkdir("sym-real"));
  const link = `${real}-link`;
  symlinkSync(real, link);
  const name = uniq();
  const { page } = await open();
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.getByLabel("Start directory").fill(link);
  await dlg.getByLabel("Session name").fill(name);
  await gap();
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByText("This directory resolves to").waitFor({ timeout: 30_000 });
  assert.ok((await dlg.locator("code").first().innerText()).includes(real), "the dialog shows the resolved directory");
  assert.equal(h.sessionList()[name], undefined, "nothing was started for the unconfirmed symlink");
  assert.equal(unitsOf(name).length, 0);
  await sleep(400); // past the 250 ms refusal guard, far inside the global 2 s cooldown: a validation refusal must not arm that cooldown
  await dlg.getByRole("button", { name: "Use this path" }).click();
  try {
    await waitUntil("the new session's route", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name}/room`, 60_000);
  } catch (err) {
    throw new Error(`${(err as Error).message}; dialog: ${(await dlg.innerText().catch(() => "gone")).replace(/\s+/g, " ").slice(0, 200)}\n${auditTail()}\n${diag(name)}`);
  }
  await row(page, name, "running").waitFor();
  assert.equal(panesOf(name)[0].cwd, real, "the session started in the resolved directory");
});

test("start a stopped session restores its layout and the view stays; no pi is started for it", async () => {
  const name = uniq();
  const dir = h.mkdir("restore-dir");
  await createViaWs(name, dir);
  const ws = (JSON.parse(h.herdr(name, "workspace", "list")) as { result: { workspaces: { workspace_id: string }[] } }).result.workspaces[0].workspace_id;
  const second = JSON.parse(h.herdr(name, "tab", "create", "--workspace", ws, "--cwd", dir, "--label", "second")) as { result: { tab: { tab_id: string }; root_pane: { pane_id: string } } };
  h.herdr(name, "pane", "run", second.result.root_pane.pane_id, "echo LAYOUT-KEPT");
  await waitUntil("the marker in the second tab", () => /LAYOUT-KEPT/.test(readPane(name, second.result.root_pane.pane_id)));
  const tabsBefore = (JSON.parse(h.herdr(name, "tab", "list")) as { result: { tabs: { tab_id: string; label: string }[] } }).result.tabs.map((t) => `${t.tab_id}:${t.label}`).sort();
  assert.equal(tabsBefore.length, 2);
  const startsBefore = h.piStarts().length;

  await waitTabKnown(h, name, second.result.tab.tab_id); // an unknown tab route is redirected once to the focused tab
  const { page } = await open(DESKTOP, false);
  const hash = `#/s/${encodeURIComponent(name)}/t/${encodeURIComponent(second.result.tab.tab_id)}`;
  await page.goto(`${h.url}/${hash}`);
  await row(page, name, "running").waitFor();
  await page.locator(".main .cell[data-pane]").first().waitFor();
  // stop through the UI (typed name), then Start from the row menu
  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-stop").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Stop session" }).click();
  await row(page, name, "stopped").waitFor({ timeout: 30_000 });
  await waitUntil("the unit to be gone", () => unitsOf(name).length === 0, 20_000);

  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  assert.equal(await page.getByTestId("session-stop").count(), 0);
  await page.getByTestId("session-start").click();
  await row(page, name, "running").waitFor({ timeout: 60_000 });
  assert.equal(await page.evaluate(() => location.hash), hash, "Start keeps the view where it was");
  await page.locator(`.main .cell[data-pane="${second.result.root_pane.pane_id}"]`).waitFor({ timeout: 30_000 });
  const tabsAfter = (JSON.parse(h.herdr(name, "tab", "list")) as { result: { tabs: { tab_id: string; label: string }[] } }).result.tabs.map((t) => `${t.tab_id}:${t.label}`).sort();
  assert.deepEqual(tabsAfter, tabsBefore, "the saved layout (tabs and ids) is restored");
  assert.equal(h.piStarts().length, startsBefore, "no pi is started for a restored session");
  assert.equal(unitsOf(name).length, 1, "the restored session runs in a new unit");
});

test("delete: only for stopped non-default sessions, the typed name is required, the saved layout is gone afterwards", async () => {
  const name = uniq();
  await createViaWs(name, h.mkdir("delete-dir"));
  const { page } = await open();
  // running: the menu offers Stop, never Delete
  await row(page, name, "running").waitFor();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-stop").waitFor();
  assert.equal(await page.getByTestId("session-delete").count(), 0, "a running session cannot be deleted from the menu");
  await page.locator(".row-menu-body button:focus").waitFor(); // the menu's effects (focus the first item, listen for Escape) have run
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("button", { name: `Menu of ${name}` }).getAttribute("aria-expanded"), "false", "Escape closes the row menu");
  // and the server refuses it as well (wrong and right typed name)
  const c = await client();
  for (const typedName of ["not-it", name]) {
    await gap();
    c.send({ t: "session.delete", name, typedName });
    await waitUntil("a refusal", () => progressOf(c, name).filter((p) => p.step === "failed").length >= (typedName === name ? 2 : 1), 20_000);
  }
  assert.equal(h.sessionList()[name]?.running, true, "the running session survived");
  assert.equal(existsSync(sessionDir(name)), true);

  await stopViaWs(name);
  await unfoldStopped(page); // [lc76-2b] not the session on screen
  await row(page, name, "stopped").waitFor({ timeout: 30_000 });
  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-delete").click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Delete session" });
  await dialog.waitFor();
  assert.equal(await confirm.isDisabled(), true, "disabled before the name is typed");
  await dialog.getByLabel("Session name").fill("not-the-name");
  assert.equal(await confirm.isDisabled(), true, "disabled for a wrong name");
  assert.ok(existsSync(sessionDir(name)));
  await dialog.getByLabel("Session name").fill(name);
  assert.equal(await confirm.isDisabled(), false);
  await confirm.click();
  await row(page, name).waitFor({ state: "detached", timeout: 30_000 });
  await waitUntil("herdr to forget the session", () => h.sessionList()[name] === undefined, 20_000);
  assert.equal(existsSync(sessionDir(name)), false, "the saved layout is removed");
  assert.equal(unitsOf(name).length, 0);
});

test("default has no Delete (and a running session's menu has none either)", async () => {
  const { page } = await open();
  const def = Object.entries(h.sessionList()).find(([, s]) => s.default);
  assert.ok(def, "herdr lists a default session");
  await unfoldStopped(page); // [lc76-2b] the never-started default session is a stopped one
  await row(page, def[0]).waitFor();
  await page.getByRole("button", { name: `Menu of ${def[0]}` }).click(); // read only: nothing in the menu is clicked
  await page.locator(".row-menu-body button:focus").waitFor();
  assert.equal(await page.getByTestId("session-delete").count(), 0, "the default session cannot be deleted");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("button", { name: `Menu of ${def[0]}` }).getAttribute("aria-expanded"), "false");
  // the flag reaches the client: the user's other sessions are plain non-default ones
  assert.equal(Object.values(h.sessionList()).filter((s) => s.default).length, 1);
});

test("two browsers creating the same name: one succeeds, the other fails and the winner's session is untouched", async () => {
  const name = uniq();
  const dir = h.mkdir("race-dir");
  await gap();
  const a = await client();
  const b = await client();
  a.send({ t: "session.new", name, cwd: dir });
  b.send({ t: "session.new", name, cwd: dir });
  const [ra, rb] = await Promise.all([finished(a, name), finished(b, name)]);
  const results = [ra, rb].map((r) => `${r.step}${r.code ? `:${r.code}` : ""}`).sort();
  assert.equal(results.filter((r) => r === "done").length, 1, `exactly one winner: ${results.join(", ")}\n${auditTail()}`);
  const loser = [ra, rb].find((r) => r.step === "failed")!;
  assert.ok(loser.code === "busy" || loser.code === "exists", `the loser is refused with busy or exists, not ${loser.code}`);
  await waitUntil("the winner to run", () => h.sessionList()[name]?.running === true, 20_000);
  await sleep(3000); // a wrong cleanup of the loser would stop the winner's unit now
  assert.equal(unitsOf(name).length, 1, "exactly one unit, the winner's");
  assert.equal(h.sessionList()[name]?.running, true);
  assert.equal(existsSync(sessionDir(name)), true);
  assert.equal(panesOf(name).length, 1);
  assert.deepEqual((JSON.parse(h.herdr(name, "agent", "list")) as { result: { agents: { agent: string }[] } }).result.agents.map((x) => x.agent), ["pi"]);
});

test("a stuck pi ends in failed timeout with cleanup of the new session; stop of another session still works and a second create is busy meanwhile", async () => {
  const other = await h.newSession(); // a session to stop while the create is stuck
  const name = uniq();
  const dir = h.mkdir("stuck-dir");
  h.setPiMode("stuck"); // the stub's foreground process is not named pi: herdr never sees the agent ready
  await gap();
  const a = await client();
  const b = await client();
  a.send({ t: "session.new", name, cwd: dir });
  await waitUntil("the agent step", () => progressOf(a, name).some((p) => p.step === "agent"), 60_000);
  await waitUntil("the stub to have started", () => h.piStarts().length > 0 && h.piStarts().some((l) => l.includes(realpathSync(dir))), 30_000);

  // a second create while the first one is stuck: refused at once with busy, nothing started
  const other2 = uniq();
  b.send({ t: "session.new", name: other2, cwd: dir });
  const refused = await finished(b, other2, 10_000);
  assert.deepEqual([refused.step, refused.code], ["failed", "busy"]);
  assert.equal(h.sessionList()[other2], undefined);
  // stop of another session bypasses the mutex
  assert.equal(other.running(), true);
  b.send({ t: "session.stop", name: other.name, typedName: other.name });
  await waitUntil("the other session to stop while the create is stuck", () => !other.running(), 30_000);
  assert.equal(finalOf(a, name), undefined, "the stuck create is still running");

  // 75 s agent timeout -> failed: timeout, and the new session is cleaned up (unit stopped, session deleted)
  const r = await finished(a, name, 120_000);
  assert.deepEqual([r.step, r.code], ["failed", "timeout"], JSON.stringify(progressOf(a, name)));
  await waitUntil("the new session to be removed", () => h.sessionList()[name] === undefined, 30_000);
  assert.equal(unitsOf(name).length, 0, "no unit left");
  assert.equal(existsSync(sessionDir(name)), false, "no session directory left");
  // the mutex is free again and the other, unrelated sessions are untouched
  assert.equal(h.sessionList()[h.session.name]?.running, true);
  h.setPiMode("ready");
  await createViaWs(uniq(), dir);
});

// ---- the sidebar ----------------------------------------------------------------------------------------------------------------------------
const sidebarW = async (page: Page) => Math.round((await page.getByTestId("sidebar").boundingBox())!.width);
const stored = (page: Page) => page.evaluate(() => localStorage.getItem("hw.sidebar"));

test("sidebar: drag, arrows, Home/End, double-click reset, persistence and garbage in localStorage", async () => {
  const { page, problems } = await open();
  const handle = page.getByTestId("sidebar-handle");
  await handle.waitFor();
  const dflt = await sidebarW(page);
  assert.ok(dflt >= 180 && dflt <= 520, `default width ${dflt}`);
  assert.equal(await stored(page), null, "nothing stored before the user resizes");
  assert.deepEqual([await handle.getAttribute("role"), await handle.getAttribute("aria-orientation"), await handle.getAttribute("tabindex")], ["separator", "vertical", "0"]);

  // pointer drag
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + 200, { steps: 6 });
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + 200, { steps: 6 });
  await page.mouse.up();
  const dragged = await sidebarW(page);
  assert.ok(Math.abs(dragged - (dflt + 120)) <= 3, `dragged width ${dragged}, expected about ${dflt + 120}`);
  assert.equal(await stored(page), String(dragged), "the dragged width is stored as one number");
  assert.equal(Number(await handle.getAttribute("aria-valuenow")), dragged);
  assert.deepEqual([await handle.getAttribute("aria-valuemin"), await handle.getAttribute("aria-valuemax")], ["180", "520"]);
  // persists across a reload
  await page.reload();
  await page.getByTestId("sidebar-handle").waitFor();
  assert.equal(await sidebarW(page), dragged, "the width survives a reload");

  // keyboard
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await sidebarW(page), dragged + 16, "ArrowRight steps 16px");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await sidebarW(page), dragged - 16, "ArrowLeft steps 16px");
  await page.keyboard.press("Home");
  assert.equal(await sidebarW(page), 180, "Home = minimum");
  assert.equal(await stored(page), "180");
  await page.keyboard.press("End");
  assert.equal(await sidebarW(page), 520, "End = maximum (min(520, half the window))");
  assert.equal(Number(await handle.getAttribute("aria-valuenow")), 520);

  // double-click resets to the default and forgets the stored number
  await handle.dblclick();
  assert.equal(await sidebarW(page), dflt, "double-click restores the default");
  assert.equal(await stored(page), null);

  // garbage falls back to the default; an out-of-range number is clamped; no other key is written
  for (const garbage of ["abc", "NaN", "", "   ", "Infinity", "{\"w\":1}"]) {
    await page.evaluate((g) => localStorage.setItem("hw.sidebar", g), garbage);
    await page.reload();
    await page.getByTestId("sidebar-handle").waitFor();
    assert.equal(await sidebarW(page), dflt, `garbage ${JSON.stringify(garbage)} must give the default width`);
  }
  await page.evaluate(() => localStorage.setItem("hw.sidebar", "99999"));
  await page.reload();
  await page.getByTestId("sidebar-handle").waitFor();
  assert.equal(await sidebarW(page), 520, "a huge stored value is clamped");
  await page.evaluate(() => localStorage.setItem("hw.sidebar", "-40"));
  await page.reload();
  await page.getByTestId("sidebar-handle").waitFor();
  assert.equal(await sidebarW(page), 180, "a tiny stored value is clamped");
  await page.setViewportSize({ width: 700 + 100, height: 850 }); // 50vw = 400: the bound follows the window
  await page.evaluate(() => localStorage.setItem("hw.sidebar", "520"));
  await page.reload();
  await page.getByTestId("sidebar-handle").waitFor();
  assert.ok((await sidebarW(page)) <= 400, "the sidebar never exceeds half the window");
  await page.evaluate(() => localStorage.removeItem("hw.sidebar"));
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => !["hw.sidebar", "hw.uitext", "hw.termtext"].includes(k))), [], "no other localStorage key");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- the frames --------------------------------------------------------------------------------------------------------------------------------
const FULL_LINE = "head -c 249 /dev/zero | tr '\\0' x; echo E"; // exactly 250 characters, the last is E
const rectOf = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; });

/** Where the E of the 250-character line is (document coordinates) and the rect of the frame's scroller that has to show it. */
async function lineEnd(pane: Locator) {
  return pane.evaluate((el) => {
    const rows = el.querySelector(".xterm-rows") as HTMLElement;
    const row = Array.from(rows.children).find((r) => /x{200,}E/.test(r.textContent ?? "")) as HTMLElement | undefined;
    if (!row) return { found: false as const };
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    const full = nodes.map((n) => n.data).join("");
    const at = full.search(/x{200,}E/) + full.slice(full.search(/x{200,}E/)).indexOf("E");
    let off = 0;
    for (const n of nodes) {
      if (at < off + n.data.length) {
        const range = document.createRange();
        range.setStart(n, at - off);
        range.setEnd(n, at - off + 1);
        const r = range.getBoundingClientRect();
        const scroller = (el.querySelector(".term-scroll") as HTMLElement).getBoundingClientRect();
        const cell = el.closest(".cell")?.getBoundingClientRect() ?? el.getBoundingClientRect();
        return { found: true as const, eRight: r.right, eLeft: r.left, scrollerRight: scroller.right, scrollerLeft: scroller.left, cellRight: cell.right, scrollable: (el.querySelector(".term-scroll") as HTMLElement).scrollWidth > (el.querySelector(".term-scroll") as HTMLElement).clientWidth + 1 };
      }
      off += n.data.length;
    }
    return { found: false as const };
  });
}

async function wideSession(): Promise<{ t: Throwaway; zoomPane: string; zoomTab: string }> {
  const t = await h.newSession();
  const f = await t.splitFixture();
  for (const p of [t.pane, f.panes[0]]) {
    await t.widen(p, 250);
    t.run(`clear; stty size; ${FULL_LINE}`, p);
  }
  await waitUntil("the 250-char line in both panes", () => /x{249}E/.test(t.read(t.pane)) && /x{249}E/.test(t.read(f.panes[0])), 20_000);
  await waitTabKnown(h, t.name, f.tab);
  return { t, zoomPane: f.panes[0], zoomTab: f.tab };
}

test("a full-width line (250 columns) is visible in single and zoom, or reachable by scrolling, never silently clipped", async () => {
  const { t, zoomPane, zoomTab } = await wideSession();
  for (const size of [{ width: 1920, height: 1080 }, DESKTOP]) {
    for (const view of [{ name: "single", url: tabUrl(h, t, t.tab), pane: t.pane }, { name: "zoom", url: tabUrl(h, t, zoomTab, zoomPane), pane: zoomPane }]) {
      const { page } = await open(size, false);
      await page.goto(noFill(view.url)); // fill mode OFF: the real pane keeps its 250 columns (fill would resize it to the stage)
      const pane = page.locator(`.main [data-pane="${view.pane}"]`).first();
      await pane.locator(".xterm-rows").waitFor();
      await waitUntil(`the line in the ${view.name} view`, async () => (await lineEnd(pane)).found, 20_000);
      await sleep(1500); // fit and hysteresis settle
      let e = await lineEnd(pane);
      assert.ok(e.found);
      const label = `${view.name} @${size.width}`;
      const visible = () => e.found && e.eRight <= e.scrollerRight + 1 && e.eLeft >= e.scrollerLeft - 1;
      if (!visible()) {
        assert.ok(e.found && e.scrollable, `${label}: the end of the line is outside the frame and the frame cannot scroll (clipped silently)`);
        await pane.locator(".term-scroll").evaluate((el) => { el.scrollLeft = el.scrollWidth; });
        e = await lineEnd(pane);
        assert.ok(visible(), `${label}: after scrolling to the end the E is still not inside the frame`);
      }
      assert.ok(e.found && e.eRight <= e.cellRight + 1, `${label}: the E lies outside its cell`);
    }
  }
});

test("the window grows -> the text grows (the font follows the stage, not the terminal)", async () => {
  const t = await h.newSession();
  const { page } = await open({ width: 900, height: 650 }, false);
  await page.goto(noFill(tabUrl(h, t, t.tab))); // fill mode OFF: with fill the font is fixed (14 px) and does not follow the stage
  const pane = page.locator(`.main [data-pane="${t.pane}"]`).first();
  await pane.locator(".xterm-rows").waitFor();
  await waitUntil("a prompt", async () => /\$/.test(await pane.locator(".xterm-rows").innerText().catch(() => "")), 15_000);
  const font = () => pane.locator(".xterm-rows").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  await sleep(1200);
  const small = await font();
  await page.setViewportSize({ width: 1800, height: 1100 });
  await waitUntil("a bigger font after the window grew", async () => (await font()) > small, 10_000);
  const big = await font();
  assert.ok(big > small + 1, `font ${small}px at 900x650 and ${big}px at 1800x1100`);
  await page.setViewportSize({ width: 900, height: 650 });
  await waitUntil("the font shrinks back with the window", async () => (await font()) <= small + 0.5, 10_000);
  // a frame (title bar) is always inside the window
  let frame = await rectOf(pane.locator(".term-frame"));
  const inside = () => frame.x >= 0 && frame.y >= 0 && frame.right <= 900 && frame.bottom <= 650;
  for (let i = 0; i < 40 && !inside(); i++) { await sleep(250); frame = await rectOf(pane.locator(".term-frame")); } // the frame follows the font one frame later
  assert.ok(inside(), `the frame ${JSON.stringify(frame)} is inside the 900x650 window`);
});

test("grid 2x2 at 1400 with a 250-column pane: its buttons stay inside its cell, control shows on the frame with a visible pill", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  const wide = f.panes[0];
  await t.widen(wide, 250);
  t.run(`clear; ${FULL_LINE}`, wide);
  await waitUntil("the line on the real pane", () => /x{249}E/.test(t.read(wide)), 20_000);
  await waitTabKnown(h, t.name, f.tab);
  const { page } = await open(DESKTOP, false);
  await page.goto(noFill(tabUrl(h, t, f.tab))); // fill mode OFF: this test is about the manual control in a cell
  const cell = page.locator(`.main .cell[data-pane="${wide}"]`);
  await cell.waitFor();
  await cell.locator(".xterm-rows").waitFor();
  await waitUntil("the line in the cell", async () => (await lineEnd(cell)).found, 20_000);
  await sleep(1500);
  const inside = async (what: string, l: Locator) => {
    const [c, r] = [await rectOf(cell), await rectOf(l)];
    assert.ok(r.w > 0 && r.h > 0, `${what} has no size`);
    assert.ok(r.x >= c.x - 1 && r.right <= c.right + 1 && r.y >= c.y - 1 && r.bottom <= c.bottom + 1, `${what} ${JSON.stringify(r)} lies outside its cell ${JSON.stringify(c)}`);
  };
  await openPaneMenu(cell); // Zoom lives in the "⋯" pane menu [lc46]
  await inside("Zoom", cell.getByTestId("pane-zoom"));
  await inside("Take control", cell.getByTestId("take-control"));
  await inside("title bar", cell.locator(".cell-head"));
  await cell.getByTestId("take-control").click();
  await cell.locator('.term-frame[data-mode="control"]').waitFor();
  await inside("Release", cell.getByTestId("release"));
  await openPaneMenu(cell);
  await inside("Zoom while controlled", cell.getByTestId("pane-zoom"));
  const pill = cell.locator(".pill-control");
  await pill.waitFor({ state: "visible" });
  assert.equal((await pill.innerText()).trim(), "Controlling");
  await inside("the Controlling pill", pill);
  // the other cells are not under control
  assert.equal(await page.locator('.main .term-frame[data-mode="control"]').count(), 1);
  await cell.getByTestId("release").click();
  await cell.locator('.term-frame[data-mode="observe"]').waitFor();
});

test("phone width: the sidebar has no resize handle", async () => {
  const { page } = await open({ width: 390, height: 800 }, false);
  await page.goto(`${h.url}/#/`);
  await page.getByTestId("drawer-toggle").waitFor();
  assert.equal(await page.getByTestId("sidebar-handle").count(), 0, "phones keep the fixed drawer");
});

test("nothing of this run is left after the suite: no unit, no session, no process, no temp dir", async () => {
  await h.stop(); // the same sweep the exit handlers run
  assert.deepEqual(h.testUnits(), [], "units left behind");
  assert.deepEqual(Object.keys(h.sessionList()).filter((n) => n.startsWith(PREFIX)), [], "throwaway sessions left behind");
  assert.deepEqual(pgrep(`--session ${PREFIX}`), [], "herdr processes of this run left behind");
  assert.equal(existsSync(h.home), false, "the temp dir is removed");
});
