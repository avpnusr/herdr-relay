// Step 8: the engine's checks with "Change this", what this page can see itself (never more than that), the second stage of an https address, the
// first team, and Finish.
import { useEffect, useRef, useState } from "preact/hooks";
import { SETUP_AUTH_PROVIDERS_MAX, SETUP_PROVIDER_RE, validSetupAnswers, type SetupCheckItem, type SetupClientMsg, type SetupFeatureId, type SetupJob, type SetupProviderRow, type SetupStep } from "../../../src/shared/setup.ts";
import { containerChoice, containersStatus, requestContainersStatus } from "../containers.ts";
import { quotaReadings } from "../diagverdict.ts";
import { knownDefault } from "../modelpicker.ts";
import { connection, modelsState, requestModels, sessions, sessionsLoaded, usage } from "../store.ts";
import { modelDefault, presetFrom, presets, saved, savePresets } from "../teampresets.ts";
import { useSignal } from "../useSignal.ts";
import { ApplyPanel } from "./ApplyPanel.tsx";
import { useAsk, useCheck, type Run } from "./asks.ts";
import { CheckList, CheckRow } from "./CheckList.tsx";
import { finishDraft } from "./Intents.tsx";
import { FirstTeam } from "./FirstTeam.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup, type SetupView } from "./setupstore.ts";
import { errorText, providerStatus, testText } from "./steplogic.ts";
import { DEFAULT_TEAM, effectiveTeam, runsInContainer, samePreset, teamState } from "./teamlogic.ts";

const FEATURES: Record<SetupFeatureId, string> = {
  core: "The app", origin: "The https address", quota: "Quota guard", ideas: "Assignments", ollama: "Ollama usage meter", claude: "Claude usage meter", team: "Team", containers: "Container sessions",
};
const METERS = { claude: "Claude usage meter", ollama: "Ollama usage meter" };

/** One provider the team or the default will use: signed in (or models listed). Only the test proves that it answers: a failed one is never OK. */
function providerItem(id: string, row: SetupProviderRow | undefined, models: string[]): SetupCheckItem {
  const base = { id: `provider-${id}`, step: 4 as SetupStep };
  if (row === undefined) return { ...base, state: "not_checked", text: `${id}: not checked yet` };
  const missing = models.filter((m) => !row.models.includes(m));
  const ready = row.status === "signed_in" || row.status === "models_available";
  const failed = row.test === "failed" || row.test === "no_answer";
  const state = failed || missing.length > 0 ? "attention" : ready ? "ok" : row.status === "could_not_check" ? "unknown" : "attention";
  const tested = row.testModel === undefined ? "" : ` (${row.testModel})`;
  return { ...base, state, text: `${row.name}: ${providerStatus(row)}. ${testText(row.test, row.testMs)}${tested}.${missing.length > 0 ? ` Not listed: ${missing.join(", ")}.` : ""}` };
}

/** Only the job of the test session itself, once it has ended, says anything about it. */
function testSession(job: SetupJob | undefined): Pick<SetupCheckItem, "state" | "text"> {
  if (job?.fix !== "test-session" || job.state === "running") return { state: "not_checked", text: "Test session: starts pi in your working folder without a model call, then deletes it." };
  if (job.state === "done") return { state: "ok", text: "Test session: pi started in your working folder, without a model call, and the session was deleted again." };
  return { state: "attention", text: `Test session: failed. ${job.report.failed.map((f) => f.why).join(" ")}`.trim() };
}

