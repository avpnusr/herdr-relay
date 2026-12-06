// Web Push subscriptions (push spec: Subscriptions): <config dir>/push.json, atomic 0600,
// bounded fd read, max 20, one per canonical endpoint. Written only on add/remove/removeAll
// that actually change something. A hostile or stale file gives an empty store plus ONE log
// line with a fixed reason; endpoints and keys never reach a log.
import { isAuth, isP256dh } from "../shared/push.ts";
import { canonicalEndpoint } from "./pushendpoint.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

export interface PushSub { endpoint: string; p256dh: string; auth: string; createdAt: number }
export const MAX_SUBS = 20;
const MAX_FILE_BYTES = 128 * 1024;
const FILE = "push.json";

export interface PushStore {
  list(): PushSub[];
  has(endpoint: string): boolean;
  add(s: { endpoint: string; p256dh: string; auth: string }): "ok" | "limit" | "bad" | "failed";
  remove(endpoints: string[]): number;
  removeAll(): number;
}

export function createPushStore(o: {
  dir: string;
  fingerprint: string;
  log(event: string, fields: Record<string, string>): void;
  now?: () => number;
  /** test seam: replaces the disk write (throw to simulate a failing disk) */
  writer?: (json: string) => void;
}): PushStore {
  const now = o.now ?? Date.now;
  let subs = new Map<string, PushSub>();
  let failing = false; // only state changes are logged: a dead disk must not flood the journal

  const ignored = (reason: string): void => o.log("push_store_ignored", { reason });

  const load = (): void => {
    const r = readPrivateFile(`${o.dir}/${FILE}`, MAX_FILE_BYTES);
    if (!r.ok) {
      if (r.reason !== "missing") ignored(r.reason);
      return;
    }
    let j: unknown;
    try {
      j = JSON.parse(r.text);
    } catch {
      return ignored("corrupt");
    }
    const f = j as { v?: unknown; fingerprint?: unknown; subs?: unknown } | null;
    if (typeof f !== "object" || f === null || Array.isArray(f) || f.v !== 1 || typeof f.fingerprint !== "string" || !Array.isArray(f.subs)) return ignored("corrupt");
    if (f.fingerprint !== o.fingerprint) return ignored("token changed");
    for (const e of f.subs as unknown[]) {
      if (subs.size >= MAX_SUBS) break;
      const x = e as Partial<PushSub> | null;
      if (typeof x !== "object" || x === null) continue;
      const endpoint = canonicalEndpoint(x.endpoint);
      if (endpoint === undefined || !isP256dh(x.p256dh) || !isAuth(x.auth)) continue;
      if (typeof x.createdAt !== "number" || !Number.isFinite(x.createdAt) || subs.has(endpoint)) continue;
      subs.set(endpoint, { endpoint, p256dh: x.p256dh, auth: x.auth, createdAt: x.createdAt });
    }
  };
  load();

  // run `change` on the map, persist, roll back when the write fails
  const commit = (change: () => void): boolean => {
    const prev = new Map(subs);
    change();
    const json = `${JSON.stringify({ v: 1, fingerprint: o.fingerprint, subs: [...subs.values()] })}\n`;
    try {
      (o.writer ?? ((t: string) => writePrivateFile(o.dir, FILE, t)))(json);
      if (failing) {
        failing = false;
        o.log("push_store_recovered", {});
      }
      return true;
    } catch {
      subs = prev;
      if (!failing) {
        failing = true;
        o.log("push_store_write_failed", {});
      }
      return false;
    }
  };

  return {
    list: () => [...subs.values()].map((s) => ({ ...s })),
    has: (endpoint) => {
      const c = canonicalEndpoint(endpoint);
      return c !== undefined && subs.has(c);
    },
    add(s) {
      const endpoint = canonicalEndpoint(s.endpoint);
      if (endpoint === undefined || !isP256dh(s.p256dh) || !isAuth(s.auth)) return "bad";
      const old = subs.get(endpoint);
      if (old === undefined && subs.size >= MAX_SUBS) return "limit";
      if (old !== undefined && old.p256dh === s.p256dh && old.auth === s.auth) return "ok"; // nothing changed: no write
      return commit(() => void subs.set(endpoint, { endpoint, p256dh: s.p256dh, auth: s.auth, createdAt: now() })) ? "ok" : "failed";
    },
    remove(endpoints) {
      const hit = new Set<string>();
      for (const e of endpoints) {
        const c = canonicalEndpoint(e);
        if (c !== undefined && subs.has(c)) hit.add(c);
      }
      if (hit.size === 0) return 0;
      return commit(() => { for (const c of hit) subs.delete(c); }) ? hit.size : 0;
    },
    removeAll() {
      const n = subs.size;
      if (n === 0) return 0;
      return commit(() => subs.clear()) ? n : 0;
    },
  };
}
