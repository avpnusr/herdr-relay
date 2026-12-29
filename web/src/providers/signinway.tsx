// [lc130-u3b] The way back from the session a sign-in opened. From Settings it leads back to Settings, not into a setup run, and offers to delete the session.
import { useState } from "preact/hooks";
import { openPanel } from "../panelstate.ts";
import { setupHref } from "../route.ts";
import { setup } from "../setup/setupstore.ts";
import { send, sendDeleteSession, sessions, signal } from "../store.ts";
import { useSignal } from "../useSignal.ts";

/** Where the last sign-in of this page was started; memory only. */
export const signInFrom = signal<"setup" | "settings" | undefined>(undefined);

/** Home with the Settings panel on Providers & models. A route change closes the panel, so it opens after it. */
function backToSettings(): void {
  if (location.hash === "#/") return openPanel("providers");
  window.addEventListener("hashchange", () => openPanel("providers"), { once: true });
  location.hash = "#/";
}

const STOP_WAIT_MS = 30_000;
/** Stops the sign-in session and deletes it once the list says stopped. Outside the component: the page of a stopped session no longer holds it. */
function deleteSignIn(name: string): void {
  const running = () => sessions.get().find((s) => s.name === name)?.state === "running";
  if (running() && !send({ t: "session.stop", name, typedName: name })) return;
  backToSettings(); // at once: the page of a deleted session would redirect on its own
  const forget = () => { off(); clearTimeout(timer); };
  const next = () => {
    if (running()) return;
    forget();
    if (sessions.get().some((s) => s.name === name)) sendDeleteSession(name, name);
  };
  const off = sessions.subscribe(next);
  // shortcut: a refused stop only shows in the global banner; the session stays and the sidebar can delete it
  const timer = setTimeout(forget, STOP_WAIT_MS);
  next();
}

export function SignInBar({ session }: { session: string }) {
  const view = useSignal(setup.view);
  const from = useSignal(signInFrom);
  const [asking, setAsking] = useState(false);
  // after a reload the page does not know: an open setup draft means the wizard
  const toSettings = from === "settings" || (from === undefined && view.draft !== "open");

  if (!toSettings) return <p class="setup-back"><a class="setup-link" href={setupHref}>Back to setup</a><span>Finish in the terminal, then Check again.</span></p>;
  return (
    <div class="setup-back">
      <button type="button" onClick={backToSettings}>Back to Settings</button>
      {!asking && <button type="button" onClick={() => setAsking(true)}>Delete the sign-in session</button>}
      {asking && (
        <span class="setup-actions" role="group" aria-label="Delete the sign-in session">
          <span>Stop and delete {session}?</span>
          <button type="button" class="primary" onClick={() => deleteSignIn(session)}>Yes, delete it</button>
          <button type="button" onClick={() => setAsking(false)}>Cancel</button>
        </span>
      )}
      <span>Finish in the terminal, then Check again. Then delete this session: pi in it keeps running until you do.</span>
    </div>
  );
}
