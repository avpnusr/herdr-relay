// How long an agent has been in its state, from the server's `since` (a server epoch ms, so a wrong phone clock does not matter: `now` is the server-offset clock).
import type { PaneNode } from "../../src/shared/protocol.ts";

const MIN = 60_000;
const CLOCK_SLACK_MS = 60_000; // a `since` this far ahead of `now` is clock noise, a bigger lead is garbage

/** "now" (under a minute or negative), "12 min", "2 h 5 min", "3 h". */
export function ageText(ms: number): string {
  if (!(ms >= MIN)) return "now"; // also NaN
  const min = Math.floor(ms / MIN);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** The age in ms, or undefined when the pane has no usable `since` (unset, not a number, negative, or more than a minute in the future). */
export function ageOf(p: PaneNode, now: number): number | undefined {
  const s: unknown = p.since;
  if (typeof s !== "number" || !Number.isFinite(s) || s < 0 || s > now + CLOCK_SLACK_MS) return undefined;
  return Math.max(0, now - s);
}

/** The text of the age label of an agent row: only for a pane that waits for you or works, and only with a valid `since`. */
export function rowAge(p: PaneNode, now: number): string | undefined {
  if (p.status !== "blocked" && p.status !== "done" && p.status !== "working") return undefined;
  const age = ageOf(p, now);
  return age === undefined ? undefined : ageText(age);
}
