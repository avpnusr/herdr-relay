// An icon-only button [lc67 C1-T2]: `label` is required (it is the accessible name and the tooltip); the icon itself is decorative.
import { Icon } from "../room/Icon.tsx";
import type { IconName } from "../room/icons.ts";
import { cx } from "./uiview.ts";

export interface IconButtonProps {
  label: string;
  icon: IconName;
  disabled?: boolean;
  class?: string;
  onClick?: (e: MouseEvent) => void;
  "data-testid"?: string;
}

export function IconButton({ label, icon, disabled, class: extra, ...rest }: IconButtonProps) {
  return (
    <button class={cx("ui-ibtn", extra)} type="button" aria-label={label} title={label} disabled={disabled} {...rest}>
      <Icon name={icon} />
    </button>
  );
}
