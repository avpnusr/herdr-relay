// E2E for the Work timeline page [lc54 E1] (spec docs/superpowers/specs/2026-12-16-work-timeline-design.md, plan docs/superpowers/plans/2026-12-16-work-timeline.md, Task E1).
// Real app, real chromium, a THROWAWAY herdr session. The pi session files are PLANTED under the harness's temp HOME (<h.home>/.pi/agent/sessions): the real ~/.pi is never read or written.
// The planted content is invented (names, times, costs). The alert markers come from the server's own alert path (a blocked lead of a throwaway session), never from a file.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, rawClient, sleep, startHarness, waitUntil, type E2EPage, type Harness, type Throwaway } from "./harness.ts";

const OUT = "/tmp/uilook/out";
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 800 };

interface Bar { s: number; e: number; n: number; usd: number; model?: string; delegated?: true; cancelled?: true }
interface Lane { group: string; role: string; plain?: true; bars: Bar[]; marks: { ts: number; kind: string }[] }
interface Answer { from: number; to: number; partial: boolean; reading: boolean; skipped: number; lanes: Lane[]; links: { a: number; as: number; b: number; bs: number }[] }

let h: Harness;
const contexts: BrowserContext[] = [];
const sessionsRoot = (): string => join(h.home, ".pi", "agent", "sessions");

before(async () => {
  // a pushSubject: without it the notifier does not exist at all and no alert row (no marker) could ever be recorded.
  // "Right away" (alertDelay 0): the default 2 min delay would outlast the test.
  h = await startHarness({ config: { pushSubject: "mailto:e2e@example.invalid" }, settingsFile: JSON.stringify({ palette: "dark", alertDelay: "0" }) });
  mkdirSync(OUT, { recursive: true });
  mkdirSync(sessionsRoot(), { recursive: true }); // an empty root: the walk is clean, the answer is not "incomplete"
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the planted pi files -------------------------------------------------------------------------------------------------------------

const iso = (ms: number): string => new Date(ms).toISOString();
const header = (cwd: string, at: number): string => JSON.stringify({ type: "session", version: 3, id: "lc54", timestamp: iso(at), cwd });
const info = (name: string, at: number): string => JSON.stringify({ type: "session_info", name, timestamp: iso(at) });
const user = (at: number): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "user" } });
const tool = (at: number): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "toolResult" } });
const reply = (stop: string, at: number, usd = 0.1, model = "vendor/m"): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", stopReason: stop, model, usage: { cost: { total: usd } } } });
const sent = (id: string, at: number): string => JSON.stringify({ type: "custom", customType: "intercom_sent", timestamp: iso(at), data: { messageId: id, to: "backend" } });
const recv = (id: string, at: number): string => JSON.stringify({ type: "custom_message", customType: "intercom_message", timestamp: iso(at), details: { from: { name: "lead" }, message: { id } } });

/** Writes one fake pi session file (header + lines) under the sessions root. */
const plant = (dir: string, name: string, lines: string[], mtime?: number): string => {
  const d = join(sessionsRoot(), dir);
  mkdirSync(d, { recursive: true });
  const p = join(d, name);
  writeFileSync(p, `${lines.join("\n")}\n`);
  if (mtime !== undefined) utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
};

/** The server's local midnight (the "today" window starts there). */
const localMidnight = (now: number): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
/** The room left today: right after midnight there is almost none, so the planted times shrink with it. */
const roomToday = (): number => Math.max(0, Date.now() - localMidnight(Date.now()) - 30_000);
/** The planted times: seven steps ending 30 s ago, all of them inside today (the span shrinks right after midnight). */
const plantedTimes = (): number[] => {
  const now = Date.now();
  const span = Math.min(6 * 60_000, Math.max(6_000, roomToday()));
  const step = span / 6;
  return Array.from({ length: 7 }, (_, i) => now - 30_000 - span + i * step);
};
/** The range the planted cases use: "today", or "7d" right after midnight (when today is too young for the planted times). */
const plantRange = (): "today" | "7d" => (roomToday() < 10 * 60_000 ? "7d" : "today");

