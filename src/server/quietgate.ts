// The server's quiet gate (snooze spec): reads the settings through to quietReason with a
// rate-limited failure audit. NEVER throws and never fails closed: a broken check means
// alerts may fire (an alert during a broken-silent snooze is the recoverable failure).
import type { Settings } from "../shared/settings.ts";
import { quietReason, type QuietReason } from "../shared/quiet.ts";

export function createQuietGate(o: {
  settings: { get(): Settings };
  now(): number;
  audit(event: string, fields: Record<string, string | number>): void;
}): () => QuietReason | undefined {
  let lastErrorAt = -Infinity;
  const failed = (): void => {
    const t = o.now();
    if (t - lastErrorAt >= 60_000) {
      lastErrorAt = t;
      o.audit("quiet_check_failed", { reason: "error" }); // one line per minute, never a flood
    }
  };
  return () => {
    try {
      const s = o.settings.get();
      return quietReason({ snooze: s.snooze, quietHours: s.quietHours }, o.now(), failed);
    } catch {
      failed(); // even settings.get throwing must fail OPEN
      return undefined;
    }
  };
}
