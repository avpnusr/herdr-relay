// The ONE inline composer of the Team Room [lc62 C3b]: the body of the terminals' Reply dialog (draft, attach, send, notes) without its backdrop, title and last-message block. The state is the shared
// composer (composer.ts: one slot, one draft per pane), so only one composer is ever mounted (the hero's goes while the drawer is open). The draft is a controlled <textarea>, every message a text node.
import { useLayoutEffect, useRef } from "preact/hooks";
import type { AgentStatus } from "../../../src/shared/protocol.ts";
import { attachAppended, attachState, attachView, clampSel, startAttach } from "../attach.ts";
import { PROMPT_MAX_CHARS, promptChars } from "../../../src/shared/prompt.ts";
import { attachNote } from "../attachment.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { containersStatus, isContainerSession, WHY_TEXT } from "../containers.ts";
import { closeComposerFor, composerState, draftOf, draftVersion, openComposer, sendPrompt, setDraft, swallowOpenRepeat } from "../composer.ts";
import { paneKey } from "../panes.ts";
import { replyView } from "../replyview.ts";
import { useSignal } from "../useSignal.ts";
import { Icon } from "./Icon.tsx";
import { workingHint } from "./roomview.ts";

const fieldSizing = (): boolean => typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content") === true;
/** The rows fallback for a browser without CSS field-sizing (room.css): rows, never a style attribute (CSP). */
function fitRows(t: HTMLTextAreaElement | null): void {
  if (t === null || fieldSizing()) return;
  t.rows = 1;
  const cs = getComputedStyle(t);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 || 24;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  t.rows = Math.max(1, Math.ceil((t.scrollHeight - pad) / lh));
}

