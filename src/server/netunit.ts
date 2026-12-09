// [T13-fix2 TRAP, for the docs] PrivateTmp=yes hides /tmp inside the unit: the proxy
// script must NOT live under /tmp (production = the checkout under $HOME: fine; the
// docs row records it). [T13-fix2] AF_NETLINK is REQUIRED in RestrictAddressFamilies:
// node's os.networkInterfaces() throws without it (the debugger's real-manager proof).
// [lc35] T13: the proxy unit manager. One systemd user unit (`herdr-webui-<name>-<8hex>-net.service`)
// per container session running the T12 proxy as a standalone process; the dir
// <XDG_RUNTIME_DIR>/hw/<8hex of sha256(instance+name)> 0700 holds the socket (the total
// path capped at 100 chars - the A2 rule: NEVER under a per-call XDG_RUNTIME_DIR that a
// container could see, always under the trusted runtime dir passed by the caller). The
// allowlist reaches the unit through a 0600 JSON file under the data dir, NEVER argv.
// adopt(): the startup sweep - this instance's INACTIVE leftovers' dirs are removed, the
// ACTIVE ones are adopted (their process keeps running, nothing to re-listen), and
// ANOTHER instance's units/dirs are never touched (the JSON records the instance).
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { isSessionName, isUnitName } from "./ids.ts";
import { activeStateIsLive, netDirHex } from "./containerunits.ts";
import type { AllowEntry } from "./containersconfig.ts";

export interface NetUnits {
  /** [T13-fix M2] ONE definition (the runtime imports THIS): the dir is DERIVED from the
   *  proxy dir the caller passes (the <dataDir>/container-net/<8 hex> contract [BUG #5
   *  fix2], NEVER the XDG runtime dir - the argv scan refuses /run/user sources), the
   *  socket binds there. */
  start(o: { name: string; containerUnit: string; fp: string }): Promise<{ netUnit: string; dir: string }>;
  stop(name: string): Promise<void>;
  /** [T9's contract] the dir + JSON removal without stopping (the rollback paths). */
  remove(name: string): Promise<void>;
  adopt(): Promise<{ adopted: string[]; removed: string[] }>;
  ready(): boolean;
}

