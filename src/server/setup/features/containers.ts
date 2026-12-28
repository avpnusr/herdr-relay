// [lc41] T6: the containers feature. Prerequisites via the app's OWN probes
// (containerpreflight's extracted helpers + ociRuntimeOk from containerteamcap when
// `team` is selected + the persona dir rule) + getenforce (absent here = no SELinux;
// Enforcing = blocking, skip + explain, untested). Consents: the feature itself
// (`containers`) and `signing-key` (declining cancels the feature - the app mounts the
// signing dir unconditionally). Plan: build.sh (facts: the image id, the package list),
// the image-rev label probe, bridge.sh ONLY when the three pi package dirs exist
// (NEVER --unlocked; optional; a failure = warning), install-keys.sh after the consent
// (fact: the public key line), ONE config patch. claudeCli stays UNRESOLVED (the symlink
// path) after an ELF-magic check on its realpath. Roots: the refusal table. Verify: the
// app's preflight() with the real seams, the first failing why in plain words.
import { join } from "node:path";
import { TIMEOUTS } from "../runner.ts";
import { cgroupControllersOk, podmanRootless, resolveOnPath, type PreflightDeps } from "../../containerpreflight.ts";
import { TEAM_IMAGE_REV } from "../../containerteamcap.ts";
import { ociRuntimeOk } from "../../containerteamcap.ts";
import { validateAllowEntry } from "../../containersconfig.ts";
import type { Check, ConfigPatch, Ctx, Detected, Feature, Fingerprint, Question, Step, SetupFs } from "../types.ts";

export const CONTAINERS_RISK = "container sessions run whole projects in a container: the project's files and its git operations happen inside a sandbox on this machine";
export const SIGNING_KEY_RISK = "one dedicated ssh signing key is created and every container session can use it: register only read-only deploy keys with your Git host, never a key that can push";


/** [secrev m3] the port already answered in the same --answers run: the gitHost
 *  question validates the EXACT entry the plan writes. */
const answerPort = (ctx: Ctx): number | undefined => {
  const v = (ctx.answers as Record<string, unknown>)["containers.gitHostPort"];
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  if (typeof v === "string" && /^\d{1,5}$/.test(v)) return Number(v);
  return undefined;
};

const INSIDE = (dir: string, base: string): boolean => dir === base || dir.startsWith(`${base}/`);

/** [live check B7] the image tag: answers `containers.image`, else the config's
 *  containers.image, else the default. NEVER hard-coded: on a live host the wizard must
 *  not rebuild the LIVE tag in place unless the user asked for exactly it. */
const DEFAULT_IMAGE = "localhost/herdr-webui-agent";
const IMAGE_RE = /^[a-z0-9./:_@-]{1,128}$/; // the same rule as containersconfig
const imageTagOf = async (a: Record<string, unknown>, ctx: Ctx, o: { configFallback?: boolean; wizard?: boolean } = {}): Promise<string> => {
  const ans = a["containers.image"];
  if (typeof ans === "string" && ans !== "") {
    if (!IMAGE_RE.test(ans)) throw new Error("containers.image must match ^[a-z0-9./:_@-]{1,128}$");
    return ans;
  }
  if (o.wizard === true && ans === "") return DEFAULT_IMAGE; // [b4-r 5c] an emptied wizard field means the default
  if (o.configFallback !== false) {
    try {
      const cfg = JSON.parse(await ctx.fs.readFile(join(ctx.configDir, "config.json"))) as { containers?: { image?: unknown } };
      const img = cfg.containers?.image;
      if (typeof img === "string" && img !== "" && IMAGE_RE.test(img)) return img;
    } catch { /* no config yet */ }
  }
  return DEFAULT_IMAGE;
};

/** The root refusal table: a root may not equal/contain/lie inside the checkout, $HOME,
 *  teamSetupDir, ~/.pi, ~/.local, ~/.config, ~/.cache, any dot-directory, or any
 *  resolved PATH dir. Returns the reason, or undefined when the root is fine. */
