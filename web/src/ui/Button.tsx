// The shared button [lc67 C1-T2]: a <button> (type="button" unless told otherwise) or, with href, an <a> that looks the same. `disabled` is for the button form only.
import type { ComponentChildren } from "preact";
import { buttonClass, type Size, type Variant } from "./uiview.ts";

export interface ButtonProps {
  variant?: Variant;
  size?: Size;
  href?: string;
  type?: "button" | "submit";
  disabled?: boolean;
  class?: string;
  title?: string;
  onClick?: (e: MouseEvent) => void;
  children?: ComponentChildren;
  "data-testid"?: string;
  "aria-label"?: string;
}

export function Button({ variant, size, href, type = "button", disabled, class: extra, children, ...rest }: ButtonProps) {
  const cls = buttonClass(variant, size, extra);
  if (href !== undefined) return <a class={cls} href={href} {...rest}>{children}</a>;
  return <button class={cls} type={type} disabled={disabled} {...rest}>{children}</button>;
}
