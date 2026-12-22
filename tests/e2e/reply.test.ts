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
  openPage, openPane, rawClient, screenText, sleep, startHarness, tabUrl, takeControl, trackWs, waitMode, waitScreen, waitTabKnown, waitUntil,
  type Harness, type RawClient, type Throwaway, type WsLog,
} from "./harness.ts";

let h: Harness;
let PI = ""; // <dir>/pi, a symlink to cat
let CLAUDE = ""; // <dir>/claude, a symlink to cat: an agent of ANOTHER kind (a working claude is refused)
before(async () => {
  h = await startHarness();
  const dir = h.mkdir("reply-bin");
  const cat = spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim();
  PI = join(dir, "pi");
  CLAUDE = join(dir, "claude");
  symlinkSync(cat, PI);
  symlinkSync(cat, CLAUDE);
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
/** The agent KIND of the pane: a working pane is promptable only for `pi` (src/shared/prompt.ts: promptAllowed). */
type Kind = "pi" | "claude";
const mark = (t: Throwaway, pane: string, state: State, kind: Kind = "pi"): string =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-reply", "--agent", kind, "--state", state);

/** herdr's own test (spike D1): is a process named `kind` in the pane's foreground? Read from /proc, not from the app. */
function foregroundIs(t: Throwaway, pane: string, kind: string): boolean {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === kind);
  } catch { return false; }
}

interface Fx { pane: string; tab: string }
/** A new tab with one pane running `<dir>/pi -v`, marked with `state`; the hub knows the tab and the agent status when this returns. */
async function agentPane(label: string, state: State, kind: Kind = "pi"): Promise<Fx> {
  const t = h.session;
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.run(`${kind === "pi" ? PI : CLAUDE} -v`, fx.pane);
  await waitUntil(`a process named ${kind} in the foreground of ${fx.pane}`, () => foregroundIs(t, fx.pane, kind), 15_000);
  mark(t, fx.pane, state, kind);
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
const openSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
};
const closeSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-close").click();
  await page.getByTestId("settings-panel").waitFor({ state: "detached" });
};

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

