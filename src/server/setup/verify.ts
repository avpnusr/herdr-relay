// [lc41] T7: the post-restart verification. The service must be ACTIVE, the served
// index.html must equal the freshly built dist/web/index.html, and the login token's
// fingerprint (the FIRST 8 HEX of the sha256 of token.hash - the same function main.ts
// uses, replicated here with a contract row) must equal the stored one: a changed
// token without `rotate` is a LOUD blocking check. Polls at least 20 s (500 ms steps
// on the injected clock/fetch) until active or failed/StartLimit.
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Check, Ctx } from "./types.ts";
// a wildcard bind is probed on loopback (the config's own loopback shapes)
const isLoopback = (h: string): boolean => h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);
// [m9] loopback or a private-range IPv4 literal (the same host a local reverse proxy binds)
// The configured host is the bind address, so beyond the private ranges only an address this
// machine really has is probed (S9: a host name of this machine). Tailscale 100.64/10 counts as private.
const isPrivate = (h: string): boolean => isLoopback(h) || /^10(?:\.\d{1,3}){3}$/.test(h) || /^192\.168(?:\.\d{1,3}){2}$/.test(h) || /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(h) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}$/.test(h);
export interface AddrDeps {
  lookup?: (host: string, opts: { all: true }) => Promise<Array<{ address: string }>>;
  interfaces?: () => NodeJS.Dict<Array<{ address: string; family?: string | number }> | undefined>;
}
const stripBracket = (h: string): string => (h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h);
// [b3a-r P2-3] hostname answers are checked against loopback or this machine's own
// addresses (all records, not just the first); injectable so tests never touch DNS.
export async function isLocalAddr(h: string, deps: AddrDeps = {}): Promise<boolean> {
  const host = stripBracket(h);
  if (isPrivate(host)) return true;
  const ifaces = (deps.interfaces ?? networkInterfaces)();
  const own = new Set<string>();
  for (const list of Object.values(ifaces)) for (const i of list ?? []) if (typeof i?.address === "string") own.add(stripBracket(i.address));
  if (own.has(host)) return true;
  if (isIP(host) !== 0) return false;
  const fn = deps.lookup ?? (async (host: string) => (await lookup(host, { all: true })) as Array<{ address: string }>);
  const found = await fn(host, { all: true }).catch(() => []);
  const list = Array.isArray(found) ? found : found === undefined ? [] : [found];
  // [r2 sec5] EVERY answer must be local (and there must be one): fetch could use any of them
  return list.length > 0 && list.every((r) => {
    if (typeof r?.address !== "string") return false;
    const a = stripBracket(r.address);
    return isLoopback(a) || own.has(a);
  });
}

/** The first 8 hex of the sha256 of token.hash - byte-identical to main.ts's private
 *  tokenFingerprint (pinned by the contract row; main.ts stays untouched). */
export function tokenFingerprintOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 8);
}

const POLL_MS = 500;
const MIN_POLL_MS = 20_000;

/** [live check B4 + bug 8] The asset references of a built index.html: the src/href
 *  refs into assets/ - the real vite build emits RELATIVE refs (base './', e.g.
 *  `src="./assets/index-BSPEKaVd.js"`), an absolute `/assets/...` is accepted too. The
 *  refs are NORMALISED (a leading ./ or / stripped) so served and fresh compare equal. */
export function assetRefsOf(html: string): string[] {
  return [...html.matchAll(/(?:src|href)="([^"']*assets\/[^"']+\.(?:js|css))"/g)].map((m) => m[1]!.replace(/^[.][/]?/, "").replace(/^\//, "")).sort();
}

