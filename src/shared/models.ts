// [lc90-t1] The model catalogue: strict wire/file parser for the model probe output and later
// for the list a running agent sends. Browser-safe: no node: imports. Bad rows are dropped
// alone and counted in `dropped`; missing optional fields stay missing.
import { THREAD_PROVIDER_RE } from "./teamfeed.ts";
import { TEAM_MODEL_RE } from "./team.ts";

export const MODELS_MAX = 2000;
export const PROVIDERS_MAX = 64;
export const MODEL_ID_MAX = 200;
export const MODEL_NAME_MAX = 120;
const MODEL_PROVIDER_MAX = 40;
const MODEL_CTX_MAX = 1_000_000_000;

export interface ModelRow {
  readonly p: string;
  readonly id: string;
  readonly name: string;
  readonly ctx?: number;
  readonly reasoning?: true;
  readonly image?: true;
}

export interface ProviderRow {
  readonly p: string;
  readonly name: string;
  readonly n: number;
}

export interface ModelList {
  readonly default?: { readonly p: string; readonly id: string };
  readonly providers: readonly ProviderRow[];
  readonly models: readonly ModelRow[];
  readonly dropped?: number;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isPlainRec = (v: unknown): v is Rec => isRec(v) && Object.getPrototypeOf(v) === Object.prototype;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

// same rule as tablabel.ts: controls, format (bidi/zero-width), private use, unassigned,
// default-ignorable (variation selectors, Hangul fillers, tags), braille blank and lone surrogates
const ILL_FORMED = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/u;

const safeText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && !ILL_FORMED.test(v) && !INVISIBLE.test(v);

function parseModelRow(v: unknown): ModelRow | undefined {
  if (!isPlainRec(v)) return undefined;
  const p = v.p, id = v.id, name = v.name;
  if (!safeText(p, MODEL_PROVIDER_MAX) || !safeText(id, MODEL_ID_MAX) || !safeText(name, MODEL_NAME_MAX)) return undefined;
  const extra: { ctx?: number; reasoning?: true; image?: true } = {};
  if (own(v, "ctx")) {
    if (typeof v.ctx !== "number" || !Number.isInteger(v.ctx) || v.ctx <= 0 || v.ctx > MODEL_CTX_MAX) return undefined;
    extra.ctx = v.ctx;
  }
  if (own(v, "reasoning")) {
    if (v.reasoning !== true) return undefined;
    extra.reasoning = true;
  }
  if (own(v, "image")) {
    if (v.image !== true) return undefined;
    extra.image = true;
  }
  return Object.freeze({ p, id, name, ...extra });
}

function parseProviderRow(v: unknown): ProviderRow | undefined {
  if (!isPlainRec(v)) return undefined;
  const p = v.p, name = v.name, n = v.n;
  if (!safeText(p, MODEL_PROVIDER_MAX) || !safeText(name, MODEL_NAME_MAX)) return undefined;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MODELS_MAX) return undefined;
  return Object.freeze({ p, name, n });
}

function parseDefault(v: unknown): { p: string; id: string } | undefined {
  if (!isPlainRec(v)) return undefined;
  if (!safeText(v.p, MODEL_PROVIDER_MAX) || !safeText(v.id, MODEL_ID_MAX)) return undefined;
  return Object.freeze({ p: v.p, id: v.id });
}

/** Strict parser for one model catalogue; undefined when the top-level shape is unusable. */
export function parseModelList(v: unknown): ModelList | undefined {
  if (!isPlainRec(v)) return undefined;
  const rawModels = v.models, rawProviders = v.providers;
  if (!Array.isArray(rawModels) || !Array.isArray(rawProviders)) return undefined;
  let dropped = 0;

  const providers: ProviderRow[] = [];
  const seenProviders = new Set<string>();
  const provLimit = Math.min(rawProviders.length, PROVIDERS_MAX);
  dropped += rawProviders.length - provLimit; // extras over the cap are dropped unread
  for (let i = 0; i < provLimit; i++) {
    const row = parseProviderRow(rawProviders[i]);
    if (row === undefined || seenProviders.has(row.p)) { dropped++; continue; }
    seenProviders.add(row.p);
    providers.push(row);
  }

  const models: ModelRow[] = [];
  const modelLimit = Math.min(rawModels.length, MODELS_MAX);
  dropped += rawModels.length - modelLimit;
  for (let i = 0; i < modelLimit; i++) {
    const row = parseModelRow(rawModels[i]);
    if (row === undefined) { dropped++; continue; }
    models.push(row);
  }

  const def = own(v, "default") ? parseDefault(v.default) : undefined;
  return Object.freeze({
    ...(def !== undefined ? { default: def } : {}),
    providers: Object.freeze(providers),
    models: Object.freeze(models),
    ...(dropped > 0 ? { dropped } : {}),
  });
}

/**
 * [lc90-t1] P2-7: a model offered for start only when the provider passes THREAD_PROVIDER_RE,
 * the whole reference and id pass TEAM_MODEL_RE, the exact row exists and no other row has the
 * same lower-case `provider/id`.
 */
export function startable(list: ModelList, ref: string): boolean {
  if (typeof ref !== "string" || !Array.isArray(list?.models)) return false;
  const i = ref.indexOf("/");
  if (i <= 0) return false;
  const p = ref.slice(0, i), id = ref.slice(i + 1);
  if (!THREAD_PROVIDER_RE.test(p) || !TEAM_MODEL_RE.test(id) || !TEAM_MODEL_RE.test(ref)) return false;
  let exact = 0;
  const lower = ref.toLowerCase();
  let clash = 0;
  for (const m of list.models) {
    if (m.p === p && m.id === id) exact++;
    if (`${m.p}/${m.id}`.toLowerCase() === lower) clash++;
  }
  return exact > 0 && clash === 1;
}
