// [lc35] T8: the per-session agent-home assets. Everything runs through an injected fs
// seam so the tests never touch the real home. The agent home is HOSTILE territory (the
// dir is mounted rw into the container): the refreshed home is built WHOLE in a sibling
// temp dir and swapped at the TOP LEVEL only (old aside -> new into place -> no-follow
// removal of the old) - [T8-fix C1] no per-leaf swap ever walks into the old tree, so a
// symlinked INTERMEDIATE (.pi, .ssh, extensions, .local/...) can never drag the host into
// deleting or overwriting anything outside the sandbox. The kept content (.pi/agent/
// sessions, .claude) is MOVED from the old home into the new one with rename after a
// realDirChain check: no host open/copy of the trees, no size/count/depth limit; symlinks,
// FIFOs and sockets travel inside the moved trees and are never opened by host code (only
// lstat chains + rename; cleanup is no-follow). A failed kept-tree move keeps the old home
// aside (audited with the session name, never removed) and the start still succeeds. Secrets rule: only
// the allowlisted `ollama-cloud` entry of the source auth.json ever crosses; the claude
// token only ever lands in the 0600 env file; secret files are read fd-based
// (O_NOFOLLOW|O_NONBLOCK: a FIFO cannot hang a start, a foreign owner is refused).
//
// CONTRACT for T9a/T9b (what they consume from here): ensureAgentHome / removeAgentHome /
// agentHomeDir / envFileFor / realFsAssets (the FsAssets seam; T9b holds BOTH FsAssets and
// FsSeam); the fixed in-container mount targets: the bridge tree at
// /opt/hw/bridge/node_modules, the claude ELF at /opt/hw/claude/claude, the pi install at
// /opt/hw/pi-install, node at /opt/hw/pi-node; the two fixed in-container symlinks the
// home carries: .pi/agent/install -> /opt/hw/pi-install, .local/share/pi-node ->
// /opt/hw/pi-node. LIMITATION (T8-fix nit): the .ssh/config Host blocks come from
// AssetsIn.sshHosts (the caller derives them from the allow config's proto-ssh entries);
// absent = the ssh.github.com:443 default only.
import type { ContainersConfig } from "./containersconfig.ts";
import { isSessionName } from "./ids.ts";
import { readPrivateFile } from "./privatefile.ts";
import { ensureIdeasDir } from "./ideasfile.ts";
import { dirname, join } from "node:path";
import * as fsPromises from "node:fs/promises";

export interface AssetsIn {
  name: string;
  /** `<home>/.local/share/herdr-webui` - the app data dir, never the real config root. */
  dataDir: string;
  creds: ContainersConfig["credentials"];
  /** [lc40] T4] the TEAM profile: the intercom package LAST, the persona copy, the herdr-team symlink; absent = solo. */
  team?: boolean;
  /** extension names under <piAgentFrom>/extensions to copy (quota-guard, usage-export, herdr-agent-state.ts). */
  extensions: readonly string[];
  /** The in-container signing layout (T14/T9b wire it): absent = the signing files are skipped. */
  signing?: { pubKey: string; userName: string; userEmail: string; knownHosts?: string };
  /** The ssh Host blocks for .ssh/config, derived by the caller from the allow config's
   *  proto-ssh entries (the owner's git host included); absent = ssh.github.com:443 only. */
  sshHosts?: readonly { host: string; port: number }[];
  /** [T8-fix2 m2] the cleanup hooks for the best-effort aside removal: the caller passes
   *  the same audit + podman-unshare runner it gives removeAgentHome. */
  cleanup?: { audit?: (event: string, fields: Record<string, string | number>) => void; podmanUnshare?: (argv: string[]) => Promise<void> };
}

