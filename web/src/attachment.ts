// The picture pipeline of "attach a picture to a reply" (attach picture spec rev 2): shrink and re-encode a picked image in the browser (long edge <= 2000 px, result <= 3 MiB; no
// EXIF/GPS survives a canvas), upload it, and turn the stored path into the text `picture: <path>`. Pure parts (attemptsFor, firstFit, pathOk, appendPath, uploadAttachment with an injected
// fetch) are unit-tested; prepareAttachment is thin browser glue (createImageBitmap, canvas), unit-tested with stubbed globals; the real decode path is covered by e2e.
import { promptChars, PROMPT_MAX_CHARS } from "../../src/shared/prompt.ts";
import { fitSize } from "./bgimage.ts";

export const ATT_MAX_EDGE = 2000;
export const ATT_MAX_BYTES = 3 * 1024 * 1024;
export const ATT_MAX_INPUT = 25 * 1024 * 1024;
export const ATT_MIN_SIDE = 16; // the server refuses a side under 16 px
export const ATT_DOWNSCALE = 0.75;
export const ATT_JPEG_QUALITIES = [0.85, 0.75, 0.65, 0.55] as const;
export const PICTURE_PREFIX = "picture: "; // never starts with `/` (a command in pi) or `@` (file-search autocomplete)

export type AttType = "image/png" | "image/jpeg";
export type AttError = "too_big_input" | "cannot_read" | "too_big_output" | "upload_failed" | "too_many" | "store_full" | "busy" | "not_connected";
const MAX_INPUT_MB = ATT_MAX_INPUT / (1024 * 1024); // "MB" for MiB, as in every text here
export const ATT_ERROR_TEXT: Record<AttError, string> = {
  too_big_input: `That picture is too large (${MAX_INPUT_MB} MB at most).`,
  cannot_read: "This browser cannot read that picture. Try a JPEG or PNG.",
  too_big_output: "The picture is still too large after shrinking it.",
  upload_failed: "The upload failed. Try again on a better connection.",
  too_many: "Too many uploads. Wait a minute and try again.",
  store_full: "The picture store is full of recent pictures. Try again in up to 15 minutes.",
  busy: "The server is busy with other uploads. Try again in a few seconds.",
  not_connected: "Not connected.",
};
/** The restrictions shown beside the Attach button, built from the constants so they cannot drift. Honest: no promise about HEIC/WebP/GIF (that depends on the browser). */
export const attachNote = (): string => `Pictures only, up to ${MAX_INPUT_MB} MB. Shrunk to at most ${ATT_MAX_EDGE} px.`;
export const NO_ROOM_TEXT = "No room left in the reply for the picture path.";

export interface Attempt { scale: number; type: AttType; q?: number }

/** The encodes to try in order. A PNG input starts with a PNG at full size (screenshots keep sharp text) and otherwise FALLS to the JPEG ladder: a decodable picture is never refused for its format. */
export function attemptsFor(png: boolean): Attempt[] {
  const jpeg = (scale: number): Attempt[] => ATT_JPEG_QUALITIES.map((q) => ({ scale, type: "image/jpeg", q }));
  return [...(png ? [{ scale: 1, type: "image/png" } as Attempt] : []), ...jpeg(1), ...jpeg(ATT_DOWNSCALE)];
}

/** Sequential: the first blob within `limit` wins; a null blob (the engine failed to encode) is "failed", not "too big"; none fits -> "too_big". */
export async function firstFit(attempts: readonly Attempt[], limit: number, encode: (a: Attempt) => Promise<Blob | null>): Promise<{ blob: Blob; attempt: Attempt } | "too_big" | "failed"> {
  for (const a of attempts) {
    const blob = await encode(a);
    if (blob === null) return "failed";
    if (blob.size <= limit) return { blob, attempt: a };
  }
  return "too_big";
}

export interface Prepared { blob: Blob; type: AttType; w: number; h: number }

