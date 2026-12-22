// lc74 T9b: the drawer is also the phone's conversation (PhoneChat is gone), it follows the visual viewport, and every opening picks its tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { cardTab } from "./roomview.ts";
import { bindVisualHeight, type ViewportLike } from "./useVisualHeight.ts";
import { roomCssSource } from "../csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("the phone sheet is deleted and nothing names it", () => {
  for (const f of ["PhoneChat.tsx", "phonechat.test.ts"]) assert.equal(existsSync(new URL(f, import.meta.url)), false, f);
  const sources = ["RoomPage.tsx", "Roster.tsx", "AttentionCard.tsx", "DrawerFoot.tsx", "AgentDrawer.tsx", "roomview.ts", "useReadingPosition.ts", "../../../scripts/shoot-docs-room.mts"].map(read).join("\n");
  assert.doesNotMatch(sources + roomCssSource(), /PhoneChat|r-chat|r-bubble|room-chat|chatOpen|chatPane|composerOwner|messageTarget/);
});

test("a click inside a card picks the tab: the task -> Overview, the activity -> Activity, the rest -> Conversation", () => {
  const el = (cls: string) => ({ closest: (sel: string) => (sel === cls ? {} : null) });
  assert.equal(cardTab(el(".r-task")), "overview");
  assert.equal(cardTab(el(".r-act")), "activity");
  assert.equal(cardTab(el(".r-card-name")), "conversation");
  assert.equal(cardTab(null), "conversation");
  assert.match(read("RosterCard.tsx"), /onClick=\{\(e\) => onOpen\?\.\(card, cardTab\(e\.target\)\)\}/);
  assert.match(read("CollabPanel.tsx"), /p\.onOpen\(v\.open as Card, v\.state === "message" \? "conversation" : "overview", true\)/);
});

test("on a phone the Message actions, the hero's Reply and a push tap open the drawer with its composer focused", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /if \(canMessage\(c, true\)\) setOpen\(c\.paneId, true, back\);/);
  assert.match(page, /onReply=\{\(id\) => setOpen\(id, true, "room-hero-open-chat", "conversation", true\)\}/);
  assert.match(page, /target\.kind === "hero" && narrow\) setOpen\(items\[target\.index\]!?\.paneId, true, "room-hero-open-chat", "conversation", true\)/);
  assert.match(read("AttentionCard.tsx"), /data-testid="room-hero-open-chat" onClick=\{\(\) => onReply\?\.\(item\.paneId\)\}/);
  assert.match(read("AttentionCard.tsx"), /openId === undefined && <RoomComposer /, "one composer at a time: the hero's goes while the drawer is open");
});

test("the composer, the ask and the quick replies are in the drawer foot at every width", () => {
  const foot = read("DrawerFoot.tsx");
  assert.doesNotMatch(foot, /narrow/);
  assert.match(read("AgentDrawer.tsx"), /const askBelow = tab === "conversation" && canMsg;/);
});

test("the drawer follows the visual viewport: the height and the top come from it, and go again", () => {
  const set = new Map<string, string>();
  const attrs = new Set<string>();
  const el = { style: { setProperty: (k: string, v: string) => void set.set(k, v), removeProperty: (k: string) => void set.delete(k) }, toggleAttribute: (n: string, on: boolean) => void (on ? attrs.add(n) : attrs.delete(n)) };
  const subs = new Map<string, () => void>();
  const vv = { height: 500, offsetTop: 0, scale: 1, addEventListener: (t: string, f: () => void) => void subs.set(t, f), removeEventListener: (t: string) => void subs.delete(t) };
  const off = bindVisualHeight(el, vv as ViewportLike);
  assert.deepEqual([...set], [["--vvh", "500px"], ["--vvt", "0px"]]);
  assert.deepEqual([...attrs], ["data-short"], "500px: the compact header and foot");
  Object.assign(vv, { height: 700 });
  subs.get("resize")!();
  assert.equal(attrs.size, 0);
  Object.assign(vv, { height: 380, offsetTop: 24 });
  subs.get("resize")!();
  assert.equal(set.get("--vvh"), "380px");
  assert.equal(set.get("--vvt"), "24px");
  Object.assign(vv, { scale: 2 }); // pinch zoom: the drawer must not shrink with it
  subs.get("scroll")!();
  assert.equal(set.size + attrs.size, 0);
  Object.assign(vv, { scale: 1 });
  subs.get("resize")!();
  off();
  assert.equal(set.size + attrs.size, 0);
  assert.equal(subs.size, 0);
  assert.match(read("AgentDrawer.tsx"), /useVisualHeight\(root, narrow\)/);
  assert.match(roomCssSource(), /\.r-drawer \{[^}]*top: var\(--vvt, 0\);[^}]*height: var\(--vvh, 100dvh\);/);
  assert.match(roomCssSource(), /\.r-drawer \.r-dh \{[^}]*env\(safe-area-inset-top\)/);
});

test("the composer's focus is taken ONCE: a composer that mounts again later (the agent worked, then finished) stays unfocused", () => {
  const drawer = read("AgentDrawer.tsx");
  assert.match(drawer, /useEffect\(\(\) => \{ if \(write\) setWrite\(false\); \}, \[write\]\);/);
  assert.match(read("RoomComposer.tsx"), /useLayoutEffect\(\(\) => \{\s*if \(autoFocus\) text\.current\?\.focus\(\);/, "a layout effect: it has focused before the effect above takes the request back");
  assert.match(drawer, /if \(!autoFocus \|\| !canMsg\) closeBtn\.current\?\.focus\(\);/, "no composer to take it: the close button does");
});

test("safe areas: the drawer rows keep the left and right insets, and a footless view keeps the bottom inset", () => {
  const css = roomCssSource();
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const body = (sel: string): string => [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(",").some((s) => s.trim() === sel)).map((m) => m[2]!).join(";");
  for (const sel of [".r-dh", ".r-ds", ".r-dt", ".r-body", ".r-dfoot"]) {
    assert.match(body(sel), /env\(safe-area-inset-left\)/, sel);
    assert.match(body(sel), /env\(safe-area-inset-right\)/, sel);
  }
  assert.match(css, /\.r-drawer:not\(:has\(\.r-dfoot\)\) \.r-body \{[^}]*padding-bottom:\s*max\(18px,\s*env\(safe-area-inset-bottom\)\)/, "a view without a footer stays above the home indicator");
  assert.match(css, /@media \(max-width: 719px\) \{ \.r-drawer \.r-dh, \.r-drawer \.r-ds, \.r-drawer \.r-body, \.r-drawer \.r-dfoot \{ padding-inline: max\(14px, env\(safe-area-inset-left\)\) max\(14px, env\(safe-area-inset-right\)\);/, "the phone padding keeps the insets");
});

test("the room tells the history whether a drawer is open", () => {
  assert.match(read("RoomPage.tsx"), /onDrawerBack\(window, closeDrawer, \(\) => openRef\.current !== undefined\)/);
});
