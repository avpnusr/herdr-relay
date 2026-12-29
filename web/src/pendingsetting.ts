// A server setting the owner changes from this page (session order today; quick replies, snooze and usage alerts next): send it, show it at once, wait for the server's
// `settings` push that confirms it, and put the confirmed value back when it fails. One helper so every such setting has the same honest statuses ("Saved" means the server
// confirmed), its OWN status line (never the palette's) and the same safety net. Memory only: no browser storage. Lifted from sessionorder.ts, whose tests are the acceptance test.
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { send, signal, type Signal } from "./store.ts";

export type PendingStatus = { kind: "idle" | "saving" | "saved" | "error"; text?: string };

export interface PendingOpts<T> {
  /** the registry key: the `settings:<key>` ref of an error and the PUT_TABLE key of a push */
  key: string;
  /** the noun of the error line: `the order` -> `Could not save the order (<code>).` */
  noun: string;
  encode(v: T): ClientMsg;
  equal(a: T, b: T): boolean;
  initial: T;
  safetyMs?: number;
  /** called at the end of `onReset` (the owner's draft or edit state goes away with a logout) */
  onReset?(lost: boolean): void;
}

export interface Pending<T> {
  readonly status: Signal<PendingStatus>;
  /** what is shown: the confirmed value, or the pending one until the server answers */
  readonly value: Signal<T>;
  confirmed(): T;
  pendingValue(): T | undefined;
  /** while on, incoming pushes update `confirmed` only and never `value` (an edit mode on a local draft) */
  holdIncoming(on: boolean): void;
  /** send `v` now; false when the socket is down (status `Not connected.`, nothing pending, the confirmed value shown again) */
  save(v: T): boolean;
  /** a debounce: `produce` runs at fire time, `undefined` sends nothing; the producer is kept, so `flush()` can run it again */
  schedule(produce: () => T | undefined, ms: number): void;
  /** runs the last scheduled producer now (and cancels a waiting timer) */
  flush(): void;
  cancelScheduled(): void;
  /** a `settings` push; `undefined` = the push carried no valid value for this key */
  onPush(v: T | undefined): void;
  /** true when the error belongs to a pending send of this setting */
  onError(code: ErrorCode): boolean;
  onReset(lost: boolean): void;
}

/** Every created helper, by key (the settings:<key> router and the push feeder look it up here). It is filled by import side effects: a pending that is only imported by a lazily loaded chunk would miss the first `settings` push, so every module that creates one is imported eagerly (Shell -> SettingsPanel / StatusBar / ReplyDialog). */
export const pendings = new Map<string, Pending<never>>();

/** [lc130-u3f] Longer than the server's refusal window (2 settings writes a second per login, shared by all keys). */
const RETRY_MS = 1100;

export function createPending<T>(o: PendingOpts<T>): Pending<T> {
  const safetyMs = o.safetyMs ?? 5000;
  const status = signal<PendingStatus>({ kind: "idle" });
  const value = signal<T>(o.initial);
  let confirmed = o.initial;
  let pending: { v: T } | undefined;
  let hold = false;
  let safety: ReturnType<typeof setTimeout> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let producer: (() => T | undefined) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retried = false;
  const stopSafety = (): void => { clearTimeout(safety); clearTimeout(retry); safety = retry = undefined; };
  const cancelScheduled = (): void => { clearTimeout(debounce); debounce = undefined; };
  const revert = (): void => { if (!hold) value.set(confirmed); };
  const giveUp = (text: string): void => { pending = undefined; stopSafety(); revert(); status.set({ kind: "error", text }); };

  function transmit(v: T): boolean {
    if (!send(o.encode(v))) { pending = undefined; revert(); status.set({ kind: "error", text: "Not connected." }); return false; }
    pending = { v };
    safety = setTimeout(() => { safety = undefined; if (pending !== undefined) giveUp("Not confirmed"); }, safetyMs);
    return true;
  }

  function save(v: T): boolean {
    stopSafety();
    cancelScheduled();
    retried = false;
    status.set({ kind: "saving" }); // BEFORE the send: whatever observes the message already sees the state
    if (!hold) value.set(v);
    return transmit(v);
  }

  const run = (): void => { const v = producer?.(); if (v !== undefined) save(v); };

  const p: Pending<T> = {
    status, value,
    confirmed: () => confirmed,
    pendingValue: () => pending?.v,
    holdIncoming(on) { hold = on; },
    save,
    schedule(produce, ms) { producer = produce; cancelScheduled(); debounce = setTimeout(() => { debounce = undefined; run(); }, ms); },
    flush() { cancelScheduled(); run(); },
    cancelScheduled,
    onPush(v) {
      if (v === undefined) return;
      confirmed = v;
      if (pending !== undefined) {
        if (!o.equal(v, pending.v)) return; // not the answer to ours (another device, or an older one): ours is still shown and awaited
        pending = undefined;
        stopSafety();
        status.set({ kind: "saved", text: "Saved" });
        if (!hold) value.set(v);
        return;
      }
      if (!hold) value.set(v);
    },
    onError(code) {
      if (pending === undefined) return false;
      if (code === "limit") { // [lc130-u3f] a fast owner: wait once and send the same value again
        if (retry !== undefined) return true; // the refusal of an earlier send of this key: the waiting resend covers it
        if (!retried) {
          retried = true;
          stopSafety();
          retry = setTimeout(() => { retry = undefined; if (pending !== undefined) transmit(pending.v); }, RETRY_MS);
          return true;
        }
      }
      giveUp(`Could not save ${o.noun} (${code}).`);
      return true;
    },
    onReset(lost) {
      if (lost) { if (pending !== undefined) giveUp("Not confirmed"); o.onReset?.(true); return; }
      stopSafety();
      cancelScheduled();
      producer = undefined;
      pending = undefined;
      hold = false;
      confirmed = o.initial;
      value.set(o.initial);
      status.set({ kind: "idle" });
      o.onReset?.(lost);
    },
  };
  pendings.set(o.key, p as unknown as Pending<never>);
  return p;
}