/** The fs seam: node:fs/promises shaped, injectable/fakeable per method. */
export interface FsAssets {
  mkdir(p: string, o?: { recursive?: boolean; mode?: number }): Promise<void>;
  lstat(p: string): Promise<StatsLike>;
  stat(p: string): Promise<StatsLike>;
  readFile(p: string): Promise<string>;
  writeFile(p: string, data: string, o?: { mode?: number }): Promise<void>;
  rm(p: string, o?: { recursive?: boolean; force?: boolean; maxRetries?: number }): Promise<void>;
  /** [T9-fix nit] the non-recursive remove for failed()'s rmdir-only-when-empty. */
  rmdir(p: string): Promise<void>;
  rename(a: string, b: string): Promise<void>;
  copyFile(a: string, b: string): Promise<void>;
  symlink(target: string, path: string): Promise<void>;
  chmod(p: string, mode: number): Promise<void>;
  realpath(p: string): Promise<string>;
  readdir(p: string): Promise<DirentLike[]>;
  /** [T8-fix m2] the fd-based private read (O_NOFOLLOW|O_NONBLOCK, fstat regular+size,
   *  uid+mode when required): what was checked is what is read; a FIFO never hangs. */
  readPrivate(p: string, maxBytes: number, o?: { requireMode?: number }): Promise<{ ok: true; text: string } | { ok: false; reason: string }>;
}
export interface StatsLike {
  size: number;
  uid: number;
  mode: number;
  dev: number; // [T9b] the mount TOCTOU records the src's dev:ino
  ino: number;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isFile(): boolean;
}
export interface DirentLike {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isFile(): boolean;
}

/** The real fs, shaped for the seam. */
export const realFsAssets = (): FsAssets => {
  const f = fsPromises;
  return {
    mkdir: async (p, o) => { await f.mkdir(p, o as never); },
    lstat: async (p) => { const s = await f.lstat(p); return { size: s.size, uid: s.uid, mode: s.mode, dev: s.dev, ino: s.ino, isDirectory: () => s.isDirectory(), isSymbolicLink: () => s.isSymbolicLink(), isFile: () => s.isFile() }; },
    stat: async (p) => { const s = await f.stat(p); return { size: s.size, uid: s.uid, mode: s.mode, dev: s.dev, ino: s.ino, isDirectory: () => s.isDirectory(), isSymbolicLink: () => s.isSymbolicLink(), isFile: () => s.isFile() }; },
    readFile: (p) => f.readFile(p, "utf8"),
    writeFile: async (p, d, o) => { await f.writeFile(p, d, o as never); },
    rm: async (p, o) => { await f.rm(p, o as never); },
    rmdir: async (p) => { await f.rmdir(p); },
    rename: async (a, b) => { await f.rename(a, b); },
    copyFile: async (a, b) => { await f.copyFile(a, b); },
    symlink: async (t, p) => { await f.symlink(t, p); },
    chmod: async (p, m) => { await f.chmod(p, m); },
    realpath: (p) => f.realpath(p),
    readdir: async (p) => (await f.readdir(p, { withFileTypes: true }) as unknown as DirentLike[]),
    readPrivate: (p, maxBytes, o) => {
      const r = readPrivateFile(p, maxBytes, {
        requireUid: process.getuid?.() ?? 0,
        ...(o?.requireMode !== undefined ? { requireMode: o.requireMode } : {}),
      });
      return r.ok ? Promise.resolve({ ok: true as const, text: r.text }) : Promise.resolve({ ok: false as const, reason: r.reason });
    },
  };
};

/** The per-session agent home on the HOST: <dataDir>/container-agents/<name>, mounted rw at /home/agent. */
export function agentHomeDir(dataDir: string, name: string): string {
  return join(dataDir, "container-agents", name);
}

/** The per-session env file: <dataDir>/container-env/<name>.env (spawnServer derives and enforces exactly this path). */
export function envFileFor(dataDir: string, name: string): string {
  return join(dataDir, "container-env", `${name}.env`);
}

