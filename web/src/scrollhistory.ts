// Pure helpers of the scrollable history overlay. The History button of a pane toggles a read-only terminal laid over the
// live one, loaded with the pane's last lines (with colours) or, for a pi pane, its conversation. The live window itself never reacts to scrolling: there is NO scroll/touch/key trigger and NO gesture exit;
// the view is left only by the Live pill, Esc, the History button, or typing (which would otherwise go to the live terminal unseen).

import type { HistoryView } from "./scrollstate.ts";

export const REFRESH_MS = 3000; // above the server's 2 s per-pane history cooldown
export const SCROLLBAR_PX = 14; // room kept for xterm's own scrollbar when the grid is fitted
export const HISTORY_LINES = 3000;
export const OVERLAY_SCROLLBACK = HISTORY_LINES + 200;
/** The conversation view holds up to 768 KiB of text (about this many rows); xterm keeps that many rows in memory only while the overlay is open. */
export const overlayScrollback = (view: HistoryView): number => (view === "conversation" ? 15000 : OVERLAY_SCROLLBACK);
/** Conversation only for a pi pane of a host session (container sessions and other agents keep the screen view). */
export const defaultView = (agent: string | undefined, container: boolean): HistoryView => (agent === "pi" && !container ? "conversation" : "screen");

export interface KeyLike { key: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }
export const keyCloses = (e: KeyLike): boolean => e.key === "Escape";
/** Typing while the overlay is open would go to the live terminal unseen (control mode): a typing key returns to live. Ctrl/Cmd combos (copy) do not. */
export const keyReturnsLive = (e: KeyLike): boolean => !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === "Enter" || e.key === "Backspace" || e.key === "Tab");

/** Where a key event happened relative to THIS pane: inside it (its header, the overlay, its live terminal), on the page body (nothing focused), or somewhere else (another pane, the reply dialog, the settings). */
export type KeyWhere = "inside" | "body" | "outside" | "search"; // search = inside the search row (its input and buttons)

/**
 * What the open history view does with a key: "close" = close the view AND swallow the key (so a typed key never reaches the live terminal unseen; the owner sees the live
 * terminal and types again), "ignore" = leave the key alone. Esc closes from inside the pane or with nothing focused (in the search row it closes only the search; Ctrl/Cmd+F inside the pane opens it); typing keys only from inside the pane;
 * Ctrl/Cmd/Alt combos (copy) and navigation keys never; keys in any other element never.
 */
