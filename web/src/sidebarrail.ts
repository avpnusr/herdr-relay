// The collapsed rail of the sidebar [lc67 C1-T4b]: one flag, stored like the width (sidebarwidth.ts: browserStore, blocked storage = the default). Only the collapsed state is stored.
export const RAIL_KEY = "hw.sidebar.rail";
type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

export function readRail(store: Reader): boolean {
  try { return store.getItem(RAIL_KEY) === "1"; } catch { return false; }
}
export function commitRail(store: Writer, rail: boolean): void {
  try { if (rail) store.setItem(RAIL_KEY, "1"); else store.removeItem(RAIL_KEY); } catch { /* blocked or full: the choice still applies for this page */ }
}
