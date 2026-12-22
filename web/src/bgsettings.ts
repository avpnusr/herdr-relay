// The pure model of Settings > Background (terminal backgrounds spec rev 2): which session the panel is about, what the scope currently holds and what a click on a choice
// chip / swatch / dimming chip produces. The component (BackgroundControl.tsx) only applies it; everything decidable lives here so node can test it.
import { type Backgrounds, type BgChoice, type BgDim, type BgPresetId } from "../../src/shared/background.ts";
import type { Route } from "./route.ts";
import type { BgScope } from "./background.ts";

export const BG_PRESET_NAMES: Record<BgPresetId, string> = { 1: "Aurora", 2: "Dusk", 3: "Dots", 4: "Waves" };
// The stored value is the DIMMING (subtle|medium|strong = how much the veil covers the picture); the owner sees the opposite, how strong the PICTURE is, so the labels are inverted: subtle dimming = Strong picture.
export const BG_DIM_LABELS: Record<BgDim, string> = { subtle: "Strong", medium: "Medium", strong: "Faint" };
export const BG_DIM_HELP = "How visible the picture is behind the text. Faint keeps the text easiest to read.";
export type BgKind = "inherit" | "none" | "preset" | "image";
export const BG_KIND_LABELS: Record<BgKind, string> = { inherit: "Use default", none: "None", preset: "Preset", image: "My picture" };
export const BG_NOTE = "High contrast keeps coloured text most readable over a picture.";

/** The session the panel is about: the one in the route (a session view, a tab, the legacy pane route, its ideas), none on the home screen, the timeline or the usage page. */
export function scopeSessionOf(r: Route): string | undefined { return r.name === "home" || r.name === "timeline" || r.name === "usage" ? undefined : r.session; }

/** What the scope holds itself: a session's OWN entry (undefined = it inherits the default; Object.hasOwn, so `constructor` is no entry), or the default. */
export function currentChoice(b: Backgrounds, scope: BgScope): BgChoice | undefined {
  if (scope.kind === "default") return b.default;
  return Object.hasOwn(b.sessions, scope.name) ? b.sessions[scope.name] : undefined;
}

/** A gradient has far less contrast than a photo, so a NEW preset starts at `subtle` (medium and strong leave only a faint tint); a NEW picture starts at `medium`. */
export const defaultDim = (kind: "preset" | "image"): BgDim => (kind === "preset" ? "subtle" : "medium");
/** The dimming of a choice of `kind`: the current one when it already is that kind (the owner tuned it), else the kind's default. */
export const dimFor = (current: BgChoice | undefined, kind: "preset" | "image"): BgDim => (current?.kind === kind ? current.dim : defaultDim(kind));

/**
 * A click on a choice chip. "Use default" is the session scope's `"inherit"`; "My picture" keeps an existing picture and otherwise returns undefined (the caller opens the file
 * picker: a picture needs a file); "Preset" keeps an existing preset, else preset 1.
 */
export function chooseKind(scope: BgScope, kind: BgKind, current: BgChoice | undefined): BgChoice | "inherit" | undefined {
  switch (kind) {
    case "inherit": return scope.kind === "session" ? "inherit" : undefined;
    case "none": return { kind: "none" };
    case "preset": return current?.kind === "preset" ? current : { kind: "preset", id: 1, dim: defaultDim("preset") };
    case "image": return current?.kind === "image" ? current : undefined;
  }
}

/** A click on a swatch: that preset with the dimming rule above. */
export function choosePreset(current: BgChoice | undefined, id: BgPresetId): BgChoice {
  return { kind: "preset", id, dim: dimFor(current, "preset") };
}

export const BG_LIMIT_TEXT = "Too many changes at once. Wait a second and try again.";
/** The pending's status text for the owner: the server's `limit` refusal (2 settings writes per second) gets a plain sentence; every other text is already fixed prose. */
export const bgStatusText = (text: string | undefined): string => (text === "Could not save the background (limit)." ? BG_LIMIT_TEXT : text ?? "");
