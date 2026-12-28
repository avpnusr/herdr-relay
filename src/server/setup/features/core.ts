// [lc41] T4 + [lc109]: the core feature - the web UI as a user service. Plan (phase
// order): the data + config dirs 0700; npm ci --ignore-scripts; the fixed-copy
// release build and switch (releaseDeploy --no-restart; a failed build leaves the
// old release running); the token (the orchestrator's token phase); ONE config patch
// ({herdrBin, cookieSecure: false} only without an https origin; the configWarnings
// text is printed); the optional sessionPath patch (the dirs where pi/jq/claude were
// found, appended to the effective path); bash deploy/install.sh (the unit); the
// optional enable/start (skipped by --no-start); the optional linger (the consent
// risk line; a loginctl failure is reported, never retried).
import { join } from "node:path";
import { effectiveSessionPath, probeHerdr, probeNode, probePort, probeSystemd, probeTool } from "../checks.ts";
import { TIMEOUTS } from "../runner.ts";
import type { Answers, Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

export const LINGER_RISK = "enabling linger keeps the web terminal (a remote shell as you) running without a login session";

export const feature: Feature = {
  id: "core",
  title: "the web UI as a user service",
  needs: [],
  defaultOn: () => true,
  check: async (ctx: Ctx): Promise<Check[]> => {
    const checks = [await probeSystemd(ctx), await probeNode(ctx)];
    const st = ctx.state as Record<string, unknown>;
    // [secrev n3] the sessionPath probing keeps ONLY the entries that pass the dir trust
    //  rule (the plan's core.writeSessionPath bakes the FILTERED path; the dropped ones
    //  are listed as a warning so the report says what happened)
    const effective = await effectiveSessionPath(ctx);
    const { dirTrusted } = await import("../resolve.ts");
    const refuse = (st.refuse as readonly string[] | undefined) ?? [];
    const kept: string[] = [];
    const dropped: string[] = [];
    for (const dir of effective.split(":").filter((d) => d !== "")) {
      if (await dirTrusted(dir, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse })) kept.push(dir);
      else dropped.push(dir);
    }
    st.sessionPath = kept.join(":");
    if (dropped.length > 0) {
      checks.push({ id: "core.sessionPath-dropped", ok: true, level: "warn", text: `sessionPath entries dropped (untrusted directories): ${dropped.join(", ")}` });
    }
    // the tool probing: pi/jq/claude in TRUSTED dirs only [secrev N2]
    st.foundDirs = [];
    for (const tool of ["pi", "jq", "claude"]) {
      const found = await probeTool(ctx, tool, refuse);
      if (found.found) (st.foundDirs as string[]).push(found.path.slice(0, found.path.lastIndexOf("/")));
    }
    // [secrev n4] a missing resolved binary is a BLOCKING check named after it - a plan
    //  never carries a bare name the runner would refuse
    for (const b of ["npm", "bash", "systemctl", "loginctl"]) {
      if (ctx.bins[b] === undefined) {
        checks.push({ id: `core.bin.${b}`, ok: false, level: "block", text: `the ${b} binary was not found in a trusted directory on the PATH: install it, then re-run` });
      }
    }
    const herdr = await probeHerdr(ctx, refuse);
    (ctx.state as Record<string, unknown>).herdr = herdr;
    if (!herdr.check.ok && herdr.check.id === "herdr-version") {
      // decision 10: a version mismatch is a QUESTION (default no); the check stays
      // blocking only when the answer is not an explicit yes
      const answered = ctx.answers["core.herdrVersionOk"] === true;
      checks.push({ ...herdr.check, ok: answered, text: answered ? `herdr ${herdr.version} (accepted)` : herdr.check.text });
    } else {
      checks.push(herdr.check);
    }
    return checks;
  },
  questions: (ctx: Ctx): Question[] => {
    const out: Question[] = [];
    const st = ctx.state as { herdr?: { check: { id: string; ok: boolean } } };
    if (st.herdr?.check.id === "herdr-version" && st.herdr.check.ok !== true && ctx.answers["core.herdrVersionOk"] === undefined) {
      out.push({
        id: "core.herdrVersionOk",
        text: `herdr ${(st.herdr as unknown as { version?: string }).version ?? "?"} is installed but this build is pinned to 0.9.5 - continue anyway?`,
        kind: "confirm",
        default: false,
        validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
      });
    }
    out.push({
      id: "core.writeSessionPath",
      text: "write the found pi/jq/claude directories into sessionPath? (herdr sessions then find them)",
      kind: "confirm",
      default: false,
      validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
    });
    if (!ctx.flags.noStart) {
      out.push({
        id: "core.enable",
        text: "enable and start the herdr-webui user service now?",
        kind: "confirm",
        default: true,
        validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
      });
      if ((ctx.state as Record<string, unknown>).lingerAlreadyOn !== true) {
        out.push({
          id: "core.linger",
          text: "enable linger (the service keeps running after logout)?",
          risk: LINGER_RISK,
          kind: "confirm",
          default: false,
          consent: "linger",
          validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
        });
      }
    }
    return out;
  },
  plan: async (a: Answers, ctx: Ctx): Promise<Step[]> => {
    const steps: Step[] = [];
    const base = { id: "core", feature: "core" as const };
    // dirs -> build
    steps.push({ ...base, phase: "dirs", kind: "dir", label: "create the data directory", path: ctx.dataDir, mode: 0o700 });
    steps.push({ ...base, phase: "dirs", kind: "dir", label: "create the config directory", path: ctx.configDir, mode: 0o700 });
    steps.push({ ...base, phase: "build", kind: "run", label: "install the dependencies", argv: [ctx.bins.npm!, "ci", "--ignore-scripts"], timeoutMs: TIMEOUTS.npm, network: true, optional: false });
    // [lc109] build + switchDist became the fixed-copy release build + switch (no restart here)
    steps.push({ ...base, phase: "build", kind: "release", label: "build and switch the release" });
    // config: {herdrBin, cookieSecure} - cookieSecure false ONLY without an https origin
    const selected = ((ctx.state as Record<string, unknown>).selected as string[] | undefined) ?? [];
    const httpsOrigin = selected.includes("origin");
    // herdrBin: the ANSWER, else [N2] the CHECKED path (ctx.state.herdr.path - the one
    // the probe validated), else the app's own default
    const set: Record<string, unknown> = { herdrBin: typeof a.herdrBin === "string" && a.herdrBin !== "" ? a.herdrBin : ((ctx.state as Record<string, unknown>).herdr as { path?: string } | undefined)?.path ?? join(ctx.home, ".local", "bin", "herdr") };
    // [w99197bf0-b2 S4] cookieSecure is written ONLY when config.json has no such key:
    // a core-only run on an https install must never drop the Secure cookie.
    let hasCookieSecure = false;
    let currentPort: number | undefined;
    let raw: unknown;
    const stateCfg = (ctx.state as Record<string, unknown>).currentConfig;
    if (typeof stateCfg === "object" && stateCfg !== null && !Array.isArray(stateCfg)) raw = stateCfg;
    else {
      const rdCfg = await ctx.fs.fdRead(join(ctx.configDir, "config.json"), { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
      if (rdCfg !== undefined && rdCfg.ok) {
        try { raw = JSON.parse(rdCfg.text) as unknown; } catch { raw = undefined; }
      }
    }
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      if (Object.hasOwn(raw, "cookieSecure")) hasCookieSecure = true;
      // a missing key means true when an https origin is configured (config.ts)
      const origins = (raw as { allowedOrigins?: unknown }).allowedOrigins;
      if (Array.isArray(origins) && origins.some((o) => typeof o === "string" && o.startsWith("https://"))) hasCookieSecure = true;
      const p = (raw as { port?: unknown }).port;
      if (typeof p === "number" && Number.isInteger(p)) currentPort = p;
    }
    if (!httpsOrigin && !hasCookieSecure) set.cookieSecure = false;
    // [t1-r 2] only an explicit port answer changes the config port; an empty field keeps it.
    // [r2 9] install keeps its old rule: any explicit non-default port is written.
    const isWizard = ctx.flags.command.startsWith("wizard-");
    const desiredPort = typeof a.port === "number" && Number.isInteger(a.port) ? a.port : undefined;
    if (isWizard) {
      if (desiredPort !== undefined && desiredPort !== (currentPort ?? 8787)) set.port = desiredPort;
    } else if (desiredPort !== undefined && desiredPort !== 8787) set.port = desiredPort;
    // [w99197bf0-b3a] the explicit tool folder list from step 2 wins over the probe answer
    const chosen = Array.isArray(a["core.sessionPath"]) ? (a["core.sessionPath"] as unknown[]).filter((x): x is string => typeof x === "string") : undefined;
    if (chosen !== undefined && chosen.length > 0) {
      set.sessionPath = chosen.join(":");
    } else if (a["core.writeSessionPath"] === true) {
      // the optional sessionPath patch: append the dirs where the tools were found
      const sp = ((ctx.state as Record<string, unknown>).sessionPath as string | undefined) ?? "";
      const foundDirs = ((ctx.state as Record<string, unknown>).foundDirs as string[] | undefined) ?? [];
      const merged = [...sp.split(":").filter((d) => d !== ""), ...foundDirs.filter((d) => !sp.split(":").includes(d))].join(":");
      if (merged !== sp) set.sessionPath = merged;
    }
    steps.push({ ...base, phase: "config", kind: "config", label: "write config.json", patch: { set } });
    // unit: the installer regenerates the unit (idempotent)
    steps.push({ ...base, phase: "unit", kind: "run", label: "run the unit installer", argv: [ctx.bins.bash!, join(ctx.repo, "deploy", "install.sh")], timeoutMs: TIMEOUTS.installer, network: false }); // the orchestrator runs every step with cwd = ctx.repo
    // start
    if (!ctx.flags.noStart && a["core.enable"] !== false) { // [secrev o2] the mapped id only
      steps.push({ ...base, phase: "start", kind: "run", label: "enable and start the service", argv: [ctx.bins.systemctl!, "--user", "enable", "--now", "herdr-webui"], timeoutMs: 60_000, network: false });
    }
    if (!ctx.flags.noStart && a["core.linger"] === true && (ctx.state as Record<string, unknown>).lingerAlreadyOn !== true) { // --no-start skips the question and its consent gate
      // a failure is reported, never retried with privileges (the row)
      steps.push({ ...base, phase: "start", kind: "run", label: "enable linger", argv: [ctx.bins.loginctl!, "enable-linger"], timeoutMs: 30_000, network: false, optional: true });
    }
    return steps;
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    const unit = join(ctx.home, ".config", "systemd", "user", "herdr-webui.service");
    const st = await ctx.fs.lstat(unit).catch(() => undefined);
    const present = st !== undefined && st.isFile();
    let markerOk = false;
    if (present) {
      const text = await ctx.fs.readFile(unit).catch(() => "");
      markerOk = text.includes("herdr-webui") && text.includes("%h/.config/herdr-webui/config.json");
    }
    return { present, markerOk };
  },
  fingerprint: async (ctx: Ctx): Promise<Fingerprint> => {
    // [M2a] tokenFp IS armed: the first 8 hex of sha256(token.hash) (the same function
    // verify uses); absent when no token exists yet (a fresh install).
    // [review 15] plus the RENDERED unit text (what install.sh would write: the template
    // with @@NODE@@/@@NODEDIR@@/@@REPO@@ substituted) and the package-lock hash - NOT
    // dist/web (build output changes every build, T0) - so status can report core stale
    const out: Record<string, string | null> = {};
    try {
      const bytes = await ctx.fs.readBytes(join(ctx.configDir, "token.hash"), 4096);
      out.tokenFp = (await import("../verify.ts")).tokenFingerprintOf(bytes);
    } catch { /* no token yet */ }
    try {
      const node = ctx.bins.node ?? process.execPath;
      // [lc109 wire] follow the repo path baked into the installed unit (app/current
      // on a release install), falling back to the checkout when there is no unit yet.
      const { unitRepoOrCheckout } = await import("../unitpath.ts");
      const repoPath = await unitRepoOrCheckout(ctx);
      const tmpl = await ctx.fs.readFile(join(repoPath, "deploy", "herdr-webui.service"));
      const rendered = `${tmpl.replaceAll("@@NODE@@", node).replaceAll("@@NODEDIR@@", (await import("node:path")).dirname(node)).replaceAll("@@REPO@@", repoPath)}\n`;
      out.unit = (await import("node:crypto")).createHash("sha256").update(rendered).digest("hex");
    } catch {
      out.unit = null;
    }
    try {
      const { unitRepoOrCheckout } = await import("../unitpath.ts");
      const repoPath = await unitRepoOrCheckout(ctx);
      out.lockfile = (await import("node:crypto")).createHash("sha256").update(await ctx.fs.readFile(join(repoPath, "package-lock.json"))).digest("hex");
    } catch {
      out.lockfile = null;
    }
    return out;
  },
};
