// The state dot: colour comes from data-st, the meaning from the accessible name (never colour alone).
export function Dot({ state }: { state: string }) {
  return <span class="dot" data-st={state} role="img" aria-label={state} />;
}