/** `drawer` [lc74 T9a]: the drawer's placeholder and a counter only near the limit; the hero keeps its look. `autoFocus` is for an owner who reached the composer by an action (a push tap); a page load or a hero that changes by itself must never open the keyboard. */
export function RoomComposer({ session, pane, label, paneStatus, paneAgent, autoFocus = false, drawer = false }: { session: string; pane: string; label: string; paneStatus: AgentStatus | undefined; paneAgent?: string; autoFocus?: boolean; drawer?: boolean }) {
  const text = useRef<HTMLTextAreaElement>(null);
  const state = useSignal(composerState);
  useSignal(draftVersion); // a draft change (text, unbinding) re-renders
  const inContainer = isContainerSession(useSignal(containersStatus), session); // the upload route has no session: a container session would get a host path the agent cannot read
  const att = attachView(useSignal(attachState).get(paneKey(session, pane)));
  // the picture path is appended to the controlled value from outside: the caret is read in the render that sees the bump and restored in the layout effect below, only while the field has the focus
  const appended = useSignal(attachAppended);
  const seenAppended = useRef(appended);
  const caret = useRef<{ start: number; end: number } | undefined>(undefined);
  if (appended !== seenAppended.current) {
    seenAppended.current = appended;
    const t = text.current;
    caret.current = t !== null && document.activeElement === t ? { start: t.selectionStart, end: t.selectionEnd } : undefined;
  }
  const mine: typeof state = state.key === paneKey(session, pane) ? state : { status: "idle" };
  const d = draftOf(session, pane);
  const v = replyView({ status: mine.status, text: d.text, unbound: d.unbound, rebound: d.rebound === true, paneStatus, ...(paneAgent !== undefined ? { paneAgent } : {}), ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) });

  useLayoutEffect(() => {
    openComposer(session, pane);
    return () => closeComposerFor(session, pane);
  }, [session, pane]);
  // its own effect: autoFocus can turn true on a composer that is already mounted (a push tap for the only item); a re-render with the same value never re-runs it
  useLayoutEffect(() => {
    if (autoFocus) text.current?.focus();
  }, [autoFocus, session, pane]);
  useLayoutEffect(() => {
    const t = text.current;
    const c = clampSel(caret.current, t?.value.length ?? 0);
    caret.current = undefined;
    if (t !== null && c !== undefined && document.activeElement === t) t.setSelectionRange(c.start, c.end);
  }, [appended]);
  useLayoutEffect(() => { fitRows(text.current); }, [d.text]);

  const hint = workingHint(label, paneStatus, paneAgent);
  const send = () => { if (!v.sendDisabled) sendPrompt(session, pane); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Tab") e.stopPropagation(); // typing here must reach no shortcut of the page; Tab reaches the drawer's focus trap
    if (swallowOpenRepeat(e, d.text)) { e.preventDefault(); return; }
    if (e.key === "Escape") { e.preventDefault(); text.current?.blur(); return; } // nothing to close: the field just lets go
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); if (!e.repeat) send(); } // plain Enter stays a newline
  };

  return (
    <div class="r-composer" onKeyDown={onKey}>
      {inContainer && <p class="hint attach-unavailable" data-testid="attach-unavailable">{WHY_TEXT.attach}</p>}
      <div class="r-bar">
        <OwnerAvatar size={28} />
        {!inContainer && (
          <label class="r-attach" data-testid="attach-pick" title={attachNote()} aria-disabled={att.pickDisabled ? "true" : undefined}>
            <Icon name="paperclip" />
            <span class="r-visually-hidden">Attach picture</span>
            <input
              type="file" accept="image/*" class="attach-input" data-testid="attach-input" disabled={att.pickDisabled} aria-describedby="attach-note"
              onChange={(e) => { const input = e.currentTarget as HTMLInputElement; const f = input.files?.[0]; input.value = ""; if (f !== undefined) startAttach(session, pane, f); }}
            />
          </label>
        )}
        <textarea
          ref={text} class="r-reply-text" data-testid="room-hero-reply" aria-label={`Prompt for ${label}`} rows={1} placeholder={drawer ? `Message ${label}…` : "Write a reply…"}
          autocomplete="off" autocapitalize="sentences" spellcheck={true}
          value={d.text} onInput={(e) => setDraft(session, pane, (e.currentTarget as HTMLTextAreaElement).value)}
        />
        {(!drawer || v.over || promptChars(d.text) >= PROMPT_MAX_CHARS * 0.8) && <span class={`r-counter${v.over ? " over" : ""}`} data-testid="reply-counter">{v.counter}</span>}
        <button type="button" class="r-btn is-primary r-send" data-testid="room-hero-send" title={v.sendLabel} disabled={v.sendDisabled} onClick={send}><Icon name="send" /><span class="r-visually-hidden">{v.sendLabel}</span></button>
      </div>
      {!inContainer && <span class="r-visually-hidden attach-note" id="attach-note" data-testid="attach-note">{attachNote()}</span>}
      {!inContainer && att.status !== undefined && <p class="hint attach-status" role="status" data-testid="attach-status" data-kind={att.statusKind}>{att.status}</p>}
      {mine.status === "sending" && <p class="hint" role="status" data-testid="reply-sending">{v.sendLabel}</p>}
      {hint !== undefined && <p class="hint r-working" data-testid="reply-working">{hint}</p>}
      {v.collapseNote !== undefined && <p class="hint" data-testid="reply-collapse">{v.collapseNote}</p>}
      {v.note !== undefined && <p class="hint" role="status" data-testid="reply-note">{v.note}</p>}
      {v.stale !== undefined && <p class="hint" role="status" data-testid="reply-stale">{v.stale}</p>}
      {v.warning !== undefined && <p class="error" role="alert" data-testid="reply-warning">{v.warning}</p>}
      {mine.status === "failed" && mine.reason !== undefined && <p class="error" role="alert" data-testid="reply-error">{mine.reason}</p>}
      {v.chipNote !== undefined && <p class="error" role="alert" data-testid="reply-chip-note" dir="auto">{v.chipNote}</p>}
      {mine.status === "idle" && mine.reason !== undefined && <p class="hint" role="status" data-testid="reply-note-kept">{mine.reason}</p>}
      {d.note !== undefined && <p class="hint" role="status" data-testid="reply-draft-note">{d.note}</p>}
    </div>
  );
}
