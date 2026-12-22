// An inline stroke icon [lc62 A5d]: decorative (aria-hidden), the text next to it names the control.
import { ICON_PATHS, type IconName } from "./icons.ts";

export function Icon({ name }: { name: IconName }) {
  return (
    <svg class="r-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