export function rootWhy(root: string, ctx: Pick<Ctx, "home" | "repo" | "env" | "bins">): string | undefined {
  if (!root.startsWith("/")) return "the root must be an absolute path";
  // [m4] normalised only: no '..', '.', '//' or a trailing slash
  if (root !== join(root) || root.includes("/./") || root.includes("/../") || root.includes("//") || root.endsWith("/") && root !== "/") return "the root must be a normalised absolute path (no .., no trailing slash)";
  // $HOME: EQUAL or CONTAINS only (a root INSIDE home is legitimate - ~/containers is
  // the default, exactly like containersconfig's own roots rule); everything else both ways
  if (root === ctx.home || INSIDE(ctx.home, root)) return "it equals or contains $HOME";
  const table: Array<[string, string]> = [
    [ctx.repo, "the checkout"],
    [`${ctx.home}/.pi`, "~/.pi"],
    [`${ctx.home}/.local`, "~/.local"],
    [`${ctx.home}/.config`, "~/.config"],
    [`${ctx.home}/.cache`, "~/.cache"],
    [`${ctx.home}/.local/share/herdr-team-setup`, "the team setup dir"],
  ];
  for (const [base, name] of table) {
    if (INSIDE(root, base) || INSIDE(base, root)) return `it equals, contains or lies inside ${name}`;
  }
  // any dot-directory component under $HOME (~/containers is fine; ~/.cache/x is not)
  if (root.startsWith(`${ctx.home}/`)) {
    for (const seg of root.slice(ctx.home.length + 1).split("/")) {
      if (seg.startsWith(".") && seg !== "." && seg !== "..") return `it lies inside the dot-directory ~/${seg}`;
    }
  }
  // any resolved PATH dir
  for (const b of Object.values(ctx.bins)) {
    if (b === "") continue;
    const dir = b.slice(0, b.lastIndexOf("/"));
    if (INSIDE(root, dir) || INSIDE(dir, root)) return `it overlaps the resolved binary directory ${dir}`;
  }
  return undefined;
}

/** The first 4 bytes of the REALPATH of the claude binary must be ELF magic (7f 45 4c
 *  46); an npm JS shim (23 21 2f 75 = "#!/u") is skipped with the reason. The CONFIG
 *  value stays the UNRESOLVED path (T0: claude is usually a symlink
 *  ~/.local/bin/claude -> versions/<v>; the app realpaths it at mount time). */
export async function claudeElfOk(fs: SetupFs, path: string): Promise<{ ok: boolean; real?: string; why?: string }> {
  // the path MAY BE A SYMLINK (T0: usually is) - lstat only proves it exists; the
  // ELF magic is checked on the REALPATH
  const st = await fs.lstat(path).catch(() => undefined);
  if (st === undefined) return { ok: false, why: "the claude binary was not found" };
  const real = await fs.realpath(path).catch(() => undefined);
  if (real === undefined) return { ok: false, why: "the claude binary could not be resolved" };
  const buf = await fs.readBytes(real, 4).catch(() => undefined);
  if (buf === undefined || buf.length < 4) return { ok: false, why: "the claude binary could not be read" };
  if (!(buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46)) {
    return { ok: false, real, why: "the claude on the PATH is an npm JavaScript shim, not the single ELF the container needs (install Claude Code with the standalone installer)" };
  }
  return { ok: true, real };
}

/** The plain-words table for the app's preflight() why tokens (the verify step). */
export const WHY_TEXT: Readonly<Record<string, string>> = Object.freeze({
  podman: "Podman did not answer on the server: is it installed and does `podman info` work for this user?",
  rootless: "Podman on the server is not running rootless: container sessions need a rootless Podman.",
  image: "The container image is missing: run the wizard's build step (or build it by hand) before starting sessions.",
  cgroup: "The server's user may not limit container resources (cgroup v2 cpu/memory/pids delegation is missing).",
  uidmap: "The server is missing newuidmap/newgidmap, which rootless containers need.",
  net: "The network proxy for container sessions is not ready: re-run the wizard's install step.",
});

