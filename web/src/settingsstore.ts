// The client's view of the server-side settings (the colour palette and the alert delay). The palette lives in the <html data-palette> attribute (the server renders it
// into the page, so the first paint is right) and in this signal; terminals re-theme from the computed style when the signal changes. Nothing is stored
// client-side: no localStorage, no cookie.
import { ALERT_DELAY_IDS, DEFAULT_SETTINGS, PALETTES, PALETTE_IDS, PUT_TABLE, validSessionOrder, type AlertDelayId, type PaletteId, type PutKey } from "../../src/shared/settings.ts";
import { send, settingsHooks, signal } from "./store.ts";
import { orderOnPush, orderOnReset } from "./sessionorder.ts";
import { pendings, type Pending } from "./pendingsetting.ts";

/** The attribute value as a palette id; anything else (missing, hostile) is the default. */
export const readPalette = (attr: string | undefined): PaletteId => PALETTE_IDS.find((id) => id === attr) ?? DEFAULT_SETTINGS.palette;

export const palette = signal<PaletteId>(readPalette(typeof document === "undefined" ? undefined : document.documentElement.getAttribute("data-palette") ?? undefined));

/** The wait before a finished lead alerts (a server setting shared by all devices): "2" until the first `settings` message. */
export const alertDelay = signal<AlertDelayId>(DEFAULT_SETTINGS.alertDelay);

/**
 * Applies a palette to the page: the attribute and the theme-color metas first, then the signal (its subscribers read the computed style).
 * `auto` has TWO metas (light first, then dark, each with its media query: the status bar follows the device); every other palette has ONE bare meta.
 * Existing metas are reused, the surplus is removed, missing ones are created.
 */
export function applyPalette(id: PaletteId): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-palette", id);
    const p = PALETTES[id];
    const want: [string | undefined, string][] = id === "auto"
      ? [["(prefers-color-scheme: light)", p.statusBar], ["(prefers-color-scheme: dark)", p.statusBarDark ?? p.statusBar]]
      : [[undefined, p.statusBar]];
    const have = Array.from(document.querySelectorAll('meta[name="theme-color"]'));
    want.forEach(([media, content], i) => {
      const meta = have[i] ?? document.createElement("meta");
      if (!have[i]) document.head.append(meta);
      meta.setAttribute("name", "theme-color");
      if (media === undefined) meta.removeAttribute("media"); else meta.setAttribute("media", media);
      meta.setAttribute("content", content);
    });
    for (const m of have.slice(want.length)) m.remove();
  }
  palette.set(id);
}

/** What the settings panel's status line shows: idle, "Saved" after the server confirmed our change, or why it failed. */
export const settingsStatus = signal<{ kind: "idle" | "saved" | "error"; text?: string }>({ kind: "idle" });

const confirmed: { palette: PaletteId; alertDelay: AlertDelayId } = { palette: palette.get(), alertDelay: alertDelay.get() }; // what the server last told us (or the page was rendered with)
type Sent = { key: "palette"; value: PaletteId } | { key: "alertDelay"; value: AlertDelayId };
let sent: Sent[] = []; // our settings.set values whose answers (pushes, in order) have not all arrived: non-empty = a newer choice may be in flight
let timer: ReturnType<typeof setTimeout> | undefined;
const SAFETY_MS = 5000;
const stopTimer = () => { clearTimeout(timer); timer = undefined; };
/** Shows the confirmed values (a failed or lost set puts them back). */
const showConfirmed = (): void => { applyPalette(confirmed.palette); alertDelay.set(confirmed.alertDelay); };

/** One user choice: shown at once, sent to the server; an offline socket puts the confirmed values back. Shared by every setting. */
function choose(e: Sent): void {
  const show = () => { if (e.key === "palette") applyPalette(e.value); else alertDelay.set(e.value); };
  const latest = [...sent].reverse().find((x) => x.key === e.key)?.value ?? confirmed[e.key];
  if (e.value === latest) { // already the latest value we sent (a double tap) or the one the server has: nothing to say, and no second answer to wait for
    show();
    if (sent.length === 0) settingsStatus.set({ kind: "saved", text: "Saved" });
    return;
  }
  show();
  if (send({ t: "settings.set", key: e.key, value: e.value })) {
    sent.push(e);
    settingsStatus.set({ kind: "idle" });
    stopTimer();
    timer = setTimeout(giveUp, SAFETY_MS); // a set the server dropped without a settings error (a rate limit answers with no ref) must not block later pushes
    return;
  }
  sent = [];
  stopTimer();
  showConfirmed();
  settingsStatus.set({ kind: "error", text: "Not connected." });
}
/** The user picked a palette. */
export const setPalette = (id: PaletteId): void => choose({ key: "palette", value: id });
/** The user picked an alert delay. */
export const setAlertDelay = (id: AlertDelayId): void => choose({ key: "alertDelay", value: id });

