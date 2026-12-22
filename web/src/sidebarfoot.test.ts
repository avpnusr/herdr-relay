// lc67 C1-T4a: the foot of the 2.0 sidebar, pinned as source text (node cannot import .tsx; the pure parts are tested in sidebarentries.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tabFor } from "./settingstabs.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("SidebarFoot.tsx");

test("Usage & budget is a link to #/usage [lc67 C2-T1c]; Diagnostics opens the settings panel at a section that exists", () => {
  assert.match(src, /<a class=\{`side-i\$\{usageCurrent \? " is-on" : ""\}`\} data-testid="side-usage" href=\{usageHref\(\)\} aria-current=\{usageCurrent \? "page" : undefined\} onClick=\{onNavigate\}>/);
  assert.doesNotMatch(src, /panel\("usage"\)/);
  assert.match(read("Sidebar.tsx"), /usageCurrent=\{p\.sel\.usage === true\}/);
  assert.match(src, /onClick=\{panel\("diagnostics"\)\}/);
  assert.match(src, /\{ onNavigate\(\); openPanel\(section\); \}/);
  assert.equal(tabFor("usage"), "quota", "the section id stays valid for the guard and alert rows");
  assert.equal(tabFor("diagnostics"), "diagnostics");
  assert.match(read("SettingsPanel.tsx"), /\{ id: "diagnostics", title: "Diagnostics"/);
  assert.match(src, /data-testid="side-diagnostics"/);
});

test("Settings keeps its test id and the handler the shell gives it (the shell returns the focus to `settings-open` when the panel closes)", () => {
  assert.match(src, /<button type="button" class="side-i" data-testid="settings-open" onClick=\{onSettings\}>/);
  assert.match(read("Shell.tsx"), /\[data-testid="settings-open"\]/);
});

test("Terminals is the entry the old sidebar had: same test id, the href of terminalsEntry, closes the drawer", () => {
  assert.match(src, /data-testid=\{terminals\.testid\} href=\{terminals\.href\}/);
  assert.match(src, /aria-current=\{terminals\.current \? "page" : undefined\} onClick=\{onNavigate\}/);
  assert.match(src, /terminals !== undefined/, "no showable session, no entry");
});

test("the connection indicator is the old one: same source (store.connection), same test id, a live status region with the words", () => {
  assert.match(src, /import \{ connection \} from "\.\/store\.ts"/);
  assert.match(src, /useSignal\(connection\)/);
  assert.match(src, /role="status" data-testid="sidebar-conn"/);
  assert.match(src, /conn === "up" \? "Connected" : "Reconnecting…"/);
  assert.throws(() => read("StatusBar.tsx"), /ENOENT/, "the status bar is gone: the sidebar foot is the one connection indicator [T5]");
});

test("the account menu: a button with aria-haspopup and aria-expanded, a menu closed by Escape or an outside press, Log out and Log out all browsers with the old handlers", () => {
  assert.match(src, /data-testid="side-account" aria-haspopup="menu" aria-expanded=\{menu\}/);
  assert.match(src, /useDismiss\(menu, wrap, close\)/);
  assert.match(src, /role="menu" aria-label="Account menu"/);
  assert.match(src, /role="menuitem" data-testid="side-logout" onClick=\{\(\) => \{ close\(\); onLogout\(false\); \}\}>Log out</);
  assert.match(src, /role="menuitem" data-testid="side-logout-all" onClick=\{\(\) => \{ close\(\); onLogout\(true\); \}\}>\{logoutAllLabel\(browsers\)\}</);
});

test("the foot: text only, no style attribute, no innerHTML, under 200 lines, mounted once by the Sidebar", () => {
  assert.doesNotMatch(src, /\sstyle=|innerHTML/);
  assert.ok(src.split("\n").length < 200);
  assert.equal((read("Sidebar.tsx").match(/<SidebarFoot\b/g) ?? []).length, 1);
});
