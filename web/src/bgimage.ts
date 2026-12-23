// The picture pipeline of the terminal backgrounds (spec rev 2): shrink and re-encode a picked photo in the browser (long edge <= 1600 px, JPEG <= 400 KiB), then upload it. The server
// strips every non-image segment again; this side only keeps the upload small and drops Exif at the source. Pure parts (fitSize, encodeUnder, uploadImage with an injected fetch) are
// unit-tested; decodeImage, paint and encodeCanvas are thin browser glue (createImageBitmap, canvas; the avatar crop uses them too): unit-tested with stubbed browser globals, the real decode path is covered by e2e.
import { BG_V_RE } from "../../src/shared/background.ts";

export const BG_MAX_EDGE = 1600;
export const BG_MAX_BYTES = 400 * 1024;
export const BG_MAX_INPUT = 25 * 1024 * 1024;
export const BG_QUALITIES = [0.82, 0.7, 0.6, 0.5] as const;

export type BgError = "too_big_input" | "cannot_read" | "too_big_output" | "upload_failed" | "full" | "not_connected" | "not_saved";
export const BG_ERROR_TEXT: Record<BgError, string> = {
  too_big_input: "That picture is too large (25 MB at most).",
  cannot_read: "This browser cannot read that picture. Try a JPEG or PNG.",
  too_big_output: "The picture is still too large after shrinking it.",
  upload_failed: "The upload failed. Try again in a few minutes.",
  full: "The picture store is full. Unused pictures are cleared after 10 minutes.",
  not_connected: "Not connected.",
  not_saved: "Could not save the background.",
};

/** Long edge <= max, aspect kept, never upscaled, each side >= 1. NaN, Infinity, 0 and negative input give the 1x1 floor. */
export function fitSize(w: number, h: number, max: number = BG_MAX_EDGE): { w: number; h: number } {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return { w: 1, h: 1 };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** The first blob (qualities in BG_QUALITIES order) that is <= limit; undefined when none fits or the encoder gives null. */
export async function encodeUnder(limit: number, encode: (q: number) => Promise<Blob | null>): Promise<Blob | undefined> {
  for (const q of BG_QUALITIES) {
    const b = await encode(q);
    if (b === null) return undefined;
    if (b.size <= limit) return b;
  }
  return undefined;
}

const toBlob = (c: HTMLCanvasElement, q: number): Promise<Blob | null> => new Promise((res) => c.toBlob(res, "image/jpeg", q));

/** `square`: a centre crop. `edge`: the longest side. `maxBytes`: the limit of the JPEG. */
export interface PrepareOpts { square?: boolean; edge?: number; maxBytes?: number }

/** A picked file -> its bitmap (the caller closes it), or the error. Orientation is applied while decoding (EXIF is not carried over). */
export async function decodeImage(file: File): Promise<ImageBitmap | BgError> {
  if (file.size > BG_MAX_INPUT) return "too_big_input";
  if (file.type === "image/svg+xml" || /\.svgz?$/i.test(file.name)) return "cannot_read"; // never decoded
  try {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      return await createImageBitmap(file); // an engine that does not know the option
    }
  } catch { return "cannot_read"; }
}

/** A new w x h canvas with drawImage(source, ...args) on the terminal background (transparent areas); undefined when the engine cannot draw. */
export function paint(source: CanvasImageSource, w: number, h: number, ...args: number[]): HTMLCanvasElement | undefined {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return undefined;
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--term-bg").trim() || "black";
    ctx.fillRect(0, 0, w, h);
    (ctx.drawImage as (i: CanvasImageSource, ...a: number[]) => void).call(ctx, source, ...args);
    return canvas;
  } catch { return undefined; }
}

/** A canvas -> a JPEG under the byte limit, or the error; the canvas is emptied. */
export async function encodeCanvas(canvas: HTMLCanvasElement, maxBytes: number): Promise<Blob | BgError> {
  let failed = false; // a null blob is the engine failing to encode, not a picture that is too large
  const blob = await encodeUnder(maxBytes, async (q) => { const b = await toBlob(canvas, q); if (b === null) failed = true; return b; });
  canvas.width = canvas.height = 0; // frees the pixel memory at once
  return blob ?? (failed ? "cannot_read" : "too_big_output");
}

/** A picked file -> a JPEG blob under the byte limit, or the error. */
export async function prepareImage(file: File, { square = false, edge = BG_MAX_EDGE, maxBytes = BG_MAX_BYTES }: PrepareOpts = {}): Promise<Blob | BgError> {
  const bitmap = await decodeImage(file);
  if (typeof bitmap === "string") return bitmap;
  let canvas: HTMLCanvasElement | undefined;
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const { w, h } = square ? fitSize(side, side, edge) : fitSize(bitmap.width, bitmap.height, edge);
    canvas = square ? paint(bitmap, w, h, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, w, h) : paint(bitmap, w, h, 0, 0, w, h);
  } finally { bitmap.close(); }
  return canvas === undefined ? "cannot_read" : encodeCanvas(canvas, maxBytes);
}

/** PUT /api/background; the answer's `v` must be 16 lowercase hex or the upload counts as failed. 401 = the login is gone, 409 = the picture store is full. */
export async function uploadImage(blob: Blob, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<{ v: string } | BgError> {
  try {
    const r = await fetchFn("/api/background", { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: blob, credentials: "same-origin", signal });
    if (r.status === 401) return "not_connected";
    if (r.status === 409) return "full";
    if (!r.ok) return "upload_failed";
    const j = (await r.json()) as { v?: unknown } | null;
    return typeof j?.v === "string" && BG_V_RE.test(j.v) ? { v: j.v } : "upload_failed";
  } catch { return "upload_failed"; }
}
