// "Create your first team": the New session dialog itself, filled in. It starts the team the way it always does.
import { useEffect, useRef, useState } from "preact/hooks";
import { containerChoice, containerFlag, containersStatus } from "../containers.ts";
import { suggestDirs } from "../lifecycle.ts";
import { NewSessionDialog } from "../NewSessionDialog.tsx";
import { sendNewSession, sessions, trees } from "../store.ts";
import { useSignal } from "../useSignal.ts";

export function FirstTeam({ dir, preset, container, notice, onClose }: { dir: string; preset: string; container: boolean; notice?: string | undefined; onClose(): void }) {
  const list = useSignal(sessions);
  const all = useSignal(trees);
  const cstatus = useSignal(containersStatus);
  const [onHost, setOnHost] = useState(false);
  const open = useRef(false); // once the dialog is up it stays: what is typed in it must not be lost
  const cancel = useRef<HTMLButtonElement>(null);
  const choice = containerChoice(cstatus);
  if (!container || choice.show || onHost) open.current = true;
  useEffect(() => { if (!open.current) cancel.current?.focus(); }, []);

  // the dialog drops a container wish it cannot meet without a word: ask first
  if (!open.current) {
    return (
      <div class="backdrop" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }}>
        <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="first-host">
          <div class="dialog-body">
            <p id="first-host">Containers are not ready: this team would run on this machine.</p>
            {choice.text !== undefined && <p class="hint">{choice.text}</p>}
          </div>
          <div class="dialog-actions">
            <button type="button" ref={cancel} onClick={onClose}>Cancel</button>
            <button type="button" class="primary" onClick={() => setOnHost(true)}>Run on this machine</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <NewSessionDialog
      existing={list.map((s) => s.name)} dirs={suggestDirs(all)} dir={dir} preset={preset} container={container && !onHost} room {...(notice !== undefined ? { notice } : {})}
      onSubmit={(n, d, r, c, m, one, extras, extraModel) => sendNewSession(n, d, r, containerFlag(c === true, cstatus), m, one, extras, extraModel)}
      onCancel={onClose}
    />
  );
}
