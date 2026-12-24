// E2E of the "current task" of a card [lc66 A] after the Phase D rewrite [lc67 D4]: the CARD shows the RECORDED assignment (the queue), the lead's confirmed message is only a BRIEF.
// So the lc66 title (the first sentence of the lead's last confirmed message) lives in the DRAWER now, and the card shows the note "Brief from <lead> (not a recorded assignment)".
// The fixture: a throwaway session PER CASE with the planted pi panes (the lead UNNAMED -> the role `lead`, the persona Milo; the workers named `worker0`..`worker4`).
// The planted lines are the EXACT shapes the server's parser reads (tests/e2e/convlines.ts). The files live under the harness home's sessions root (0600) - never the real home.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { cspViolations, openPage, sleep, startHarness, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { openOverview } from "./drawertabs.ts";
import { recvMarker, sentMarker } from "./convlines.ts";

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
/** The drawer of a card: [lc67 D4] the task title of the lead's message lives here. [lc74] it lives in the OVERVIEW tab now. */
async function openDrawer(page: Page, pane: string): Promise<Locator> {
  await card(page, pane).click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 20_000 });
  await openOverview(page);
  return drawer;
}
/** The drawer's task title: it appears when the FEED's message reaches the room (the Overview has no task block until then). */
async function drawerTitle(drawer: Locator): Promise<string> {
  const title = drawer.locator(".r-task strong");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  for (let i = 0; i < 60; i++) {
    const t = (await title.innerText()).trim();
    if (t !== "No current task") return t;
    await sleep(500);
  }
  return (await title.innerText()).trim();
}
/** The box of an element and of its card - ALL IN ONE STEP (the card is laid out in one go). */
const boxIn = (loc: Locator, parentSel: string): Promise<{ child: { right: number; bottom: number }; parent: { right: number; bottom: number } }> =>
  loc.evaluate((el, a) => {
    const p = el.closest(a.parentSel);
    const r = (x: DOMRect) => ({ right: x.right, bottom: x.bottom });
    return { child: r(el.getBoundingClientRect()), parent: p === null ? { right: 0, bottom: 0 } : r(p.getBoundingClientRect()) };
  }, { parentSel });

// ---- (a) the title and its source ---------------------------------------------------------------------------------------------

test("currenttask (a): the lead's confirmed message is a BRIEF on the card and the task title in the drawer", async () => {
  const s = await h.newSession();
  const text = "# lc65-r1: two fixes\n\nlonger text";
  const leadFile = fx.sessionFile("ct1-lead.jsonl", sentMarker("m1", cname(s, "frontend"), text));
  const workerFile = fx.sessionFile("ct1-frontend.jsonl", recvMarker("m1", cname(s, "lead"), text));
  await fx.plantedPane("ct1-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "working", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const el = card(page, worker.pane);
  // [lc67 D4] the card has NO title: the message is a brief, not a recorded assignment
  assert.equal(await el.getByTestId("card-task-title").count(), 0, "the card has no task title without a recorded assignment");
  assert.equal((await el.locator(".r-task-lbl").textContent())?.trim(), "Working", "the card says only that the agent works");
  const note = el.getByTestId("card-task-note");
  await note.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await note.innerText()).trim(), "Last message from Milo: “\u2068lc65-r1: two fixes\u2069”", "the message is only a quote of the lead, no assignment");
  // the drawer: the title of the message and its source
  const drawer = await openDrawer(page, worker.pane);
  const title = drawer.locator(".r-task strong");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await title.innerText()).trim(), "lc65-r1: two fixes", "the title is the heading of the message");
  const src = drawer.getByTestId("drawer-task-src");
  await src.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await src.innerText(), /from Milo/, "the source line names the lead");
  await clean(page, problems, log);
});

// ---- (b) a sentence message ---------------------------------------------------------------------------------------------------

