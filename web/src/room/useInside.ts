// Is the pointer or the focus inside an element [lc67 E5]: the live panel holds its rows still while the user points at or tabs through it. Leaving re-renders, so a held change lands then.
// `active` = the element is rendered: the listeners follow it (an element that appears later is bound then; one that goes away releases the hold) [FX4 S1]. The events are inside.ts.
import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { bindInside } from "./inside.ts";

export function useInside<T extends HTMLElement>(active: boolean): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inside, setInside] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!active || el === null) return;
    return bindInside(el, setInside);
  }, [active]);
  return [ref, active && inside];
}
