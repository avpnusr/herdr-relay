// E2E for the Ideas view (spec docs/superpowers/specs/2026-12-05-ideas-view-design.md).
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*), each test with its own session. The harness app runs with HOME = h.home, so its ideas dir is
// <h.home>/.local/share/herdr-webui/ideas; the command is installed into THAT home only (never the real one: asserted below, and a listing of the real paths must be unchanged).
// Budget: idea writes from the page and from raw clients share ONE per-login limiter (2/s, 30/min); the UI steps are slow enough, case (h) is the one that bursts on purpose.
// The command's writes (herdr-ideas) go straight to the file and never touch that limiter.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { guardStreamsDroppable, openPage, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness, type RawClient, type Throwaway, type WsLog } from "./harness.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REAL_PATHS = [join(homedir(), ".local", "share", "herdr-webui", "ideas"), join(homedir(), ".local", "bin", "herdr-ideas"), join(homedir(), ".pi", "agent", "skills", "herdr-ideas")];
const realBefore = REAL_PATHS.map((p) => existsSync(p));

let h: Harness;
let wrapper = "";
let dataDir = "";
before(async () => {
  assert.ok(h === undefined);
  h = await startHarness();
  // the install goes ONLY into the harness home, which must be a temp dir
  assert.ok(h.home.startsWith(`${tmpdir()}/`), `the harness home ${h.home} is not under ${tmpdir()}: refusing to install`);
  assert.notEqual(h.home, homedir());
  const r = spawnSync("bash", [join(REPO, "deploy", "ideas", "install.sh")], { env: { HOME: h.home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, cwd: h.home, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  wrapper = join(h.home, ".local", "bin", "herdr-ideas");
  dataDir = join(h.home, ".local", "share", "herdr-webui", "ideas");
});
after(async () => {
  await h?.stop();
  // nothing was written outside the harness home: the REAL paths are exactly as before (they did not exist)
  assert.deepEqual(REAL_PATHS.map((p) => existsSync(p)), realBefore, "the real home was touched");
});
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

// ---- helpers ------------------------------------------------------------------------------------------------------------------

/** The command, as an agent in a pane of `session` would run it (an environment that points everywhere else). */
const cmd = (session: string, ...args: string[]) =>
  spawnSync(wrapper, args, { env: { PATH: "/usr/bin:/bin", HERDR_SESSION: session, XDG_DATA_HOME: "/nonexistent-xdg", HOME: "/nonexistent-home" }, encoding: "utf8" });
const fileOf = (session: string): string => join(dataDir, `${session}.jsonl`);
const route = (session: string): string => `${h.url}/#/s/${encodeURIComponent(session)}/ideas`;
const marker = (tag: string): string => `IDEA-E2E-${tag}-${Math.random().toString(36).slice(2, 8)}`;

async function session(): Promise<Throwaway> { return h.newSession(); }

async function open(name: string, size = { width: 1100, height: 900 }) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  await p.page.goto(route(name));
  await p.page.getByTestId("ideas-view").waitFor({ timeout: 30_000 });
  return { ...p, log, consoleText };
}
const rows = (page: Page) => page.getByTestId("idea-row");
const chip = (page: Page) => page.getByTestId("nav-ideas");
/** The count badge of the sidebar entry (the old chip text was "Ideas · 1"; the badge carries the number alone, "" when there is none). */
const chipText = async (page: Page) => (await page.getByTestId("nav-ideas-count").innerText().catch(() => "")).trim();
const rowWith = (page: Page, text: string): Locator => rows(page).filter({ hasText: text });
const groupRow = (page: Page, title: string): Locator => page.locator("section.ideas-group").filter({ has: page.locator("h3", { hasText: title }) }).getByTestId("idea-row");
const waitRow = (page: Page, text: string, timeout = 10_000) => waitUntil(`a row with "${text}"`, async () => (await rowWith(page, text).count()) > 0, timeout);
/** Opens a row's detail unless it is open already (a status change keeps the row open: a blind click would close it). */
async function openRow(page: Page, text: string): Promise<void> {
  const head = rowWith(page, text).locator(".idea-head");
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
}
const idOfRow = (loc: Locator) => loc.first().getAttribute("data-id").then((v) => v!);
const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const received = (log: WsLog, t: string) => log.received.filter((m) => m.t === t);
async function add(page: Page, kind: string, text: string): Promise<void> {
  await page.getByTestId("ideas-add").click();
  await page.getByTestId("idea-dialog").waitFor();
  await page.getByTestId(`idea-kind-${kind}`).click();
  await page.getByTestId("idea-text").fill(text);
  await page.getByTestId("idea-add").click();
  await page.getByTestId("idea-dialog").waitFor({ state: "detached" });
}
const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  document.dispatchEvent(new Event("visibilitychange"));
});
const show = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  document.dispatchEvent(new Event("visibilitychange"));
});
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });

