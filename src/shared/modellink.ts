// [lc90-t4] The wire between the server and the model-switch extension inside a running pi: one JSON object
// per line over a unix socket. Browser-safe and import-free (the installer copies THIS file alone). Both
// sides are hostile to each other: every field is checked, unknown keys refuse the whole line, and the
// model list goes through the parser the caller passes (parseModelList of models.ts on server and client).
export const LINK_REQUEST_MAX = 4096;
export const LINK_MESSAGE_MAX = 512 * 1024;
export const LINK_FAIL_CODES = ["changed", "unknown", "no_auth", "failed", "cancelled", "replaced"] as const;
export const LINK_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type LinkFailCode = (typeof LINK_FAIL_CODES)[number];
export type LinkThinking = (typeof LINK_THINKING)[number];
export type LinkWhen = "now" | "settled";
/** The herdr pane tokens a pi writes about its own model, and the server reads. */
export const REPORT_KEYS = { provider: "relay_provider", model: "relay_model", session: "relay_session" } as const;
/** herdr cuts a token value at 80 characters without saying so: a longer id is not reported at all. */
export const REPORT_MODEL_MAX = 79;
/** First 16 hex of sha256(session file path, or the session id when there is no file). */
export const REPORT_SESSION_RE = /^[0-9a-f]{16}$/;
export interface LinkRef { readonly provider: string; readonly model: string }
export interface LinkPending { readonly id: string; readonly to: LinkRef; readonly when: "settled" }
export interface LinkMember { readonly key: string; readonly promptRev: number; readonly rosterRev: number; readonly applied: boolean }

export type LinkRequest =
  | { t: "get" }
  | { t: "set"; id: string; link: string; from: LinkRef; to: LinkRef; when: LinkWhen }
  | { t: "cancel"; id: string; link: string };

export type LinkMessage<L = unknown> =
  | { t: "state"; link: string; session: string | null; current: LinkRef | null; thinking: LinkThinking; busy: boolean; tokens: number | null; pending?: LinkPending; member?: LinkMember; list: L; dropped?: number }
  | { t: "pending"; id: string }
  | { t: "applied"; id: string; current: LinkRef; thinking: LinkThinking }
  | { t: "failed"; id: string; code: LinkFailCode; current: LinkRef | null };

type Rec = Record<string, unknown>;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MEMBER_KEY_RE = /^[a-z][a-z0-9]{0,19}$/;
const LINK_RE = /^[0-9a-f]{32}$/;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}⠀]/u;

const rec = (v: unknown, required: readonly string[], optional: readonly string[] = []): Rec | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
  && required.every((k) => Object.prototype.hasOwnProperty.call(v, k))
  && Object.keys(v).every((k) => required.includes(k) || optional.includes(k)) ? v as Rec : undefined;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !UNSAFE.test(v);
const id = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
const link = (v: unknown): v is string => typeof v === "string" && LINK_RE.test(v);
const thinking = (v: unknown): v is LinkThinking => (LINK_THINKING as readonly unknown[]).includes(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1e12;
const ref = (v: unknown): LinkRef | undefined => {
  const r = rec(v, ["provider", "model"]);
  return r && text(r.provider, 40) && !r.provider.includes("/") && text(r.model, 200) ? { provider: r.provider, model: r.model } : undefined;
};
const json = (line: string): Rec | undefined => {
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v as Rec : undefined;
  } catch { return undefined; }
};

export function parseLinkRequest(line: string): LinkRequest | undefined {
  if (line.length > LINK_REQUEST_MAX) return undefined;
  const v = json(line);
  if (v === undefined) return undefined;
  if (v.t === "get") return rec(v, ["t"]) ? { t: "get" } : undefined;
  if (v.t === "cancel") return rec(v, ["t", "id", "link"]) && id(v.id) && link(v.link) ? { t: "cancel", id: v.id, link: v.link } : undefined;
  if (v.t !== "set" || !rec(v, ["t", "id", "link", "from", "to", "when"])) return undefined;
  const from = ref(v.from), to = ref(v.to), when = v.when;
  if (!id(v.id) || !link(v.link) || !from || !to || (when !== "now" && when !== "settled")) return undefined;
  return { t: "set", id: v.id, link: v.link, from, to, when };
}

export function parseLinkMessage<L>(line: string, parseList: (raw: { providers: unknown; models: unknown }) => L | undefined): LinkMessage<L> | undefined {
  if (line.length > LINK_MESSAGE_MAX || new TextEncoder().encode(line).length > LINK_MESSAGE_MAX) return undefined;
  const v = json(line);
  if (v === undefined) return undefined;
  if (v.t === "pending") return rec(v, ["t", "id"]) && id(v.id) ? { t: "pending", id: v.id } : undefined;
  if (v.t === "applied") {
    const current = ref(v.current);
    return rec(v, ["t", "id", "current", "thinking"]) && id(v.id) && current && thinking(v.thinking) ? { t: "applied", id: v.id, current, thinking: v.thinking } : undefined;
  }
  if (v.t === "failed") {
    if (!rec(v, ["t", "id", "code", "current"]) || !id(v.id) || !(LINK_FAIL_CODES as readonly unknown[]).includes(v.code)) return undefined;
    const current = v.current === null ? null : ref(v.current);
    return current === undefined ? undefined : { t: "failed", id: v.id, code: v.code as LinkFailCode, current };
  }
  if (v.t !== "state" || !rec(v, ["t", "link", "session", "current", "thinking", "busy", "tokens", "providers", "models"], ["pending", "member", "dropped"])) return undefined;
  const { session, busy, tokens, dropped } = v;
  const current = v.current === null ? null : ref(v.current);
  if (!link(v.link) || current === undefined || !thinking(v.thinking) || typeof busy !== "boolean") return undefined;
  if (session !== null && !(text(session, 4096) && session.startsWith("/"))) return undefined;
  if (tokens !== null && !count(tokens)) return undefined;
  if (dropped !== undefined && !count(dropped)) return undefined;
  let pending: LinkPending | undefined;
  if (v.pending !== undefined) {
    const p = rec(v.pending, ["id", "to", "when"]);
    const to = p && ref(p.to);
    if (!p || !to || !id(p.id) || p.when !== "settled") return undefined;
    pending = { id: p.id, to, when: "settled" };
  }
  let member: LinkMember | undefined;
  if (v.member !== undefined) {
    const m = rec(v.member, ["key", "promptRev", "rosterRev", "applied"]);
    if (!m || typeof m.key !== "string" || !MEMBER_KEY_RE.test(m.key) || !count(m.promptRev) || !count(m.rosterRev) || typeof m.applied !== "boolean") return undefined;
    member = { key: m.key, promptRev: m.promptRev, rosterRev: m.rosterRev, applied: m.applied };
  }
  const list = parseList({ providers: v.providers, models: v.models });
  if (list === undefined) return undefined;
  return { t: "state", link: v.link, session: session as string | null, current, thinking: v.thinking, busy, tokens: tokens as number | null, ...(pending ? { pending } : {}), ...(member ? { member } : {}), list, ...(dropped !== undefined ? { dropped: dropped as number } : {}) };
}
