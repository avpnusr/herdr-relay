// Renders nothing: keeps the tab title "(N) title" while the owner has N open asks [lc67 p5 T7]. A component of its own so a queue poll re-renders this and not the Shell.
import { useEffect, useRef } from "preact/hooks";
import { askTitle } from "./asktitle.ts";
import { useAskCount } from "./useAskCount.ts";

export function AskTitle({ session }: { session: string | undefined }) {
  const n = useAskCount(session);
  const t = useRef(askTitle(typeof document === "undefined" ? undefined : document)); // the original title is read at the first set, once
  useEffect(() => t.current.set(n), [n]);
  useEffect(() => () => t.current.restore(), []); // unmount (logout): the original title is back
  return null;
}
