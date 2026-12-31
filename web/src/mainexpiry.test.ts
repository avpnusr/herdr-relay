// [af1 A6-3] An expired login loses its alerts like Log out does. main.tsx runs with its collaborators replaced; `preact/hooks` runs effects at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

interface Fake { cleanups: (() => void)[]; calls: string[]; probe: { state: string; browsers?: number }; authed: boolean | null; app?: (p: object) => any; slots: unknown[]; i: number; mounting: boolean; alerts: boolean; logout: string; args?: unknown[] }
const hw: Fake = { cleanups: [], calls: [], probe: { state: "unknown" }, authed: true, slots: [], i: 0, mounting: false, alerts: true, logout: "saved" };
(globalThis as unknown as { hwMain: Fake }).hwMain = hw;
(globalThis as unknown as { document: unknown }).document = { hidden: false, documentElement: { toggleAttribute() {} }, addEventListener() {}, getElementById: () => ({}) };

const mod = (code: string): string => `data:text/javascript,${encodeURIComponent(code)}`;
const FAKES: Record<string, string> = {
  preact: "export const render=(v)=>{globalThis.hwMain.app=v.type}",
  "preact/hooks": "const h=globalThis.hwMain;export const useState=(v)=>{const k=h.i++;if(!(k in h.slots))h.slots[k]=k===0?h.authed:v;return [h.slots[k],(n)=>{h.slots[k]=n}]};export const useEffect=(f)=>{if(!h.mounting)return;const c=f();if(c)h.cleanups.push(c)}",
  "./auth.ts": "const h=globalThis.hwMain;export const probeAuth=async()=>h.probe;export const probeDelay=()=>1e9;export const logout=async(...a)=>{h.calls.push('logout');h.args=a;return h.logout}",
  "./pushstore.ts": "const h=globalThis.hwMain;export const push={onLogout:async()=>{h.calls.push('alerts off');return h.alerts}};export const openHashOf=()=>undefined",
  "./store.ts": "export const resetOnLogout=()=>{globalThis.hwMain.calls.push('reset')}",
  "./autoupdate.ts": "export const startAutoUpdate=()=>{}",
  "./textsize.ts": "export const applyStoredUiText=()=>{}",
  "./Login.tsx": "export const Login=()=>null",
  "./Shell.tsx": "export const Shell=()=>null",
  "./setup/SetupGate.tsx": "export const SetupGate=()=>null",
  "./setup/SetupPage.tsx": "export const openSetupOnce=()=>{globalThis.hwMain.calls.push('first login')}",
};
registerHooks({
  resolve(spec, context, next) {
    if (context.parentURL?.endsWith("/main.tsx")) {
      if (spec.endsWith(".css")) return { url: mod(""), shortCircuit: true };
      if (Object.hasOwn(FAKES, spec)) return { url: mod(FAKES[spec]!), shortCircuit: true };
    }
    return next(spec, context);
  },
  load(url, context, next) {
    if (!url.endsWith("/main.tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8").replaceAll("import.meta.env.PROD", "false"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
await import("./main.tsx");

const settle = () => new Promise((r) => setTimeout(r, 5));
async function run(authed: boolean | null, probe: Fake["probe"]) {
  hw.authed = authed; hw.probe = probe; hw.calls = []; hw.slots = [];
  const view = render(true);
  await settle();
  for (const stop of hw.cleanups.splice(0)) stop(); // the retry timer of an unanswered probe
  return view;
}
/** Renders the app with what it has set so far; the effects run on the first one only, as on mount. */
function render(mounting = false) {
  hw.i = 0;
  hw.mounting = mounting;
  return hw.app!({});
}

test("[af1 A6-3] a login that expires on an open page: the alerts go, then everything else", async () => {
  const shell = await run(true, { state: "authed", browsers: 1 });
  assert.deepEqual(hw.calls, [], "a live login keeps its alerts");
  shell.props.onExpired();
  assert.deepEqual(hw.calls, ["alerts off", "reset"]);
});

test("[af1 A6-3] a login that lapsed while the app was closed: the 401 of the first check removes the alerts too", async () => {
  await run(null, { state: "denied" });
  assert.deepEqual(hw.calls, ["alerts off"]);
});

test("guard: no answer, or a server that is down, removes nothing", async () => {
  await run(null, { state: "unknown" });
  assert.deepEqual(hw.calls, []);
});

test("guard: Log out removes the alerts before the login ends", async () => {
  const shell = await run(true, { state: "authed", browsers: 1 });
  await shell.props.onLogout(false);
  assert.deepEqual(hw.calls, ["alerts off", "logout", "reset"]);
});

test("[af2 A6-4] after an expired login, or one that lapsed while closed, the login page is told that alerts went off", async () => {
  const shell = await run(true, { state: "authed", browsers: 1 });
  shell.props.onExpired();
  await settle();
  assert.equal(render().props.alertsOff, true);
  await run(null, { state: "denied" });
  assert.equal(render().props.alertsOff, true);
  hw.alerts = false;
  await run(null, { state: "denied" });
  assert.equal(render().props.alertsOff, false, "this device had none");
  hw.alerts = true;
});

test("[af2 A6-4] a logout hands the login page what it turned off, and how it went", async () => {
  for (const result of ["unreached", "unsaved", "expired", "saved"]) {
    hw.logout = result;
    const shell = await run(true, { state: "authed", browsers: 1 });
    await shell.props.onLogout(false);
    const { alertsOff, after } = render().props;
    assert.deepEqual([alertsOff, after], [true, result]); // Login.tsx leaves the line out after a clean one (login.test.ts)
  }
  hw.logout = "saved";
});

test("[w114e39fb-f6] turning Integrations off goes with the logout, and the login page knows it was asked", async () => {
  const shell = await run(true, { state: "authed", browsers: 2 });
  await shell.props.onLogout(true, true);
  assert.deepEqual(hw.args, [true, undefined, true]);
  assert.equal(render().props.agentsAsked, true);
  const again = await run(true, { state: "authed", browsers: 2 });
  await again.props.onLogout(true);
  assert.deepEqual(hw.args, [true, undefined, undefined]);
  assert.equal(render().props.agentsAsked, false);
});

test("[w99197bf0-f1] a server in setup mode shows the unlock screen, not the login, and removes no alerts", async () => {
  const gate = await run(null, { state: "gate", expired: true } as Fake["probe"]);
  void gate;
  const view = render();
  assert.equal(view.props.expired, true);
  assert.deepEqual(hw.calls, []);
  view.props.onDone(true);
  assert.equal(render().props.browsers, 0, "logged in: the app");
});

test("[lc130-u3a] only a login that came out of the setup-code screen lets the wizard open by itself", () => {
  assert.match(readFileSync(new URL("./main.tsx", import.meta.url), "utf8"), /<SetupGate [^>]*onDone=\{\(ok\) => \{ if \(ok\) openSetupOnce\(\);/);
});
