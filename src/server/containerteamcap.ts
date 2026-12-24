// [lc40] T5: the team capability check. A stale install must refuse a team begin BEFORE
// anything is created (an old image would fail late and per role, after the budget was
// spent). Order: the OCI runtime minimum (exec puts a host-side runtime process into a
// hostile container's namespaces - the CVE-2019-5736 class; why 'podman'), the image
// label rev (why 'image'), the bridge tree packages (why 'image'), teamSetupDir set +
// checkTeamTrust + the exact deployed shape (why 'root'). The two podman execs (info,
// image inspect) are cached 60 s; the stats, the trust check and the readdir are NEVER
// cached (a deploy swap between two begins must be seen). Audit
// container_team_unavailable {what: oci|image|tree|teamdir} only when `what` changes.
import type { ContainersConfig } from "./containersconfig.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import { join } from "node:path";

/** The image revision this build needs (decision 4: LABEL herdr-webui.image-rev). */
export const TEAM_IMAGE_REV = 2;
export const TEAM_IMAGE_LABEL = "herdr-webui.image-rev";
/** The exact deployed shape of teamSetupDir (scripts/deploy-team-setup.sh), nothing else. */
export const TEAM_DIR_ENTRIES = ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib", "personas", "specialists.json", "templates"] as const;
/** B20: the personas dir is walked by the capability check: plain .md names, bounded count. */
const PERSONA_NAME_RE = /^[a-z][a-z0-9-]{0,40}\.md$/;
const PERSONAS_MAX = 64;
/** [decision 3] crun is refused until a fixed version is MEASURED and recorded here
 *  (T0 found none on the reference host; undefined = refuse every crun). */
export const MIN_CRUN: string | undefined = undefined;

type CapVerdict = { ok: true } | { ok: false; why: ContainerWhy };

/** The OCI minimum (decision 3): runc >= 1.2.8 / 1.3.3 / 1.4.x (a newer major is at
 *  least as good); below 1.2 refused; crun refused (MIN_CRUN undefined). The version
 *  string is MULTI-LINE (T0): the first line carries the name and the numbers, parsed
 *  with ^([a-z]+) version (\d+)\.(\d+)\.(\d+) - the name FIELD alone is never trusted. */
