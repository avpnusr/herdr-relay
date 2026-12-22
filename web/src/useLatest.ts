// The newest value in a ref [lc67 FX5]: a long-lived listener (attached once) calls the latest callback instead of re-attaching on every render, which leaves a window with no listener.
import { useRef } from "preact/hooks";

export function useLatest<T>(value: T): { current: T } {
  const r = useRef(value);
  r.current = value;
  return r;
}
