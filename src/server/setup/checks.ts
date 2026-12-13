// [lc41] T4: the probes the features build on. herdr resolves on the EFFECTIVE
// sessionPath - the config's `sessionPath`, else defaultSessionPath(home) - never the
// app PATH; its version answer is the FIRST TOKEN after `herdr ` (the T0 shape:
// `herdr 0.9.5`); anything but 0.9.5 is a blocking check named herdr-version (the
// core feature turns it into the question core.herdrVersionOk, default no; under
// --yes the default answer refuses the run - decision 10). probePort asks about the
// port only when the caller (core) decided it is relevant.
import { connect } from "node:net";
import { isAbsolute, join } from "node:path";
import { validateContainers } from "../containersconfig.ts";
import type { Check, Ctx } from "./types.ts";

export type CheckCtx = Pick<Ctx, "env" | "fs" | "home" | "repo" | "runner" | "bins" | "configDir" | "uid">;

const HERDR_VERSION = "0.9.5";
const NODE_MIN = [22, 18] as const;

/** The effective sessionPath: the config's `sessionPath`, else the default derived
 *  from the CTX env (defaultSessionPath reads process.env, which is not the testable
 *  seam - its shape is mirrored here: the absolute entries + the linuxbrew bin, the
 *  2048-char cap trimming from the end). */
export async function effectiveSessionPath(ctx: CheckCtx): Promise<string> {
  try {
    const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.sessionPath === "string" && parsed.sessionPath !== "") return parsed.sessionPath;
  } catch { /* no config or no key: the default */ }
  const parts = (ctx.env.PATH ?? "").split(":").filter((d) => d !== "" && isAbsolute(d));
  const brew = join(ctx.home, ".linuxbrew", "bin");
  if (await ctx.fs.lstat(brew).then((st) => st.isDirectory(), () => false) && !parts.includes(brew)) parts.push(brew);
  let out = parts.join(":");
  while (out.length > 2048 && parts.length > 1) {
    parts.pop(); // least important: the end of the list
    out = parts.join(":");
  }
  return out;
}

/** Finds a tool on the effective sessionPath: a regular executable file whose DIRECTORY
 *  passes the resolver's trust rule on BOTH forms and lies under no refused dir
 *  ([secrev N2]: an untrusted PATH entry is ignored, never reported). The refused list
 *  comes from the caller's `refuse` (the refusedDirs builder) - absent = no extra list. */
export async function probeTool(ctx: CheckCtx, name: string, refuse: readonly string[] = []): Promise<{ found: boolean; path: string }> {
  const sp = await effectiveSessionPath(ctx);
  for (const dir of sp.split(":").filter((d) => d !== "")) {
    const p = join(dir, name);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined || !st.isFile() || (st.mode & 0o111) === 0) continue;
    if (!(await dirTrustedFile(p, ctx, refuse))) continue;
    return { found: true, path: p };
  }
  return { found: false, path: "" };
}

/** [secrev N2] The ONE file-trust rule: a regular executable file whose dir passes the
 *  resolver's dir trust on BOTH the entry form and the real chain, under no refused dir. */
async function dirTrustedFile(p: string, ctx: CheckCtx, refuse: readonly string[]): Promise<boolean> {
  const { dirTrusted } = await import("./resolve.ts");
  const dir = join(p, "..");
  if (!(await dirTrusted(dir, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse }))) return false;
  const st = await ctx.fs.lstat(p).catch(() => undefined);
  return st !== undefined && st.isFile() && (st.mode & 0o111) !== 0;
}

