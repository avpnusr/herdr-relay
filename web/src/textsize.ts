// Per-device text size (text size spec): the interface scale (Default / Large / Extra large) and the terminal font of the single and zoom views (Auto / 12..18 px).
// Client only: nothing goes to the server. Stored in localStorage under hw.uitext / hw.termtext, written ONLY on a user choice and never at startup; a blocked storage keeps the
// choice in memory for this page. This is its own module because settingsstore.ts must stay free of browser storage (its test pins that).
import { browserStore } from "./sidebarwidth.ts";
import { signal, type Signal } from "./store.ts";

export const UI_TEXT_IDS = ["default", "large", "xlarge"] as const;
export type UiTextId = (typeof UI_TEXT_IDS)[number];
export const TERM_TEXT_IDS = ["auto", "12", "14", "16", "18"] as const;
export type TermTextId = (typeof TERM_TEXT_IDS)[number];
export const UI_TEXT_KEY = "hw.uitext";
export const TERM_TEXT_KEY = "hw.termtext";

/** The root font scale; never below 1, so the 44 px touch targets cannot shrink. */
export const uiScale = (id: UiTextId): number => (id === "large" ? 1.15 : id === "xlarge" ? 1.3 : 1);
/** The fixed terminal font in px, or undefined for Auto (today's rules). */
export const termFont = (id: TermTextId): number | undefined => (id === "auto" ? undefined : Number(id));

// `includes` on a tuple of strings: "__proto__", numbers, "16 " and anything else outside the enum is the default
export const parseUiText = (raw: string | null | undefined): UiTextId => ((UI_TEXT_IDS as readonly unknown[]).includes(raw) ? (raw as UiTextId) : "default");
export const parseTermText = (raw: string | null | undefined): TermTextId => ((TERM_TEXT_IDS as readonly unknown[]).includes(raw) ? (raw as TermTextId) : "auto");

const read = (key: string): string | null => { try { return browserStore().getItem(key); } catch { return null; } };
const write = (key: string, value: string): void => { try { browserStore().setItem(key, value); } catch { /* blocked or full: the choice still applies for this page */ } };

export const uiText: Signal<UiTextId> = signal(parseUiText(read(UI_TEXT_KEY))); // read at load, never written here
export const termText: Signal<TermTextId> = signal(parseTermText(read(TERM_TEXT_KEY)));

const setAttribute = (id: UiTextId): void => { if (typeof document !== "undefined") document.documentElement.dataset.uiText = id; }; // `data-ui-text`

/** Startup: puts the stored interface size on <html> before the first render. Writes nothing. */
export function applyStoredUiText(): void { setAttribute(uiText.get()); }

export function setUiText(id: UiTextId): void {
  if (!(UI_TEXT_IDS as readonly unknown[]).includes(id)) return;
  setAttribute(id);
  uiText.set(id);
  write(UI_TEXT_KEY, id);
}

export function setTermText(id: TermTextId): void {
  if (!(TERM_TEXT_IDS as readonly unknown[]).includes(id)) return;
  termText.set(id);
  write(TERM_TEXT_KEY, id);
}
