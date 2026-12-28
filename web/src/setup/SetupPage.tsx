// #/setup: the wizard's frame. The step is part of the draft on the server, so a reload or another browser goes on where it was.
import { useEffect, useRef, useState } from "preact/hooks";
import { setupHref, type Route } from "../route.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { useRun } from "./asks.ts";
import { RunView } from "./RunView.tsx";
import { setup } from "./setupstore.ts";
import { blockers } from "./steplogic.ts";
import { StepHerdr } from "./StepHerdr.tsx";
import { StepNav } from "./StepNav.tsx";
import { StepNetwork } from "./StepNetwork.tsx";
import { StepOptional } from "./StepOptional.tsx";
import { StepProviders } from "./StepProviders.tsx";
import { StepReview } from "./StepReview.tsx";
import { STEP_COUNT, stepText } from "./steps.ts";
import { StepSystem } from "./StepSystem.tsx";
import { StepTeam } from "./StepTeam.tsx";
import { StepVerify } from "./StepVerify.tsx";
import "./setup.css";

/**
 * The wizard is asked for once per login (and again on its own page, after a reconnect too). It opens by itself only for an unfinished draft, and only
 * when the app was entered at its home address.
 */
export function useSetupOpener(conn: "up" | "down", route: Route["name"]): void {
  const wizard = useSignal(setup.view);
  const fromHome = useRef(route === "home");
  const offered = useRef(false);
  useEffect(() => { if (conn === "up" && (wizard.phase === "loading" || route === "setup")) setup.load(); }, [conn, route]);
  useEffect(() => {
    if (wizard.phase !== "ready" || offered.current) return;
    offered.current = true;
    // [t1-r 1] a rerun draft carries a marker and never opens by itself; an unfinished first-run draft does
    if (fromHome.current && wizard.draft === "open" && !wizard.rerunDraft) location.replace(setupHref);
  }, [wizard.phase]);
}

export function SetupPage() {
  const view = useSignal(setup.view);
  const answers = useSignal(setup.answers);
  const run = useRun();
  const title = useRef<HTMLHeadingElement>(null);
  const [closing, setClosing] = useState(false);
  const conn = useSignal(connection);
  // No draft, or a finished one, may not be edited on entry: its list of features would plan to turn off what it lacks. A rerun makes one from
  // what is installed. Once an open draft was here, "Finish" may close it under this page.
  const entered = useRef(false);
  if (view.phase === "ready" && view.draft === "open") entered.current = true;
  const stale = view.phase === "ready" && !entered.current;
  useEffect(() => { if (stale && conn === "up") setup.load(true); }, [stale, conn]);
  useEffect(() => { if (view.phase === "ready" && !stale) title.current?.focus(); }, [view.phase, view.step, stale]);
  useEffect(() => { if (run.done !== "") setup.load(); }, [run.done]); // without a restart nothing else says what is installed now

  if (view.phase === "loading" || stale) {
    return (
      <div class="main-area setup-page" data-testid="setup-page">
        <p role="status">{view.notice ?? "Loading setup…"}</p>
        {view.notice !== undefined && <div class="setup-actions"><button type="button" onClick={() => setup.load(stale || undefined)}>Try again</button></div>}
      </div>
    );
  }
  const step = stepText(view.step);
  const blocked = view.step === 1 ? blockers(answers["setup.check"]?.items).map((i) => i.text).join(" ") : "";
  const close = () => {
    setClosing(true);
    void setup.flush().then((ok) => { setClosing(false); if (ok) location.hash = "#/"; });
  };
  return (
    <div class="main-area setup-page" data-testid="setup-page">
      <p class="setup-progress">Step {view.step} of {STEP_COUNT}</p>
      <h1 class="setup-title" tabIndex={-1} ref={title}>{step.title}</h1>
      {view.notice !== undefined && <p class="setup-error" role="alert">{view.notice}</p>}
      {view.step === 1 ? <StepSystem run={run} />
        : view.step === 2 ? <StepHerdr view={view} run={run} />
          : view.step === 3 ? <StepNetwork view={view} run={run} />
            : view.step === 4 ? <StepProviders view={view} run={run} />
              : view.step === 5 ? <StepTeam view={view} run={run} />
                : view.step === 6 ? <StepOptional view={view} run={run} />
                  : view.step === 7 ? <StepReview view={view} run={run} />
                    : <StepVerify view={view} run={run} />}
      <RunView run={run} />
      <StepNav step={view.step} closing={closing} blocked={blocked === "" ? undefined : blocked} onStep={(n) => setup.update({ step: n })} onClose={close} />
    </div>
  );
}
