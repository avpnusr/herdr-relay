// Session icons [lc126]: the automatic icon from the session name, and the server setting `sessionIcons` (session name -> own picture id).
// The `settings` push must reach this pending, so it is imported eagerly (SessionIcon in the sidebar).
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { DEFAULT_SESSION_ICONS, SESSION_ICONS_MAX, validSessionIcons, type SessionIcons } from "../../src/shared/sessionicons.ts";
import { encodeCanvas, paint, uploadImage, type BgError } from "./bgimage.ts";
import { createPending } from "./pendingsetting.ts";
import { signal } from "./store.ts";

const pending = createPending<SessionIcons>({
  key: "sessionIcons", noun: "the session icon", initial: DEFAULT_SESSION_ICONS,
  encode: (v) => ({ t: "settings.put", key: "sessionIcons", value: v }),
  equal: PUT_TABLE.sessionIcons.equal,
});
export const sessionIcons = pending.value;
export const sessionIconsStatus = pending.status;
/** Counts the uploads of this page: a picture that did not load may be back now, under the same id. */
export const iconUploads = signal(0);

/** The session whose "Change icon..." dialog is open. */
export const iconDialog = signal<string | undefined>(undefined);

const ICON_EDGE = 128;
export const ICON_MAX_BYTES = 32 * 1024; // 64 such pictures fit a backup

const COLOURS = 6; // --sicon-0..5 in every palette

/** The first letters of the first two parts (split at - _ .), else the first two characters. A name is ASCII (isSessionName). */
export function iconLetters(name: string): string {
  const [a, b] = name.split(/[-_.]/).filter((p) => p !== "");
  return (a === undefined ? name.slice(0, 2) : b === undefined ? a.slice(0, 2) : a[0]! + b[0]!).toUpperCase();
}

/** 0..5, the same on every device: FNV-1a over the name. */
export function iconColour(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  return (h >>> 0) % COLOURS;
}

/** `cur` with `name` set to the picture `v`. Entries of sessions that are not in `live` go only when a 65th would be added and `live` is loaded. */
export function withIcon(cur: SessionIcons, name: string, v: string, live: readonly string[]): SessionIcons | "full" {
  let entries = Object.entries(cur).filter(([n]) => n !== name);
  if (entries.length >= SESSION_ICONS_MAX && live.length > 0) {
    const listed = new Set(live);
    entries = entries.filter(([n]) => listed.has(n));
  }
  return entries.length >= SESSION_ICONS_MAX ? "full" : Object.fromEntries([...entries, [name, v]]); // fromEntries: `__proto__` stays a plain entry
}

export const withoutIcon = (cur: SessionIcons, name: string): SessionIcons => Object.fromEntries(Object.entries(cur).filter(([n]) => n !== name));

/** false = not sent: an invalid value, or the socket is down (the status line says so). */
export function saveSessionIcons(next: SessionIcons): boolean {
  const v = validSessionIcons(next);
  if (v === undefined) return false;
  return PUT_TABLE.sessionIcons.equal(v, sessionIcons.get()) || pending.save(v); // an unchanged put gets no answer
}

/** Save: the square `rect` as a 128 px JPEG, uploaded and put. "limit" = 64 other sessions have a picture (asked before anything is sent); "sent" = wait for sessionIconsStatus;
 *  "same" = already stored (no answer would come); "dropped" = `signal` was aborted before the put. */
export async function saveSessionPicture(name: string, picture: HTMLCanvasElement, rect: { x: number; y: number; side: number }, live: readonly string[], signal: AbortSignal, upload: typeof uploadImage = uploadImage): Promise<"sent" | "same" | "dropped" | "limit" | BgError> {
  if (withIcon(sessionIcons.get(), name, "", live) === "full") return "limit";
  const square = paint(picture, ICON_EDGE, ICON_EDGE, rect.x, rect.y, rect.side, rect.side, 0, 0, ICON_EDGE, ICON_EDGE);
  if (square === undefined) return "cannot_read";
  const blob = await encodeCanvas(square, ICON_MAX_BYTES);
  if (typeof blob === "string") return blob;
  if (signal.aborted) return "dropped";
  const up = await upload(blob, undefined, signal);
  if (signal.aborted) return "dropped";
  if (typeof up === "string") return up;
  iconUploads.set(iconUploads.get() + 1);
  const next = withIcon(sessionIcons.get(), name, up.v, live); // the current value: another device may have saved meanwhile
  if (next === "full") return "limit";
  if (PUT_TABLE.sessionIcons.equal(next, sessionIcons.get())) return "same";
  return saveSessionIcons(next) ? "sent" : "not_connected";
}
