// E2E of the markdown rendering [lc65 M3]: every message view renders a message as ELEMENTS (strong, code, pre, li) - never as raw marks, never as markup.
// The fixture: a throwaway session PER CASE with the planted pi panes (the lead UNNAMED -> the role `lead`, the persona Milo; the workers named `frontend`/`backend`).
// The planted lines are the EXACT shapes the server's parser reads (tests/e2e/convlines.ts). The files live under the harness home's sessions root (0600) - never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { cspViolations, openPage, openPane, sleep, startHarness, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { openOverview } from "./drawertabs.ts";
import { asstLine, recvMarker, sentMarker, userLine } from "./convlines.ts";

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

async function open(size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems; log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page); // BEFORE the first navigation
  return { page: p.page, problems: p.problems, log };
}
/** The conversation name of a role: `<session>.<role>`. */
const cname = (s: Throwaway, role: string): string => `${s.name}.${role}`;
const roomUrl = (s: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
const messagesUrl = (s: Throwaway): string => `${roomUrl(s)}/messages`;
const card = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`);
/** No console errors, no page errors, no CSP violations, no error frames from the server (the `no_conversation` of an agent without a file is expected). */
async function clean(page: Page, problems: Problems, log: WsLog): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => String(m.code ?? ""));
  assert.deepEqual(errors.filter((c) => c !== "no_conversation"), [], "no error frames from the server");
}
/** The room of the session, with its roster. */
async function openRoom(page: Page, s: Throwaway): Promise<void> {
  await page.goto(roomUrl(s));
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator('[data-testid="room-now"], [data-testid="room-roster"]').first().waitFor({ state: "visible", timeout: 20_000 });
}
/** The text nodes inside an element: a markdown mark must be gone from EVERY one of them. */
const textNodes = (loc: Locator): Promise<string[]> =>
  loc.evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    for (let n = w.nextNode(); n !== null; n = w.nextNode()) out.push(n.textContent ?? "");
    return out;
  });

// ---- the texts -----------------------------------------------------------------------------------------------------------------

/** A message with every kind of markdown the views must render. */
const MD_TEXT = ["**bold** and `code` and *italic*", "", "```js", "const x = 1;", "```", "", "- list", "- one", "- two", "", "# heading"].join("\n");
/** Hostile text: markup, a javascript link and a bold word. */
const HOSTILE = `<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2">[x](javascript:window.__pwn=3) **ok**`;

// ---- 1: the Messages page -------------------------------------------------------------------------------------------------------

test("markdown (1): the Messages page renders the message as elements: strong, code, pre, three list items - no raw marks", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("md1-lead.jsonl", sentMarker("m1", cname(s, "frontend"), MD_TEXT));
  const workerFile = fx.sessionFile("md1-frontend.jsonl", recvMarker("m1", cname(s, "lead"), MD_TEXT));
  await fx.plantedPane("md1-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages").waitFor({ state: "visible", timeout: 30_000 });
  const row = page.locator('[data-testid^="msg-row-"]', { hasText: "bold" });
  await row.waitFor({ state: "visible", timeout: 30_000 });
  const body = row.locator(".r-mv-t");
  await body.waitFor({ state: "visible", timeout: 10_000 });
  // the bold word is an element, the inline code is an element, the fence is a pre, the list has three items
  assert.equal(await body.locator("strong").count(), 1, "the bold word is a strong element");
  assert.equal((await body.locator("strong").first().innerText()).trim(), "bold", "the strong carries the word");
  assert.ok(await body.locator("code").count() >= 1, "the inline code is a code element");
  assert.ok((await body.locator("code").allInnerTexts()).some((t) => t.trim() === "code"), "the code element carries the word");
  assert.equal(await body.locator("pre").count(), 1, "the fenced block is a pre element");
  assert.ok((await body.locator("pre").innerText()).includes("const x = 1;"), "the pre carries the block");
  assert.equal(await body.locator("li").count(), 3, "the list has three items");
  // no raw mark is left in a text node
  const texts = await textNodes(body);
  assert.ok(!texts.some((t) => t.includes("**")), `no bold mark is left: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((t) => t.includes("`")), `no backtick is left: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((t) => /(^|\n)\s*-\s/.test(t)), `no list mark is left: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((t) => /(^|\n)\s*#\s/.test(t)), `no heading mark is left: ${JSON.stringify(texts)}`);
  await clean(page, problems, log);
});

// ---- 2: the drawer's conversation -----------------------------------------------------------------------------------------------

test("markdown (2): the drawer's conversation renders the message, the reply and the prompt as elements", async () => {
  const s = await h.newSession();
  const workerFile = fx.sessionFile("md2-frontend.jsonl",
    recvMarker("m1", cname(s, "lead"), MD_TEXT) + userLine("**x**") + asstLine("- one\n- two\n- three"));
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  await view.waitFor({ state: "visible", timeout: 30_000 });
  // the message from the lead: its bold word is an element
  const msg = view.locator('[data-testid^="conv-msg-"]');
  await msg.first().waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await msg.first().locator("strong").count(), 2, "the row has its label and the bold word"); // the row's own label is a strong too
  const strongs = await msg.first().locator("strong").allInnerTexts();
  assert.ok(strongs.some((t) => t.trim() === "bold"), `the message from the lead has a strong with the word: ${JSON.stringify(strongs)}`);
  // the bubbles: the prompt with **x** and the reply with a list
  const bubbles = view.locator('[data-testid^="conv-bubble-"]');
  await waitUntil("the bubbles of the conversation", async () => await bubbles.count() >= 2, 20_000);
  const withLi = view.locator('[data-testid^="conv-bubble-"]:has(li)');
  await withLi.first().waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await withLi.first().locator("li").count(), 3, "the reply has three list items");
  const withStrong = view.locator('[data-testid^="conv-bubble-"]:has(strong)');
  await withStrong.first().waitFor({ state: "visible", timeout: 20_000 });
  // [lc74] the bubble of an own message carries the label "You" as a strong too: the prompt is a strong element next to it
  const promptStrongs = await withStrong.first().locator("strong").allInnerTexts();
  assert.ok(promptStrongs.some((t) => t.trim() === "x"), `the prompt is a strong element: ${JSON.stringify(promptStrongs)}`);
  await clean(page, problems, log);
});

