// What the Team Room takes from the work records [lc98-f8, R113 R114 R224]: the results that wait for the owner (items of the one attention banner) and a line per active mission. Pure.
import type { WorkServerMsg } from "../../../src/shared/workproto.ts";
import type { AvatarId } from "../../../src/shared/members.ts";
import { deliverablesHref, missionsHref } from "../route.ts";
import { progressText } from "../work/missionlogic.ts";
import { reviewHref, waitingPart } from "../work/workmap.ts";
import { faceOf } from "./personas.ts";
import type { Card, HeroItem } from "./roomview.ts";

type Missions = Extract<WorkServerMsg, { t: "work.missions" }>;
export const ROOM_MISSIONS = 3;

export function reviewItems(session: string, data: Missions | undefined): HeroItem[] {
  return (data?.assignments ?? []).flatMap((a): HeroItem[] => {
    const href = reviewHref(session, a);
    if (href === undefined) return [];
    const part = waitingPart(a.parts) ?? a.parts[0]!;
    return [{ session, paneId: "", kind: "review", review: { id: a.id, title: a.title, href, member: { name: part.member.name, avatar: part.member.avatar }, ...(part.state === "changes_requested" ? { changes: true as const } : {}) } }];
  });
}

/** Where to go after a decision [lc114-b1]: the next result that waits, without the parts of `chain`; "none" only from a complete answer. */
export function nextResult(session: string, data: Missions | undefined, chain: ReadonlySet<string>, query?: string): { href: string; waiting: number } | "none" | undefined {
  if (data === undefined || data.more === true || data.notice !== undefined) return undefined;
  const hrefs = data.assignments.flatMap((a) => {
    if (!chain.has(a.id) && !a.parts.some((p) => chain.has(p.id))) return reviewHref(session, a) ?? [];
    const part = waitingPart(a.parts.filter((p) => !chain.has(p.id))); // another teammate's part of the same work
    return part === undefined ? [] : [deliverablesHref(session, part.id)];
  });
  return hrefs.length === 0 ? "none" : { href: query ? `${hrefs[0]}?${query}` : hrefs[0]!, waiting: hrefs.length };
}

/** Results that wait cannot be counted before the records were read; a server without them has none [lc98-f10 r12-6]. */
export const resultsKnown = (read: { data?: unknown; error?: string }): boolean => read.data !== undefined || read.error === "unavailable";

/** After what an agent asks or waits for, before the finished ones: a result is a request of the owner. */
export function withReviews(hero: readonly HeroItem[], reviews: readonly HeroItem[]): HeroItem[] {
  const done = hero.findIndex((i) => i.kind === "done");
  const at = done < 0 ? hero.length : done;
  return [...hero.slice(0, at), ...reviews, ...hero.slice(at)];
}

/** The banner's card for a result: the member's own, else a still face from the record. */
export function cardOfMember(cards: readonly Card[], session: string, m: { name: string; avatar: string }): Card {
  return cards.find((c) => c.label === m.name)
    ?? { paneId: "", session, persona: faceOf("", m.name, m.avatar as AvatarId), role: "", label: m.name, state: "idle", cs: { variant: "idle", line: "available", bucket: "idle" } };
}

export interface MissionLine { id: string; href: string; title: string; progress: string; attention: boolean }

export function activeMissions(session: string, data: Missions | undefined): MissionLine[] {
  return (data?.missions ?? []).filter((m) => m.status === "active" || m.status === "needs_attention")
    .sort((a, b) => Number(b.status === "needs_attention") - Number(a.status === "needs_attention"))
    .slice(0, ROOM_MISSIONS)
    .map((m) => ({ id: m.id, href: missionsHref(session, m.id), title: m.title, progress: progressText(m.progress), attention: m.status === "needs_attention" }));
}
