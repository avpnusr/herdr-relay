// Session icons (session icon spec, lc126): session name -> picture id, the value of the
// `sessionIcons` settings key. Same rules as validBackgrounds: the 64-entry cap is checked
// before any entry is read, every key must be a session name, every id must match BG_V_RE,
// and the result is a frozen NULL-prototype map so `constructor`/`toString` entries never
// shadow anything. Browser-safe: imports only isSessionName and BG_V_RE.
import { isSessionName } from "../server/ids.ts";
import { BG_V_RE } from "./background.ts";

export const SESSION_ICONS_MAX = 64;
export type SessionIcons = Readonly<Record<string, string>>; // session name -> picture id (BG_V_RE)

/** A PLAIN frozen empty map (not null-prototype) so JSON round trips deepEqual it. */
export const DEFAULT_SESSION_ICONS: SessionIcons = Object.freeze({});

/** Validate the whole `sessionIcons` value: cap first, then names and ids; frozen null-prototype copy. */
export function validSessionIcons(v: unknown): SessionIcons | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const names = Object.keys(v); // the cap first: no entry value is read before this passes
  if (names.length > SESSION_ICONS_MAX) return undefined;
  const out: Record<string, string> = Object.create(null);
  for (const name of names) {
    if (!isSessionName(name)) return undefined;
    const id = (v as Record<string, unknown>)[name];
    if (typeof id !== "string" || !BG_V_RE.test(id)) return undefined;
    out[name] = id;
  }
  return Object.freeze(out);
}
