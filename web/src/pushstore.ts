// The notifications row's state machine (spec "Client"). The ui state is `pushUiState` of the facts below; the facts come from the browser
// (permission, the local subscription) and from the server (`push.state`). It never subscribes by itself: only enable(), called from a tap.
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { parseRoute } from "./route.ts";
import { pushHooks, replayHooks, send, signal, type Signal } from "./store.ts";

export type PushUi = "needs-install" | "unsupported" | "unavailable" | "denied" | "off" | "on" | "error";

export interface PushEnv {
  ios: boolean;
  standalone: boolean;
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  serverAvailable: boolean | undefined;
  localEndpoint: string | undefined;
  serverSubscribed: boolean;
  failed: boolean;
}

export function pushUiState(e: PushEnv): PushUi {
  if (e.ios && !e.standalone) return "needs-install"; // before "unsupported": an iOS tab has no PushManager, but the fix is installing, not another browser
  if (!e.supported) return "unsupported";
  if (e.serverAvailable === false) return "unavailable";
  if (e.permission === "denied") return "denied";
  if (e.failed) return "error";
  return e.localEndpoint !== undefined && e.serverSubscribed ? "on" : "off";
}

interface WindowLike {
  navigator: { userAgent: string; platform?: string; maxTouchPoints?: number; standalone?: boolean };
  matchMedia?(q: string): { matches: boolean };
}

export function detectEnv(w: WindowLike): { ios: boolean; standalone: boolean } {
  const n = w.navigator;
  const ios = /iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === "MacIntel" && (n.maxTouchPoints ?? 0) > 1); // iPadOS sends a Mac UA
  return { ios, standalone: n.standalone === true || w.matchMedia?.("(display-mode: standalone)").matches === true };
}

/** The VAPID public key (base64url) as the bytes `pushManager.subscribe` wants. */
export function urlBase64ToBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function fieldsOf(sub: { toJSON(): unknown }): { endpoint: string; p256dh: string; auth: string } | undefined {
  const j = sub.toJSON() as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const { endpoint, keys } = j ?? {};
  const ok = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  return ok(endpoint) && ok(keys?.p256dh) && ok(keys?.auth) ? { endpoint, p256dh: keys.p256dh, auth: keys.auth } : undefined;
}

/** A notification click tells the page where to go; only a hash our own route parser calls a tab, a session, usage, the open questions, one deliverable or Integrations is ever applied. */
export function openHashOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const { type, hash } = data as { type?: unknown; hash?: unknown };
  if (type !== "hw-open" || typeof hash !== "string" || hash.length > 512) return undefined;
  const r = parseRoute(hash);
  const target = r.name === "tab" || r.name === "session" || r.name === "usage" || (r.name === "room" && r.view === "decisions") || (r.name === "deliverables" && r.id !== undefined) || (r.name === "agents" && r.id === undefined);
  return target ? hash : undefined;
}

export interface PushSub { endpoint: string; toJSON(): unknown; unsubscribe(): Promise<boolean> }
export interface PushReg {
  pushManager: {
    getSubscription(): Promise<PushSub | null>;
    subscribe(o: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }): Promise<PushSub>;
  };
}

export interface PushDeps {
  notification?: { permission: NotificationPermission; requestPermission(): Promise<NotificationPermission> };
  serviceWorker?: { ready: Promise<PushReg> };
  env: { ios: boolean; standalone: boolean };
  send(m: ClientMsg): boolean;
  readyTimeoutMs?: number;
  logoutTimeoutMs?: number;
}

export interface PushClient {
  ui: Signal<PushUi>;
  /** The panel opened: load the service-worker registration and the local subscription, ask the server (`push.sub`; its answer carries the VAPID key). */
  prepare(): Promise<void>;
  /** The tap. `Notification.requestPermission()` is called synchronously (iOS wants it inside the user gesture), so prepare() must have run. */
  enable(): Promise<void>;
  disable(): Promise<void>;
  test(): boolean;
  /** True: alerts of this device were turned off by it. */
  onLogout(): Promise<boolean>;
  replay(): ClientMsg[];
  /** What the store calls (see pushHooks). */
  hooks: Required<typeof pushHooks>;
}