export async function probeHerdr(ctx: CheckCtx, refuse: readonly string[] = []): Promise<{ path: string; version: string | undefined; check: Check }> {
  // [secrev N2] ONE rule: the herdrBin path ITSELF is checked - the answers' herdrBin,
  // else the trusted one found on the effective sessionPath, else the app default
  // (~/.local/bin/herdr). The version probe runs THAT exact path, so the check and the
  // configured binary can never differ.
  const configured = typeof (ctx as { answers?: Record<string, unknown> }).answers?.herdrBin === "string" && (ctx as { answers?: Record<string, unknown> }).answers!.herdrBin !== ""
    ? String((ctx as { answers?: Record<string, unknown> }).answers!.herdrBin)
    : undefined;
  const found = await probeTool(ctx, "herdr", refuse);
  const path = configured ?? found.path ?? "";
  if (path === "") {
    return { path: "", version: undefined, check: { id: "herdr-found", ok: false, level: "block", text: "herdr was not found on the session path: install herdr 0.9.5 first (https://herdr.dev - the documented source, team-setup/README.md), then re-run" } };
  }
  // the file trust rule on the configured path
  const st = await ctx.fs.lstat(path).catch(() => undefined);
  if (st === undefined || !st.isFile() || (st.mode & 0o111) === 0 || !(await dirTrustedFile(path, ctx, refuse))) {
    return { path, version: undefined, check: { id: "herdr-trust", ok: false, level: "block", text: `the herdr binary ${path} is not a trusted executable (a regular file in a directory this wizard would resolve from): install herdr with the package manager or fix the path` } };
  }
  const r = await ctx.runner.probe({ argv: [path, "--version"], timeoutMs: 10_000 });
  const m = /^herdr (\S+)/.exec(r.stdout.trim());
  const version = m?.[1];
  if (r.code !== 0 || version === undefined) {
    return { path, version: undefined, check: { id: "herdr-version", ok: false, level: "block", text: `herdr --version did not answer \`herdr <version>\` (the wizard pins ${HERDR_VERSION})` } };
  }
  if (version !== HERDR_VERSION) {
    return { path, version, check: { id: "herdr-version", ok: false, level: "block", text: `herdr ${version} is installed, but this build is pinned to ${HERDR_VERSION} (protocol 22); continue only if you know they match` } };
  }
  return { path, version, check: { id: "herdr-version", ok: true, level: "block", text: `herdr ${HERDR_VERSION}` } };
}

/** Node >= 22.18 (the door already resolved node; the wizard probes it once more so the
 *  plan can render the exact binary). */
export async function probeNode(ctx: CheckCtx): Promise<Check> {
  const node = ctx.bins.node ?? process.execPath;
  const r = await ctx.runner.probe({ argv: [node, "--version"], timeoutMs: 10_000 });
  const m = /^v(\d+)\.(\d+)\./.exec(r.stdout.trim());
  if (r.code !== 0 || m === null) return { id: "node", ok: false, level: "block", text: "node --version did not answer - is the resolved node a working Node >= 22.18?" };
  const [maj, min] = [Number(m[1]), Number(m[2])];
  const ok = maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
  return { id: "node", ok, level: "block", text: ok ? `Node v${maj}.${min}` : `Node >= 22.18 is required (found v${maj}.${min}); upgrade node, then re-run deploy/setup.sh` };
}

/** The user manager: `systemctl --user is-system-running`; offline gets the linger text. */
export async function probeSystemd(ctx: CheckCtx): Promise<Check> {
  const systemctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  try {
    const r = await ctx.runner.probe({ argv: [systemctl, "--user", "is-system-running"], timeoutMs: 10_000 });
    const state = r.stdout.trim();
    if (state === "offline") {
      return { id: "systemd", ok: false, level: "block", text: "the systemd user manager is offline: run `loginctl enable-linger $USER` and log in again, or use `machinectl shell $USER@`" };
    }
    if (state === "") {
      return { id: "systemd", ok: false, level: "block", text: "systemctl --user could not be probed - is the user manager running? (linger: `loginctl enable-linger $USER`)" };
    }
    return { id: "systemd", ok: true, level: "block", text: `the user manager is ${state}` };
  } catch {
    return { id: "systemd", ok: false, level: "block", text: "systemctl --user could not be probed - is the user manager running? (linger: `loginctl enable-linger $USER`)" };
  }
}

/** Busy = something LISTENS on 127.0.0.1:port already (a plain connect attempt). */
export async function probePort(ctx: CheckCtx, port: number): Promise<boolean> {
  void ctx;
  return new Promise((res) => {
    const s = connect({ port, host: "127.0.0.1" });
    s.once("connect", () => { s.destroy(); res(true); });
    s.once("error", () => { s.destroy(); res(false); });
  });
}

/** [secrev m3] The ONE source of the config dir: HERDR_WEBUI_CONFIG's dirname when set
 *  (and then it MUST be absolute), else ~/.config/herdr-webui. undefined = a relative
 *  HERDR_WEBUI_CONFIG (refused by the caller). */
export function configDirOf(env: NodeJS.ProcessEnv, home: string): string | undefined {
  const cfg = env.HERDR_WEBUI_CONFIG;
  if (cfg === undefined) return join(home, ".config", "herdr-webui");
  if (!isAbsolute(cfg)) return undefined;
  return join(cfg, "..");
}

