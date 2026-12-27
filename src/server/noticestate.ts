// lc58: the small in-memory state of the lead notice. Pure bookkeeping: no fs, no clock (the caller passes `now`), no hub.
export const ATTEMPT_KEEP_MS = 3_600_000; // lastAttempt is pruned after 1 h

export interface NoticeState {
  /** ms this worker has been without exactly one matching pane while it needs one. First `on=true` call stores `now` and returns 0; later `on=true` calls return `now - start`; `on=false` clears the start and returns 0. */
  absent(session: string, worker: string, on: boolean, now: number): number;
  /** same clock for "the head brief is refused by the delivery recheck", but keyed by headId: a different head id restarts it; `headId === undefined` or `on=false` clears every start of that worker. */
  blocked(session: string, worker: string, headId: string | undefined, on: boolean, now: number): number;
  isListed(session: string, key: string): boolean;
  list(session: string, keys: string[]): void;
  unlist(session: string, keys: string[]): void;
  /** drop every listed key of this session that is NOT in `relevant` (call only after a successfully evaluated tick). */
  forget(session: string, relevant: Set<string>): void;
  /** the first call for a session lists `keys` and returns true; every later call does nothing and returns false. */
  seed(session: string, keys: string[]): boolean;
  lastAttempt(session: string): number | undefined;
  setAttempt(session: string, now: number): void;
  /** [lc109] reminder repeats: due now? (no record = first send due; after 5 sends stopped until key changes). */
  remindDue(session: string, key: string, now: number): boolean;
  /** [lc109] record one sent reminder for this key. */
  remindSent(session: string, key: string, now: number): void;
  /** [lc109] how many reminders have been sent for this key (0 = never sent). */
  remindCount(session: string, key: string): number;
  /** the lead pane's activity: a call with a different pane/gen replaces the record; `active=true` while it was not active sets the period start to `now`; `active=false` ends the period but KEEPS its start. */
  leadActive(session: string, pane: string, gen: string, active: boolean, now: number): void;
  /** when the lead's last active (not idle/done) period began, only when pane and gen match; undefined = never observed active. */
  activeFrom(session: string, pane: string, gen: string): number | undefined;
  /** drop ALL state of sessions not in `known` (the names hub.sessions() reports, any state); drop lastAttempt older than ATTEMPT_KEEP_MS for the rest. */
  prune(known: Set<string>, now: number): void;
}

interface Sess {
  absent: Map<string, number>; // worker -> start
  blocked: Map<string, { head: string; start: number }>; // worker -> start of the current head
  listed: Set<string>;
  remind: Map<string, { count: number; last: number }>;
  lastRemind?: number; // [lc109 r2 c] session-wide last reminder send time: repeats wait 30 min after it
  seeded: boolean;
  attempt?: number;
  lead?: { pane: string; gen: string; from?: number; on: boolean };
}

export function createNoticeState(): NoticeState {
  const all = new Map<string, Sess>();
  const of = (s: string): Sess => {
    let v = all.get(s);
    if (v === undefined) all.set(s, (v = { absent: new Map(), blocked: new Map(), listed: new Set(), remind: new Map(), seeded: false }));
    return v;
  };
  return {
    absent(session, worker, on, now) {
      const m = of(session).absent;
      if (!on) {
        m.delete(worker);
        return 0;
      }
      const start = m.get(worker);
      if (start === undefined) {
        m.set(worker, now);
        return 0;
      }
      return now - start;
    },
    blocked(session, worker, headId, on, now) {
      const m = of(session).blocked;
      if (!on || headId === undefined) {
        m.delete(worker);
        return 0;
      }
      const cur = m.get(worker);
      if (cur === undefined || cur.head !== headId) {
        m.set(worker, { head: headId, start: now });
        return 0;
      }
      return now - cur.start;
    },
    isListed: (session, key) => all.get(session)?.listed.has(key) ?? false,
    list(session, keys) {
      const l = of(session).listed;
      for (const k of keys) l.add(k);
    },
    unlist(session, keys) {
      const l = all.get(session)?.listed;
      if (l !== undefined) for (const k of keys) l.delete(k);
    },
    forget(session, relevant) {
      const s = all.get(session);
      if (s === undefined) return;
      for (const k of [...s.listed]) if (!relevant.has(k)) s.listed.delete(k);
      for (const k of [...s.remind.keys()]) if (!relevant.has(k)) s.remind.delete(k);
    },
    seed(session, keys) {
      const s = of(session);
      if (s.seeded) return false;
      s.seeded = true;
      for (const k of keys) s.listed.add(k);
      return true;
    },
    leadActive(session, pane, gen, active, now) {
      const s = of(session);
      if (s.lead === undefined || s.lead.pane !== pane || s.lead.gen !== gen) s.lead = { pane, gen, on: false };
      if (active && !s.lead.on) s.lead.from = now;
      s.lead.on = active;
    },
    activeFrom: (session, pane, gen) => {
      const l = all.get(session)?.lead;
      return l !== undefined && l.pane === pane && l.gen === gen ? l.from : undefined;
    },
    lastAttempt: (session) => all.get(session)?.attempt,
    setAttempt(session, now) {
      of(session).attempt = now;
    },
    remindDue(session, key, now) {
      const s = all.get(session);
      const cur = s?.remind.get(key);
      if (cur === undefined) return true;
      // [lc109 r2 c] repeats wait for the session's last reminder to be 30 min old, so due repeats share a line
      if (s?.lastRemind !== undefined && now - s.lastRemind < 30 * 60_000) return false;
      const wait = [30, 60, 120, 240][cur.count - 1];
      if (wait === undefined) return false;
      return now - cur.last >= wait * 60_000;
    },
    remindSent(session, key, now) {
      const s = of(session);
      const cur = s.remind.get(key);
      s.remind.set(key, { count: (cur?.count ?? 0) + 1, last: now });
      s.lastRemind = now;
    },
    remindCount: (session, key) => all.get(session)?.remind.get(key)?.count ?? 0,
    prune(known, now) {
      for (const [name, s] of all) {
        if (!known.has(name)) all.delete(name);
        else if (s.attempt !== undefined && now - s.attempt > ATTEMPT_KEEP_MS) s.attempt = undefined;
      }
    },
  };
}
