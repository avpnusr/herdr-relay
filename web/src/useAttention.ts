// The attention list for the whole app: follows the tree of every running session in the background (a session that is not selected has
// no tree otherwise) and lists blocked and recently done panes by the server's times. Subscriptions are reference counted in the store.
import { useEffect, useMemo, useRef } from "preact/hooks";
import { attentionItems, DONE_WINDOW_MS, type AttentionItem } from "./attention.ts";
import { diffFollow, followable, followTree, sessions, trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";

/** `now` is the Shell's one ticking server time (30 s), so the done panes expire without a tree change. */
export function useAttention(now: number): AttentionItem[] {
  const list = useSignal(sessions);
  const all = useSignal(trees);

  // follow every running session in the background; only changes are (un)subscribed
  const held = useRef(new Map<string, () => void>());
  const want = JSON.stringify(followable(list));
  useEffect(() => {
    const { follow, release } = diffFollow(held.current.keys(), JSON.parse(want) as string[]);
    for (const name of release) { held.current.get(name)?.(); held.current.delete(name); }
    for (const name of follow) held.current.set(name, followTree(name));
  }, [want]);
  useEffect(() => () => { for (const r of held.current.values()) r(); held.current.clear(); }, []);

  return useMemo(() => attentionItems([...all.values()], { doneWindowMs: DONE_WINDOW_MS, now }), [all, now]);
}
