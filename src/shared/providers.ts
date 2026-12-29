// [lc130-c] Provider facts and the provider view types (design a2 section 5): the ONE table of
// what Relay knows about a Pi provider by its id. Browser-safe: no node: imports.
// [lc130-p2a] Endpoint form/URL shapes and strict providers.* message parsers for browser and server.
import { TEAM_MODEL_RE } from "./team.ts";
// Unknown ids have no entry: callers show pi's own display name (from the model list) and a neutral mark.
// [lc130-p1] TestMark/TestWord have strict validators here; row parsers stay in setup.ts (import-free).

export type ProviderKeyEntry = "api_key" | "oauth" | "api_key_or_oauth" | "none";
export type ProviderSignIn = "pi" | "program" | "none";
export type ProviderBilling = "api" | "subscription" | "unknown";

export interface ProviderFacts {
  readonly name: string;
  /** The npm package that brings this extension provider (the installable of the same name). */
  readonly package?: string;
  /** What pi stores for this provider in auth.json (or none: signed in with a separate program). */
  readonly keyEntry: ProviderKeyEntry;
  /** How the user signs in: pi's /login (or auth login), a separate program, or nothing. */
  readonly signIn: ProviderSignIn;
  /** The provider's usual bill: per-use API or a subscription plan. */
  readonly billing: ProviderBilling;
  /** For signIn "program": the program name (never a path). */
  readonly program?: string;
}

/** The one provider-facts table (replaces the scattered names, package map and wizard lists). Frozen. */
export const PROVIDER_FACTS: Readonly<Record<string, ProviderFacts>> = Object.freeze({
  anthropic: Object.freeze({ name: "Anthropic", keyEntry: "api_key_or_oauth", signIn: "pi", billing: "api" }),
  openai: Object.freeze({ name: "OpenAI", keyEntry: "api_key_or_oauth", signIn: "pi", billing: "api" }),
  "openai-codex": Object.freeze({ name: "OpenAI Codex", keyEntry: "oauth", signIn: "pi", billing: "subscription" }),
  openrouter: Object.freeze({ name: "OpenRouter", keyEntry: "api_key_or_oauth", signIn: "pi", billing: "api" }),
  "claude-bridge": Object.freeze({ name: "Claude Code (claude-bridge)", package: "pi-claude-bridge", keyEntry: "none", signIn: "program", billing: "subscription", program: "claude" }),
  "ollama-cloud": Object.freeze({ name: "Ollama Cloud", package: "pi-ollama-cloud", keyEntry: "api_key", signIn: "pi", billing: "subscription" }),
  radius: Object.freeze({ name: "Radius", keyEntry: "api_key_or_oauth", signIn: "pi", billing: "unknown" }),
});

/** Own-property lookup only: `__proto__`, `constructor` and `toString` never reach the table. */
export function providerFacts(id: unknown): ProviderFacts | undefined {
  if (typeof id !== "string" || !Object.hasOwn(PROVIDER_FACTS, id)) return undefined;
  return PROVIDER_FACTS[id];
}

export const ADDRESS_CLASSES = ["this_computer", "network", "public"] as const;
export type AddressClass = (typeof ADDRESS_CLASSES)[number];

export const TEST_WORDS = ["ok", "no_answer", "login", "model_missing", "offline", "no_tools", "failed", "rate_limited", "no_credit"] as const;
export type TestWord = (typeof TEST_WORDS)[number];
/** [lc130-b1] A test result older than this reads as old (decision 8); the mark itself keeps its date. */
export const TEST_MARK_OLD_MS = 7 * 24 * 60 * 60 * 1000;

export interface TestMark {
  model: string;
  word: TestWord;
  at: number;
  ms?: number;
}

export const PROVIDER_VIEW_KINDS = ["builtin", "extension", "endpoint", "custom"] as const;
export const PROVIDER_OWNERS = ["pi", "relay"] as const;
export const PROVIDER_LOGINS = ["key", "subscription", "none", "unknown"] as const;
export const TEST_MODEL_MAX = 101;
export const TEST_AT_MAX = 8_640_000_000_000_000; // max safe ms timestamp
export const TEST_MS_MAX = 600_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Strict TestWord. */
export function validTestWord(v: unknown): v is TestWord {
  return typeof v === "string" && (TEST_WORDS as readonly string[]).includes(v);
}

