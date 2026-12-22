// A provider's logo [lc67 C1-T3]: decorative, the provider NAME always stays as text next to it. Inline svg (no fetch, no image), currentColor; a neutral letter badge when there is no mark.
import { MARK_PATHS, providerKey, providerLetter } from "./providermark.ts";

export function ProviderMark({ provider, title }: { provider: string; title?: string }) {
  const key = providerKey(provider);
  if (key === "letter") return <span class="ui-mark ui-mark-letter" aria-hidden="true" title={title}>{providerLetter(provider)}</span>;
  return (
    <svg class="ui-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      {title !== undefined && <title>{title}</title>}
      <path d={MARK_PATHS[key]} />
    </svg>
  );
}
