// The owner's session order (session order spec): what the sidebar shows, the edit-mode draft and the save flow. The order itself lives on the server (settings.json, shared
// by all devices); this module only mirrors it and sends changes. Memory only: no browser storage; everything is cleared in resetOnLogout.
// The edit mode works on a LOCAL draft: incoming orders never move it. A change is sent debounced after the last move and on Done, only while the session list is loaded and
// not empty (a transient empty list must never wipe the saved order). Its status line is its own, never the palette's. The send/confirm/revert flow is pendingsetting.ts.
import type { ErrorCode, SessionSummary } from "../../src/shared/protocol.ts";
import { SESSION_ORDER_MAX } from "../../src/shared/settings.ts";
import { sortSessions } from "./sessions.ts";
import { createPending, type PendingStatus } from "./pendingsetting.ts";
import { sessions, sessionsLoaded, signal, type Signal } from "./store.ts";

export const ORDER_DEBOUNCE_MS = 400;
export const ORDER_SAFETY_MS = 5000;

export type OrderStatus = PendingStatus;

const key = (o: readonly string[]): string => o.join("\n"); // session names contain no newline
const pending = createPending<readonly string[]>({
  key: "order", noun: "the order", initial: [], safetyMs: ORDER_SAFETY_MS,
  encode: (order) => ({ t: "settings.order", order: [...order] }),
  equal: (a, b) => key(a) === key(b),
});

/** The order shown outside edit mode; [] = automatic. */
export const sessionOrder: Signal<readonly string[]> = pending.value;
/** True once the first `settings` message arrived (only `#/` waits for it). */
export const settingsLoaded: Signal<boolean> = signal(false);
/** The edit-mode draft (session names, top to bottom); undefined = not editing. */
export const orderDraft: Signal<string[] | undefined> = signal<string[] | undefined>(undefined);
export const orderStatus: Signal<OrderStatus> = pending.status;

let dirty = false; // the owner moved something since the last send

/** The draft names that are listed, then the listed names missing from the draft by name, at most 200. Undefined for an empty list (nothing is ever sent for it). */
export function orderPayload(draft: readonly string[], list: readonly SessionSummary[]): string[] | undefined {
  if (list.length === 0) return undefined;
  const listed = new Set(list.map((s) => s.name));
  const out = [...new Set(draft)].filter((n) => listed.has(n));
  const have = new Set(out);
  out.push(...[...listed].filter((n) => !have.has(n)).sort());
  return out.slice(0, SESSION_ORDER_MAX);
}

const automatic = (): string[] => sortSessions(sessions.get(), []).map((s) => s.name);

export function beginEdit(): void {
  if (!settingsLoaded.get()) return; // before the first `settings` message the saved order is unknown: a move would overwrite it with the automatic one
  if (orderDraft.get() !== undefined) return;
  dirty = false;
  pending.holdIncoming(true); // incoming orders never move the draft
  orderStatus.set({ kind: "idle" });
  orderDraft.set(sortSessions(sessions.get(), sessionOrder.get()).map((s) => s.name));
}

/** What a debounce or Done sends: the draft's order of the listed sessions, only when something moved, the settings and the list are loaded and it differs from the last sent or confirmed order. */
function produce(): string[] | undefined {
  const draft = orderDraft.get();
  if (draft === undefined || !dirty || !sessionsLoaded.get()) return undefined;
  const payload = orderPayload(draft, sessions.get());
  if (payload === undefined) return undefined; // an empty list: keep the draft, send nothing
  if (key(payload) === key(pending.pendingValue() ?? pending.confirmed())) { dirty = false; return undefined; }
  dirty = false;
  return payload;
}

/** One step up or down; the new 1-based position, or undefined at the edge or for an unknown name (nothing changes). Restarts the debounce. */
export function moveSession(name: string, dir: -1 | 1): number | undefined {
  const draft = orderDraft.get();
  if (draft === undefined) return undefined;
  const i = draft.indexOf(name);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= draft.length) return undefined;
  const next = [...draft];
  [next[i], next[j]] = [next[j], next[i]];
  orderDraft.set(next);
  dirty = true;
  pending.schedule(produce, ORDER_DEBOUNCE_MS);
  return j + 1;
}

/** A session list push while editing: a new session is appended by name, a vanished one dropped. Sends nothing; an empty or not-loaded list changes nothing. */
export function syncDraft(): void {
  const draft = orderDraft.get();
  if (draft === undefined || !sessionsLoaded.get() || sessions.get().length === 0) return;
  const next = orderPayload(draft, sessions.get());
  if (next !== undefined && key(next) !== key(draft)) orderDraft.set(next);
}

export function doneEdit(): void {
  pending.flush();
  orderDraft.set(undefined);
  pending.holdIncoming(false);
  sessionOrder.set(pending.pendingValue() ?? pending.confirmed());
}

/** Back to the automatic order: sent at once (not debounced); the draft becomes the automatic order of the current list. */
export function resetOrder(): void {
  if (!settingsLoaded.get()) return; // same reason as beginEdit
  pending.cancelScheduled();
  dirty = false;
  if (orderDraft.get() !== undefined) orderDraft.set(automatic());
  const waiting = pending.pendingValue();
  if (pending.confirmed().length === 0 && waiting === undefined) { orderStatus.set({ kind: "saved", text: "Saved" }); return; } // the server already has no order: it would answer nothing
  if (waiting !== undefined && waiting.length === 0) return;
  if (!sessionsLoaded.get()) return;
  pending.save([]);
}

/** A `settings` message: `order` is its validated session order, undefined when it carried none. */
export function orderOnPush(order: readonly string[] | undefined): void {
  settingsLoaded.set(true);
  pending.onPush(order);
}

/** True when a settings error belongs to a pending order send (the caller checks the palette's own sends first). */
export const orderOnError = (code: ErrorCode): boolean => pending.onError(code);

/** Logout: the edit draft and the loaded flag go (the pending order itself is reset with every other pending by the settings store's reset hook). */
export function orderOnReset(lost: boolean): void {
  if (lost) return; // (the pending itself is reset by the caller's loop over every registered pending: once)
  dirty = false;
  orderDraft.set(undefined);
  settingsLoaded.set(false);
}
