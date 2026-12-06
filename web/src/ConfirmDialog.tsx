// Generic type-the-name confirmation (stop, delete): a mis-tap on a phone must not stop or delete a session.
import { useEffect, useRef, useState } from "preact/hooks";
import { canConfirm } from "./sessions.ts";

export interface ConfirmDialogProps {
  title: string;
  body: string;
  confirmLabel: string;
  /** The exact text the user must type (the session name); also shown by the caller in `body`. */
  name: string;
  danger?: boolean;
  notice?: string;
  onConfirm(typed: string): void;
  onCancel(): void;
}

export function ConfirmDialog({ title, body, confirmLabel, name, danger, notice, onConfirm, onCancel }: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const ok = canConfirm(name, typed);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => opener?.focus?.(); // focus goes back to the button that opened the dialog
  }, []);

  const submit = (ev: Event) => {
    ev.preventDefault();
    if (ok) onConfirm(typed);
  };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") onCancel(); };

  return (
    <div class="backdrop" onKeyDown={onKey}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-desc">
        <h2 id="confirm-title">{title}</h2>
        <p id="confirm-desc">{body}</p>
        <form onSubmit={submit}>
          <label for="confirm-typed">Session name</label>
          <input
            id="confirm-typed" ref={input} value={typed} autocomplete="off" autocapitalize="off" spellcheck={false}
            onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
          />
          {notice && <p class="error" role="alert">{notice}</p>}
          <div class="dialog-actions">
            <button type="button" onClick={onCancel}>Cancel</button>
            <button type="submit" class={danger ? "danger" : undefined} disabled={!ok}>{confirmLabel}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
