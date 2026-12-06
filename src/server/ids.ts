/**
 * herdr session names: no leading dash, no slash, no "..", starts alphanumeric.
 */
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * herdr ids are Crockford base32 counters (digits + uppercase, skipping I L O U):
 * workspaces ^w[0-9A-Z]+$, panes ^w[0-9A-Z]+:p[0-9A-Z]+$ (M0 verified, e.g. w1:pM).
 */
const PANE_RE = /^w[0-9A-Z]+:p[0-9A-Z]+$/;
const TAB_RE = /^w[0-9A-Z]+:t[0-9A-Z]+$/;

/**
 * Transient units the app may stop (lifecycle spec): exactly herdr-webui-<name>-<8 lowercase hex>.service.
 * Globs and slashes cannot match, so `systemctl stop` can never expand them onto someone else's unit.
 */
const UNIT_RE = /^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$/;

export function isSessionName(s: unknown): s is string {
  return typeof s === "string" && SESSION_RE.test(s) && !s.includes("..");
}

export function isPaneId(s: unknown): s is string {
  return typeof s === "string" && PANE_RE.test(s);
}

export function isTabId(s: unknown): s is string {
  return typeof s === "string" && TAB_RE.test(s);
}

export function isUnitName(s: unknown): s is string {
  return typeof s === "string" && UNIT_RE.test(s);
}

/** Clamp terminal cols/rows into the safe range 2..500 (spec: safety control). */
export function clampSize(n: number): number {
  if (Number.isNaN(n)) return 2;
  return Math.min(500, Math.max(2, Math.round(n)));
}
