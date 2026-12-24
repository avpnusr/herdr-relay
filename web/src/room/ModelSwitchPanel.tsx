// [lc90 t9] Changing a running agent's model, in the drawer: the panel that takes the tab content's place (picker, then confirm) and the one status line under the tabs.
// The list is the agent's own registry (model.get). Nothing here says the target is in use; that comes from modelswitch.ts. Names and ids are text nodes only.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ModelRow } from "../../../src/shared/models.ts";
import { ctxText, refOf } from "../modelpicker.ts";
import { ModelPicker } from "../ModelPicker.tsx";
import { askModel, CODE_TEXT, setModel, shortModel, switches, switchOf, type SwitchLine, type Target, type When } from "../modelswitch.ts";
import { useSignal } from "../useSignal.ts";

/** Codes a second ask cannot change. */
const FINAL: ReadonlySet<string> = new Set(["not_pi", "container", "gone"]);

export interface ModelSwitchPanelProps {
  target: Target;
  name: string;
  /** The pane is working right now; the list's `busy` also counts. */
  working: boolean;
  /** The role's configured model: what a relaunch starts on. */
  configured?: string;
  /** What else the header's popover knows (fallback, configured, last used): a phone has no hover. */
  notes?: readonly string[];
  /** Start at the confirmation of this model ("Switch to configured model") once the agent's list is here [lc94-p10b]. */
  initial?: { p: string; id: string };
  onClose: () => void;
}

