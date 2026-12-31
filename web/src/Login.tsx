import { useEffect, useState } from "preact/hooks";
import type { LogoutResult } from "./auth.ts";
import { clearBadgeQuiet } from "./badge.ts";

const LOGOUT_TEXT: Record<Exclude<LogoutResult, "saved">, string> = {
  expired: "Your login had expired, so other browsers were not logged out. Sign in and try again.",
  unsaved: "Logged out here, but the server could not save it. A restart may bring the login back.",
  unreached: "Could not reach the server. This browser is still logged in.",
  agents_on: "All browsers are logged out, but turning off Integrations failed. Assistants may still be able to connect. Sign in and check Settings > Integrations.",
};

/** Token login: the token lives only in this form state, never in storage or the URL. */
/** `after`: how the logout that led here went. `alertsOff`: this device's alerts were turned off on the way here; said unless the owner's own logout went through. */
export function Login({ onLogin, after, alertsOff, agentsAsked }: { onLogin(): void; after?: LogoutResult; alertsOff?: boolean; /** the owner asked to turn Integrations off with that logout */ agentsAsked?: boolean }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void clearBadgeQuiet(); }, []); // the login screen shows no unread badge and keeps no cursor of an earlier login

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (busy || token === "") return;
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/login", {
        method: "POST", // same-origin: the browser sends the Origin header automatically
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ token }),
      });
      if (res.ok) onLogin();
      else setError(true); // generic: no hint which part was wrong
    } catch {
      setError(true);
    }
    setBusy(false);
  };

  return (
    <main class="login">
      <h1>herdr relay</h1>
      {after !== undefined && after !== "saved" && <p class="error" role="alert">{LOGOUT_TEXT[after]}</p>}
      {agentsAsked === true && after === "expired" && <p class="error" role="alert">Integrations was not turned off.</p>}
      {agentsAsked === true && (after === "unsaved" || after === "unreached") && <p class="error" role="alert">It is not known whether Integrations was turned off. Check Settings &gt; Integrations.</p>}
      {alertsOff === true && after !== "saved" && after !== "agents_on" && <p class="error" role="alert">Alerts on this device were turned off. Turn them on again after signing in.</p>}
      <form onSubmit={submit}>
        <label for="token">Token</label>
        <input
          id="token" type="password" required autocomplete="off" inputmode="text"
          value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)}
        />
        {error && <p class="error" role="alert">Login failed.</p>}
        <button class="primary" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
