// [lc89 w1] The missing settings, diagnostics and session items of UI-REV3 §16: previews, two device preferences, more diagnostics rows, the project directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { DEFAULT_QUIET } from "../../src/shared/quiet.ts";
import type { QueueAnswer, QueueWorkerView } from "../../src/shared/queueview.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { queueLine, quotaReadings } from "./diagverdict.ts";
import { alertPreview } from "./snooze.ts";
import { projectDirs } from "./sessions.ts";
import { ANIM_LEVELS, animLevel, longMessages, messagesExpanded, parseAnim, parseLongMessages, setAnimLevel, setLongMessages } from "./room/convprefs.ts";

const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 0, 15, 12, 0);
const awake = { snooze: { until: 0 }, quietHours: DEFAULT_QUIET };

test("alert preview: right away without quiet, the finish waits the delay", () => {
  assert.deepEqual(alertPreview(awake, "0", NOW), ["Lead is blocked on an approval now: an alert right away.", "Lead finishes now and no worker is working: an alert right away."]);
  assert.equal(alertPreview(awake, "5", NOW)[1], "Lead finishes now and no worker is working: an alert after 5 min.");
});

test("alert preview: a snooze and quiet hours drop the alert, judged at the time it would be sent", () => {
  const snoozed = { ...awake, snooze: { until: NOW + 3 * 60_000 } };
  assert.deepEqual(alertPreview(snoozed, "5", NOW), ["Lead is blocked on an approval now: no alert, alerts are snoozed.", "Lead finishes now and no worker is working: an alert after 5 min."]);
  const soon = { snooze: { until: 0 }, quietHours: { on: true, from: 12 * 60 + 2, to: 13 * 60, tz: "UTC" } };
  assert.deepEqual(alertPreview(soon, "5", NOW), ["Lead is blocked on an approval now: an alert right away.", "Lead finishes now and no worker is working: no alert, that is inside quiet hours."]);
});

test("device preferences: animation Off / Calm / Full, long messages folded or expanded; junk is the default", () => {
  assert.deepEqual([...ANIM_LEVELS], ["off", "calm", "full"]);
  assert.equal(parseAnim("loud"), "full");
  assert.equal(parseAnim("calm"), "calm");
  assert.equal(parseLongMessages(null), "folded");
  assert.equal(animLevel.get(), "full");
  setAnimLevel("off");
  assert.equal(animLevel.get(), "off");
  assert.equal(messagesExpanded(), false);
  setLongMessages("open");
  assert.equal(longMessages.get(), "open");
  assert.equal(messagesExpanded(), true);
  setLongMessages("folded");
  setAnimLevel("full");
});

test("the preferences reach the page: the root attribute, CSS that only removes motion, the drawer's long messages, the settings rows", () => {
  assert.match(src("room/convprefs.ts"), /dataset\.anim = /);
  const css = src("base.css");
  const rules = css.split("\n").filter((l) => l.includes("data-anim"));
  assert.ok(rules.some((l) => l.includes('[data-anim="off"]')) && rules.some((l) => l.includes('[data-anim="calm"]')));
  for (const l of rules.filter((x) => x.includes("{"))) assert.match(l, /\{ animation: none !important; \}/, "never adds motion, so reduced motion still wins");
  assert.match(src("room/ConversationView.tsx"), /useState\(show \|\| messagesExpanded\(\)\)/);
  const panel = src("SettingsPanel.tsx");
  for (const id of ["pref-anim", "pref-long"]) assert.ok(panel.includes(`testPrefix="${id}"`), id);
  assert.match(panel, /Control: AlertPreview/);
});

test("quick reply editor: the saved chips as the reply box shows them, only once the server's list is known", () => {
  const ed = src("QuickRepliesEditor.tsx");
  assert.match(ed, /ready && list\.length > 0/);
  assert.match(ed, /data-testid="quick-preview"/);
  assert.match(ed, /<span key=\{t\} class="quick-chip" dir="auto">\{t\}<\/span>/);
});

const usage = (openai: Usage["openai"]): Usage => ({ ollama: { state: "unconfigured" }, claude: { state: "unconfigured" }, ...(openai !== undefined ? { openai } : {}) });

