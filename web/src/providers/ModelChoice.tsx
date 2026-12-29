// [lc130-u2a] The one question: which model new sessions get. Saved at once as `modelDefault`; pi's own default is never changed.
// "Keep the current model mix" is `unset` (each role keeps its built-in model); leaving it first names the saved presets that would change.
import { useEffect, useState } from "preact/hooks";
import { validLaunchRef, type ModelDefault } from "../../../src/shared/launchmodels.ts";
import { ModelButton, ModelPicker } from "../ModelPicker.tsx";
import { knownDefault, refOf, splitRef } from "../modelpicker.ts";
import { pendings, type Pending } from "../pendingsetting.ts";
import { failoverOffForNewInstall } from "../quotaguard.ts";
import { connection, modelsState, requestModels, requestTeamCatalog, teamCatalog, teamMeta } from "../store.ts";
import { modelDefault, presets } from "../teampresets.ts";
import { useSignal } from "../useSignal.ts";
import { affectedPresets, type AffectedPreset } from "./providerlogic.ts";

export interface ModelChoiceProps {
  /** An install that already runs: it may keep what it has. */
  existing: boolean;
  /** Keeps the radios of the wizard and of Settings apart. */
  group: string;
  /** A model to start with (an old setup draft's fallback); it is not saved until chosen. */
  prefill?: string | undefined;
}

/**
 * [lc130-u2c] A new install that leaves the question as it is takes what was preselected: Pi's default. With saved presets (their open roles would change) or before the
 * settings arrived, nothing is saved.
 */
export function savePiIfUnchosen(): void {
  if (modelDefault.get().mode === "unset" && presets.get()?.length === 0) (pendings.get("modelDefault") as unknown as Pending<ModelDefault>).save({ mode: "pi" });
}

/** What a new install saves when step 4 is left: the model choice above, and no switching to another provider [lc130-u3b]. */
export function saveNewInstallChoices(): void {
  savePiIfUnchosen();
  if (presets.get() !== undefined) failoverOffForNewInstall(); // before the settings arrived "return" is a guess
}

export function ModelChoice({ existing, group, prefill }: ModelChoiceProps) {
  const pending = pendings.get("modelDefault") as unknown as Pending<ModelDefault>; // made by teampresets.ts
  const conn = useSignal(connection);
  const def = useSignal(modelDefault);
  const status = useSignal(pending.status);
  const list = useSignal(presets);
  const catalog = useSignal(teamCatalog);
  const meta = useSignal(teamMeta);
  const models = useSignal(modelsState);
  const [ask, setAsk] = useState<{ next: ModelDefault; affected: AffectedPreset[] }>();
  const [picking, setPicking] = useState(false);
  useEffect(() => { if (conn === "up") { requestModels(); requestTeamCatalog(); } }, [conn]);

  const ready = conn === "up" && list !== undefined; // before the settings arrived, "keep" would be a guess
  const shown = ask?.next ?? def;
  const checked = picking ? "model" : shown.mode !== "unset" ? shown.mode : existing ? "keep" : "pi"; // a new install: preselected, saved when the step is left
  const usually = knownDefault(models?.list);
  const value = shown.mode === "model" ? shown.ref : prefill;
  const choose = (next: ModelDefault) => {
    setPicking(false);
    setAsk(undefined);
    if (def.mode === "unset" && next.mode !== "unset") {
      const ref = next.mode === "model" ? next.ref : usually;
      const affected = affectedPresets(list ?? [], catalog ?? undefined, meta?.lead, ref);
      if (affected.length > 0) { setAsk({ next, affected }); return; }
    }
    pending.save(next);
  };
  const openPicker = () => { setAsk(undefined); setPicking(!picking); };
  const radio = (v: "keep" | "pi" | "model", label: string, onChange: () => void) => (
    <label class="setup-pick">
      <input type="radio" name={`model-default-${group}`} value={v} checked={checked === v} onChange={onChange} />
      <span>{label}</span>
    </label>
  );

  return (
    <>
      <fieldset class="setup-question" disabled={!ready}>
        <legend>Which model should new sessions use?</legend>
        {existing && radio("keep", "Keep the current model mix", () => choose({ mode: "unset" }))}
        {radio("pi", usually === undefined ? "Use Pi's default" : `Use Pi's default (usually ${usually})`, () => choose({ mode: "pi" }))}
        {radio("model", "Use this model in Relay", () => { if (value !== undefined) choose({ mode: "model", ref: value }); else { setAsk(undefined); setPicking(true); } })}
        {value === undefined
          ? <button type="button" data-testid="setup-model" onClick={openPicker}>Choose a model</button>
          : <ModelButton testid="setup-model" label="new sessions" value={value} isDefault={false} list={models?.list} onClick={openPicker} />}
      </fieldset>
      {picking && (
        <ModelPicker
          list={models?.list} state={models} current={splitRef(value)} default={undefined}
          blocked={(_, m) => (validLaunchRef(refOf(m)) ? undefined : "This id cannot start a session")}
          onPick={(m) => choose({ mode: "model", ref: refOf(m) })}
          onClose={() => setPicking(false)}
        />
      )}
      {ask !== undefined && (
        <div class="setup-confirm" role="group" aria-label="Saved presets that would change">
          <p>These saved presets have roles without a saved model. They would start with the new model:</p>
          <ul class="prov-affected">{ask.affected.map((p) => <li key={p.name}>{p.name}: {p.roles.join(", ")}</li>)}</ul>
          <div class="setup-actions">
            <button type="button" class="primary" onClick={() => { pending.save(ask.next); setAsk(undefined); }}>Use it</button>
            <button type="button" onClick={() => setAsk(undefined)}>Cancel</button>
          </div>
        </div>
      )}
      <p class="setup-said" role="status">{status.text ?? ""}</p>
      <p class="hint">pi's own default stays as it is. With a default chosen here, teams cannot start in container sessions.</p>
    </>
  );
}