/** Strict TestMark: exactly model, word, at and optional ms (numbers bounded, model a safe ref string). */
export function validTestMark(v: unknown): TestMark | undefined {
  if (!isObj(v)) return undefined;
  const keys = Object.keys(v);
  if (keys.some((k) => k !== "model" && k !== "word" && k !== "at" && k !== "ms")) return undefined;
  if (typeof v.model !== "string" || v.model.length === 0 || v.model.length > TEST_MODEL_MAX || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v.model)) return undefined;
  if (!validTestWord(v.word)) return undefined;
  if (typeof v.at !== "number" || !Number.isSafeInteger(v.at) || v.at < 0 || v.at > TEST_AT_MAX) return undefined;
  if (Object.hasOwn(v, "ms") && (typeof v.ms !== "number" || !Number.isSafeInteger(v.ms) || v.ms < 0 || v.ms > TEST_MS_MAX)) return undefined;
  return { model: v.model, word: v.word, at: v.at, ...(Object.hasOwn(v, "ms") ? { ms: v.ms as number } : {}) };
}

export interface ProviderView {
  id: string;
  name: string;
  kind: "builtin" | "extension" | "endpoint" | "custom";
  owner: "pi" | "relay";
  login: "key" | "subscription" | "none" | "unknown";
  listed: number | null;
  reply?: TestMark;
  tools?: TestMark;
  address?: AddressClass;
}

export interface EndpointForm {
  label: string;
  url: string;
  api: "openai-completions";
  needsKey: boolean;
  model: string;
  contextWindow: number;
}

export interface EndpointPreview {
  hash: string;
  id: string;
  address: AddressClass;
  savedUrl: string;
  block: string;
  othersUnchanged: number;
  obstacle?: "comments" | "invalid" | "symlink" | "mode";
}

export interface ProviderRefs {
  isDefault: boolean;
  presets: string[];
  templates: string[];
  sessions: { name: string; roles: string[] }[];
  /** [lc130-p2d] true when a running session reports no model and is therefore not listed. */
  sessionsWithoutReport?: true;
}

/** [lc130-p2b] Redacted diagnostics (M22): fixed fields and fixed generic labels only. */
export interface ProviderSummaryMark {
  word: TestWord;
  at: number;
}
export const SUMMARY_STATUSES = ["signed_in", "not_signed_in", "could_not_check", "models_available", "no_models"] as const;
export const SUMMARY_MODEL_LISTS = ["ok", "failed", "models_json"] as const;
export interface ProviderSummaryProvider {
  label: string;
  kind: ProviderView["kind"];
  login: ProviderView["login"];
  status?: (typeof SUMMARY_STATUSES)[number];
  address?: AddressClass;
  reply?: ProviderSummaryMark;
  tools?: ProviderSummaryMark;
}
export interface ProviderSummary {
  relayVersion: string;
  piVersion: string;
  modelList: (typeof SUMMARY_MODEL_LISTS)[number];
  providers: ProviderSummaryProvider[];
}


// --- [lc130-p2a] local/custom endpoint form and providers.* protocol -----------------------

export const ENDPOINT_URL_MAX = 512;
export const ENDPOINT_LABEL_MAX = 80;
export const ENDPOINT_PATH_MAX = 256;
export const ENDPOINT_MODEL_MAX = 101; // same length as TEAM_MODEL_RE
export const ENDPOINT_CONTEXT_MIN = 1024;
export const ENDPOINT_CONTEXT_MAX = 1_000_000;
export const ENDPOINT_MODELS_MAX = 200;
export const ENDPOINT_BLOCK_MAX = 16_384;
export const ENDPOINT_ID_RE = /^relay-[a-z0-9][a-z0-9-]{0,11}-[0-9a-f]{8}$/;
export const ENDPOINT_OBSTACLES = ["comments", "invalid", "symlink", "mode"] as const;
export type EndpointObstacle = (typeof ENDPOINT_OBSTACLES)[number];
export const PROVIDERS_CLIENT_TYPES = ["providers.discover", "providers.preview", "providers.connect", "providers.refs", "providers.detach", "providers.summary"] as const;
export type ProvidersClientType = (typeof PROVIDERS_CLIENT_TYPES)[number];
export const PROVIDERS_ERROR_CODES = ["bad_request", "not_found", "busy", "limit", "changed", "confirm", "address", "login", "offline", "failed", "model_too_long", "block_fields"] as const;
export type ProvidersErrorCode = (typeof PROVIDERS_ERROR_CODES)[number];
export const PROVIDERS_CLIENT_MAX_BYTES = 8 * 1024;
export const PROVIDERS_SERVER_MAX_BYTES = 64 * 1024;
export const PROVIDERS_PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const REFS_PRESETS_MAX = 12;
export const REFS_TEMPLATES_MAX = 64;
export const REFS_SESSIONS_MAX = 100;
export const REFS_ROLES_MAX = 32;
export const SUMMARY_PROVIDERS_MAX = 64;

