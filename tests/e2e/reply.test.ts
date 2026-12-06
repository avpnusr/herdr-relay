// E2E for the reply box (spike docs/spike-reply-trace.md).
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*). `agent.prompt` TYPES into a pane, so every prompt here goes to a
// fixture pane of that throwaway session and nowhere else (the raw clients name `h.session.name` explicitly).
//
// The fixture (spike D1): herdr only accepts a prompt when the agent is the pane's FOREGROUND PROCESS BY NAME. So an agent pane runs a process
// literally named `pi` (a symlink `pi` -> cat, started with its full path as `<dir>/pi -v`, so the received bytes are visible) and is marked with
// `herdr pane report-agent <pane> --source e2e-reply --agent pi --state idle|working|blocked`. A plain `cat -v` pane would be refused
// (`agent_not_ready`). The plain shell pane of the throwaway (its first pane) is the "no Reply button" case. Panes open with ?fill=off.
//
// Budget: prompts share ONE login (the harness's cached cookie) and the server allows 1 per 1.5 s and 6 per minute per login, refusals included.
// `pace()` spaces every prompt this file sends; test f is the one that deliberately breaks the spacing.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Page } from "playwright-core";
import { PROMPT_PASTE } from "../../src/shared/prompt.ts";
import {
  openPage, openPane, rawClient, screenText, sleep, startHarness, tabUrl, trackWs, waitMode, waitScreen, waitTabKnown, waitUntil,
  type Harness, type RawClient, type Throwaway, type WsLog,
} from "./harness.ts";

let h: Harness;
let PI = ""; // <dir>/pi, a symlink to cat
before(async () => {
  h = await startHarness();
  const dir = h.mkdir("reply-bin");
  PI = join(dir, "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

// ---- pacing -------------------------------------------------------------------------------------------------------------------

const stamps: number[] = [];
/** Waits until one more prompt fits the per-login limits (1.5 s apart, 6 per minute), then books it. */
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 62_000) stamps.shift();
    if (stamps.length < 6 && now - (stamps.at(-1) ?? 0) >= 1800) break;
    await sleep(250);
  }
  stamps.push(Date.now());
}

// ---- fixtures ---------------------------------------------------------------------------------------------------------------

type State = "idle" | "working" | "blocked";
const mark = (t: Throwaway, pane: string, state: State): string =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-reply", "--agent", "pi", "--state", state);

/** herdr's own test (spike D1): is a process named `pi` in the pane's foreground? Read from /proc, not from the app. */
function foregroundIsPi(t: Throwaway, pane: string): boolean {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
  } catch { return false; }
}

interface Fx { pane: string; tab: string }
/** A new tab with one pane running `<dir>/pi -v`, marked with `state`; the hub knows the tab and the agent status when this returns. */
async function agentPane(label: string, state: State): Promise<Fx> {
  const t = h.session;
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.run(`${PI} -v`, fx.pane);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  mark(t, fx.pane, state);
  await waitTabKnown(h, t.name, fx.tab);
  await treeOf(fx.pane, state);
  return fx;
}

