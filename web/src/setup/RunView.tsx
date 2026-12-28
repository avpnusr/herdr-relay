// The progress of an apply or a fix, from the job file the server reads.
import type { SetupJobState, SetupJobStepState } from "../../../src/shared/setup.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import type { Run } from "./asks.ts";
import { CheckRow } from "./CheckList.tsx";
import { errorText } from "./steplogic.ts";

const STATE: Record<SetupJobState, string> = { running: "Working…", done: "Done", failed: "Failed", rolled_back: "Failed: the previous configuration was put back" };
const STEP: Record<SetupJobStepState, string> = { pending: "Waiting", running: "Running", done: "Done", skipped: "Skipped", failed: "Failed" };

export function RunView({ run }: { run: Run }) {
  const conn = useSignal(connection);
  const { job } = run;
  return (
    <>
      {run.problem !== undefined && <p class="setup-error" role="alert">{errorText(run.problem, run.why)}</p>}
      {run.busy && job === undefined && <p role="status">Starting…</p>}
      {run.busy && conn === "down" && <p role="status">{job?.op === "apply" ? "The service restarts; this page reconnects by itself if its address stays the same." : "Connection lost; this page reconnects by itself."}</p>}
      {(job !== undefined || run.restore) && (
        <section class="setup-card" aria-label="Progress" data-testid="setup-job">
          {job !== undefined && (
            <>
              <p role="status"><strong>{run.interrupted ? "Interrupted: run it again." : STATE[job.state]}</strong></p>
              <ol class="setup-steps">
                {job.steps.map((s, i) => <li key={i}>{s.label}: {STEP[s.state]}{s.why !== undefined && ` (${s.why})`}</li>)}
              </ol>
              {job.report.failed.map((f) => <p key={f.feature} class="setup-error">{f.feature}: {f.why}</p>)}
              {job.report.warnings.map((w, i) => <p key={i}>{w}</p>)}
              {job.report.manual.map((m, i) => <p key={i}>By hand: {m}</p>)}
            </>
          )}
          {run.restore && (
            <ul class="setup-checks">
              <CheckRow item={{ id: "restore", state: "attention", text: "The last Apply did not finish.", fix: { kind: "fix", id: "restore-config" } }} busy={run.busy} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} />
            </ul>
          )}
        </section>
      )}
    </>
  );
}