// --- [lc130-p3] browser API-key entry (one HTTP path, fixed words) --------------------------
export const PROVIDER_KEY_BODY_MAX = 4096;
export const PROVIDER_KEY_MAX = 1024;
export const PROVIDER_KEY_PROVIDERS = ["openai", "anthropic", "openrouter"] as const;
export const PROVIDER_KEY_REASONS = [
  "not_private", "foreign_owner", "leaves_folder", "too_large", "version", "layout", "wrong_folder",
  "auth_broken", "auth_open", "auth_unsafe", "transport", "moved", "models_json", "unknown_provider",
  "bad_request", "bad_key", "exists", "changed", "locked", "more_prompts", "unsure", "failed",
] as const;
export type ProviderKeyReason = (typeof PROVIDER_KEY_REASONS)[number];
export type ProviderKeyExisting = "key" | "subscription";
export type ProviderKeyStateAnswer = { available: true } | { available: false; reason: ProviderKeyReason };
export type ProviderKeySaveAnswer = { ok: true } | { ok: false; reason: ProviderKeyReason; existing?: ProviderKeyExisting };
const REFS_NAME_MAX = 80;
const REFS_BAD = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
const REF_SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REF_ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const SUMMARY_LABEL_RE = /^(?:custom endpoint|built-in provider|extension provider|custom provider) (?:[1-9][0-9]?)$/;
const SUMMARY_VERSION_RE = /^(?:unknown|[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]{1,32})?)$/;

/** The pure URL shape of an endpoint base: http/https, no userinfo/query/fragment/control, path defaults to /v1. */
export interface ParsedEndpointUrl { scheme: "http" | "https"; host: string; port: number; path: string }

const ENDPOINT_BAD_RAW = /[\u0000-\u0020\u007f\\@?#$]/; // controls, space, backslash, userinfo, query, fragment, $
const BLOCK_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
const LABEL_BAD = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
const WHY_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (v: unknown): v is Record<string, unknown> => isRec(v) && Object.getPrototypeOf(v) === Object.prototype;
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));

export function parseEndpointUrlShape(raw: unknown): ParsedEndpointUrl | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > ENDPOINT_URL_MAX) return undefined;
  if (ENDPOINT_BAD_RAW.test(raw)) return undefined;
  if (!/^https?:\/\/[^/]/i.test(raw)) return undefined;
  let u: URL;
  try { u = new URL(raw); } catch { return undefined; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "") return undefined;
  const scheme = u.protocol === "https:" ? "https" : "http";
  const rawHost = u.hostname.toLowerCase();
  if (rawHost === "") return undefined;
  let host: string;
  if (rawHost.startsWith("[") || rawHost.endsWith("]")) {
    if (!(rawHost.startsWith("[") && rawHost.endsWith("]"))) return undefined;
    host = rawHost.slice(1, -1).toLowerCase();
    if (!/^[0-9a-f:.]+$/.test(host) || !host.includes(":")) return undefined; // IPv6 literal only
  } else {
    if (rawHost.includes("%") || rawHost.endsWith(".")) return undefined;
    host = rawHost;
    if (host.length > 253) return undefined;
    if (/^[0-9.]+$/.test(host)) {
      const parts = host.split(".");
      if (parts.length !== 4 || parts.some((x) => !/^(0|[1-9][0-9]{0,2})$/.test(x) || Number(x) > 255)) return undefined;
    } else {
      if (!/^[a-z0-9.-]+$/.test(host)) return undefined;
      for (const label of host.split(".")) {
        if (label.length < 1 || label.length > 63 || label.startsWith("-") || label.endsWith("-")) return undefined;
      }
    }
  }
  const defaultPort = scheme === "https" ? 443 : 80;
  const port = u.port === "" ? defaultPort : Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  let path = u.pathname;
  if (path.length > ENDPOINT_PATH_MAX) return undefined;
  if (!path.startsWith("/")) return undefined;
  path = path.replace(/\/+$/, "");
  if (path === "") path = "/v1";
  return { scheme, host, port, path };
}

