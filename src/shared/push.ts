import { isPaneId, isSessionName, isTabId } from "../server/ids.ts";
import type { AgentStatus } from "./protocol.ts";

// Push notifications spec: only the lead alerts. The lead is the agent pane
// whose herdr agent name is empty, absent or exactly "lead" (rule A, widened).
export type AlertKind = "blocked" | "finished";
export type PushKind = AlertKind | "test";
export type DecisionAlertKind = "asked" | "result";

export function isLeadPane(p: { status?: AgentStatus; agentName?: string }): boolean {
  return (
    p.status !== undefined &&
    (p.agentName === undefined || p.agentName === "" || p.agentName === "lead")
  );
}

// The push payload is a fixed vocabulary: version, kind and the three ids,
// never terminal text, title or cwd (anti-goal). Kept under 512 bytes. The activity
// `seq` (activity feed spec) rides as the OPTIONAL LAST key: an invalid seq is
// omitted, and adding it may never cost the alert - over the cap, seq drops first.
const isSeq = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 2 ** 31;

export function buildPayload(
  kind: PushKind,
  ids?: { session: string; tab: string; pane: string },
  seq?: number,
): string | undefined {
  if (kind === "test") return JSON.stringify({ v: 1, kind: "test" });
  if (ids === undefined) return undefined;
  if (!isSessionName(ids.session) || !isTabId(ids.tab) || !isPaneId(ids.pane)) return undefined;
  if (isSeq(seq)) {
    const payload = JSON.stringify({ v: 1, kind, session: ids.session, tab: ids.tab, pane: ids.pane, seq });
    if (payload.length < 512) return payload; // seq is the LAST key
  }
  const plain = JSON.stringify({ v: 1, kind, session: ids.session, tab: ids.tab, pane: ids.pane });
  return plain.length < 512 ? plain : undefined; // the length rule applies AFTER seq
}

// Shape checks for subscription fields (the SSRF allowlist is applied in the
// push store, these guard the wire protocol only). Printable ASCII, no space
// or control char: new URL silently drops tabs/newlines, so they are caught here.
export const MAX_ENDPOINT_CHARS = 2048;
const ENDPOINT_RE = /^[\x21-\x7e]{1,2048}$/;
export function isEndpointShape(s: unknown): s is string {
  return typeof s === "string" && ENDPOINT_RE.test(s);
}

// RFC 8291 keys: a 65-byte P-256 public key and a 16-byte secret, base64url.
const P256DH_RE = /^[A-Za-z0-9_-]{87}$/;
export function isP256dh(s: unknown): s is string {
  return typeof s === "string" && P256DH_RE.test(s);
}
const AUTH_RE = /^[A-Za-z0-9_-]{22}$/;
export function isAuth(s: unknown): s is string {
  return typeof s === "string" && AUTH_RE.test(s);
}

// Usage alerts (usage alert spec): a payload from a closed vocabulary, never free text. The window is one of five names and the
// percent an integer; anything else is refused here, so no other data can ride in a usage push.
export const USAGE_WINDOWS = ["claude5h", "claude7d", "ollamaSession", "ollamaWeek", "ollamaCredits"] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];

/** [lc55] A spend-limit alert: a state enum, a validated session name and the limit in whole cents. */
export function buildBudgetPayload(state: unknown, session: unknown, limitCents: unknown): string | undefined {
  if (state !== "warn" && state !== "reached") return undefined;
  if (!isSessionName(session)) return undefined;
  if (typeof limitCents !== "number" || !Number.isInteger(limitCents) || limitCents < 1 || limitCents > 10_000_000) return undefined;
  return JSON.stringify({ v: 1, kind: "budget", state, session, limit: limitCents });
}

export function buildUsagePayload(window: unknown, pct: unknown, seq?: number): string | undefined {
  // membership in an ARRAY of strings: "__proto__", "constructor" and the like are just unequal strings
  if (typeof window !== "string" || !(USAGE_WINDOWS as readonly string[]).includes(window)) return undefined;
  if (typeof pct !== "number" || !Number.isInteger(pct) || pct < 0 || pct > 100) return undefined;
  if (isSeq(seq)) return JSON.stringify({ v: 1, kind: "usage", window, pct, seq }); // seq is the LAST key
  return JSON.stringify({ v: 1, kind: "usage", window, pct });
}


// Decision alerts (lc113-a2): fixed vocabulary, never agent text or task names. `asked` carries only the
// session; `result` adds the root assignment id (8 hex) for the landing page.
export const DECISION_ALERT_KINDS = ["asked", "result"] as const;
const DECISION_RESULT_ID_RE = /^[0-9a-f]{8}$/;
export function buildDecisionPayload(kind: unknown, session: unknown, a?: unknown): string | undefined {
  if (typeof kind !== "string" || !(DECISION_ALERT_KINDS as readonly string[]).includes(kind)) return undefined;
  if (!isSessionName(session)) return undefined;
  if (kind === "asked") return JSON.stringify({ v: 1, kind, session });
  if (typeof a !== "string" || !DECISION_RESULT_ID_RE.test(a)) return undefined;
  return JSON.stringify({ v: 1, kind: "result", session, a });
}
