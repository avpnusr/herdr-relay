// The ONE place the command menu's input is gathered [lc67 C2-T3]: the same helpers the sidebar and the room use (`navInputOf`, `cardsFor`), nothing recomputed.
import type { SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import type { Idea } from "../../src/shared/ideas.ts";
import type { CommandInput } from "./commanditems.ts";
import { readMarks } from "./room/bookmarks.ts";
import { cardsFor } from "./room/roomcards.ts";
import type { Selection } from "./shellstate.ts";
import { navInputOf } from "./sidebarview.ts";

export interface CommandSources {
  sessions: readonly SessionSummary[];
  order: readonly string[];
  sel: Selection;
  ideasCount?: string;
  queue: Parameters<typeof navInputOf>[0]["queue"];
  /** the tree of the selected session */
  tree: SessionTree | undefined;
  /** the ideas of the selected session (only that one is followed) */
  ideas: readonly Idea[];
  now: number;
}

export function commandInputOf(o: CommandSources): CommandInput {
  const session = o.sel.session;
  const live = session !== undefined && o.tree !== undefined && o.tree.instance !== "" && o.tree.name === session; // the sidebar's "My team" rule
  return {
    sessions: o.sessions, order: o.order, nav: navInputOf(o),
    cards: live ? cardsFor(o.tree, o.queue, session, o.now) : [],
    ideas: session === undefined ? [] : o.ideas, now: o.now,
    ...(session === undefined ? {} : { marks: readMarks(session) }),
    ...(o.queue?.session === session && o.queue?.a.state === "ok" && o.queue.a.assignments !== undefined ? { assignments: o.queue.a.assignments } : {}),
  };
}
