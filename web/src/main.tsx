import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { logout, probeAuth, probeDelay } from "./auth.ts";
import { Login } from "./Login.tsx";
import { Shell } from "./Shell.tsx";
import { openHashOf, push } from "./pushstore.ts";
import { resetOnLogout } from "./store.ts";
import { applyStoredUiText } from "./textsize.ts";
import "./app.css";

function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [offline, setOffline] = useState(false); // the boot probe got no definitive answer yet
  const [browsers, setBrowsers] = useState(0);

  // boot: only a 401 shows the login form; a proxy error or a restarting server keeps "checking" and retries with backoff
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const probe = async () => {
      const r = await probeAuth();
      if (stopped) return;
      if (r.state === "authed") { setBrowsers(r.browsers); setAuthed(true); }
      else if (r.state === "denied") setAuthed(false);
      else { setOffline(true); timer = setTimeout(() => void probe(), probeDelay(attempt++)); }
    };
    void probe();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
  // browser count after a fresh login (which skips the boot probe)
  useEffect(() => {
    if (authed) void probeAuth().then((r) => { if (r.state === "authed") setBrowsers(r.browsers); });
  }, [authed]);

  // logout or an expired login: nothing of this login survives (terminals, trees, subscriptions)
  const end = () => { resetOnLogout(); setAuthed(false); };
  const onLogout = async (all: boolean) => { await push.onLogout(); await logout(all); end(); }; // the subscription goes first (bounded to 2 s), the server forgets it before the cookie is gone

  if (authed === null) return <div class="boot">{offline ? "Server unreachable, retrying…" : "Checking login…"}</div>;
  if (!authed) return <Login onLogin={() => setAuthed(true)} />;
  return <Shell browsers={browsers} onLogout={onLogout} onExpired={end} />;
}

applyStoredUiText(); // the stored interface size is on <html> before the first paint (no flash, no inline script); a read, never a write
render(<App />, document.getElementById("app")!);

// app-shell only: never /api, /ws or non-GET (see sw.js); the ?v= build id gives every
// deploy a fresh registration, so a new worker installs and activate drops old caches
if (import.meta.env.PROD && "serviceWorker" in navigator) navigator.serviceWorker.register(`./sw.js?v=${__BUILD_ID__}`).catch(() => {});

// a notification click on an open window: the worker posts the target, only a hash our route parser accepts is applied
navigator.serviceWorker?.addEventListener("message", (e) => { const h = openHashOf(e.data); if (h !== undefined) location.hash = h; });