const toBlob = (c: HTMLCanvasElement, type: string, q?: number): Promise<Blob | null> => new Promise((res) => c.toBlob(res, type, q));

/** A picked file -> a PNG/JPEG blob within the cap, or the error. Orientation is applied while decoding; transparent areas of a JPEG are painted on white. */
export async function prepareAttachment(file: File): Promise<Prepared | AttError> {
  if (file.size > ATT_MAX_INPUT) return "too_big_input";
  let bitmap: ImageBitmap;
  try {
    try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      bitmap = await createImageBitmap(file); // an engine that does not know the option
    }
  } catch { return "cannot_read"; }
  const canvas = document.createElement("canvas");
  try {
    const base = fitSize(bitmap.width, bitmap.height, ATT_MAX_EDGE);
    if (base.w < ATT_MIN_SIDE || base.h < ATT_MIN_SIDE) return "cannot_read";
    const ctx = canvas.getContext("2d");
    if (ctx === null) return "cannot_read";
    const sizes = new Map<Attempt, { w: number; h: number }>();
    const res = await firstFit(attemptsFor(file.type === "image/png"), ATT_MAX_BYTES, async (a) => {
      const w = Math.max(1, Math.round(base.w * a.scale));
      const h = Math.max(1, Math.round(base.h * a.scale));
      sizes.set(a, { w, h });
      canvas.width = w; // resizing clears the canvas
      canvas.height = h;
      if (a.type === "image/jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); } // no alpha in a JPEG: transparent areas must not turn black
      ctx.drawImage(bitmap, 0, 0, w, h);
      return toBlob(canvas, a.type, a.q);
    });
    if (res === "failed") return "cannot_read";
    if (res === "too_big") return "too_big_output";
    const s = sizes.get(res.attempt)!;
    return { blob: res.blob, type: res.attempt.type, w: s.w, h: s.h };
  } catch { return "cannot_read"; } finally {
    bitmap.close();
    canvas.width = canvas.height = 0; // frees the pixel memory at once
  }
}

/** The only path shape the page puts into an agent prompt: absolute, no whitespace / control / invisible / bidi characters, ending in /uploads/<16 hex>.(png|jpg). */
export const pathOk = (p: unknown): p is string =>
  typeof p === "string" && /^\/[^\s\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]{1,512}$/.test(p) && /\/uploads\/[0-9a-f]{16}\.(?:png|jpg)$/.test(p);

/** POST /api/upload with the raw body. 401 = the login is gone; 503 = the server is busy; 429 with Retry-After 900 = the store is full of young files, other 429 = the rate limit. */
export async function uploadAttachment(blob: Blob, type: AttType, fetchFn: typeof fetch = fetch): Promise<{ path: string } | AttError> {
  try {
    const r = await fetchFn("/api/upload", { method: "POST", headers: { "Content-Type": type }, body: blob, credentials: "same-origin" });
    if (r.status === 401) return "not_connected";
    if (r.status === 429) return r.headers.get("Retry-After") === "900" ? "store_full" : "too_many";
    if (r.status === 503) return "busy"; // the server-wide in-flight cap (Retry-After 5): not the owner's connection
    if (!r.ok) return "upload_failed";
    const j = (await r.json()) as { path?: unknown } | null;
    return pathOk(j?.path) ? { path: j.path } : "upload_failed";
  } catch { return "upload_failed"; }
}

/**
 * `picture: <path>` appended to the draft: one space after a non-empty draft that does not already end in whitespace (the reply box collapses line breaks), none on an empty draft.
 * The result must fit the prompt cap, else { ok: false } and the caller keeps its text.
 */
export function appendPath(text: string, path: string): { ok: true; text: string } | { ok: false } {
  const sep = text === "" || /\s$/.test(text) ? "" : " ";
  const out = `${text}${sep}${PICTURE_PREFIX}${path}`;
  return promptChars(out) <= PROMPT_MAX_CHARS ? { ok: true, text: out } : { ok: false };
}
