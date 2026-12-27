// The title bar of a pane frame: state dot, name, state pill and the actions; the directory, the rows chip and Zoom live in the "⋯" pane menu. All text from herdr is sanitized and
// rendered as text nodes. The same element serves cell, zoom and single, so a variant change never re-creates the terminal below it.
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import type { PaneVariant } from "./term.ts";
import { Dot } from "./Dot.tsx";
import { avatarUrl, type Persona } from "./room/personas.ts";
import { cursorMarker, sizeChip } from "./tailview.ts";
import { StatusPill } from "./StatusPill.tsx";
import { useDismiss } from "./useDismiss.ts";
import { controlIsPrimary, escapeClosesMenu, menuHasContent, replyIsPrimary } from "./paneheader.ts";

export interface PaneHeaderProps {
  variant: PaneVariant;
  label: string;
  title: string;
  /** The person of an agent pane (room/roomview.ts personasOf: the same one the room card shows); its avatar shows before the title. A plain shell has none. */
  persona?: Persona;
  status?: AgentStatus;
  controlling: boolean;
  canControl: boolean;
  held: boolean;
  elsewhere: boolean;
  hasSel: boolean;
  hasInstance: boolean;
  cwd?: string;
  /** `term.rows` of the displayed terminal (the pty width is not claimed: no API exposes it). */
  rows?: number;
  /** Grid tail view (cells only): rows shown, rows cut above, the whole-pane choice, the cursor row inside the cut. */
  vis?: number;
  cut?: number;
  whole?: boolean;
  /** A tail/whole toggle just happened (keeps the chip a button while the fit settles). */
  togglePending?: boolean;
  cursorHidden?: boolean;
  onToggleWhole?(): void;
  onZoom(): void;
  onHistory(): void;
  /** SPIKE: the history overlay of this pane is open (the History button is a toggle) */
  historyOpen?: boolean;
  onReply(): void;
  onTakeControl(): void;
  onTakeOver(): void;
  onRelease(): void;
  /** Absent while the view fills the pane by itself [lc120]. */
  onFit?(): void;
  onPaste(): void;
  onCopy(): void;
}

export function PaneHeader(p: PaneHeaderProps) {
  const keep = (e: Event) => e.preventDefault(); // a click on a header button must not steal the terminal's focus away from typing
  const chip = p.rows === undefined ? undefined : sizeChip({ variant: p.variant, rows: p.rows, vis: p.vis ?? p.rows, cut: p.cut ?? 0, whole: p.whole ?? false, pending: p.togglePending ?? false });
  const marker = cursorMarker(p.controlling, p.cursorHidden ?? false);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useDismiss(open, wrap, close);
  useEffect(() => { // capture phase: the terminal keeps focus (the button does not take it), and xterm would send Escape to the agent and stop it before a bubbling listener sees it
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (!escapeClosesMenu(e)) return;
      e.preventDefault(); e.stopPropagation();
      const inside = wrap.current?.contains(document.activeElement) === true;
      setOpen(false);
      if (inside) menuBtn.current?.focus();
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, [open]);
  const cwd = p.cwd !== undefined && p.cwd !== "" ? sanitizeLabel(p.cwd, 1024) : undefined;
  const zoomable = p.variant !== "single";
  const hasMenu = menuHasContent({ cwd, chip: chip !== undefined, zoomable });
  // a double click on the bare header (not on a button, the menu or a chip) zooms like the Zoom button
  const dbl = (e: MouseEvent) => { if (zoomable && !(e.target as Element).closest("button, .pane-menu-wrap, .chip")) p.onZoom(); };
  return (
    <div class={`cell-head cell-head-${p.variant}`} onDblClick={dbl}>
      <Dot state={p.status ?? "unknown"} />
      {p.persona !== undefined && <img class="pane-av" src={avatarUrl(p.persona)} alt="" width={20} height={20} draggable={false} />}
      <span class="cell-title" title={p.title}>{p.label}</span>
      {p.status !== undefined && <StatusPill state={p.status} />}
      {marker !== undefined && <span class="chip chip-cursor" data-testid="cursor-hidden">{marker}</span>}
      {p.controlling && <span class="pill pill-blocked pill-control"><span class="pill-text">Controlling</span></span>}
      <span class="cell-actions">
        {!p.controlling && <button type="button" class={controlIsPrimary(p.status, p.controlling) ? "primary" : undefined} data-testid="take-control" disabled={!p.canControl} onPointerDown={keep} onClick={p.onTakeControl}>{p.elsewhere ? "Take control here" : "Take control"}</button>}
        {!p.controlling && p.held && <button type="button" data-testid="take-over" onClick={p.onTakeOver}>Take over</button>}
        {p.controlling && <button type="button" data-testid="release" onClick={p.onRelease}>Release</button>}
        {p.controlling && p.onFit && <button type="button" onClick={p.onFit} title="Resize the real pty of this pane to this screen">Fit pane to this screen</button>}
        {p.controlling && <button type="button" onClick={p.onPaste}>Paste</button>}
        {p.hasSel && <button type="button" onClick={p.onCopy}>Copy</button>}
        <button type="button" data-testid="pane-history" aria-pressed={p.historyOpen === true} disabled={!p.hasInstance} onClick={p.onHistory} aria-label={`History of ${p.label}`}>History</button>
        {p.status !== undefined && <button type="button" class={`reply-btn${replyIsPrimary(p.status) ? " primary" : ""}`} data-testid="pane-reply" title="Reply (r)" aria-keyshortcuts="r" onPointerDown={keep} onClick={p.onReply} aria-label={`Reply to ${p.label}`}>Reply</button>}
        {hasMenu && (
          <span class="pane-menu-wrap" ref={wrap}>
            <button type="button" ref={menuBtn} data-testid="pane-menu" aria-expanded={open} aria-label={`More for ${p.label}`} title="More" onPointerDown={keep} onClick={() => setOpen((v) => !v)}>⋯</button>
            {open && (
              <div class="pane-menu-body" data-testid="pane-menu-body">
                {cwd !== undefined && <span class="pane-menu-dir" title={cwd}>{cwd}</span>}
                {chip !== undefined && (chip.button
                  ? <button type="button" class="chip chip-size" data-testid="pane-size" title={chip.title} aria-pressed={chip.pressed} onPointerDown={keep} onClick={p.onToggleWhole}>{chip.text}</button>
                  : <span class="chip chip-size" data-testid="pane-size" title={chip.title}>{chip.text}</span>)}
                {zoomable && (
                  <button type="button" data-testid="pane-zoom" onPointerDown={keep} onClick={(e) => { const kb = e.detail === 0; close(); p.onZoom(); if (kb) menuBtn.current?.focus(); }} aria-label={p.variant === "zoom" ? "Back to tab layout" : `Zoom ${p.label}`}>
                    {p.variant === "zoom" ? "← Back to tab layout" : "Zoom"}
                  </button>
                )}
              </div>
            )}
          </span>
        )}
      </span>
    </div>
  );
}
