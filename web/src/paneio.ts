// The bridge between the one ExtraKeys row of the main area and the pane that is under control: a pane registers how to send a key,
// the row looks the controlled pane up. "Ctrl" is an armed flag the controlled terminal consumes with the next character it emits.
import type { ExtraKey } from "./term.ts";
import { signal } from "./store.ts";

export interface PaneIO { key(k: ExtraKey): void }
const panes = new Map<string, PaneIO>();

export const registerPaneIO = (key: string, io: PaneIO): (() => void) => {
  panes.set(key, io);
  return () => { if (panes.get(key) === io) panes.delete(key); };
};
export const sendExtraKey = (key: string, k: ExtraKey): boolean => {
  const io = panes.get(key);
  io?.key(k);
  return io !== undefined;
};

/** The extra-keys "Ctrl" is armed: the controlled terminal turns its next single character into a control code. */
export const extraCtrl = signal(false);
