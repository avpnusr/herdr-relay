// Step 5: a team from the browser, or not. The picker is the New session dialog's own; only what the owner changed is saved.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ModelRow } from "../../../src/shared/models.ts";
import { TEAM_PRESET_NAME_MAX } from "../../../src/shared/teampresets.ts";
import { ModelPicker } from "../ModelPicker.tsx";
import { refOf, splitRef, startReason } from "../modelpicker.ts";
import { CONTAINER_MODEL_TEXT } from "../containers.ts";
import { connection, modelsState, requestModels } from "../store.ts";
import { presetOf, rowPlan, setModel, setModelForAll, pickedRoles, pickerInit, type PickerState } from "../team.ts";
import { TeamPicker } from "../TeamPicker.tsx";
import { modelDefault, presetFrom, presets, presetStatus, saved, savePresets } from "../teampresets.ts";
import { useSignal } from "../useSignal.ts";
import { useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup, type SetupView } from "./setupstore.ts";
import { errorText } from "./steplogic.ts";
import { DEFAULT_TEAM, effectiveTeam, runsInContainer, samePreset, teamFeatures, teamState } from "./teamlogic.ts";

const NAME = DEFAULT_TEAM.slice(0, TEAM_PRESET_NAME_MAX);

export function StepTeam({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const conn = useSignal(connection);
  const models = useSignal(modelsState);
  const list = models?.list;
  const known = useSignal(presets);
  const status = useSignal(presetStatus);
  const def = useSignal(modelDefault);
  const explicit = def.mode !== "unset";
  const [picking, setPicking] = useState<string>();
  const from = useRef<HTMLElement | null>(null);
  const a = view.answers;
  const catalog = view.teamCatalog;
  const on = a["team.enable"];
  const items = check.items ?? [];
  const ready = catalog !== undefined && ["pi", "pi-intercom"].every((id) => items.some((i) => i.id === id && i.state === "ok"));
  // a new install starts at Pair; saved as an answer, so it stays when the team is installed [lc130]
  const fresh = !view.installed.includes("team") && a["team.preset"] === undefined && a["team.roles"] === undefined;
  const choose = (yes: boolean) => setup.update({ features: teamFeatures(yes, view.features, view.installed), answers: { "team.enable": yes, ...(yes && fresh ? { "team.preset": "pair" as const } : {}) } });
  useEffect(() => { if (conn === "up") requestModels(); }, [conn]);
  useEffect(() => { if (on === undefined && ready) choose(true); }, [on, ready]);
  useEffect(() => { if (picking === undefined) from.current?.focus?.(); }, [picking]);

  const containers = view.features.includes("containers");
  const inContainer = runsInContainer(a, view.features);
  const own = catalog === undefined ? undefined : teamState(a, catalog.roles);
  const eff = own === undefined ? undefined : effectiveTeam(own, inContainer, catalog!.roles, catalog!.leadModel, a.defaultModel, list, def, models?.stale);
  const ctx = { def, list, stale: models?.stale };
  const rows = explicit && !inContainer && own !== undefined ? rowPlan(ctx, own, catalog!.roles, catalog!.leadModel) : undefined;
  const unchosen = explicit && catalog !== undefined ? rowPlan(ctx, pickerInit(), catalog.roles, catalog.leadModel) : undefined;

  /** What the owner changed: a model the fallback put there is not their choice. */
  const change = (next: PickerState) => {
    const kept = Object.fromEntries(Object.entries(next.models).filter(([k, v]) => own!.models[k] !== undefined || v !== eff!.state.models[k]));
    setup.update({ answers: { "team.roles": next.selected, "team.models": kept, "team.preset": presetOf({ selected: next.selected, models: kept }, catalog!.roles) ?? "custom" } });
  };
  const slotDefault = (slot: string) => (explicit ? unchosen?.get(slot)?.ref : slot === "lead" ? catalog?.leadModel : catalog?.roles.find((r) => r.key === slot)?.model);
  const pick = (m: ModelRow) => {
    const defaults = { roles: catalog!.roles, lead: catalog!.leadModel, explicit };
    change(picking === "all" ? setModelForAll(eff!.state, refOf(m), defaults, false) : setModel(eff!.state, picking!, refOf(m), defaults));
    setPicking(undefined);
  };
  const useDefault = () => {
    change({ ...eff!.state, models: picking === "all" ? {} : Object.fromEntries(Object.entries(eff!.state.models).filter(([k]) => k !== picking)) });
    setPicking(undefined);
  };

  const preset = eff === undefined ? undefined : presetFrom(NAME, eff.state, catalog!.roles, true);
  const existing = known?.find((p) => p.name === NAME);
  const same = existing !== undefined && preset !== undefined && samePreset(existing, preset);
  const usable = eff !== undefined && pickedRoles(eff.state, catalog!.roles).length > 0;
  const save = (replace: boolean) => {
    if (savePresets(saved(known!, preset!)) && replace) setup.update({ answers: { "team.replacePreset": true } });
  };

  return (
    <>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <QuestionField question={{ id: "team", kind: "yesno", label: "Start a team from the browser?", help: "A lead and workers, each with its own role. It also sets up assignments and the quota guard." }} value={on} onChange={(v) => choose(v === true)} />
      {catalog === undefined ? (items.some((i) => (i.id === "team.jq" || i.id === "jq") && i.state !== "ok")
        ? <p>The team roles could not be read. Check that <code>jq</code> is installed and that the team scripts pass the trust check.</p>
        : <p>The team roles could not be read.</p>) : (
        <>
          {on === true && items.some((i) => i.id === "pi-intercom" && i.state !== "ok") && <p class="setup-error" role="alert">A team needs pi-intercom: install it in step 4.</p>}
          {on === true && (
            <>
              {containers && (
                <QuestionField
                  question={{ id: "teamRun", kind: "choice", label: "Where does the team run?", options: [{ value: "host", label: "On this machine" }, { value: "container", label: "In containers" }] }}
                  value={a["team.run"] ?? "host"} onChange={(v) => setup.update({ answers: { "team.run": v as "host" | "container" } })}
                />
              )}
              {picking !== undefined && (
                <div class="setup-card">
                  <ModelPicker list={list} state={models} current={splitRef(picking === "all" ? undefined : (eff!.state.models[picking] ?? slotDefault(picking)))} default={splitRef(picking === "all" ? undefined : slotDefault(picking))} blocked={startReason} onPick={pick} onClose={() => setPicking(undefined)} />
                  <div class="setup-actions">
                    <button type="button" onClick={() => setPicking(undefined)}>Cancel</button>
                    <button type="button" onClick={useDefault}>Use the default</button>
                  </div>
                </div>
              )}
              {inContainer && <p class="hint">{CONTAINER_MODEL_TEXT}</p>}
              {inContainer && explicit && <p class="setup-error" role="alert">A team in a container cannot use your default model yet. Choose "On this machine", or choose "Keep the current model mix" in Settings, Providers &amp; models.</p>}
              <div hidden={picking !== undefined}>
                <TeamPicker
                  catalog={catalog.roles} state={eff!.state} onChange={change} list={list} lead={catalog.leadModel} note={(key: string) => eff!.notes[key]} effective={rows}
                  onModel={inContainer ? undefined : (slot, target) => { from.current = target as HTMLElement | null; setPicking(slot); }}
                />
              </div>
              {status.kind === "error" && <p class="setup-error" role="alert">{status.text}</p>}
              {known !== undefined && usable && (same ? <p role="status">{status.kind === "saving" ? "Saving the team preset…" : `The team preset "${NAME}" is saved.`}</p>
                : existing === undefined ? <div class="setup-actions"><button type="button" onClick={() => save(false)}>Save as team preset "{NAME}"</button></div>
                  : (
                    <div class="setup-confirm">
                      <p>A preset named "{NAME}" exists and differs from this choice.</p>
                      <div class="setup-actions"><button type="button" onClick={() => save(true)}>Replace the preset "{NAME}"</button></div>
                    </div>
                  ))}
            </>
          )}
        </>
      )}
      <CheckList
        items={items.filter((i) => i.step === 5 || ((i.id === "jq" || i.id === "git") && i.state !== "ok"))} busy={run.busy} note={check.note}
        onFix={(m) => { if (m.t === "setup.fix") run.start(m); }}
        onRecheck={() => { setup.load(); check.recheck(); }} // the team catalogue comes with the state
      />
    </>
  );
}