/** Strict EndpointForm (label trimmed; no executable-looking value: no leading !, no $; context window bounded). */
export function parseEndpointForm(v: unknown): EndpointForm | undefined {
  if (!plain(v) || !onlyKeys(v, ["label", "url", "api", "needsKey", "model", "contextWindow"])) return undefined;
  if (typeof v.label !== "string" || LABEL_BAD.test(v.label) || v.label.includes("$")) return undefined;
  const label = v.label.trim();
  if (label.length < 1 || label.length > ENDPOINT_LABEL_MAX || label.startsWith("!")) return undefined;
  const url = v.url;
  if (parseEndpointUrlShape(url) === undefined) return undefined;
  if (v.api !== "openai-completions") return undefined;
  if (typeof v.needsKey !== "boolean") return undefined;
  const model = v.model;
  if (typeof model !== "string" || !TEAM_MODEL_RE.test(model)) return undefined;
  if (typeof v.contextWindow !== "number" || !Number.isSafeInteger(v.contextWindow) || v.contextWindow < ENDPOINT_CONTEXT_MIN || v.contextWindow > ENDPOINT_CONTEXT_MAX) return undefined;
  return { label, url: url as string, api: "openai-completions", needsKey: v.needsKey, model, contextWindow: v.contextWindow };
}

export type ProvidersClientMsg =
  | { t: "providers.discover"; url: string }
  | { t: "providers.preview"; form: EndpointForm }
  | { t: "providers.connect"; hash: string; confirm: true; network?: true }
  | { t: "providers.refs"; id: string }
  | { t: "providers.detach"; id: string; hash: string; confirm: true; removeKey?: true }
  | { t: "providers.summary" };

export function isProvidersClientType(t: unknown): t is ProvidersClientType {
  return typeof t === "string" && (PROVIDERS_CLIENT_TYPES as readonly string[]).includes(t);
}

export interface ProvidersDiscoverAnswer { t: "providers.discover"; address: AddressClass; models: string[] }
export interface ProvidersPreviewAnswer { t: "providers.preview"; preview: EndpointPreview }
export interface ProvidersConnectAnswer { t: "providers.connect"; id: string; address: AddressClass; savedUrl: string }
export interface ProvidersRefsAnswer { t: "providers.refs"; id: string; refs: ProviderRefs; hash: string; canDetach: boolean; keySavedAt?: number; models: number; extraFields?: true; unrecorded?: true }
export interface ProvidersDetachAnswer { t: "providers.detach"; id: string; removed: boolean; keyLeft?: true }
export interface ProvidersSummaryAnswer { t: "providers.summary"; summary: ProviderSummary }
export interface ProvidersErrorAnswer { t: "providers.error"; code: ProvidersErrorCode; ref?: ProvidersClientType; why?: string }
export type ProvidersServerMsg = ProvidersDiscoverAnswer | ProvidersPreviewAnswer | ProvidersConnectAnswer | ProvidersRefsAnswer | ProvidersDetachAnswer | ProvidersSummaryAnswer | ProvidersErrorAnswer;

const isWhy = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 200 && !WHY_BAD.test(v);
const isHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isModelId = (v: unknown): v is string => typeof v === "string" && TEAM_MODEL_RE.test(v);
const byteLength = (s: string): number => new TextEncoder().encode(s).length;

