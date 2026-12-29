// What the bottom bar shows on a phone [lc67 T6]: Home, Team, Chat and Ideas (links); the last item, More, is the drawer button of PhoneNav and carries the queue's count. Pure.
import { ideasHref, roomHref, roomMessagesHref } from "../route.ts";
import type { Selection } from "../shellstate.ts";

export interface PhoneNavItem { id: "home" | "team" | "chat" | "ideas"; label: string; href: string; current?: true }

/** `current` is the item of the page on screen (none on the queue, the timeline or the terminals: the queue is reached from More). */
export function phoneNavItems(session: string | undefined, current: PhoneNavItem["id"] | undefined): PhoneNavItem[] {
  const on = (id: PhoneNavItem["id"]) => (current === id ? { current: true as const } : {});
  const home: PhoneNavItem = { id: "home", label: "Home", href: "#/", ...on("home") };
  if (session === undefined || current === "home") return [home]; // Home is global: no arbitrary session's places beside it [lc130]
  return [
    home,
    { id: "team", label: "Team", href: roomHref(session), ...on("team") },
    { id: "chat", label: "Chat", href: roomMessagesHref(session), ...on("chat") },
    { id: "ideas", label: "Ideas", href: ideasHref(session), ...on("ideas") },
  ];
}

/** The bar item the selection is on: the messages view is Chat, the rest of the room Team; the queue has no item. */
export const phoneCurrentOf = (sel: Selection): PhoneNavItem["id"] | undefined =>
  sel.home ? "home" : sel.ideas ? "ideas" : sel.roomQueue ? undefined : sel.roomMessages ? "chat" : sel.room ? "team" : undefined;

/** What needs the owner (open asks + blocked agents), shown on Team only above zero [lc67 p5 T7, lc85]. */
export const teamBadge = (needs: number): number | undefined => (needs > 0 ? needs : undefined);
export const teamLabel = (n: number): string => `Team, ${n} waiting for you`;

/** The queue's open count shown on More, only above zero. */
export const moreBadge = (queueOpen: number | undefined): number | undefined => (queueOpen !== undefined && queueOpen > 0 ? queueOpen : undefined);
