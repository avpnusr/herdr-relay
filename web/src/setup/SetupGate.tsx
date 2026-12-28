// The unlock screen of a server without a login token: the one-time code from the installer's terminal, then the new token, shown once.
// Code and token live in this component's state only: never in the URL, never in browser storage.
import { useEffect, useRef, useState } from "preact/hooks";
import { normalizeSetupCode, SETUP_CODE_INPUT_MAX } from "../../../src/shared/setup.ts";
import { CopyButton } from "./CheckList.tsx";
import { claim, confirm, gateInfo, loginWithToken } from "./gate.ts";
import "./setup.css";

type Phase = "code" | "token" | "expired" | "exists";
const TITLE: Record<Phase, string> = { code: "Set up Herdr Relay", token: "Your login token", expired: "The setup code has expired", exists: "A login token already exists" };
const limited = (wait?: number): string => {
  const when = wait === undefined ? "a few minutes" : wait < 120 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`;
  return `Too many tries. Try again in ${when}.`;
};
const UNREACHED = "Could not reach the server. Try again.";
const ADDRESS = "The server does not accept this address. Open the one the installer printed.";

/** `onDone(authed)`: setup mode is over; with false the normal login page follows. */
export function SetupGate({ expired, onDone }: { expired: boolean; onDone(authed: boolean): void }) {
  const [phase, setPhase] = useState<Phase>(expired ? "expired" : "code");
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [voided, setVoided] = useState(false); // a token was shown and the server did not take it
  const [lost, setLost] = useState(false); // a confirm got no usable answer: the server may have taken the token
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, [phase]);

  /** The server refused: see whether the code ran out or setup is over. */
  const refused = async (message: string) => {
    const g = await gateInfo();
    const shown = token !== "";
    if (shown && lost && g === "unknown") { setError(UNREACHED); return; } // the server may have taken it: keep it on screen
    if (g === "normal") {
      if (!shown) { onDone(false); return; }
      if (lost) {
        const login = await loginWithToken(token);
        if (login === "ok") { onDone(true); return; }
        if (login === "unreached") { setError(UNREACHED); return; }
      }
      setVoided(true);
      setToken("");
      setPhase("exists");
      return;
    }
    if (shown) setVoided(true);
    setToken("");
    setSaved(false);
    setPhase(g !== "unknown" && g.expired ? "expired" : "code");
    setError(g === "unknown" ? UNREACHED : g.expired ? "" : message);
  };

  const unlock = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    const canonical = normalizeSetupCode(typed);
    if (canonical === undefined) { setError("The code has 20 letters and digits (A–Z and 2–7)."); return; }
    setBusy(true);
    setError("");
    const r = await claim(canonical);
    if (r.ok) { setCode(canonical); setToken(r.token); setSaved(false); setVoided(false); setLost(false); setPhase("token"); }
    else if (r.why === "refused") await refused("That code did not work.");
    else setError(r.why === "limit" ? limited(r.wait) : r.why === "address" ? ADDRESS : UNREACHED);
    setBusy(false);
  };

  const finish = async () => {
    if (busy || !saved) return;
    setBusy(true);
    setError("");
    const r = await confirm(code, token);
    if (r.ok) { onDone(await loginWithToken(token) === "ok"); return; }
    if (r.why === "exists") {
      const login = lost ? await loginWithToken(token) : "refused";
      if (login === "ok") { onDone(true); return; }
      if (login === "unreached") setError(UNREACHED);
      else {
        setVoided(true);
        setToken("");
        setPhase("exists");
      }
    } else if (r.why === "refused") await refused("The server did not take it. Enter the code again.");
    else {
      if (r.why === "unreached") setLost(true);
      setError(r.why === "limit" ? limited(r.wait) : r.why === "address" ? ADDRESS : UNREACHED);
    }
    setBusy(false);
  };

  const check = async () => {
    const g = await gateInfo();
    if (g === "normal") onDone(false);
    else if (g !== "unknown" && !g.expired) { setPhase("code"); setError(""); }
    else setError(g === "unknown" ? UNREACHED : "Still expired.");
  };

  return (
    <main class="login setup-gate" data-testid="setup-gate">
      <h1 tabIndex={-1} ref={title}>{TITLE[phase]}</h1>
      {error !== "" && <p class="setup-error" role="alert">{error}</p>}
      {voided && <p class="setup-error" role="alert">The token you just saved is not valid. Delete it.</p>}
      {phase === "code" && (
        <form onSubmit={unlock}>
          <label for="setup-code">Setup code</label>
          <input
            id="setup-code" data-testid="setup-code" class="mono" type="text" required autocomplete="off" autocapitalize="characters" spellcheck={false}
            maxLength={SETUP_CODE_INPUT_MAX} aria-describedby="setup-code-help" value={typed} onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
          />
          <p class="hint" id="setup-code-help">The installer printed it in the terminal.</p>
          <button class="primary" type="submit" disabled={busy}>{busy ? "Checking…" : "Unlock"}</button>
        </form>
      )}
      {phase === "token" && (
        <div class="setup-card">
          <p>This is how you sign in from now on. It is shown only once: keep it in a password manager.</p>
          <code class="setup-token" data-testid="setup-token">{token}</code>
          <div class="setup-actions"><CopyButton text={token} /></div>
          <label class="setup-pick">
            <input type="checkbox" data-testid="setup-saved" checked={saved} onChange={(e) => setSaved((e.target as HTMLInputElement).checked)} />
            <span>I saved it</span>
          </label>
          <div class="setup-actions">
            <button type="button" class="primary" data-testid="setup-continue" disabled={!saved || busy} onClick={finish}>{busy ? "Signing in…" : "Continue"}</button>
          </div>
        </div>
      )}
      {phase === "expired" && (
        <div class="setup-card">
          <p>On the server, run <code>deploy/setup.sh web</code> again for a new code.</p>
          <div class="setup-actions"><button type="button" onClick={check}>I have a new code</button></div>
        </div>
      )}
      {phase === "exists" && (
        <div class="setup-card">
          <p>Sign in with the token that exists. If that was not you, run <code>main.ts rotate</code> on the server and restart the service.</p>
          <div class="setup-actions"><button type="button" class="primary" onClick={() => onDone(false)}>Sign in</button></div>
        </div>
      )}
    </main>
  );
}
