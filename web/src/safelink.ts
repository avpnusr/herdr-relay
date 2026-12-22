// [lc76 1e] The one http(s) link validator, shared by terminal links and markdown. It returns the normalised href
// (`new URL(text).href`: IDN hosts come out as punycode, so look-alike domains are visible), or undefined when the
// URL is refused: not http(s), missing `//`, a backslash, credentials, controls/space, bidi/zero-width, over 2048
// chars, or the app's own origin (such a link carries the login and can open `?reply=<pane>` or `?inputdiag=1`).
const BAD = /[\u0000-\u0020\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const SCHEME = /^https?:\/\//i;

function pageOrigin(): string | undefined {
  const g = globalThis as unknown as { location?: { origin?: unknown } };
  const origin = g.location?.origin;
  return typeof origin === "string" && origin !== "" && origin !== "null" ? origin : undefined;
}

/** Only http(s) links open; the confirm dialog/visible text and the anchor/openLink use exactly this string. */
export function safeLinkHref(url: string, origin?: string): string | undefined {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) return undefined;
  if (!SCHEME.test(url) || url.includes("\\")) return undefined; // URL() turns `\` into `/` and accepts `https:evil`
  if (BAD.test(url)) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    if (u.username !== "" || u.password !== "") return undefined;
    const own = origin ?? pageOrigin();
    if (own !== undefined && u.origin === own) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

export function isSafeLink(url: string, origin?: string): boolean {
  return safeLinkHref(url, origin) !== undefined;
}