/** Strict parser for providers.* client messages (raw <= 8 KiB). undefined = refuse. */
export function parseProvidersClientMsg(raw: string): ProvidersClientMsg | undefined {
  if (byteLength(raw) > PROVIDERS_CLIENT_MAX_BYTES) return undefined;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return undefined; }
  if (!plain(j) || typeof j.t !== "string") return undefined;
  if (j.t === "providers.discover") {
    if (!onlyKeys(j, ["t", "url"]) || parseEndpointUrlShape(j.url) === undefined) return undefined;
    return { t: "providers.discover", url: j.url as string };
  }
  if (j.t === "providers.preview") {
    if (!onlyKeys(j, ["t", "form"])) return undefined;
    const form = parseEndpointForm(j.form);
    return form === undefined ? undefined : { t: "providers.preview", form };
  }
  if (j.t === "providers.connect") {
    if (!onlyKeys(j, ["t", "hash", "confirm", "network"]) || !isHash(j.hash) || j.confirm !== true) return undefined;
    if (Object.hasOwn(j, "network") && j.network !== true) return undefined;
    return { t: "providers.connect", hash: j.hash, confirm: true, ...(j.network === true ? { network: true as const } : {}) };
  }
  if (j.t === "providers.refs") {
    if (!onlyKeys(j, ["t", "id"]) || !isProviderId(j.id)) return undefined;
    return { t: "providers.refs", id: j.id as string };
  }
  if (j.t === "providers.detach") {
    if (!onlyKeys(j, ["t", "id", "hash", "confirm", "removeKey"]) || typeof j.id !== "string" || !ENDPOINT_ID_RE.test(j.id) || !isHash(j.hash) || j.confirm !== true) return undefined;
    if (Object.hasOwn(j, "removeKey") && j.removeKey !== true) return undefined;
    return { t: "providers.detach", id: j.id as string, hash: j.hash, confirm: true, ...(j.removeKey === true ? { removeKey: true as const } : {}) };
  }
  if (j.t === "providers.summary") {
    if (!onlyKeys(j, ["t"])) return undefined;
    return { t: "providers.summary" };
  }
  return undefined;
}

const isProviderId = (v: unknown): v is string => typeof v === "string" && PROVIDERS_PROVIDER_ID_RE.test(v);
const isRefName = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= REFS_NAME_MAX && v.trim() === v && !REFS_BAD.test(v);
const uniqueRefStrings = (v: unknown, max: number, check: (x: unknown) => x is string): string[] | undefined => {
  if (!Array.isArray(v) || v.length > max) return undefined;
  const out: string[] = [];
  for (const x of v) {
    if (!check(x) || out.includes(x)) return undefined;
    out.push(x);
  }
  return out;
};
const parseProviderRefsValue = (v: unknown): ProviderRefs | undefined => {
  if (!plain(v) || !onlyKeys(v, ["isDefault", "presets", "templates", "sessions", "sessionsWithoutReport"]) || typeof v.isDefault !== "boolean") return undefined;
  if (Object.hasOwn(v, "sessionsWithoutReport") && v.sessionsWithoutReport !== true) return undefined;
  const presets = uniqueRefStrings(v.presets, REFS_PRESETS_MAX, isRefName);
  const templates = uniqueRefStrings(v.templates, REFS_TEMPLATES_MAX, isRefName);
  if (presets === undefined || templates === undefined || !Array.isArray(v.sessions) || v.sessions.length > REFS_SESSIONS_MAX) return undefined;
  const sessions: { name: string; roles: string[] }[] = [];
  const seen = new Set<string>();
  for (const raw of v.sessions) {
    if (!plain(raw) || !onlyKeys(raw, ["name", "roles"]) || typeof raw.name !== "string" || !REF_SESSION_RE.test(raw.name) || seen.has(raw.name)) return undefined;
    const roles = uniqueRefStrings(raw.roles, REFS_ROLES_MAX, (x): x is string => typeof x === "string" && REF_ROLE_RE.test(x) && !Object.hasOwn(Object.prototype, x));
    if (roles === undefined) return undefined;
    seen.add(raw.name);
    sessions.push({ name: raw.name, roles });
  }
  return { isDefault: v.isDefault, presets, templates, sessions, ...(v.sessionsWithoutReport === true ? { sessionsWithoutReport: true as const } : {}) };
};