// ---- the pages -------------------------------------------------------------------------------------------------------------------------

const open = async (size = DESKTOP): Promise<E2EPage> => {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return p;
};

/** Opens the timeline page and picks the range the planted times need. */
const openTimeline = async (page: Page): Promise<void> => {
  await page.goto(`${h.url}/#/timeline`);
  await page.getByTestId("timeline-view").waitFor({ timeout: 20_000 });
  if (plantRange() === "7d") {
    await page.getByTestId("timeline-range-7d").click();
    await waitUntil("the 7 days chip", async () => (await page.getByTestId("timeline-range-7d").getAttribute("aria-pressed")) === "true", 10_000);
  }
};

/** The lane labels of the chart (the roles). */
const laneLabels = async (page: Page): Promise<string[]> => (await page.getByTestId("timeline-lane").allTextContents()).map((t) => t.trim());

/** Asks the server for the timeline over a raw socket and waits for an answer that satisfies `ok`. */
const ask = async (range: "today" | "7d" | "30d", ok: (a: Answer) => boolean = () => true, timeout = 45_000): Promise<Answer> => {
  const c = await rawClient(h);
  try {
    let seen = 0;
    let last: Answer | undefined;
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      c.send({ t: "timeline.get", range });
      await waitUntil("a timeline answer", () => c.msgs.filter((x) => x.t === "timeline").length > seen, 5_000).catch(() => {});
      const frames = c.msgs.filter((x) => x.t === "timeline");
      if (frames.length > seen) {
        seen = frames.length;
        const { t: _t, ...answer } = frames.at(-1) as unknown as Answer & { t: string };
        last = answer;
        if (ok(answer)) return answer;
      }
      await sleep(400); // the server allows 4 asks per second
    }
    throw new Error(`no answer satisfied the condition: ${JSON.stringify(last)}`);
  } finally {
    c.close();
  }
};

// ---- the alert path (the markers) ------------------------------------------------------------------------------------------------------

/** Reports the pane's agent state (a lead pane: it has no herdr name), like the pi herdr extension does. */
const report = (t: Throwaway, state: "working" | "idle" | "blocked"): void => {
  t.herdr("pane", "report-agent", t.pane, "--source", "e2e-timeline", "--agent", "pi", "--state", state);
};

/** What the app's own tree says about the pane (the notifier reads the same tree). */
const paneStatus = async (session: string, pane: string): Promise<string | undefined> => {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session });
    let status: string | undefined;
    await waitUntil("the app's tree", () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { panes?: Record<string, { status?: string }> } } | undefined;
      status = m?.tree?.panes?.[pane]?.status;
      return status !== undefined;
    }, 20_000);
    return status;
  } finally {
    c.close();
  }
};

/** "working" and waits until the app's tree carries it: a status seen for the first time is the baseline, not a transition. */
const startWorking = async (t: Throwaway): Promise<void> => {
  report(t, "working");
  await waitUntil("the tree to show the working pane", async () => (await paneStatus(t.name, t.pane)) === "working", 20_000);
};

/** Waits until the app's session list knows the session (the notifier's baseline). */
const waitListed = async (page: Page, name: string): Promise<void> => {
  await waitUntil(`the app to list ${name}`, async () => (await page.locator(`[data-testid="session-row"][data-session="${name}"]`).count()) > 0, 30_000);
};

/** The URL of the harness session's tab (a page with the sidebar open). */
const tabUrlOf = (t: Throwaway): string => `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`;

// ---- the cases --------------------------------------------------------------------------------------------------------------------------

