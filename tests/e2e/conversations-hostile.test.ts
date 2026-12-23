// E2E of the team conversations [lc64 F6b]: HOSTILE text and layout. The base is conversations.test.ts (committed a0bdbe4): same fixture (a throwaway session PER CASE, planted pi
// panes, planted JSONL lines of the EXACT shapes the server parses) and the same helpers, copied here (the base file stays untouched).
// The room is the home of a session [lc63 T6]; the files live under the harness home's sessions root (0600) - never the real home. No container case: this suite has no podman.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { PREFIX, cspViolations, sleep, startHarness, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { openOverview } from "./drawertabs.ts";
import { asstLine, recvMarker, sentMarker, toolCallLine, userLine } from "./convlines.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
const contexts: BrowserContext[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- the page -----------------------------------------------------------------------------------------------------------------

/** The stream guard of the harness: a term.open for a session that is not a throwaway of THIS run is dropped (the app lists the user's real sessions). */
const THROWAWAY_RE = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`);

interface Open { page: Page; problems: Problems; log: WsLog; /** sends a frame on the page's OWN connection (the server sees it as the browser's) */ inject: (m: object) => void }

/** The page, with the WebSocket route of the harness PLUS a handle to inject a frame on the page's connection (the limit case needs a duplicate ask). */
async function open(size = { width: 1400, height: 900 }): Promise<Open> {
  const context = await h.browser.newContext({ viewport: size, storageState: await h.storageState(), reducedMotion: "reduce" }); // no animation: the boxes of the layout are measured
  contexts.push(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const wires: { send: (m: object) => void }[] = [];
  await context.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    wires.push({ send: (m) => server.send(JSON.stringify(m)) });
    ws.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; session?: string };
        if (o.t === "term.open" && !THROWAWAY_RE.test(String(o.session))) return; // never a real session
      } catch { /* not JSON: forward it */ }
      server.send(m);
    });
    server.onMessage((m) => ws.send(m));
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
  });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  const log = trackWs(page); // BEFORE the first navigation
  page.setDefaultTimeout(15_000);
  return { page, problems, log, inject: (m) => { for (const w of wires) w.send(m); } };
}
/** The conversation name of a role: `<session>.<role>`. */
const cname = (s: Throwaway, role: string): string => `${s.name}.${role}`;
const roomUrl = (s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
const messagesUrl = (s: Throwaway): string => `${roomUrl(s)}/messages`;
const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
/** No console errors, no page errors, no CSP violations, no error frames from the server (the `no_conversation` of an agent without a file is expected; the limit case allows `limit`). */
async function clean(page: Page, problems: Problems, log: WsLog, allowed: string[] = ["no_conversation"]): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => String(m.code ?? ""));
  assert.deepEqual(errors.filter((c) => !allowed.includes(c)), [], "no error frames from the server");
}
/** The room of the session, with its roster. */
async function openRoom(page: Page, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
}

// ---- the boxes (a clipped text still has an innerText: only the rects show the truth) -----

interface Rect { x: number; y: number; right: number; bottom: number; width: number; height: number }
interface Boxes { child: Rect; parent: Rect | null; text: Rect | null }
/** The box of the element, of its `parentSel` ancestor and of the text inside it - ALL IN ONE STEP: the drawer slides in (a 0.3 s animation), and two separate
 *  measurements would compare two boxes of two different moments. */
const boxes = (loc: Locator, parentSel: string, textSel?: string): Promise<Boxes> =>
  loc.evaluate((el, a) => {
    const p = el.closest(a.parentSel);
    const conv = (r: DOMRect) => ({ x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    let text: DOMRect | null = null;
    if (a.textSel !== null) {
      const te = el.querySelector(a.textSel);
      if (te !== null) { const r = document.createRange(); r.selectNodeContents(te); text = r.getBoundingClientRect(); }
    }
    return { child: conv(el.getBoundingClientRect()), parent: p === null ? null : conv(p.getBoundingClientRect()), text: text === null ? null : conv(text) };
  }, { parentSel, textSel: textSel ?? null });
/** The child's box stays inside its parent's box (the parent's padding/border may be 1 px off). */
function inside(b: Boxes, what: string): void {
  assert.ok(b.parent !== null, `${what}: the parent is there`);
  assert.ok(b.child.right <= b.parent!.right + 1, `${what}: the box stays inside its parent's width (right ${b.child.right} > ${b.parent!.right})`);
  assert.ok(b.child.bottom <= b.parent!.bottom + 1, `${what}: the box stays inside its parent's height (bottom ${b.child.bottom} > ${b.parent!.bottom})`);
}
/** The TEXT inside an element does not stick out of it sideways. Only the width: a clamped text (the card line, the message rows) is cut on purpose, and the rect of a Range
 *  reports the whole text (the cut lines included) - so its height says nothing about an overflow, its width does. */
