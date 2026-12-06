// The attention list for the whole app: follows the tree of every running session in the background (the recently-done ordering is
// empty after every session switch otherwise) and remembers when panes turned done. Subscriptions are reference counted in the store.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { attentionItems, DONE_WINDOW_MS, updateDoneSince, type AttentionItem } from "./attention.ts";
import { paneKey } from "./panes.ts";
import { diffFollow, followable, followTree, sessions, trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";

export function useAttention(): AttentionItem[] {
  const list = useSignal(sessions);
  const all = useSignal(trees);
  const [now, setNow] = useState(Date.now());
  const memory = useRef({ doneSince: new Map<string, number>(), seen: new Set<string>() });

  // follow every running session in the background (the recently-done ordering needs all trees); only changes are (un)subscribed
  const held = useRef(new Map<string, () => void>());
  const want = JSON.stringify(followable(list));
  useEffect(() => {
    const { follow, release } = diffFollow(held.current.keys(), JSON.parse(want) as string[]);
    for (const name of release) { held.current.get(name)?.(); held.current.delete(name); }
    for (const name of follow) held.current.set(name, followTree(name));
  }, [want]);
  useEffect(() => () => { for (const r of held.current.values()) r(); held.current.clear(); }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000); // lets done panes expire without a tree change
    return () => clearInterval(id);
  }, []);

  const doneSince = useMemo(() => {
    const ts = [...all.values()];
    const next = updateDoneSince(ts, memory.current.doneSince, memory.current.seen, Date.now());
    memory.current.doneSince = next;
    memory.current.seen = new Set(ts.flatMap((t) => Object.values(t.panes).filter((p) => p.status !== "done").map((p) => paneKey(t.name, p.paneId))));
    return next;
  }, [all]);

  return useMemo(() => attentionItems([...all.values()], { doneWindowMs: DONE_WINDOW_MS, now, doneSince }), [all, now, doneSince]);
}