/** The pi package dirs the bridge step needs (probed; absent = bridge skipped). */
const BRIDGE_PACKAGES = ["pi-claude-bridge", "pi-intercom", "pi-ollama-cloud"] as const;

export const feature: Feature = {
  id: "containers",
  title: "container sessions (and, with team, teams inside one container)",
  needs: [],
  defaultOn: () => false,
  risk: CONTAINERS_RISK,
  check: async (ctx: Ctx): Promise<Check[]> => {
    const out: Check[] = [];
    const cfgish = { podmanBin: ctx.bins.podman ?? "podman", image: await imageTagOf(ctx.answers as Record<string, unknown>, ctx) }; // [review 11] the resolved tag, never hard-coded
    const deps: PreflightDeps = {
      exec: async (bin: string, args: readonly string[]) => ctx.runner.probe({ argv: [bin, ...args], timeoutMs: 10_000 }) as never,
      readFile: async (p: string) => ctx.fs.readFile(p),
      exists: async (p: string) => ctx.fs.lstat(p).then((st) => st.isFile() && (st.mode & 0o111) !== 0).catch(() => false),
      readable: async (p: string) => ctx.fs.readFile(p).then(() => true, () => false),
      env: ctx.env,
    };
    // rootless
    const rootless = await podmanRootless(cfgish as never, deps);
    out.push({ id: "containers.rootless", ok: rootless, level: "block", text: rootless ? "Podman is running rootless" : "Podman on the server is not running rootless (or is missing): container sessions need a rootless Podman" });
    // the uidmap/pasta/slirp helpers, each named exactly
    for (const tool of ["newuidmap", "newgidmap", "pasta", "slirp4netns"]) {
      const found = (await resolveOnPath(tool, deps)) !== undefined;
      out.push({ id: `containers.${tool}`, ok: found, level: "block", text: found ? `${tool} found on the PATH` : `${tool} was not found on the PATH: rootless containers need it` });
    }
    // [review 11] the image-rev label vs the team minimum (spec 5.2): a lower rev is a
    // WARN (the build still works; team sessions in containers will refuse)
    try {
      const tag = await imageTagOf(ctx.answers as Record<string, unknown>, ctx);
      const rev = await ctx.runner.probe({ argv: [ctx.bins.podman ?? "podman", "image", "inspect", "--format", "{{index .Labels \"herdr-webui.image-rev\"}}", tag], timeoutMs: 30_000 });
      const n = rev.code === 0 ? Number(/^\s*(\d+)\s*$/.exec(rev.stdout)?.[1] ?? Number.NaN) : Number.NaN;
      if (Number.isSafeInteger(n) && n < TEAM_IMAGE_REV) out.push({ id: "containers.imageRev", ok: false, level: "warn", text: `the built image's herdr-webui.image-rev label (${n}) is below the team minimum (${TEAM_IMAGE_REV}): team sessions in containers will refuse - rebuild from a current checkout` });
      else if (Number.isSafeInteger(n)) out.push({ id: "containers.imageRev", ok: true, level: "warn", text: `the image-rev label (${n}) meets the team minimum (${TEAM_IMAGE_REV})` });
    } catch { /* no label yet: the build has not run */ }
    // the cgroup controllers - [review 3] read the USER MANAGER's file directly (the
    // wizard may sit in an SSH session scope with no user@ segment of its own)
    const cg = await cgroupControllersOk(deps, ctx.uid);
    out.push({ id: "containers.cgroup", ok: cg, level: "block", text: cg ? "cgroup v2 cpu/memory/pids are delegated" : "cgroup v2 (or its cpu/memory/pids delegation) is missing: containers cannot be resource-limited" });
    // SELinux: getenforce ABSENT here = no SELinux (not a failure); Enforcing = blocking
    const getenforce = await resolveOnPath("getenforce", deps);
    if (getenforce !== undefined) {
      const r = await ctx.runner.probe({ argv: [getenforce], timeoutMs: 10_000 });
      if (/Enforcing/i.test(r.stdout.trim())) {
        out.push({ id: "containers.selinux", ok: false, level: "block", text: "SELinux is Enforcing on the server: container sessions are untested in that mode - set SELinux to Permissive or skip this feature" });
      }
    }
    // with team selected: the OCI runtime minimum + the persona dir rule
    const selected = ((ctx.state as Record<string, unknown>).selected as string[] | undefined) ?? [];
    if (selected.includes("team")) {
      const info = await ctx.runner.probe({ argv: [cfgish.podmanBin, "info", "--format", "json"], timeoutMs: 10_000 }).catch(() => undefined);
      let ociOk = false;
      if (info !== undefined && info.code === 0) {
        try { ociOk = ociRuntimeOk(JSON.parse(info.stdout)); } catch { ociOk = false; }
      }
      out.push({ id: "containers.oci", ok: ociOk, level: "block", text: ociOk ? "the OCI runtime meets the team minimum" : "the OCI runtime is missing or below the team minimum (runc >= 1.2.8 / 1.3.3 / 1.4, crun not supported): teams in containers refuse" });
      // the persona dir rule: ~/.pi/agent/agents and its files ours, not g/w writable
      const agents = join(ctx.home, ".pi", "agent", "agents");
      const st = await ctx.fs.lstat(agents).catch(() => undefined);
      let personasOk = st !== undefined && st.isDirectory() && !st.isSymbolicLink() && st.uid === ctx.uid && (st.mode & 0o022) === 0;
      if (personasOk) {
        for (const n of await ctx.fs.readdir(agents).catch(() => [] as string[])) {
          const fst = await ctx.fs.lstat(join(agents, n)).catch(() => undefined);
          if (fst !== undefined && fst.isFile() && (fst.uid !== ctx.uid || (fst.mode & 0o022) !== 0)) {
            personasOk = false;
            out.push({ id: "containers.personas", ok: false, level: "block", text: `the persona file ${n} is not owned by this user or is group/world-writable: fix ~/.pi/agent/agents, then re-run` });
            break;
          }
        }
      }
      if (!out.some((c) => c.id === "containers.personas")) {
        out.push({ id: "containers.personas", ok: personasOk, level: personasOk ? "warn" : "block", text: personasOk ? "the persona directory is ours and tight" : "the persona directory (~/.pi/agent/agents) is missing or not a 0700 directory of this user: teams in containers need the personas" });
      }
    }
    return out;
  },
  questions: (ctx: Ctx): Question[] => [
    {
      id: "containers.enable",
      text: "enable container sessions?",
      risk: CONTAINERS_RISK,
      kind: "confirm",
      default: false,
      consent: "containers",
      validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
    },
    {
      id: "containers.roots",
      text: "the project roots directory (projects for container sessions live there)",
      kind: "text",
      default: "",
      validate: (v) => (typeof v === "string" && (v === "" || v.startsWith("/")) ? undefined : "an absolute path (Enter = ~/containers)"),
    },
    {
      id: "containers.signing",
      text: "create one shared ssh signing key for container sessions?",
      risk: SIGNING_KEY_RISK,
      kind: "confirm",
      default: false,
      consent: "signing-key",
      validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
    },
    {
      id: "containers.gitHost",
      text: "an optional Git host for ssh over the container proxy (host; Enter skips)",
      kind: "text",
      default: "",
      validate: (v) => {
        if (typeof v !== "string" || v === "") return undefined;
        // [secrev m3] the EXACT entry the plan writes: proto ssh, the answered port
        const port = answerPort(ctx) ?? 443;
        if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return "the port must be an integer 1..65535";
        const r = validateAllowEntry({ host: v, ports: [port], proto: "ssh" });
        return r !== undefined ? undefined : "that host is not accepted by the app's own allowlist rules";
      },
    },
    {
      id: "containers.gitHostPort",
      text: "the Git host's ssh port (Enter = 443)",
      kind: "text",
      default: "443",
      validate: (v) => (typeof v === "string" && (v === "" || (/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535)) ? undefined : "a port number 1..65535 (or Enter for 443)"),
    },
    {
      id: "containers.gitHostPrivate",
      text: "is that Git host on a private network? (allowPrivate)",
      kind: "confirm",
      default: false,
      validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
    },
  ],
  plan: async (a, ctx: Ctx): Promise<Step[]> => {
    if (a["containers.enable"] !== true) throw new Error("container sessions were not enabled (answer containers.enable)");
    const steps: Step[] = [];
    const base = { id: "containers", feature: "containers" as const };
    const podman = ctx.bins.podman ?? "podman";
    // the roots: the answer, else ~/containers; the refusal table ran in check
    // [bug 3] the --answers schema carries roots: string[] (a LIST); the interactive
    // question produces a single root - both become the plan's list
    const rootsList = Array.isArray(a["containers.roots"]) ? (a["containers.roots"] as unknown[]).filter((x): x is string => typeof x === "string" && x !== "") : typeof a["containers.roots"] === "string" && a["containers.roots"] !== "" ? [String(a["containers.roots"])] : [];
    const root = rootsList.length > 0 ? rootsList[0]! : join(ctx.home, "containers");
    for (const r of rootsList.length > 0 ? rootsList : [root]) {
      const whyOne = rootWhy(r, ctx);
      if (whyOne !== undefined) throw new Error(`the containers root ${r} is refused: ${whyOne}`);
    }
    // [M3] claudeCli is OPTIONAL: absent or unusable -> omitted with a warn (never a
    // whole-install refusal); the config value stays UNRESOLVED after the ELF check
    const claudePath = ctx.bins.claude ?? join(ctx.home, ".local", "bin", "claude");
    const elf = await claudeElfOk(ctx.fs, claudePath);
    if (!elf.ok) ctx.io.err(`claudeCli omitted: ${elf.why}`);
    // build.sh (network, the image timeout, facts)
    // [B7] the tag is resolved, never hard-coded; [B5] the fact regexes match what
    // build.sh REALLY prints (`image id : <hex>` - note the space before the colon)
    let rawCfg: Record<string, unknown> = {};
    const stateCfg = (ctx.state as Record<string, unknown>).currentConfig;
    if (typeof stateCfg === "object" && stateCfg !== null && !Array.isArray(stateCfg)) rawCfg = stateCfg as Record<string, unknown>;
    else {
      try {
        const parsed = JSON.parse(await ctx.fs.readFile(join(ctx.configDir, "config.json"))) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) rawCfg = parsed as Record<string, unknown>;
      } catch { /* no config yet */ }
    }
    const cfgContainers = typeof rawCfg.containers === "object" && rawCfg.containers !== null && !Array.isArray(rawCfg.containers)
      ? rawCfg.containers as Record<string, unknown>
      : undefined;
    const isWizard = ctx.flags.command.startsWith("wizard-");
    // [b4-r 5c / r2 9] plan answers are the wizard's fields: an absent or empty image is the default;
    // install keeps the old fallback to the configured image
    const tag = isWizard ? await imageTagOf(a as Record<string, unknown>, ctx, { configFallback: false, wizard: true }) : await imageTagOf(a as Record<string, unknown>, ctx);
    steps.push({
      ...base, phase: "features", kind: "run", label: "build the container image",
      argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "containers", "build.sh"), "--tag", tag],
      timeoutMs: TIMEOUTS.image, network: true,
      facts: [{ name: "imageId", re: /image id\s*: ([0-9a-f]{64})/ }],
    });
    // the image-rev label probe (the same tag); [review 11] the label is COMPARED with
    // the team minimum (spec 5.2): a lower rev still builds but warns
    steps.push({
      ...base, phase: "features", kind: "run", label: "read the image-rev label", optional: true,
      argv: [podman, "image", "inspect", "--format", "{{index .Labels \"herdr-webui.image-rev\"}}", tag],
      timeoutMs: 30_000, network: false,
      facts: [{ name: "imageRev", re: /^(\d+)$/ }],
    });

    // bridge.sh ONLY when the three pi package dirs exist; NEVER --unlocked; optional
    const piModules = join(ctx.home, ".pi", "agent", "npm", "node_modules");
    const havePackages = await Promise.all(BRIDGE_PACKAGES.map((p) => ctx.fs.lstat(join(piModules, p, "package.json")).then(() => true, () => false)));
    if (havePackages.every(Boolean)) {
      steps.push({
        ...base, phase: "features", kind: "run", label: "build the bridge package tree", optional: true,
        argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "containers", "bridge.sh")],
        timeoutMs: TIMEOUTS.bridge, network: true,
        // [live check B5] the REAL shapes bridge.sh prints: `pi-claude-bridge: 0.13.3`,
        // `pi-intercom     : 0.19.0`, `pi-ollama-cloud : 0.13.1`,
        // `tree sha256     : <hex>   (...)`
        facts: [
          { name: "pkBridge", re: /pi-claude-bridge: ([0-9][^\s(]*)/ },
          { name: "pkIntercom", re: /pi-intercom\s+: ([0-9][^\s(]*)/ },
          { name: "pkOllama", re: /pi-ollama-cloud\s*: ([0-9][^\s(]*)/ },
          { name: "treeSha", re: /tree sha256\s*: ([0-9a-f]{64})/ },
        ],
      });
    } else {
      void ctx.io.err("bridge.sh skipped: the pi packages are not installed - Claude/Ollama/teams in containers will refuse until they are");
    }
    // install-keys.sh after the signing-key consent (a decline cancels the feature)
    if (a["containers.signing"] === true) {
      steps.push({
        ...base, phase: "features", kind: "run", label: "create the shared signing key",
        argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "containers", "install-keys.sh")],
        timeoutMs: 60_000, network: false,
        facts: [{ name: "publicKey", re: /^(ssh-ed25519 \S+)/ }],
      });
    } else {
      // declining cancels the feature (the app mounts the signing dir unconditionally)
      void ctx.io.err("without the signing key container sessions cannot sign commits: the containers feature was cancelled - re-run and answer the signing-key question with y to enable it");
      throw new Error("the signing key was declined: the containers feature is cancelled (the app mounts the signing directory unconditionally)");
    }
    // the roots dir (created 0700 when absent)
        for (const r of rootsList.length > 0 ? rootsList : [root]) steps.push({ ...base, phase: "dirs", kind: "dir", label: `create the project root ${r}`, path: r, mode: 0o700, allowExistingMode: true });
    // ONE config patch ([secrev M3] claudeCli omitted when absent/unusable; [m3] the
    // EXACT allow entry {host, ports:[port], proto:'ssh', allowPrivate}; [bug 3] roots list)
    const set: Record<string, unknown> = { "containers.enabled": true, "containers.roots": rootsList.length > 0 ? rootsList : [root] };
    if (elf.ok) set["containers.credentials.claudeCli"] = claudePath;
    const unset: string[] = [];
    const cfgHadImage = typeof cfgContainers?.image === "string";
    if (tag !== DEFAULT_IMAGE) set["containers.image"] = tag; // [B7] only when non-default
    else if (isWizard && cfgHadImage && cfgContainers?.image !== DEFAULT_IMAGE) unset.push("containers.image"); // [b4-r 5c / r2 9] wizard only
    const append: Record<string, unknown[]> = {};
    const allow = Array.isArray(cfgContainers?.allow) ? cfgContainers.allow : [];
    const shown = allow.findIndex((x) => typeof x === "object" && x !== null && !Array.isArray(x) && (x as { proto?: unknown }).proto === "ssh" && typeof (x as { host?: unknown }).host === "string");
    const gitHostRaw = a["containers.gitHost"];
    if (typeof gitHostRaw === "string" && gitHostRaw !== "") {
      const portRaw = a["containers.gitHostPort"];
      const port = typeof portRaw === "number" && Number.isSafeInteger(portRaw) ? portRaw : typeof portRaw === "string" && /^\d{1,5}$/.test(portRaw) ? Number(portRaw) : 443;
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("the Git host port must be an integer 1..65535");
      const entry = { host: String(gitHostRaw), ports: [port], proto: "ssh", ...(a["containers.gitHostPrivate"] === true ? { allowPrivate: true } : {}) };
      // [b4-r 5b / r2 8/9] wizard: replace the shown ssh entry, or leave it alone when host,
      // first port and private flag are unchanged; install keeps appending
      if (isWizard && shown >= 0) {
        const old = allow[shown] as { host?: unknown; ports?: unknown; allowPrivate?: unknown };
        const oldPort = Array.isArray(old.ports) && typeof old.ports[0] === "number" ? old.ports[0] : undefined;
        const same = old.host === entry.host && oldPort === port && (old.allowPrivate === true) === (entry.allowPrivate === true);
        if (!same) set["containers.allow"] = allow.map((x, i) => (i === shown ? entry : x));
      } else if (!isWizard || shown < 0) {
        append["containers.allow"] = [entry];
      }
    } else if (isWizard && shown >= 0) {
      // [r2 8] an emptied wizard field removes the entry the wizard showed
      set["containers.allow"] = allow.filter((_, i) => i !== shown);
    }
    const patch: ConfigPatch = { set };
    if (Object.keys(append).length > 0) patch.append = append;
    if (unset.length > 0) patch.unset = unset;
    steps.push({ ...base, phase: "config", kind: "config", label: "write the containers config", patch });
    return steps;
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    try {
      const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
      const parsed = JSON.parse(raw) as { containers?: { enabled?: unknown } };
      const present = parsed.containers?.enabled === true;
      return { present, markerOk: present };
    } catch {
      return { present: false, markerOk: false };
    }
  },
  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => {
    // Containerfile, entry.sh, team-run.sh, the ARG BASE= line (NOT tests/README/smoke.sh/build.sh)
    const out: Record<string, string | null> = {};
    for (const rel of ["deploy/containers/Containerfile", "deploy/containers/entry.sh", "deploy/containers/team-run.sh"]) {
      try {
        const text = await ctx.fs.readFile(join(ctx.repo, rel));
        out[rel] = (await import("node:crypto")).createHash("sha256").update(text).digest("hex");
      } catch {
        out[rel] = null;
      }
    }
    // the ARG BASE= line (only that line of the Containerfile)
    try {
      const text = await ctx.fs.readFile(join(ctx.repo, "deploy", "containers", "Containerfile"));
      const line = text.split("\n").find((l) => /^ARG BASE=/.test(l)) ?? "";
      out["ARG BASE"] = (await import("node:crypto")).createHash("sha256").update(line).digest("hex");
    } catch {
      out["ARG BASE"] = null;
    }
    // the image id + the image-rev label via podman image inspect (a probe, never a
    // build) - [B7] the tag from the config, else the default
    const podman = ctx.bins.podman ?? "podman";
    const tag = await imageTagOf({}, ctx);
    try {
      const r = await ctx.runner.probe({ argv: [podman, "image", "inspect", "--format", "{{.Id}} {{index .Labels \"herdr-webui.image-rev\"}}", tag], timeoutMs: 30_000 });
      if (r.code === 0) out.image = r.stdout.trim();
      else out.image = null;
    } catch {
      out.image = null;
    }
    // [live check B5] the three locked package versions + the bridge tree sha256 read
    // from the FILES the build left (stable across processes, unlike run facts):
    // ~/.pi/agent/npm/node_modules/<pkg>/package.json and the bridge's
    // node_modules/.package-lock.json (exactly what bridge.sh hashes and prints)
    const piModules = join(ctx.home, ".pi", "agent", "npm", "node_modules");
    const versions: string[] = [];
    for (const pkg of BRIDGE_PACKAGES) {
      try {
        const pj = JSON.parse(await ctx.fs.readFile(join(piModules, pkg, "package.json"))) as { version?: unknown };
        if (typeof pj.version === "string") versions.push(`${pkg}@${pj.version}`);
      } catch { /* a missing package leaves the piece null below */ }
    }
    out.packages = versions.length === BRIDGE_PACKAGES.length ? versions.join(",") : null;
    try {
      const lock = await ctx.fs.readBytes(join(ctx.dataDir, "container-assets", "bridge", "node_modules", ".package-lock.json"), 8 * 1024 * 1024);
      out.treeSha = (await import("node:crypto")).createHash("sha256").update(lock).digest("hex");
    } catch {
      out.treeSha = null;
    }
    return out;
  },
  // [M1b/secrev M1] the update's artifact re-run: only build.sh + the label probe +
  // install-keys when the key/unit is missing - no answers needed
  reapply: async (ctx: Ctx) => {
    // [secrev o3] a MISSING signing-agent dir is a MANUAL step, run NOTHING: a user who
    // removed it on purpose must not get a new shared key without a fresh consent
    const signing = await ctx.fs.lstat(join(ctx.home, ".local", "share", "herdr-webui", "signing-agent")).then(() => true, () => false);
    if (!signing) return { manual: "the containers signing-agent directory is missing: run `install --features containers` (and answer the signing-key question) to recreate the shared key - the update never creates one on its own" };
    // [live check B9] the SAME tag resolution as the install (config containers.image
    // else the default): an update must never rebuild the DEFAULT/live tag when the
    // configured tag is a custom one
    const tag = await imageTagOf({}, ctx);
    return [
      { label: "rebuild the container image", argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "containers", "build.sh"), "--tag", tag], timeoutMs: TIMEOUTS.image, network: true },
      { label: "read the image-rev label", argv: [ctx.bins.podman ?? "podman", "image", "inspect", "--format", "{{index .Labels \"herdr-webui.image-rev\"}}", await imageTagOf({}, ctx)], timeoutMs: 30_000, network: false },
    ];
  },
  verify: async (ctx: Ctx): Promise<Check[]> => {
    // after the restart: the app's own preflight() with the REAL seams; the first
    // failing why in plain words (the table)
    const { preflight } = await import("../../containerpreflight.ts");
    // the real seams, derived from the ctx's own fs and runner (containerseams.ts cannot
    // be imported here: its chain is not builtins-only and the import allowlist pins the
    // graph). exists = a regular executable file (the X_OK shape); readable = a file
    // whose read succeeds (the R_OK shape); exec = the ctx runner on the resolved podman.
    const deps = {
      exec: async (bin: string, args: readonly string[]) => ctx.runner.probe({ argv: [bin, ...args], timeoutMs: 10_000 }),
      readFile: async (p: string) => ctx.fs.readFile(p),
      exists: async (p: string) => ctx.fs.lstat(p).then((st) => st.isFile() && (st.mode & 0o111) !== 0).catch(() => false),
      readable: async (p: string) => ctx.fs.readFile(p).then(() => true, () => false),
      env: ctx.env,
      net: { proxyScript: join(ctx.repo, "src", "server", "netproxy.ts"), nodeBin: process.execPath },
    };
    const cfg = { enabled: true, podmanBin: ctx.bins.podman ?? "/usr/bin/podman", image: await imageTagOf({}, ctx), roots: [], maxSessions: 2, maxTeamSessions: 1, teamLimits: { memory: "8g", cpus: 4, pids: 4096 }, credentials: { piAgentFrom: "/h", piInstallDir: "/h", nodeDir: "/h", bridgeDir: "/h", claudeTokenFile: "/h", keyDir: "/h" }, signingAgentDir: "/h", allow: [] } as never;
    const r = await preflight(cfg, deps as never, ctx.uid); // [review 3] the uid override for the cgroup input
    if (r.ok) return [{ id: "containers.verify", ok: true, level: "warn", text: "the app's own container pre-flight passes" }];
    return [{ id: "containers.verify", ok: false, level: "warn", text: WHY_TEXT[r.why] ?? `the app's container pre-flight refused: ${r.why}` }];
  },
};
