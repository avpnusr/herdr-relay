// One-shot animation marker [lc67 E4a]: which keys appeared AFTER the first data and may animate once. Pure; the hook (useFreshKeys.ts) only keeps the state in a ref.
export interface FreshState { seen: ReadonlySet<string> | undefined; fresh: ReadonlySet<string> }

const keysOf = (keys: readonly string[]): Set<string> => new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string" && k !== "") : []);

/** `loaded` false = no data yet: nothing is seen, and the first loaded set is the baseline (never fresh). Later: a new key that `eligible` accepts is fresh, and stays so while it exists; a vanished key is forgotten (it animates again if it returns). Only the previous set is kept: bounded. */
export function nextFresh(prev: FreshState, keys: readonly string[], eligible: (k: string) => boolean, loaded: boolean): FreshState {
  const now = keysOf(keys);
  const seen = prev?.seen;
  if (seen === undefined) return loaded ? { seen: now, fresh: new Set() } : { seen: undefined, fresh: new Set() };
  const fresh = new Set<string>();
  for (const k of now) {
    if (seen.has(k)) { if (prev.fresh.has(k)) fresh.add(k); continue; }
    try { if (eligible(k)) fresh.add(k); } catch { /* a throwing check is "not fresh" */ }
  }
  return { seen: now, fresh };
}