// ---- a: the view and the Add dialog -------------------------------------------------------------------------------------------

test("ideas (a): the ideas route highlights the sidebar entry and no tab; Add makes a row with `you` and the entry counts it", async () => {
  const t = await session();
  const { page } = await open(t.name);
  assert.equal(await chip(page).getAttribute("aria-current"), "page", "the sidebar entry is highlighted");
  assert.equal(await page.locator('[data-testid="tab"][aria-current="page"], [data-testid="tab"].active').count(), 0, "no tab is highlighted");
  const text = "um so we should maybe add a dark mode toggle to the settings page you know";
  await add(page, "task", text);
  await waitRow(page, text);
  const row = rowWith(page, text);
  assert.match(await row.locator(".idea-meta").innerText(), /task · you/);
  await waitUntil("the chip count", async () => (await chipText(page)) === "1", 10_000);
  assert.match(await page.getByTestId("ideas-status").innerText(), /^$/, "no status text after the write");
});

// ---- b: a command add arrives live --------------------------------------------------------------------------------------------

test("ideas (b): a command add appears LIVE with `agent`, the chip count follows", async () => {
  const t = await session();
  const { page } = await open(t.name);
  await waitUntil("the empty list", async () => /No ideas yet/.test(await page.locator(".empty").innerText()), 10_000); // "Loading ideas…" comes first
  const text = marker("cmd");
  const r = cmd(t.name, "add", "feature", text);
  assert.equal(r.status, 0, r.stderr);
  await waitRow(page, text, 6000);
  assert.match(await rowWith(page, text).locator(".idea-meta").innerText(), /feature · agent/);
  await waitUntil("the chip count", async () => (await chipText(page)) === "1", 6000);
  assert.equal(cmd(t.name, "add", "second one").status, 0);
  await waitUntil("the chip follows", async () => (await chipText(page)) === "2", 6000);
});

// ---- c: status both ways -------------------------------------------------------------------------------------------------------

test("ideas (c): open -> doing -> done -> open from the UI; a command status with a note shows live", async () => {
  const t = await session();
  const text = marker("status");
  assert.equal(cmd(t.name, "add", "task", text).status, 0);
  const { page } = await open(t.name);
  await waitRow(page, text);
  await openRow(page, text);
  await page.getByTestId("idea-status-doing").click();
  await waitUntil("the row under Doing", async () => (await groupRow(page, "Doing").filter({ hasText: text }).count()) === 1, 10_000);
  await waitUntil("the chip shows ▶1", async () => (await chipText(page)) === "1 ▶1", 10_000);
  // done leaves the main list and shows under the collapsed Done with its count
  await sleep(1100); // the write budget is 2/s
  await openRow(page, text);
  await page.getByTestId("idea-status-done").click();
  await waitUntil("Done (1)", async () => /Done \(1\)/.test(await page.getByTestId("ideas-done").innerText().catch(() => "")), 10_000);
  assert.equal(await rowWith(page, text).count(), 0, "a done item is not in the main list (Done is collapsed)");
  await waitUntil("the chip count drops", async () => (await chipText(page)) === "", 6000);
  await page.getByTestId("ideas-done").click();
  await waitRow(page, text);
  // reopening works
  await sleep(1100);
  await openRow(page, text);
  await page.getByTestId("idea-status-open").click();
  await waitUntil("back in Open", async () => (await groupRow(page, "Open").filter({ hasText: text }).count()) === 1, 10_000);
  // a command status with a note shows live
  const id = await idOfRow(rowWith(page, text));
  const r = cmd(t.name, "status", id, "doing", "--note", "x-note");
  assert.equal(r.status, 0, r.stderr);
  await waitUntil("the note shows live", async () => (await rowWith(page, text).locator(".idea-note").innerText().catch(() => "")) === "x-note", 6000);
  await waitUntil("under Doing again", async () => (await groupRow(page, "Doing").filter({ hasText: text }).count()) === 1, 6000);
});

