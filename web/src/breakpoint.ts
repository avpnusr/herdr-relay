// The phone breakpoint: at this width and below the sidebar is a drawer [lc63 T1a-1]. chrome.css and the other `@media (max-width: 719px)` blocks repeat the number (CSS cannot import it; sessionlist.test.ts pins both).
export const PHONE_MAX = 719;
export const PHONE_QUERY = `(max-width: ${PHONE_MAX}px)`;
