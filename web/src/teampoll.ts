// The counted-users poller the thread and feed stores share [lc64 F4a] (the only place a timer is started). Per key: users are counted, the FIRST user (or any user of a key the store
// calls unanswered) asks at once, one timer asks every `ms` while the page is visible, one ask is in flight at a time, hidden -> visible and a reconnect ask at once, the LAST release
// clears the key. The store decides what "ask" means (it returns whether a request went out) and owns the data.
import { diagEnv } from "./diag.ts";
import { connection } from "./store.ts";

export interface PollSpec {
  ms: number;
  /** Sends the request for the key; true when one went out (then it counts as in flight until `settle`). */
  ask(key: string): boolean;
  /** True when a user that joins a held key should ask again (the key is not answered yet). */
  wantsAsk(key: string): boolean;
  /** The last user left: drop the key's data. */
  clear(key: string): void;
}

export function createPoller(spec: PollSpec) {
  const users = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  const inFlight = new Set<string>();
  let offs: (() => void)[] = [];

  const tick = (key: string): void => {
    if (!users.has(key) || inFlight.has(key) || !diagEnv.visible()) return;
    if (spec.ask(key)) inFlight.add(key);
  };
  const tickAll = (): void => { for (const key of [...users.keys()]) tick(key); };
  const detach = (): void => { for (const off of offs) off(); offs = []; };
  const attach = (): void => {
    if (offs.length > 0) return;
    offs = [
      diagEnv.onChange(() => { if (diagEnv.visible()) tickAll(); }), // hidden pauses the ticks; visible again asks at once
      connection.subscribe(() => { if (connection.get() === "up") tickAll(); }), // the ask on the dead socket was settled by the store's `down` hook
    ];
  };

  return {
    holds: (key: string): boolean => users.has(key),
    settle: (key: string): void => { inFlight.delete(key); },
    settleAll: (): void => { inFlight.clear(); },
    /** Counted users of one key; the disposer counts once. */
    hold(key: string): () => void {
      const before = users.get(key) ?? 0;
      users.set(key, before + 1);
      if (before === 0) {
        attach();
        const t = setInterval(() => tick(key), spec.ms);
        (t as { unref?(): void }).unref?.();
        timers.set(key, t);
      }
      if (before === 0 || spec.wantsAsk(key)) tick(key);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const n = (users.get(key) ?? 0) - 1;
        if (n > 0) { users.set(key, n); return; }
        users.delete(key);
        clearInterval(timers.get(key));
        timers.delete(key);
        inFlight.delete(key);
        spec.clear(key);
        if (users.size === 0) detach();
      };
    },
    /** Logout: every user and timer goes; the store clears its own data. */
    stop(): void {
      for (const t of timers.values()) clearInterval(t);
      timers.clear();
      users.clear();
      inFlight.clear();
      detach();
    },
  };
}