test("timeline (a): an empty root: the empty notice, a sidebar row without a count, the old #/activity bookmark opens Highlights", async () => {
  const { page, problems } = await open();
  await page.goto(`${h.url}/#/timeline`);
  await page.getByTestId("timeline-view").waitFor({ timeout: 20_000 });
  await page.getByTestId("timeline-empty").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await page.getByTestId("timeline-bar").count(), 0, "no bars without work");
  const row = (await page.getByTestId("timeline-open").innerText()).trim();
  assert.equal(row, "Activity", `the sidebar row shows "${row}"`); // [lc67 C2-T0] the row is "Activity" now
  assert.ok(!/\d/.test(row), "the sidebar row carries a count");
  assert.equal(await page.getByTestId("drawer-dot").count(), 0, "the drawer dot is gone");
  assert.equal(await page.getByTestId("activity-open").count(), 0, "the old activity row is gone");

  // the old bookmark opens the Activity page's Highlights (the URL stays #/activity)
  await page.goto(`${h.url}/#/activity`);
  await page.getByTestId("activity-page").waitFor({ timeout: 20_000 });
  assert.equal(await page.getByTestId("timeline-view").count(), 0, "#/activity opens Highlights, not the Timeline view");
  assert.equal(await page.getByTestId("activity-tab-highlights").getAttribute("aria-pressed"), "true", "Highlights is the default view");
  assert.equal(await page.getByTestId("activity-view").count(), 0, "the feed view is gone");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

test("timeline (b): the planted lanes, the bars, the handoff, the cancelled bar and the card", async () => {
  const t = plantedTimes();
  plant("tl", "lc54-lead.jsonl", [header("/tmp/tl", t[0]), info("tl.lead", t[0]), user(t[0]), reply("toolUse", t[1]), sent("m-1", t[2]), reply("stop", t[3])]);
  plant("tl", "lc54-backend.jsonl", [header("/tmp/tl", t[0]), info("tl.backend", t[0]), recv("m-1", t[3]), tool(t[4]), reply("aborted", t[5])]);
  plant("plain", "lc54-plain.jsonl", [header("/tmp/lc54-plain", t[0]), user(t[0]), reply("stop", t[1])]);
  await sleep(6500); // the scanner caches its result for 5 s

  const { page, problems } = await open();
  await openTimeline(page);
  await page.getByTestId("timeline-bar").first().waitFor({ timeout: 30_000 });
  assert.equal(await page.locator('[data-testid="activity-page"] h2').innerText(), "Activity", "the page title is the sidebar's word");
  assert.deepEqual(await laneLabels(page), ["Milo Lead", "Kit Backend developer", "pi"], "the lane labels: persona name and role, the team group first, the plain lane last");
  assert.equal(await page.getByTestId("timeline-bar").count(), 3, "one bar per lane");
  assert.equal(await page.getByTestId("timeline-link").count(), 1, "the handoff has a connector");
  assert.equal(await page.locator('[data-testid="timeline-bar"].tl-bar-cancelled').count(), 1, "the aborted bar");
  assert.equal(await page.locator('[data-testid="timeline-bar"].tl-bar-delegated').count(), 1, "the delegated bar");

  // [lc60] the first picture is fitted to the data and opens at now: the Now line and every bar lie inside the scroll area
  assert.equal(await page.getByTestId("timeline-view").getAttribute("data-zoom"), "1", "minutes of data open at the 1 h floor (G23), not at the 24 h default");
  const box = (await page.getByTestId("timeline-scroll").boundingBox())!;
  const inside = (b: { x: number; width: number } | null): boolean => b !== null && b.x >= box.x - 1 && b.x + b.width <= box.x + box.width + 1;
  const nowBox = await page.getByTestId("timeline-now-line").boundingBox();
  // the line is 2 px wide and sits at the very end of a "last 24 h" range: judge its centre, not a sub-pixel edge
  assert.ok(nowBox !== null && inside({ x: nowBox.x + nowBox.width / 2, width: 0 }), `the Now line is not inside the visible chart (line ${JSON.stringify(nowBox)}, scroll ${JSON.stringify(box)})`);
  for (const bar of await page.getByTestId("timeline-bar").all()) assert.ok(inside(await bar.boundingBox()), "a bar is outside the visible chart on open");

  // a tap on a bar opens the card (the lead's bar: two replies, 0.20 USD)
  await page.locator('[data-testid="timeline-bar"]').first().click();
  await page.getByTestId("timeline-card").waitFor({ state: "visible", timeout: 10_000 });
  const card = await page.getByTestId("timeline-card").innerText();
  assert.match(card, /tl\.lead/, `the card does not name the lane: "${card}"`);
  assert.match(card, /\d+m|\d+s/, `the card has no duration: "${card}"`);
  assert.match(card, /\$0\.20/, `the card has no cost: "${card}"`);

  // the per-lane list for screen readers
  const sr = (await page.getByTestId("timeline-sr").locator("li").allTextContents()).map((s) => s.trim());
  assert.equal(sr.length, 3, "one entry per lane");
  assert.ok(sr.some((s) => s.startsWith("tl.lead:")), `the sr list has no lead lane: ${JSON.stringify(sr)}`);
  assert.ok(sr.some((s) => s.startsWith("tl.backend:")), `the sr list has no backend lane: ${JSON.stringify(sr)}`);
  assert.ok(sr.some((s) => s.startsWith("lc54-plain.pi:")), `the sr list has no plain lane: ${JSON.stringify(sr)}`);

  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
  await page.screenshot({ path: `${OUT}/timeline-desktop.png` });
});

test("timeline (b2): the keyboard: a bar is focusable and Enter opens its card", async () => {
  const { page } = await open();
  await openTimeline(page);
  await page.getByTestId("timeline-bar").first().waitFor({ timeout: 30_000 });
  const bar = page.locator('[data-testid="timeline-bar"]').first();
  await bar.focus();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName);
  assert.equal(focused, "timeline-bar", `the bar is not focusable (the focus stayed on "${focused}")`);
  await page.keyboard.press("Enter");
  await page.getByTestId("timeline-card").waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await page.getByTestId("timeline-card").innerText(), /tl\.lead/, "the card names the lane");
});

