import { useEffect, useState } from "preact/hooks";
import type { Signal } from "./store.ts";

/** Subscribes the component to a signal and returns its current value. */
export function useSignal<T>(s: Signal<T>): T {
  const [, bump] = useState(0);
  useEffect(() => {
    const check = () => bump((n) => n + 1);
    check(); // a change between render and subscribe
    return s.subscribe(check);
  }, [s]);
  return s.get();
}
