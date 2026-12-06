// Terminal backgrounds, client state (spec rev 2): the server setting `backgrounds` (the pending helper does the send / confirm / revert dance, its status line is its own), saving one
// scope's choice, picking a photo, the per-DEVICE switch `hw.bgoff` and the view the main area applies. Checklist for T6 AND T7: every consumer (MainArea, BackgroundControl) imports this module eagerly, so the pending is
// registered before the first `settings` push (a pending that only a lazy chunk imports would miss it).
import { BG_DIMS, BG_PRESET_IDS, DEFAULT_BACKGROUNDS, bgImageUrl, effectiveChoice, validBackgrounds, type Backgrounds, type BgChoice, type BgDim, type BgPresetId } from "../../src/shared/background.ts";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { isSessionName } from "../../src/server/ids.ts";
import { BG_ERROR_TEXT, prepareImage, uploadImage, type BgError } from "./bgimage.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import { browserStore } from "./sidebarwidth.ts";
import { sessions, sessionsLoaded, signal, type Signal } from "./store.ts";

const pending = createPending<Backgrounds>({
  key: "backgrounds", noun: "the background", initial: DEFAULT_BACKGROUNDS,
  encode: (v) => ({ t: "settings.put", key: "backgrounds", value: v }),
  equal: PUT_TABLE.backgrounds.equal, // canonical JSON: the pushed value has a null-prototype `sessions`, a plain deepEqual would never confirm
});

export const backgrounds: Signal<Backgrounds> = pending.value;
export const backgroundsStatus: Signal<PendingStatus> = pending.status;

export type BgScope = { kind: "default" } | { kind: "session"; name: string };

/**
 * Saves one scope's choice as the WHOLE value, built on what is shown now (so another device's change to another scope is not undone). "inherit" removes the session's entry; on the
 * default scope it is ignored. The map is pruned to the live sessions only when the list is loaded and not empty, and never loses the scope's own session (it may be newer than the list).
 */
export function saveChoice(scope: BgScope, choice: BgChoice | "inherit"): boolean {
  if (scope.kind === "session" && !isSessionName(scope.name)) return false;
  if (scope.kind === "default" && choice === "inherit") return false;
  const cur = pending.value.get();
  const own = scope.kind === "session" ? scope.name : undefined;
  const prune = sessionsLoaded.get() && sessions.get().length > 0;
  const live = new Set(sessions.get().map((s) => s.name));
  const map: Record<string, BgChoice> = Object.create(null);
  for (const k of Object.keys(cur.sessions)) if (!prune || live.has(k) || k === own) map[k] = cur.sessions[k];
  if (own !== undefined) { if (choice === "inherit") delete map[own]; else map[own] = choice; }
  // through the validator: its output is the canonical key order (kind, id|v, dim), the one the server's push has, so the confirm compares equal; an invalid result (65 entries) is not sent
  const next = validBackgrounds({ default: scope.kind === "default" && choice !== "inherit" ? choice : cur.default, sessions: map });
  if (next === undefined) { pending.status.set({ kind: "error", text: BG_ERROR_TEXT.not_saved }); return false; } // not a socket problem: the status must not say "Not connected."
  if (PUT_TABLE.backgrounds.equal(next, cur)) return true; // the shown value again (a re-tap): the server answers nothing to an unchanged put, so the 5 s net would show "Not confirmed"
  return pending.save(next);
}

/** The same choice with another dimming; `none` has none. */
export function withDim(c: BgChoice, dim: BgDim): BgChoice { return c.kind === "none" ? c : { ...c, dim }; }

interface PickDeps { prepare: typeof prepareImage; upload: typeof uploadImage }
/** shrink -> upload -> put. The put happens ONLY after a successful upload; a failed put gives "not_connected" (socket down) or "not_saved" (the validator refused the value) and leaves the orphan file to the server's GC. */
export async function chooseFile(scope: BgScope, file: File, dim: BgDim, deps: PickDeps = { prepare: prepareImage, upload: uploadImage }): Promise<BgError | undefined> {
  const blob = await deps.prepare(file);
  if (typeof blob === "string") return blob;
  const up = await deps.upload(blob);
  if (typeof up === "string") return up;
  if (saveChoice(scope, { kind: "image", v: up.v, dim })) return undefined;
  return pending.status.get().text === BG_ERROR_TEXT.not_connected ? "not_connected" : "not_saved"; // the pending's own status line carries the reason too
}

// --- the per-device switch: browser storage under hw.bgoff, written ONLY on a user choice (outside settingsstore.ts / pendingsetting.ts, whose tests pin "no browser storage") ---
export const BG_OFF_KEY = "hw.bgoff";
const readOff = (): boolean => { try { return browserStore().getItem(BG_OFF_KEY) === "1"; } catch { return false; } };
export const bgOff: Signal<boolean> = signal(readOff());
export function setBgOff(off: boolean): void {
  bgOff.set(off);
  try { browserStore().setItem(BG_OFF_KEY, off ? "1" : "0"); } catch { /* blocked or full: the choice still applies for this page */ }
}

export interface BgView { bg?: "preset" | "image"; preset?: BgPresetId; dim?: BgDim; url?: string }
/** What `.main` shows for the session. The route hash is craftable, so the session name is re-validated before any lookup, and every value is re-checked before it can become an attribute or a URL. */
export function bgView(b: Backgrounds, session: string | undefined, off: boolean): BgView {
  if (off) return {};
  const c = effectiveChoice(b, session !== undefined && isSessionName(session) ? session : undefined);
  if (c.kind === "none" || !(BG_DIMS as readonly unknown[]).includes(c.dim)) return {};
  if (c.kind === "preset") return (BG_PRESET_IDS as readonly unknown[]).includes(c.id) ? { bg: "preset", preset: c.id, dim: c.dim } : {};
  const url = bgImageUrl(c.v);
  return url === undefined ? {} : { bg: "image", dim: c.dim, url };
}
