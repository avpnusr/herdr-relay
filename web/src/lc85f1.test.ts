// lc85-f1: phone filters, the More sheet, no header Terminals, ages in days with the exact time, the team-size hint. Components are pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ageText } from "./age.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { cssFile } from "./csssource.ts";
import { ageText as diagAge } from "./diag.ts";
import { ageLabel } from "./lastmessage.ts";
import { pageView } from "./queuepage.ts";
import type { QueueAnswer } from "../../src/shared/queueview.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const H = 3_600_000, D = 24 * H, NOW = 10_000 * D;

test("§17.2 the phone filters wrap: nothing scrolls sideways", () => {
  const css = stripComments(read("room/room-team.css"));
  assert.doesNotMatch(css.slice(css.lastIndexOf("@media (max-width: 719px) {\n  .r-filters")), /\.r-filters\s*{[^}]*(nowrap|overflow-x)/); // [lc85 e1] from 720 px up they stay on one line
  assert.match(css, /\.r-filters\s*{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/, "six filters, two rows");
});

test("§10 an age of a day or more reads in days", () => {
  const ms = 108 * H + 40 * 60_000;
  assert.equal(ageText(ms), "4 days");
  assert.equal(ageText(D), "1 day");
  assert.equal(ageText(D - 60_000), "23 h 59 min");
  assert.equal(ageLabel(NOW - ms, NOW), "4 days ago");
  assert.equal(ageLabel(NOW - 23 * H, NOW), "23 h ago");
  assert.equal(diagAge(NOW, NOW - ms), "4 days ago");
});

test("§10 the queue page keeps the time behind every age, and the views offer it on hover and tap", () => {
  const a = { state: "ok", skipped: 0, holdAll: false, workers: [{ worker: "tests", held: false, pane: "ok", relaunched: false, running: { id: "a", task: "t1", sentAt: NOW - H }, queued: [{ id: "b", task: "t2", addedAt: NOW - 2 * H }], queuedCount: 1, done: [{ id: "c", task: "t3", doneAt: NOW - 108 * H }], doneCount: 1 }] } as unknown as QueueAnswer;
  const b = pageView(a, "idle", NOW).blocks[0]!;
  assert.deepEqual([b.running!.at, b.queued[0]!.at, b.recent![0]!.at], [NOW - H, NOW - 2 * H, NOW - 108 * H]);
  assert.equal(b.recent![0]!.text, "4 days ago");
  const ago = read("Ago.tsx");
  assert.match(ago, /title=\{exact\}/);
  assert.match(ago, /aria-expanded=\{open\}[^>]*onClick=/);
  assert.match(ago, /<time dateTime=/);
  const base = stripComments(read("base.css"));
  assert.doesNotMatch(base, /button\.ago:hover[^{]*{[^}]*min-height/, "a hover rule must not beat the 44 px phone height: the button would shrink under the finger");
  for (const f of ["room/RoomQueue.tsx", "room/AttentionCard.tsx", "room/OverviewTab.tsx", "room/AgentDrawer.tsx", "ReplyDialog.tsx", "DiagnosticsTab.tsx"]) assert.match(read(f), /<Ago /, f);
});

test("§17.3 More on a phone is its own modal sheet with every destination; the tab routes keep the sidebar drawer", () => {
  const sheet = read("MoreSheet.tsx"), shell = read("Shell.tsx");
  assert.match(shell, /const sheet = drawer && phoneNav && phone;/);
  assert.match(shell, /\{!sheet && <Sidebar /, "one copy of the ids and test ids: the sidebar is not mounted under the sheet");
  assert.match(shell, /\{sheet && <MoreSheet /);
  assert.match(sheet, /role="dialog" aria-modal="true"/);
  assert.match(sheet, /useModalLock\(root, "drawer-toggle"\)/);
  assert.match(sheet, /trapIndex\(/);
  for (const label of ["Sessions", "Worker queue", "Activity", "Usage", "My team", "Settings", "Diagnostics", "Terminals", "Account"]) assert.ok(sheet.includes(label), label);
  for (const part of ["<SessionList", "<SideSpaces", "<SidebarTeam", "side-logout", "Reconnecting"]) assert.ok(sheet.includes(part.replace("side-logout", "more-logout")), part);
  assert.doesNotMatch(sheet, /\sstyle=|innerHTML/);
  const css = stripComments(cssFile("chrome.css"));
  assert.match(css, /\.more-tile\s*{[^}]*min-height:\s*4\.5rem/);
  assert.match(css, /\.sidebar\.more-sheet\s*{[^}]*env\(safe-area-inset-bottom\)/);
  assert.deepEqual(colorLiterals(css), []);
  // [lc91 D] More > Account: Edit profile first
  const account = sheet.slice(sheet.indexOf('view === "account"'));
  assert.match(account, /data-testid="more-edit-profile" onClick=\{panel\("you"\)\}><Icon name="user" \/>Edit profile</);
  assert.ok(account.indexOf("more-edit-profile") < account.indexOf("more-logout"), "first row");
});

test("§16.5 no permanent Terminals button in the page header", () => {
  assert.doesNotMatch(read("room/RoomPage.tsx"), /room-open-terminals|terminalsHref/);
});

test("§14 Team without a size asks for one instead of claiming Solo, and cannot continue", () => {
  assert.match(read("TeamPicker.tsx"), /picked\.length === 0 \? "Choose a team size to continue\."/);
  assert.doesNotMatch(read("TeamPicker.tsx"), /Solo: no team picked/);
  assert.match(read("NewSessionDialog.tsx"), /disabled=\{!up \|\| \(teamOn && !team\)\}/);
});
