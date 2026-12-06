// SSRF gate for Web Push subscriptions (push spec: Subscriptions). The server POSTs to a
// client-supplied URL, so only https URLs on a known push service host are accepted.
import { isIP } from "node:net";
import { isEndpointShape } from "../shared/push.ts";

export const PUSH_HOSTS: readonly string[] = ["fcm.googleapis.com", "push.apple.com", "updates.push.services.mozilla.com", "notify.windows.com"];

/** The canonical `URL.href` of an acceptable push endpoint, or undefined. Never throws. */
export function canonicalEndpoint(raw: unknown): string | undefined {
  // shape FIRST: new URL silently drops tabs and newlines, so a smuggled one must never get that far
  if (!isEndpointShape(raw)) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:") return undefined;
  if (u.username !== "" || u.password !== "") return undefined;
  if (u.port !== "") return undefined; // :443 is already dropped by the parser, anything else stays
  const host = u.hostname; // lowercased, punycode
  if (host === "" || host.endsWith(".") || host.startsWith("[") || isIP(host) !== 0) return undefined;
  if (!PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return undefined;
  u.hash = ""; // a fragment never reaches the server: #a and #b are the same endpoint
  return u.href;
}