test("reply (d): blocked and working panes of another kind refuse, a plain shell has no Reply button", async () => {
  const blocked = await agentPane("reply-d-blocked", "blocked");
  const working = await agentPane("reply-d-working", "working", "claude");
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

  // working (a claude): refused by promptAllowed (bad_request), nothing typed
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

// ---- d2: a working PI pane accepts the prompt ----------------------------------------------------------------------------------

test("reply (d2): a WORKING pi pane accepts the prompt: the text is typed into the pane", async () => {
  const working = await agentPane("reply-d2-working", "working");
  const wi = await treeOf(working.pane, "working");
  const c = await rawClient(h);
  raws.push(c);
  const before = paneText(working.pane);
  await pace();
  rawPrompt(c, working.pane, wi, "REPLY-E2E-D2-PI");
  await waitUntil("the prompt result", () => c.msgs.some((m) => m.t === "prompt.result"), 15_000);
  const res = c.msgs.find((m) => m.t === "prompt.result") as { pane?: string } | undefined;
  assert.equal(res?.pane, working.pane, "the prompt result names the pane");
  await waitUntil("the text in the pane", () => paneText(working.pane).includes("REPLY-E2E-D2-PI"), 20_000);
  assert.ok(paneText(working.pane) !== before, "the pane got the text");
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

// ---- j: the `r` shortcut (the reply shortcut design) --------------------------------------------------------------------------------

/** A second agent pane in the SAME tab (the focus can move between the two). */
async function siblingAgentPane(fx: Fx, label: string, state: State): Promise<Fx> {
  const t = h.session;
  const created = JSON.parse(t.herdr("pane", "split", fx.pane, "--direction", "right", "--no-focus")) as { result: { pane: { pane_id: string } } };
  const out = { pane: created.result.pane.pane_id, tab: fx.tab };
  t.run(`${PI} -v`, out.pane);
  await waitUntil(`a process named pi in the foreground of ${out.pane}`, () => foregroundIs(t, out.pane, "pi"), 15_000);
  mark(t, out.pane, state);
  await treeOf(out.pane, state);
  return out;
}

test("reply (j): the `r` shortcut opens the reply dialog of the FOCUSED pane, the textarea focused and no `r` typed into it; Esc closes it", async () => {
  const fx = await agentPane("reply-j", "idle");
  const second = await siblingAgentPane(fx, "reply-j-2", "idle");
  const { page } = await open();
  await page.goto(tabUrl(h, h.session, fx.tab)); // the grid of the tab: two panes, the focus can move between them
  await page.locator(`.cell[data-pane="${second.pane}"]`).waitFor({ timeout: 20_000 });
  await page.locator(`.cell[data-pane="${second.pane}"] .cell-title`).click(); // the header: the pointerdown focuses that pane
  await waitUntil("the second pane to be focused", async () => (await page.locator(`.cell[data-pane="${second.pane}"].focused`).count()) === 1, 10_000);
  await page.keyboard.press("r");
  await dialog(page).waitFor({ state: "visible" });
  assert.equal(await page.locator(`.cell[data-pane="${second.pane}"] [data-testid="reply-dialog"]`).count(), 1, "the dialog did not open on the focused pane");
  assert.equal(await page.locator(`.cell[data-pane="${fx.pane}"] [data-testid="reply-dialog"]`).count(), 0, "the dialog opened on the other pane");
  await waitUntil("the focus to be in the textarea", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "reply-text"), 3000);
  assert.equal(await textarea(page).inputValue(), "", "the r was typed into the textarea");
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "detached" });
});

test("reply (k): typing `r` inside the textarea types it: no second dialog, nothing swallowed", async () => {
  const fx = await agentPane("reply-k", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).waitFor({ state: "visible" });
  await page.keyboard.type("r");
  assert.equal(await textarea(page).inputValue(), "r", "the r was not typed into the textarea");
  assert.equal(await dialog(page).count(), 1, "a second dialog opened");
  noInput(log); // nothing reached the terminal
});

test("reply (l): the `r` is refused where it must be: a controlled terminal, a shell pane, the settings panel, Shift+R and Ctrl+R", async () => {
  const fx = await agentPane("reply-l", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  // the button carries the shortcut
  assert.equal(await replyBtn(page).getAttribute("aria-keyshortcuts"), "r", "the Reply button does not carry the shortcut");
  assert.match((await replyBtn(page).getAttribute("title")) ?? "", /Reply \(r\)/, "the Reply button has no title with the shortcut");

  // Shift+R is not the key `r`
  await page.keyboard.press("Shift+R");
  await sleep(400);
  assert.equal(await dialog(page).count(), 0, "Shift+R opened the dialog");
  // Ctrl+R: the BROWSER would reload the page on it, so the key is dispatched to the page (the app's guard is what is under test)
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true })));
  await sleep(400);
  assert.equal(await dialog(page).count(), 0, "Ctrl+R opened the dialog");

  // a plain shell pane: no status, no Reply button, no dialog
  const shell = h.session.pane;
  const s = await open();
  await openPane(h, s.page, { pane: shell, fill: "off" });
  await s.page.keyboard.press("r");
  await sleep(600);
  assert.equal(await s.page.getByTestId("reply-dialog").count(), 0, "the r opened the dialog on a shell pane");

  // the settings panel is open: nothing behind it reacts
  await openSettings(s.page);
  await s.page.keyboard.press("r");
  await sleep(600);
  assert.equal(await s.page.getByTestId("reply-dialog").count(), 0, "the r opened the dialog while the settings panel was open");
  await closeSettings(s.page);

  // the terminal under control: the `r` reaches the terminal, no dialog
  await takeControl(page);
  await page.locator(".main .term-wrap").first().click(); // the terminal has the focus: the key belongs to it
  await waitMode(page, "control");
  const inputs = sent(log, "term.input").length;
  await page.keyboard.press("r");
  await waitUntil("the r to reach the terminal", () => sent(log, "term.input").length > inputs, 10_000);
  assert.equal(await dialog(page).count(), 0, "the r opened the dialog while the terminal was under control");
});