function insideWidth(b: Boxes, what: string): void {
  assert.ok(b.text !== null, `${what}: the text is there`);
  assert.ok(b.text!.right <= b.parent!.right + 1, `${what}: the text stays inside its box (right ${b.text!.right} > ${b.parent!.right})`);
}
const controlChars = (s: string): boolean => /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(s);

// ---- the hostile text -----------------------------------------------------------------------------------------------------

const CTRL = "\u0007\u0000\u001b[31m"; // control chars (BEL, NUL, an ESC sequence)
const MARKUP = "<script>window.__x=1</script> <img src=x onerror=\"window.__x=2\">"; // markup that must never become an element
const RTL = "\u202Ethe reverse\u202C"; // an RTL override
const MARKS = "\u0301".repeat(2000); // a flood of combining marks
const WORD = "W".repeat(3072); // a 3 KB unbroken word
const HOSTILE = `${CTRL} ${MARKUP} ${RTL} ${MARKS}`; // ~2.1 kB: under the server's 4000 unit cap
const PLAIN = "the plain message";

// ---- the cases ---------------------------------------------------------------------------------------------------------------

test("conversations-hostile (1): hostile text stays plain and inside its boxes", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("h1-lead.jsonl",
    sentMarker("a0", cname(s, "frontend"), PLAIN) + sentMarker("a1", cname(s, "frontend"), HOSTILE) + sentMarker("a2", cname(s, "frontend"), WORD));
  const workerFile = fx.sessionFile("h1-frontend.jsonl",
    recvMarker("a0", cname(s, "lead"), PLAIN) + recvMarker("a1", cname(s, "lead"), HOSTILE) + recvMarker("a2", cname(s, "lead"), WORD));
  await fx.plantedPane("h1-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // [lc66] the card has NO message line any more: the hostile text is nowhere on the card
  const el = card(page, worker.pane);
  assert.equal(await el.getByTestId("card-from-lead").count(), 0, "the card has no line from the lead");
  assert.equal(await el.getByTestId("card-to-lead").count(), 0, "the card has no line to the lead");
  assert.ok(!(await el.innerText()).includes("W".repeat(20)), "the card carries no message text");
  assert.equal(await el.locator("script, [onerror]").count(), 0, "the card has no script and no event handler");
  assert.equal(await page.evaluate(() => (window as unknown as { __x?: number }).__x), undefined, "the markup never ran");
  // the drawer's conversation: the same text, as text
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  const rows = view.locator('[data-testid^="conv-msg-"]');
  await waitUntil("the messages of the conversation", async () => await rows.count() >= 3, 30_000);
  assert.equal(await view.locator('script, img:not([src^="./avatars/"])').count(), 0, "the conversation shows no element of the text"); // a confirmed sender has the app's own avatar
  assert.equal(await page.evaluate(() => (window as unknown as { __x?: number }).__x), undefined, "the markup never ran");
  const last = rows.last(); // the newest: the 3 KB word
  const rowText = await last.innerText();
  assert.ok(rowText.includes("W".repeat(50)), "the conversation shows the hostile word");
  assert.ok(!controlChars(rowText), `the control characters are stripped: ${JSON.stringify(rowText.slice(0, 40))}`);
  inside(await boxes(last, ".r-conv-list", "div"), "the conversation row");
  insideWidth(await boxes(last, ".r-conv-list", "div"), "the conversation row's text");
  // the Messages page: the same text, as text
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 30_000 });
  const mrows = page.locator('[data-testid^="msg-row-"]');
  await waitUntil("the rows of the feed", async () => await mrows.count() >= 3, 30_000);
  const mrow = mrows.last(); // the newest: the 3 KB word
  assert.ok((await mrow.innerText()).includes("W".repeat(50)), "the Messages row shows the hostile word");
  assert.equal(await mrow.locator("script").count(), 0, "the Messages row is text, not markup");
  assert.equal(await mrow.locator(".r-mv-t img, .r-mv-t script").count(), 0, "the text of the row holds no element");
  assert.equal(await page.evaluate(() => (window as unknown as { __x?: number }).__x), undefined, "the markup never ran");
  inside(await boxes(mrow, '[data-testid="room-messages"]', ".r-mv-t"), "the Messages row");
  insideWidth(await boxes(mrow, '[data-testid="room-messages"]', ".r-mv-t"), "the Messages row's text");
  // the label of the row keeps the left position it has without the flood (the plain row is the comparison)
  const heads = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="msg-row-"]')];
    const head = (r: Element | undefined): number => { const h = r?.querySelector(".r-mv-h strong"); return h === undefined || h === null ? -1 : h.getBoundingClientRect().x; };
    return { hostile: head(rows.at(-1)), plain: head(rows[0]) };
  });
  assert.ok(Math.abs(heads.hostile - heads.plain) <= 1, `the label of the hostile row keeps its left position: ${JSON.stringify(heads)}`);
  await clean(page, problems, log);
});