test("currenttask (b): a message without a heading gives its first sentence only", async () => {
  const s = await h.newSession();
  const text = "Please migrate the schema. It is risky and slow.";
  const leadFile = fx.sessionFile("ct2-lead.jsonl", sentMarker("m2", cname(s, "frontend"), text));
  const workerFile = fx.sessionFile("ct2-frontend.jsonl", recvMarker("m2", cname(s, "lead"), text));
  await fx.plantedPane("ct2-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "working", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const drawer = await openDrawer(page, worker.pane);
  const title = drawer.locator(".r-task strong");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await drawerTitle(drawer), "Please migrate the schema", "the title is the first sentence");
  await clean(page, problems, log);
});

// ---- (c) an idle agent --------------------------------------------------------------------------------------------------------

test("currenttask (c): an idle agent has no task: the card is free and the drawer says so", async () => {
  const s = await h.newSession();
  const text = "lc65-r1: two fixes";
  const leadFile = fx.sessionFile("ct3-lead.jsonl", sentMarker("m3", cname(s, "frontend"), text));
  const workerFile = fx.sessionFile("ct3-frontend.jsonl", recvMarker("m3", cname(s, "lead"), text));
  await fx.plantedPane("ct3-lead", "idle", leadFile, s);
  // [lc67] `fresh`: the pane must stay IDLE - a working->idle cycle leaves herdr with a FINISHED agent ("done")
  const worker = await fx.namedPlantedPane("frontend", "idle", workerFile, s, { fresh: true });
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const el = card(page, worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  // [lc76] an idle agent is a roster tile: one status word, no task box at all
  assert.equal(await el.getByTestId("card-task").count(), 0, "an idle agent's tile has no task text");
  assert.equal((await el.getByTestId("tile-status").innerText()).trim(), "Available", "the tile says that the agent is free");
  // the drawer shows the message (so the feed is here), but there is no current task
  const drawer = await openDrawer(page, worker.pane);
  await drawer.getByTestId("drawer-from-lead").waitFor({ state: "visible", timeout: 30_000 });
  // [lc74] the Overview OMITS an empty section: there is no task block and no "No current task" line any more
  assert.equal(await drawer.locator(".r-task").count(), 0, "the Overview has no task block for an idle agent");
  assert.doesNotMatch(await drawer.innerText(), /No current task/, "the Overview does not say 'No current task' any more");
  await clean(page, problems, log);
});

// ---- (d) a hostile title ------------------------------------------------------------------------------------------------------

test("currenttask (d): a hostile title stays text: no element, nothing ran", async () => {
  const s = await h.newSession();
  const text = "<script>window.__pwn=1</script> **x**";
  const leadFile = fx.sessionFile("ct4-lead.jsonl", sentMarker("m4", cname(s, "frontend"), text));
  const workerFile = fx.sessionFile("ct4-frontend.jsonl", recvMarker("m4", cname(s, "lead"), text));
  await fx.plantedPane("ct4-lead", "idle", leadFile, s);
  const worker = await fx.namedPlantedPane("frontend", "working", workerFile, s);
  const { page, problems, log } = await open();
  await openRoom(page, s);
  const drawer = await openDrawer(page, worker.pane);
  const title = drawer.locator(".r-task strong");
  await title.waitFor({ state: "visible", timeout: 30_000 });
  const text2 = await drawerTitle(drawer);
  assert.ok(text2.includes("<script>"), `the title shows the markup as text: ${JSON.stringify(text2)}`);
  assert.ok(!text2.includes("**"), `the marks are gone: ${JSON.stringify(text2)}`);
  assert.equal(await title.locator("script, img, a").count(), 0, "the title is text, not markup");
  assert.equal(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn), undefined, "the markup never ran");
  await clean(page, problems, log);
});

// ---- (e) the layout -----------------------------------------------------------------------------------------------------------

