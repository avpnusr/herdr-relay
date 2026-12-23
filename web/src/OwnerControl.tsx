// Settings > Appearance > Your profile [lc91 C]: the owner's name and picture. The name is saved on Enter or when the field loses focus; a picture (chosen or dropped) is cropped first
// and nothing is sent before Save.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { OWNER_NAME_MAX, validOwner } from "../../src/shared/owner.ts";
import { BG_ERROR_TEXT } from "./bgimage.ts";
import { OwnerAvatar } from "./OwnerAvatar.tsx";
import { OwnerCrop } from "./OwnerCrop.tsx";
import { loadPicture, owner, ownerStatus, saveAvatar, saveOwner } from "./owner.ts";
import { Icon } from "./room/Icon.tsx";
import { useSignal } from "./useSignal.ts";

const NAME_RULE = "Use up to 40 characters with at least one letter or digit, and common punctuation only.";

export function OwnerControl() {
  const me = useSignal(owner);
  const st = useSignal(ownerStatus);
  const [draft, setDraft] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [step, setStep] = useState<"reading" | "uploading" | "sent">();
  const [picked, setPicked] = useState<{ picture: HTMLCanvasElement; id: number }>();
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const avatar = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const run = useRef(0); // a cancel, a new picture or leaving the tab turns an older attempt into a no-op
  const upload = useRef<AbortController | undefined>(undefined); // one per Save: a cancel or leaving also ends the request

  const drop = (): void => { run.current++; upload.current?.abort(); };
  const close = (): void => { drop(); setStep(undefined); setPicked(undefined); refocus.current = true; };
  const cancel = (): void => { if (step === "sent") return; setFailed(undefined); close(); };
  const open = async (f: File): Promise<void> => {
    if (step !== undefined) return;
    const mine = ++run.current;
    setStep("reading");
    setFailed(undefined);
    const picture = await loadPicture(f);
    if (mine !== run.current) { if (typeof picture !== "string") picture.width = picture.height = 0; return; } // left while decoding: OwnerCrop never gets it, so free it here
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
    const result = await saveAvatar(picked.picture, rect, ac.signal);
    if (mine !== run.current || result === "dropped") return;
    if (result === "sent") setStep("sent");
    else if (result === "same") close();
    else { setStep(undefined); setFailed(BG_ERROR_TEXT[result]); }
  };
  useLayoutEffect(() => drop, []);
  useLayoutEffect(() => { // the server's answer to Save: confirmed closes the crop, anything else keeps it for another try
    if (step !== "sent" || st.kind === "saving") return;
    if (st.kind === "saved") close();
    else { setStep(undefined); setFailed(st.text); }
  }, [step, st.kind]);
  useLayoutEffect(() => { if (picked === undefined && refocus.current) { refocus.current = false; avatar.current?.focus(); } }, [picked]);

  const commit = (e: Event): void => {
    const next = { name: (e.currentTarget as HTMLInputElement).value.trim(), avatar: me.avatar };
    if (validOwner(next) === undefined) { setFailed(NAME_RULE); return; } // the typed text stays
    setFailed(undefined);
    setDraft(undefined);
    saveOwner(next);
  };
  const onFile = (e: Event): void => {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    input.value = ""; // the same picture can be chosen again
    if (f !== undefined) void open(f);
  };
  // files only: a dropped link or text keeps the browser's own behaviour and is never read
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
  const text = step === "reading" ? "Reading the picture…" : step === "uploading" ? "Uploading…" : failed ?? (st.kind === "saving" ? "Saving…" : picked === undefined ? st.text ?? "" : "");

  return (
    <div class="owner-control" data-over={over ? "true" : undefined} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {picked === undefined ? (
        <div class="owner-card">
          <button ref={avatar} type="button" class="owner-avatar" data-testid="owner-avatar" data-first-focus aria-label="Change your picture" disabled={busy} onClick={() => file.current?.click()}>
            <OwnerAvatar size={96} />
            <span class="owner-cam"><Icon name="camera" /></span>
          </button>
          <div class="owner-fields">
            <label class="owner-name">
              Display name
              <input type="text" data-testid="owner-name" maxLength={OWNER_NAME_MAX} placeholder="You" autocomplete="off" dir="auto" value={draft ?? me.name} onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)} onChange={commit} />
            </label>
            <div class="bg-picture">
              <label class="bg-pick" data-testid="owner-pick" aria-disabled={busy ? "true" : undefined}>
                Upload picture
                <input ref={file} type="file" class="bg-file" accept="image/jpeg,image/png,image/webp" disabled={busy} data-testid="owner-file" onChange={onFile} />
              </label>
              {me.avatar !== "" && <button type="button" class="bg-remove" data-testid="owner-default" disabled={busy} onClick={() => { setFailed(undefined); saveOwner({ name: me.name, avatar: "" }); }}>Restore default</button>}
            </div>
          </div>
        </div>
      ) : <OwnerCrop key={picked.id} picture={picked.picture} busy={busy} locked={step === "sent"} onSave={(r) => void save(r)} onCancel={cancel} />}
      <p class="bg-status" role="status" data-testid="owner-status" data-kind={step === "reading" || step === "uploading" ? "saving" : failed !== undefined ? "error" : st.kind}>{text}</p>
    </div>
  );
}