// ---- 3: the drawer's task title -------------------------------------------------------------------------------------------------

test("markdown (3): the task title is ONE plain line: the marks are gone, the words are there", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("md3-lead.jsonl", sentMarker("m1", cname(s, "frontend"), MD_TEXT));
  const workerFile = fx.sessionFile("md3-frontend.jsonl", recvMarker("m1", cname(s, "lead"), MD_TEXT));
  await fx.plantedPane("md3-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "working", workerFile, s); // [lc66] the task box is on a WORKING card
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // [lc66] the card has no message line any more: its title is the first sentence of the lead's confirmed message
  assert.equal(await card(page, worker.pane).getByTestId("card-from-lead").count(), 0, "the card has no message line");
  // [lc67 D4] the card shows the RECORDED assignment, not the message: the message title lives in the drawer
  assert.equal(await card(page, worker.pane).getByTestId("card-task-title").count(), 0, "the card has no title without a recorded assignment");
  await card(page, worker.pane).click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page); // [lc74] the task title lives in the Overview tab now
  const title = drawer.locator(".r-task strong");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  // the title appears when the FEED's message reaches the room (the Overview has no task block until then)
  for (let i = 0; i < 60; i++) {
    if ((await title.innerText()).trim() !== "No current task") break;
    await sleep(500);
  }
  const text = await title.innerText();
  assert.ok(!text.includes("**") && !text.includes("`"), `the title has no marks: ${JSON.stringify(text)}`);
  assert.ok(text.includes("bold and code"), `the title carries the words: ${JSON.stringify(text)}`);
  assert.ok(!text.includes("\n"), `the title is ONE line: ${JSON.stringify(text)}`);
  await clean(page, problems, log);
});

// ---- 4: the Reply dialog -------------------------------------------------------------------------------------------------------

test("markdown (4): the Reply dialog's last message is rendered: a strong and a list, no raw marks", async () => {
  const file = fx.sessionFile("md4.jsonl", userLine("Q0: q") + asstLine("**Shall I deploy?**\n\n- one\n- two"));
  const pane = await fx.plantedPane("md-4", "blocked", file);
  const { page, problems, log } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await page.locator('[data-testid="pane-reply"]').first().click();
  await page.getByTestId("reply-dialog").waitFor({ state: "visible" });
  const body = page.getByTestId("reply-last-text");
  await body.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await body.locator("strong").count(), 1, "the bold question is a strong element");
  assert.equal((await body.locator("strong").first().innerText()).trim(), "Shall I deploy?", "the strong carries the question");
  assert.equal(await body.locator("li").count(), 2, "the list has two items");
  const texts = await textNodes(body);
  assert.ok(!texts.some((t) => t.includes("**")), `no bold mark is left: ${JSON.stringify(texts)}`);
  await clean(page, problems, log);
});