const parseSummaryMark = (v: unknown): ProviderSummaryMark | undefined => {
  if (!plain(v) || !onlyKeys(v, ["word", "at"]) || !validTestWord(v.word)) return undefined;
  if (typeof v.at !== "number" || !Number.isSafeInteger(v.at) || v.at < 0 || v.at > TEST_AT_MAX) return undefined;
  return { word: v.word, at: v.at };
};
const parseProviderSummary = (v: unknown): ProviderSummary | undefined => {
  if (!plain(v) || !onlyKeys(v, ["relayVersion", "piVersion", "modelList", "providers"])) return undefined;
  if (typeof v.relayVersion !== "string" || !SUMMARY_VERSION_RE.test(v.relayVersion) || typeof v.piVersion !== "string" || !SUMMARY_VERSION_RE.test(v.piVersion)) return undefined;
  if (typeof v.modelList !== "string" || !(SUMMARY_MODEL_LISTS as readonly string[]).includes(v.modelList)) return undefined;
  if (!Array.isArray(v.providers) || v.providers.length > SUMMARY_PROVIDERS_MAX) return undefined;
  const providers: ProviderSummaryProvider[] = [];
  for (const raw of v.providers) {
    if (!plain(raw) || !onlyKeys(raw, ["label", "kind", "login", "status", "address", "reply", "tools"])) return undefined;
    if (typeof raw.label !== "string" || !SUMMARY_LABEL_RE.test(raw.label)) return undefined;
    if (typeof raw.kind !== "string" || !(PROVIDER_VIEW_KINDS as readonly string[]).includes(raw.kind)) return undefined;
    if (typeof raw.login !== "string" || !(PROVIDER_LOGINS as readonly string[]).includes(raw.login)) return undefined;
    if (Object.hasOwn(raw, "status") && (typeof raw.status !== "string" || !(SUMMARY_STATUSES as readonly string[]).includes(raw.status))) return undefined;
    if (Object.hasOwn(raw, "address") && (typeof raw.address !== "string" || !(ADDRESS_CLASSES as readonly string[]).includes(raw.address))) return undefined;
    const reply = Object.hasOwn(raw, "reply") ? parseSummaryMark(raw.reply) : undefined;
    const tools = Object.hasOwn(raw, "tools") ? parseSummaryMark(raw.tools) : undefined;
    if ((Object.hasOwn(raw, "reply") && reply === undefined) || (Object.hasOwn(raw, "tools") && tools === undefined)) return undefined;
    providers.push({
      label: raw.label, kind: raw.kind as ProviderView["kind"], login: raw.login as ProviderView["login"],
      ...(raw.status !== undefined ? { status: raw.status as ProviderSummaryProvider["status"] } : {}),
      ...(raw.address !== undefined ? { address: raw.address as AddressClass } : {}),
      ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}),
    });
  }
  return { relayVersion: v.relayVersion, piVersion: v.piVersion, modelList: v.modelList as ProviderSummary["modelList"], providers };
};

const parseEndpointPreviewValue = (v: unknown): EndpointPreview | undefined => {
  if (!plain(v) || !onlyKeys(v, ["hash", "id", "address", "savedUrl", "block", "othersUnchanged", "obstacle"])) return undefined;
  if (!isHash(v.hash) || typeof v.id !== "string" || !ENDPOINT_ID_RE.test(v.id)) return undefined;
  if (typeof v.address !== "string" || !(ADDRESS_CLASSES as readonly string[]).includes(v.address)) return undefined;
  const savedUrl = v.savedUrl;
  if (parseEndpointUrlShape(savedUrl) === undefined) return undefined;
  const block = v.block;
  if (typeof block !== "string" || block.length === 0 || block.length > ENDPOINT_BLOCK_MAX || BLOCK_BAD.test(block)) return undefined;
  if (typeof v.othersUnchanged !== "number" || !Number.isSafeInteger(v.othersUnchanged) || v.othersUnchanged < 0 || v.othersUnchanged > 1000) return undefined;
  if (Object.hasOwn(v, "obstacle") && !(ENDPOINT_OBSTACLES as readonly string[]).includes(v.obstacle as string)) return undefined;
  return {
    hash: v.hash, id: v.id, address: v.address as AddressClass, savedUrl: savedUrl as string, block, othersUnchanged: v.othersUnchanged,
    ...(v.obstacle !== undefined ? { obstacle: v.obstacle as EndpointObstacle } : {}),
  };
};