test("timeline (c): the range chips switch, and only the wider range shows the older work", async () => {
  const old = Date.now() - 3 * 86_400_000;
  plant("old", "lc54-old.jsonl", [header("/tmp/lc54-old", old), info("old.lane", old), user(old), reply("stop", old + 60_000)], old);
  await sleep(6500); // the scanner caches its result for 5 s

  // the raw answers: today does not have the old work, 7 days does
  const today = await ask("today");
  const week = await ask("7d");
  assert.ok(!today.lanes.some((l) => l.group === "old"), "today must not show the three-day-old work");
  assert.ok(week.lanes.some((l) => l.group === "old"), "7 days must show the three-day-old work");

  const { page, problems } = await open();
  await page.goto(`${h.url}/#/timeline`); // not openTimeline(): right after midnight it picks 7 days, and this is about the default
  await page.getByTestId("timeline-view").waitFor({ timeout: 20_000 });
  assert.equal(await page.getByTestId("timeline-range-today").getAttribute("aria-pressed"), "true", "today is the first range");
  assert.equal(await page.getByTestId("timeline-range-7d").getAttribute("aria-pressed"), "false", "the 7 days chip is not pressed");

  // the wider range: the old lane appears
  await page.getByTestId("timeline-range-7d").click();
  await waitUntil("the 7 days chip", async () => (await page.getByTestId("timeline-range-7d").getAttribute("aria-pressed")) === "true", 10_000);
  await waitUntil("the old lane", async () => (await laneLabels(page)).includes("lane"), 30_000);
  assert.ok((await laneLabels(page)).includes("lane"), "the 7 days range shows the old lane");

  // back to today: the old lane is gone and no late answer is shown under the new chip
  await page.getByTestId("timeline-range-today").click();
  await waitUntil("today without the old lane", async () => {
    const ls = await laneLabels(page);
    return ls.length > 0 && !ls.includes("lane");
  }, 30_000);
  assert.equal(await page.getByTestId("timeline-range-today").getAttribute("aria-pressed"), "true", "the today chip is pressed");
  assert.ok(!(await laneLabels(page)).includes("lane"), "a late answer of the wider range is shown under the today chip");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

test("timeline (d): a hostile name, a symlink and a giant line change nothing", async () => {
  const t = plantedTimes();
  plant("evil", "lc54-evil.jsonl", [header("/tmp/lc54-safe", t[0]), info("evil name<script>", t[0]), user(t[0]), reply("stop", t[1])]);
  symlinkSync(join(sessionsRoot(), "evil", "lc54-evil.jsonl"), join(sessionsRoot(), "evil", "link.jsonl")); // a link is never followed
  const giant = join(sessionsRoot(), "evil", "lc54-giant.jsonl");
  writeFileSync(giant, `${header("/tmp/lc54-safe", t[0])}\n${JSON.stringify({ type: "message", timestamp: iso(t[0]), message: { role: "assistant", stopReason: "stop", usage: { cost: { total: 0.1 } }, pad: "x".repeat(2 * 1024 * 1024) } })}\n`); // a 2 MB line
  await sleep(6500); // the scanner caches its result for 5 s

  const { page, problems } = await open();
  await openTimeline(page);
  await page.getByTestId("timeline-bar").first().waitFor({ timeout: 30_000 });
  const lanes = await laneLabels(page);
  assert.ok(!lanes.some((l) => l.includes("evil")), `the invalid name became a lane: ${JSON.stringify(lanes)}`);
  const text = await page.getByTestId("timeline-view").innerText();
  assert.ok(!text.includes("evil"), "the invalid name reached the page");
  assert.ok(!text.includes("<script"), "the invalid name was injected as text");
  assert.equal(await page.getByTestId("timeline-partial").count(), 0, "one giant line is a counter, not an incomplete answer");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });

  // the server is still alive and still answers
  const answer = await ask("today", (a) => a.lanes.length > 0);
  assert.ok(answer.lanes.length > 0, "the server answers after the hostile files");
  assert.ok(answer.skipped >= 1, "the giant line was counted as skipped");
});

