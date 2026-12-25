// Reads held while the component is on screen [lc98-f1w].
import { useEffect, useRef } from "preact/hooks";
import { useSignal } from "../useSignal.ts";
import { holdRead, readKey, readOf, workReads, type ReadAsk, type ReadState } from "./workclient.ts";

/** `undefined`: nothing to read now (stays "loading"). */
export function useRead<K extends ReadAsk["t"]>(ask: (ReadAsk & { t: K }) | undefined): ReadState<K> {
  const reads = useSignal(workReads);
  useEffect(() => (ask === undefined ? undefined : holdRead(ask)), [ask === undefined ? "" : readKey(ask)]);
  return ask === undefined ? { phase: "loading" } : readOf<K>(reads, ask);
}

/** A list of reads that grows and shrinks (the library's pages): one that stays in the list stays held, so its data does not blink [lc98-f3]. */
export function useHeld(asks: readonly ReadAsk[]): void {
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const wanted = new Map(asks.map((a) => [readKey(a), a]));
    for (const [key, ask] of wanted) if (!held.current.has(key)) held.current.set(key, holdRead(ask)); // first: a release of the last read would drop the subscription
    for (const [key, release] of held.current) if (!wanted.has(key)) { release(); held.current.delete(key); }
  }, [asks.map(readKey).join("\n")]);
  useEffect(() => () => { for (const release of held.current.values()) release(); held.current.clear(); }, []);
}
