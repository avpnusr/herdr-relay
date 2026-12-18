// [lc58 N1] When the owner (a web client) last typed into a pane. Used by the lead
// notice to tell a half-typed draft apart from an idle lead; bounded, no fs, no timers.
export const INPUTLOG_MAX = 512;

export interface InputLog {
  touch(session: string, pane: string): void; // the owner (a web client) just put input into this pane
  at(session: string, pane: string): number; // epoch ms of the last touch; -Infinity when never seen
}

export function createInputLog(now: () => number): InputLog {
  // key = session \0 pane; a Map re-inserts in order, so the first key is the oldest
  const m = new Map<string, number>();
  return {
    touch(session, pane) {
      const key = session + "\0" + pane;
      m.delete(key); // re-insert = youngest
      m.set(key, now());
      while (m.size > INPUTLOG_MAX) {
        const oldest = m.keys().next().value;
        if (oldest === undefined) break;
        m.delete(oldest);
      }
    },
    at(session, pane) {
      return m.get(session + "\0" + pane) ?? -Infinity;
    },
  };
}
