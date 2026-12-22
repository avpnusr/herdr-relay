// A surface [lc67 C1-T2]: neutral by default, or tinted by a status tone. `as` picks the element (a list of cards wants li, a landmark wants section).
import type { ComponentChildren } from "preact";
import { cardClass, type Tone } from "./uiview.ts";

export interface CardProps {
  tone?: Tone;
  as?: "div" | "section" | "article" | "li";
  class?: string;
  children?: ComponentChildren;
  "data-testid"?: string;
  "aria-label"?: string;
}

export function Card({ tone, as: Tag = "div", class: extra, children, ...rest }: CardProps) {
  return <Tag class={cardClass(tone, extra)} {...rest}>{children}</Tag>;
}
