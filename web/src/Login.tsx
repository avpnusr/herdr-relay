import { useEffect, useState } from "preact/hooks";
import { clearBadgeQuiet } from "./badge.ts";

/** Token login: the token lives only in this form state, never in storage or the URL. */
export function Login({ onLogin }: { onLogin(): void }) {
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
      <h1>herdr-webui</h1>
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