/** [secrev M4] The refused-directories builder used by EVERY resolveBinary call: the
 *  container roots from config.json (the validated shape, the raw JSON shape when
 *  validateContainers refuses - as the preflight does), the session-backends dirs, the
 *  data dir, the checkout's dist + node_modules, and the config dir. */
export async function refusedDirs(ctx: Pick<CheckCtx, "env" | "fs" | "home" | "repo" | "configDir" | "uid"> & { dataDir: string }): Promise<readonly string[]> {
  const out: string[] = [ctx.dataDir, join(ctx.repo, "dist"), join(ctx.repo, "node_modules"), ctx.configDir];
  const configPath = join(ctx.configDir, "config.json");
  try {
    const raw = await ctx.fs.readFile(configPath);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    let roots: readonly string[] = [];
    try {
      const cfg = validateContainers(parsed.containers, ctx.home);
      roots = cfg?.roots ?? [];
    } catch {
      const c = parsed.containers as { roots?: unknown } | undefined;
      if (c !== undefined && Array.isArray(c.roots)) roots = c.roots.filter((x): x is string => typeof x === "string");
    }
    out.push(...roots);
  } catch { /* no config or no containers block */ }
  // the session-backends dirs: every entry's dir from the mode file in the DATA dir
  // (sessionmodes.modesPath: <dataDir>/session-backends.json - the door worker caught it
  // reading the config dir: the container session dirs were never refused). The read is
  // fd-based (fdRead); absent = none, unparsable = FAIL CLOSED (a corrupt mode file must
  // never widen what a binary may resolve from), every dir must match the mount charset.
  const rd = await ctx.fs.fdRead(join(ctx.dataDir, "session-backends.json"), { uid: process.getuid?.() ?? 0, max: 1024 * 1024 }).catch(() => undefined);
  if (rd !== undefined && rd.ok) {
    try {
      const parsed = JSON.parse(rd.text) as { sessions?: Record<string, { dir?: unknown }> };
      for (const e of Object.values(parsed.sessions ?? {})) {
        if (typeof (e as { dir?: unknown }).dir === "string") {
          const dir = (e as { dir: string }).dir;
          out.push(dir); // the charset check happens below; a bad shape still refuses resolution
        }
      }
    } catch {
      out.push("/"); // unparsable: refuse EVERYTHING under / (fail closed) - the preflight's own
      // mode refusal reports the corruption; the resolver must never be looser than that
    }
  }
  return out.filter((d) => d !== "");
}

/** [wizard bug 6] The refused list for KEY-FILE TARGETS (the ollama key): only the
 *  CONTAINER-WRITABLE trees - containers.roots + the session-backends dirs. NOT the
 *  config dir (the documented default target) and NOT the data dir; a binary-resolution
 *  rule must never decide where a secret FILE may live. */
export async function keyFileRefusedDirs(ctx: Pick<CheckCtx, "env" | "fs" | "home" | "repo" | "configDir" | "uid"> & { dataDir: string }): Promise<readonly string[]> {
  const out: string[] = [];
  const configPath = join(ctx.configDir, "config.json");
  try {
    const parsed = JSON.parse(await ctx.fs.readFile(configPath)) as Record<string, unknown>;
    let roots: readonly string[] = [];
    try {
      const cfg = validateContainers(parsed.containers, ctx.home);
      roots = cfg?.roots ?? [];
    } catch {
      const c = parsed.containers as { roots?: unknown } | undefined;
      if (c !== undefined && Array.isArray(c.roots)) roots = c.roots.filter((x): x is string => typeof x === "string");
    }
    out.push(...roots);
  } catch { /* no config or no containers block */ }
  const rd = await ctx.fs.fdRead(join(ctx.dataDir, "session-backends.json"), { uid: process.getuid?.() ?? 0, max: 1024 * 1024 }).catch(() => undefined);
  if (rd !== undefined && rd.ok) {
    try {
      const parsed = JSON.parse(rd.text) as { sessions?: Record<string, { dir?: unknown }> };
      for (const e of Object.values(parsed.sessions ?? {})) {
        if (typeof (e as { dir?: unknown }).dir === "string") out.push((e as { dir: string }).dir);
      }
    } catch {
      out.push("/"); // fail closed, same rule as refusedDirs
    }
  }
  return out.filter((d) => d !== "");
}

