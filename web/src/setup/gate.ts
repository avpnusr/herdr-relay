// The unlock screen's HTTP side (a server that has no login token yet). The code and the token travel in POST bodies only and are never stored.
import { parseSetupClaimRes, parseSetupGateInfo } from "../../../src/shared/setup.ts";

interface Failed<W> { ok: false; why: W; wait?: number }
export type ClaimResult = { ok: true; token: string } | Failed<"refused" | "limit" | "address" | "unreached">;
export type ConfirmResult = { ok: true } | Failed<"exists" | "refused" | "limit" | "address" | "unreached">;

/** 401: wrong or expired code; 404: the server has left setup mode. The screen asks which. */
const gone = (status: number): boolean => status === 401 || status === 404;

/** 403/421: the server does not know the address the page was opened at (its Origin and Host checks). */
const wrongAddress = (status: number): boolean => status === 403 || status === 421;

const post = (fetchFn: typeof fetch, url: string, body: unknown): Promise<Response> =>
  fetchFn(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 429 with the server's Retry-After, when it is a sane number of seconds. */
function limitedBy(res: Response): Failed<"limit"> {
  const wait = Number(res.headers.get("Retry-After"));
  return { ok: false, why: "limit", ...(Number.isInteger(wait) && wait > 0 && wait <= 3600 ? { wait } : {}) };
}

/** "normal": the server is past setup (it answers 404 here). */
export async function gateInfo(fetchFn: typeof fetch = fetch): Promise<{ expired: boolean } | "normal" | "unknown"> {
  try {
    const res = await fetchFn("/api/setup", { credentials: "same-origin" });
    if (res.status === 404) return "normal";
    const g = res.status === 200 ? parseSetupGateInfo(await res.text()) : undefined;
    return g === undefined ? "unknown" : { expired: g.expired };
  } catch {
    return "unknown";
  }
}

/** `code` in its canonical form (normalizeSetupCode). */
export async function claim(code: string, fetchFn: typeof fetch = fetch): Promise<ClaimResult> {
  try {
    const res = await post(fetchFn, "/api/setup/claim", { code });
    if (res.status === 200) {
      const r = parseSetupClaimRes(await res.text());
      return r === undefined ? { ok: false, why: "unreached" } : { ok: true, token: r.token };
    }
    if (res.status === 429) return limitedBy(res);
    return { ok: false, why: gone(res.status) ? "refused" : wrongAddress(res.status) ? "address" : "unreached" };
  } catch {
    return { ok: false, why: "unreached" };
  }
}

export async function confirm(code: string, token: string, fetchFn: typeof fetch = fetch): Promise<ConfirmResult> {
  try {
    const res = await post(fetchFn, "/api/setup/confirm", { code, token });
    if (res.status === 200) return { ok: true };
    if (res.status === 429) return limitedBy(res);
    return { ok: false, why: res.status === 409 ? "exists" : gone(res.status) ? "refused" : wrongAddress(res.status) ? "address" : "unreached" };
  } catch {
    return { ok: false, why: "unreached" };
  }
}

export type LoginResult = "ok" | "refused" | "unreached";

/**
 * After confirm the server swaps the unlock screen for the app: until then the login answers 503 or 404, so those are tried again. A connection error ends it:
 * the port is never closed in a healthy change-over, so the server has died, and another local process could take the port and receive the token.
 */
export async function loginWithToken(token: string, fetchFn: typeof fetch = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<LoginResult> {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await post(fetchFn, "/api/login", { token });
      if (res.ok) return "ok";
      if (res.status === 401) return "refused"; // the only verdict on the token
      if (res.status !== 503 && res.status !== 404) return "unreached";
    } catch {
      return "unreached";
    }
    await sleep(1000);
  }
  return "unreached";
}
