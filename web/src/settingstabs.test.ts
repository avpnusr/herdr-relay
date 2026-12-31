// The five settings tabs [lc46 U4]: where every row lives, and which tab a section request opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TABS, layoutTab, rowTab, tabFor, nextTab } from "./settingstabs.ts";
import { cssSource } from "./csssource.ts";

const src = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");

/** The real section list, read from the source of SettingsPanel.tsx (it holds components, which node cannot import). */
function realSections(): { id: string; title: string; rows: { id: string }[] }[] {
  const block = src.slice(src.indexOf("const SECTIONS"), src.indexOf("export function SettingsPanel"));
  return block.split("\n").filter((l) => /^  \{ id: "/.test(l)).map((l) => ({
    id: /^  \{ id: "([^"]+)"/.exec(l)![1]!, title: /title: "([^"]+)"/.exec(l)![1]!,
    rows: [...l.matchAll(/\{ id: "([\w-]+)", title: "[^"]*", Control/g)].map((m) => ({ id: m[1]! })),
  }));
}

test("the seven tabs, in order (ids unchanged, the diagnostics tab last)", () => {
  assert.deepEqual(TABS.map((t) => t.id), ["look", "alerts", "quota", "replies", "models", "integrations", "diagnostics"]);
  assert.deepEqual(TABS.map((t) => t.title), ["Appearance", "Alerts", "Quota", "Replies", "Providers & models", "Integrations", "System health"]);
  assert.deepEqual(TABS.slice(0, 6).map((t) => t.sections), [["you", "appearance", "text", "background", "conversation"], ["notifications"], ["usage"], ["quickreplies"], ["providers"], ["integrations"]]);
});

test("[lc130-u2a] the providers tab: the default model, then the providers", () => {
  assert.equal(tabFor("providers"), "models");
  assert.deepEqual(layoutTab("models", realSections()).map((s) => [s.id, s.rows.map((r) => r.id)]), [["providers", ["default-model", "providers"]]]);
});

test("the diagnostics tab: one section, one row, resolved by tabFor and rowTab", () => {
  assert.equal(tabFor("diagnostics"), "diagnostics");
  assert.equal(rowTab("diagnostics", "status"), "diagnostics");
  const l = layoutTab("diagnostics", realSections());
  assert.deepEqual(l.map((s) => [s.id, s.rows.map((r) => r.id)]), [["diagnostics", ["status"]]]);
});

test("every row of SECTIONS lands in exactly one tab and none is lost", () => {
  const sections = realSections();
  assert.equal(sections.length, 11);
  const all = sections.flatMap((s) => s.rows.map((r) => `${s.id}/${r.id}`));
  assert.equal(all.length, 24); // [lc67 C2-T1c] the meters, today and budgets rows left for the page; one link row came; [lc85 D7] the drawer tab and the conversation detail; [lc89] robot animation, long messages, the alert preview; [lc90] name and picture; [lc113-a4] the two decision alerts; [w114e39fb] Integrations
  assert.equal(layoutTab("look", sections)[0]!.id, "you", "the first section of Appearance");
  assert.deepEqual(layoutTab("look", sections).find((s) => s.id === "conversation")!.rows.map((r) => r.id), ["drawer-tab", "read-mode", "long"]);
  const placed = TABS.flatMap((t) => layoutTab(t.id, sections).flatMap((s) => s.rows.map((r) => r.id))); // a row moved to another tab's section keeps no section of its own: compare row ids (unique)
  assert.deepEqual([...placed].sort(), sections.flatMap((s) => s.rows.map((r) => r.id)).sort());
  assert.equal(new Set(placed).size, placed.length, "no row twice");
  for (const s of sections) for (const r of s.rows) assert.ok(TABS.some((t) => t.id === rowTab(s.id, r.id)), `${s.id}/${r.id}`);
});

test("the quota tab holds the link to the Usage page and the two quota rows; the alerts tab keeps the rest of notifications", () => {
  const sections = realSections();
  assert.equal(rowTab("notifications", "usage-alert"), "quota");
  assert.equal(rowTab("notifications", "quota-guard"), "quota");
  assert.equal(rowTab("notifications", "push"), "alerts");
  const q = layoutTab("quota", sections);
  assert.deepEqual(q.map((s) => s.id), ["usage"]);
  assert.deepEqual(q[0]!.rows.map((r) => r.id), ["page", "usage-alert", "quota-guard"]);
  const a = layoutTab("alerts", sections);
  assert.deepEqual(a.map((s) => s.id), ["notifications"]);
  assert.deepEqual(a[0]!.rows.map((r) => r.id), ["push", "snooze", "ask-alert", "result-alert", "delay", "quiet", "preview"], "Alerts, Snooze, the two decision alerts, Wait before alerting, Quiet hours, the preview");
  assert.deepEqual(layoutTab("look", sections).map((s) => s.id), ["you", "appearance", "text", "background", "conversation"]);
  assert.deepEqual(layoutTab("replies", sections).map((s) => s.id), ["quickreplies"]);
});

test("tabFor: a section request picks its tab; anything else is Look", () => {
  assert.equal(tabFor("usage"), "quota");
  assert.equal(tabFor("quota"), "quota");
  assert.equal(tabFor("notifications"), "alerts");
  assert.equal(tabFor("quickreplies"), "replies");
  assert.equal(tabFor("background"), "look");
  assert.equal(tabFor("text"), "look");
  assert.equal(tabFor("nope"), "look");
  assert.equal(tabFor(undefined), "look");
  assert.equal(tabFor("__proto__"), "look");
});

test("nextTab: arrows wrap, Home/End jump, other keys do nothing", () => {
  assert.equal(nextTab("look", "ArrowRight"), "alerts");
  assert.equal(nextTab("replies", "ArrowRight"), "models");
  assert.equal(nextTab("diagnostics", "ArrowRight"), "look", "wraps over seven");
  assert.equal(nextTab("look", "ArrowLeft"), "diagnostics");
  assert.equal(nextTab("diagnostics", "ArrowLeft"), "integrations");
  assert.equal(nextTab("quota", "Home"), "look");
  assert.equal(nextTab("quota", "End"), "diagnostics");
  assert.equal(nextTab("quota", "x"), undefined);
});

test("SettingsPanel.tsx: tablist with tabs and a tabpanel; only the active tab renders; every section keeps its data-section", () => {
  assert.match(src, /role="tablist"/);
  assert.match(src, /role="tab"[^>]*data-testid=\{`settings-tab-\$\{t\.id\}`\}|data-testid=\{`settings-tab-\$\{t\.id\}`\}[^>]*role="tab"/);
  assert.match(src, /aria-selected=\{/);
  assert.match(src, /aria-controls="settings-tabpanel"/);
  assert.match(src, /role="tabpanel"/);
  assert.match(src, /layoutTab\(tab, SECTIONS\)\.map/);
  assert.match(src, /data-section=\{s\.id\}/);
  assert.match(src, /tabFor\(want\)/);
  assert.doesNotMatch(src, /\sstyle=/);
});

test("the app CSS: the tab bar is a flex row that wraps (five tabs: one row on the desktop panel, two on a phone); the labels are whole, never ellipsized", () => {
  const css = cssSource();
  assert.match(css, /\.settings-tabs\s*{[^}]*display:\s*flex/);
  assert.match(css, /\.settings-tabs\s*{[^}]*flex-wrap:\s*wrap/);
  const btn = /\.settings-tabs button\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(btn, /flex:\s*1 1 auto/);
  assert.match(btn, /min-width:\s*0/);
  assert.match(btn, /overflow:\s*visible/);
  assert.match(btn, /text-overflow:\s*clip/);
  assert.doesNotMatch(btn, /overflow:\s*hidden|text-overflow:\s*ellipsis/);
});

test("[lc85 D7] the drawer preferences are the ones the drawer reads; a card opens on the chosen tab unless the caller says otherwise", () => {
  assert.match(src, /ids=\{DRAWER_TABS\}[^\n]*onChoose=\{setDrawerTabPref\}/);
  assert.match(src, /ids=\{READ_MODES\}[^\n]*onChoose=\{setReadMode\}/);
  const page = readFileSync(new URL("room/RoomPage.tsx", import.meta.url), "utf8");
  assert.match(page, /compose \|\| latest \? "conversation" : drawerTabPref\.get\(\)/);
});

test("[lc85] the five tabs wrap 3 + 2, not one tab alone", () => {
  assert.match(cssSource(), /\.settings-tabs button\s*\{[^}]*flex:\s*1 1 30%/);
});

test("Your profile [lc91 C]: the first Appearance section; asking for it focuses its own first control (the avatar), not the palette", () => {
  const you = realSections().find((s) => s.id === "you")!;
  assert.equal(you.title, "Your profile");
  assert.match(src, /want === undefined \? null : root\.current\?\.querySelector<HTMLElement>\(`\[data-section="\$\{want\}"\] \[data-first-focus\]`\)/);
  assert.match(src, /\(asked \?\? root\.current\?\.querySelector<HTMLElement>\('\[role="tabpanel"\] \[role="radio"\]\[aria-checked="true"\]'\) \?\? tabBtns\.current\.get\(first\.tab\)\)\?\.focus/);
});
