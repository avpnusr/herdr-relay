// The house modal for the small forms of the work screens [lc98-f2a]: inert background, focus in and back to the opener, Escape.
import "./work.css";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { lockBehind } from "../room/useModalLock.ts";

export function WorkDialog({ title, testid, onEscape, children, footer }: { title: string; testid: string; onEscape(): void; children: ComponentChildren; footer: ComponentChildren }) {
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const release = lockBehind(root.current!);
    // on a touch screen the keyboard would cover the form
    root.current!.querySelector<HTMLElement>(matchMedia("(pointer: coarse)").matches ? '[role="dialog"]' : "input, textarea")?.focus();
    return () => {
      release();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => { // a removed or disabled control drops the focus to the body, where Escape no longer reaches the dialog
    const box = root.current!;
    if (!box.contains(document.activeElement)) box.querySelector<HTMLElement>('[role="dialog"]')?.focus();
  });
  return (
    <div class="backdrop" ref={root} onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onEscape(); } }}>
      <div class="dialog w-dlg" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid={testid}>
        <header class="w-dlg-head"><h2>{title}</h2></header>
        <div class="w-dlg-body">{children}</div>
        <footer class="w-dlg-foot">{footer}</footer>
      </div>
    </div>
  );
}
