// The one table that turns a model call's error text into a fixed word [lc130-b1, lc130-f4]. Used for the provider tests and for a failed
// reply in the Team room. The text is matched in memory only: it is never returned, sent or logged.
import type { TestWord } from "./providers.ts";

const LOGIN_RE = /(login|log in|sign[- ]?in|unauthorized|forbidden|authentication|credential|api key|expired|token_expired|invalid_state|invalid_grant|oauth refresh failed|\b401\b|\b403\b)/;
// "not_found_error … model:" is Anthropic's answer for an unknown model
const MODEL_RE = /(model[^\n]{0,40}(not found|not available|not exist|unknown|unsupported|does not exist|invalid)|unknown model|no such model|model_not_found|invalid model|choose a model|not_found_error[^\n]{0,60}model:)/;
// own fixed words for quota/no credit and rate limit (never the provider's own text)
const NO_CREDIT_RE = /(credit balance|insufficient (credit|credits|funds|quota)|no credit|payment required|\b402\b|exceeded your current quota|quota[^\n]{0,40}(exceed|exhaust)|billing[^\n]{0,40}(hard limit|details)|spend limit)/;
const RATE_RE = /(rate[ _-]?limit|too many requests|\b429\b|throttl|resource_exhausted|requests per (minute|second)|tokens per (minute|second)|usage limit)/;
// [lc130-b4] a quota that names a short window or a retry time is a rate limit, not spent credit.
const RATE_WINDOW_RE = /(per (minute|second)|retry in \d)/;
const NO_TOOLS_RE = /(does not support tools|tools?[^\n]{0,30}not supported|tool use[^\n]{0,30}not supported|tool calling[^\n]{0,30}not supported|function calling[^\n]{0,30}not supported|unsupported tool|no tools|no endpoints[^\n]{0,60}support tool use)/;
// pi 1.12.0 writes "Connection error.: connect ECONNREFUSED …" and, for a cut stream, "terminated: other side closed (UND_ERR_SOCKET)"
const OFFLINE_RE = /(econnrefused|enotfound|eai_again|econnreset|etimedout|ehostunreach|network|fetch failed|offline|connection (error|refused|reset|closed)|other side closed|und_err_(socket|connect_timeout)|dns|socket hang up)/;

/** Unmatched = failed. The order decides when a text names several things. */
export const classifyError = (texts: readonly string[]): TestWord => {
  const t = texts.join("\n").toLowerCase();
  if (t.trim() === "") return "failed";
  if (LOGIN_RE.test(t)) return "login";
  if (MODEL_RE.test(t)) return "model_missing";
  if (RATE_WINDOW_RE.test(t)) return "rate_limited";
  if (NO_CREDIT_RE.test(t)) return "no_credit";
  if (RATE_RE.test(t)) return "rate_limited";
  if (NO_TOOLS_RE.test(t)) return "no_tools";
  if (OFFLINE_RE.test(t)) return "offline";
  return "failed";
};

/** The words a failed reply can carry: each has a next step the owner can take. */
export const FAIL_WORDS = ["offline", "login", "rate_limited", "no_credit", "model_missing"] as const;
export type FailWord = (typeof FAIL_WORDS)[number];
export const isFailWord = (v: unknown): v is FailWord => (FAIL_WORDS as readonly unknown[]).includes(v);

const FAIL_TEXT_MAX = 4096; // a session line can be a megabyte; the reason stands at the start

/** The word of a session file's `errorMessage` (hostile), or none. */
export function failWord(message: unknown): FailWord | undefined {
  if (typeof message !== "string") return undefined;
  const word = classifyError([message.slice(0, FAIL_TEXT_MAX)]);
  return isFailWord(word) ? word : undefined;
}