const OLLAMA_KEY = "ollama-cloud"; // the ONLY provider entry that ever crosses the boundary
const AUTH_MAX_BYTES = 256 * 1024; // a source bigger than this is not an auth file
const TOKEN_MAX_BYTES = 4096;
const TOKEN_RE = /^[A-Za-z0-9._-]{8,2048}$/; // single line, no spaces, credential-shaped
const KEY_RE = /^[!-~]{8,2048}$/; // the copied provider key: printable ASCII, no spaces, bounded
// the in-container constants (the A3 mount table): the bridge tree and the claude ELF
const BRIDGE_MOUNT = "/opt/hw/bridge/node_modules";
const CLAUDE_MOUNT = "/opt/hw/claude/claude";
const PI_INSTALL_MOUNT = "/opt/hw/pi-install";
const PI_NODE_MOUNT = "/opt/hw/pi-node";
const SSH_AGENT_SOCK = "/run/hw/agent/agent.sock"; // ENV_CONSTANTS.SSH_AUTH_SOCK
// [lc40] T4] the settings.json packages by profile (decision 5: solo [bridge, ollama], team adds intercom LAST)
const packagesFor = (team: boolean): string[] => [
  `${BRIDGE_MOUNT}/pi-claude-bridge`,
  `${BRIDGE_MOUNT}/pi-ollama-cloud`,
  ...(team ? [`${BRIDGE_MOUNT}/pi-intercom`] : []),
];
const TEAM_MOUNT = "/opt/hw/team"; // row 13's in-container target (containerpaths mounts it)
const PERSONA_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}\.md$/; // [lc40] T4] the persona file NAME (the PERSONA_RE stem + .md)
const PERSONA_MAX = 32; // at most 32 personas, the rest skipped
const PERSONA_MAX_BYTES = 64 * 1024;

/** [lc40] T4 + secrev final m1] The persona source scan (team homes only):
 *  <piAgentFrom>/agents must be a REAL directory OWNED BY US and not group/world-
 *  writable (another local user could otherwise swap a persona under us), and every
 *  persona is READ FD-BASED (fs.readPrivate: O_NOFOLLOW, a regular file, our uid, the
 *  size cap) - never re-opened by path, never copied with copyFile, so a file swapped
 *  for a symlink between the scan and the read is SKIPPED and the target's bytes never
 *  reach the hostile container's home. Zero valid personas refuses the whole home
 *  (decision 6: the catalogue would say available while pi cannot find the persona). */
async function collectPersonas(srcDir: string, fs: FsAssets): Promise<Array<{ name: string; text: string; mode: number }>> {
  let st;
  try { st = await fs.lstat(srcDir); } catch { return []; }
  if (st.isSymbolicLink() || !st.isDirectory()) return [];
  if (st.uid !== (process.getuid?.() ?? -1) || (st.mode & 0o022) !== 0) return []; // [secrev m1] the dir itself must be ours and tight
  const out: Array<{ name: string; text: string; mode: number }> = [];
  let names: DirentLike[];
  try { names = await fs.readdir(srcDir); } catch { return []; }
  for (const e of names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) { // deterministic: the first 32 in name order
    if (!PERSONA_FILE_RE.test(e.name)) continue;
    if (!e.isFile() || e.isSymbolicLink()) continue; // no-follow: a symlink/FIFO/dir entry is skipped
    let pst;
    try { pst = await fs.lstat(join(srcDir, e.name)); } catch { continue; }
    if (pst.isSymbolicLink() || !pst.isFile()) continue; // the dirent and the lstat must agree
    if (pst.uid !== (process.getuid?.() ?? -1) || (pst.mode & 0o022) !== 0 || pst.size > PERSONA_MAX_BYTES) continue;
    // [secrev m1] the READ is fd-based: a swap between the checks and this read refuses
    const read = await fs.readPrivate(join(srcDir, e.name), PERSONA_MAX_BYTES).catch(() => undefined);
    if (read === undefined || !read.ok) continue; // swapped for a symlink / unreadable: skipped, never a leak
    out.push({ name: e.name, text: read.text, mode: pst.mode });
    if (out.length >= PERSONA_MAX) break;
  }
  return out;
}

/** [T8-fix m1] the ONLY provider entry of the source auth.json crosses the boundary,
 *  and only its ALLOWLISTED keys: `type` + `key`, strings, the key charset/length-checked.
 *  Everything else - other providers, extra fields like a refresh token - is dropped. */
