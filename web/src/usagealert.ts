// The usage alert switch (usage alerts spec): a server setting (`usageAlert`, {on}) every device shares. The pending helper does the send / confirm / revert dance; this module only
// names it. Its status line is its own, never the palette's ("Saved" means the server confirmed). Default on until the first `settings` push says otherwise.
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import type { Signal } from "./store.ts";

const pending = createPending<{ readonly on: boolean }>({
  key: "usageAlert", noun: "the usage alert", initial: { on: true },
  encode: (v) => ({ t: "settings.put", key: "usageAlert", value: { on: v.on } }),
  equal: (a, b) => a.on === b.on,
});

export const usageAlert: Signal<{ readonly on: boolean }> = pending.value;
export const usageAlertStatus: Signal<PendingStatus> = pending.status;

/** The owner flipped the switch: shown at once, sent, confirmed by the server's `settings` push. */
export function setUsageAlert(on: boolean): void { pending.save({ on }); }