// The repeats of a held key are consumed: in Chromium the browser itself refuses them (they arrive with a prevented default action), in an engine that would
// insert them the app swallows them while the draft is empty. The row proves the user-visible part: the dialog opens and the textarea stays empty.
test("reply (m): holding `r` (the auto-repeats of a held key) opens the dialog and types nothing", async () => {
  const fx = await agentPane("reply-m", "idle");
  const { page } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await page.keyboard.down("r"); // the first keydown: it opens the dialog and focuses its textarea
  await dialog(page).waitFor({ state: "visible" });
  await waitUntil("the focus to be in the textarea", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "reply-text"), 3000);

  for (let i = 0; i < 5; i++) await page.keyboard.down("r"); // the auto-repeats of the held key (repeat: true)
  await page.keyboard.up("r");
  assert.equal(await textarea(page).inputValue(), "", "the held r was typed into the textarea");

});

test("reply (n): with the History overlay open, `r` does not open the reply dialog", async () => {
  const fx = await agentPane("reply-n", "idle");
  const { page } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await page.locator('.main [data-testid="pane-history"]').first().click();
  await page.locator(".scroll-overlay").waitFor({ timeout: 20_000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // the focus on the body
  await page.keyboard.press("r");
  await sleep(600);
  assert.equal(await page.getByTestId("reply-dialog").count(), 0, "the r opened the dialog while the History overlay was open");
  assert.equal(await page.locator(".scroll-overlay").count(), 1, "the History overlay closed");
});

// ---- o: the pane is selected by clicking its TERMINAL BODY (the owner's defect) ------------------------------------------------

test("reply (o): the `r` works after the pane was selected by clicking its TERMINAL BODY (read-only): the dialog opens on that pane", async () => {
  const fx = await agentPane("reply-o", "idle");
  const second = await siblingAgentPane(fx, "reply-o-2", "idle");
  const { page } = await open();
  await page.goto(tabUrl(h, h.session, fx.tab)); // the grid of the tab: two panes
  await page.locator(`.cell[data-pane="${second.pane}"]`).waitFor({ timeout: 20_000 });
  await waitUntil("the second pane to be read-only", async () => (await page.locator(`.cell[data-pane="${second.pane}"] [data-testid="pane"][data-mode="observe"]`).count()) === 1, 20_000);
  // the click is INSIDE the terminal body (the xterm screen), not the header and not the Reply button
  await page.locator(`.cell[data-pane="${second.pane}"] .xterm-screen`).click();
  const active = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return { tag: el?.tagName ?? "", cls: typeof el?.className === "string" ? el.className : "", testid: el?.getAttribute("data-testid") ?? "", inXterm: el?.closest(".xterm") !== null };
  });
  console.log("the active element after the body click:", JSON.stringify(active));
  await page.keyboard.press("r");
  await dialog(page).waitFor({ state: "visible" });
  assert.equal(await page.locator(`.cell[data-pane="${second.pane}"] [data-testid="reply-dialog"]`).count(), 1, "the dialog did not open on the pane whose body was clicked");
  assert.equal(await page.locator(`.cell[data-pane="${fx.pane}"] [data-testid="reply-dialog"]`).count(), 0, "the dialog opened on the other pane");
  await waitUntil("the focus to be in the textarea", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "reply-text"), 3000);
  assert.equal(await textarea(page).inputValue(), "", "the r was typed into the textarea");
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "detached" });
  // and the shortcut still works after the Esc
  await page.keyboard.press("r");
  await dialog(page).waitFor({ state: "visible" });
});

test("reply (p): a controlled pane still gets the `r`: the body click and the key reach the terminal, no dialog opens", async () => {
  const fx = await agentPane("reply-p", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await takeControl(page);
  await page.locator(".main .term-wrap .xterm-screen").first().click(); // the body of the controlled pane
  await waitMode(page, "control");
  const inputs = sent(log, "term.input").length;
  await page.keyboard.press("r");
  await waitUntil("the r to reach the terminal", () => sent(log, "term.input").length > inputs, 10_000);
  assert.equal(await dialog(page).count(), 0, "the r opened the dialog while the terminal was under control");
});
