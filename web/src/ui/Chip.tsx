// A quiet pill [lc67 C1-T2]: not a control. The words are the children (state is never colour alone); the optional icon is decorative.
import type { ComponentChildren } from "preact";
import { Icon } from "../room/Icon.tsx";
import type { IconName } from "../room/icons.ts";
import { chipClass, type Tone } from "./uiview.ts";

export interface ChipProps {
  tone?: Tone;
  icon?: IconName;
  class?: string;
  title?: string;
  children?: ComponentChildren;
  "data-testid"?: string;
}

export function Chip({ tone, icon, class: extra, children, ...rest }: ChipProps) {
  return (
    <span class={chipClass(tone, extra)} {...rest}>
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </span>
  );
}