function giveUp(): void {
  timer = undefined;
  if (sent.length === 0) return;
  sent = [];
  showConfirmed();
  settingsStatus.set({ kind: "error", text: "Not confirmed" });
}

/**
 * The `nowMs` a pushed value is validated against. The SERVER's snooze is trusted as it is: validSnooze would turn a value this device's clock calls past (or more than 7 days ahead) into
 * 0 and hide a snooze that really mutes alerts. A positive integer is therefore validated "as of one ms before it" (kept); whether it has ended is alertChip's business.
 */
const pushNow = (k: PutKey, raw: unknown): number => {
  const until = k === "snooze" && typeof raw === "object" && raw !== null ? (raw as { until?: unknown }).until : undefined;
  return typeof until === "number" && Number.isSafeInteger(until) && until > 0 ? until - 1 : Date.now();
};

settingsHooks.push = (s) => {
  const p = s?.palette; // from the network: an unknown value (an open tab talking to a newer server) is ignored, per key
  const d = s?.alertDelay;
  const okP = PALETTE_IDS.some((id) => id === p);
  const okD = ALERT_DELAY_IDS.some((id) => id === d);
  const o = validSessionOrder(s?.sessionOrder); // strict (no dedupe), independent of the other keys: an invalid or missing order never resets them
  orderOnPush(o); // also marks the settings as loaded
  for (const k of Object.keys(PUT_TABLE) as PutKey[]) {
    const raw = (s as unknown as Record<string, unknown> | undefined)?.[k];
    (pendings.get(k) as Pending<unknown> | undefined)?.onPush(PUT_TABLE[k].valid(raw, { nowMs: pushNow(k, raw) }));
  } // each registered pending setting gets its validated value (undefined when invalid or missing): the server HAS answered, even if every key of this push is invalid (`#/` must not wait forever)
  if (!okP && !okD) return;
  if (okP) confirmed.palette = p as PaletteId;
  if (okD) confirmed.alertDelay = d as AlertDelayId;
  const waited = sent.length > 0;
  const i = sent.findIndex((x) => confirmed[x.key] === x.value);
  if (i >= 0) sent = sent.slice(i + 1); // the answer to one of our sets (and, before it, to the ones the server did not change)
  if (sent.length > 0) return; // the answer to an older choice while a newer one is in flight: not shown, no flicker
  stopTimer();
  showConfirmed();
  settingsStatus.set(waited ? { kind: "saved", text: "Saved" } : { kind: "idle" }); // "Saved" confirms OUR save; the answer to settings.sub or another device's change is silent
};
settingsHooks.error = (code, key) => {
  if (key !== undefined) { pendings.get(key)?.onError(code); return; } // a keyed error belongs to that setting's own flow (an unknown key is ignored)
  sent = [];
  stopTimer();
  showConfirmed();
  settingsStatus.set({ kind: "error", text: `Could not save the setting (${code}).` });
};
/** The socket dropped (`lost`): a set that was still waiting for its answer is reported, not forgotten; logout: nothing is left for the next login. No answer is awaited any more (after a reconnect the replayed settings.sub brings the server's value). */
settingsHooks.reset = (lost) => {
  orderOnReset(lost); // the order's draft and loaded flag
  for (const p of pendings.values()) p.onReset(lost); // every registered pending setting, the order's included (once)
  const wasWaiting = sent.length > 0;
  sent = [];
  stopTimer();
  settingsStatus.set(lost && wasWaiting ? { kind: "error", text: "Not confirmed" } : { kind: "idle" });
};

/** Tests only: back to the defaults with nothing pending. */
export function resetSettings(): void {
  confirmed.palette = DEFAULT_SETTINGS.palette;
  confirmed.alertDelay = DEFAULT_SETTINGS.alertDelay;
  orderOnReset(false);
  for (const p of pendings.values()) p.onReset(false);
  sent = [];
  stopTimer();
  settingsStatus.set({ kind: "idle" });
  showConfirmed();
}
