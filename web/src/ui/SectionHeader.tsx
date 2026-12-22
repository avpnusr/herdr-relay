// A section title [lc67 C1-T2]: a real heading, an optional count, and a slot on the right (a link, a filter). No accent colour.
import type { ComponentChildren } from "preact";
import { cx } from "./uiview.ts";

export interface SectionHeaderProps {
  title: string;
  count?: number;
  as?: "h2" | "h3";
  class?: string;
  children?: ComponentChildren;
  "data-testid"?: string;
}

export function SectionHeader({ title, count, as: Heading = "h2", class: extra, children, ...rest }: SectionHeaderProps) {
  return (
    <div class={cx("ui-sec", extra)} {...rest}>
      <Heading class="ui-sec-title">{title}</Heading>
      {count !== undefined && <span class="ui-sec-count">{count}</span>}
      {children !== undefined && <div class="ui-sec-slot">{children}</div>}
    </div>
  );
}