export function ModelSwitchPanel({ target, name, working, configured, notes = [], initial, onClose }: ModelSwitchPanelProps) {
  const s = switchOf(useSignal(switches), target.session, target.pane, target.gen);
  const [chosen, setChosen] = useState<ModelRow | undefined>(undefined);
  const [when, setWhen] = useState<When>("settled");
  const root = useRef<HTMLElement>(null);
  const was = useRef<ModelRow | undefined>(undefined);
  const info = s?.info;
  const current = info?.current ?? undefined;
  const list = info?.list;
  const nameOfModel = (p: string, id: string): string => list?.models.find((m) => m.p === p && m.id === id)?.name ?? shortModel({ provider: p, model: id });
  const busy = info?.busy === true || working;
  const preset = useRef(initial);
  const offered = preset.current === undefined ? undefined : list?.models.find((m) => m.p === preset.current!.p && m.id === preset.current!.id);
  const notOffered = initial !== undefined && list !== undefined && list.models.every((m) => m.p !== initial.p || m.id !== initial.id);
  useEffect(() => {
    if (offered === undefined || (current !== undefined && offered.p === current.provider && offered.id === current.model)) return;
    preset.current = undefined; // once: "Back" goes to the list
    setChosen(offered);
  }, [offered]);

  useEffect(() => { // focus follows the step; the picker focuses its own rows when it appears
    const el = root.current;
    const before = was.current;
    was.current = chosen;
    if (el === null) return;
    if (chosen !== undefined) el.querySelector<HTMLElement>('[data-testid="drawer-model-apply"]')?.focus();
    else if (before !== undefined) [...el.querySelectorAll<HTMLElement>("[data-ref]")].find((r) => r.dataset.ref === refOf(before))?.focus();
    else if (!el.contains(document.activeElement)) el.focus();
  }, [chosen]);

  const onKeyDown = (e: KeyboardEvent): void => { // the picker takes its own Escape first
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (chosen !== undefined) setChosen(undefined); else onClose();
  };
  const apply = (): void => {
    if (chosen === undefined) return;
    setModel(target, { provider: chosen.p, model: chosen.id }, busy ? when : "now");
    onClose();
  };
  const row = (label: string, p: string, id: string) => (
    <p class="r-ms-row" dir="auto"><b>{label}</b> {p} · {nameOfModel(p, id)} <code>{p}/{id}</code></p>
  );

  return (
    <section class="r-ms" data-testid="drawer-model-panel" aria-label={`Change the model of ${name}`} ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <div class="r-ms-head">
        <h3>Change model</h3>
        <button type="button" class="r-btn" data-testid="drawer-model-close" onClick={onClose}>Close</button>
      </div>
      {info === undefined && (
        <>
          <p class="r-dp" role="status">{s?.code === undefined ? `Asking ${name} for its models…` : CODE_TEXT[s.code]}</p>
          {s?.code !== undefined && !FINAL.has(s.code) && <button type="button" class="r-btn" data-testid="drawer-model-retry" onClick={() => askModel(target)}>Try again</button>}
        </>
      )}
      {info !== undefined && current === undefined && <p class="r-dp">{name} has no model selected. Choose one in its terminal.</p>}
      {info !== undefined && current !== undefined && (
        <>
          {chosen === undefined && (
            <>
              {row("Now:", current.provider, current.model)}
              {notes.map((n) => <p class="r-dp r-dim" dir="auto" key={n}>{n}</p>)}
              {notOffered && <p class="r-ms-warn">The configured model is not in this agent's list. Choose another one.</p>}
              {s?.pending !== undefined && <p class="r-dp r-dim" dir="auto">A change to {shortModel(s.pending.to)} is waiting. A new one replaces it.</p>}
            </>
          )}
          {/* kept mounted while confirming, so Back returns to the same step */}
          <div hidden={chosen !== undefined}>
            <ModelPicker
              list={list!} state={{ phase: "ok", list: list! }} current={{ p: current.provider, id: current.model }} default={list!.default}
              onPick={(m) => { if (m.p === current.provider && m.id === current.model) onClose(); else setChosen(m); }}
              onClose={onClose} onRefresh={() => askModel(target)}
            />
          </div>
          {chosen !== undefined && (
            <div class="r-ms-confirm" data-testid="drawer-model-confirm">
              {row("Now:", current.provider, current.model)}
              {row("New:", chosen.p, chosen.id)}
              {busy && (
                <fieldset class="r-ms-when">
                  <legend>When</legend>
                  <label><input type="radio" name="r-ms-when" data-testid="drawer-model-when-settled" checked={when === "settled"} onChange={() => setWhen("settled")} />After this task</label>
                  <label><input type="radio" name="r-ms-when" data-testid="drawer-model-when-now" checked={when === "now"} onChange={() => setWhen("now")} />Now</label>
                </fieldset>
              )}
              {busy && when === "now" && <p class="r-dp">{name} finishes the current answer on {nameOfModel(current.provider, current.model)}. The next step uses {chosen.name}.</p>}
              {info.tokens !== null && chosen.ctx !== undefined && info.tokens > chosen.ctx && (
                <p class="r-ms-warn">This conversation holds about {ctxText(info.tokens)} tokens; {chosen.name} takes {ctxText(chosen.ctx)}. pi may have to shorten it, or the next answer can fail.</p>
              )}
              <p class="r-dp r-dim" dir="auto">{configured !== undefined ? `Only this session. If the team is relaunched, ${name} starts on ${configured} again.` : "Only this session. A relaunch restores the configured model."}</p>
              <div class="r-ms-acts">
                <button type="button" class="r-btn" data-testid="drawer-model-back" onClick={() => setChosen(undefined)}>Back</button>
                <button type="button" class="r-btn is-primary" data-testid="drawer-model-apply" disabled={s?.requested !== undefined} onClick={apply}>Change model</button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The live region is always there, so a new text is read out. */
export function ModelSwitchLine({ line, onCancel, onDismiss }: { line: SwitchLine | undefined; onCancel: () => void; onDismiss: () => void }) {
  return (
    <div class="r-ms-line" role="status" data-testid="drawer-model-line" data-state={line?.state}>
      {line !== undefined && (
        <>
          <span dir="auto">{line.text}</span>
          {line.cancel === true && <button type="button" class="r-btn" data-testid="drawer-model-cancel" onClick={onCancel}>Cancel change</button>}
          {line.dismiss === true && <button type="button" class="r-btn" data-testid="drawer-model-dismiss" onClick={onDismiss}>Dismiss</button>}
        </>
      )}
    </div>
  );
}