test("timeline (e): the raw ws surface: the 4/s window, a malformed ask and a path-free answer", async () => {
  const c = await rawClient(h);
  try {
    const before = c.msgs.length;
    for (let i = 0; i < 5; i++) c.send({ t: "timeline.get", range: "today" }); // one burst: the first ask opens the 1 s window
    await waitUntil("the refusal of the burst", () => c.msgs.slice(before).some((m) => m.t === "error" && m.ref === "timeline.get"), 20_000);
    const fresh = c.msgs.slice(before);
    assert.equal(fresh.filter((m) => m.t === "error" && m.ref === "timeline.get").length, 1, "exactly one refusal in the burst");
    assert.equal((fresh.find((m) => m.t === "error" && m.ref === "timeline.get") as { code?: string }).code, "limit", "the fifth ask in the window is refused");

    const before2 = c.msgs.length;
    c.send({ t: "timeline.get", range: "90d" }); // a malformed range
    await waitUntil("the refusal of the malformed ask", () => c.msgs.slice(before2).some((m) => m.t === "error"), 10_000);
    const bad = c.msgs.slice(before2).find((m) => m.t === "error") as { code?: string; ref?: string };
    assert.equal(bad.code, "bad_request", "the malformed ask is not refused as a bad request");
    assert.equal(bad.ref, "timeline.get", "the malformed ask is not attributable");
  } finally {
    c.close();
  }

  // the answer: only the whitelisted keys and no path
  const answer = await ask("today");
  assert.deepEqual(Object.keys(answer).sort(), ["from", "lanes", "links", "partial", "reading", "skipped", "to"], "only the seven keys");
  for (const l of answer.lanes) {
    assert.ok(Object.keys(l).every((k) => ["group", "role", "plain", "bars", "marks"].includes(k)), `a lane has the keys ${Object.keys(l).join(",")}`);
    for (const b of l.bars) assert.ok(Object.keys(b).every((k) => ["s", "e", "n", "usd", "model", "delegated", "cancelled"].includes(k)), `a bar has the keys ${Object.keys(b).join(",")}`);
  }
  const json = JSON.stringify(answer);
  assert.ok(!json.includes(h.home), "the answer carries the home path");
  assert.ok(!json.includes("/tmp/lc54"), "the answer carries a planted directory");
  assert.ok(!json.includes("/tmp/tl"), "the answer carries a planted directory");
});

