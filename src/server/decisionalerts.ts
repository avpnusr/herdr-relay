// lc113-a2: the two opt-in decision alerts on the work tick. The candidates come from workservice
// (workviews stateOf / A1 liveAsks) only when the session record digest changed; every tick checks
// held items (quiet, cooldown, budget) against the cached list so no timer or extra scan is needed.
import { isSessionName } from "./ids.ts";
import { COOLDOWN_MS, type Budget } from "./notify.ts";
import type { QuietReason } from "../shared/quiet.ts";
import type { Settings } from "../shared/settings.ts";

export const DECISION_SILENT_MS = 2 * 60_000; // first sight: older items are the silent baseline

export interface DecisionQuestion { id: string; task?: string; text: string; at: number }
export interface DecisionResult { root: string; assignment: string; at: number }
export interface DecisionCandidates {
  questions: readonly DecisionQuestion[];
  results: readonly DecisionResult[];
  leadTab?: string; // matched lead pane tab, for views.fresh
}

export type DecisionAlert =
  | { kind: "asked"; session: string }
  | { kind: "result"; session: string; a: string };

export interface DecisionAlertsDeps {
  settings: { get(): Pick<Settings, "decisionAlerts"> };
  quietReason(): QuietReason | undefined;
  budget: Budget;
  views: { fresh(session: string, tab: string): boolean };
  deliver(a: DecisionAlert): void;
  questionPushed?(session: string, askedAt: number): void;
  now(): number;
  watch?(session: string): boolean;
  cooldownMs?: number; // test seam, default COOLDOWN_MS (30 s)
  silentMs?: number; // test seam, default DECISION_SILENT_MS (2 min)
}

export interface DecisionAlerts {
  /** `candidates` updates the cached list; undefined reuses it; null = failed log read (skip this tick). */
  check(session: string, candidates?: DecisionCandidates | null): void;
  /** [af2] the session is gone: a later one of that name starts fresh. */
  forget?(session: string): void;
}

interface SessionAlerts {
  questions: DecisionQuestion[];
  results: DecisionResult[];
  leadTab?: string;
  handledAsk: Set<string>;
  handledResult: Set<string>;
  cooldownAsk: number;
  cooldownResult: number;
}

const askKey = (q: DecisionQuestion): string => `${q.task ?? ""}\0${q.text}`;
const resultKey = (r: DecisionResult): string => `${r.root}\0${r.assignment}`;

export function createDecisionAlerts(d: DecisionAlertsDeps): DecisionAlerts {
  const states = new Map<string, SessionAlerts>();
  const firstSeen = new Map<string, number>(); // [lc113-a2fix2] first call per watched session, null calls included
  const cooldownMs = d.cooldownMs ?? COOLDOWN_MS;
  const silentMs = d.silentMs ?? DECISION_SILENT_MS;

  const evaluate = (session: string, st: SessionAlerts, kind: "ask" | "result", now: number, cfg: { ask: boolean; result: boolean }): void => {
    const items: readonly (DecisionQuestion | DecisionResult)[] = kind === "ask" ? st.questions : st.results;
    const handled = kind === "ask" ? st.handledAsk : st.handledResult;
    const keyOf = (x: DecisionQuestion | DecisionResult): string => kind === "ask" ? askKey(x as DecisionQuestion) : resultKey(x as DecisionResult);
    if (!cfg[kind]) {
      for (const it of items) handled.add(keyOf(it)); // off: marked handled so switching on never replays
      return;
    }
    const pending = items.filter((it) => !handled.has(keyOf(it)));
    if (pending.length === 0) return;
    if (st.leadTab !== undefined && d.views.fresh(session, st.leadTab)) {
      for (const it of pending) handled.add(keyOf(it)); // owner is looking at the room
      return;
    }
    if (d.quietReason() !== undefined) return; // held, not dropped
    if ((kind === "ask" ? st.cooldownAsk : st.cooldownResult) > now) return; // stays pending
    if (!d.budget.take()) return; // stays pending
    for (const it of pending) handled.add(keyOf(it));
    try {
      if (kind === "ask") {
        st.cooldownAsk = now + cooldownMs;
        const askedAt = pending.reduce((m, it) => Math.max(m, it.at), -Infinity);
        d.deliver({ kind: "asked", session });
        try { d.questionPushed?.(session, askedAt); } catch { /* notify suppression is best effort */ }
      } else {
        st.cooldownResult = now + cooldownMs;
        let oldest = pending[0] as DecisionResult;
        for (const it of pending as DecisionResult[]) {
          if (it.at < oldest.at || (it.at === oldest.at && it.root < oldest.root)) oldest = it;
        }
        d.deliver({ kind: "result", session, a: oldest.root }); // the longest-waiting root
      }
    } catch { /* an alert never breaks the tick */ }
  };

  const run = (session: string): void => {
    if (!isSessionName(session)) return;
    try { if (d.watch !== undefined && !d.watch(session)) return; } catch { return; }
    const st = states.get(session);
    if (st === undefined) return;
    let cfg: { ask: boolean; result: boolean };
    try { cfg = d.settings.get().decisionAlerts; } catch { return; }
    const now = d.now();
    try { evaluate(session, st, "ask", now, cfg); } catch { /* one failed kind never blocks the other */ }
    try { evaluate(session, st, "result", now, cfg); } catch { /* never breaks the tick */ }
  };

  return {
    forget(session) {
      states.delete(session);
      firstSeen.delete(session);
    },
    check(session, candidates) {
      if (!isSessionName(session)) return;
      if (!firstSeen.has(session)) {
        let watched = true;
        try { watched = d.watch === undefined || d.watch(session); } catch { watched = false; }
        if (!watched) return;
        firstSeen.set(session, d.now()); // [lc113-a2fix2] remember the first call, null included
      }
      if (candidates === null) return; // failed log read / unmatched lead: skip this tick, clear and send nothing
      if (candidates !== undefined) {
        let watched = true;
        try { watched = d.watch === undefined || d.watch(session); } catch { watched = false; }
        if (!watched) return;
        const fresh = !states.has(session);
        const st: SessionAlerts = states.get(session) ?? {
          questions: [], results: [], handledAsk: new Set(), handledResult: new Set(), cooldownAsk: 0, cooldownResult: 0,
        };
        st.questions = candidates.questions.slice();
        st.results = candidates.results.slice();
        st.leadTab = candidates.leadTab;
        // [lc113-a2fix] a key handled while open must not silence a new question with the same task + text later
        const askKeys = new Set(st.questions.map(askKey));
        for (const k of st.handledAsk) if (!askKeys.has(k)) st.handledAsk.delete(k);
        // [lc113-wholefix] a result that left the waiting list and comes back (new version needs approval) alerts again
        const resultKeys = new Set(st.results.map(resultKey));
        for (const k of st.handledResult) if (!resultKeys.has(k)) st.handledResult.delete(k);
        if (fresh) {
          const seenAt = firstSeen.get(session) ?? d.now();
          // [lc113-a2fix] lead decision: skip the silent baseline while quiet so a restart during quiet keeps held items
          let quiet = false;
          try { quiet = d.quietReason() !== undefined; } catch { quiet = false; }
          if (!quiet) {
            for (const q of st.questions) if (seenAt - q.at > silentMs) st.handledAsk.add(askKey(q));
            for (const r of st.results) if (seenAt - r.at > silentMs) st.handledResult.add(resultKey(r));
          }
        }
        states.set(session, st);
      }
      run(session);
    },
  };
}
