import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import { PROMPT_MAX_CHARS, PROMPT_PASTE } from "../../src/shared/prompt.ts";
import { REBOUND_NOTE, UNBOUND_NOTE, UNCONFIRMED_TEXT, type ComposerStatus } from "./composer.ts";
import { replyView, SHELL_NOTE } from "./replyview.ts";

const v = (o: { status?: ComposerStatus; text?: string; unbound?: boolean; paneStatus?: AgentStatus | undefined }) =>
  replyView({ status: o.status ?? "idle", text: o.text ?? "hello", unbound: o.unbound ?? false, paneStatus: "paneStatus" in o ? o.paneStatus : "idle" });

test("replyView: the state table", () => {
  assert.deepEqual(v({}), { sendLabel: "Send", sendDisabled: false, chipsDisabled: false, counter: `5 / ${PROMPT_MAX_CHARS}`, over: false });
  assert.deepEqual(v({ paneStatus: "done" }), { sendLabel: "Send", sendDisabled: false, chipsDisabled: false, counter: "5 / 4000", over: false });
  assert.deepEqual(v({ text: "" }), { sendLabel: "Send", sendDisabled: true, chipsDisabled: false, counter: "0 / 4000", over: false });
  assert.deepEqual(v({ text: "  \n " }), { sendLabel: "Send", sendDisabled: true, chipsDisabled: false, counter: "0 / 4000", over: false, ...(PROMPT_PASTE ? {} : { collapseNote: "line breaks become spaces" }) });
  assert.deepEqual(v({ text: "x".repeat(4000) }), { sendLabel: "Send", sendDisabled: false, chipsDisabled: false, counter: "4000 / 4000", over: false });
  assert.deepEqual(v({ text: "x".repeat(4001) }), { sendLabel: "Send", sendDisabled: true, chipsDisabled: false, counter: "4001 / 4000", over: true });
  assert.deepEqual(v({ status: "sending" }), { sendLabel: "Sending…", sendDisabled: true, chipsDisabled: true, counter: "5 / 4000", over: false });
  assert.deepEqual(v({ status: "unconfirmed" }), { sendLabel: "Send again", sendDisabled: false, chipsDisabled: true, warning: UNCONFIRMED_TEXT, counter: "5 / 4000", over: false });
  assert.deepEqual(v({ unbound: true }), { sendLabel: "Send", sendDisabled: true, chipsDisabled: false, note: UNBOUND_NOTE, counter: "5 / 4000", over: false });
  assert.equal(UNBOUND_NOTE, "The pane changed, not sent");
  assert.deepEqual(v({ paneStatus: "blocked" }), { sendLabel: "Send", sendDisabled: true, chipsDisabled: true, note: "Blocked: answer in the terminal (Take control).", counter: "5 / 4000", over: false });
  for (const st of ["working", "unknown", undefined] as (AgentStatus | undefined)[]) {
    const r = v({ paneStatus: st });
    assert.equal(r.sendDisabled, true, String(st));
    assert.ok((r.note ?? "").length > 10, String(st));
  }
  assert.equal(v({ status: "failed" }).sendDisabled, false, "a failed send can be retried");
  assert.equal(v({ unbound: true, paneStatus: "blocked" }).note, UNBOUND_NOTE, "the unbound note comes first");
});

test("replyView: a rebound draft shows the re-read note (Send stays enabled); not when unbound or never rebound", () => {
  const r = replyView({ status: "idle", text: "hello", unbound: false, rebound: true, paneStatus: "idle" });
  assert.equal(r.stale, REBOUND_NOTE);
  assert.equal(r.sendDisabled, false);
  assert.equal(REBOUND_NOTE, "The pane changed since you wrote this: check the text");
  assert.equal(replyView({ status: "idle", text: "hello", unbound: false, rebound: false, paneStatus: "idle" }).stale, undefined);
  assert.equal(replyView({ status: "idle", text: "hello", unbound: true, rebound: true, paneStatus: "idle" }).stale, undefined);
  assert.equal(replyView({ status: "idle", text: "hello", unbound: false, rebound: true, paneStatus: "blocked" }).stale, REBOUND_NOTE, "independent of the pane note");
});