const TIMEOUT = Symbol("timeout");
/** `p` or TIMEOUT after `ms`; never rejects, leaves no timer behind. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const clock = new Promise<typeof TIMEOUT>((res) => { t = setTimeout(() => res(TIMEOUT), ms); });
  try { return await Promise.race([p, clock]); } catch { return TIMEOUT; } finally { clearTimeout(t); }
}

export function createPushClient(d: PushDeps): PushClient {
  const ui = signal<PushUi>("off");
  const supported = d.notification !== undefined && d.serviceWorker !== undefined;
  const installNeeded = d.env.ios && !d.env.standalone;
  let permission: NotificationPermission | "unsupported" = d.notification?.permission ?? "unsupported";
  let reg: PushReg | undefined;
  let key: string | undefined;
  let sub: PushSub | undefined;
  let available: boolean | undefined;
  let serverSubscribed = false;
  let failed = false;
  let testSent = false; // shortcut: a `limit` after a test press is the 10 s test rate limit, not a failure; cleared by the next other action
  const recompute = (): void => ui.set(pushUiState({ ...d.env, supported, permission, serverAvailable: available, localEndpoint: sub?.endpoint, serverSubscribed, failed }));
  recompute();

  const forget = (): void => { reg = undefined; key = undefined; sub = undefined; available = undefined; serverSubscribed = false; failed = false; testSent = false; };
  const removeMsg = (s: PushSub): ClientMsg => ({ t: "push.remove", endpoint: s.endpoint });
  /** A subscription from before logins owned them: the server ties it to this login when it sees the endpoint [af2 A6-3]. Only reads. */
  const claim = async (): Promise<void> => {
    if (!supported || installNeeded) return;
    const s = await (await d.serviceWorker!.ready).pushManager.getSubscription();
    if (s) d.send({ t: "push.sub", endpoint: s.endpoint });
  };

  return {
    ui,
    async prepare() {
      failed = false;
      testSent = false;
      if (d.notification) permission = d.notification.permission; // the owner may have changed it in the system settings
      recompute();
      if (!supported || installNeeded) return;
      try {
        const r = await within(d.serviceWorker!.ready, d.readyTimeoutMs ?? 3000);
        if (r === TIMEOUT) throw new Error("service worker not ready");
        reg = r;
        sub = (await r.pushManager.getSubscription()) ?? undefined;
        d.send(sub ? { t: "push.sub", endpoint: sub.endpoint } : { t: "push.sub" });
      } catch {
        failed = true;
      }
      recompute();
    },

    async enable() {
      const n = d.notification;
      const r = reg;
      const k = key;
      if (n === undefined || r === undefined || k === undefined) { failed = true; recompute(); return; } // not prepared: never prompt for something that cannot finish
      testSent = false;
      let answer: NotificationPermission;
      try { answer = await n.requestPermission(); } catch { failed = true; recompute(); return; } // called synchronously above any await
      permission = answer;
      if (answer !== "granted") { recompute(); return; }
      failed = false;
      try {
        const s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(k) });
        const f = fieldsOf(s);
        if (f === undefined) { failed = true; void s.unsubscribe().catch(() => {}); } else {
          sub = s;
          if (!d.send({ t: "push.add", ...f })) failed = true; // offline: one more tap tries again
        }
      } catch {
        failed = true;
      }
      recompute();
    },

    async disable() {
      const s = sub;
      testSent = false;
      failed = false;
      if (s === undefined) { recompute(); return; }
      d.send(removeMsg(s)); // first: the server forgets it even if the unsubscribe below hangs
      sub = undefined;
      serverSubscribed = false;
      recompute();
      try { await s.unsubscribe(); } catch { /* the server already dropped it */ }
    },

    test() {
      if (sub === undefined) return false;
      testSent = true;
      return d.send({ t: "push.test", endpoint: sub.endpoint });
    },

    async onLogout() {
      let off = false;
      const work = async (): Promise<void> => {
        let s = sub;
        if (s === undefined && supported && !installNeeded) s = (await (reg ?? (await d.serviceWorker!.ready)).pushManager.getSubscription()) ?? undefined; // the panel was never opened
        if (s === undefined) return;
        off = d.send(removeMsg(s)); // the server forgets it even if the browser's unsubscribe hangs
        if (await s.unsubscribe()) off = true;
      };
      await within(work(), d.logoutTimeoutMs ?? 2000); // a logout must never hang on the push service
      sub = undefined;
      return off;
    },

    replay: () => {
      if (sub !== undefined) return [{ t: "push.sub", endpoint: sub.endpoint }];
      void claim().catch(() => {}); // the next connection tries again
      return [];
    },

    hooks: {
      state(s) {
        available = s.available;
        if (s.publicKey !== undefined) key = s.publicKey;
        serverSubscribed = s.subscribed;
        recompute();
      },
      error(code: ErrorCode) {
        if (testSent && code === "limit") return;
        failed = true;
        recompute();
      },
      reset() { forget(); recompute(); },
    },
  };
}

const g = globalThis as unknown as { window?: WindowLike; Notification?: PushDeps["notification"]; PushManager?: unknown; navigator?: { serviceWorker?: PushDeps["serviceWorker"] } };
export const push: PushClient = createPushClient({
  ...(g.Notification !== undefined ? { notification: g.Notification } : {}),
  ...(g.PushManager !== undefined && g.navigator?.serviceWorker !== undefined ? { serviceWorker: g.navigator.serviceWorker } : {}),
  env: g.window !== undefined ? detectEnv(g.window) : { ios: false, standalone: false },
  send,
});
Object.assign(pushHooks, push.hooks);
replayHooks.push(push.replay);
