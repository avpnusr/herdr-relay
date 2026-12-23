// E2E of the owner's ask [lc67 p5 T9]: the lead asks the owner a question, the Team Room shows it with its options,
// a tap sends the option to the lead pane, the log (or the owner) can take the ask away.
// The fixture is tests/e2e/roomaskfixture.ts + tests/e2e/roomteamfixture.ts (the team, the planted queue log, the team's state.json).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, rawClient, sleep, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askClearLine, askLine, clean, contexts, open, openRoom, plantQueue, queueDir } from "./roomteamfixture.ts";
import { askTeam, hero, options, paneScreen, waitAsk, waitNoAsk } from "./roomaskfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

// ---- 1: the ask in the hero -----------------------------------------------------------------------------------------------------

test("roomask (1): an ask with three options shows 'Needs your answer' and a button per option", async () => {
  const t = await askTeam(h, fx);
  const now = Date.now();
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres", "Use SQLite", "Ask the owner"], "p5-db", now)]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  const text = await hero(page).innerText();
  assert.match(text, /Needs your answer/, "the hero says that it waits for an answer");
  assert.match(text, /Which database should the release use\?/, "the question is shown");
  await waitUntil("three option buttons", async () => (await options(page).count()) === 3, 20_000);
  assert.deepEqual((await options(page).allInnerTexts()).map((s) => s.trim()), ["Use Postgres", "Use SQLite", "Ask the owner"], "the options are the lead's own texts, in order");
  assert.equal(await hero(page).getAttribute("aria-label"), "Needs your answer", "the hero announces that it waits for an answer");
  // [lc90] the banner carries the question; the summary neither repeats it nor counts the decision
  const briefing = page.getByTestId("room-briefing");
  await briefing.waitFor({ state: "visible", timeout: 20_000 });
  const briefText = await briefing.innerText();
  assert.ok(!briefText.includes("Which database should the release use?"), "the summary does not repeat the question the banner carries");
  assert.doesNotMatch(briefText, /\b\d+ decisions? waiting for you\b/, "the summary does not count the decision beside the banner");
  await clean(page, problems, log);
});

// ---- 1b: the lead's agent name does not matter (the server) ----------------------------------------------------------------------

test("roomask (1b): the ask is live whatever the lead's agent is called", async () => {
  const t = await askTeam(h, fx, { leadName: "chief" }); // the lead's agent is named, and NOT "lead"
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const c = await rawClient(h);
  try {
    c.send({ t: "queue.get", session: t.s.name });
    await waitUntil("the queue answer", () => c.msgs.some((m) => m.t === "queue"), 20_000);
    const q = c.msgs.filter((m) => m.t === "queue").at(-1) as { asks?: unknown[] };
    assert.equal((q.asks ?? []).length, 1, "the ask is live: the lead is the RECORDED pane, not a pane named lead");
  } finally {
    c.close();
  }
});

// ---- 2: a tap sends the option to the lead --------------------------------------------------------------------------------------

test("roomask (2): tapping an option sends 'Answer to <task>: <option>' to the lead pane and the item disappears", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres", "Use SQLite"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  // [lc74 fx6] a tap right after the big card switched to another item is ignored for 600 ms: the option is only tappable after that
  await sleep(700);
  await options(page).nth(1).click(); // "Use SQLite"
  await waitUntil("the answer in the lead pane", () => paneScreen(t, t.lead.pane).includes("Answer to p5-db: Use SQLite"), 30_000);
  const screen = paneScreen(t, t.lead.pane);
  assert.ok(screen.includes("Answer to p5-db: Use SQLite"), `the lead pane received the answer: ${JSON.stringify(screen.slice(-160))}`);
  assert.ok(!screen.includes("Use Postgres"), "the lead pane received exactly the tapped option");
  await waitNoAsk(page); // the answered ask is gone
  await clean(page, problems, log);
});

// ---- 3: a reload keeps the ask --------------------------------------------------------------------------------------------------

test("roomask (3): a reload keeps the ask: it is still there for the owner", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitAsk(page, "Which database should the release use?");
  await waitUntil("the option is still there", async () => (await options(page).count()) === 1, 20_000);
  await clean(page, problems, log);
});

// ---- 4: a question without a question mark ---------------------------------------------------------------------------------------