test("conversations-hostile (2): a 3 MB line AFTER the message does not lose the message", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("h2-lead.jsonl", sentMarker("b1", cname(s, "frontend"), "the message before the flood"));
  const workerFile = fx.sessionFile("h2-frontend.jsonl", recvMarker("b1", cname(s, "lead"), "the message before the flood"));
  await fx.plantedPane("h2-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  appendFileSync(workerFile, recvMarker("b2", cname(s, "lead"), "F".repeat(3 * 1024 * 1024))); // the hostile bytes come AFTER the message
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // [lc66] the card has no message line: the message shows in the drawer
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page); // [lc74] the message line of the lead lives in the Overview tab now
  const from = page.getByTestId("drawer-from-lead");
  await from.waitFor({ state: "visible", timeout: 30_000 });
  assert.ok((await from.innerText()).includes("the message before the flood"), "the drawer's line still shows the message");
  // the Messages page still shows it
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the row of the message", async () => await page.locator('[data-testid^="msg-row-"]', { hasText: "the message before the flood" }).count() >= 1, 30_000);
  // and the conversation of the drawer still has it
  await page.goto(roomUrl(s));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the message in the conversation", async () => (await view.innerText()).includes("the message before the flood"), 30_000);
  // [lc67] the case navigates fast (room -> drawer -> messages -> room -> drawer): the client asks the thread/feed again within the server's cooldown (1 s / 2 s) and the
  // server refuses that ask with `limit`. The refusal belongs to the thread/feed (never the banner, never lastError) - but it must be the only extra error.
  for (const m of log.received.filter((x) => x.t === "error" && x.code === "limit")) {
    assert.ok(/^(thread|feed|lastmessage)/.test(String(m.ref ?? "")), `the refused ask belongs to the thread, the feed or the last message: ${JSON.stringify(m.ref)}`);
  }
  await clean(page, problems, log, ["no_conversation", "limit"]);
});