test("currenttask (e): the working cards stand in 'Working now', the task box stays inside the card, no horizontal overflow", async () => {
  const s = await h.newSession();
  const names = ["worker0", "worker1", "worker2", "worker3", "worker4"];
  const text = "W".repeat(3072); // a 3 KB unbroken word: the title is clamped to 90 units
  const leadFile = fx.sessionFile("ct5-lead.jsonl", names.map((n, i) => sentMarker(`m${i}`, cname(s, n), text)).join(""));
  await fx.plantedPane("ct5-lead", "idle", leadFile, s);
  const workers = [];
  for (const [i, n] of names.entries()) {
    const file = fx.sessionFile(`ct5-${n}.jsonl`, recvMarker(`m${i}`, cname(s, "lead"), text));
    workers.push(await fx.namedPlantedPane(n, "working", file, s));
  }
  const { page, problems, log } = await open();
  await openRoom(page, s);
  // [lc67 D4] five WORKING agents: they are the expanded cards of "Working now"; the compact roster is empty
  const now = page.getByTestId("room-now");
  await now.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("five working cards", async () => (await now.locator('[data-testid^="room-card-"]:not([data-testid^="room-card-message-"])').count()) === 5, 20_000);
  // the five workers are the EXPANDED cards of "Working now"; the compact roster holds only the idle lead
  for (const w of workers) {
    assert.equal(await now.getByTestId(`room-card-${w.pane}`).count(), 1, `the working card of ${w.pane} stands in "Working now"`);
    assert.equal(await page.getByTestId("room-roster").getByTestId(`room-card-${w.pane}`).count(), 0, `the working card of ${w.pane} is not a compact card`);
  }
  const el = card(page, workers[0]!.pane);
  await el.getByTestId("card-task").waitFor({ state: "visible", timeout: 30_000 });
  const dense = await boxIn(el.getByTestId("card-task"), '[data-testid^="room-card-"]');
  assert.ok(dense.child.right <= dense.parent.right + 1, `the task box stays inside the card: ${JSON.stringify(dense)}`);
  assert.ok(dense.child.bottom <= dense.parent.bottom + 1, `the task box stays inside the card: ${JSON.stringify(dense)}`);
  const over = await page.evaluate(() => {
    const m = document.querySelector("#room-main") as HTMLElement | null;
    return { sw: m?.scrollWidth ?? 0, cw: m?.clientWidth ?? 0, doc: document.documentElement.scrollWidth, iw: window.innerWidth };
  });
  assert.ok(over.sw <= over.cw + 1, `the room does not scroll sideways: ${JSON.stringify(over)}`);
  assert.ok(over.doc <= over.iw + 1, `no horizontal overflow on the page: ${JSON.stringify(over)}`);
  // the same on a phone (390)
  const phone = await open({ width: 390, height: 844 });
  await openRoom(phone.page, s);
  const pel = card(phone.page, workers[0]!.pane);
  await pel.getByTestId("card-task").waitFor({ state: "visible", timeout: 30_000 });
  const pbox = await boxIn(pel.getByTestId("card-task"), '[data-testid^="room-card-"]');
  assert.ok(pbox.child.right <= pbox.parent.right + 1, `the task box stays inside the card on the phone: ${JSON.stringify(pbox)}`);
  assert.ok(pbox.child.bottom <= pbox.parent.bottom + 1, `the task box stays inside the card on the phone: ${JSON.stringify(pbox)}`);
  const pover = await phone.page.evaluate(() => {
    const m = document.querySelector("#room-main") as HTMLElement | null;
    return { sw: m?.scrollWidth ?? 0, cw: m?.clientWidth ?? 0, doc: document.documentElement.scrollWidth, iw: window.innerWidth };
  });
  assert.ok(pover.sw <= pover.cw + 1, `the room does not scroll sideways on the phone: ${JSON.stringify(pover)}`);
  assert.ok(pover.doc <= pover.iw + 1, `no horizontal overflow on the phone: ${JSON.stringify(pover)}`);
  await clean(phone.page, phone.problems, phone.log);
});
