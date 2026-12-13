import { createCipheriv, createDecipheriv, randomBytes, scryptSync, type BinaryLike } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

export class BackupError extends Error {}

export type EntryClass = "config" | "data" | "identity" | "key";

export interface PayloadFile { name: string; cls: EntryClass; data: Buffer }

export interface Manifest {
  version: 1;
  createdAt: string;
  withSecrets: boolean;
  tool: string;
  home: string;
  homeReal: string;
  configDir: string;
  omitted: { name: string; reason: string }[];
}

export interface Payload { manifest: Manifest; files: PayloadFile[] }

// The plaintext is JSON with base64 data (4/3 of the raw bytes): one shared cap
// for the writer's JSON check and the reader's gunzip, so a legal payload the
// writer accepted is never refused by the reader.
const TOTAL_CAP = 128 * 1024 * 1024;
const MAX_JSON = Math.ceil(TOTAL_CAP / 3) * 4 + 4 * 1024 * 1024;

export const LIMITS = { file: 64 * 1024 * 1024, entries: 2000, entry: 16 * 1024 * 1024, total: TOTAL_CAP, header: 1024, plain: MAX_JSON };

export const BAD_ARCHIVE = "wrong passphrase or damaged file";
export const NEWER_ARCHIVE = "this backup is from a newer version";

const MAGIC = Buffer.from("HWBAK1\n");
const KDF = { name: "scrypt" as const, N: 131072, r: 8, p: 1 };
const SCRYPT_MAXMEM = 256 * 1024 * 1024;
const TAG_LEN = 16;
const SALT_LEN = 16;
const NONCE_LEN = 12;
const CLASSES: EntryClass[] = ["config", "data", "identity", "key"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";

const exactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).length === keys.length && keys.every((k) => k in o);

const deriveKey = (passphrase: Buffer, salt: Buffer, scrypt?: typeof scryptSync): Buffer =>
  (scrypt ?? scryptSync)(passphrase as BinaryLike, salt, 32, { ...KDF, maxmem: SCRYPT_MAXMEM });

export function sealArchive(payload: Payload, passphrase: Buffer): Buffer {
  if (payload.files.length > LIMITS.entries) throw new BackupError("limit: entries");
  const seen = new Set<string>();
  let total = 0;
  for (const f of payload.files) {
    if (seen.has(f.name)) throw new BackupError("duplicate entry");
    seen.add(f.name);
    if (f.data.length > LIMITS.entry) throw new BackupError(`limit: entry ${f.name}`);
    total += f.data.length;
    if (total > LIMITS.total) throw new BackupError("limit: total");
  }
  const salt = randomBytes(SALT_LEN);
  const nonce = randomBytes(NONCE_LEN);
  const header = JSON.stringify({
    v: 1,
    createdAt: payload.manifest.createdAt,
    withSecrets: payload.manifest.withSecrets,
    kdf: { ...KDF, salt: salt.toString("base64") },
    nonce: nonce.toString("base64"),
  });
  const aad = Buffer.concat([MAGIC, Buffer.from(header, "utf8"), Buffer.from("\n")]);
  if (Buffer.byteLength(header) > LIMITS.header) throw new BackupError("limit: header");
  const json = Buffer.from(JSON.stringify({
    manifest: payload.manifest,
    files: payload.files.map((f) => ({ name: f.name, cls: f.cls, size: f.data.length, data: f.data.toString("base64") })),
  }), "utf8");
  if (json.length > MAX_JSON) throw new BackupError("limit: total");
  const plain = gzipSync(json);
  // GCM adds no padding: the final file size is known before encrypting.
  if (aad.length + plain.length + TAG_LEN > LIMITS.file) throw new BackupError("limit: file");
  const key = deriveKey(passphrase, salt);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LEN });
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([aad, ct, cipher.getAuthTag()]);
  } finally {
    key.fill(0);
  }
}