// ---- d: edit and Remove --------------------------------------------------------------------------------------------------------

test("ideas (d): edit text and Remove (inline confirm) hide the item; the log keeps the text, the command no longer lists it", async () => {
  const t = await session();
  const before = marker("before");
  const after = marker("after");
  assert.equal(cmd(t.name, "add", before).status, 0);
  const { page } = await open(t.name);
  await waitRow(page, before);
  await openRow(page, before);
  await page.getByTestId("idea-edit").click();
  await page.getByTestId("idea-edit-text").fill(after);
  await page.getByTestId("idea-edit-save").click();
  await waitRow(page, after);
  assert.equal(await rowWith(page, before).count(), 0);
  await openRow(page, after);
  await page.getByTestId("idea-remove").click();
  await page.getByTestId("idea-remove-cancel").click(); // Keep: nothing happens
  assert.equal(await rowWith(page, after).count(), 1);
  await page.getByTestId("idea-remove").click();
  await page.getByTestId("idea-remove-confirm").click();
  await waitUntil("the row is gone", async () => (await rowWith(page, after).count()) === 0, 10_000);
  const log = readFileSync(fileOf(t.name), "utf8");
  assert.ok(log.includes(before) && log.includes(after), "the log keeps both texts: Remove hides, it does not purge");
  const list = cmd(t.name, "list", "--all");
  assert.equal(list.status, 0);
  assert.ok(!list.stdout.includes(after) && !list.stdout.includes(before), "the command no longer prints the removed item");
  assert.match(list.stdout, /\(no items\)/);
});

// ---- e: reload and a second page ----------------------------------------------------------------------------------------------------

test("ideas (e): a reload keeps the list; a second page of the same login sees changes live", async () => {
  const t = await session();
  const text = marker("reload");
  const { page } = await open(t.name);
  await add(page, "idea", text);
  await waitRow(page, text);
  await page.reload();
  await page.getByTestId("ideas-view").waitFor();
  await waitRow(page, text);
  const second = await open(t.name);
  await waitRow(second.page, text);
  const live = marker("live");
  await add(page, "later", live);
  await waitRow(second.page, live, 8000);
  assert.match(await rowWith(second.page, live).locator(".idea-meta").innerText(), /later · you/);
});

// ---- f: hidden page and replay ---------------------------------------------------------------------------------------------------------

