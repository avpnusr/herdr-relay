// [lc41] T2: the preflight (spec section 8) - every block BEFORE any write. Refuses:
// root/sudo, non-Linux, a HOME that is not a directory of ours (resolved through
// symlinks, checked once), "/", group/world-writable, the installers' path charset,
// a foreign XDG_RUNTIME_DIR, an offline user manager (the text explains linger /
// machinectl shell), HOME or HERDR_WEBUI_CONFIG inside containers.roots or the data
// dir, and config/data dirs that fail the ensureIdeasDir rules (checked, never
// written). Warns when there is no cgroup v2.
import { join } from "node:path";
import { validateContainers } from "../containersconfig.ts";
import { configDirOf } from "./checks.ts";
import type { Check, Ctx } from "./types.ts";

export type PreflightCtx = Pick<Ctx, "env" | "fs" | "home" | "uid" | "repo" | "runner" | "bins">;

const PATH_RE = /^[A-Za-z0-9._/+-]+$/; // the installers' charset (a leading / is part of it)
const inside = (dir: string, base: string): boolean => dir === base || dir.startsWith(`${base}/`);

export async function runPreflight(ctx: PreflightCtx, o: { platform: string; euid: number }): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (id: string, ok: boolean, level: "block" | "warn", text: string): void => { checks.push({ id, ok, level, text }); };
  const home = ctx.home;

  // 1. root / sudo / platform: the cheap and absolute refusals
  add("root", o.euid !== 0, "block", "this wizard never runs as root: it installs a per-user service into your own home");
  add("sudo", !(ctx.env.SUDO_USER !== undefined || ctx.env.SUDO_UID !== undefined), "block", "re-run without sudo: the install is per-user and sudo would write root-owned files into your home");
  add("platform", o.platform === "linux", "block", "this wizard supports Linux with a systemd user manager only");

  // 2. the resolved HOME: one check for a dir of ours, not "/", not group/world-writable
  let realHome: string | undefined;
  try {
    realHome = await ctx.fs.realpath(home);
  } catch {
    realHome = undefined;
  }
  let homeOk = realHome !== undefined;
  let homeWhy = "HOME does not resolve to a directory";
  if (realHome !== undefined) {
    const st = await ctx.fs.lstat(realHome).catch(() => undefined);
    if (st === undefined || !st.isDirectory()) { homeOk = false; homeWhy = "HOME does not resolve to a directory"; }
    else if (st.uid !== o.euid) { homeOk = false; homeWhy = "HOME is owned by another user"; }
    else if (realHome === "/") { homeOk = false; homeWhy = "HOME may not be the file system root"; }
    else if ((st.mode & 0o022) !== 0) { homeOk = false; homeWhy = "HOME is group- or world-writable; fix its permissions first"; }
  }
  add("home-dir", homeOk, "block", homeOk ? "HOME is a directory owned by this user" : `${homeWhy} (fix HOME, then re-run)`);

  // 3. the installers' path charset (HOME resolved, the repo, the node binary)
  const pathsOk = [realHome ?? home, ctx.repo, ctx.bins.node ?? ""].every((p) => p === "" || (p.startsWith("/") && PATH_RE.test(p.slice(1)) && !p.includes("//")));
  add("home-path", pathsOk, "block", pathsOk ? "the paths use the installers' character set" : "a path contains a character the installers reject (spaces, quotes, control characters): move the checkout or HOME");

  // 4. XDG_RUNTIME_DIR: the user manager's socket dir
  const xdgOk = ctx.env.XDG_RUNTIME_DIR === `/run/user/${ctx.uid}`;
  add("xdg", xdgOk, "block", xdgOk ? "XDG_RUNTIME_DIR matches this user" : "XDG_RUNTIME_DIR is not /run/user/<uid>: log in over ssh (not su) or use `machinectl shell` so the user manager is reachable");

  // 5. config/data dirs: the ensureIdeasDir rules, checked without writing
  // [secrev m3] the config dir has ONE source: HERDR_WEBUI_CONFIG's dirname (absolute
  // required), else ~/.config/herdr-webui - the SAME dir the cli writes into
  const configDirMaybe = configDirOf(ctx.env, realHome ?? home);
  if (configDirMaybe === undefined) {
    add("config-dir", false, "block", "HERDR_WEBUI_CONFIG must be an absolute path (the config dir is its directory)");
    return checks;
  }
  const configDir = configDirMaybe;
  const dataDir = join(realHome ?? home, ".local", "share", "herdr-webui");
  const ideasCheck = async (dir: string, id: string): Promise<void> => {
    // every EXISTING component must be a real dir; the leaf (if it exists) must be ours
    // and tight (mode & 0o077 === 0), no symlink in the chain - else creation would fail
    const parts = dir.slice(1).split("/");
    let p = `/${parts[0]}`;
    for (let i = 1; i < parts.length; i++) {
      const st = await ctx.fs.lstat(p).catch(() => undefined);
      if (st === undefined) break; // missing from here on: creatable
      if (!st.isDirectory() || st.isSymbolicLink()) { add(id, false, "block", `${id === "config-dir" ? "the config" : "the data"} directory path has a component that is not a directory (or a symlink)`); return; }
      p = `${p}/${parts[i]}`;
    }
    const st = await ctx.fs.lstat(dir).catch(() => undefined);
    if (st === undefined) { add(id, true, "block", "creatable"); return; }
    const ok = st.isDirectory() && !st.isSymbolicLink() && st.uid === ctx.uid && (st.mode & 0o077) === 0 && await ctx.fs.realpath(dir).catch(() => "") === dir;
    add(id, ok, "block", ok ? "the directory exists with the right mode" : `${id === "config-dir" ? "the config" : "the data"} directory exists but is not a 0700 directory owned by this user (fix or remove it, then re-run)`);
  };
  await ideasCheck(configDir, "config-dir");
  await ideasCheck(dataDir, "data-dir");

  // 6. HOME / HERDR_WEBUI_CONFIG inside containers.roots or the data dir
  const configPath = ctx.env.HERDR_WEBUI_CONFIG !== undefined ? ctx.env.HERDR_WEBUI_CONFIG : join(configDir, "config.json");
  let roots: string[] = [];
  try {
    const raw = await ctx.fs.readFile(configPath);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    try {
      // the validated shape first
      const cfg = validateContainers(parsed.containers, realHome ?? home);
      roots = cfg?.roots ?? [];
    } catch {
      // a hand-edited config may fail validation yet still NAME roots (a root containing
      // HOME is exactly what this check exists for): read the raw shape leniently
      const c = parsed.containers as { roots?: unknown } | undefined;
      if (c !== undefined && Array.isArray(c.roots)) roots = c.roots.filter((x): x is string => typeof x === "string");
    }
  } catch { /* no config or no containers block: nothing to refuse */ }
  const refusedDirs = [...roots, dataDir];
  const inRefused = (p: string): boolean => refusedDirs.some((r) => inside(p, r));
  const rootsOk = !(inRefused(realHome ?? home) || inRefused(configPath));
  add("roots", rootsOk, "block", rootsOk ? "neither HOME nor the config path lies inside a container root or the data dir" : "HOME or HERDR_WEBUI_CONFIG lies inside a container root or the app data dir: the container would control its own config");

  // 7. the user manager
  let systemdOk = false;
  let systemdText = "the systemd user manager is running";
  try {
    const r = await ctx.runner.probe({ argv: [ctx.bins.systemctl ?? "/usr/bin/systemctl", "--user", "is-system-running"], timeoutMs: 10_000 });
    const state = r.stdout.trim();
    if (state === "offline") {
      systemdText = "the systemd user manager is offline: run `loginctl enable-linger $USER` and log in again, or use `machinectl shell $USER@` so the user manager runs";
    } else if (r.code !== 0 && state === "") {
      systemdText = "the systemd user manager could not be probed: is `systemctl --user` working? (linger: `loginctl enable-linger $USER`, then re-login)";
    } else {
      systemdOk = true;
    }
  } catch {
    systemdText = "the systemd user manager could not be probed: is `systemctl --user` working? (linger: `loginctl enable-linger $USER`, then re-login)";
  }
  add("systemd", systemdOk, "block", systemdText);

  // 8. cgroup v2: a warning only (the app still serves; the lifecycle refuses)
  let cgroupOk = false;
  try {
    const controllers = await ctx.fs.readFile("/sys/fs/cgroup/cgroup.controllers");
    cgroupOk = ["cpu", "memory", "pids"].every((c) => controllers.split(/\s+/).includes(c));
  } catch { /* no cgroup v2 */ }
  add("cgroup", cgroupOk, "warn", cgroupOk ? "cgroup v2 with the needed controllers" : "cgroup v2 (or its cpu/memory/pids delegation) is missing: the web UI works, but starting and stopping sessions needs it");

  return checks;
}
