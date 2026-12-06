// Touch keyboard row for what phone keyboards lack. Shown on coarse pointers only (CSS); inert unless the pane is under control.
import type { ExtraKey } from "./term.ts";

const KEYS: [ExtraKey, string, string][] = [
  ["esc", "Esc", "Escape"], ["tab", "Tab", "Tab"], ["up", "↑", "Arrow up"], ["down", "↓", "Arrow down"], ["left", "←", "Arrow left"], ["right", "→", "Arrow right"],
];

export function ExtraKeys({ enabled, ctrl, onKey, onCtrl }: { enabled: boolean; ctrl: boolean; onKey(k: ExtraKey): void; onCtrl(): void }) {
  // mousedown/pointerdown must not steal focus from the terminal, or the soft keyboard closes
  const keep = (e: Event) => e.preventDefault();
  return (
    <div class="extra-keys" role="toolbar" aria-label="Extra keys">
      {KEYS.slice(0, 2).map(([k, label, name]) => (
        <button key={k} type="button" aria-label={name} disabled={!enabled} onPointerDown={keep} onMouseDown={keep} onClick={() => onKey(k)}>{label}</button>
      ))}
      <button type="button" aria-pressed={ctrl} aria-label="Control modifier" disabled={!enabled} onPointerDown={keep} onMouseDown={keep} onClick={onCtrl}>Ctrl</button>
      {KEYS.slice(2).map(([k, label, name]) => (
        <button key={k} type="button" aria-label={name} disabled={!enabled} onPointerDown={keep} onMouseDown={keep} onClick={() => onKey(k)}>{label}</button>
      ))}
    </div>
  );
}