export function StepVerify({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const conn = useSignal(connection);
  const models = useSignal(modelsState);
  const list = models?.list;
  const def = useSignal(modelDefault);
  const open = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const known = useSignal(presets);
  const cstatus = useSignal(containersStatus);
  const readings = quotaReadings(useSignal(usage), Date.now());
  const auth = useAsk("setup.auth", "setup.auth");
  const finish = useAsk("setup.state", "setup.finish");
  const [keep, setKeep] = useState(false); // of the sign-in session: deleting it is preselected
  const [first, setFirst] = useState<{ notice: string | undefined }>();
  const firstButton = useRef<HTMLButtonElement>(null);
  const a = view.answers;
  const catalog = view.teamCatalog;
  const team = view.features.includes("team");

  const inContainer = runsInContainer(a, view.features);
  const got = team && catalog !== undefined ? effectiveTeam(teamState(a, catalog.roles), inContainer, catalog.roles, catalog.leadModel, a.defaultModel, list, def, models?.stale) : undefined;
  const eff = got?.state;
  // without a team the saved choice says which model new sessions get [lc130-u2d]; the draft's own answer is the older fallback
  const solo = def.mode === "model" ? def.ref : def.mode === "pi" ? knownDefault(list) : a.defaultModel;
  // a container team sends no model: the standard ones answer there
  const wanted = got?.plan !== undefined ? [...got.plan.values()].map((e) => e.ref) : eff === undefined ? [solo] : ["lead", ...eff.selected].map((key) => (inContainer ? undefined : eff.models[key]) ?? (key === "lead" ? catalog!.leadModel : catalog!.roles.find((r) => r.key === key)?.model));
  const used = [...new Set(wanted.filter((m): m is string => m !== undefined))];
  const providers = [...new Set(used.map((m) => m.slice(0, m.indexOf("/"))))].filter((p) => SETUP_PROVIDER_RE.test(p)).slice(0, SETUP_AUTH_PROVIDERS_MAX);

  useEffect(() => { if (conn === "up") { requestModels(); requestContainersStatus(); } }, [conn]);
  useEffect(() => { if (conn === "up" && providers.length > 0) auth.ask({ t: "setup.auth", providers }); }, [conn, run.done, providers.join(" ")]);
  // only the answer to Finish leaves: a rerun starts from a finished setup
  useEffect(() => { if (finish.fresh && view.draft === "finished") location.hash = "#/"; }, [finish.fresh, view.draft]);

  const url = a["origin.url"];
  const staged = a["access.mode"] === "same-host" || a["access.mode"] === "tailscale";
  const unsecured = staged && url !== undefined && validSetupAnswers({ "origin.url": url }) !== undefined && check.items?.find((i) => i.id === "access")?.state === "attention";

  const missing = [...new Set<SetupFeatureId>(["core", ...view.features])].filter((f) => !view.installed.includes(f));
  const own: SetupCheckItem[] = [
    ...missing.map((f) => ({ id: `installed-${f}`, step: 7 as SetupStep, state: "attention" as const, text: `${FEATURES[f]}: chosen, but not installed. Use Apply in step 7.` })),
    { id: "herdr-sessions", step: 2, ...(loaded ? { state: "ok" as const, text: `The server sent its session list: ${open.length} ${open.length === 1 ? "session" : "sessions"}.` } : { state: "not_checked" as const, text: "The session list has not arrived." }) },
    { id: "login", state: "ok", text: `You are signed in at ${location.origin}.` },
    ...providers.map((p) => providerItem(p, auth.answer?.providers.find((r) => r.id === p), used.filter((m) => m.startsWith(`${p}/`)))),
    ...(team ? [{ id: "catalogue", step: 5 as SetupStep, ...(catalog !== undefined ? { state: "ok" as const, text: `The team roles were read: ${catalog.roles.length}.` } : { state: "attention" as const, text: "The team roles could not be read." }) }] : []),
    ...(view.features.includes("containers") ? [{ id: "containers-ready", step: 6 as SetupStep, ...(cstatus === undefined ? { state: "not_checked" as const, text: "Containers: not checked yet." } : containerChoice(cstatus).show ? { state: "ok" as const, text: "Containers are ready." } : { state: "attention" as const, text: containerChoice(cstatus).text ?? "Containers are off." }) }] : []),
    ...(["claude", "ollama"] as const).filter((m) => view.features.includes(m)).map((m) => ({ id: `meter-${m}`, step: 6 as SetupStep, ...(readings[m] !== undefined ? { state: "ok" as const, text: `${METERS[m]}: ${Math.round(readings[m]!.percent)} % used.` } : { state: "not_checked" as const, text: `${METERS[m]}: no reading yet.` }) })),
    { id: "test-session", ...testSession(run.job), fix: { kind: "fix", id: "test-session" } },
  ];
  const onFix = (m: SetupClientMsg) => { if (m.t === "setup.fix") run.start(m); };
  const toStep = (step: SetupStep) => setup.update({ step });

  const signIn = view.sessions?.signIn;
  // the dialog starts from the saved preset: say so when that is not what step 5 shows, or when there is none to start from
  const createTeam = () => {
    const want = eff === undefined ? undefined : presetFrom(DEFAULT_TEAM, eff, catalog!.roles, true);
    const old = known?.find((p) => p.name === DEFAULT_TEAM);
    let notice: string | undefined;
    if (old !== undefined) {
      if (want !== undefined && !samePreset(old, want)) notice = `This uses your saved team preset "${DEFAULT_TEAM}", which differs from your choice in step 5.`;
    } else if (known === undefined || want === undefined || !savePresets(saved(known, want))) notice = `The team preset "${DEFAULT_TEAM}" could not be saved: check the team in this dialog.`;
    setFirst({ notice });
  };
  const closeTeam = () => { firstButton.current?.focus(); setFirst(undefined); };
  // "Change this" on a check of this very step would lead nowhere
  const serverItems = (check.items ?? []).map((i) => { if (i.step !== 8) return i; const { step: _s, ...rest } = i; return rest; });

  return (
    <>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      {auth.problem !== undefined && <p class="setup-error" role="alert">{errorText(auth.problem, auth.why)}</p>}
      <h2 class="setup-sub">Checks on the server</h2>
      <CheckList items={serverItems} busy={run.busy} note={check.note} onFix={onFix} onRecheck={check.recheck} onStep={toStep} />
      <h2 class="setup-sub">Checks from this page</h2>
      <ul class="setup-checks">
        {own.map((item) => <CheckRow key={item.id} item={item} busy={run.busy} onFix={onFix} onStep={toStep} />)}
      </ul>

      {unsecured && (location.origin === url ? (
        <div class="setup-card">
          <h2 class="setup-sub">Finish securing</h2>
          <p>You are signed in at the new address. This limits the login cookie to https. Everyone must sign in again with the token: have it at hand.</p>
          <ApplyPanel run={run} scope="secure" label="Finish securing" />
        </div>
      ) : (
        <div class="setup-card">
          <div class="setup-actions">Open <a class="setup-link" href={url}>{url}</a></div>
          <p>and sign in there (it works after the Apply of step 7), then open setup again. "Finish securing" then limits the login cookie to https.</p>
        </div>
      ))}

      {team && view.installed.includes("team") && (
        <>
          <h2 class="setup-sub">Your first team</h2>
          <div class="setup-actions"><button type="button" ref={firstButton} onClick={createTeam}>Create your first team</button></div>
        </>
      )}
      {first !== undefined && <FirstTeam dir={view.workingDir ?? a.workingDir ?? ""} preset={DEFAULT_TEAM} container={a["team.run"] === "container"} notice={first.notice} onClose={closeTeam} />}

      <h2 class="setup-sub">Finish</h2>
      <p>Failed optional checks do not stop you. You can run setup again from Settings, System health.</p>
      {signIn !== undefined && (
        <QuestionField question={{ id: "deleteSessions", kind: "consent", label: "Delete the sign-in session", help: "Its terminal history can hold a pasted sign-in code." }} value={!keep} onChange={(v) => setKeep(v !== true)} />
      )}
      {finish.problem !== undefined && <p class="setup-error" role="alert">{errorText(finish.problem, finish.why)}</p>}
      <div class="setup-actions">
        <button type="button" class="primary" disabled={run.busy || finish.pending} onClick={() => finishDraft(finish.ask, signIn !== undefined && !keep)}>Finish</button>
      </div>
    </>
  );
}
