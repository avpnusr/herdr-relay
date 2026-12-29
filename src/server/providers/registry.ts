// [lc130-p2a] Relay's own endpoint record: ~/.config/herdr-webui/providers.json (0600, no secret).
// Endpoint ids belong to one origin for ever; a new scheme/host/port gets a new id.
import { ADDRESS_CLASSES, ENDPOINT_ID_RE, ENDPOINT_LABEL_MAX, parseEndpointUrlShape, validTestMark, type AddressClass, type TestMark } from "../../shared/providers.ts";
import { readPrivateFile, writePrivateFile } from "../privatefile.ts";

export const PROVIDERS_RECORD_FILE = "providers.json";
export const PROVIDERS_RECORD_MAX = 256 * 1024;
const RECORD_ID_MAX = 256;
const BLOCK_BAD = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;

export interface EndpointRecord {
  id: string;
  origin: string;
  savedUrl: string;
  label: string;
  address: AddressClass;
  at: number;
  keySavedAt?: number;
  reply?: TestMark;
  tools?: TestMark;
}
export interface ProvidersRecord {
  v: 1;
  endpoints: Record<string, EndpointRecord>;
  detached: string[];
}
export const emptyProvidersRecord = (): ProvidersRecord => ({ v: 1, endpoints: {}, detached: [] });

const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const safeLabel = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= ENDPOINT_LABEL_MAX && !BLOCK_BAD.test(v) && !v.includes("$") && !v.startsWith("!") && v === v.trim();
const safeAt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 8_640_000_000_000_000;

const parseEndpointRecord = (v: unknown): EndpointRecord | undefined => {
  if (!plain(v) || !onlyKeys(v, ["id", "origin", "savedUrl", "label", "address", "at", "keySavedAt", "reply", "tools"])) return undefined;
  if (typeof v.id !== "string" || !ENDPOINT_ID_RE.test(v.id)) return undefined;
  if (parseEndpointUrlShape(v.origin) === undefined || parseEndpointUrlShape(v.savedUrl) === undefined) return undefined;
  if (!safeLabel(v.label) || typeof v.address !== "string" || !(ADDRESS_CLASSES as readonly string[]).includes(v.address)) return undefined;
  if (!safeAt(v.at)) return undefined;
  const out: EndpointRecord = { id: v.id, origin: v.origin as string, savedUrl: v.savedUrl as string, label: v.label, address: v.address as AddressClass, at: v.at };
  if (Object.hasOwn(v, "keySavedAt")) { if (!safeAt(v.keySavedAt)) return undefined; out.keySavedAt = v.keySavedAt; }
  if (Object.hasOwn(v, "reply")) { const m = validTestMark(v.reply); if (m === undefined) return undefined; out.reply = m; }
  if (Object.hasOwn(v, "tools")) { const m = validTestMark(v.tools); if (m === undefined) return undefined; out.tools = m; }
  return out;
};

/** Strict parser for providers.json; undefined = refuse. */
export function parseProvidersRecord(raw: string): ProvidersRecord | undefined {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return undefined; }
  if (!plain(j) || !onlyKeys(j, ["v", "endpoints", "detached"]) || j.v !== 1) return undefined;
  if (!plain(j.endpoints)) return undefined;
  const ids = Object.keys(j.endpoints);
  if (ids.length > RECORD_ID_MAX) return undefined;
  const endpoints: Record<string, EndpointRecord> = {};
  for (const id of ids) {
    const e = parseEndpointRecord(j.endpoints[id]);
    if (e === undefined || e.id !== id) return undefined;
    endpoints[id] = e;
  }
  if (!Array.isArray(j.detached) || j.detached.length > RECORD_ID_MAX) return undefined;
  const detached: string[] = [];
  for (const id of j.detached) {
    if (typeof id !== "string" || !ENDPOINT_ID_RE.test(id) || detached.includes(id)) return undefined;
    if (Object.hasOwn(endpoints, id)) return undefined;
    detached.push(id);
  }
  return { v: 1, endpoints, detached };
}

export interface ProviderRegistry {
  read(): { ok: true; record: ProvidersRecord; existed: boolean } | { ok: false };
  write(record: ProvidersRecord): boolean;
  byOrigin(record: ProvidersRecord, origin: string): EndpointRecord | undefined;
  upsert(record: ProvidersRecord, entry: EndpointRecord): ProvidersRecord;
}

export function createProviderRegistry(o: { configDir: string }): ProviderRegistry {
  const file = `${o.configDir}/${PROVIDERS_RECORD_FILE}`;
  return {
    read() {
      const r = readPrivateFile(file, PROVIDERS_RECORD_MAX, { requireUid: process.getuid?.(), requireMode: 0o600 });
      if (!r.ok) return r.reason === "missing" ? { ok: true, record: emptyProvidersRecord(), existed: false } : { ok: false };
      const record = parseProvidersRecord(r.text);
      return record === undefined ? { ok: false } : { ok: true, record, existed: true };
    },
    write(record) {
      const text = JSON.stringify(record) + "\n";
      if (parseProvidersRecord(text) === undefined) return false;
      try { writePrivateFile(o.configDir, PROVIDERS_RECORD_FILE, text); return true; } catch { return false; }
    },
    byOrigin(record, origin) {
      return Object.values(record.endpoints).find((e) => e.origin === origin);
    },
    upsert(record, entry) {
      const prev = record.endpoints[entry.id];
      const merged: EndpointRecord = {
        ...entry,
        ...(entry.keySavedAt === undefined && prev?.keySavedAt !== undefined ? { keySavedAt: prev.keySavedAt } : {}),
        ...(entry.reply === undefined && prev?.reply !== undefined ? { reply: prev.reply } : {}),
        ...(entry.tools === undefined && prev?.tools !== undefined ? { tools: prev.tools } : {}),
      };
      return { ...record, endpoints: { ...record.endpoints, [entry.id]: merged } };
    },
  };
}
