// View registry (push spec: `view`): what the owner is looking at, one value per
// connection id, last value wins. Suppression is decided server-side only: a view
// is fresh for 45 s, so a suspended phone, a half-open socket or an idle desktop
// window stops suppressing within 45-60 s without another message.
export interface ViewRegistry {
  set(id: object, v: { session: string; tab: string } | undefined): void;
  clear(id: object): void;
  fresh(session: string, tab: string): boolean;
}

export function createViewRegistry(o: { now(): number; freshMs?: number }): ViewRegistry {
  const freshMs = o.freshMs ?? 45_000;
  const entries = new Map<object, { at: number; session: string; tab: string }>();
  return {
    set(id, v) {
      if (v === undefined) entries.delete(id);
      else entries.set(id, { at: o.now(), session: v.session, tab: v.tab });
    },
    clear(id) {
      entries.delete(id);
    },
    fresh(session, tab) {
      const now = o.now();
      for (const e of entries.values()) {
        if (e.session === session && e.tab === tab && now - e.at < freshMs) return true;
      }
      return false;
    },
  };
}
