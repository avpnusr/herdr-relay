// The title bar of a pane frame: state dot, name, state pill, directory and size chips, and the actions. All text from herdr is sanitized and
// rendered as text nodes. The same element serves cell, zoom and single, so a variant change never re-creates the terminal below it.
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import type { PaneVariant } from "./term.ts";
import { Dot } from "./Dot.tsx";
import { cursorMarker, sizeChip } from "./tailview.ts";
import { StatusPill } from "./StatusPill.tsx";

export interface PaneHeaderProps {
  variant: PaneVariant;
  label: string;
  title: string;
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
  onFit(): void;
  onPaste(): void;
  onCopy(): void;
}

export function PaneHeader(p: PaneHeaderProps) {
  const keep = (e: Event) => e.preventDefault(); // a click on a header button must not steal the terminal's focus away from typing
  const chip = p.rows === undefined ? undefined : sizeChip({ variant: p.variant, rows: p.rows, vis: p.vis ?? p.rows, cut: p.cut ?? 0, whole: p.whole ?? false, pending: p.togglePending ?? false });
  const marker = cursorMarker(p.controlling, p.cursorHidden ?? false);
  return (
    <div class={`cell-head cell-head-${p.variant}`}>
      <Dot state={p.status ?? "unknown"} />
      <span class="cell-title" title={p.title}>{p.label}</span>
      {p.status !== undefined && <StatusPill state={p.status} />}
      {p.cwd !== undefined && p.cwd !== "" && <span class="chip chip-dir" title={sanitizeLabel(p.cwd, 1024)}>{sanitizeLabel(p.cwd, 1024)}</span>}
      {chip !== undefined && (chip.button
        ? <button type="button" class="chip chip-size" data-testid="pane-size" title={chip.title} aria-pressed={chip.pressed} onPointerDown={keep} onClick={p.onToggleWhole}>{chip.text}</button>
        : <span class="chip chip-size" data-testid="pane-size" title={chip.title}>{chip.text}</span>)}
      {marker !== undefined && <span class="chip chip-cursor" data-testid="cursor-hidden">{marker}</span>}
      {p.controlling && <span class="pill pill-blocked pill-control"><span class="pill-text">Controlling</span></span>}
      <span class="cell-actions">
        {!p.controlling && <button type="button" class="primary" data-testid="take-control" disabled={!p.canControl} onPointerDown={keep} onClick={p.onTakeControl}>{p.elsewhere ? "Take control here" : "Take control"}</button>}
        {!p.controlling && p.held && <button type="button" data-testid="take-over" onClick={p.onTakeOver}>Take over</button>}
        {p.controlling && <button type="button" data-testid="release" onClick={p.onRelease}>Release</button>}
        {p.controlling && <button type="button" onClick={p.onFit} title="Resize the real pty of this pane to this screen">Fit pane to this screen</button>}
        {p.controlling && <button type="button" onClick={p.onPaste}>Paste</button>}
        {p.hasSel && <button type="button" onClick={p.onCopy}>Copy</button>}
        <button type="button" data-testid="pane-history" aria-pressed={p.historyOpen === true} disabled={!p.hasInstance} onClick={p.onHistory} aria-label={`History of ${p.label}`}>History</button>
        {p.variant !== "single" && (
          <button type="button" data-testid="pane-zoom" onClick={p.onZoom} aria-label={p.variant === "zoom" ? "Back to tab layout" : `Zoom ${p.label}`}>
            {p.variant === "zoom" ? "← Back to tab layout" : "Zoom"}
          </button>
        )}
        {p.status !== undefined && <button type="button" class="reply-btn" data-testid="pane-reply" title="Reply (r)" aria-keyshortcuts="r" onPointerDown={keep} onClick={p.onReply} aria-label={`Reply to ${p.label}`}>Reply</button>}
      </span>
    </div>
  );
}
