// The product mark [lc67 C1-T4b]: a rounded tile with two nodes and an arrow (the mock-up's). Decorative: the name is written next to it. Colours come from the CSS (.side-logo-*), tokens only.
export function Logo() {
  return (
    <svg class="side-logo" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false">
      <rect class="side-logo-bg" width="32" height="32" rx="9" />
      <circle class="side-logo-fg" cx="9.5" cy="16" r="3" />
      <circle class="side-logo-fg" cx="22.5" cy="16" r="3" />
      <path class="side-logo-fg" d="M12.5 16h7M17.5 13l3 3-3 3" />
    </svg>
  );
}
