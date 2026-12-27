// [lc74 fx12] Ten small gaps against the owner's spec. The place kept by event runs against a stand-in scroller; the rest are source and CSS pins (no DOM in the repo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomCssSource } from "../csssource.ts";
import { keepPlace, restorePos, type ReadPos } from "./useReadingPosition.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = roomCssSource();

test("(1) the open agent's own messages show its portrait, first of a group only", () => {
  assert.match(read("ConversationView.tsx"), /\{head && <strong class="r-conv-who" dir="auto">\{it\.who === "assistant" && face !== undefined && <img class="r-conv-av" src=\{avatarUrl\(face\)\} alt="" width=\{28\} height=\{28\}/);
});

test("(2) no box around a team message and no dashed border for an unconfirmed sender: the tag keeps the meaning", () => {
  const view = read("ConversationView.tsx");
  assert.doesNotMatch(view, /is-unsure/);
  assert.match(view, /it\.unconfirmed && <span class="r-conv-tag">unconfirmed<\/span>/);
  assert.match(view, /it\.unchecked && <span class="r-conv-tag">not checked<\/span>/);
  assert.doesNotMatch(css, /\.r-conv-sys\.is-unsure/);
  assert.doesNotMatch(css.match(/\.r-conv-sys \{[^}]*\}/)![0], /border:|dashed/);
});

test("(3) scrolled up with nothing new, '↓ Latest' is offered; with news the pill counts them as before", () => {
  const view = read("ConversationView.tsx");
  assert.match(view, /reading\.away && \(/);
  assert.match(view, /data-testid=\{reading\.below > 0 \? "conv-new" : "conv-latest"\}/);
  assert.match(view, /"↓ Latest"/);
  const hook = read("useReadingPosition.ts");
  assert.match(hook, /setAway\(!pos\.stuck\)/);
  assert.match(hook, /document\.activeElement === from\) el\.focus\(\{ preventScroll: true \}\)/, "the button goes away: the keyboard stays in the body");
});

test("(4) the menu opens the diagnostics over the drawer; its Tab trap stands back and the focus returns to the menu", () => {
  // the item itself: drawerheader.test.ts
  const drawer = read("AgentDrawer.tsx");
  assert.match(drawer, /if \(panelOpen\.get\(\)\) return;/);
  assert.match(drawer, /\[data-testid="room-drawer-menu"\]'\)\?\.focus\(\)/);
});

test("(5) the model uses modelFacts and the shared Popover; a provider fallback is marked on the chip", () => {
  const head = read("DrawerHeader.tsx");
  assert.match(head, /import \{ Popover \} from "\.\.\/ui\/Popover\.tsx";/);
  assert.match(head, /import \{ configuredModelOf, modelFacts, SET_NOTE, shownModel \} from "\.\/modelfacts\.ts";/);
  assert.match(head, /const facts = modelFacts\(/);
  assert.match(head, /configuredModelOf\(queue, card\.role\)/);
  assert.match(head, /\{fallback !== undefined && <span class="r-dh-fb" data-testid="room-drawer-fallback" title=\{fallback\}>fallback<\/span>\}/);
  assert.match(css, /\.r-dh-fb \{[^}]*font-size: [\d.]+rem/);
});

test("(6) sending is said in words, not only by the icon button", () => {
  assert.match(read("RoomComposer.tsx"), /\{mine\.status === "sending" && <p class="hint" role="status" data-testid="reply-sending">\{v\.sendLabel\}<\/p>\}/);
});

test("(7, 8) conversation line height 1.5, a thin scrollbar on the body", () => {
  assert.match(css.match(/\.r-conv \{[^}]*\}/)![0], /line-height: 1\.5;/);
  assert.match(css.match(/\.r-body \{[^}]*\}/)![0], /scrollbar-width: thin;/);
});

test("(9) the tab indicator moves in and out, and not under reduced motion (pseudo-elements escape the room's blanket rule)", () => {
  assert.match(css, /\.r-dt button::after \{[^}]*transform: scaleX\(0\); transition: transform/);
  assert.match(css, /\.r-dt button\[aria-selected="true"\]::after \{ transform: scaleX\(1\); \}/);
  assert.match(css, /\.r-dt button::after \{[^}]*left: 12px; right: 12px;/, "[lc76 p1] the underline is as wide as the label: inset by the button padding");
  assert.match(css, /@media \(max-width: 719px\) \{\s*\.r-dh \{ gap: 8px; \}\s*\.r-dh h2 \{[^}]*font-size: 1\.125rem;[^}]*-webkit-line-clamp: 2;/, "[lc76 p1] a phone: a smaller name, two lines at most");
  assert.match(css, /@media \(max-width: 719px\) \{\s*\.r-dh-line \{ flex-wrap: nowrap; \}/, "[lc76 p1] a phone: the chips share one row");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.r-dt button, \.r-dt button::after \{ transition: none; \} \}/);
});

test("(10) Activity keeps the reader's EVENT while another tab is open: newer events above do not move it", () => {
  const rows: [string, number][] = [["b", 100], ["a", 400]];
  const el = {
    scrollTop: 130, clientHeight: 100,
    get scrollHeight() { return rows.reduce((n, r) => n + r[1], 0); },
    getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    querySelectorAll: () => { let y = -el.scrollTop; return rows.map(([key, h]) => { const top = y; y += h; return { dataset: { row: key }, classList: { contains: () => false }, getBoundingClientRect: () => ({ top, bottom: top + h }) }; }); },
  };
  const pos: ReadPos = { stuck: false };
  keepPlace(el as unknown as HTMLElement, pos);
  rows.unshift(["c", 80]);
  el.scrollTop = 0; // the tab's new body
  restorePos(el as unknown as HTMLElement, pos);
  assert.equal(el.scrollTop, 210);
  el.scrollTop = 0;
  keepPlace(el as unknown as HTMLElement, pos);
  assert.equal(pos.anchor, undefined, "at the top the newest shows");

  const drawer = read("AgentDrawer.tsx");
  assert.match(drawer, /savePlace\(body\.current, place\)/);
  assert.match(drawer, /<ActivityTab position=\{place\.activity\}/);
  assert.match(drawer, /tab === "overview"\) el\.scrollTop = /, "the shell places Overview only");
});
