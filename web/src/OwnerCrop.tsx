// The crop step of the profile card [lc91 C]: drag or pinch the picture under a round mask, zoom with the slider, see the round result. Canvas only: the CSP allows no blob: picture.
// It holds the crop and nothing else; OwnerControl encodes and saves.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { cropRect, gesture, initialCrop, keyCrop, zoomTo, ZOOM_MAX, ZOOM_MIN, type Point } from "./cropmath.ts";

interface Props {
  /** the work canvas of loadPicture; it is emptied when this step goes away */
  picture: HTMLCanvasElement;
  busy: boolean;
  /** the change is sent: there is nothing left to cancel */
  locked: boolean;
  onSave(rect: { x: number; y: number; side: number }): void;
  onCancel(): void;
  /** a session icon: square mask and preview (the owner's picture is round) */
  square?: boolean;
  /** what the picture is, for the canvas's name */
  label?: string;
}

export function OwnerCrop({ picture, busy, locked, onSave, onCancel, square, label = "Your picture" }: Props) {
  const size = { w: picture.width, h: picture.height };
  const [crop, setCrop] = useState(() => initialCrop(size));
  const stage = useRef<HTMLCanvasElement>(null);
  const round = useRef<HTMLCanvasElement>(null);
  const points = useRef(new Map<number, Point>());
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useLayoutEffect(() => { // Escape drops the crop only: SettingsPanel closes itself in the document capture phase, so this listens one step earlier
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      cancel.current();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  useLayoutEffect(() => {
    stage.current?.focus();
    return () => { picture.width = picture.height = 0; };
  }, [picture]);
  useLayoutEffect(() => {
    const r = cropRect(crop, size);
    for (const c of [stage.current, round.current]) c?.getContext("2d")?.drawImage(picture, r.x, r.y, r.side, r.side, 0, 0, c.width, c.height);
  }, [crop, picture]);

  const down = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const move = (e: PointerEvent): void => {
    if (!points.current.has(e.pointerId)) return;
    const before = [...points.current.values()];
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = [...points.current.values()];
    const view = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect().width;
    setCrop((c) => gesture(c, size, before, after, view));
  };
  const up = (e: PointerEvent): void => { points.current.delete(e.pointerId); };
  const key = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || keyCrop(crop, size, e.key, e.shiftKey) === undefined) return; // Ctrl and minus stays the browser's zoom
    e.preventDefault();
    setCrop((c) => keyCrop(c, size, e.key, e.shiftKey)!);
  };

  return (
    <div class={square ? "owner-crop is-square" : "owner-crop"} data-testid="owner-crop">
      <div class="owner-stage">
        <canvas ref={stage} width={512} height={512} tabIndex={0} role="application" aria-label={`${label}: arrow keys move it, plus and minus zoom`} onKeyDown={key} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} />
      </div>
      <div class="owner-crop-side">
        <canvas ref={round} class="owner-round" width={128} height={128} role="img" aria-label="Preview" />
        <label class="owner-zoom">
          Zoom
          <input type="range" data-testid="owner-zoom" min={ZOOM_MIN} max={ZOOM_MAX} step={0.01} value={crop.zoom} onInput={(e) => { const z = Number((e.currentTarget as HTMLInputElement).value); setCrop((c) => zoomTo(c, size, z)); }} />
        </label>
        <div class="bg-picture">
          <button type="button" class="primary bg-remove" data-testid="owner-crop-save" disabled={busy} onClick={() => onSave(cropRect(crop, size))}>Save</button>
          <button type="button" class="bg-remove" data-testid="owner-crop-cancel" disabled={locked} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