export interface NetUnitDeps {
  systemdRunBin: string;
  systemctlBin: string;
  nodeBin: string;
  script: string;
  allow: readonly AllowEntry[];
  instance: string;
  /** [T13-fix M2] the PROXY DIR source of truth: <dataDir>/container-net/<8 hex>
   *  ([BUG #5 fix2] netDirHex; the container mounts it ro at /run/hw/net). The runtimeDir
   *  is NOT used for the socket. */
  proxyDir: (name: string) => string;
  dataDir: string;
  env: NodeJS.ProcessEnv;
  run(bin: string, args: string[]): Promise<{ code: number; stdout: string }>;
  /** [secrev final m2] the wrapped-cleanup audit (container_cleanup_failed); optional: absent = silent best effort. */
  audit?: { log(event: string, fields?: Record<string, string | number>): void };
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** [T9's contract] remove also STOPS the unit: the rollback paths call remove directly. */
  exists?(p: string): boolean;
}

const HEX_RE = /^[0-9a-f]{8}$/;
const START_DEADLINE_MS = 5_000;
const START_POLL_MS = 100;

export function createNetUnits(deps: NetUnitDeps): NetUnits {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const exists = deps.exists ?? existsSync; // injectable: the fakesystemd rows create the socket themselves
  let adoptedOnce = false;

  const hexOf = (name: string): string => netDirHex(deps.instance, name); // [BUG #5 fix2] the ONE derivation (containerunits)
  // [T13-fix M2 + BUG #5 fix2] the dir is the CALLER's proxy dir (the hex-keyed
  // <dataDir>/container-net/<8 hex> contract): the socket binds <proxyDir>/p.sock, the
  // SAME dir the container mounts ro at /run/hw/net - the container always sees the
  // socket the proxy bound.
  const dirOf = (name: string): string => deps.proxyDir(name);
  const unitOf = (name: string): string => `herdr-webui-${name}-${hexOf(name)}-net.service`;
  const jsonOf = (name: string): string => `${dirOf(name)}/allow.json`; // [T13-fix M2] the config lives UNDER the proxy dir (ro-mounted in the container), never argv

  /** The per-session allowlist file: 0600, never argv. Records the instance + hex for adopt(). */
  const writeJson = (name: string, unit: string): string => {
    const dir = `${deps.dataDir}/container-net`;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = jsonOf(name);
    const prev = (() => { try { return lstatSync(file); } catch { return undefined; } })();
    if (prev !== undefined) rmSync(file, { force: true }); // a stale one: replaced atomically-enough (0600 below)
    // [T13-fix m4] the 'wx' flag: the write REFUSES if a symlink appeared at the path
    // between the rm and the write (never follows, never overwrites a decoy)
    try {
      writeFileSync(file, JSON.stringify({ instance: deps.instance, hex: hexOf(name), unit, allow: deps.allow }), { mode: 0o600, flag: "wx" });
    } catch {
      throw new Error("failed");
    }
    return file;
  };

  return {
    async start(o: { name: string; containerUnit: string; fp: string }): Promise<{ netUnit: string; dir: string }> {
      if (!isSessionName(o.name)) throw new Error("bad_request");
      if (!isUnitName(o.containerUnit)) throw new Error("bad_request");
      const dir = dirOf(o.name);
      const sock = `${dir}/p.sock`;
      if (sock.length > 100) throw new Error("bad_request"); // the A2 rule: the socket path is capped
      const unit = unitOf(o.name);
      // the dir: a planted SYMLINK at the path is unlinked (never followed), a real dir kept
      let st = undefined;
      try { st = lstatSync(dir); } catch { /* not there */ }
      if (st !== undefined) {
        if (st.isSymbolicLink()) rmSync(dir, { force: true });
        else if (!st.isDirectory()) rmSync(dir, { force: true });
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const json = writeJson(o.name, unit); // [T13-fix M2] the config lives INSIDE the dir: the dir exists first
      // the exact unit shape (pinned): systemd-run --user with the hardening properties,
      // the net proxy as a standalone node process; the allowlist rides the JSON file
      const r = await deps.run(deps.systemdRunBin, [
        "--user", "--collect", "--quiet",
        `--unit=${unit}`,
        "--property=Type=simple",
        `--property=PartOf=${o.containerUnit}`,
        `--property=BindsTo=${o.containerUnit}`, // [A1] the net unit stops with the container; the container NEVER depends on the net unit
        `--property=After=${o.containerUnit}`,
        "--property=Restart=on-failure",
        "--property=RestartSec=1",
        "--property=MemoryMax=128M",
        "--property=TasksMax=64",
        "--property=StandardOutput=journal",
        "--property=StandardError=journal",
        "--property=KillMode=control-group",
        // [T13-fix m3] the proxy parses hostile bytes as the owner uid: sandbox it
        "--property=NoNewPrivileges=yes",
        "--property=ProtectSystem=strict",
        "--property=ProtectHome=read-only",
        `--property=ReadWritePaths=${dir}`, // the only writable path (the socket + the config live here)
        "--property=PrivateTmp=yes",
        "--property=RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK", // [T13-fix2] AF_NETLINK: node's os.networkInterfaces() (the proxy's own()) THROWS without it - the debugger proved it on the real user manager
        "--property=SystemCallFilter=@system-service",
        `--setenv=HW_NET_SESSION=${o.name}`, // [T13-fix M1] the session reaches the process through the env, validated there
        // [T13-fix M1] the argv is <sock> <json> ONLY: the netproxy main reads (socketPath, configPath)
        "--", deps.nodeBin, deps.script, sock, json,
      ]);
      if (r.code !== 0) {
        // [T13-fix2] a failed systemd-run must not leave the proxy dir behind (the name
        // would wedge: the next start finds a dir it did not create)
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
        throw new Error("failed");
      }
      // wait <= 5 s for p.sock to exist as a socket, else stop the unit and fail
      const deadline = now() + START_DEADLINE_MS;
      for (;;) {
        let isSock = false;
        if (exists(sock)) {
          try { isSock = lstatSync(sock).isSocket(); } catch { /* not there yet */ }
        }
        if (isSock) return { netUnit: unit, dir };
        if (now() >= deadline) {
          await deps.run(deps.systemctlBin, ["--user", "stop", unit]).catch(() => {});
          // [T13-fix m4] the JSON goes too: a timed-out start leaves no stale allowlist
          try { rmSync(json, { force: true }); } catch { /* best effort */ }
          throw new Error("failed");
        }
        await sleep(START_POLL_MS);
      }
    },

    async stop(name: string): Promise<void> {
      if (!isSessionName(name)) return;
      await deps.run(deps.systemctlBin, ["--user", "stop", unitOf(name)]).catch(() => {});
      // the dir: a no-follow removal (node rm unlinks a top-level link instead of descending).
      // [T13-fix m4] rmSync throws SYNCHRONOUSLY: Promise.resolve().catch never sees it - wrap.
      try { rmSync(dirOf(name), { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ }
      try { rmSync(jsonOf(name), { force: true }); } catch { /* already gone */ }
    },

    async remove(name: string): Promise<void> {
      // [T9's contract] remove also stops the unit: the rollback paths call remove directly
      if (!isSessionName(name)) return;
      await deps.run(deps.systemctlBin, ["--user", "stop", unitOf(name)]).catch(() => {});
      try { rmSync(dirOf(name), { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ }
      try { rmSync(jsonOf(name), { force: true }); } catch { /* already gone */ }
    },

    async adopt(): Promise<{ adopted: string[]; removed: string[] }> {
      const adopted: string[] = [];
      const removed: string[] = [];
      // the ACTIVE net units of any instance (the unit list is user-global)
      // [review 2a] --plain: without it a failed/not-found unit prints a leading '\u25cf'
      // column and cols[2] reads 'loaded' - activeStateIsLive('loaded') would adopt a
      // FAILED unit as live (and mis-shift every column).
      // [Opus FINAL M1] a FAILED listing (a systemctl error, the runner's code -1 after
      // the 10 s bound under startup load) reads as NO live units - treating that as
      // 'everything is an inactive leftover' would STOP every LIVE proxy and rm its dir
      // at every web-UI restart (the fail-open class, like containerreconcile's 'unknown').
      // SKIP the sweep entirely: adopt nothing, remove nothing, adoptedOnce stays FALSE
      // (the status says why 'net'); the next status ask re-runs the reconcile.
      const list = await deps.run(deps.systemctlBin, ["--user", "list-units", "--all", "--no-legend", "--no-pager", "--plain", "herdr-webui-*-net.service"]).catch(() => ({ code: 1, stdout: "" }));
      if (list.code !== 0) return { adopted, removed };
      const activeUnits = new Set<string>();
      {
        for (const line of list.stdout.split("\n")) {
          const cols = line.trim().split(/\s+/);
          // [T17-fix2 m3] the ACTIVE column (cols[2]) through activeStateIsLive: a 'dead'
          // SUB (the container exited, the unit is dying) must still read LIVE for adopt
          if (cols.length >= 3 && activeStateIsLive(cols[2]!)) activeUnits.add(cols[0]!);
        }
      }
      // sweep THIS instance's records. [T13-fix m2 + BUG #8] the record IS the
      // ro-mounted allow.json UNDER the hex-keyed proxy dir (the layout production
      // writes since T13-fix moved it there): <container-net>/<8 hex>/allow.json. The
      // record is used ONLY for the instance + name recovery; the unit, hex and dir are
      // RE-DERIVED and must AGREE (a hand-edited JSON cannot make adopt stop an
      // arbitrary unit or rm another session's live dir).
      // Every unit state except inactive/failed counts as LIVE (auto-restart after a
      // crash is 'activating': adopt must not stop it).
      const netDir = `${deps.dataDir}/container-net`;
      let entries: string[] = [];
      try { entries = readdirSync(netDir); } catch { /* nothing to adopt */ }
      for (const entry of entries) {
        if (!/^[0-9a-f]{8}$/.test(entry)) continue; // a hex-keyed proxy dir; anything else is not ours
        let rec: { instance?: string; hex?: string; unit?: string } = {};
        try { rec = JSON.parse(readFileSync(join2(netDir, entry, "allow.json"), "utf8")) as typeof rec; } catch { continue; }
        if (rec.instance !== deps.instance || rec.hex !== entry) continue; // ANOTHER instance's or a mismatched dir: never touched
        // the session name is recoverable only from the record's unit; the DERIVED hex
        // of that name must equal the dir (the pin: a forged unit with another session's
        // name derives a different hex and is skipped)
        const m = /^herdr-webui-([A-Za-z0-9._-]{1,64})-([0-9a-f]{8})-net\.service$/.exec(rec.unit ?? "");
        if (m === null) continue;
        const name = m[1]!;
        if (!isSessionName(name)) continue;
        if (hexOf(name) !== entry) continue; // the hex is DERIVED, never trusted from the record
        const unit = unitOf(name);
        if (activeUnits.has(unit)) {
          adopted.push(name); // its process keeps running: nothing to re-listen
          continue;
        }
        // this instance's INACTIVE leftover: the unit is gone, the dirs are stale
        await deps.run(deps.systemctlBin, ["--user", "stop", "--", unit]).catch(() => {}); // [m2] the '--' guard: a unit name can never become an option
        // [secrev final m2] the rm is wrapped: a leftover the owner-side rm cannot remove
        // (a subuid entry, an EACCES) must NEVER throw out of adopt BEFORE adoptedOnce is
        // set - ready() would stay false and the status would say why 'net' forever. The
        // failure is audited; the next reconcile retries the sweep.
        try {
          rmSync(dirOf(name), { recursive: true, force: true, maxRetries: 5 });
          removed.push(name);
        } catch {
          deps.audit?.log("container_cleanup_failed", { name });
        }
      }
      adoptedOnce = true;
      return { adopted, removed };
    },

    ready: (): boolean => adoptedOnce,
  };
}

const join2 = (a: string, b: string, c?: string): string => c === undefined
  ? (a.endsWith("/") ? a + b : `${a}/${b}`)
  : join2(join2(a, b), c); // [BUG #8] the 3-segment form for <netDir>/<hex>/allow.json