test("timeline (f): a 390 px phone: the group select is there and the page does not overflow", async () => {
  const { page, problems } = await open(PHONE);
  await openTimeline(page);
  await page.getByTestId("timeline-bar").first().waitFor({ timeout: 30_000 });
  assert.equal(await page.getByTestId("timeline-group").count(), 1, "the group select is missing");
  const options = await page.getByTestId("timeline-group").locator("option").allTextContents();
  assert.ok(options.length >= 1, "the group select has no options");
  assert.ok(!options.includes("All"), "a phone shows one group at a time, never All");
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, vw: window.innerWidth }));
  assert.ok(m.sw <= m.cw, `the page overflows horizontally: ${JSON.stringify(m)}`);
  // A short screen: the page scrolls, the chart is never squeezed (its rows would be cut off with no way to reach them).
  await page.setViewportSize({ width: 360, height: 420 });
  const cut = await page.locator(".tl-body").evaluate((e) => e.scrollHeight - e.clientHeight);
  assert.ok(cut <= 1, `the chart cuts off ${cut} px of its rows`);
  await page.setViewportSize(PHONE);
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
  await page.screenshot({ path: `${OUT}/timeline-phone.png` });
});

test("timeline (g): a blocked lead puts a marker on its lane", async () => {
  const t = await h.newSession(); // a fresh session: the recorder's brake is 10 min per (session, pane, kind)
  const times = plantedTimes();
  plant("lead", "lc54-lead.jsonl", [header("/tmp/tl", times[0]), info(`${t.name}.lead`, times[0]), user(times[0]), reply("stop", times[1])]);
  await sleep(6500); // the scanner caches its result for 5 s

  const { page } = await open();
  await page.goto(tabUrlOf(h.session)); // the sidebar lists the sessions: the notifier needs the baseline
  await page.locator(".main .term-wrap").first().waitFor();
  await waitListed(page, t.name);
  await startWorking(t);
  report(t, "blocked");

  const answer = await ask("today", (a) => a.lanes.some((l) => l.group === t.name && l.marks.length > 0), 40_000);
  const lane = answer.lanes.find((l) => l.group === t.name)!;
  assert.equal(lane.role, "lead", "the marker is not on the lead lane");
  assert.ok(lane.marks.some((m) => m.kind === "blocked"), `the lane has no blocked mark: ${JSON.stringify(lane.marks)}`);

  await openTimeline(page);
  await page.getByTestId("timeline-mark").first().waitFor({ timeout: 30_000 });
  assert.equal(await page.locator('[data-testid="timeline-mark"].tl-mark-blocked').count(), 1, "the blocked marker is not drawn");
});

test("timeline (h): usage page: the spend trend shows daily and weekly buckets for the same money", async () => {
  const t = plantedTimes();
  plant("trend", "lc89-trend.jsonl", [header("/tmp/lc89-trend", t[0]), info("trend.lead", t[0]), user(t[0]), reply("stop", t[1], 0.3, "claude-sonnet-5-5"), reply("stop", t[2], 0.2, "claude-sonnet-5-5")]);
  await sleep(6500); // the scanner caches its result for 5 s

  const { page, problems } = await open();
  await page.goto(`${h.url}/#/usage`);
  await page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 30_000 });
  const card = page.getByTestId("usage-agents");
  await card.waitFor({ state: "visible", timeout: 30_000 });
  if (plantRange() === "7d") {
    await card.getByTestId("usage-agents-7d").click();
    await waitUntil("the 7 days range", async () => (await card.getByTestId("usage-agents-7d").getAttribute("aria-pressed")) === "true", 10_000);
  }
  const trend = card.getByTestId("usage-trend");
  await trend.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await trend.getByTestId("usage-trend-day").getAttribute("aria-pressed"), "true", "daily is the first view");
  assert.equal(await trend.getByTestId("usage-trend-week").getAttribute("aria-pressed"), "false", "weekly is not pressed yet");
  const rows = trend.locator(".usage-trend > li");
  const labels = async (): Promise<string[]> => rows.evaluateAll((els) => els.map((e) => (e.querySelector("span")?.textContent ?? "").trim()));
  const amounts = async (): Promise<string[]> => (await trend.locator(".usage-agent-usd").allTextContents()).map((s) => s.trim());
  const total = (usds: string[]): number => usds.reduce((n, s) => { const m = /^\$(\d+\.\d{2})$/.exec(s); return n + (m === null ? 0 : Number(m[1])); }, 0);
  const dayLabels = await labels();
  assert.ok(dayLabels.length > 0, "daily rows");
  for (const l of dayLabels) assert.match(l, /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( part)?$/, `a daily label: ${l}`);
  const dayAmounts = await amounts();
  assert.ok(total(dayAmounts) >= 0.5, `the daily total carries the planted money: ${JSON.stringify(dayAmounts)}`);

  await trend.getByTestId("usage-trend-week").click();
  await waitUntil("the weekly view", async () => (await trend.getByTestId("usage-trend-week").getAttribute("aria-pressed")) === "true", 10_000);
  assert.equal(await trend.getByTestId("usage-trend-day").getAttribute("aria-pressed"), "false", "daily is no longer pressed");
  const weekLabels = await labels();
  assert.ok(weekLabels.length > 0, "weekly rows");
  for (const l of weekLabels) assert.match(l, /^Week of \d{1,2} [A-Z][a-z]{2}( part)?$/, `a weekly label: ${l}`);
  const weekAmounts = await amounts();
  assert.ok(Math.abs(total(weekAmounts) - total(dayAmounts)) < 0.001, `the weekly view shows the same money: day ${JSON.stringify(dayAmounts)}, week ${JSON.stringify(weekAmounts)}`);
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

