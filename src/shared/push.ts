import { isPaneId, isSessionName, isTabId } from "../server/ids.ts";
import type { AgentStatus } from "./protocol.ts";

// Push notifications spec: only the lead alerts. The lead is the agent pane
// whose herdr agent name is empty, absent or exactly "lead" (rule A, widened).
export type AlertKind = "blocked" | "finished";
export type PushKind = AlertKind | "test";

export function isLeadPane(p: { status?: AgentStatus; agentName?: string }): boolean {
  return (
    p.status !== undefined &&
    (p.agentName === undefined || p.agentName === "" || p.agentName === "lead")
  );
}

// The push payload is a fixed vocabulary: version, kind and the three ids,
// never terminal text, title or cwd (anti-goal). Kept under 512 bytes.
export function buildPayload(
  kind: PushKind,
  ids?: { session: string; tab: string; pane: string },
): string | undefined {
  if (kind === "test") return JSON.stringify({ v: 1, kind: "test" });
  if (ids === undefined) return undefined;
  if (!isSessionName(ids.session) || !isTabId(ids.tab) || !isPaneId(ids.pane)) return undefined;
  const payload = JSON.stringify({ v: 1, kind, session: ids.session, tab: ids.tab, pane: ids.pane });
  return payload.length < 512 ? payload : undefined;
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

export function buildUsagePayload(window: unknown, pct: unknown): string | undefined {
  // membership in an ARRAY of strings: "__proto__", "constructor" and the like are just unequal strings
  if (typeof window !== "string" || !(USAGE_WINDOWS as readonly string[]).includes(window)) return undefined;
  if (typeof pct !== "number" || !Number.isInteger(pct) || pct < 0 || pct > 100) return undefined;
  return JSON.stringify({ v: 1, kind: "usage", window, pct });
}
