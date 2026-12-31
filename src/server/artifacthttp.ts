// lc98-w5: GET /api/artifact?s=&a=&r=&f=[&dl=1] - a handed-in file for the logged-in owner (design 3.6, S2, S3).
// The browser names a session, an assignment, a revision and an index, never a path, a name or a hash. The bytes come
// from the blob store only (no project path is read here) and the type comes from the bytes, never from the agent.
// HTML and SVG are only ever text/plain.
import type { IncomingMessage, ServerResponse } from "node:http";
import { isUtf8 } from "node:buffer";
import { isSessionName } from "./ids.ts";
import { readBlob } from "./blobstore.ts";
import { createSettingsLimiter } from "./settingslimits.ts";
import { isDeliverName } from "../shared/queueassign.ts";

export interface ArtifactDeps {
  /** <home>/.local/share/herdr-webui/work (workstore.ts workDir). */
  workDir: string;
  /** The file `index` of revision `rev` of that assignment in THIS session's folded records. */
  lookup(session: string, a: string, rev: number, index: number): { name: string; sha: string; size: number } | undefined;
}

type Audit = (event: string, fields: Record<string, string | number>, browser?: string) => void;

const PARAMS: Record<string, RegExp> = { a: /^[0-9a-f]{8}$/, r: /^[1-9]\d{0,5}$/, f: /^(0|[1-9]\d?)$/, dl: /^1$/ };
const PER_SECOND = 10;

function parse(url: string): { s: string; a: string; r: number; f: number; dl: boolean } | undefined {
  const at = url.indexOf("?");
  const got = new Map<string, string>();
  for (const [k, v] of new URLSearchParams(at < 0 ? "" : url.slice(at + 1))) {
    if (got.has(k) || (k !== "s" && !(Object.hasOwn(PARAMS, k) && PARAMS[k]!.test(v)))) return undefined;
    got.set(k, v);
  }
  const s = got.get("s");
  if (!isSessionName(s) || !got.has("a") || !got.has("r") || !got.has("f")) return undefined;
  return { s, a: got.get("a")!, r: Number(got.get("r")), f: Number(got.get("f")), dl: got.has("dl") };
}

const startsWith = (data: Buffer, magic: string, at = 0): boolean => data.subarray(at, at + magic.length).equals(Buffer.from(magic, "latin1"));

export function typeOf(data: Buffer): string {
  if (startsWith(data, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (startsWith(data, "\xff\xd8\xff")) return "image/jpeg";
  if (startsWith(data, "GIF87a") || startsWith(data, "GIF89a")) return "image/gif";
  if (startsWith(data, "RIFF") && startsWith(data, "WEBP", 8)) return "image/webp";
  if (startsWith(data, "%PDF-")) return "application/pdf";
  if (!data.includes(0) && isUtf8(data)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

/** An ASCII fallback plus the percent-encoded real name: no quote, control character or lone surrogate reaches the header. */
export function disposition(kind: "inline" | "attachment", recorded: string): string {
  const name = isDeliverName(recorded) ? Buffer.from(recorded, "utf8").toString("utf8") : "file";
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** `login` is the fingerprint of a VALID cookie session, else undefined; the cookie check itself is http.ts. */
export function createArtifactHandler(o: ArtifactDeps & { now: () => number; audit: Audit }): (req: IncomingMessage, res: ServerResponse, login: string | undefined) => void {
  const limiter = createSettingsLimiter({ now: o.now, perSec: PER_SECOND, perMin: PER_SECOND * 60 });
  return (req, res, login) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-store");
    const answer = (status: number, type: string, body: Buffer, extra: Record<string, string> = {}): void => {
      res.writeHead(status, { "Content-Type": type, "Content-Length": body.length, ...extra });
      res.end(body);
    };
    const refuse = (status: number, error: string, code = error, extra: Record<string, string> = {}): void => {
      o.audit("artifact_refused", { code }, login ?? "anonymous"); // fixed words: never a name, hash or path
      answer(status, "application/json; charset=utf-8", Buffer.from(JSON.stringify({ error })), extra);
    };
    if (login === undefined) return refuse(401, "unauthorized");
    const q = parse(req.url ?? "");
    if (q === undefined) return refuse(404, "not_found", "params");
    if (!limiter.take(login)) return refuse(429, "too_many_requests", "rate", { "Retry-After": "1" });
    const hit = o.lookup(q.s, q.a, q.r, q.f);
    if (hit === undefined) return refuse(404, "not_found");
    const blob = readBlob(o.workDir, q.s, hit.sha);
    if (!blob.ok) return refuse(410, blob.why);
    if (blob.data.length !== hit.size) return refuse(410, "damaged");
    const type = typeOf(blob.data);
    // S3: a PDF keeps `sandbox` too - Chromium's viewer shows it anyway (checked in 159), so there is no exception
    const attach = q.dl || type === "application/octet-stream";
    answer(200, type, blob.data, { "Content-Disposition": disposition(attach ? "attachment" : "inline", hit.name) });
  };
}