test("diagnostics: OpenAI is a reading like the others; reset windows count 0, stale and missing are none", () => {
  const w = (usedPercent: number, resetsAt = NOW + 1000) => ({ seconds: 3600, usedPercent, resetsAt });
  const ok = { state: "ok" as const, checkedAt: NOW, windows: [w(20), w(70)] };
  assert.deepEqual(quotaReadings(usage(ok), NOW).openai, { percent: 70, moneyLeft: false });
  assert.equal(quotaReadings(usage({ ...ok, windows: [w(90, NOW - 1)] }), NOW).openai?.percent, 0);
  assert.equal(quotaReadings(usage({ ...ok, limitReached: true }), NOW).openai?.percent, 100);
  for (const none of [undefined, { state: "unconfigured" as const }, { ...ok, state: "stale" as const }, { ...ok, windows: [] }, { ...ok, checkedAt: NOW - 3_600_000 }]) assert.equal(quotaReadings(usage(none), NOW).openai, undefined);
  assert.match(src("DiagnosticsTab.tsx"), /<Row label="OpenAI" value=\{pct\(q\.openai\)\} \/>/);
});

test("diagnostics: the worker queue line counts only what the answer holds; no readable answer, no row", () => {
  const w = (over: Partial<QueueWorkerView>): QueueWorkerView => ({ worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...over });
  const a = (over: Partial<QueueAnswer>): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], ...over });
  const running = { id: "1", task: "t", by: "lead" as const, addedAt: 1 };
  assert.equal(queueLine(a({ workers: [w({ running, queuedCount: 2 }), w({ held: true, queuedCount: 1 })] })), "1 sent from the queue, 3 queued, 1 on hold");
  assert.equal(queueLine(a({ workers: [w({ running: { ...running, sentAt: 2, dropped: true } })] })), "0 sent from the queue, 0 queued", "a dropped entry is not counted");
  assert.equal(queueLine(a({ holdAll: true, skipped: 2 })), "0 sent from the queue, 0 queued, all on hold, 2 entries skipped");
  assert.equal(queueLine(a({ state: "none" })), "0 sent from the queue, 0 queued");
  for (const state of ["unknown", "too_large", "container"] as const) assert.equal(queueLine(a({ state })), undefined);
});

test("diagnostics: 'problems now' claims only what the session counts prove", () => {
  const tab = src("DiagnosticsTab.tsx");
  assert.match(tab, /const clear = routes\.length === 0 && conn === "up" && sess\.length > 0 && totals\.blocked === 0 && count\("disconnected"\) \+ count\("incompatible"\) === 0;/);
  assert.match(tab, /No agent is blocked and no session is lost\./);
});

const pane = (paneId: string, cwd: string, agentName?: string): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd, title: "", agent: "pi", status: "idle", ...(agentName !== undefined ? { agentName } : {}) });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "s", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });

test("the session menu calls it the working directory", () => {
  assert.match(src("SessionList.tsx"), /<span>Working directory<\/span>/);
});

test("working directory: the panes' recorded cwd, the lead's first, distinct, bounded, no control or bidi characters", () => {
  assert.deepEqual(projectDirs(undefined), { dirs: [], more: 0 });
  assert.deepEqual(projectDirs(tree(pane("p1", "/w/b", "backend"), pane("p2", "/w/a", "lead"), pane("p3", "/w/b", "tests"), pane("p4", ""))), { dirs: ["/w/a", "/w/b"], more: 0 });
  assert.equal(projectDirs(tree(...[1, 2, 3, 4, 5].map((n) => pane(`p${n}`, `/w/${n}`)))).more, 2);
  const long = projectDirs(tree(pane("p1", `/x‮/${"d".repeat(500)}/end`))).dirs[0]!;
  assert.ok(long.length <= 161 && long.startsWith("…") && long.endsWith("/end") && !long.includes("‮"));
  const list = src("SessionList.tsx");
  assert.match(list, /data-testid="session-dirs"/);
  assert.match(list, /<bdi key=\{d\} class="row-menu-dir">\{d\}<\/bdi>/);
});

test("the expanded default also covers the Conversations list", () => {
  assert.match(readFileSync(new URL("./room/MessagesView.tsx", import.meta.url), "utf8"), /useState\(messagesExpanded\(\)\)/);
});