export function keyDecision(e: KeyLike, where: KeyWhere): "close" | "ignore" | "closeSearch" | "openSearch" {
  if (where === "search") return keyCloses(e) ? "closeSearch" : (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f" ? "openSearch" : "ignore"; // typing in the search input is typing, not "return to live"; Ctrl+F again refocuses it (not the browser's find)
  if (where === "outside") return "ignore";
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") return where === "inside" ? "openSearch" : "ignore"; // elsewhere the browser's own find stays
  if (keyCloses(e)) return "close";
  return where === "inside" && keyReturnsLive(e) ? "close" : "ignore";
}

/** The buffer's view is at the newest line (viewportY is the top row of the view, baseY the top row when scrolled to the bottom). */
export const atBottom = (viewportY: number, baseY: number): boolean => viewportY >= baseY;

/** Refresh only while open, at the bottom (never while the owner reads further up: the view must not jump), idle, on a visible page, not while a search is active, not for the plain-text fallback (`slow`: herdr needs seconds for that read, so a 3 s tick would keep the pane busy; Refresh stays), and not more often than every ~3 s. */
export function shouldRefresh(o: { open: boolean; atBottom: boolean; loading: boolean; visible: boolean; searching: boolean; slow: boolean; now: number; lastAt: number }): boolean {
  return o.open && o.atBottom && !o.loading && o.visible && !o.searching && !o.slow && o.now - o.lastAt >= REFRESH_MS;
}

/** The reply text for xterm: bare LF would only move down, so every line break becomes CRLF (an existing CRLF stays one). */
export const toTerminalText = (s: string): string => s.replace(/\r?\n/g, "\r\n");

/** Columns and rows of a read-only terminal that fills a box with a given cell size, leaving room for the scrollbar. At least 2 x 1. */
export function fitGrid(box: { w: number; h: number }, cell: { w: number; h: number }): { cols: number; rows: number } {
  if (!(cell.w > 0) || !(cell.h > 0)) return { cols: 2, rows: 1 };
  return { cols: Math.max(2, Math.floor((box.w - SCROLLBAR_PX) / cell.w)), rows: Math.max(1, Math.floor(box.h / cell.h)) };
}

/** Own touch scrolling inside the overlay (xterm's gesture handling did not react to touch drags): lines for a finger move; a finger moving DOWN shows OLDER lines (negative). */
export const touchScrollLines = (dyPx: number, cellH: number): number => (cellH > 0 && Number.isFinite(dyPx) ? -Math.trunc(dyPx / cellH) || 0 : 0);

/** A readable size on a phone: the history re-wraps to the width, so a narrow box does not have to use the live terminal's tiny font. */
export const overlayFont = (live: number, boxW: number): number => (boxW < 600 ? Math.max(live, 12) : live);

// Defence in depth (the server already keeps only SGR): colour sequences, LF, TAB and printable text pass; every other control, sequence or bidi override is dropped.
const KEEP = /\u001b\[[0-9;:]{0,64}m|[\n\t]|[^\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁦-⁩﻿\u00ad\u2028\u2029\u2060-\u2064\ufff9-\ufffb]+/g; // + soft hyphen, line/paragraph separators, invisible operators, interlinear annotation (spoofing only, no escape)
export const onlySgr = (raw: string): string => (raw.match(KEEP) ?? []).join("");

export const LIVE_LABEL = "Live";
export const REFRESH_LABEL = "Refresh";
export const LOADING_TEXT = "Loading history…";
export const TRUNCATED_TEXT = "Truncated: only the most recent part is shown.";
export const HISTORY_LABEL = "Scrollable history";
export const SCREEN_LABEL = "Screen";
export const CONVERSATION_LABEL = "Conversation";
export const TEXT_NOTE = "No colours: this pane keeps no coloured scrollback.";
export const NO_CONVERSATION_NOTE = "Conversation is not available for this pane.";

/** The one line of the bar: an error, else loading, else the notes that apply (the no-conversation note stays once the pane was found without one). */
export function historyNote(st: { loading: boolean; text?: string; truncated: boolean; note?: "text"; error?: string } | undefined, noConv: boolean): string | undefined {
  if (st?.error !== undefined) return errorText(st.error);
  if (st === undefined || st.text === undefined) return LOADING_TEXT; // a refresh with text on screen keeps its notes (no flicker every 3 s)
  const parts = [...(st.note === "text" ? [TEXT_NOTE] : []), ...(st.truncated ? [TRUNCATED_TEXT] : []), ...(noConv ? [NO_CONVERSATION_NOTE] : [])];
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export function errorText(code: string | undefined): string {
  switch (code) {
    case "limit": return "Too many history requests. Wait a moment, then press Refresh.";
    case "not_found": return "The pane changed. Go back to the live view.";
    case "no_conversation": return NO_CONVERSATION_NOTE;
    default: return "History is not available. Press Refresh to try again.";
  }
}

export const SEARCH_LABEL = "Search";
export const SEARCH_INPUT_LABEL = "Search history";
export const SEARCH_PREV_LABEL = "Previous match";
export const SEARCH_NEXT_LABEL = "Next match";
export const SEARCH_CLOSE_LABEL = "Close search";
export const SEARCH_DEBOUNCE_MS = 150;
export const SEARCH_LIMIT = 1000; // the add-on's highlight limit: above it the count is "1000+"

/** The match count beside the search input: "3 / 17", "no match", "..." while unknown (after a rewrite), "1000+" over the highlight limit. */
export function searchLabel(r: { resultIndex: number; resultCount: number } | undefined, query: string): string {
  if (query === "") return "";
  if (r === undefined) return "...";
  if (r.resultCount === 0) return "no match";
  const count = r.resultCount >= SEARCH_LIMIT ? `${SEARCH_LIMIT}+` : String(r.resultCount);
  if (r.resultIndex < 0) return r.resultCount === 1 ? "1 match" : `${count} matches`;
  return `${r.resultIndex + 1} / ${count}`;
}