const parseHeader = (headerBytes: Buffer): { salt: Buffer; nonce: Buffer; createdAt: string; withSecrets: boolean } | undefined => {
  let h: unknown;
  try {
    h = JSON.parse(headerBytes.toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(h) || !exactKeys(h, ["v", "createdAt", "withSecrets", "kdf", "nonce"])) return undefined;
  if (h.v !== 1 || !isString(h.createdAt) || typeof h.withSecrets !== "boolean") return undefined;
  const kdf = h.kdf;
  if (!isRecord(kdf) || !exactKeys(kdf, ["name", "N", "r", "p", "salt"])) return undefined;
  if (kdf.name !== KDF.name || kdf.N !== KDF.N || kdf.r !== KDF.r || kdf.p !== KDF.p || !isString(kdf.salt)) return undefined;
  if (!isString(h.nonce)) return undefined;
  const salt = Buffer.from(kdf.salt, "base64");
  const nonce = Buffer.from(h.nonce, "base64");
  if (salt.length !== SALT_LEN || nonce.length !== NONCE_LEN) return undefined;
  return { salt, nonce, createdAt: h.createdAt, withSecrets: h.withSecrets };
};

const decodePayload = (raw: unknown): Payload | undefined => {
  if (!isRecord(raw) || !("manifest" in raw) || !Array.isArray(raw.files)) return undefined;
  const m = raw.manifest;
  if (
    !isRecord(m) || m.version !== 1 || !isString(m.createdAt) || typeof m.withSecrets !== "boolean" ||
    !isString(m.tool) || !isString(m.home) || !isString(m.homeReal) || !isString(m.configDir) ||
    !Array.isArray(m.omitted) || !m.omitted.every((o) => isRecord(o) && isString(o.name) && isString(o.reason))
  ) return undefined;
  const files: PayloadFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  if (raw.files.length > LIMITS.entries) return undefined;
  for (const f of raw.files) {
    if (!isRecord(f) || !isString(f.name) || !isString(f.data) || typeof f.size !== "number") return undefined;
    if (!CLASSES.includes(f.cls as EntryClass)) return undefined;
    if (seen.has(f.name)) throw new BackupError("duplicate entry");
    seen.add(f.name);
    const data = Buffer.from(f.data, "base64");
    if (data.length !== f.size || data.length > LIMITS.entry) return undefined;
    total += data.length;
    if (total > LIMITS.total) return undefined;
    files.push({ name: f.name, cls: f.cls as EntryClass, data });
  }
  // A FRESH manifest built from the checked fields: extra or `__proto__` keys of the
  // parsed object never reach the caller.
  const freshManifest: Manifest = {
    version: 1,
    createdAt: m.createdAt,
    withSecrets: m.withSecrets,
    tool: m.tool,
    home: m.home,
    homeReal: m.homeReal,
    configDir: m.configDir,
    omitted: m.omitted.map((o) => ({ name: o.name, reason: o.reason })),
  };
  return { manifest: freshManifest, files };
};

export function openArchive(file: Buffer, passphrase: Buffer, deps?: { scrypt?: typeof scryptSync }): Payload {
  const bad = (): BackupError => new BackupError(BAD_ARCHIVE);
  // 1. size cap
  if (file.length > LIMITS.file) throw bad();
  // 2. magic; a bigger HWBAK number means a newer format
  if (file.subarray(0, 5).toString("latin1") === "HWBAK") {
    const nl = file.indexOf(0x0a, 5);
    if (nl !== -1) {
      const digits = file.subarray(5, nl).toString("latin1");
      if (/^[0-9]+$/.test(digits) && Number(digits) > 1) throw new BackupError(NEWER_ARCHIVE);
    }
  }
  if (file.length < MAGIC.length || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw bad();
  // 3. the header line, length- and pin-checked before any KDF work
  const nl = file.indexOf(0x0a, MAGIC.length);
  if (nl === -1) throw bad();
  const headerBytes = file.subarray(MAGIC.length, nl);
  if (headerBytes.length > LIMITS.header) throw bad();
  const header = parseHeader(headerBytes);
  if (!header) throw bad();
  // 4. enough bytes left for the tag
  const body = file.subarray(nl + 1);
  if (body.length < TAG_LEN) throw bad();
  const aad = file.subarray(0, nl + 1);
  const ct = body.subarray(0, body.length - TAG_LEN);
  const tag = body.subarray(body.length - TAG_LEN);
  // 5. decrypt and authenticate the whole ciphertext before anything touches zlib or JSON
  let plain: Buffer;
  try {
    const key = deriveKey(passphrase, header.salt, deps?.scrypt);
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, header.nonce, { authTagLength: TAG_LEN });
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    } finally {
      key.fill(0);
    }
  } catch {
    throw bad();
  }
  let json: unknown;
  try {
    json = JSON.parse(gunzipSync(plain, { maxOutputLength: MAX_JSON }).toString("utf8"));
  } catch {
    throw bad();
  }
  const payload = decodePayload(json);
  if (!payload) throw bad();
  // the header is authenticated too: manifest and header must agree
  if (header.createdAt !== payload.manifest.createdAt || header.withSecrets !== payload.manifest.withSecrets) throw bad();
  return payload;
}
