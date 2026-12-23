// The owner's name and picture [lc90 t7]: the server setting `owner` and the avatar upload through the background picture store. The name is a label in this UI only: it is never sent to an agent.
// The `settings` push must reach this pending, so it is imported eagerly (OwnerAvatar in the sidebar).
import { DEFAULT_OWNER, validOwner, type Owner } from "../../src/shared/owner.ts";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { decodeImage, encodeCanvas, fitSize, paint, uploadImage, type BgError } from "./bgimage.ts";
import { outputEdge } from "./cropmath.ts";
import { createPending } from "./pendingsetting.ts";

const pending = createPending<Owner>({
  key: "owner", noun: "your name and picture", initial: DEFAULT_OWNER,
  encode: (v) => ({ t: "settings.put", key: "owner", value: v }),
  equal: PUT_TABLE.owner.equal,
});
export const owner = pending.value;
export const ownerStatus = pending.status;

export const OWNER_ART = "./avatars/owner.webp";
export const AVATAR_MAX_BYTES = 200 * 1024;
const WORK_MAX_EDGE = 2048; // the picture is cropped from a copy this size: a 48 MP photo would hold about 190 MB while the owner drags

/** The custom name, else "You". It replaces the LABEL "You"; sentences keep "you". */
export const ownerName = (o: Owner = owner.get()): string => o.name || "You";

/** false = not sent: an invalid value, or the socket is down (the status line says so). */
export function saveOwner(next: Owner): boolean {
  const v = validOwner(next);
  if (v === undefined) return false;
  return PUT_TABLE.owner.equal(v, owner.get()) || pending.save(v); // an unchanged put gets no answer
}

/** A picked file -> the canvas the crop step works on (turned upright, transparent areas filled), or the error. Nothing is sent. */
export async function loadPicture(file: File): Promise<HTMLCanvasElement | BgError> {
  const bitmap = await decodeImage(file);
  if (typeof bitmap === "string") return bitmap;
  try {
    const { w, h } = fitSize(bitmap.width, bitmap.height, WORK_MAX_EDGE);
    return paint(bitmap, w, h, 0, 0, w, h) ?? "cannot_read";
  } finally { bitmap.close(); }
}

/** Save: the square `rect` of the picture is encoded, uploaded and put with the CURRENT name. "sent" = wait for ownerStatus; "same" = the picture is already the stored one (no answer
 *  would come); "dropped" = `signal` was aborted (cancel, or settings closed) before the put, which also ends a running upload. An error changes nothing. */
export async function saveAvatar(picture: HTMLCanvasElement, rect: { x: number; y: number; side: number }, signal: AbortSignal, upload: typeof uploadImage = uploadImage): Promise<"sent" | "same" | "dropped" | BgError> {
  const edge = outputEdge(rect.side);
  const square = paint(picture, edge, edge, rect.x, rect.y, rect.side, rect.side, 0, 0, edge, edge);
  if (square === undefined) return "cannot_read";
  const blob = await encodeCanvas(square, AVATAR_MAX_BYTES);
  if (typeof blob === "string") return blob;
  if (signal.aborted) return "dropped";
  const up = await upload(blob, undefined, signal);
  if (signal.aborted) return "dropped";
  if (typeof up === "string") return up;
  const next = { name: owner.get().name, avatar: up.v };
  if (PUT_TABLE.owner.equal(next, owner.get())) return "same";
  return saveOwner(next) ? "sent" : "not_connected";
}