/** Strict parser for providers.* server answers (raw <= 64 KiB). undefined = refuse. */
export function parseProvidersServerMsg(raw: string): ProvidersServerMsg | undefined {
  if (byteLength(raw) > PROVIDERS_SERVER_MAX_BYTES) return undefined;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return undefined; }
  if (!plain(j) || typeof j.t !== "string") return undefined;
  if (j.t === "providers.discover") {
    if (!onlyKeys(j, ["t", "address", "models"])) return undefined;
    if (typeof j.address !== "string" || !(ADDRESS_CLASSES as readonly string[]).includes(j.address)) return undefined;
    if (!Array.isArray(j.models) || j.models.length > ENDPOINT_MODELS_MAX || j.models.some((m) => !isModelId(m))) return undefined;
    if (new Set(j.models).size !== j.models.length) return undefined;
    return { t: "providers.discover", address: j.address as AddressClass, models: [...j.models] as string[] };
  }
  if (j.t === "providers.preview") {
    if (!onlyKeys(j, ["t", "preview"])) return undefined;
    const preview = parseEndpointPreviewValue(j.preview);
    return preview === undefined ? undefined : { t: "providers.preview", preview };
  }
  if (j.t === "providers.connect") {
    if (!onlyKeys(j, ["t", "id", "address", "savedUrl"])) return undefined;
    if (typeof j.id !== "string" || !ENDPOINT_ID_RE.test(j.id)) return undefined;
    if (typeof j.address !== "string" || !(ADDRESS_CLASSES as readonly string[]).includes(j.address)) return undefined;
    const savedUrl = j.savedUrl;
    if (parseEndpointUrlShape(savedUrl) === undefined) return undefined;
    return { t: "providers.connect", id: j.id, address: j.address as AddressClass, savedUrl: savedUrl as string };
  }
  if (j.t === "providers.refs") {
    if (!onlyKeys(j, ["t", "id", "refs", "hash", "canDetach", "keySavedAt", "models", "extraFields", "unrecorded"])) return undefined;
    if (!isProviderId(j.id) || !isHash(j.hash) || typeof j.canDetach !== "boolean") return undefined;
    const refs = parseProviderRefsValue(j.refs);
    if (refs === undefined) return undefined;
    if (typeof j.models !== "number" || !Number.isSafeInteger(j.models) || j.models < 0 || j.models > 10_000) return undefined;
    if (Object.hasOwn(j, "keySavedAt") && (typeof j.keySavedAt !== "number" || !Number.isSafeInteger(j.keySavedAt) || j.keySavedAt < 0 || j.keySavedAt > TEST_AT_MAX)) return undefined;
    if (Object.hasOwn(j, "extraFields") && j.extraFields !== true) return undefined;
    if (Object.hasOwn(j, "unrecorded") && j.unrecorded !== true) return undefined;
    return {
      t: "providers.refs", id: j.id, refs, hash: j.hash, canDetach: j.canDetach, models: j.models,
      ...(j.keySavedAt !== undefined ? { keySavedAt: j.keySavedAt as number } : {}),
      ...(j.extraFields === true ? { extraFields: true as const } : {}),
      ...(j.unrecorded === true ? { unrecorded: true as const } : {}),
    };
  }
  if (j.t === "providers.detach") {
    if (!onlyKeys(j, ["t", "id", "removed", "keyLeft"]) || typeof j.id !== "string" || !ENDPOINT_ID_RE.test(j.id) || typeof j.removed !== "boolean") return undefined;
    if (Object.hasOwn(j, "keyLeft") && j.keyLeft !== true) return undefined;
    return { t: "providers.detach", id: j.id, removed: j.removed, ...(j.keyLeft === true ? { keyLeft: true as const } : {}) };
  }
  if (j.t === "providers.summary") {
    if (!onlyKeys(j, ["t", "summary"])) return undefined;
    const summary = parseProviderSummary(j.summary);
    return summary === undefined ? undefined : { t: "providers.summary", summary };
  }
  if (j.t === "providers.error") {
    if (!onlyKeys(j, ["t", "code", "ref", "why"])) return undefined;
    if (typeof j.code !== "string" || !(PROVIDERS_ERROR_CODES as readonly string[]).includes(j.code)) return undefined;
    const ref = Object.hasOwn(j, "ref") ? j.ref : undefined;
    if (ref !== undefined && !isProvidersClientType(ref)) return undefined;
    const why = Object.hasOwn(j, "why") ? j.why : undefined;
    if (why !== undefined && !isWhy(why)) return undefined;
    return { t: "providers.error", code: j.code as ProvidersErrorCode, ...(ref !== undefined ? { ref: ref as ProvidersClientType } : {}), ...(why !== undefined ? { why: why as string } : {}) };
  }
  return undefined;
}