export async function verifyService(ctx: Ctx, o: { minPollMs?: number; started?: boolean } & AddrDeps = {}): Promise<Check[]> {
  const out: Check[] = [];
  const systemctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  const minPoll = o.minPollMs ?? MIN_POLL_MS;
  // 1) the service is active (the restart settled)
  const active = await ctx.runner.probe({ argv: [systemctl, "--user", "is-active", "herdr-webui"], timeoutMs: 10_000 });
  if (!/^active/.test(active.stdout.trim())) {
    // [debugger wording] an INSTALL that started the service says 'after the start';
    // an update keeps 'after the restart'
    const when = o.started === true ? "start" : "restart";
    out.push({ id: "verify.active", ok: false, level: "block", text: `the herdr-webui service is not active after the ${when} (${active.stdout.trim() || "no answer"})` });
    return out;
  }
  out.push({ id: "verify.active", ok: true, level: "block", text: "the service is active" });
  // 2) poll the served index.html against the fresh dist/web/index.html (>= 20 s).
  // [live check B4] the app REWRITES the page on serve (data-palette on <html>, a merged
  // theme-color meta) so the BYTES never match: compare the ASSET REFERENCES instead -
  // the index-<hash>.js (and .css) refs carry the build id.
  const assetRefs = assetRefsOf;
  let served: string | undefined;
  let deadlineHit = false;
  try {
    const fresh = await ctx.fs.readFile(join(ctx.repo, "dist", "web", "index.html"));
    const wantRefs = assetRefs(fresh);
    if (wantRefs.length === 0) {
      out.push({ id: "verify.served", ok: false, level: "block", text: "the fresh dist/web/index.html has no assets/ reference - the build looks broken" });
      return out;
    }
    const cfgRaw = await ctx.fs.readFile(join(ctx.configDir, "config.json")).catch(() => "");
    let host = "127.0.0.1";
    let port = 8787;
    try {
      const cfg = JSON.parse(cfgRaw) as { host?: unknown; port?: unknown };
      if (typeof cfg.host === "string" && cfg.host !== "") host = isLoopback(cfg.host) || cfg.host === "0.0.0.0" || cfg.host === "::" ? "127.0.0.1" : cfg.host; // a wildcard bind is probed on loopback
      if (typeof cfg.port === "number") port = cfg.port;
    } catch { /* the defaults */ }
    // [m9] only a loopback/local address is ever fetched (a hostile config.host must
    // not make the wizard fetch elsewhere), and never a redirect
    if (!(await isLocalAddr(host, { ...(o.lookup !== undefined ? { lookup: o.lookup } : {}), ...(o.interfaces !== undefined ? { interfaces: o.interfaces } : {}) }))) {
      out.push({ id: "verify.served", ok: false, level: "block", text: `the configured host (${host}) is not a local address - the wizard only probes loopback` });
      return out;
    }
    const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const url = `http://${urlHost}:${port}/`;
    const start = ctx.now();
    // [live check, the hang] the poll is HARD-BOUNDED: a per-request timeout (~3 s, a
    // real wall timer - a fake fetch that ignores the AbortSignal still loses the race),
    // a bounded number of systemctl show probes, and a wall-clock backstop so the
    // INJECTED clock alone can never keep a hanging server polling for minutes
    const REQ_MS = 3_000;
    const WALL_BACKSTOP_MS = minPoll + 30_000;
    const wallStart = Date.now();
    let shows = 0;
    let last: unknown;
    for (;;) {
      try {
        const page = ctx.fetch(url, { redirect: "error", signal: AbortSignal.timeout(REQ_MS) } as RequestInit);
        page.catch(() => {}); // a hanging fetch never rejects the run itself
        const res = await Promise.race([
          page,
          new Promise<never>((_, rej) => {
            const t = setTimeout(() => rej(new Error(`the server did not answer within ${Math.round(REQ_MS / 1000)} s`)), REQ_MS);
            t.unref?.();
          }),
        ]);
        if (res.status === 200) {
          const body = await res.text();
          const gotRefs = assetRefs(body);
          if (gotRefs.length === 0) {
            last = new Error("the served page has no assets/ reference");
          } else if (gotRefs.join("|") === wantRefs.join("|")) {
            // [bug 8] the referenced .js itself: fetched from the app and compared with
            // the fresh dist/web/assets/<file> (the refs carry the build id, the bytes
            // prove the app serves THIS build)
            const jsRef = wantRefs.find((r) => r.endsWith(".js"));
            let jsOk = true;
            let jsWhy = "";
            if (jsRef !== undefined) {
              try {
                const wantJs = await ctx.fs.readFile(join(ctx.repo, "dist", "web", jsRef)); // jsRef already carries assets/
                const resJs = await Promise.race([
                  ctx.fetch(`${url}${jsRef}`, { redirect: "error", signal: AbortSignal.timeout(REQ_MS) } as RequestInit),
                  new Promise<never>((_, rej) => {
                    const t = setTimeout(() => rej(new Error("no answer")), REQ_MS);
                    t.unref?.();
                  }),
                ]);
                const got = createHash("sha256").update(await resJs.text()).digest("hex");
                const want = createHash("sha256").update(wantJs).digest("hex");
                if (resJs.status !== 200 || got !== want) { jsOk = false; jsWhy = "the served .js differs from the fresh build"; }
              } catch {
                jsOk = false;
                jsWhy = "the served .js could not be fetched";
              }
            }
            if (jsOk) {
              served = body;
              break;
            }
            last = new Error(jsWhy);
          } else {
            last = new Error(`the served asset references differ from the fresh build (served ${gotRefs.join(", ")}, fresh ${wantRefs.join(", ")})`);
          }
        } else {
          last = new Error(`the server answered ${res.status}, not 200`);
        }
      } catch (err) {
        last = err;
      }
      const elapsed = ctx.now() - start;
      if (elapsed >= minPoll) {
        // one last state look: failed/StartLimit ends the poll (bounded probe count)
        if (shows < 20) {
          shows += 1;
          const show = await ctx.runner.probe({ argv: [systemctl, "--user", "show", "-p", "ActiveState,SubState", "herdr-webui"], timeoutMs: 10_000 });
          const sub = /SubState=(\S+)/.exec(show.stdout)?.[1] ?? "";
          if (/failed|StartLimit/i.test(sub)) break;
        }
        { deadlineHit = true; break; }
      }
      // the wall backstop: never minutes of a hanging server
      if (Date.now() - wallStart > WALL_BACKSTOP_MS) { deadlineHit = true; break; }
      await new Promise<void>((res) => setTimeout(res, POLL_MS));
    }
    if (served === undefined) {
      out.push({ id: "verify.served", ok: false, level: "block", text: `the served web page did not match the fresh build within ${Math.round(minPoll / 1000)} s (${(last as Error | undefined)?.message ?? "no answer"}${deadlineHit ? "" : " - the service entered a failed state"})` });
    } else {
      out.push({ id: "verify.served", ok: true, level: "block", text: "the served page's asset references match the fresh build" });
    }
  } catch (err) {
    out.push({ id: "verify.served", ok: false, level: "block", text: `the fresh build could not be read for the comparison: ${(err as Error).message}` });
  }
  // 3) the token fingerprint: the stored core fingerprint vs the live token.hash
  try {
    const live = await ctx.fs.readBytes(join(ctx.configDir, "token.hash"), 4096);
    const fp = tokenFingerprintOf(live);
    const st = await import("./state.ts");
    const stateR = await st.readState(ctx.fs, join(ctx.configDir, "install.json"));
    const stored = stateR.ok ? stateR.state?.features.core?.fingerprint?.tokenFp : undefined;
    if (stored !== undefined && typeof stored === "string" && stored !== fp) {
      // a changed token WITHOUT `rotate` is a loud blocking check
      out.push({ id: "verify.token", ok: false, level: "block", text: "the login token CHANGED since the install (token.hash differs from the recorded fingerprint): if you did not run `node src/server/main.ts rotate`, investigate before trusting the service - if you ran rotate, run update --accept-token-change" });
    } else {
      out.push({ id: "verify.token", ok: true, level: "block", text: "the login token is unchanged" });
    }
  } catch {
    out.push({ id: "verify.token", ok: true, level: "warn", text: "no login token to verify (run `node src/server/main.ts init` in a terminal)" });
  }
  return out;
}
void (0 as unknown as Check);
