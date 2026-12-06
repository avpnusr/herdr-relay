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

export type Probe = { state: "authed"; browsers: number } | { state: "denied" } | { state: "unknown" };

/**
 * Boot check of the cookie session. Only a 401 is a definitive "log in"; a proxy error, a restarting server (502/503/429 ...)
 * or a network failure is "unknown" and must neither show the login form nor count as logged in.
 * `browsers` is the number of active browser sessions (`/api/me`), shown next to "Log out all browsers".
 */
export async function probeAuth(fetchFn: typeof fetch = fetch): Promise<Probe> {
  try {
    const res = await fetchFn("/api/me", { credentials: "same-origin" });
    if (res.status === 401) return { state: "denied" };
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

/** Ends this login (or every login). Same-origin POST: the browser adds the Origin header the server requires. */
export async function logout(all: boolean, fetchFn: typeof fetch = fetch): Promise<void> {
  try { await fetchFn(all ? "/api/logout-all" : "/api/logout", { method: "POST", credentials: "same-origin" }); } catch { /* the server closes our socket anyway */ }
}
