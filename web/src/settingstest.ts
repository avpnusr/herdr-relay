// Test helper (not a .test.ts: the runner ignores it): a `settings` push from the server. Every key defaults to DEFAULT_SETTINGS, so a test names only what it is about
// and a new settings key never makes a hand-written literal stale. Hostile shapes (palette: "pink", sessionOrder: "x") stay as overrides.
import { DEFAULT_SETTINGS } from "../../src/shared/settings.ts";
import { applyServerMsg } from "./store.ts";

export function pushSettings(over: Record<string, unknown> = {}): void {
  applyServerMsg({ t: "settings", settings: { ...DEFAULT_SETTINGS, ...over } as never });
}