test("timeline (i): usage page: the spend split lists the planted provider and model, and unnamed spend is Unattributed", async () => {
  const t = plantedTimes();
  const attributed = (at: number, usd: number): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", stopReason: "stop", provider: "claude-bridge", model: "claude-sonnet-5-5", usage: { cost: { total: usd } } } });
  plant("splitp", "lc89-split-provider.jsonl", [header("/tmp/lc89-split", t[0]), info("splitp.lead", t[0]), user(t[0]), attributed(t[1], 0.3)]);
  // a model without a provider: none of its money is attributed
  plant("splitn", "lc89-split-none.jsonl", [header("/tmp/lc89-split-none", t[0]), info("splitn.lead", t[0]), user(t[0]), reply("stop", t[1], 0.25, "vendor/m")]);
  await sleep(6500); // the scanner caches its result for 5 s

  const { page, problems } = await open();
  await page.goto(`${h.url}/#/usage`);
  await page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 30_000 });
  const card = page.getByTestId("usage-agents");
  await card.waitFor({ state: "visible", timeout: 30_000 });
  if (plantRange() === "7d") {
    await card.getByTestId("usage-agents-7d").click();
    await waitUntil("the 7 days range", async () => (await card.getByTestId("usage-agents-7d").getAttribute("aria-pressed")) === "true", 10_000);
  }
  const split = card.getByTestId("usage-split");
  await split.waitFor({ state: "visible", timeout: 30_000 });
  const prov = split.getByTestId("usage-split-provider");
  const model = split.getByTestId("usage-split-model");
  await prov.waitFor({ state: "visible", timeout: 10_000 });
  const provText = (await prov.innerText()).replace(/\s+/g, " ");
  assert.match(provText, /claude-bridge \$0\.30/, `the planted provider is listed with its money: ${provText}`);
  const modelText = (await model.innerText()).replace(/\s+/g, " ");
  assert.match(modelText, /claude-sonnet-5-5 \$0\.30/, `the planted model is listed with its money: ${modelText}`);
  for (const [name, group] of [["provider", prov], ["model", model]] as const) {
    const row = group.locator("li", { hasText: "Unattributed" });
    assert.equal(await row.count(), 1, `the ${name} group has one Unattributed row`);
    const text = (await row.innerText()).replace(/\s+/g, " ");
    assert.match(text, /Unattributed no provider and model recorded \$(\d+\.\d{2})/, `the ${name} Unattributed row names its reason and money: ${text}`);
    assert.ok(Number(/ \$(\d+\.\d{2})$/.exec(text)![1]) >= 0.25, `the ${name} Unattributed row includes the planted unnamed spend: ${text}`);
  }
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});