test("conversations-hostile (3): a file claimed by two panes is attributed to neither", async () => {
  const s = await h.newSession();
  const shared = fx.sessionFile("h3-shared.jsonl",
    sentMarker("c1", cname(s, "lead"), "the shared claim") + recvMarker("c2", cname(s, "lead"), "the shared answer"));
  const a = await fx.namedPlantedPane("frontend", "idle", shared, s);
  const b = await fx.namedPlantedPane("backend", "idle", shared, s);
  const { page, problems, log } = await open();
  await openRoom(page, s); // the room still loads
  for (const pane of [a.pane, b.pane]) {
    assert.equal(await card(page, pane).getByTestId("card-from-lead").count(), 0, "no line from the lead");
    assert.equal(await card(page, pane).getByTestId("card-to-lead").count(), 0, "no line to the lead");
  }  // the Messages page: nothing of the shared file
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the feed of the session", async () => await page.locator('[data-testid^="msg-row-"]').count() > 0 || await page.getByTestId("room-messages-empty").count() > 0, 30_000);
  const rows = await page.locator('[data-testid^="msg-row-"]').allInnerTexts();
  assert.equal(rows.filter((t) => t.includes("the shared claim")).length, 0, `the shared claim is not in the feed: ${JSON.stringify(rows)}`);
  assert.equal(rows.filter((t) => t.includes("the shared answer")).length, 0, `the shared answer is not in the feed: ${JSON.stringify(rows)}`);
  // the drawer of a pane that shares the file: the claim is there, but NEVER as a message of the lead (no persona)
  await page.goto(roomUrl(s));
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
  await card(page, a.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the claims of the shared file", async () => (await view.innerText()).includes("the shared claim"), 30_000);
  assert.ok(!/Milo/.test(await view.innerText()), "the shared claim is never shown as a message of the lead");
  // [lc66] and it is not a message of the lead on the card's drawer either
  assert.equal(await page.getByTestId("drawer-from-lead").count(), 0, "the shared claim is not a line from the lead");
  await clean(page, problems, log);
});

test("conversations-hostile (4): a provoked limit shows no banner and keeps the thread", async () => {
  const s = await h.newSession();
  const workerFile = fx.sessionFile("h4-frontend.jsonl", userLine("do the thing") + asstLine("doing it now") + toolCallLine("read", { path: "/tmp/a.ts" }));
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log, inject } = await open();
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  const bubbles = view.locator('[data-testid^="conv-bubble-"]');
  await waitUntil("the bubbles of the conversation", async () => await bubbles.count() >= 2, 30_000);
  // the frame the page itself sent: its session, pane and instance
  const sent = log.sent.filter((m) => m.t === "pane.thread").at(-1) as { session: string; pane: string; instance: string } | undefined;
  assert.ok(sent !== undefined, "the page asked for the conversation");
  // a duplicate inside the cooldown: the server refuses the second one
  for (let i = 0; i < 3; i++) {
    inject({ t: "pane.thread", session: sent!.session, pane: sent!.pane, instance: sent!.instance });
    await sleep(150);
  }
  await waitUntil("the limit error frame", async () => log.received.some((m) => m.t === "error" && m.code === "limit" && typeof m.ref === "string" && m.ref.startsWith("thread")), 15_000);
  // no banner, no toast: the limit belongs to the conversation, not to the page
  assert.equal(await page.locator('p.banner[role="alert"]').count(), 0, "no error banner");
  assert.equal(await page.getByTestId("room-toast").count(), 0, "no toast");
  // and the thread view stays
  await view.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok(await bubbles.count() >= 2, "the conversation is still there");
  await clean(page, problems, log, ["no_conversation", "limit"]);
});

test("conversations-hostile (5): the phone: the conversation is reachable, the targets are big enough, no horizontal overflow", async () => {
  const s = await h.newSession();
  const workerFile = fx.sessionFile("h5-frontend.jsonl", userLine("do the thing") + asstLine("doing it now") + toolCallLine("read", { path: "/tmp/a.ts" }) + Array.from({ length: 30 }, (_, i) => asstLine(`line ${i}`)).join(""));
  const leadFile = fx.sessionFile("h5-lead.jsonl", sentMarker("d1", cname(s, "frontend"), WORD));
  await fx.plantedPane("h5-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open({ width: 390, height: 844 });
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  await view.scrollIntoViewIfNeeded(); // reachable: the reader can scroll to it
  // the tool group toggle is a touch target of at least 44 px
  const tools = view.locator('[data-testid^="conv-tools-"]');
  await tools.first().waitFor({ state: "visible", timeout: 20_000 });
  const toggle = await tools.first().boundingBox();
  assert.ok(toggle !== null && toggle.height >= 44, `the tool toggle is at least 44 px high: ${JSON.stringify(toggle)}`);
  // the "New messages" pill (it shows when a line arrives while the reader is scrolled up). [lc74] the scroller of the drawer is its body
  await page.getByTestId("room-drawer-body").evaluate((el) => { el.scrollTop = 0; });
  await sleep(200);
  appendFileSync(workerFile, asstLine("a line that arrives while the reader is up"));
  await waitUntil("the new messages pill", async () => await page.getByTestId("conv-new").count() > 0, 15_000);
  const pill = await page.getByTestId("conv-new").boundingBox();
  assert.ok(pill !== null && pill.height >= 44, `the new messages pill is at least 44 px high: ${JSON.stringify(pill)}`);
  // the Messages page at 390: no horizontal overflow (the message holds a 3 KB unbroken word)
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("msg-filter-all").click(); // a phone starts on the agent list [lc85 D4]
  await waitUntil("the row of the message", async () => await page.locator('[data-testid^="msg-row-"]').count() >= 1, 30_000);
  const over = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(over.sw <= over.iw + 1, `no horizontal overflow on the Messages page: ${JSON.stringify(over)}`);
  const rowBox = await page.locator('[data-testid^="msg-row-"]').last().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, width: r.width, bottom: r.bottom }; });
  assert.ok(rowBox.right <= over.iw + 1, `the Messages row stays inside the phone viewport: ${JSON.stringify(rowBox)}`);
  await clean(page, problems, log);
});
