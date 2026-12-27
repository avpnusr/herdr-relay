// The reply composer: ONE dialog (the composer slot), built on the .backdrop/.dialog pattern (a bottom sheet on a phone, centred from 700 px).
// The draft text is a controlled <textarea> value and every message is a text node; it is deliberately not inside a form element (no form history, no accidental submit).
import { Ago } from "./Ago.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import { attachAppended, attachState, attachView, clampSel, startAttach } from "./attach.ts";
import { attachNote } from "./attachment.ts";
import { containersStatus, isContainerSession, WHY_TEXT } from "./containers.ts";
import { composerState, draftOf, draftVersion, sendPrompt, sendQuick, setDraft, swallowOpenRepeat } from "./composer.ts";
import { ageLabel, askLastMessage, clearLastMessage, lastMessageKey, lastMessageOf, lastMessages, shouldReask, viewOf } from "./lastmessage.ts";
import { nowMs } from "./clock.ts";
import { paneKey } from "./panes.ts";
import { quickReplies } from "./quickreplies.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { replyView } from "./replyview.ts";
import { trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { Markdown } from "./Markdown.tsx";

const keep = (e: Event) => e.preventDefault(); // a chip tap must not take the focus (and the keyboard) away from the textarea

export function ReplyDialog({ session, pane, label, paneStatus, onClose }: { session: string; pane: string; label: string; paneStatus: AgentStatus | undefined; onClose(): void }) {
  const text = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const state = useSignal(composerState);
  const chips = useSignal(quickReplies);
  const ready = useSignal(settingsLoaded); // before the first `settings` push the list is the starters, not the owner's: no chips
  useSignal(draftVersion); // a draft change (text, unbinding) re-renders
  const inContainer = isContainerSession(useSignal(containersStatus), session); // the upload route has no session: a container session would get a host path the agent cannot read
  const att = attachView(useSignal(attachState).get(paneKey(session, pane)));
  // the picture path is appended to the controlled value from outside: the caret is read in the RENDER that sees the bump (the DOM still holds the old value and caret before Preact
  // commits the new one) and restored in the layout effect below, only while the textarea has the focus. No event tracking.
  const appended = useSignal(attachAppended);
  const seenAppended = useRef(appended);
  const caret = useRef<{ start: number; end: number } | undefined>(undefined);
  if (appended !== seenAppended.current) {
    seenAppended.current = appended;
    const t = text.current;
    caret.current = t !== null && document.activeElement === t ? { start: t.selectionStart, end: t.selectionEnd } : undefined;
  }
  // the agent's last message [lc61]: asked when the dialog opens (and when the instance becomes known), once more when the pane turns idle/done; shown only when it is for THIS pane and has text
  const instance = useSignal(trees).get(session)?.instance ?? "";
  const entry = lastMessageOf(useSignal(lastMessages), session, pane);
  const [openKey, setOpenKey] = useState<string | undefined>(undefined); // the key whose full text is open: another pane's entry starts collapsed
  const firstAskAt = useRef(0);
  const reasked = useRef(false);
  const prevStatus = useRef(paneStatus);
  useEffect(() => {
    firstAskAt.current = Date.now();
    reasked.current = false;
    askLastMessage(session, pane);
    return () => clearLastMessage(session, pane); // only its own entry (never another pane's)
  }, [session, pane, instance]);
  useEffect(() => {
    if (!reasked.current && shouldReask(prevStatus.current, paneStatus, firstAskAt.current, Date.now())) { reasked.current = true; askLastMessage(session, pane); }
    prevStatus.current = paneStatus;
  }, [paneStatus]);
  const lastKey = lastMessageKey(session, pane);
  const last = entry !== undefined && entry.status === "ok" && entry.text !== "" ? entry : undefined;
  const lastView = last !== undefined ? viewOf(last) : undefined;
  const expanded = last !== undefined && openKey === lastKey;
  const lastAge = last !== undefined ? ageLabel(last.at, nowMs()) : undefined;
  const mine: typeof state = state.key === paneKey(session, pane) ? state : { status: "idle" };
  const d = draftOf(session, pane);
  const v = replyView({ status: mine.status, text: d.text, unbound: d.unbound, rebound: d.rebound === true, paneStatus, ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) });

  // layout effect: it runs inside the tap that opened the dialog, which is what makes iOS open the keyboard
  useLayoutEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    text.current?.focus();
    return () => { if (opener.current?.isConnected) opener.current.focus?.(); };
  }, []);
  useLayoutEffect(() => {
    const t = text.current;
    const c = clampSel(caret.current, t?.value.length ?? 0);
    caret.current = undefined;
    if (t !== null && c !== undefined && document.activeElement === t) t.setSelectionRange(c.start, c.end);
  }, [appended]);
  // delivery confirmed: close at once (a layout effect, so no frame of the finished dialog is painted); a stale "sent" cannot close a reopened dialog, openComposer resets it first
  useLayoutEffect(() => { if (mine.status === "sent") onClose(); }, [mine.status]);

  const send = () => { if (!v.sendDisabled) sendPrompt(session, pane); };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // typing here must reach no shortcut of the page
    if (swallowOpenRepeat(e, d.text)) { e.preventDefault(); return; } // a held `r` that opened the dialog must not type r's into it
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); if (!e.repeat) send(); } // plain Enter stays a newline
  };

  return (
    <div class="backdrop" onKeyDown={onKey}>
      <div class="dialog reply-dialog" role="dialog" aria-modal="true" aria-labelledby="reply-title" data-testid="reply-dialog">
        <h2 id="reply-title">Reply to {label}</h2>
        {last !== undefined && lastView !== undefined && (
          <section class="reply-last" data-testid="reply-last" aria-label="Last message of the agent">
            <p class="reply-last-label" data-testid="reply-last-label">Last message{lastAge !== undefined && <>, <Ago at={last!.at} text={lastAge} /></>}</p>
            {expanded
              ? <div class="reply-last-text expanded" id="reply-last-text" data-testid="reply-last-text" dir="auto" tabindex={0} role="region" aria-label="Full last message"><Markdown text={lastView.full} links={false} /></div>
              : <div class="reply-last-text" id="reply-last-text" data-testid="reply-last-text" dir="auto" tabindex={0} role="region" aria-label="Last message, scrollable"><Markdown text={lastView.text} links={false} /></div>}
            {!lastView.fits && (
              <button type="button" class="reply-last-toggle" data-testid="reply-last-toggle" aria-expanded={expanded} aria-controls="reply-last-text" onPointerDown={keep} onClick={() => setOpenKey(expanded ? undefined : lastKey)}>{expanded ? "Show less" : "Show all"}</button>
            )}
          </section>
        )}
        {ready && chips.length > 0 && (
          // the FULL text of every chip as a text node (wrapping, no ellipsis): what is shown is exactly what a tap sends
          <div class="quick-row" data-testid="quick-reply-row" role="group" aria-label="Quick replies">
            {chips.map((t, i) => (
              <button key={`${i}:${t}`} type="button" class="quick-chip" data-testid="quick-reply" dir="auto" disabled={v.chipsDisabled} onPointerDown={keep} onClick={() => sendQuick(session, pane, t)}>{t}</button>
            ))}
          </div>
        )}
        <textarea
          ref={text} class="reply-text" data-testid="reply-text" aria-label={`Prompt for ${label}`} rows={5}
          autocomplete="off" autocapitalize="sentences" spellcheck={true}
          value={d.text} onInput={(e) => setDraft(session, pane, (e.currentTarget as HTMLTextAreaElement).value)}
        />
        {inContainer && <p class="hint attach-unavailable" data-testid="attach-unavailable">{WHY_TEXT.attach}</p>}
        {!inContainer && (
          <div class="attach-row">
            <label class="attach-pick" data-testid="attach-pick" aria-disabled={att.pickDisabled ? "true" : undefined}>
              <span>Attach picture</span>
              <input
                type="file" accept="image/*" class="attach-input" data-testid="attach-input" disabled={att.pickDisabled} aria-describedby="attach-note"
                onChange={(e) => { const input = e.currentTarget as HTMLInputElement; const f = input.files?.[0]; input.value = ""; if (f !== undefined) startAttach(session, pane, f); }}
              />
            </label>
            <span class="hint attach-note" id="attach-note" data-testid="attach-note">{attachNote()}</span>
          </div>
        )}
        {!inContainer && att.status !== undefined && <p class="hint attach-status" role="status" data-testid="attach-status" data-kind={att.statusKind}>{att.status}</p>}
        <div class="reply-meta">
          <span class={`reply-counter${v.over ? " over" : ""}`} data-testid="reply-counter">{v.counter}</span>
          {v.collapseNote !== undefined && <span class="hint" data-testid="reply-collapse">{v.collapseNote}</span>}
        </div>
        {v.note !== undefined && <p class="hint" role="status" data-testid="reply-note">{v.note}</p>}
        {v.stale !== undefined && <p class="hint" role="status" data-testid="reply-stale">{v.stale}</p>}
        {v.warning !== undefined && <p class="error" role="alert" data-testid="reply-warning">{v.warning}</p>}
        {mine.status === "failed" && mine.reason !== undefined && <p class="error" role="alert" data-testid="reply-error">{mine.reason}</p>}
        {v.chipNote !== undefined && <p class="error" role="alert" data-testid="reply-chip-note" dir="auto">{v.chipNote}</p>}
        {mine.status === "idle" && mine.reason !== undefined && <p class="hint" role="status" data-testid="reply-note-kept">{mine.reason}</p>}
        {d.note !== undefined && <p class="hint" role="status" data-testid="reply-draft-note">{d.note}</p>}
        <div class="dialog-actions">
          <button type="button" data-testid="reply-cancel" onClick={onClose}>Cancel</button>
          <button type="button" class="primary" data-testid="reply-send" disabled={v.sendDisabled} onClick={send}>{v.sendLabel}</button>
        </div>
      </div>
    </div>
  );
}
