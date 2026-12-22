// lc67 E5: source pins of CollabPanel.tsx and useInside.ts (no render library in the repo: the sources are read). The words and rules are tested in collabview/collabrow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const panel = read("CollabPanel.tsx");
const inside = read("useInside.ts");
const bind = read("inside.ts");

test("CollabPanel: the section, its labelled heading, the list and the testids", () => {
  assert.match(panel, /<section class=\{`r-co[^`]*`\} data-testid="room-collab" aria-labelledby="room-collab-h"/);
  assert.match(panel, /<h3 class="r-co-h" id="room-collab-h">Live collaboration<\/h3>/);
  assert.match(panel, /<ul class="r-co-list">/);
  assert.match(panel, /data-testid=\{`room-collab-\$\{n\}`\}/);
  assert.match(panel, /data-testid=\{`room-collab-view-\$\{n\}`\}/);
  assert.match(panel, /data-testid=\{`room-collab-message-\$\{n\}`\}/);
  assert.match(panel, /data-testid=\{`room-collab-ask-\$\{n\}`\}/);
});

test("CollabPanel: the props of the brief; with no handoff at all it renders nothing [lc76]", () => {
  for (const p of ["session: string", "handoffs: readonly Handoff[]", "cards: readonly Card[]", "leadCard?: Card", "now: number", "hold: boolean", "onOpen: (c: Card, tab?: DrawerTab, latest?: boolean) => void", "onMessage: (c: Card) => void", "canMessage: (c: Card) => boolean"]) assert.ok(panel.includes(p), p);
  assert.match(panel, /if \(full\.total === 0\) return null;/);
  assert.match(panel, /hasStuck \? " has-stuck" : ""/);
  assert.doesNotMatch(panel, /workingCount|is-few/);
});

test("CollabPanel: every row is ONE button (a div when there is no card to open); the actions are SIBLINGS after it, never inside", () => {
  assert.match(panel, /<button type="button" class="r-co-main" onClick=\{\(\) => p\.onOpen\(v\.open as Card, v\.state === "message" \? "conversation" : "overview", true\)\}>/);
  assert.match(panel, /<div class="r-co-main">/);
  const btnEnd = panel.indexOf("</button>", panel.indexOf('class="r-co-main"'));
  const acts = panel.indexOf('class="r-co-acts"');
  assert.ok(btnEnd > 0 && acts > btnEnd, "the action row comes after the row button closes");
  const insideBtn = panel.slice(panel.indexOf('class="r-co-main"'), btnEnd);
  assert.doesNotMatch(insideBtn, /<a |<button|room-collab-(view|message|ask)/, "no control inside the row button");
});

test("CollabPanel: the three actions: View conversation is an anchor to the Messages route, Message <Name> and Ask <lead> are buttons, each only when actionsFor gives it, no prefilled text", () => {
  assert.match(panel, /view: roomMessagesHref\(p\.session\)/);
  assert.match(panel, /href=\{p\.view\}/);
  assert.match(panel, />View conversation<\/a>/);
  assert.match(panel, /actionsFor\(h, p\.cards, p\.leadCard, p\.canMessage\)/);
  assert.match(panel, /p\.message !== undefined && /);
  assert.match(panel, /p\.ask !== undefined && /);
  assert.match(panel, /onClick=\{\(\) => p\.onMessage\(p\.ask as Card\)\}/, "Ask opens the LEAD");
  assert.match(panel, /`Message \$\{/);
  assert.match(panel, /`Ask \$\{/);
  assert.match(panel, /p\.onMessage\(p\.message as Card\)/);
  assert.doesNotMatch(panel, /href=\{(?!p\.view\}|timelineHref\})/, "the only hrefs are the route helpers' (p.view, the activity link): none from data");
});

test("CollabPanel: text only, isolated, no style, no aria-live, no innerHTML; user text has dir=auto", () => {
  assert.doesNotMatch(panel, /\sstyle=|innerHTML|dangerouslySetInnerHTML|aria-live|role="status"/);
  assert.match(panel, /<span class="r-co-text" dir="auto" title=\{v\.sentence\}>\{v\.sentence\}<\/span>/);
  assert.match(panel, /<span class="r-co-sub" dir="auto">/);
  assert.match(panel, /class="r-av"/);
  assert.match(panel, /alt=""/);
});

test("CollabPanel: a state chip with an icon AND words; the age; the packet like the strip (is-new + r-ho-pk)", () => {
  assert.match(panel, /<Icon name=\{v\.icon\} \/><span class="r-co-st-t">\{v\.label\}/);
  assert.match(panel, /v\.when !== "" && /);
  assert.match(panel, /<i class="r-ho-pk" \/>/);
  assert.match(panel, /fresh=\{fresh\.has\(v\.key\)\}/);
  assert.match(panel, /fresh \? " is-new" : ""/);
});

test("CollabPanel: the hooks: stable rows frozen by hold OR pointer/focus inside, one-shot freshness on id|state, the live rows from liveRows, three rows everywhere [lc76]", () => {
  assert.match(panel, /useStableRows\(.*p\.hold \|\| inside\)/);
  assert.match(panel, /useInside<HTMLElement>\(full\.total > 0\)/, "bound while the section is rendered [lc67 FX4 S1]");
  assert.match(panel, /useFreshKeys\(/);
  assert.match(panel, /assigned\|result\|reported/);
  assert.match(panel, /liveRows\(p\.handoffs, p\.now, stuck, ALL\)/);
  assert.match(panel, /const CAP = 3;/);
  assert.match(panel, /\.slice\(0, CAP\);/);
  assert.doesNotMatch(panel, /r-co-extra|PHONE/);
  assert.match(panel, /stuckIdsOf\(p\.handoffs, p\.cards, p\.now\)/);
  assert.match(panel, /ref=\{ref\}/);
});

test("CollabPanel: the row is a class component with shouldComponentUpdate (Preact has no memo); the word 'stuck' is only in the has-stuck class", () => {
  assert.match(panel, /class CollabRow extends Component<RowProps>/);
  assert.match(panel, /shouldComponentUpdate\(next: RowProps\): boolean/);
  assert.doesNotMatch(panel.replace(/has-stuck|\b\w*[Ss]tuck\w*\b/g, "ID"), /stuck/i);
  assert.doesNotMatch(panel, /acknowledg/i);
  assert.ok(panel.split("\n").length <= 250);
});

test("useInside + inside.ts: pointer and focus inside the element, a ref and a boolean; listeners removed on unbind (which also releases the hold); no polling, only the rest timer [FX4 S1, lc77: behaviour in inside.test.ts]", () => {
  for (const ev of ["pointerenter", "pointerleave", "focusin", "focusout"]) {
    assert.match(bind, new RegExp(`addEventListener\\("${ev}"`), ev);
    assert.match(bind, new RegExp(`removeEventListener\\("${ev}"`), ev);
  }
  assert.match(bind, /el\.contains\(to\)/);
  assert.doesNotMatch(inside + bind, /\sstyle=|setInterval|innerHTML/);
});

test("CollabPanel [lc76]: one link to the whole activity (the timeline), and the footer words", () => {
  assert.match(panel, /<a class="r-link r-co-more" data-testid="room-collab-more" href=\{timelineHref\}>View all activity<\/a>/);
  assert.match(panel, /\{full\.footer !== "" && <p class="r-co-foot">\{full\.footer\}<\/p>\}/);
});

test("CollabPanel [lc67 E7]: the separator dot stays with the label's last word, only the age (nowrap) moves to the next line: a line never starts with a dot", () => {
  assert.match(panel, /\{v\.label\}\{v\.when !== "" && <>\{"\\u00a0·"\} <span class="r-co-when">\{v\.when\}<\/span><\/>\}/);
  assert.doesNotMatch(panel, /<span class="r-co-when"> ·/);
});
