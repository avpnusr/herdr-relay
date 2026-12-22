// The ONE liveness rule of a declared wait, for the cards and the handoff strip [lc62 X2]: at most 6 h old (the server's own bound) and not more than 60 s in the future (clock skew).
import { WAIT_MAX_AGE_MS } from "../../../src/shared/queueview.ts";

export const WAIT_FUTURE_SLACK_MS = 60_000;

export function isWaitLive<T extends { on?: unknown; text?: unknown; since?: unknown }>(w: T, now: number): w is T & { on: string; text: string; since: number } {
  return typeof w.on === "string" && typeof w.text === "string" && typeof w.since === "number" && Number.isFinite(w.since)
    && w.since <= now + WAIT_FUTURE_SLACK_MS && now - w.since <= WAIT_MAX_AGE_MS;
}
