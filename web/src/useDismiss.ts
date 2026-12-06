import { useEffect } from "preact/hooks";
import type { RefObject } from "preact";
import { shouldDismiss } from "./dismiss.ts";

/** While `open`: Escape or a press outside `ref` calls `onClose`. */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const on = (e: Event) => {
      const inside = e.target instanceof Node && ref.current?.contains(e.target) === true;
      if (shouldDismiss(e.type === "keydown" ? { type: "keydown", key: (e as KeyboardEvent).key, inside } : { type: "pointerdown", inside })) onClose();
    };
    document.addEventListener("keydown", on);
    document.addEventListener("pointerdown", on);
    return () => { document.removeEventListener("keydown", on); document.removeEventListener("pointerdown", on); };
  }, [open, ref, onClose]);
}
