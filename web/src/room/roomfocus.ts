// The push tap in the Team Room [lc62 C4]: the Shell turns a valid `?reply=<pane>` marker into this memory-only one-shot (ids only, never rendered, never on the wire); RoomPage consumes it for its own session within the same 20 s the reply marker lives.
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { isAgentPane } from "../panes.ts";
import { signal, type Signal } from "../store.ts";
import type { HeroItem } from "./roomview.ts";

export const ROOM_FOCUS_EXPIRY_MS = 20_000;

/** `compose`: the pane is not blocked, so the owner may reply (a blocked pane is only looked at). */
export interface RoomFocus { session: string; pane: string; at: number; compose: boolean }
export const roomFocus: Signal<RoomFocus | undefined> = signal<RoomFocus | undefined>(undefined);

export type RoomTarget = { kind: "hero"; index: number; compose: boolean } | { kind: "drawer"; paneId: string } | { kind: "drop" } | { kind: "wait" };

/** Where a push tap lands: a shown finished hero item gets its composer focused; every other agent pane (blocked, or a worker) opens its drawer. Nothing before the tree is there (`wait`), nothing late. */
export function roomTarget(f: RoomFocus, items: readonly HeroItem[], tree: SessionTree | undefined, now: number): RoomTarget {
  if (now - f.at > ROOM_FOCUS_EXPIRY_MS) return { kind: "drop" }; // exactly 20 s is still alive
  if (tree === undefined || tree.instance === "") return { kind: "wait" };
  if (tree.name !== f.session || !Object.hasOwn(tree.panes, f.pane) || !isAgentPane(tree.panes[f.pane])) return { kind: "drop" }; // an own property: `__proto__` is a miss; a shell has no reply
  const index = items.findIndex((i) => i.paneId === f.pane && i.kind !== "blocked");
  return index >= 0 && f.compose ? { kind: "hero", index, compose: true } : { kind: "drawer", paneId: f.pane };
}