test("replyView: a text starting with ! disables Send with the shell note; the counter still counts the normalised length", () => {
  const r = v({ text: "!rm -rf x" });
  assert.equal(r.sendDisabled, true);
  assert.equal(r.note, "A message starting with ! would run a shell command. Use Take control for that.");
  assert.equal(r.note, SHELL_NOTE);
  assert.equal(r.counter, "9 / 4000");
  assert.equal(v({ text: "  !ls" }).sendDisabled, true, "after the trim");
  assert.equal(v({ text: "  \n!ls" }).counter, "3 / 4000");
  assert.equal(v({ text: "hello!" }).sendDisabled, false, "an inner ! is fine");
  assert.equal(v({ text: "/compact" }).sendDisabled, false, "a leading / is fine");
  assert.equal(v({ text: "!ls", paneStatus: "blocked" }).note, "Blocked: answer in the terminal (Take control).", "the pane's own reason comes first");
  assert.equal(v({ text: "!ls", unbound: true }).note, UNBOUND_NOTE);
});

test("replyView: an unconfirmed prompt to a pane that is now working stays blocked (the agent probably took it)", () => {
  const r = v({ status: "unconfirmed", paneStatus: "working" });
  assert.equal(r.sendDisabled, true);
  assert.equal(r.warning, UNCONFIRMED_TEXT);
});

test("replyView: the collapse note only for a line break, and only when line breaks are collapsed", () => {
  assert.equal(v({ text: "one line" }).collapseNote, undefined);
  for (const br of ["a\nb", "a\r\nb", "a\u2028b"]) assert.equal(v({ text: br }).collapseNote, PROMPT_PASTE ? undefined : "line breaks become spaces");
  assert.equal(v({ text: "a\tb" }).collapseNote, undefined);
});

test("replyView: the counter counts the normalised text (a collapsed line break is one char)", () => {
  assert.equal(v({ text: "a\n\n\nb" }).counter, PROMPT_PASTE ? "5 / 4000" : "3 / 4000");
  assert.equal(v({ text: "a\u0000b" }).counter, "2 / 4000");
});

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("text handling in the sources: text nodes only, no form, autocomplete off, no storage, no style attribute", () => {
  for (const f of ["ReplyDialog.tsx", "PaneHeader.tsx", "replyview.ts", "composer.ts"]) {
    const src = read(f);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/, f);
    assert.doesNotMatch(src, /<form/, f);
    assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie|indexedDB/, f);
    assert.doesNotMatch(src, /\bstyle=/, f);
  }
  const dlg = read("ReplyDialog.tsx");
  assert.match(dlg, /autocomplete="off"/);
  assert.match(dlg, /data-testid="reply-text"/);
  assert.match(dlg, /data-testid="reply-send"/);
  assert.match(dlg, /data-testid="reply-cancel"/);
  assert.match(dlg, /useLayoutEffect\(\(\) => \{[^}]*\.focus\(\)/, "the textarea is focused in a layout effect (inside the opening tap)");
  assert.match(dlg, /e\.key === "Enter" && \(e\.metaKey \|\| e\.ctrlKey\)/, "Cmd/Ctrl+Enter sends; plain Enter is a newline");
  assert.match(dlg, /e\.key === "Escape"/);
});

test("the Reply button: on every agent pane (any status), not on shells; it does not steal the terminal's focus", () => {
  const head = read("PaneHeader.tsx");
  assert.match(head, /p\.status !== undefined && <button type="button" class=\{`reply-btn\$\{replyIsPrimary\(p\.status\) \? " primary" : ""\}`\} data-testid="pane-reply" title="Reply \(r\)" aria-keyshortcuts="r" onPointerDown=\{keep\}/);
  assert.match(head, /aria-label=\{`Reply to \$\{p\.label\}`\}/);
  assert.doesNotMatch(head, /data-testid="pane-reply"[^>]*disabled/);
});

test("the terminal never takes focus while the dialog is open, and the dialog goes with the pane", () => {
  const pt = read("PaneTerminal.tsx");
  assert.equal((pt.match(/term\.focus\(\)/g) ?? []).length, 2);
  for (const line of pt.split("\n").filter((l) => /term\.focus\(\)/.test(l))) assert.match(line, /terminalMayFocus\(\)/, line.trim().slice(0, 80));
  assert.match(pt, /closeComposerFor\(session, pane\)/);
  assert.match(pt, /if \(offscreen\) \{[^}]*closeComposerFor\(session, pane\)/);
  assert.match(pt, /\(\) => \{ closeComposerFor\(session, pane\); closeScrollFor\(session, pane\); \}, \[session, pane\]/);
});

