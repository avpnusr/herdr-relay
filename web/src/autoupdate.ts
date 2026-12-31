// A deploy must reach an open page by itself (a dashboard on a second screen) [lc77]: look at the served index.html now and then, reload when it names another script and nobody is in the middle of something.
import { attachBusy } from "./attach.ts";
import { hasDraft } from "./composer.ts";
import { connection } from "./store.ts";

export const CHECK_MS = 20_000;
export const QUIET_MS = 30_000; // a page is reloaded only this long after the last key or pointer event
const DONE_KEY = "hw-updated-to"; // "<script> <time>" of the last reload: one that did not help is not repeated
const DONE_MS = 10 * 60_000; // ... for this long; then it is tried again (a reload into a restarting server must not stick)

export const recentTarget = (stored: string | null, now: number): string | null => {
  const [script, at] = (stored ?? "").split(" ");
  return script && now - Number(at) < DONE_MS ? script : null;
};

export const assetsOf = (html: string): string[] => [...html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+)"/g)].map((m) => m[1]!);

export interface UpdateDeps {
  running: string; // the script this page runs, "assets/index-<hash>.js" (a new one on every build)
  get(url: string): Promise<{ ok: boolean; text(): Promise<string> }>;
  busy(): boolean;
  reloadedFor(): string | null;
  reload(script: string): void;
}

/** Reloads for a new script seen twice (`seen` = what the last call returned): a deploy swaps the files and restarts right after, and a reload in between can leave a dead screen.
 *  `back` = the server has just come back, so once is enough. Returns the new script it saw. */
export async function checkForUpdate(d: UpdateDeps, seen?: string, back = false): Promise<string | undefined> {
  const page = await d.get("./index.html");
  if (!page.ok) return seen;
  const files = assetsOf(await page.text());
  const script = files.find((f) => f.endsWith(".js"));
  if (script === undefined || script === d.running) return undefined;
  if ((!back && script !== seen) || script === d.reloadedFor() || d.busy()) return script;
  for (const f of files) if (!(await d.get(`./${f}`)).ok) return script; // all files are there
  if (!d.busy()) d.reload(script);
  return script;
}

const TEXT_TYPES = ["text", "password", "number", "email", "url", "tel"];

export function startAutoUpdate(): void {
  const running = document.querySelector('script[type="module"][src*="assets/"]')?.getAttribute("src")?.replace(/^\.\//, "");
  if (running === undefined) return;
  let lastInput = 0;
  const typed = new Set<HTMLInputElement | HTMLTextAreaElement>(); // fields the user wrote in (prefilled ones fire no input event)
  const touch = (): void => { lastInput = Date.now(); };
  for (const t of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(t, touch, { capture: true, passive: true });
  window.addEventListener("input", (e) => {
    touch();
    const el = e.target;
    if ((el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.includes(el.type))) && el.closest(".xterm") === null) typed.add(el);
  }, true);
  const memory = (): Storage | undefined => { try { return sessionStorage; } catch { return undefined; } };
  const deps: UpdateDeps = {
    running,
    get: (url) => fetch(url, { cache: "no-store" }),
    // a dialog's choices, a picture on its way, a new client token and the choices about an assistant's request live only in this page; a hidden page waits too (a phone's photo picker hides it)
    busy: () => hasDraft() || attachBusy() || document.querySelector(".dialog, .ag-token, .ag-page input:checked, .ag-page [data-held], .ag-release input:checked") !== null || [...typed].some((el) => el.isConnected && el.value.trim() !== "") || Date.now() - lastInput < QUIET_MS,
    reloadedFor: () => recentTarget(memory()?.getItem(DONE_KEY) ?? null, Date.now()),
    reload: (script) => { memory()?.setItem(DONE_KEY, `${script} ${Date.now()}`); location.reload(); },
  };
  let checking = false;
  let seen: string | undefined;
  const check = (back: boolean): void => {
    if (checking) return;
    checking = true;
    void checkForUpdate(deps, seen, back).then((s) => { seen = s; }).catch(() => {}).finally(() => { checking = false; }); // server away: the next tick tries again
  };
  setInterval(() => {
    for (const el of typed) if (!el.isConnected) typed.delete(el); // a form that is gone is let go: the login's field holds the token [af2 A6-2]
    check(false);
  }, CHECK_MS);
  connection.subscribe(() => { if (connection.get() === "up") check(true); }); // a restarted server is the usual sign of a deploy
}
