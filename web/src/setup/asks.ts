// What a step asks the server and whether it was answered. The answers themselves stay in setup.answers: each one is a new object, so
// "answered since I asked" is a comparison of objects. Refusals are kept per request (setup.errors).
import { useEffect, useRef, useState } from "preact/hooks";
import type { SetupAnswers, SetupCheckItem, SetupClientMsg, SetupClientType, SetupErrorCode, SetupFeatureId, SetupJob, SetupServerMsg } from "../../../src/shared/setup.ts";
import { connection, send } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { setup, type SetupAnswersSeen } from "./setupstore.ts";

export type Problem = SetupErrorCode | "lost" | undefined;

/** Changes when an answer or the feature choice was edited (not with the order of keys). */
export const draftKey = (v: { answers: SetupAnswers; features: SetupFeatureId[] }): string =>
  JSON.stringify([Object.entries(v.answers).sort(([a], [b]) => (a < b ? -1 : 1)), [...v.features].sort()]);

export function useAsk<T extends SetupServerMsg["t"]>(type: T, ...refs: SetupClientType[]) {
  const conn = useSignal(connection);
  const view = useSignal(setup.view);
  const seen = useSignal(setup.answers);
  const errors = useSignal(setup.errors);
  const [mark, setMark] = useState<{ answer: unknown; errors: unknown[]; at: string; lost: boolean }>();
  const answer = seen[type] as SetupAnswersSeen[T];
  /** An answer came after the last ask. */
  const fresh = mark !== undefined && answer !== mark.answer;
  const refusal = mark === undefined || fresh ? undefined : refs.map((r, i) => (errors[r] === mark.errors[i] ? undefined : errors[r])).find((e) => e !== undefined);
  const problem: Problem = mark !== undefined && !fresh && mark.lost ? "lost" : refusal?.code;
  const pending = mark !== undefined && !fresh && problem === undefined;
  // an answer to a request cannot arrive on the next connection
  useEffect(() => { if (conn === "down" && pending) setMark((m) => m && { ...m, lost: true }); }, [conn, pending]);
  return {
    answer,
    fresh,
    pending,
    problem,
    why: refusal?.why,
    /** The answers were edited since the last ask. */
    changed: mark !== undefined && draftKey(view) !== mark.at,
    ask(m: SetupClientMsg): void {
      const now = setup.errors.get();
      const next = { answer: setup.answers.get()[type], errors: refs.map((r) => now[r]), at: draftKey(setup.view.get()), lost: false };
      setMark(next);
      if (!send(m)) setMark({ ...next, lost: true });
    },
  };
}

const BUSY_RETRY_MS = 2000;

/**
 * The checks: asked when the step opens, after a reconnect and after a run, never while one goes on (one engine run at a time). A "busy" refusal
 * is repeated once. `note` says when what is shown is not current.
 */
export function useCheck(run: Pick<Run, "busy" | "done">) {
  const conn = useSignal(connection);
  const a = useAsk("setup.check", "setup.check");
  const ask = () => a.ask({ t: "setup.check" });
  const asked = useRef<string | undefined>(undefined);
  const retry = useRef(true);
  useEffect(() => {
    if (conn !== "up") { asked.current = undefined; return; }
    if (run.busy || asked.current === run.done) return;
    asked.current = run.done;
    retry.current = true;
    ask();
  }, [conn, run.done, run.busy]);
  useEffect(() => {
    if (a.problem !== "busy" || !retry.current) return;
    retry.current = false;
    const t = setTimeout(ask, BUSY_RETRY_MS);
    return () => clearTimeout(t);
  }, [a.problem]);
  // what was just typed is saved first: the server checks its own draft
  const recheck = () => { void setup.flush().then((ok) => { if (ok) ask(); }); };
  const items: SetupCheckItem[] | undefined = a.answer?.items;
  const note = a.pending ? "Checking…" : items !== undefined && (a.problem !== undefined || a.changed) ? "Result from before: check again." : undefined;
  return { items, folders: a.answer?.folders, pending: a.pending, problem: a.problem, why: a.why, note, recheck };
}

export interface Run {
  /** setup.apply or setup.fix; its progress is polled until it ends. */
  start(m: Extract<SetupClientMsg, { t: "setup.apply" | "setup.fix" }>): void;
  /** Only a job worth showing: running, interrupted, failed, or started from this page. */
  job: SetupJob | undefined;
  interrupted: boolean;
  restore: boolean;
  busy: boolean;
  problem: Problem;
  why?: string | undefined;
  /** Changes when a job ended that this page saw running or started. */
  done: string;
}

const POLL_MS = 1000;
/** Polls without any job after a start before the page gives up. */
const START_TRIES = 30;

/** One run at a time. setup.job is asked once per second only while something runs; after a restart the reconnect asks again. */
export function useRun(): Run {
  const conn = useSignal(connection);
  const seen = useSignal(setup.answers);
  const errors = useSignal(setup.errors);
  const [started, setStarted] = useState<{ job: string | undefined; errors: unknown[]; lost: boolean }>();
  const [tries, setTries] = useState(0);
  const [done, setDone] = useState("");
  const ran = useRef<string | undefined>(undefined);
  const answer = seen["setup.job"];
  const job = answer?.job ?? undefined;
  const interrupted = answer?.interrupted === true;
  const running = job?.state === "running" && !interrupted;
  const fresh = started !== undefined && job !== undefined && job.id !== started.job;
  const refusal = started === undefined ? undefined : [errors["setup.apply"], errors["setup.fix"]].find((e, i) => e !== undefined && e !== started.errors[i]);
  const waiting = started !== undefined && !fresh && !started.lost && refusal === undefined && tries < START_TRIES;
  const busy = waiting || running;
  const problem: Problem = started?.lost || (started !== undefined && !fresh && tries >= START_TRIES) ? "lost" : refusal?.code;

  useEffect(() => { if (conn === "up") send({ t: "setup.job" }); }, [conn]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => { if (send({ t: "setup.job" }) && !running) setTries((n) => n + 1); }, POLL_MS);
    return () => clearInterval(t);
  }, [busy, running]);
  useEffect(() => {
    if (job === undefined) return;
    if (running) ran.current = job.id;
    else if (ran.current === job.id || fresh) setDone(job.id);
  }, [job?.id, running, fresh]);

  // a failed run stays in sight also after a reload: "the previous configuration was put back" must not be missed
  const show = job !== undefined && (running || interrupted || fresh || job.state === "failed" || job.state === "rolled_back");
  // [r2 5a/11] restore is offered whenever the server says so, also when job.json was replaced or absent
  const restore = answer?.restore === true || (show && job?.restorable === true);
  // the previous job's card (e.g. "Failed") is hidden as soon as a new run is started
  const hideOld = busy && started !== undefined && !fresh && job !== undefined && job.id === started.job;
  const shown = show || restore;
  return {
    start(m) {
      const now = setup.errors.get();
      const mark = { job: setup.answers.get()["setup.job"]?.job?.id, errors: [now["setup.apply"], now["setup.fix"]] };
      setTries(0);
      setStarted({ ...mark, lost: false });
      if (!send(m)) setStarted({ ...mark, lost: true });
    },
    job: shown && !hideOld ? job : undefined,
    interrupted: show && interrupted && !hideOld,
    restore: restore && !hideOld,
    busy,
    problem,
    why: refusal?.why,
    done,
  };
}
