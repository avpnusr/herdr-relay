// Settings > Background: the scope (this session / default), the choice, the four preset swatches, a picture, the picture strength (stored as the dimming), the per-device switch and the contrast note. Takes no props:
// the session comes from the route. Every decision is in bgsettings.ts; texts are text nodes, nothing sets a style attribute. The `backgrounds` pending (background.ts) is imported
// here eagerly, so it is registered before the first `settings` push whichever view is open.
import { useEffect, useRef, useState } from "preact/hooks";
import { BG_DIMS, BG_PRESET_IDS, type BgChoice, type BgDim } from "../../src/shared/background.ts";
import { backgrounds, backgroundsStatus, bgOff, chooseFile, saveChoice, setBgOff, withDim, type BgScope } from "./background.ts";
import { BG_ERROR_TEXT, type BgError } from "./bgimage.ts";
import { ChipGroup } from "./ChipGroup.tsx";
import { BG_DIM_HELP, BG_DIM_LABELS, BG_KIND_LABELS, BG_NOTE, BG_PRESET_NAMES, bgStatusText, chooseKind, choosePreset, currentChoice, dimFor, scopeSessionOf, type BgKind } from "./bgsettings.ts";
import { parseRoute } from "./route.ts";
import { useSignal } from "./useSignal.ts";

export function BackgroundControl() {
  const b = useSignal(backgrounds);
  const st = useSignal(backgroundsStatus);
  const off = useSignal(bgOff);
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const session = scopeSessionOf(parseRoute(hash));
  const [wantSession, setWantSession] = useState(true); // preselected: the session when there is one, else Default
  const scope: BgScope = session !== undefined && wantSession ? { kind: "session", name: session } : { kind: "default" };
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<BgError | undefined>();
  const file = useRef<HTMLInputElement>(null);

  const cur = currentChoice(b, scope);
  const kind: BgKind = cur === undefined ? "inherit" : cur.kind;
  const kinds: readonly BgKind[] = scope.kind === "session" ? ["inherit", "none", "preset", "image"] : ["none", "preset", "image"];
  const hasDim = cur !== undefined && cur.kind !== "none";

  const save = (c: BgChoice | "inherit"): void => { setFailed(undefined); saveChoice(scope, c); };
  const onKind = (k: BgKind): void => {
    const c = chooseKind(scope, k, cur);
    if (c !== undefined) save(c);
    else if (k === "image") file.current?.click(); // a picture needs a file
  };
  const onFile = async (e: Event): Promise<void> => {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = ""; // the same picture can be chosen again
    if (f === undefined) return;
    setBusy(true);
    setFailed(undefined);
    const err = await chooseFile(scope, f, dimFor(cur, "image"));
    setBusy(false);
    setFailed(err);
  };
  const statusText = busy ? "Uploading…" : failed !== undefined ? BG_ERROR_TEXT[failed] : st.kind === "saving" ? "Saving…" : bgStatusText(st.text);
  const statusKind = busy ? "saving" : failed !== undefined ? "error" : st.kind;

  return (
    <div class="bg-control">
      {session !== undefined && (
        <ChipGroup ids={["session", "default"] as const} labels={{ session: `This session: ${session}`, default: "Default" }} current={scope.kind} onChoose={(id) => { setFailed(undefined); setWantSession(id === "session"); }} label="Apply to" testPrefix="bg-scope" selectOnArrow={false} />
      )}
      <ChipGroup ids={kinds} labels={BG_KIND_LABELS} current={kind} onChoose={onKind} label="Background" testPrefix="bg-kind" disabled={busy} selectOnArrow={false} />
      <div class="bg-swatches" role="group" aria-label="Presets">
        {BG_PRESET_IDS.map((id) => (
          <button key={id} type="button" class="bg-swatch" data-bgp={String(id)} data-testid={`bg-swatch-${id}`} aria-pressed={cur?.kind === "preset" && cur.id === id ? "true" : "false"} onClick={() => save(choosePreset(cur, id))}>
            <span>{BG_PRESET_NAMES[id]}</span>
          </button>
        ))}
      </div>
      <div class="bg-picture">
        <label class="bg-pick" data-testid="bg-pick" aria-disabled={busy ? "true" : undefined}>
          Choose a picture…
          <input ref={file} type="file" class="bg-file" accept="image/*" disabled={busy} data-testid="bg-file" onChange={onFile} />
        </label>
        {cur?.kind === "image" && <button type="button" class="bg-remove" data-testid="bg-remove" onClick={() => save(scope.kind === "session" ? "inherit" : { kind: "none" })}>Remove picture</button>}
      </div>
      <ChipGroup ids={BG_DIMS} labels={BG_DIM_LABELS} current={hasDim ? cur.dim : undefined} onChoose={(d: BgDim) => { if (hasDim) save(withDim(cur, d)); }} label="Picture strength" testPrefix="bg-dim" disabled={!hasDim} selectOnArrow={false} />
      <p class="delay-note">{BG_DIM_HELP}</p>
      <button type="button" class="bg-switch" data-testid="bg-switch" aria-label="Show backgrounds on this device" aria-pressed={off ? "false" : "true"} onClick={() => setBgOff(!off)}>Show backgrounds on this device: {off ? "Off" : "On"}</button>
      <p class="delay-note">{BG_NOTE}</p>
      <p class="bg-status" role="status" data-testid="bg-status" data-kind={statusKind}>{statusText}</p>
    </div>
  );
}
