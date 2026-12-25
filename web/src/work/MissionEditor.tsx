// Create or edit a mission [lc98-f2a]. It keeps the input through every refusal; the caller closes it on success. Mount it inside `.shell`.
import "./work.css";
import { useState } from "preact/hooks";
import { Button } from "../ui/Button.tsx";
import { WorkDialog } from "./dialog.tsx";
import { OBJECTIVE_MAX, TITLE_MAX, editorDirty, editorDraft, editorForm, editorProblem, type EditorForm } from "./missionlogic.ts";
import type { MissionDraft, MissionValue } from "./types.ts";

export interface MissionEditorProps {
  /** Absent = a new mission. Give the newest record: a retry after `changed` carries its `rev`. */
  mission?: MissionValue;
  /** What a new mission starts with: an idea's words. */
  initial?: { title: string; objective: string };
  busy?: boolean;
  /** The last save was refused with `changed`. */
  stale?: boolean;
  error?: string;
  onSubmit(draft: MissionDraft): void;
  onClose(): void;
}

const value = (e: Event): string => (e.currentTarget as HTMLInputElement).value;

export function MissionEditor({ mission, initial, busy = false, stale = false, error, onSubmit, onClose }: MissionEditorProps) {
  const [opened] = useState(() => mission);
  const [start] = useState<MissionValue | undefined>(() => mission ?? (initial === undefined ? undefined : { ...initial, criteria: [], rev: 0 }));
  const [f, setF] = useState<EditorForm>(() => editorForm(start));
  const [ask, setAsk] = useState(false);
  const reason = editorProblem(f, opened);
  const patch = (p: Partial<EditorForm>) => { setAsk(false); setF((c) => ({ ...c, ...p })); };
  const close = () => { if (!busy && editorDirty(f, start)) setAsk(true); else onClose(); }; // only what was typed is worth asking about
  const submit = () => { if (!busy && reason === undefined) onSubmit(editorDraft(f, opened, mission?.rev)); };
  return (
    <WorkDialog title={opened === undefined ? "New mission" : "Edit mission"} testid="mission-editor" onEscape={() => (ask ? setAsk(false) : close())} footer={
      <>
        {stale && <p class="w-bad" role="alert" data-testid="mission-stale">Someone else changed this mission. Your input is kept; saving again writes what you changed over it.</p>}
        {error !== undefined && <p class="w-bad" role="alert" data-testid="mission-editor-error" dir="auto">{error}</p>}
        <p class="w-note" id="w-mission-why" aria-live="polite">{reason}</p>
        {ask ? (
          <div class="w-ask" role="group" aria-label="Discard">
            <p>Discard what you entered?</p>
            <div class="w-foot">
              <Button onClick={() => setAsk(false)}>Keep editing</Button>
              <Button variant="primary" data-testid="mission-discard" onClick={onClose}>Discard</Button>
            </div>
          </div>
        ) : (
          <div class="w-foot">
            <Button data-testid="mission-editor-cancel" onClick={close}>Cancel</Button>
            <Button variant="primary" data-testid="mission-save" aria-describedby="w-mission-why" disabled={busy || reason !== undefined} onClick={submit}>
              {busy ? "Saving…" : opened === undefined ? "Create mission" : "Save"}
            </Button>
          </div>
        )}
      </>
    }>
      <label class="w-field">
        Title
        <input type="text" data-testid="mission-title" autocomplete="off" maxLength={TITLE_MAX} value={f.title} onInput={(e) => patch({ title: value(e) })} />
      </label>
      <label class="w-field">
        Objective
        <textarea rows={4} data-testid="mission-objective" maxLength={OBJECTIVE_MAX} value={f.objective} onInput={(e) => patch({ objective: value(e) })} />
      </label>
      <label class="w-field">
        Success criteria (optional, one per line)
        <textarea rows={5} data-testid="mission-criteria" value={f.criteria} onInput={(e) => patch({ criteria: value(e) })} />
      </label>
    </WorkDialog>
  );
}
