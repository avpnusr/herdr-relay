// The one-shot animation hook [lc67 E4a]: the keys that appeared after the first data (see freshkeys.ts). `loaded` says the data has arrived; by default "there are keys".
import { useEffect, useRef } from "preact/hooks";
import { nextFresh, type FreshState } from "./freshkeys.ts";

export function useFreshKeys(keys: readonly string[], eligible: (k: string) => boolean, loaded: boolean = keys.length > 0): ReadonlySet<string> {
  const state = useRef<FreshState>({ seen: undefined, fresh: new Set() });
  const next = nextFresh(state.current, keys, eligible, loaded);
  useEffect(() => { state.current = next; }); // after the render: a re-render before the commit repeats the same answer
  return next.fresh;
}
