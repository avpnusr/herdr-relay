// [lc130-p2b] M22 redacted diagnostics, built from allowed fields only (never cleaned longer text):
// versions, provider kind, login/status word, address class, last test word and time. Relay's
// endpoints are shown as "custom endpoint 1", others by fixed generic labels; no id, name, URL,
// host, path, session, model, key, environment or provider error text can enter.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SetupProviderRow } from "../../shared/setup.ts";
import type { ProviderSummary, ProviderSummaryProvider, ProviderSummaryMark, TestWord } from "../../shared/providers.ts";
import { ADDRESS_CLASSES, SUMMARY_MODEL_LISTS, SUMMARY_PROVIDERS_MAX, SUMMARY_STATUSES, TEST_WORDS } from "../../shared/providers.ts";
import type { EndpointRecord } from "./registry.ts";

export interface SummaryInput {
  relayVersion?: string;
  piVersion?: string;
  modelList?: ProviderSummary["modelList"];
  endpoints?: readonly EndpointRecord[];
  rows?: readonly SetupProviderRow[];
}

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]{1,32})?$/;
const versionOf = (v: unknown): string => (typeof v === "string" && VERSION_RE.test(v) ? v : "unknown");

const safeRead = (path: string, max: number): string | undefined => {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > max) return undefined;
    return readFileSync(path, "utf8").slice(0, max);
  } catch { return undefined; }
};

/** Relay's own package version (trusted file beside this module); "unknown" when unreadable. */
export function readRelayVersion(): string {
  try {
    const path = fileURLToPath(new URL("../../../package.json", import.meta.url));
    const raw = safeRead(path, 64 * 1024);
    if (raw === undefined) return "unknown";
    const j = JSON.parse(raw) as { version?: unknown };
    return versionOf(j.version);
  } catch { return "unknown"; }
}

/** pi's installed version from its managed-install marker or package.json under the temp/real home. */
export function readPiVersion(home: string): string {
  const marker = safeRead(join(home, ".pi", "agent", "install", "current-version"), 64);
  if (marker !== undefined && VERSION_RE.test(marker.trim())) return marker.trim();
  try {
    const pj = safeRead(join(home, ".pi", "agent", "npm", "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), 64 * 1024);
    if (pj !== undefined) {
      const j = JSON.parse(pj) as { version?: unknown };
      if (typeof j.version === "string" && VERSION_RE.test(j.version)) return j.version;
    }
  } catch { /* unknown */ }
  return "unknown";
}

const markOf = (m: { word?: unknown; at?: unknown } | undefined): ProviderSummaryMark | undefined => {
  if (m === undefined || typeof m.word !== "string" || !(TEST_WORDS as readonly string[]).includes(m.word)) return undefined;
  if (typeof m.at !== "number" || !Number.isSafeInteger(m.at) || m.at < 0) return undefined;
  return { word: m.word as TestWord, at: m.at };
};
const loginOf = (v: unknown): ProviderSummaryProvider["login"] =>
  v === "key" || v === "subscription" || v === "none" || v === "unknown" ? v : "unknown";
const loginFromRow = (r: SetupProviderRow | undefined): ProviderSummaryProvider["login"] => loginOf(r?.login);
const kindOf = (v: unknown): ProviderSummaryProvider["kind"] | undefined =>
  v === "builtin" || v === "extension" || v === "endpoint" || v === "custom" ? v : undefined;
const addressOf = (v: unknown): ProviderSummaryProvider["address"] | undefined =>
  typeof v === "string" && (ADDRESS_CLASSES as readonly string[]).includes(v) ? v as ProviderSummaryProvider["address"] : undefined;
const statusOf = (v: unknown): ProviderSummaryProvider["status"] | undefined =>
  typeof v === "string" && (SUMMARY_STATUSES as readonly string[]).includes(v) ? v as ProviderSummaryProvider["status"] : undefined;
const modelListOf = (v: unknown): ProviderSummary["modelList"] =>
  typeof v === "string" && (SUMMARY_MODEL_LISTS as readonly string[]).includes(v) ? v as ProviderSummary["modelList"] : "failed";

export function buildProviderSummary(input: SummaryInput): ProviderSummary {
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const endpoints = Array.isArray(input.endpoints) ? input.endpoints : [];
  const providers: ProviderSummaryProvider[] = [];
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const endpointIds = new Set(endpoints.map((e) => e.id));
  let endpointNo = 0;
  for (const e of [...endpoints].sort((a, b) => (a.at - b.at) || a.id.localeCompare(b.id))) {
    if (providers.length >= SUMMARY_PROVIDERS_MAX) break;
    const row = rowById.get(e.id);
    const reply = markOf(row?.reply ?? e.reply);
    const tools = markOf(row?.tools ?? e.tools);
    endpointNo += 1;
    const epLogin = e.keySavedAt !== undefined ? "key" : row !== undefined ? loginFromRow(row) : "unknown";
    const status = statusOf(row?.status);
    providers.push({
      label: `custom endpoint ${endpointNo}`, kind: "endpoint", login: epLogin,
      ...(status !== undefined ? { status } : {}),
      ...(addressOf(e.address) !== undefined ? { address: addressOf(e.address)! } : {}),
      ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}),
    });
  }
  const counts: Record<string, number> = { builtin: 0, extension: 0, custom: 0 };
  for (const r of rows) {
    if (providers.length >= SUMMARY_PROVIDERS_MAX) break;
    if (endpointIds.has(r.id)) continue;
    const kind = kindOf(r.kind);
    if (kind === undefined) continue;
    const reply = markOf(r.reply);
    const tools = markOf(r.tools);
    const address = addressOf(r.address);
    const status = statusOf(r.status);
    if (kind === "endpoint") {
      // [lc130-p2d] an endpoint row without a Relay record is still counted (never dropped)
      endpointNo += 1;
      if (endpointNo > 99) break;
      providers.push({
        label: `custom endpoint ${endpointNo}`, kind, login: loginFromRow(r),
        ...(status !== undefined ? { status } : {}),
        ...(address !== undefined ? { address } : {}),
        ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}),
      });
      continue;
    }
    counts[kind] = (counts[kind] ?? 0) + 1;
    providers.push({
      label: `${kind === "builtin" ? "built-in" : kind} provider ${counts[kind]}`, kind, login: loginFromRow(r),
      ...(status !== undefined ? { status } : {}),
      ...(address !== undefined ? { address } : {}),
      ...(reply !== undefined ? { reply } : {}), ...(tools !== undefined ? { tools } : {}),
    });
  }
  return {
    relayVersion: versionOf(input.relayVersion ?? readRelayVersion()),
    piVersion: versionOf(input.piVersion ?? "unknown"),
    modelList: modelListOf(input.modelList),
    providers,
  };
}
