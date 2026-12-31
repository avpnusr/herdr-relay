import { gateInfo } from "./setup/gate.ts";

/** Re-checks the cookie session after the socket dropped: the server kills sockets whose login ended. */
export async function stillAuthed(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn("/api/me", { credentials: "same-origin" });
    // only 401 says the session is gone; a proxy error or restarting server must not log the user out
    return res.status !== 401;
  } catch {
    return true; // a network hiccup must not log the user out
  }
}

export type Probe = { state: "authed"; browsers: number } | { state: "denied" } | { state: "unknown" } | { state: "gate"; expired: boolean };

/**
 * Boot check of the cookie session. Only a 401 is a definitive "log in"; a proxy error, a restarting server (502/503/429 ...)
 * or a network failure is "unknown" and must neither show the login form nor count as logged in.
 * "gate": a server without a login token knows no /api/me (404); only then /api/setup is asked, so a normal server sees no extra request.
 * `browsers` is the number of active browser sessions (`/api/me`), shown next to "Log out all browsers".
 */
export async function probeAuth(fetchFn: typeof fetch = fetch): Promise<Probe> {
  try {
    const res = await fetchFn("/api/me", { credentials: "same-origin" });
    if (res.status === 401) return { state: "denied" };
    if (res.status === 404) {
      const g = await gateInfo(fetchFn);
      return typeof g === "object" ? { state: "gate", expired: g.expired } : { state: "unknown" };
    }
    if (res.status !== 200) return { state: "unknown" };
    const body: unknown = await res.json().catch(() => undefined);
    const n = typeof body === "object" && body !== null ? (body as { browsers?: unknown }).browsers : undefined;
    return { state: "authed", browsers: typeof n === "number" && Number.isFinite(n) ? n : 0 };
  } catch {
    return { state: "unknown" };
  }
}

/** Seconds-scale backoff for the boot probe: 1 s, 2 s, 4 s ... capped at 15 s. */
export const probeDelay = (attempt: number): number => Math.min(15_000, 1000 * 2 ** attempt);

/**
 * "saved": ended (401 on a single logout: the login was already invalid).
 * "expired": 401 on logout-all, so nothing ended on the other browsers.
 * "unsaved": the server's 500, it could not save it (it cleared the cookie anyway), so a restart may bring the login back.
 * "unreached": no answer, or one that did not end the login (proxy, rate limit): the cookie is still there.
 */
export type LogoutResult = "saved" | "expired" | "unsaved" | "unreached" | "agents_on";

/** Ends this login (or every login). Same-origin POST: the browser adds the Origin header the server requires.
 *  `agentsOff` [w114e39fb-f6]: log out all also turns Integrations off; "agents_on": logged out, but that did not happen. */
export async function logout(all: boolean, fetchFn: typeof fetch = fetch, agentsOff?: true): Promise<LogoutResult> {
  try {
    const off = all && agentsOff === true;
    const res = await fetchFn(all ? "/api/logout-all" : "/api/logout", { method: "POST", credentials: "same-origin", ...(off ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentsOff: true }) } : {}) });
    if (res.status === 401) return all ? "expired" : "saved";
    if (!res.ok) return res.status === 500 ? "unsaved" : "unreached";
    if (!off) return "saved";
    const answer = await res.json().catch(() => undefined) as { agentsOff?: unknown } | undefined;
    return answer?.agentsOff === true ? "saved" : "agents_on"; // only the server's yes counts
  } catch { return "unreached"; }
}
