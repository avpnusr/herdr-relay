// A button that asks first: the focus goes to the Yes button, and back when the question closes (its buttons are gone then).
import { useEffect, useRef } from "preact/hooks";

export function useConfirmFocus(asking: boolean) {
  const yes = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLLIElement>(null);
  const back = useRef<"start" | "row" | undefined>(undefined);
  useEffect(() => {
    if (asking) { yes.current?.focus(); return; }
    (back.current === "start" ? start : back.current === "row" ? row : undefined)?.current?.focus();
    back.current = undefined;
  }, [asking]);
  /** `to`: the button that asked, or the row when that button may be disabled. */
  return { yes, start, row, closing: (to: "start" | "row") => { back.current = to; } };
}
