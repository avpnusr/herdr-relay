// "Change icon..." [lc126]: choose or drop a picture, crop it to a square, save; or go back to the automatic icon. Hosted by the Shell and opened by `iconDialog`.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { BG_ERROR_TEXT } from "./bgimage.ts";
import { OwnerCrop } from "./OwnerCrop.tsx";
import { loadPicture } from "./owner.ts";
import { SessionIcon } from "./SessionIcon.tsx";
import { iconDialog, saveSessionIcons, saveSessionPicture, sessionIcons, sessionIconsStatus, withoutIcon } from "./sessionicons.ts";
import { sessions, sessionsLoaded } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { WorkDialog } from "./work/dialog.tsx";

export function SessionIconDialog() {
  const name = useSignal(iconDialog);
  return name === undefined ? null : <IconDialog key={name} name={name} />;
}

export function IconDialog({ name }: { name: string }) {
  const st = useSignal(sessionIconsStatus);
  const icons = useSignal(sessionIcons);
  const list = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const [step, setStep] = useState<"reading" | "uploading" | "sent">();
  const [picked, setPicked] = useState<{ picture: HTMLCanvasElement; id: number }>();
  const [failed, setFailed] = useState<string>();
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const refocus = useRef(false);
  const run = useRef(0); // a cancel or closing turns an older attempt into a no-op
  const upload = useRef<AbortController | undefined>(undefined);

  const close = (): void => iconDialog.set(undefined);
  const back = (): void => { if (step === "sent") return; run.current++; upload.current?.abort(); setStep(undefined); setPicked(undefined); setFailed(undefined); refocus.current = true; };
  const open = async (f: File): Promise<void> => {
    if (step !== undefined) return;
    const mine = ++run.current;
    setStep("reading");
    setFailed(undefined);
    const picture = await loadPicture(f);
    if (mine !== run.current) { if (typeof picture !== "string") picture.width = picture.height = 0; return; } // closed while decoding: OwnerCrop never gets it
    setStep(undefined);
    if (typeof picture === "string") setFailed(BG_ERROR_TEXT[picture]);
    else setPicked({ picture, id: mine });
  };
  const save = async (rect: { x: number; y: number; side: number }): Promise<void> => {
    if (step !== undefined || picked === undefined) return;
    const mine = ++run.current;
    setStep("uploading");
    setFailed(undefined);
    const ac = upload.current = new AbortController();
    const result = await saveSessionPicture(name, picked.picture, rect, list.map((s) => s.name), ac.signal);
    if (mine !== run.current || result === "dropped") return;
    if (result === "sent") setStep("sent");
    else if (result === "same") close();
    else { setStep(undefined); setFailed(result === "limit" ? "64 sessions already have their own picture." : BG_ERROR_TEXT[result]); }
  };
  const automatic = (): void => {
    setFailed(undefined);
    if (saveSessionIcons(withoutIcon(sessionIcons.get(), name))) setStep("sent");
    else setFailed(BG_ERROR_TEXT.not_connected);
  };

  useLayoutEffect(() => () => { // closed, or the Shell went away (logout): end the upload and forget the name
    run.current++;
    upload.current?.abort();
    if (iconDialog.get() === name) close();
    // the opener is gone with a deleted session: the focus goes to the list's own button, or the phone's drawer toggle
    queueMicrotask(() => { if (globalThis.document?.body && document.activeElement === document.body) document.querySelector<HTMLElement>('[data-testid="session-new"], [data-testid="drawer-toggle"]')?.focus(); });
  }, []);
  const gone = loaded && !list.some((s) => s.name === name);
  useLayoutEffect(() => { if (gone) close(); }, [gone]);
  useLayoutEffect(() => { // the server's answer: confirmed closes the dialog, anything else keeps it for another try
    if (step !== "sent" || st.kind === "saving") return;
    if (st.kind === "saved") close();
    else { setStep(undefined); setFailed(st.text); }
  }, [step, st.kind]);
  useLayoutEffect(() => { if (picked === undefined && refocus.current) { refocus.current = false; file.current?.focus(); } }, [picked]);

  const onFile = (e: Event): void => {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = ""; // the same picture can be chosen again
    if (f !== undefined) void open(f);
  };
  // files only: a dropped link or text is never read
  const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes("Files") === true;
  const onDragOver = (e: DragEvent): void => { if (!hasFiles(e)) return; e.preventDefault(); setOver(true); };
  const onDragLeave = (e: DragEvent): void => { if (!(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) setOver(false); };
  const onDrop = (e: DragEvent): void => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer!.files[0];
    if (f !== undefined) void open(f);
  };
  const busy = step !== undefined;
  const text = step === "reading" ? "Reading the picture…" : step === "uploading" ? "Uploading…" : step === "sent" ? "Saving…" : failed ?? "";

  return (
    <WorkDialog title={`Icon of ${sanitizeLabel(name)}`} testid="session-icon-dialog" onEscape={close} footer={
      <div class="icon-dlg-foot">
        {Object.hasOwn(icons, name) && <button type="button" data-testid="session-icon-remove" disabled={busy} onClick={automatic}>Use automatic icon</button>}
        <button type="button" data-testid="session-icon-close" onClick={close}>Close</button>
      </div>
    }>
      <div class="icon-dlg" data-over={over ? "true" : undefined} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        {picked === undefined ? (
          <div class="icon-dlg-pick">
            <SessionIcon name={name} size="brand" />
            <label class="bg-pick" aria-disabled={busy ? "true" : undefined}>
              Choose picture
              <input ref={file} type="file" class="bg-file" accept="image/jpeg,image/png,image/webp" disabled={busy} data-testid="session-icon-file" onChange={onFile} />
            </label>
            <span class="hint">or drop it here</span>
          </div>
        ) : <OwnerCrop key={picked.id} square label="Icon picture" picture={picked.picture} busy={busy} locked={step === "sent"} onSave={(r) => void save(r)} onCancel={back} />}
        <p class="bg-status" role="status" data-testid="session-icon-status" data-kind={busy ? "saving" : failed !== undefined ? "error" : "idle"}>{text}</p>
      </div>
    </WorkDialog>
  );
}
