// The delivery toast of the Team Room [lc62 C3b]. It lives in the page, not in the composer: a send usually ends the hero item (the pane is no longer done) and the composer unmounts with it,
// and mounting a composer resets a finished `sent` state. One timer; it is cleared when a newer toast replaces it and on unmount.
import { useEffect, useRef, useState } from "preact/hooks";
import { composerState } from "../composer.ts";
import { appliedToast, modelApplied } from "../modelswitch.ts";
import { useSignal } from "../useSignal.ts";
import { sentLine, type PaneAsk } from "./askview.ts";
import { toastText, type Card } from "./roomview.ts";

export const TOAST_MS = 4000;

export function RoomToast({ session, cards, asks, openPane }: { session: string; cards: Card[]; asks: readonly PaneAsk[]; openPane?: string }) {
  const state = useSignal(composerState);
  const first = useRef(state); // a `sent` that was already there when the page opened is old news
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const asksRef = useRef(asks);
  asksRef.current = asks;
  const [text, setText] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (state === first.current || state.status !== "sent" || state.key === undefined || !state.key.startsWith(`${session}/`)) return;
    const pane = state.key.slice(session.length + 1);
    const card = cardsRef.current.find((c) => c.paneId === pane);
    setText(sentLine(asksRef.current.filter((a) => a.paneId === pane).length, state.named, toastText(card?.label ?? "agent")));
    const t = setTimeout(() => setText(undefined), TOAST_MS);
    return () => clearTimeout(t);
  }, [state]);
  const applied = useSignal(modelApplied); // [lc90-t9] a model change the agent confirmed, possibly after its drawer was closed
  const firstApplied = useRef(applied);
  useEffect(() => {
    if (applied === undefined || applied === firstApplied.current || applied.session !== session) return;
    const said = appliedToast(applied, cardsRef.current.find((c) => c.paneId === applied.pane)?.label ?? "The agent", openPane);
    if (said === undefined) return;
    setText(said);
    const t = setTimeout(() => setText(undefined), TOAST_MS);
    return () => clearTimeout(t);
  }, [applied]);
  useEffect(() => setText(undefined), [session]);
  return text === undefined ? null : <div class="r-toast" role="status" data-testid="room-toast">{text}</div>;
}