// ---- 5: hostile text ------------------------------------------------------------------------------------------------------------

test("markdown (5): hostile text stays text: no script, no img, no link, and nothing ran", async () => {
  const s = await h.newSession();
  const leadFile = fx.sessionFile("md5-lead.jsonl", sentMarker("m1", cname(s, "frontend"), HOSTILE));
  const workerFile = fx.sessionFile("md5-frontend.jsonl", recvMarker("m1", cname(s, "lead"), HOSTILE));
  await fx.plantedPane("md5-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  const { page, problems, log } = await open();
  // the Messages page
  await page.goto(messagesUrl(s));
  await page.getByTestId("room-messages").waitFor({ state: "visible", timeout: 30_000 });
  const row = page.locator('[data-testid^="msg-row-"]', { hasText: "script" });
  await row.waitFor({ state: "visible", timeout: 30_000 });
  const body = row.locator(".r-mv-t");
  assert.equal(await body.locator("script, img, a").count(), 0, "no element was created");
  const texts = await textNodes(body);
  assert.ok(texts.some((t) => t.includes("<script>window.__pwn=1</script>")), `the markup is visible as text: ${JSON.stringify(texts)}`);
  assert.ok(texts.some((t) => t.includes("javascript:window.__pwn=3")), `the link is text: ${JSON.stringify(texts)}`);
  assert.equal(await body.locator("strong").count(), 1, "the **ok** is a strong element");
  assert.equal((await body.locator("strong").first().innerText()).trim(), "ok", "the strong carries the word");
  // the drawer's conversation as well
  await openRoom(page, s);
  await card(page, worker.pane).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const view = page.getByTestId("conv-view");
  const msg = view.locator('[data-testid^="conv-msg-"]');
  await msg.first().waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await view.locator("script").count(), 0, "no script was created in the drawer");
  assert.equal(await view.locator("a").count(), 0, "no link was created in the drawer");
  // [lc74] the avatar of a CONFIRMED sender is an element of its own; the hostile text must not create one
  assert.equal(await view.locator('img:not([class="r-conv-av"])').count(), 0, "no image but the avatar was created in the drawer");
  // nothing ran
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn), undefined, "no script ran");
  await clean(page, problems, log);
});

// ---- 6: the layout (the code block scrolls INSIDE) -------------------------------------------------------------------------------

test("markdown (6): a long code line scrolls INSIDE the block: the row stays inside the viewport", async () => {
  const s = await h.newSession();
  const code = `\`\`\`\n${"x".repeat(400)}\n\`\`\``;
  const leadFile = fx.sessionFile("md6-lead.jsonl", sentMarker("m1", cname(s, "frontend"), code));
  const workerFile = fx.sessionFile("md6-frontend.jsonl", recvMarker("m1", cname(s, "lead"), code));
  await fx.plantedPane("md6-lead", "idle", leadFile, s);
  await fx.namedPlantedPane("frontend", "idle", workerFile, s);
  for (const size of [{ width: 1400, height: 900 }, { width: 390, height: 844 }]) {
    const { page, problems, log } = await open(size);
    await page.goto(messagesUrl(s));
    await page.getByTestId("room-messages-view").waitFor({ state: "visible", timeout: 30_000 });
    if (size.width < 600) await page.getByTestId("msg-filter-all").click(); // a phone starts on the agent list [lc85 D4]
    await page.getByTestId("room-messages").waitFor({ state: "visible", timeout: 30_000 });
    const row = page.locator('[data-testid^="msg-row-"]').first();
    await row.waitFor({ state: "visible", timeout: 30_000 });
    const pre = row.locator("pre").first();
    await pre.waitFor({ state: "visible", timeout: 10_000 });
    const m = await pre.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflowX: getComputedStyle(el).overflowX, right: r.right };
    });
    assert.ok(m.scrollWidth > m.clientWidth, `the code line is wider than the box: ${JSON.stringify(m)}`);
    assert.ok(m.overflowX === "auto" || m.overflowX === "scroll", `the block scrolls inside: ${JSON.stringify(m)}`);
    const rowRight = await row.evaluate((el) => el.getBoundingClientRect().right);
    const inner = page.viewportSize()?.width ?? 0;
    assert.ok(rowRight <= inner + 1, `the row stays inside the viewport (right ${rowRight}, viewport ${inner})`);
    const doc = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    assert.ok(doc.scroll <= doc.inner + 1, `the page does not scroll sideways: ${JSON.stringify(doc)}`);
    await clean(page, problems, log);
  }
});