test("replyView: a chip-sourced unconfirmed state keeps the main button at Send (never Send again) and carries the chip's own warning; a draft-sourced one is unchanged", () => {
  const chip = replyView({ status: "unconfirmed", text: "", unbound: false, paneStatus: "idle", source: "chip", chip: "run the tests" });
  assert.equal(chip.sendLabel, "Send");
  assert.equal(chip.warning, undefined);
  assert.equal(chip.chipNote, 'Not confirmed: "run the tests" may have been delivered. Check the pane before you tap it again.');
  const draft = replyView({ status: "unconfirmed", text: "hello", unbound: false, paneStatus: "idle" });
  assert.equal(draft.sendLabel, "Send again");
  assert.equal(draft.warning, UNCONFIRMED_TEXT);
  assert.equal(draft.chipNote, undefined);
});

test("replyView: only an unconfirmed chip speaks; a delivered chip leaves no note (the dialog closes)", () => {
  assert.equal(replyView({ status: "sent", text: "", unbound: false, paneStatus: "idle", source: "chip", chip: "yes" }).chipNote, undefined);
  assert.equal(replyView({ status: "sent", text: "", unbound: false, paneStatus: "idle" }).chipNote, undefined);
  assert.equal(replyView({ status: "idle", text: "x", unbound: false, paneStatus: "idle", source: "chip", chip: "yes" }).chipNote, undefined, "only an unconfirmed state speaks");
});

test("replyView: chipsDisabled table", () => {
  const d = (status: ComposerStatus, paneStatus: AgentStatus | undefined) => replyView({ status, text: "", unbound: false, paneStatus }).chipsDisabled;
  assert.equal(d("idle", "idle"), false);
  assert.equal(d("idle", "done"), false);
  assert.equal(d("sent", "idle"), false);
  assert.equal(d("failed", "idle"), false);
  assert.equal(d("unconfirmed", "idle"), true, "an unconfirmed prompt blocks the chips until the owner resolves it (a late result must not be attributed to a new chip)");
  assert.equal(d("sending", "idle"), true);
  assert.equal(d("idle", "blocked"), true);
  assert.equal(d("idle", "working"), true);
  assert.equal(d("idle", "unknown"), true);
  assert.equal(d("idle", undefined), true);
  assert.equal(replyView({ status: "idle", text: "", unbound: false, paneStatus: "blocked" }).note, "Blocked: answer in the terminal (Take control).", "the reason is the existing note line");
});

test("ReplyDialog chips: the full text as a text node, in list order, a plain button with dir=auto, the focus stays in the textarea, no style, no raw HTML", () => {
  const src = readFileSync(new URL("ReplyDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /data-testid="quick-reply-row"/);
  assert.match(src, /<button key=\{`\$\{i\}:\$\{t\}`\} type="button" class="quick-chip" data-testid="quick-reply" dir="auto" disabled=\{v\.chipsDisabled\} onPointerDown=\{keep\} onClick=\{\(\) => sendQuick\(session, pane, t\)\}>\{t\}<\/button>/);
  assert.match(src, /chips\.map\(\(t, i\)/);
  assert.match(src, /chips\.length > 0 &&/, "hidden when the list is empty");
  assert.doesNotMatch(src, /\bstyle=|dangerouslySetInnerHTML|innerHTML|slice\(|substring\(|…`|truncate/);
  assert.match(src, /const keep = \(e: Event\) => e\.preventDefault\(\)/);
});

test("review 4: the main Send is disabled while a chip of this pane is unconfirmed (reopening the dialog clears it); a draft's unconfirmed keeps Send again enabled", () => {
  const chip = replyView({ status: "unconfirmed", text: "hello", unbound: false, paneStatus: "idle", source: "chip", chip: "yes" });
  assert.equal(chip.sendDisabled, true);
  assert.equal(chip.sendLabel, "Send");
  const draft = replyView({ status: "unconfirmed", text: "hello", unbound: false, paneStatus: "idle" });
  assert.equal(draft.sendDisabled, false);
  assert.equal(draft.sendLabel, "Send again");
});