async function deriveAuth(piAgentFrom: string, fs: FsAssets): Promise<{ ok: true; json: string } | { ok: false }> {
  // the source may be a symlink: resolve it ONCE, then read the RESOLVED path fd-based
  // (O_NOFOLLOW: a symlink at the resolved target, a FIFO or a foreign owner all refuse)
  const src = await fs.realpath(join(piAgentFrom, "auth.json")).catch(() => undefined);
  if (src === undefined) return { ok: false };
  const r = await fs.readPrivate(src, AUTH_MAX_BYTES);
  if (!r.ok) return { ok: false };
  let parsed: unknown;
  try { parsed = JSON.parse(r.text); } catch { return { ok: false }; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
  const entry = (parsed as Record<string, unknown>)[OLLAMA_KEY];
  if (entry === undefined) return { ok: true, json: "{}" };
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return { ok: false };
  const e = entry as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of ["type", "key"] as const) {
    const v = e[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.length === 0 || v.length > 256 || /[\x00-\x1f\x7f]/.test(v)) return { ok: false };
    if (k === "key" && !KEY_RE.test(v)) return { ok: false };
    out[k] = v;
  }
  if (out.key === undefined) return { ok: false }; // an entry without a key is not a credential
  return { ok: true, json: JSON.stringify({ [OLLAMA_KEY]: out }, null, 2) };
}

/** The claude token: only a 0600, uid-owned, single-line, <=4 KiB REGULAR file (read
 *  fd-based) yields the token; anything else (0644, a symlink, a FIFO, a foreign owner,
 *  two lines, 5 KiB, a space) yields an EMPTY env file - never a partial secret. */
async function readToken(path: string, fs: FsAssets): Promise<string | undefined> {
  const r = await fs.readPrivate(path, TOKEN_MAX_BYTES, { requireMode: 0o600 });
  if (!r.ok) return undefined;
  const t = r.text.endsWith("\n") ? r.text.slice(0, -1) : r.text;
  if (t.includes("\n")) return undefined; // two lines refuse
  if (!TOKEN_RE.test(t)) return undefined;
  return t;
}

/** [T8-fix m3] the .gitconfig signing values are validated BEFORE interpolation: no
 *  control characters, no leading `[`/`]`, sane lengths, the pub key is ONE ssh line. */
const validGitValue = (v: string, max = 256): boolean =>
  typeof v === "string" && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v) && !v.startsWith("[") && !v.startsWith("]");
const validPubKey = (v: string): boolean =>
  typeof v === "string" && v.length > 0 && v.length <= 8192 && !v.includes("\n") && /^[A-Za-z0-9-]+ [A-Za-z0-9+/=]{16,}(\s\S+)?$/.test(v);
function validSigning(s: NonNullable<AssetsIn["signing"]>): boolean {
  return validGitValue(s.userName) && validGitValue(s.userEmail) && validPubKey(s.pubKey);
}
/** [T8-fix nit] the ssh Host blocks are config-derived, but AssetsIn is a trust boundary:
 *  a host that could inject .ssh/config directives (a newline, a space) refuses. */
const validSshHosts = (hosts: readonly { host: string; port: number }[]): boolean =>
  hosts.every((h) => /^[A-Za-z0-9.*-]{1,253}$/.test(h.host) && Number.isInteger(h.port) && h.port > 0 && h.port < 65536);

/** A no-follow recursive copy for SOURCE trees (host-owned): files and dirs; a symlink
 *  entry inside the source is SKIPPED (fail visible: the extension breaks, a decoy is
 *  never followed). */
async function copyTree(src: string, dst: string, fs: FsAssets, mode?: number): Promise<void> {
  const st = await fs.stat(src);
  if (st.isDirectory()) {
    await fs.mkdir(dst, { recursive: true, mode: mode ?? 0o700 });
    for (const e of await fs.readdir(src)) {
      if (e.isSymbolicLink()) continue; // shortcut: never followed, the entry is skipped
      await copyTree(join(src, e.name), join(dst, e.name), fs);
    }
    return;
  }
  await fs.mkdir(dirname(dst), { recursive: true, mode: 0o755 });
  await fs.copyFile(src, dst);
  await fs.chmod(dst, st.mode & 0o777); // executables stay executable
}

