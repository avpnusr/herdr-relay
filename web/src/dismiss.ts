// When a menu or drawer closes by itself: Escape, or a press outside it. Pure, so it is tested without a DOM.
export function shouldDismiss(e: { type: "keydown" | "pointerdown"; key?: string; inside: boolean }): boolean {
  return e.type === "keydown" ? e.key === "Escape" : !e.inside;
}
