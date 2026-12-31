import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { logout, type LogoutResult, probeAuth, probeDelay } from "./auth.ts";
import { startAutoUpdate } from "./autoupdate.ts";
import { Login } from "./Login.tsx";
import { SetupGate } from "./setup/SetupGate.tsx";
import { openSetupOnce } from "./setup/SetupPage.tsx";
import { Shell } from "./Shell.tsx";
import { openHashOf, push } from "./pushstore.ts";
import { resetOnLogout } from "./store.ts";
import { applyStoredUiText } from "./textsize.ts";
import "./base.css";
import "./ui/ui.css";
import "./command.css";
import "./ui/popover.css";
import "./ui/menu.css";
import "./shell.css";
import "./panes.css";
import "./chrome.css";
import "./settings.css";
import "./pages.css";

function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [offline, setOffline] = useState(false); // the boot probe got no definitive answer yet
  const [browsers, setBrowsers] = useState(0);
  const [after, setAfter] = useState<LogoutResult>(); // state, not a flag read once: the dropped socket may show the login page before the logout answers
  const [alertsOff, setAlertsOff] = useState(false); // [af2 A6-4] the login page says so when this device's alerts were turned off unasked
  const alertsGone = () => { void push.onLogout().then((off) => { if (off) setAlertsOff(true); }); };
  const [agentsAsked, setAgentsAsked] = useState(false); // [w114e39fb-f6] log out all, with Integrations turned off
  const [gate, setGate] = useState<{ expired: boolean }>(); // a server without a login token: the unlock screen

  // boot: only a 401 shows the login form; a proxy error or a restarting server keeps "checking" and retries with backoff
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const probe = async () => {
      const r = await probeAuth();
      if (stopped) return;
      if (r.state === "authed") { setBrowsers(r.browsers); setAuthed(true); }
      else if (r.state === "gate") setGate({ expired: r.expired });
      else if (r.state === "denied") { alertsGone(); setAuthed(false); } // the login lapsed while the app was closed: its alerts go too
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
  const onExpired = () => { alertsGone(); end(); }; // no server to tell: the local unsubscribe ends the alerts
  const onLogout = async (all: boolean, agentsOff?: true) => { // the subscription goes first (bounded to 2 s), the server forgets it before the cookie is gone
    setAgentsAsked(agentsOff === true);
    setAlertsOff(await push.onLogout());
    setAfter(await logout(all, undefined, agentsOff));
    end();
  };

  if (gate !== undefined) return <SetupGate expired={gate.expired} onDone={(ok) => { if (ok) openSetupOnce(); setGate(undefined); setAuthed(ok); }} />;
  if (authed === null) return <div class="boot">{offline ? "Server unreachable, retrying…" : "Checking login…"}</div>;
  if (!authed) return <Login after={after} alertsOff={alertsOff} agentsAsked={agentsAsked} onLogin={() => { setAfter(undefined); setAlertsOff(false); setAuthed(true); }} />;
  return <Shell browsers={browsers} onLogout={onLogout} onExpired={onExpired} />;
}

// a hidden page pauses the animations (base.css reads data-hidden)
const markHidden = () => { document.documentElement.toggleAttribute("data-hidden", document.hidden); };
document.addEventListener("visibilitychange", markHidden);
markHidden();

applyStoredUiText(); // the stored interface size is on <html> before the first paint (no flash, no inline script); a read, never a write
render(<App />, document.getElementById("app")!);

// app-shell only: never /api, /ws or non-GET (see sw.js); the ?v= build id gives every
// deploy a fresh registration, so a new worker installs and activate drops old caches
if (import.meta.env.PROD && "serviceWorker" in navigator) navigator.serviceWorker.register(`./sw.js?v=${__BUILD_ID__}`).catch(() => {});

// a deploy reaches an open page by itself (a dashboard on a second screen)
if (import.meta.env.PROD) startAutoUpdate();

// a notification click on an open window: the worker posts the target, only a hash our route parser accepts is applied
navigator.serviceWorker?.addEventListener("message", (e) => { const h = openHashOf(e.data); if (h !== undefined) location.hash = h; });
