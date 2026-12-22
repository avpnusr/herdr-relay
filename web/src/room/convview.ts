// [lc64 F5b] Pure helpers of the conversation view: which body to show, and the stick-to-bottom test. No DOM, no signals.
import type { ThreadState } from "../threadstore.ts";

export type ConvBody = "loading" | "none" | "empty" | "items";
/** Entries win (a re-ask keeps showing them); nothing yet or a wait without entries is `loading`. */
export const convBody = (t: ThreadState | undefined): ConvBody => (t === undefined ? "loading" : t.status === "none" ? "none" : t.entries.length > 0 ? "items" : t.status === "loading" ? "loading" : "empty");

export const STICK_PX = 24;
/** True while the reader is at (within 24 px of) the bottom: new items then scroll into view. */
export const shouldStick = (scrollTop: number, clientHeight: number, scrollHeight: number): boolean => scrollTop + clientHeight >= scrollHeight - STICK_PX;
