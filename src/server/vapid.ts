// VAPID application server keys (RFC 8292): <config dir>/vapid.json, created once, never
// overwritten. Regenerating would silently invalidate every stored subscription, so an
// unusable existing file means "push unavailable" (undefined) plus one fixed-reason log line.
import { createECDH, generateKeyPairSync } from "node:crypto";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

export interface Vapid { publicKey: string; privateKey: string }
const FILE = "vapid.json";
const MAX_FILE_BYTES = 4 * 1024;
const PUB_RE = /^[A-Za-z0-9_-]{87}$/;
const PRIV_RE = /^[A-Za-z0-9_-]{43}$/;

const consistent = (v: Vapid): boolean => {
  const pub = Buffer.from(v.publicKey, "base64url");
  if (pub.length !== 65 || pub[0] !== 0x04) return false;
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(v.privateKey, "base64url"));
    return ecdh.getPublicKey().equals(pub);
  } catch {
    return false;
  }
};

export function loadOrCreateVapid(o: { dir: string; log(event: string, fields: Record<string, string>): void }): Vapid | undefined {
  const ignored = (reason: string): undefined => (o.log("vapid_file_ignored", { reason }), undefined);
  const r = readPrivateFile(`${o.dir}/${FILE}`, MAX_FILE_BYTES);
  if (r.ok) {
    let j: { v?: unknown; publicKey?: unknown; privateKey?: unknown } | null;
    try {
      j = JSON.parse(r.text);
    } catch {
      return ignored("corrupt");
    }
    if (typeof j !== "object" || j === null || Array.isArray(j) || j.v !== 1 || typeof j.publicKey !== "string" || typeof j.privateKey !== "string") return ignored("corrupt");
    if (!PUB_RE.test(j.publicKey) || !PRIV_RE.test(j.privateKey)) return ignored("bad key length");
    const v = { publicKey: j.publicKey, privateKey: j.privateKey };
    return consistent(v) ? v : ignored("keys do not match");
  }
  if (r.reason !== "missing") return ignored(r.reason); // symlink, FIFO, oversize, unreadable: never overwrite
  const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  if (typeof jwk.d !== "string" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return ignored("key generation failed");
  const v: Vapid = {
    publicKey: Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url"),
    privateKey: jwk.d,
  };
  if (!PUB_RE.test(v.publicKey) || !PRIV_RE.test(v.privateKey) || !consistent(v)) return ignored("key generation failed");
  try {
    writePrivateFile(o.dir, FILE, `${JSON.stringify({ v: 1, ...v })}\n`);
  } catch {
    return ignored("unwritable");
  }
  return v;
}