interface PaneInfo { instance: string; gen: string; status: string }
/** What the app's hub says about a pane (a raw client follows the same tree), waiting for `status` when given. */
async function treeOf(pane: string, status?: string): Promise<PaneInfo> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: h.session.name });
    let info: PaneInfo | undefined;
    await waitUntil(`the tree to show ${pane}${status ? ` as ${status}` : ""}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string; panes?: Record<string, { status?: string; gen?: string }> } } | undefined;
      const p = m?.tree?.panes?.[pane];
      if (!m?.tree?.instance || !p || p.status === undefined || p.gen === undefined || (status !== undefined && p.status !== status)) return false;
      info = { instance: m.tree.instance, gen: p.gen, status: p.status };
      return true;
    }, 20_000);
    return info!;
  } finally { c.close(); }
}

/** A raw client's view of a plain shell pane (no status, no gen). */
async function shellInfo(pane: string): Promise<{ instance: string }> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: h.session.name });
    let instance = "";
    await waitUntil("the tree", () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string; panes?: Record<string, { status?: string }> } } | undefined;
      if (!m?.tree?.instance || !m.tree.panes?.[pane]) return false;
      instance = m.tree.instance;
      return true;
    }, 20_000);
    return { instance };
  } finally { c.close(); }
}

const ref = (pane: string): string => `prompt:${h.session.name}/${pane}`;
const rawPrompt = (c: RawClient, pane: string, i: { instance: string; gen: string }, text: string): void =>
  c.send({ t: "pane.prompt", session: h.session.name, pane, instance: i.instance, gen: i.gen, text });
const errorFor = (c: RawClient, pane: string): Record<string, unknown> | undefined => c.msgs.find((m) => m.t === "error" && m.ref === ref(pane));

async function open(size = { width: 1100, height: 800 }) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  return { ...p, log, consoleText };
}

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const replyBtn = (page: Page) => page.locator('[data-testid="pane-reply"]').first();
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const textarea = (page: Page) => page.getByTestId("reply-text");
const sendBtn = (page: Page) => page.getByTestId("reply-send");
const noInput = (log: WsLog) => assert.deepEqual([...sent(log, "term.input"), ...sent(log, "term.control"), ...sent(log, "term.takeover")], [], "no term.input / term.control / term.takeover");
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
const paneText = (pane: string): string => h.session.read(pane, 30);

// ---- a: the happy path ------------------------------------------------------------------------------------------------------

test("reply (a): Reply -> type -> Send puts the text into the pane, no lease, the draft is gone afterwards", async () => {
  const fx = await agentPane("reply-a", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await waitMode(page, "observe");
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).fill("REPLY-E2E-1");
  assert.equal(await sendBtn(page).isDisabled(), false, "Send is enabled for an idle agent");
  await pace();
  await sendBtn(page).click();
  await waitScreen(page, /REPLY-E2E-1/, 20_000); // the marker appears in the pane (cat -v prints what it receives)
  await dialog(page).waitFor({ state: "detached", timeout: 1100 }); // it closes the moment the delivery is confirmed (no 'Sent' pause: the old 1.2 s pause after the result ends >= 1.5 s after the marker and misses it)
  assert.equal(await page.locator('.main [data-testid="pane"]').first().getAttribute("data-mode"), "observe", "the page stays read-only");
  assert.equal(await page.getByText("Controlling").count(), 0, "no Controlling pill");
  noInput(log);
  await replyBtn(page).click(); // a delivered draft is gone: the reopened dialog is empty
  await dialog(page).waitFor({ state: "visible" });
  assert.equal(await textarea(page).inputValue(), "");
});

// ---- b: line breaks ---------------------------------------------------------------------------------------------------------

test("reply (b): line breaks follow PROMPT_PASTE (collapsed to a space while it is false)", async () => {
  const fx = await agentPane("reply-b", "idle");
  const { page } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await textarea(page).waitFor({ state: "visible" });
  await textarea(page).pressSequentially("REPLY-E2E-B1");
  await page.keyboard.press("Enter"); // plain Enter is a newline in the dialog
  await textarea(page).pressSequentially("REPLY-E2E-B2");
  if (PROMPT_PASTE) assert.equal(await page.getByTestId("reply-collapse").count(), 0, "line breaks are kept: no collapse note");
  else assert.match(await page.getByTestId("reply-collapse").innerText(), /line breaks become spaces/);
  await pace();
  await sendBtn(page).click();
  if (PROMPT_PASTE) {
    const s = await waitScreen(page, /REPLY-E2E-B2/, 20_000);
    assert.match(s, /REPLY-E2E-B1\s*\n\s*REPLY-E2E-B2/, "two lines in the pane");
  } else {
    await waitScreen(page, /REPLY-E2E-B1 REPLY-E2E-B2/, 20_000);
    assert.doesNotMatch(await screenText(page), /REPLY-E2E-B1\s*\n\s*REPLY-E2E-B2/, "never two lines");
  }
});

// ---- c: focus and the draft ---------------------------------------------------------------------------------------------------

test("reply (c): the textarea has the focus, typing sends no terminal input, Esc keeps the draft", async () => {
  const fx = await agentPane("reply-c", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await waitUntil("the focus to be in the textarea", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "reply-text"), 3000);
  await page.keyboard.type("REPLY-E2E-C draft");
  assert.equal(await textarea(page).inputValue(), "REPLY-E2E-C draft");
  noInput(log);
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "detached" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  assert.equal(await textarea(page).inputValue(), "REPLY-E2E-C draft", "Esc closed the dialog and kept the draft");
  noInput(log);
  assert.ok(!paneText(fx.pane).includes("REPLY-E2E-C"), "nothing was typed into the pane");
});

// ---- d: blocked, working, plain shell ----------------------------------------------------------------------------------------

test("reply (d): blocked and working panes refuse, a plain shell has no Reply button", async () => {
  const blocked = await agentPane("reply-d-blocked", "blocked");
  const working = await agentPane("reply-d-working", "working");
  const bi = await treeOf(blocked.pane, "blocked");
  const wi = await treeOf(working.pane, "working");

  // blocked: the dialog opens, Send is disabled with the reason
  const { page } = await open();
  await openPane(h, page, { pane: blocked.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).fill("REPLY-E2E-D");
  assert.equal(await sendBtn(page).isDisabled(), true, "Send is disabled on a blocked agent");
  assert.match(await page.getByTestId("reply-note").innerText(), /Blocked/);
  // ...and a raw client that sends anyway gets `blocked` with the pane ref; nothing is typed
  const c = await rawClient(h);
  raws.push(c);
  const before = paneText(blocked.pane);
  await pace();
  rawPrompt(c, blocked.pane, bi, "REPLY-E2E-D1");
  await waitUntil("the blocked refusal", () => errorFor(c, blocked.pane) !== undefined, 10_000);
  assert.equal(errorFor(c, blocked.pane)!.code, "blocked");
  await sleep(1000);
  assert.equal(paneText(blocked.pane), before, "nothing was typed into the blocked pane");

  // working: refused by PROMPT_STATUSES (bad_request), nothing typed
  const wBefore = paneText(working.pane);
  await pace();
  rawPrompt(c, working.pane, wi, "REPLY-E2E-D2");
  await waitUntil("the working refusal", () => errorFor(c, working.pane) !== undefined, 10_000);
  assert.equal(errorFor(c, working.pane)!.code, "bad_request");
  await sleep(1000);
  assert.equal(paneText(working.pane), wBefore, "nothing was typed into the working pane");

  // a plain shell pane: no Reply button, and a raw prompt is `not_found`
  const shell = h.session.pane;
  const s = await open();
  await openPane(h, s.page, { pane: shell, fill: "off" });
  assert.equal(await s.page.locator('[data-testid="pane-reply"]').count(), 0, "no Reply button on a shell pane");
  const si = await shellInfo(shell);
  const shBefore = paneText(shell);
  await pace();
  rawPrompt(c, shell, { instance: si.instance, gen: "00000000" }, "REPLY-E2E-D3");
  await waitUntil("the shell refusal", () => errorFor(c, shell) !== undefined, 10_000);
  assert.equal(errorFor(c, shell)!.code, "not_found");
  await sleep(1000);
  assert.ok(!paneText(shell).includes("REPLY-E2E-D3") && paneText(shell) === shBefore, "nothing was typed into the shell");
});

// ---- e: wrong gen / instance ---------------------------------------------------------------------------------------------------

test("reply (e): a wrong gen or a wrong instance is not_found and types nothing", async () => {
  const fx = await agentPane("reply-e", "idle");
  const info = await treeOf(fx.pane, "idle");
  const c = await rawClient(h);
  raws.push(c);
  const before = paneText(fx.pane);

  await pace();
  rawPrompt(c, fx.pane, { instance: info.instance, gen: info.gen === "ffffffff" ? "eeeeeeee" : "ffffffff" }, "REPLY-E2E-E1");
  await waitUntil("the wrong-gen refusal", () => errorFor(c, fx.pane) !== undefined, 10_000);
  assert.equal(errorFor(c, fx.pane)!.code, "not_found");

  c.msgs.length = 0;
  await pace();
  rawPrompt(c, fx.pane, { instance: "no-such-instance", gen: info.gen }, "REPLY-E2E-E2");
  await waitUntil("the wrong-instance refusal", () => errorFor(c, fx.pane) !== undefined, 10_000);
  assert.equal(errorFor(c, fx.pane)!.code, "not_found");

  await sleep(1000);
  assert.equal(paneText(fx.pane), before, "nothing was typed");
  assert.ok(!paneText(fx.pane).includes("REPLY-E2E-E"));
});

// ---- f: the per-login limit --------------------------------------------------------------------------------------------------

test("reply (f): two prompts within 1.5 s from one login: the second is `limit`", async () => {
  const fx = await agentPane("reply-f", "idle");
  const info = await treeOf(fx.pane, "idle");
  const a = await rawClient(h); // two CONNECTIONS of the same login: the budget belongs to the login, not the socket
  const b = await rawClient(h);
  raws.push(a, b);
  await pace();
  rawPrompt(a, fx.pane, info, "REPLY-E2E-F1");
  rawPrompt(b, fx.pane, info, "REPLY-E2E-F2"); // inside the 1.5 s spacing
  stamps.push(Date.now());
  await waitUntil("the first prompt delivered", () => a.msgs.some((m) => m.t === "prompt.result"), 15_000);
  await waitUntil("the second prompt refused", () => errorFor(b, fx.pane) !== undefined, 10_000);
  assert.equal(errorFor(b, fx.pane)!.code, "limit");
  await sleep(1000);
  const text = paneText(fx.pane);
  assert.ok(text.includes("REPLY-E2E-F1"), "the first reached the pane");
  assert.ok(!text.includes("REPLY-E2E-F2"), "the second did not");
});

// ---- g: audit and the text stays out of every log ---------------------------------------------------------------------------------

test("reply (g): prompt_sent carries chars and result; the marker is in no log, no received frame, no console line", async () => {
  const fx = await agentPane("reply-g", "idle");
  const { page, log, consoleText } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  const MARKER = "REPLY-E2E-G-secret-7f3a";
  const before = audit("prompt_sent").length;
  await replyBtn(page).click();
  await textarea(page).fill(MARKER);
  await pace();
  await sendBtn(page).click();
  await waitUntil("prompt.result", () => log.received.some((m) => m.t === "prompt.result"), 20_000);
  await waitScreen(page, /REPLY-E2E-G-secret-7f3a/, 20_000);
  await waitUntil("the audit line", () => audit("prompt_sent").length > before, 10_000);
  const line = audit("prompt_sent").at(-1)!;
  assert.equal(line.chars, MARKER.length);
  assert.equal(line.result, "ok");
  assert.equal(line.session, h.session.name);
  assert.equal(line.pane, fx.pane);
  assert.ok(JSON.stringify(log.sent).includes(MARKER), "the request frame carries the text");
  assert.equal(h.serverLog().includes(MARKER), false, "the server log never contains the text");
  assert.equal(JSON.stringify(log.received).includes(MARKER), false, "no frame the server sent (except the terminal stream) contains the text");
  assert.equal(consoleText.join("\n").includes(MARKER), false, "the page console never contains the text");
});

// ---- h: phone -----------------------------------------------------------------------------------------------------------------

test("reply (h): on a 390 px phone the dialog is a bottom sheet and the textarea is at least 16 px", async () => {
  const fx = await agentPane("reply-h", "idle");
  const { page } = await open({ width: 390, height: 800 });
  await page.goto(tabUrl(h, h.session, fx.tab));
  await replyBtn(page).waitFor({ state: "visible", timeout: 20_000 });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).waitFor({ state: "visible" });
  const m = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="reply-dialog"]')!.getBoundingClientRect();
    const t = document.querySelector('[data-testid="reply-text"]')!;
    return { bottom: d.bottom, vh: window.innerHeight, left: d.left, width: d.width, font: parseFloat(getComputedStyle(t).fontSize) };
  });
  assert.ok(Math.abs(m.bottom - m.vh) <= 1, `the sheet touches the viewport bottom (bottom ${m.bottom}, viewport ${m.vh})`);
  assert.ok(m.width >= 380, `the sheet spans the phone width (${m.width})`);
  assert.ok(m.font >= 16, `textarea font-size ${m.font}px is at least 16px (iOS zoom)`);
});

// ---- i: the leading ! ----------------------------------------------------------------------------------------------------------

test("reply (i): a leading ! is refused (bad_request), types nothing and uses no budget", async () => {
  const fx = await agentPane("reply-i", "idle");
  const info = await treeOf(fx.pane, "idle");
  // the dialog: Send stays disabled and says why
  const { page } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await textarea(page).fill("!echo REPLY-E2E-I1");
  assert.equal(await sendBtn(page).isDisabled(), true, "Send is disabled for a leading !");
  assert.match(await page.getByTestId("reply-note").innerText(), /would run a shell command/);
  // the server: three refusals (also after a trim), then a valid prompt right after inside the 1.5 s gap still works: nothing was booked
  const c = await rawClient(h);
  raws.push(c);
  const before = paneText(fx.pane);
  await pace();
  for (const text of ["!echo REPLY-E2E-I2", "  !echo REPLY-E2E-I3", "!"]) {
    c.msgs.length = 0;
    rawPrompt(c, fx.pane, info, text);
    await waitUntil(`the refusal of ${JSON.stringify(text.slice(0, 6))}`, () => errorFor(c, fx.pane) !== undefined, 10_000);
    assert.equal(errorFor(c, fx.pane)!.code, "bad_request");
  }
  assert.equal(paneText(fx.pane), before, "nothing was typed");
  c.msgs.length = 0;
  rawPrompt(c, fx.pane, info, "REPLY-E2E-I4 a normal prompt after the refusals");
  await waitUntil("the valid prompt delivered", () => c.msgs.some((m) => m.t === "prompt.result"), 15_000);
  assert.ok(paneText(fx.pane).includes("REPLY-E2E-I4"));
  assert.ok(!paneText(fx.pane).includes("REPLY-E2E-I2") && !paneText(fx.pane).includes("REPLY-E2E-I3"));
});