test("ideas (f): a hidden page unsubscribes and gets nothing; showing it brings the list current; ideas.sub is replayed after a dropped socket", async () => {
  const t = await session();
  const { page, log } = await open(t.name);
  await waitUntil("the first ideas push", () => received(log, "ideas").length > 0, 10_000);
  await hide(page);
  await waitUntil("ideas.unsub", () => sent(log, "ideas.unsub").length > 0, 5000);
  const pushes = received(log, "ideas").length;
  const hiddenText = marker("hidden");
  assert.equal(cmd(t.name, "add", hiddenText).status, 0);
  await sleep(5000); // two watcher polls: a hidden page must not be told
  assert.equal(received(log, "ideas").length, pushes, "no ideas push while hidden");
  assert.equal(await rowWith(page, hiddenText).count(), 0);
  const subs = sent(log, "ideas.sub").length;
  await show(page);
  await waitUntil("ideas.sub again", () => sent(log, "ideas.sub").length > subs, 5000);
  await waitRow(page, hiddenText, 8000);

  // a dropped socket: the reconnect replays ideas.sub and changes arrive again
  const context = await h.browser.newContext({ viewport: { width: 1100, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  const g = await guardStreamsDroppable(context);
  const p2 = await context.newPage();
  p2.setDefaultTimeout(15_000);
  const log2 = trackWs(p2);
  await p2.goto(route(t.name));
  await p2.getByTestId("ideas-view").waitFor();
  await waitRow(p2, hiddenText);
  const before = sent(log2, "ideas.sub").length;
  g.drop();
  await waitUntil("ideas.sub replayed after the reconnect", () => sent(log2, "ideas.sub").length > before, 30_000);
  const after = marker("after-drop");
  assert.equal(cmd(t.name, "add", after).status, 0);
  await waitRow(p2, after, 10_000);
});

// ---- g: hostile files ----------------------------------------------------------------------------------------------------------------

test("ideas (g): a hostile file shows the sane items without an escape byte; a 2.5 MiB file shows the too-large state (never an empty list) and compact repairs it", async () => {
  const a = await session();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const good = JSON.stringify({ op: "add", v: 1, id: "aaaa0001", kind: "idea", text: "sane item", by: "web", ts: 1000 }) + "\n";
  const nasty = JSON.stringify({ op: "add", v: 1, id: "aaaa0002", kind: "task", text: "pre \u001b]52;c;x\u0007 \u001b[2J mid \u007f c1\u0085 end ‮ rlo", by: "cli", ts: 1001 }) + "\n";
  writeFileSync(fileOf(a.name), good + "this is not json\n" + '{"op":"add","v":1}\n' + nasty + '{"op":"add","v":1,"id":"aaaa0003","kind":"idea","text":"unterminated","by":"web","ts":1002}', { mode: 0o600 });
  const pa = await open(a.name);
  await waitRow(pa.page, "sane item");
  await waitRow(pa.page, "pre");
  assert.equal(await rowWith(pa.page, "unterminated").count(), 0, "an unterminated last line is not applied");
  const dom = await pa.page.evaluate(() => document.body.innerText + document.body.innerHTML);
  assert.equal(/[\u001b\u007f\u0085‮]/.test(dom), false, "no escape, DEL, C1 or bidi-override character in the page");
  assert.match(await pa.page.locator(".hint", { hasText: "damaged" }).innerText(), /2 damaged lines were skipped/);

  // 2.5 MiB for another running session
  const b = await session();
  const survivor = JSON.stringify({ op: "add", v: 1, id: "bbbb0001", kind: "feature", text: "the survivor", by: "web", ts: 2000 }) + "\n";
  const filler = (JSON.stringify({ op: "status", v: 1, id: "bbbb0001", note: "n".repeat(150), by: "web", ts: 3000 }) + "\n").repeat(Math.ceil((2.5 * 1024 * 1024) / 200));
  writeFileSync(fileOf(b.name), survivor + filler, { mode: 0o600 });
  const pb = await open(b.name);
  await waitUntil("the too-large banner", async () => /The list is too large/.test(await pb.page.locator(".banner").first().innerText().catch(() => "")), 15_000);
  assert.equal(await pb.page.locator(".empty").count(), 0, "never an empty-list message for a too-large file");
  await pb.page.getByTestId("ideas-add").click(); // the page keeps working
  await pb.page.getByTestId("idea-dialog").waitFor();
  await pb.page.getByTestId("idea-cancel").click();
  assert.equal(await chip(pb.page).count(), 1, "the sidebar entry is still there");
  const r = cmd(b.name, "compact", "--session", b.name);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "compacted: 1 live, 0 done kept\n");
  await waitRow(pb.page, "the survivor", 10_000);
  assert.equal(await pb.page.locator(".banner").count(), 0, "the banner is gone after the repair");
});

// ---- h: raw client -------------------------------------------------------------------------------------------------------------------

test("ideas (h): a session that is not running -> not_found with the ideas ref; a third write inside one second -> limit; ideas.set with two fields -> bad_request", async () => {
  const t = await session();
  const c = await rawClient(h);
  raws.push(c);
  const errors = () => c.msgs.filter((m) => m.t === "error");
  const ghost = `${t.name.slice(0, t.name.length - 4)}gone`;
  c.send({ t: "ideas.sub", session: ghost });
  await waitUntil("not_found for sub", () => errors().some((e) => e.ref === `ideas:${ghost}`), 10_000);
  assert.equal(errors().find((e) => e.ref === `ideas:${ghost}`)!.code, "not_found");
  await sleep(1100);
  c.send({ t: "ideas.add", session: ghost, kind: "idea", text: "x" });
  await waitUntil("not_found for add", () => errors().filter((e) => e.ref === `ideas:${ghost}`).length === 2, 10_000);
  assert.equal(errors().filter((e) => e.ref === `ideas:${ghost}`)[1].code, "not_found");
  assert.equal(existsSync(fileOf(ghost)), false, "nothing was written for it");

  // the hub learns of a fresh session by polling: subscribe (no write budget) until the session is usable
  await waitUntil("the session is usable", () => { c.send({ t: "ideas.sub", session: t.name }); return c.msgs.some((m) => m.t === "ideas" && m.session === t.name); }, 20_000);
  c.send({ t: "ideas.unsub", session: t.name });
  // a third write inside one second (a running session: the first two are accepted)
  await sleep(1200);
  c.msgs.length = 0;
  for (let i = 0; i < 3; i++) c.send({ t: "ideas.add", session: t.name, kind: "idea", text: `burst ${i}` });
  await waitUntil("the limit", () => errors().some((e) => e.code === "limit" && e.ref === `ideas:${t.name}`), 10_000);
  assert.equal(errors().filter((e) => e.code === "limit").length, 1, "exactly the third was refused");
  const linesOf = () => (existsSync(fileOf(t.name)) ? readFileSync(fileOf(t.name), "utf8").split("\n").filter(Boolean) : []); // the append may land after the refusal frame
  await waitUntil("the two accepted lines", () => linesOf().length >= 2, 10_000);
  await sleep(500);
  assert.equal(linesOf().length, 2, "exactly two lines were written");

  // two fields in one set: a parse failure, answered bad_request with the session ref
  await sleep(1200);
  c.msgs.length = 0;
  c.send({ t: "ideas.set", session: t.name, id: "abcd1234", status: "done", text: "x" });
  await waitUntil("bad_request", () => errors().some((e) => e.code === "bad_request" && e.ref === `ideas:${t.name}`), 10_000);
});

// ---- i: audit and secrecy -------------------------------------------------------------------------------------------------------------

test("ideas (i): idea_add / idea_set / idea_drop carry fixed fields; no idea text or note in the server log, an error frame or the page console", async () => {
  const t = await session();
  const textMark = marker("text");
  const noteMark = marker("note");
  const editMark = marker("edit");
  const { page, log, consoleText } = await open(t.name);
  await add(page, "task", textMark);
  await waitRow(page, textMark);
  const id = await idOfRow(rowWith(page, textMark));
  const c = await rawClient(h);
  raws.push(c);
  await sleep(1200);
  c.send({ t: "ideas.set", session: t.name, id, note: noteMark });
  await waitUntil("the note is in the page", async () => (await rowWith(page, textMark).locator(".idea-note").innerText().catch(() => "")) === noteMark, 10_000);
  await sleep(1200);
  c.send({ t: "ideas.set", session: t.name, id, text: editMark });
  await waitRow(page, editMark, 10_000);
  await sleep(1200);
  c.send({ t: "ideas.set", session: t.name, id, text: `${editMark}`, status: "done" }); // two fields: refused, the error frame must not echo the text
  await waitUntil("the refusal", () => c.msgs.some((e) => e.t === "error" && e.code === "bad_request"), 10_000);
  await sleep(1200);
  c.send({ t: "ideas.drop", session: t.name, id });
  await waitUntil("the row is gone", async () => (await rowWith(page, editMark).count()) === 0, 10_000);

  const kinds = ["idea_add", "idea_set", "idea_drop"].map((e) => audit(e).filter((o) => o.session === t.name));
  assert.deepEqual(kinds.map((k) => k.length >= 1), [true, true, true], "one audit line of each kind");
  assert.equal(kinds[0][0].kind, "task");
  for (const line of kinds.flat()) {
    for (const k of Object.keys(line)) assert.ok(["event", "browser", "session", "kind", "status"].includes(k), `a fixed field only: ${k}`);
  }
  const everything = [h.serverLog(), JSON.stringify(c.msgs), JSON.stringify(log.received.filter((m) => m.t === "error")), consoleText.join("\n")].join("\n");
  assert.equal(everything.includes(noteMark), false, "the note is in no log, error frame or console line");
  assert.equal(h.serverLog().includes(textMark) || h.serverLog().includes(editMark), false, "the idea text is not in the server log");
  assert.equal(JSON.stringify(c.msgs.filter((m) => m.t === "error")).includes(editMark), false, "an error frame never echoes the text");
  assert.equal(consoleText.join("\n").includes(textMark) || consoleText.join("\n").includes(editMark), false, "nor the page console");
});

// ---- j: priority, title, task and archive ------------------------------------------------------------------------------------------------------

test("ideas (j): the row shows priority, title and task with Updated; an archived idea is found under Archived and can be restored", async () => {
  const t = await session();
  const { page } = await open(t.name);
  const text = marker("archive");
  await page.getByTestId("ideas-add").click();
  await page.getByTestId("idea-dialog").waitFor();
  await page.getByTestId("idea-kind-task").click();
  await page.getByTestId("idea-text").fill(text);
  await page.getByTestId("idea-title").fill("Ship the archive");
  await page.getByTestId("idea-priority").selectOption("high");
  await page.getByTestId("idea-task").fill("T-42");
  await page.getByTestId("idea-add").click();
  await page.getByTestId("idea-dialog").waitFor({ state: "detached" });
  const row = rowWith(page, text);
  await row.waitFor({ state: "visible", timeout: 10_000 });
  const rowText = (await row.innerText()).replace(/\s+/g, " ");
  assert.match(rowText, /task · you/, `the kind and the provenance: ${rowText}`);
  assert.match(rowText, /High priority/, `the priority is on the row: ${rowText}`);
  assert.match(rowText, /Ship the archive/, `the title is on the row: ${rowText}`);
  assert.match(rowText, /Task T-42/, `the linked task is on the row: ${rowText}`);
  assert.match(rowText, /Updated /, `the row carries its update time: ${rowText}`);
  await openRow(page, text);
  await sleep(1100); // the write budget is 2/s
  await page.getByTestId("idea-archive").click();
  const archived = page.getByTestId("ideas-archived");
  await waitUntil("the archived section", async () => /Archived \(1\)/.test(await archived.innerText().catch(() => "")), 10_000);
  assert.equal(await rowWith(page, text).count(), 0, "an archived idea is not in the main list");
  await archived.click();
  await waitRow(page, text);
  const archivedText = (await rowWith(page, text).innerText()).replace(/\s+/g, " ");
  assert.match(archivedText, /Ship the archive/, `the archived row keeps its title: ${archivedText}`);
  assert.match(archivedText, /High priority/, `the archived row keeps its priority: ${archivedText}`);
  await openRow(page, text);
  assert.equal((await page.getByTestId("idea-archive").innerText()).trim(), "Unarchive", "the archived row offers Unarchive");
});
