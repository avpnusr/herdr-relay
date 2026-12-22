// The frame above the terminals' tab strip [lc67 C2-T4]: pure view data. The way back to the Team Room, and the spaces of the session as links to their first tab.
import { roomHref, tabHref } from "./route.ts";
import type { SpaceRow } from "./shellstate.ts";
import type { RoomReturn } from "./room/roomreturn.ts";

export interface FrameSpace { workspaceId: string; label: string; href: string; selected: boolean; tabCount: number }
export interface FrameView { backHref: string; spaces: FrameSpace[] }

export function frameView(session: string, rows: readonly SpaceRow[]): FrameView {
  const spaces: FrameSpace[] = [];
  for (const r of rows) if (r.firstTab !== undefined) spaces.push({ workspaceId: r.workspaceId, label: r.label, href: tabHref(session, r.firstTab), selected: r.selected, tabCount: r.tabCount });
  return { backHref: roomHref(session), spaces };
}

/** The pane whose drawer was open on this session's room when the user left it (only the same session's). */
export const reopenPane = (session: string, ret: RoomReturn | undefined): string | undefined => (ret !== undefined && ret.session === session ? ret.pane : undefined);

/** A plain left click: a ctrl/meta/shift/alt or middle click opens the link elsewhere, so it must not queue a drawer here. */
export const plainLeftClick = (e: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
