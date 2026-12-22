// The state of "attach a picture to a reply" (attach picture spec rev 2 + plan amendments A1): at most one pick in flight per pane, the status line per pane, and the rule where the
// finished upload's path goes. The pipeline itself is attachment.ts. Memory only; everything is dropped on logout (resetAttach, through promptHooks.reset). This module is imported eagerly
// (ReplyDialog -> PaneTerminal), so its logout hook is registered before any login.
import { sanitizeLabel } from "../../src/shared/text.ts";
import { appendPath, ATT_ERROR_TEXT, NO_ROOM_TEXT, prepareAttachment, uploadAttachment, type AttError, type AttType, type Prepared } from "./attachment.ts";
import { composerState, draftOf, setDraft } from "./composer.ts";
import { paneKey } from "./panes.ts";
import { promptHooks, signal, type Signal } from "./store.ts";

export interface AttachLine { kind: "preparing" | "uploading" | "waiting" | "added" | "error"; text: string }
/** The upload is done but its send is not settled (sending, or in doubt): the picker stays usable, the path is added at settle time. */
export const WAIT_TEXT = "The picture is added when the reply is confirmed (send again or check the pane).";
export const attachState: Signal<ReadonlyMap<string, AttachLine>> = signal<ReadonlyMap<string, AttachLine>>(new Map()); // keyed by paneKey(session, pane)
/** Bumps after every append: the dialog restores the caret (the textarea is controlled and its value just changed). */
export const attachAppended: Signal<number> = signal(0);

export interface AttachDeps { prepare(f: File): Promise<Prepared | AttError>; upload(b: Blob, t: AttType): Promise<{ path: string } | AttError> }
const realDeps: AttachDeps = { prepare: prepareAttachment, upload: (b, t) => uploadAttachment(b, t) };

let epoch = 0; // bumped on logout: a completion that started under an older epoch is discarded (it must never land in the next login's drafts)
const inFlight = new Set<string>();
const waiters = new Set<() => void>(); // unsubscribers of completions waiting for a send to settle

const setLine = (key: string, line: AttachLine | undefined): void => {
  const m = new Map(attachState.get());
  if (line === undefined) m.delete(key); else m.set(key, line);
  attachState.set(m);
};

/** A picture is on its way into a reply (its draft is written only when it is done) [lc77]. */
export const attachBusy = (): boolean => [...attachState.get().values()].some((l) => l.kind === "preparing" || l.kind === "uploading" || l.kind === "waiting");

export function attachView(line: AttachLine | undefined): { pickDisabled: boolean; status?: string; statusKind?: "busy" | "ok" | "error" } {
  if (line === undefined) return { pickDisabled: false };
  const busy = line.kind === "preparing" || line.kind === "uploading";
  return { pickDisabled: busy, status: line.text, statusKind: busy || line.kind === "waiting" ? "busy" : line.kind === "added" ? "ok" : "error" };
}

/** The caret of the textarea clamped to the text it now holds (the text only grows at the end, so a saved caret stays valid; this is the safety net). */
export function clampSel(sel: { start: number; end: number } | undefined, len: number): { start: number; end: number } | undefined {
  if (sel === undefined) return undefined;
  const start = Math.max(0, Math.min(sel.start, len));
  return { start, end: Math.max(start, Math.min(sel.end, len)) };
}

/** "Added: <name>, <w>x<h>, <size>": the name is sanitized and cut to 40 characters, nothing else from the file reaches the text. */
export function addedText(name: string, w: number, h: number, bytes: number): string {
  const size = bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `Added: ${sanitizeLabel(name, 40)}, ${w}x${h}, ${size}`;
}

/**
 * Starts one pick for a pane. false when one is already in flight for it. (session, pane) and the epoch are captured NOW: the path is appended to THAT pane's draft even when the dialog is
 * closed or shows another pane, at the END of whatever the draft holds by then. If a Send of this pane is in flight when the upload finishes, the append waits until the send settles: appending
 * earlier would make the draft differ from the sent text, `delivered()` would keep it, and a second Send would deliver the text twice. After a delivery the draft is gone, so the path becomes a
 * NEW draft holding only `picture: <path>`; after a failed send it is appended to the kept draft.
 */
export function startAttach(session: string, pane: string, file: File, deps: AttachDeps = realDeps): boolean {
  const key = paneKey(session, pane);
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  const mine = epoch;
  const current = (): boolean => mine === epoch;
  let held = true; // this pick holds the pane's in-flight slot until it finishes OR starts waiting for a send (then a new pick is fine)
  const release = (): void => { if (held) { held = false; inFlight.delete(key); } };
  const show = (line: AttachLine): void => { if (!inFlight.has(key)) setLine(key, line); }; // a newer pick's own line is not overwritten
  const finish = (line: AttachLine): void => { release(); show(line); };
  const fail = (e: AttError): void => finish({ kind: "error", text: ATT_ERROR_TEXT[e] });
  const append = (path: string, prep: Prepared): void => {
    const r = appendPath(draftOf(session, pane).text, path);
    if (!r.ok) { finish({ kind: "error", text: NO_ROOM_TEXT }); return; }
    setDraft(session, pane, r.text);
    attachAppended.set(attachAppended.get() + 1);
    finish({ kind: "added", text: addedText(file.name, prep.w, prep.h, prep.blob.size) });
  };
  setLine(key, { kind: "preparing", text: "Preparing…" });
  void (async () => {
    try {
      const prep = await deps.prepare(file);
      if (!current()) return;
      if (typeof prep === "string") { fail(prep); return; }
      setLine(key, { kind: "uploading", text: "Uploading…" });
      const up = await deps.upload(prep.blob, prep.type);
      if (!current()) return;
      if (typeof up === "string") { fail(up); return; }
      // a send of THIS pane's draft is in flight or in doubt (`unconfirmed`: a timeout or a lost socket, its result may still arrive): wait for its outcome (a result, an error, the next send
      // or the logout epoch). Appending now would leave "sent text + path" in the draft, `delivered()` would keep it and a second Send would deliver the text twice. A chip flight never touches a draft.
      const waiting = (s: { status: string; key?: string; source?: string }): boolean => (s.status === "sending" || s.status === "unconfirmed") && s.key === key && s.source !== "chip";
      if (waiting(composerState.get())) {
        release(); // the upload is done: a new pick may start; every waiting completion appends, in order, when the send settles
        show({ kind: "waiting", text: WAIT_TEXT });
        const off = composerState.subscribe(() => {
          if (waiting(composerState.get())) return;
          off();
          waiters.delete(off);
          if (current()) append(up.path, prep);
        });
        waiters.add(off);
        return;
      }
      append(up.path, prep);
    } catch { if (current()) fail("upload_failed"); }
  })();
  return true;
}

/** Logout: the map, the in-flight set and every waiting completion go; the epoch moves on so late completions are discarded. */
export function resetAttach(): void {
  epoch++;
  for (const off of [...waiters]) off();
  waiters.clear();
  inFlight.clear();
  attachState.set(new Map());
}

// logout runs through the store's promptHooks.reset: composer.ts assigned it (resetComposer) when it was imported above; this wraps it. ONLY composer.ts and this file assign it.
// resetAttach runs FIRST: resetComposer sets the composer state idle, which would otherwise wake a completion that waits for a send to settle (it must find itself discarded).
const prevReset = promptHooks.reset;
promptHooks.reset = () => { resetAttach(); prevReset?.(); };