test("roomask (4): a question without a question mark is shown too", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Choose the database for the release", ["Postgres", "SQLite"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Choose the database for the release");
  assert.match(await hero(page).innerText(), /Needs your answer/, "it is an ask, question mark or not");
  await clean(page, problems, log);
});

// ---- 6: an askclear line takes the ask away --------------------------------------------------------------------------------------

test("roomask (6): an askclear line takes the ask away", async () => {
  const t = await askTeam(h, fx);
  const now = Date.now();
  const ask = askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", now);
  plantQueue(h, t, [ask]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  plantQueue(h, t, [ask, askClearLine(t, "p5-db")]);
  await waitNoAsk(page);
  await clean(page, problems, log);
});

// ---- 7: only the lead may ask (the real CLI) ------------------------------------------------------------------------------------

test("roomask (7): the real CLI: a worker pane may not ask the owner, the lead may", async () => {
  const t = await askTeam(h, fx);
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const inst = spawnSync("bash", [join(repo, "deploy", "queue", "install.sh")], {
    env: { HOME: h.home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
    encoding: "utf8",
  });
  assert.equal(inst.status, 0, `the CLI installs into the harness home: ${inst.stderr.slice(0, 300)}`);
  const cli = join(h.home, ".local", "bin", "herdr-queue");
  const env = { HOME: h.home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HERDR_SESSION: t.s.name };
  // a worker of the team: refused, and nothing is written
  const w = spawnSync(cli, ["ask", "Which database should the release use?"], { env: { ...env, HERDR_PANE_ID: t.worker.pane }, cwd: t.proj, encoding: "utf8" });
  assert.equal(w.status, 1, "a worker may not ask the owner");
  assert.match(`${w.stdout}${w.stderr}`, /only the lead may ask the owner/, "the CLI says why");
  assert.equal(existsSync(join(queueDir(h), `${t.s.name}.jsonl`)), false, "the refused ask wrote nothing");
  // the lead: the CLI writes the ask and the Room shows it
  const l = spawnSync(cli, ["ask", "Which database should the release use?", "--option", "Use Postgres", "--option", "Use SQLite"], {
    env: { ...env, HERDR_PANE_ID: t.lead.pane }, cwd: t.proj, encoding: "utf8",
  });
  assert.equal(l.status, 0, `the lead may ask: ${l.stderr.slice(0, 300)}`);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  await waitUntil("the options", async () => (await options(page).count()) === 2, 20_000);
  await clean(page, problems, log);
});

// ---- 11: the owner takes the ask away by answering or by the lead working ------------------------------------------------------

test("roomask (11): the owner's answer into the lead pane takes the ask away", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  // the owner's own reply into the lead pane (the composer of the hero): the server counts it as the owner typed
  const box = page.getByTestId("room-hero-reply");
  await box.waitFor({ state: "visible", timeout: 20_000 });
  await box.fill("Use Postgres");
  await page.getByTestId("room-hero-send").click();
  await waitNoAsk(page);
  await clean(page, problems, log);
});

test("roomask (11b): a lead that starts working 15 s after the ask does NOT take the ask away", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, "Which database should the release use?");
  await sleep(15_000); // the lead works long after the ask
  fx.markWithSession(t.s, t.lead.pane, "working", t.leadFile); // the lead starts working
  await fx.treeOf(t.lead.pane, "working", t.s); // the app's tree really shows the lead as working
  await sleep(12_000); // the server had time to answer twice (the queue is polled every 5 s)
  assert.match(await hero(page).innerText(), /Which database should the release use\?/, "the ask is still there: a working lead does not clear it");
  await clean(page, problems, log);
});

// ---- 8: one waiting ask, one mention on the Room page ---------------------------------------------------------------------------

test("roomask (8): the question of one waiting ask appears exactly once on the Room page", async () => {
  const t = await askTeam(h, fx);
  const question = "Which database should the release use?";
  plantQueue(h, t, [askLine(t, question, ["Use Postgres", "Use SQLite"], "p5-once", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitAsk(page, question);
  const roomText = await page.getByTestId("room-page").innerText();
  const hits = roomText.split(question).length - 1;
  assert.equal(hits, 1, `the question appears exactly once on the Room page (${hits}): ${JSON.stringify(roomText)}`);
  assert.ok((await hero(page).innerText()).includes(question), "the banner carries the question");
  const briefText = await page.getByTestId("room-briefing").innerText();
  assert.ok(!briefText.includes(question), "the summary does not repeat the question");
  await clean(page, problems, log);
});
