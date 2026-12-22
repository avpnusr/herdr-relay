// The session switcher of the top bar [lc67 C1-T5]: pure view data, no DOM. The same sessions, order, links and dots as the sidebar's rows.
import type { SessionSummary } from "../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { sessionHref } from "./route.ts";
import { sortSessions } from "./sessions.ts";
import { sessionDot } from "./shellstate.ts";

export interface SwitchItem { name: string; label: string; href: string; current: boolean; dot: string }

/** The sessions the switcher offers: the ones the sidebar makes links of (running or disconnected), in the sidebar's order. */
export function switchItems(sessions: SessionSummary[], order: readonly string[], selected: string | undefined): SwitchItem[] {
  return sortSessions(sessions.filter((s) => s.state === "running" || s.state === "disconnected"), order)
    .map((s) => ({ name: s.name, label: sanitizeLabel(s.name), href: sessionHref(s.name), current: s.name === selected, dot: sessionDot(s) }));
}

/** The chip's text: the selected session's name, "Sessions" while the route has none. */
export const switchLabel = (items: readonly SwitchItem[], selected: string | undefined): string =>
  selected === undefined ? "Sessions" : items.find((i) => i.current)?.label ?? sanitizeLabel(selected);
