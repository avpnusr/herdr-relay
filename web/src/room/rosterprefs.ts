// The roster's two choices [lc76 design B], per device: Show models (default off) and Grid | Compact | List (default grid). A blocked or full store is not an error.

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;
export type RosterView = "grid" | "compact" | "list";
const MODELS = "hw.roster.models";
const VIEW = "hw.roster.view";

const viewOf = (v: string | null): RosterView => (v === "list" || v === "compact" ? v : "grid");

export function readRosterPrefs(store: Reader): { models: boolean; view: RosterView } {
  try { return { models: store.getItem(MODELS) === "1", view: viewOf(store.getItem(VIEW)) }; } catch { return { models: false, view: "grid" }; }
}
const save = (store: Writer, key: string, value: string): void => { try { store.setItem(key, value); } catch { /* kept for this page only */ } };
export const saveModels = (store: Writer, on: boolean): void => save(store, MODELS, on ? "1" : "0");
export const saveView = (store: Writer, view: RosterView): void => save(store, VIEW, view);