export function ociRuntimeOk(info: unknown, minCrun: string | undefined = MIN_CRUN): boolean {
  if (typeof info !== "object" || info === null) return false;
  const host = (info as Record<string, unknown>).host;
  if (typeof host !== "object" || host === null) return false;
  const oci = (host as Record<string, unknown>).ociRuntime;
  if (typeof oci !== "object" || oci === null) return false;
  const r = oci as Record<string, unknown>;
  if (typeof r.version !== "string") return false;
  // [secrev m2] the triple must END the line: a pre-release (1.4.0-rc.1) or a distro
  // suffix (1.5.3+ds1, 1.5.3~ds1) is NOT the measured version - refused
  const m = /^([a-z]+) version (\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(r.version.split("\n")[0] ?? "");
  if (m === null) return false;
  const nm = m[1]!;
  if (typeof r.name === "string" && r.name !== nm) return false; // a lying name field: the line-1 word wins
  const maj = Number(m[2]);
  const min = Number(m[3]);
  const pat = Number(m[4]);
  if (!Number.isSafeInteger(maj) || !Number.isSafeInteger(min) || !Number.isSafeInteger(pat)) return false;
  if (nm === "crun") {
    if (minCrun === undefined) return false; // no measured crun: refused
    const c = /^(\d+)\.(\d+)\.(\d+)$/.exec(minCrun); // [secrev m3] a NUMERIC triple compare
    if (c === null) return false;
    const have = [maj, min, pat] as const;
    const need = [Number(c[1]!), Number(c[2]!), Number(c[3]!)] as const;
    return (have[0] - need[0]) !== 0 ? have[0] > need[0] : (have[1] - need[1]) !== 0 ? have[1] > need[1] : have[2] >= need[2];
  }
  if (nm !== "runc") return false; // an unknown runtime is never assumed good
  if (maj < 1) return false;
  if (maj >= 2) return true; // a newer major is at least as good
  if (min >= 4) return true;
  if (min === 3) return pat >= 3;
  if (min === 2) return pat >= 8;
  return false; // below 1.2
}

/** The image label: trim, ^[0-9]+$, >= TEAM_IMAGE_REV (T0: a missing label and a null
 *  .Labels both print an EMPTY string rc 0, an unknown image rc 125 - every shape below
 *  the rev is `why: image`). */
export function imageRevOk(stdout: string): boolean {
  const t = stdout.trim();
  if (!/^[0-9]+$/.test(t)) return false;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= TEAM_IMAGE_REV;
}

/** The deployed shape: exactly TEAM_DIR_ENTRIES, nothing more, nothing less (sorted compare). */
export const teamDirShapeOk = (names: readonly string[]): boolean => {
  const a = [...names].sort();
  const b = [...TEAM_DIR_ENTRIES].sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
};

export interface TeamCapDeps {
  /** The podman runner (10 s bound): `podman info --format json` and `podman image inspect --format ...`. */
  exec(args: readonly string[]): Promise<{ code: number; stdout: string }>;
  /** The tree package stats (never cached). */
  exists(p: string): Promise<boolean>;
  /** [secrev m6] the deploy entry stats (never cached): undefined when missing. */
  stat(p: string): Promise<{ uid: number; mode: number; isFile: boolean } | undefined>;
  /** teamSetupDir's entry names, lib/'s and personas/'s (never cached). */
  readdir(p: string): Promise<string[]>;
  /** checkTeamTrust wrapped by the caller (never cached). */
  trust(): Promise<boolean>;
  now(): number;
  audit: { log(event: string, fields: Record<string, string | number>): void };
}

export function createTeamCapability(cfg: ContainersConfig, teamSetupDir: string | undefined, deps: TeamCapDeps): { check(): Promise<CapVerdict>; trustNow(): Promise<boolean> } {
  const CAP_CACHE_MS = 60_000;
  let cachedInfo: { at: number; ok: boolean } | undefined;
  let cachedLabel: { at: number; ok: boolean } | undefined;
  let lastWhat: string | undefined;

  const refuse = (why: ContainerWhy, what: string): CapVerdict => {
    if (lastWhat !== what) {
      lastWhat = what;
      deps.audit.log("container_team_unavailable", { what }); // fixed words: oci|image|tree|teamdir, change-only
    }
    return { ok: false, why };
  };
  const ok = (): CapVerdict => {
    if (lastWhat !== undefined) lastWhat = undefined; // a healthy check resets the change detector
    return { ok: true };
  };

  const infoOk = async (): Promise<boolean> => {
    if (cachedInfo !== undefined && deps.now() - cachedInfo.at < CAP_CACHE_MS) return cachedInfo.ok;
    let good = false;
    const r = await deps.exec(["info", "--format", "json"]).catch(() => undefined);
    if (r !== undefined && r.code === 0) {
      try { good = ociRuntimeOk(JSON.parse(r.stdout)); } catch { good = false; }
    }
    cachedInfo = { at: deps.now(), ok: good };
    return good;
  };
  const labelOk = async (): Promise<boolean> => {
    if (cachedLabel !== undefined && deps.now() - cachedLabel.at < CAP_CACHE_MS) return cachedLabel.ok;
    let good = false;
    const r = await deps.exec(["image", "inspect", "--format", `{{index .Labels "${TEAM_IMAGE_LABEL}"}}`, cfg.image]).catch(() => undefined);
    if (r !== undefined && r.code === 0) good = imageRevOk(r.stdout);
    cachedLabel = { at: deps.now(), ok: good };
    return good;
  };

  return {
    check: async (): Promise<CapVerdict> => {
      if (!(await infoOk())) return refuse("podman", "oci");
      if (!(await labelOk())) return refuse("image", "image");
      // the tree: the three packages the agent home lists must exist under <bridgeDir>/node_modules
      const bridge = `${cfg.credentials.bridgeDir}/node_modules`;
      for (const pkg of ["pi-intercom", "pi-ollama-cloud", "tsx"]) {
        if (!(await deps.exists(`${bridge}/${pkg}/package.json`))) return refuse("image", "tree");
      }
      // teamSetupDir: set, trusted, exactly the deployed shape
      if (teamSetupDir === undefined) return refuse("root", "teamdir");
      if (!(await deps.trust())) return refuse("root", "teamdir");
      let names: string[];
      try { names = await deps.readdir(teamSetupDir); } catch { return refuse("root", "teamdir"); }
      if (!teamDirShapeOk(names)) return refuse("root", "teamdir");
      // [secrev m6] the deploy files themselves: regular, ours-or-root, no group/world
      // write (the name list alone cannot see a symlink or a foreign file); B20 adds
      // specialists.json, personas/ (a trusted dir of trusted .md files); and lib/
      // holds EXACTLY herdr-team-lib.sh
      const ours = process.getuid?.() ?? -1;
      const ownerOk = (uid: number): boolean => uid === ours || uid === 0;
      const modeOk = (mode: number): boolean => (mode & 0o022) === 0;
      const typeOf = (mode: number): number => mode & 0o170000;
      const dirOk = (st: { uid: number; mode: number; isFile: boolean }): boolean =>
        !st.isFile && (typeOf(st.mode) === 0 || typeOf(st.mode) === 0o040000) && ownerOk(st.uid) && modeOk(st.mode);
      for (const f of ["DEPLOYED_FROM", "herdr-team-small.sh", "specialists.json"]) {
        const st = await deps.stat(join(teamSetupDir, f)).catch(() => undefined);
        if (st === undefined || !st.isFile || !ownerOk(st.uid) || !modeOk(st.mode)) return refuse("root", "teamdir");
      }
      const personasDir = join(teamSetupDir, "personas");
      const pst = await deps.stat(personasDir).catch(() => undefined);
      if (pst === undefined || !dirOk(pst)) return refuse("root", "teamdir");
      let personaNames: string[];
      try { personaNames = await deps.readdir(personasDir); } catch { return refuse("root", "teamdir"); }
      if (personaNames.length === 0 || personaNames.length > PERSONAS_MAX) return refuse("root", "teamdir");
      for (const name of personaNames) {
        if (!PERSONA_NAME_RE.test(name)) return refuse("root", "teamdir");
        const st = await deps.stat(join(personasDir, name)).catch(() => undefined);
        if (st === undefined || !st.isFile || !ownerOk(st.uid) || !modeOk(st.mode)) return refuse("root", "teamdir");
      }
      let libNames: string[];
      try { libNames = await deps.readdir(join(teamSetupDir, "lib")); } catch { return refuse("root", "teamdir"); }
      if (libNames.length !== 1 || libNames[0] !== "herdr-team-lib.sh") return refuse("root", "teamdir");
      return ok();
    },
    trustNow: (): Promise<boolean> => deps.trust().catch(() => false),
  };
}
