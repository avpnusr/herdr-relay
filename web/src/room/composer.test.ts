import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const comp = read("RoomComposer.tsx");
const toast = read("RoomToast.tsx");
const card = read("AttentionCard.tsx");
const page = read("RoomPage.tsx");

test("source: RoomComposer has its test ids, opens and closes the ONE slot, sends through the shared composer", () => {
  for (const id of ["room-hero-reply", "room-hero-send"]) assert.match(comp, new RegExp(`data-testid="${id}"`), id);
  for (const id of ["reply-counter", "reply-note", "reply-stale", "reply-warning", "reply-error", "reply-chip-note", "reply-note-kept", "attach-pick", "attach-input", "attach-note", "attach-status", "attach-unavailable"]) assert.match(comp, new RegExp(`data-testid="${id}"`), id);
  assert.match(comp, /openComposer\(session, pane\)/);
  assert.match(comp, /closeComposerFor\(session, pane\)/);
  assert.match(comp, /sendPrompt\(session, pane\)/);
  assert.match(comp, /swallowOpenRepeat\(/);
  assert.match(comp, /if \(e\.key !== "Tab"\) e\.stopPropagation\(\)/, "Tab must reach the drawer's focus trap");
  assert.match(comp, /e\.key === "Enter" && \(e\.metaKey \|\| e\.ctrlKey\) && !e\.isComposing/);
  assert.match(comp, /WHY_TEXT\.attach/);
});
test("source: the focus is its OWN effect that depends on autoFocus [lc63 T6fix]: a push tap for the only pager item flips autoFocus to true on a mounted composer; it must not re-open/close the composer, and a plain re-render must not steal the focus", () => {
  const eff = [...comp.matchAll(/useLayoutEffect\(\(\) => \{([\s\S]*?)\}, \[([^\]]*)\]\);/g)].map((m) => ({ body: m[1], deps: m[2] }));
  const focus = eff.filter((e) => /\.focus\(\)/.test(e.body));
  assert.equal(focus.length, 1);
  assert.match(focus[0].deps, /\bautoFocus\b/);
  assert.doesNotMatch(focus[0].body, /openComposer|closeComposerFor/);
  const open = eff.find((e) => /openComposer/.test(e.body))!;
  assert.doesNotMatch(open.deps, /autoFocus/);
  assert.doesNotMatch(open.body, /\.focus\(\)/);
});

test("source: RoomComposer never takes the focus by itself (autoFocus defaults to false), has no style attribute and no innerHTML", () => {
  assert.match(comp, /autoFocus = false/);
  assert.match(comp, /if \(autoFocus\)/);
  assert.doesNotMatch(comp, /autoFocus = true/);
  assert.doesNotMatch(comp, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
  assert.match(comp, /e\.key === "Escape"[\s\S]{0,80}\.blur\(\)/, "Escape blurs, it does not close");
});
test("source: the textarea grows without CSS field-sizing: a rows fallback, feature-checked, never a style attribute", () => {
  assert.match(comp, /field-sizing/);
  assert.match(comp, /CSS\.supports\?\.\("field-sizing", "content"\)/);
  assert.match(comp, /\.rows = /, "the fallback sizes the field with its rows attribute");
  assert.match(comp, /useLayoutEffect\(\(\) => \{\s*fit\w*\(text\.current\);?\s*\}, \[d\.text\]\)/);
  assert.doesNotMatch(comp, /\.style\./, "no style attribute (CSP)");
});
test("source: the toast lives outside the composer, shows toastText in a status element and clears its timer", () => {
  assert.match(toast, /data-testid="room-toast"/);
  assert.match(toast, /role="status"/);
  assert.match(toast, /toastText\(/);
  assert.match(toast, /setTimeout\(/);
  assert.match(toast, /TOAST_MS = 4000/);
  assert.match(toast, /return \(\) => clearTimeout\(/);
  assert.match(toast, /state\.status !== "sent"/);
  assert.doesNotMatch(comp, /room-toast/);
  assert.match(page, /<RoomToast /);
});
test("source: the hero mounts the composer only for a reply item whose owner is the hero; quick taps go through sendQuick, disabled by replyView", () => {
  assert.match(card, /openId === undefined && <RoomComposer /);
  assert.match(card, /<RoomComposer /);
  assert.match(card, /key=\{item\.paneId\}/);
  assert.match(card, /sendQuick\(session, item\.paneId, t\)/);
  assert.match(card, /disabled=\{chipsDisabled\}/);
  assert.match(card, /settingsLoaded/, "no chips before the owner's list is known");
  assert.match(card, /room-hero-composer-slot/);
});
test("the Classic dialog is not imported by the room", () => {
  for (const s of [comp, toast, card, page]) assert.doesNotMatch(s, /ReplyDialog/);
});
test("[lc90-t9] source: a confirmed model change shows in the same toast", () => {
  assert.match(toast, /useSignal\(modelApplied\)/);
  assert.match(toast, /appliedToast\(applied, /); // [t14] the sentence, or none beside an open drawer that says it
});

test("[lc115] the note of a draft is shown under both composers", () => {
  for (const f of ["RoomComposer.tsx", "../ReplyDialog.tsx"]) assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /\{d\.note !== undefined && <p class="hint" role="status" data-testid="reply-draft-note">\{d\.note\}<\/p>\}/, f);
});
