// What the owner does with an ask [lc113-a3]: "Already answered" (`ask.close`, nothing goes to the lead) and the own-words lines of the lead's draft.
// And what the owner already answered [lc67 p5 T6], in memory only: an option tap is sent through the shared composer (`sendQuick` -> `pane.prompt`); the ask is hidden locally ONLY when that send is
// CONFIRMED (status `sent`), until the server drops it. A failed or unconfirmed send never hides it. The sets are keyed `id:since`, one per session [lc116: the inbox answers in any of them].
import { askRef } from "../../../src/shared/askanswer.ts";
import type { AskView } from "../../../src/shared/queueview.ts";
import { composerState, draftOf, sendQuick, setDraft, type ComposerState } from "../composer.ts";
import { paneKey } from "../panes.ts";
import { signal } from "../store.ts";
import { forgetWrite, submitWork, workWrites } from "../work/workclient.ts";
import { answerDraft } from "../work/workmap.ts";
import { askKeyOf } from "./askview.ts";

export const hiddenAsks = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
const NONE: ReadonlySet<string> = new Set();
export const hiddenFor = (h: ReadonlyMap<string, ReadonlySet<string>>, session: string): ReadonlySet<string> => h.get(session) ?? NONE;

export function hideAsk(session: string, ask: AskView): void {
  hiddenAsks.set(new Map(hiddenAsks.get()).set(session, new Set([...hiddenFor(hiddenAsks.get(), session), askKeyOf(ask)])));
}

/** One prefix line per question under what the lead's draft holds; a single question's line ends up last, where the owner types. Nothing is sent. */
export function draftAnswers(session: string, pane: string, asks: readonly AskView[]): void {
  setDraft(session, pane, asks.reduce((text, a) => answerDraft(text, askRef(a), asks.length > 1), draftOf(session, pane).text));
}

export const closeIntent = (session: string, id: string): string => `askclose:${session}:${id}`;
const closing = new Map<string, { session: string; ask: AskView }>();
workWrites.subscribe(() => {
  for (const [intent, c] of closing) {
    if (workWrites.get().get(intent)?.phase !== "ok") continue;
    closing.delete(intent);
    forgetWrite(intent);
    hideAsk(c.session, c.ask); // until the queue answer drops it
  }
});

export function closeAsk(session: string, ask: AskView): void {
  const intent = closeIntent(session, ask.id);
  closing.set(intent, { session, ask });
  submitWork(intent, { t: "ask.close", session, ask: ask.id });
}

export interface PendingAsk { session: string; pane: string; ask: AskView; text: string }

/** What the composer's state means for the tapped option: `hide` (delivered), `keep` (in flight or in doubt: a late delivery may still confirm it), `drop` (failed, reset, or another send took over). */
export function settleAsk(st: ComposerState, p: PendingAsk): "hide" | "keep" | "drop" {
  const mine = st.key === paneKey(p.session, p.pane) && st.source === "chip" && st.chip === p.text;
  if (st.status === "sent") return mine ? "hide" : "drop";
  return mine && (st.status === "sending" || st.status === "unconfirmed") ? "keep" : "drop";
}

let pending: PendingAsk | undefined;
composerState.subscribe(() => {
  if (pending === undefined) return;
  const act = settleAsk(composerState.get(), pending);
  if (act === "hide") hideAsk(pending.session, pending.ask);
  if (act !== "keep") pending = undefined;
});

/** The tap on an option: the SAME send as a quick reply (same gates, byte for byte); only a send that really started is remembered. */
export function tapAsk(session: string, pane: string, ask: AskView, text: string): void {
  const before = composerState.get();
  sendQuick(session, pane, text);
  const st = composerState.get();
  if (st === before) return; // nothing started: an answer already on its way (or in doubt) stays the remembered one [lc116 F2]
  pending = st.status === "sending" ? { session, pane, ask, text } : undefined; // a send that did not start leaves no pending; whether the state in flight is THIS chip is settleAsk's question
}

export const ASK_SETTLE_MS = 600;
/** Against a tap meant for what was there before: call it on every render with the key of what is ON SCREEN (undefined: nothing); the returned function says whether a tap may send.
 * Not for 600 ms after something else took the place. `holdFirst` also holds the first show, and a show after nothing (an ask: the second tap of a double tap that opened the drawer). */
export function tapGuard(now: () => number = () => performance.now(), holdFirst = true): (key: string | undefined) => () => boolean {
  let shown: string | undefined, changed = -Infinity;
  return (key) => {
    if (key === undefined) { if (holdFirst) shown = undefined; }
    else if (key !== shown) { if (holdFirst || shown !== undefined) changed = now(); shown = key; }
    return () => now() - changed >= ASK_SETTLE_MS;
  };
}