/** [T8-fix C1] every path component from a verified-real base is checked with lstat
 *  ONE segment at a time - lstat only refuses to follow the FINAL component, so a chain
 *  is walked stepwise; the container is not running during ensureAgentHome (race-free). */
async function realDirChain(base: string, rel: string, fs: FsAssets): Promise<boolean> {
  let p = base;
  for (const seg of rel.split("/")) {
    p = join(p, seg);
    const st = await fs.lstat(p).catch(() => undefined);
    if (st === undefined || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

/** [af1 A3-1] an old-home aside that still holds a kept tree (a failed move or an
 *  interrupted swap) is NEVER removed by the startup sweep: nothing is deleted that was
 *  not moved. lstat chains only, never an open of the tree's contents. */
async function asideHasKept(aside: string, fs: FsAssets): Promise<boolean> {
  const st = await fs.lstat(aside).catch(() => undefined);
  if (st === undefined || st.isSymbolicLink() || !st.isDirectory()) return false;
  return (await realDirChain(aside, ".pi/agent/sessions", fs)) || (await realDirChain(aside, ".claude", fs));
}

/** [af1 P2-2] the exact aside name of THIS session (the sweep and Delete must never match
 *  another session's aside by a bare prefix: session `a` vs `a-b`). */
const oldAsideRe = (name: string): RegExp => new RegExp(`^\\.old-${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+-[0-9a-z]+$`);

/**
 * Creates (0700) once at `new`, REFRESHED at every start. [T8-fix C1] the WHOLE new
 * home is built in a sibling temp dir (same fs, host-created: no foreign components), and
 * only the TOP-LEVEL home dir is swapped (old aside -> new into place -> kept trees moved
 * out of the aside by rename -> removal of the aside unless a kept move failed). A planted
 * symlink at ANY depth of the old home dies with the old tree; nothing outside the sandbox
 * is ever read through, deleted or overwritten. A kept-move failure leaves the old home
 * aside, audited and never removed, and still starts.
 */
export async function ensureAgentHome(i: AssetsIn, fs: FsAssets): Promise<{ ok: true; home: string; envFile: string; token: boolean } | { ok: false }> {
  const home = agentHomeDir(i.dataDir, i.name);
  const envFile = envFileFor(i.dataDir, i.name);
  const agentsDir = join(i.dataDir, "container-agents");
  const envDir = join(i.dataDir, "container-env");
  // [T8-fix m4] BOTH parent dirs get the ideas-dir rules (0700, uid, no symlink in the
  // chain): container-env holds the TOKEN, container-agents holds every agent home
  if (ensureIdeasDir(agentsDir) !== "ok") return { ok: false };
  if (ensureIdeasDir(envDir) !== "ok") return { ok: false };
  // every secret is READ and validated BEFORE anything is created: a refusal leaves nothing
  const auth = await deriveAuth(i.creds.piAgentFrom, fs);
  if (!auth.ok) return { ok: false };
  const token = await readToken(i.creds.claudeTokenFile, fs);
  if (i.signing !== undefined && !validSigning(i.signing)) return { ok: false }; // [T8-fix m3]
  if (i.sshHosts !== undefined && !validSshHosts(i.sshHosts)) return { ok: false }; // [T8-fix nit]
  // [lc40] T4] the persona scan runs BEFORE anything is created: a team home with ZERO
  // valid personas refuses and leaves nothing (decision 6)
  const personas = i.team === true ? await collectPersonas(join(i.creds.piAgentFrom, "agents"), fs) : [];
  if (i.team === true && personas.length === 0) return { ok: false };
  // fixed per-name temp, UNIQUE asides (the lifecycle serialises per-name ops; the
  // container is not running): [T8-fix2 m2] a stuck aside (a subuid entry rm cannot
  // remove, A3.3) must never block the next swap, so each aside gets a fresh name and
  // the sweep of old ones is best-effort
  const tmp = join(agentsDir, `.new-${i.name}`);
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  const oldRe = oldAsideRe(i.name);
  for (const e of await fs.readdir(agentsDir).catch(() => [] as DirentLike[])) {
    if (!oldRe.test(e.name)) continue;
    const old = join(agentsDir, e.name);
    if (await asideHasKept(old, fs)) {
      i.cleanup?.audit?.("container_home_move_failed", { name: i.name }); // [af1 P2-1] never skip a kept old home silently
      continue; // [af1 A3-1] keep an old home whose kept trees were not moved
    }
    await fs.rm(old, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
  let aside: string | undefined;
  try {
    await fs.mkdir(tmp, { recursive: true, mode: 0o700 });

    // --- the managed content, built entirely in the new tree ---
    // [T8-compat] bin/ and extensions/ live UNDER .pi/agent (the image's PATH is
    // /home/agent/.pi/agent/bin: the home-root copies were never on PATH)
    for (const ext of i.extensions) {
      await copyTree(join(i.creds.piAgentFrom, "extensions", ext), join(tmp, ".pi", "agent", "extensions", ext), fs, 0o755);
    }
    for (const b of ["pi", "fd", "rg"]) {
      await copyTree(join(i.creds.piAgentFrom, "bin", b), join(tmp, ".pi", "agent", "bin", b), fs, 0o755).catch(() => {
        if (b === "pi") throw new Error("pi"); // the launcher is required; fd/rg gaps surface at use
      });
    }
    await fs.mkdir(join(tmp, ".pi", "agent"), { recursive: true, mode: 0o700 });
    await fs.writeFile(join(tmp, ".pi", "agent", "auth.json"), auth.json, { mode: 0o600 });
    // the fresh in-container config (A3): the bridge package, the claude ELF - never the owner's files
    // a PLAIN absolute path: pi 1.8/1.9 silently ignores a `file:` source (no claude-bridge models; measured, docs/spike-container-teams.md)
    // [lc40] T4] the packages by profile: solo [bridge, ollama], team adds intercom LAST (decision 5)
    // [lc41] pi >= 1.9.1 plays a first-run 'Pi to Radius' 3D intro and then pops a
    // 'Select authentication method for Radius' MODAL that swallows the first keystrokes;
    // it is guarded by radiusIntroShown (the owner's host settings carry the flag, but
    // this settings.json is REBUILT on every container start) - so every solo AND team
    // home marks the intro as shown.
    await fs.writeFile(join(tmp, ".pi", "agent", "settings.json"), JSON.stringify({ packages: packagesFor(i.team === true), radiusIntroShown: true }, null, 2), { mode: 0o600 });
    await fs.writeFile(join(tmp, ".pi", "agent", "claude-bridge.json"), JSON.stringify({ provider: { pathToClaudeCodeExecutable: CLAUDE_MOUNT } }, null, 2), { mode: 0o600 });
    if (i.signing !== undefined) {
      const s = i.signing;
      await fs.writeFile(join(tmp, ".gitconfig"), [
        "[user]",
        `  name = ${s.userName}`,
        `  email = ${s.userEmail}`,
        `  signingKey = ${s.pubKey}`,
        "[gpg]",
        "  format = ssh",
        "[commit]",
        "  gpgsign = true",
        "",
      ].join("\n"), { mode: 0o600 });
      await fs.mkdir(join(tmp, ".ssh"), { mode: 0o700 });
      const hosts = i.sshHosts ?? [{ host: "ssh.github.com", port: 443 }];
      const sshConfig = hosts.flatMap((h) => [
        `Host ${h.host}`,
        `  Port ${h.port}`,
        "  IdentityAgent " + SSH_AGENT_SOCK,
        "  ProxyCommand socat - PROXY:127.0.0.1:%h:%p,proxyport=3128",
        "",
      ]).join("\n");
      await fs.writeFile(join(tmp, ".ssh", "config"), sshConfig, { mode: 0o600 });
      if (s.knownHosts !== undefined) {
        const kh = await fs.readFile(s.knownHosts).catch(() => undefined);
        if (kh !== undefined) await fs.writeFile(join(tmp, ".ssh", "known_hosts"), kh, { mode: 0o600 });
      }
    }

    // the launcher farm: the copied launcher resolves its install through $0's own
    // location, so the ro install tree and node are reached through FIXED in-container
    // symlinks (shortcut: the plan's "symlink to the mounted launcher" cannot work for
    // THIS launcher - its $0 resolution would follow the link into another tree).
    // [T8-compat] .local/share/pi-node is a REAL dir holding the symlink current ->
    // /opt/hw/pi-node: the default nodeDir's own `current` is an absolute HOST symlink
    // (it would dangle), so the MOUNT source is realpath(<nodeDir>/current) and the
    // launcher's ${XDG_DATA_HOME:-$HOME/.local/share}/pi-node/current/bin resolves
    // through this one link (verified in the real image: node 22.23.5, pi 1.8.0).
    await fs.mkdir(join(tmp, ".local", "share", "pi-node"), { recursive: true, mode: 0o700 });
    await fs.symlink(PI_INSTALL_MOUNT, join(tmp, ".pi", "agent", "install"));
    await fs.symlink(PI_NODE_MOUNT, join(tmp, ".local", "share", "pi-node", "current"));
    // [lc40] T4] the TEAM bits: the persona copy into .pi/agent/agents/ (regular files only,
    // rebuilt from the source on every refresh) and the herdr-team symlink into row 13's mount
    if (i.team === true) {
      await fs.mkdir(join(tmp, ".pi", "agent", "agents"), { recursive: true, mode: 0o700 });
      for (const p of personas) {
        // [secrev m1] the CONTENT was read fd-based at validation time: no path re-open
        await fs.writeFile(join(tmp, ".pi", "agent", "agents", p.name), p.text, { mode: p.mode & 0o777 });
      }
      await fs.symlink(`${TEAM_MOUNT}/herdr-team-full.sh`, join(tmp, ".pi", "agent", "bin", "herdr-team"));
    }

    // --- the kept content: only the real-directory check runs now; the swap MOVES the trees ---
    const hst = await fs.lstat(home).catch(() => undefined);
    const oldIsReal = hst !== undefined && !hst.isSymbolicLink() && hst.isDirectory();
    const moveKept: string[] = [];
    if (oldIsReal) {
      for (const rel of [".pi/agent/sessions", ".claude"]) {
        if (await realDirChain(home, rel, fs)) moveKept.push(rel);
      }
    }

    // --- the env file: 0600, the token line or EMPTY - never a partial secret ---
    const est = await fs.lstat(envFile).catch(() => undefined);
    if (est !== undefined) await fs.rm(envFile, { force: true });
    await fs.writeFile(envFile, token !== undefined ? `CLAUDE_CODE_OAUTH_TOKEN=${token}\n` : "", { mode: 0o600 });
    await fs.chmod(envFile, 0o600); // a pre-existing file's mode never survives

    // --- the TOP-LEVEL swap: old aside, new into place, kept trees MOVED, old removed no-follow ---
    if (hst === undefined) {
      await fs.rename(tmp, home);
    } else if (!oldIsReal) {
      // a planted symlink/file AS the home: unlink it (the decoy stays), the new home in
      await fs.rm(home, { force: true });
      await fs.rename(tmp, home);
    } else {
      aside = join(agentsDir, `.old-${i.name}-${process.pid}-${Date.now().toString(36)}`);
      await fs.rename(home, aside);
      await fs.rename(tmp, home);
      // [af1 A3-1] MOVE the kept trees (rename, same fs): the host never opens their contents.
      // If any move fails, the old home stays aside, untouched and never removed, and the start still succeeds.
      let moveFailed = false;
      for (const rel of moveKept) {
        try {
          await fs.rename(join(aside, rel), join(home, rel));
        } catch {
          moveFailed = true;
          i.cleanup?.audit?.("container_home_move_failed", { name: i.name });
        }
      }
      if (!moveFailed) {
        // [T8-fix2 m2] the aside removal is BEST-EFFORT AFTER a successful swap and the kept moves: the new
        // home is in place, a subuid leftover (A3.3) must never brick the session with
        // ENOTEMPTY on every later start. Audited + the unshare fallback; ok either way.
        try {
          await fs.rm(aside, { recursive: true, force: true, maxRetries: 5 }); // node rm never follows a symlink
        } catch {
          i.cleanup?.audit?.("container_cleanup_failed", { name: i.name });
          if (i.cleanup?.podmanUnshare !== undefined) {
            try { await i.cleanup.podmanUnshare(["rm", "-rf", aside]); } catch { /* audited already */ }
          }
        }
      }
    }
    // .claude exists in every home: moved from the old one when it was real, else fresh (A3)
    await fs.mkdir(join(home, ".claude"), { mode: 0o700 }).catch(() => { /* moved already */ });
    return { ok: true, home, envFile, token: token !== undefined };
  } catch {
    // [af1 P2-1] a failed swap after home -> aside must not leave an empty home on the
    // next start: put the old home back when the new one never reached `home`.
    if (aside !== undefined) {
      const now = await fs.lstat(home).catch(() => undefined);
      if (now === undefined) {
        await fs.rename(aside, home).catch(() => {
          i.cleanup?.audit?.("container_home_move_failed", { name: i.name });
        });
      }
    }
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    return { ok: false };
  }
}

/** [T8-fix m5] Removes the agent home and the env file; never follows a planted symlink
 *  (node rm unlinks a top-level link instead of descending). Returns a STATUS, never a
 *  silent swallow: on failure the caller audits `container_cleanup_failed {name}` and
 *  the documented fallback is `podman unshare rm -rf <home>` (a foreign-owned subuid
 *  entry from the nested-mountpoint trap), invoked through the injected argv-array
 *  runner with the path re-validated under <dataDir>/container-agents/. */
export async function removeAgentHome(
  dataDir: string,
  name: string,
  fs: FsAssets,
  o?: { audit?: (event: string, fields: Record<string, string | number>) => void; podmanUnshare?: (argv: string[]) => Promise<void> },
): Promise<"ok" | "failed"> {
  if (!isSessionName(name)) return "failed"; // [T8-fix2 m1] never derive a path from an unvalidated name: join normalises '..'
  const home = agentHomeDir(dataDir, name);
  const envFile = envFileFor(dataDir, name);
  const agentsDir = join(dataDir, "container-agents");
  let failed = false;
  const rmPath = async (target: string): Promise<void> => {
    try {
      await fs.rm(target, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      failed = true;
      o?.audit?.("container_cleanup_failed", { name });
      // [T8-fix2 m1] the fallback guards are REAL checks, not the name-joined tautology:
      // the target's parent must BE <dataDir>/container-agents by realpath, and the
      // target itself a real directory (a symlinked path never reaches the unshare argv)
      if (o?.podmanUnshare !== undefined) {
        const parent = await fs.realpath(dirname(target)).catch(() => undefined);
        const expect = await fs.realpath(agentsDir).catch(() => undefined);
        const hst = await fs.lstat(target).catch(() => undefined);
        if (parent !== undefined && parent === expect && hst !== undefined && !hst.isSymbolicLink() && hst.isDirectory()) {
          try { await o.podmanUnshare(["rm", "-rf", target]); } catch { /* already failed */ }
        }
      }
    }
  };
  await rmPath(home);
  // [af1 P2-2] Delete also removes THIS session's kept-old-home asides (exactly
  // .old-<name>-<pid>-<base36>; never another session's by a bare prefix), no-follow
  // through fs.rm and the same status/audit/unshare fallback as the home itself.
  const ast = await fs.lstat(agentsDir).catch(() => undefined);
  if (ast !== undefined) {
    let entries: DirentLike[];
    try {
      entries = await fs.readdir(agentsDir);
    } catch {
      failed = true;
      o?.audit?.("container_cleanup_failed", { name });
      entries = [];
    }
    const own = oldAsideRe(name);
    for (const e of entries) {
      if (own.test(e.name)) await rmPath(join(agentsDir, e.name));
    }
  }
  try {
    await fs.rm(envFile, { force: true });
  } catch {
    failed = true; // a leftover env file keeps the TOKEN on disk: never silent
    o?.audit?.("container_cleanup_failed", { name });
  }
  return failed ? "failed" : "ok";
}
