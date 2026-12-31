// [w114e39fb-f6] The step before "Log out all browsers" (design 8.3): assistants stay connected, and Integrations can be turned off with it.
// With Integrations read as off there is no step: it logs out at once, as before.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { lockBehind } from "../room/useModalLock.ts";
import { connection, signal } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { agents } from "./agentsclient.ts";
import { assistantsMayStay } from "./agentslogic.ts";
import { useRequest } from "./useRequest.ts";
import "./agents.css";

type Go = (all: boolean, agentsOff?: true) => void;
export const asking = signal<{ go: Go } | undefined>(undefined);

export function askLogout(all: boolean, go: Go): void {
  if (all && assistantsMayStay(agents.get(), connection.get() === "up")) asking.set({ go });
  else go(all);
}

/** Mounted with the shell: it subscribes as Home does, so the state is usually read before anyone logs out. */
export function LogoutAll() {
  const a = useSignal(asking);
  useRequest(undefined); // the state only
  useEffect(() => () => asking.set(undefined), []); // the shell goes with the login: the question goes with it
  return a === undefined ? null : <LogoutDialog go={a.go} />;
}

export function LogoutDialog({ go }: { go: Go }) {
  const view = useSignal(agents);
  const up = useSignal(connection) === "up";
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    root.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus(); // never on the button that logs out
    return () => {
      release?.();
      // the menu item that opened it is gone: the phone's drawer button or the desktop's account button, whichever can be seen
      for (const el of opener?.isConnected ? [opener] : [...document.querySelectorAll<HTMLElement>('[data-testid="drawer-toggle"], [data-testid="side-account"]')]) {
        el.focus({ preventScroll: true });
        if (document.activeElement === el) break;
      }
    };
  }, []);
  useLayoutEffect(() => { // a disabled or removed control drops the focus to the body, where Escape no longer reaches the dialog
    const box = root.current;
    if (box !== null && !box.contains(document.activeElement)) box.querySelector<HTMLElement>('[role="dialog"]')?.focus();
  });
  const offer = assistantsMayStay(view, up);
  const close = () => { if (!busy) asking.set(undefined); };
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    go(true, offer && off ? true : undefined);
  };
  return (
    <div class="backdrop" ref={root} onKeyDown={(e: KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); close(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="logout-all-title" tabIndex={-1} data-testid="logout-all-dialog">
        <h2 id="logout-all-title">Log out all browsers?</h2>
        <p>Every browser has to sign in again.</p>
        {offer && (
          <>
            <p>Connected assistants stay connected.</p>
            <label class="ag-tick"><input type="checkbox" checked={off} disabled={busy} onChange={(e) => setOff(e.currentTarget.checked)} /> <span>Also turn off Integrations</span></label>
            <p class="hint">Turned off, no assistant can connect until you turn it on again with the login token. Approved requests that have not started are not sent. Work already running goes on.</p>
          </>
        )}
        <div class="dialog-actions">
          <button type="button" data-testid="logout-all-cancel" disabled={busy} onClick={close}>Cancel</button>
          <button type="button" class="danger" data-testid="logout-all-confirm" disabled={busy} onClick={confirm}>Log out all browsers</button>
        </div>
      </div>
    </div>
  );
}
