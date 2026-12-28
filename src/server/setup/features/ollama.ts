// [lc41] T5: the ollama feature - the usage meter's key file. `existing`: an absolute
// path to a regular file (mode checked; loose mode warned). `create-from-pi`: ONLY after
// the ollama-create consent - createOllamaKeyFile copies the key out of pi's auth.json
// exactly like the app's deriveAuth (realpath once, an fd read O_NOFOLLOW|O_NONBLOCK,
// our uid, <= 256 KiB, ONLY the ollama-cloud entry, the key charset ^[!-~]{8,2048}$), a
// temp O_EXCL|O_NOFOLLOW 0600 in the checked config dir, fsync, rename, the temp
// unlinked on failure, NEVER overwriting an existing file. The key is NEVER printed.
import { dirname, join } from "node:path";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step, SetupFs } from "../types.ts";
import { keyFileRefusedDirs } from "../checks.ts";

export const OLLAMA_RISK = "the Ollama key is copied out of pi's auth.json and sent only to ollama.com";
const KEY_RE = /^[!-~]{8,2048}$/; // printable ASCII, no spaces, bounded
const AUTH_MAX = 256 * 1024;

export interface OllamaKeyResult {
  ok: boolean;
  why?: string;
  path?: string;
}

/** [the plan's exact helper] Copies the ollama-cloud key from <piAgentDir>/auth.json to
 *  the target: realpath ONCE, an fd-based read (the fdRead seam: O_NOFOLLOW|
 *  O_NONBLOCK, regular, our uid, size-capped), only the ollama-cloud entry, the key
 *  charset-checked, a temp O_EXCL 0600 in the CHECKED config dir, fsync, rename, the
 *  temp unlinked on failure, an existing target NEVER overwritten. The key never
 *  appears in any return value, message or log. */
export async function createOllamaKeyFile(fs: SetupFs, o: { piAgentDir: string; target: string; uid: number; refuse?: readonly string[] }): Promise<OllamaKeyResult> {
  // [secrev m1] the target must not lie under a refused dir (the container roots, the
  // checkout, the data dir - a key there could be read by a container session)
  if (o.refuse !== undefined) {
    for (const d of o.refuse) {
      if (o.target === d || o.target.startsWith(`${d}/`)) return { ok: false, why: "the key file target lies in a refused directory" };
    }
  }
  // the target's parent dir: ours (uid), no group/world write [wizard bug 6: the default
  // target is the config dir (0700); a user-chosen dir only needs to be the user's]
  const dir = dirname(o.target);
  const dst = await fs.lstat(dir).catch(() => undefined);
  if (dst === undefined || !dst.isDirectory() || dst.isSymbolicLink() || dst.uid !== o.uid || (dst.mode & 0o022) !== 0) {
    return { ok: false, why: "the target directory must be owned by this user with no group/world write" };
  }
  // an existing target is NEVER overwritten (ask first; --yes refuses)
  const ex = await fs.lstat(o.target).catch(() => undefined);
  if (ex !== undefined) return { ok: false, why: "the key file exists already - never overwritten" };
  // the source: the pi agent dir is realpath'd ONCE; the auth.json itself is then fd-read
  // with O_NOFOLLOW - a SYMLINKED auth.json refuses (the plan's row), a FIFO never hangs
  let dirReal: string;
  try {
    dirReal = await fs.realpath(o.piAgentDir);
  } catch {
    return { ok: false, why: "pi's agent directory was not found" };
  }
  const authPath = join(dirReal, "auth.json");
  const rd = await fs.fdRead(authPath, { uid: o.uid, max: AUTH_MAX }).catch(() => undefined);
  if (rd === undefined || !rd.ok) return { ok: false, why: "pi's auth.json could not be read safely" };
  let parsed: unknown;
  try { parsed = JSON.parse(rd.text); } catch { return { ok: false, why: "pi's auth.json is not valid JSON" }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "pi's auth.json is not an object" };
  const entry = (parsed as Record<string, unknown>)["ollama-cloud"];
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { ok: false, why: "pi's auth.json has no ollama-cloud entry" };
  const key = (entry as Record<string, unknown>).key;
  if (typeof key !== "string" || !KEY_RE.test(key)) return { ok: false, why: "the ollama-cloud key has the wrong shape" };
  // the temp + link (secrev m1): link(2) fails EEXIST when a file appeared between the
  // lstat and the write - rename would have silently OVERWRITTEN it
  const temp = `${o.target}.new-${Date.now().toString(36)}`;
  try {
    await fs.writeNew(temp, `${key}\n`, 0o600);
    await fs.fsyncPath(temp);
    await fs.link(temp, o.target);
  } catch (err) {
    await fs.unlink(temp).catch(() => {});
    const why = (err as NodeJS.ErrnoException).code === "EEXIST" ? "the key file exists already - never overwritten" : "the key file could not be written";
    return { ok: false, why };
  }
  await fs.unlink(temp).catch(() => {});
  return { ok: true, path: o.target };
}

export const feature: Feature = {
  id: "ollama",
  title: "Ollama usage meter",
  needs: [],
  defaultOn: () => false,
  risk: OLLAMA_RISK,
  check: async (ctx: Ctx): Promise<Check[]> => {
    // the create-from-pi source must exist (a missing/odd auth.json is a warning, not a block:
    // the `existing` mode needs no pi)
    const auth = await ctx.fs.lstat(join(ctx.home, ".pi", "agent", "auth.json")).then(() => true, () => false);
    return [{ id: "ollama.pi-auth", ok: true, level: "warn", text: auth ? "pi's auth.json found (for create-from-pi)" : "pi's auth.json was not found: the `existing` key path still works, `create-from-pi` will not" }];
  },
  questions: (): Question[] => [
    {
      id: "ollama.mode",
      text: "where is the Ollama key?",
      risk: OLLAMA_RISK,
      kind: "choice",
      default: "existing",
      choices: ["existing", "create-from-pi"],
      consent: "ollama-create", // create-from-pi (the choice off the safe default) is the risky answer
      validate: (v) => (v === "existing" || v === "create-from-pi" ? undefined : "existing or create-from-pi"),
    },
    {
      id: "ollama.path",
      text: "the absolute path of the existing key file",
      kind: "text",
      default: "",
      validate: (v) => (typeof v === "string" && (v === "" || v.startsWith("/")) ? undefined : "an absolute path (or Enter to skip)"),
    },
  ],
  plan: async (a, ctx: Ctx): Promise<Step[]> => {
    const mode = a["ollama.mode"] === "create-from-pi" ? "create-from-pi" : "existing";
    if (mode === "create-from-pi") {
      // the consent gate already ran (the question carries the token in the flow below);
      // the file step is executed by the orchestrator's file-kind handler
      const target = ctx.answers["ollama.path"] !== undefined && String(ctx.answers["ollama.path"]) !== "" ? String(ctx.answers["ollama.path"]) : join(ctx.configDir, "ollama.key");
      return [
        { id: "ollama.create", feature: "ollama", phase: "features", kind: "file", label: "copy the key from pi's auth.json", path: target, mode: 0o600, source: "pi-auth-ollama" },
        // [wizard bug 4] the SAME config patch as `existing`: without it config.json never
        // gets ollamaKeyFile and detect()/status report the feature as missing
        { id: "ollama.config", feature: "ollama", phase: "config", kind: "config", label: "point the config at the key file", patch: { set: { ollamaKeyFile: target } } },
      ];
    }
    const path = String(a["ollama.path"] ?? "");
    if (path === "") throw new Error("ollama.path is required for the `existing` mode");
    if (!path.startsWith("/")) throw new Error("ollama.path must be an absolute path");
    // [secrev m1 / wizard bug 6] the `existing` path too: never a key inside a
    // CONTAINER-WRITABLE dir (the config dir IS allowed - the documented home of the key)
    const refuse = await keyFileRefusedDirs(ctx);
    for (const d of refuse) {
      if (path === d || path.startsWith(`${d}/`)) throw new Error("the ollama key file lies in a refused directory");
    }
    return [{ id: "ollama.config", feature: "ollama", phase: "config", kind: "config", label: "point the config at the key file", patch: { set: { ollamaKeyFile: path } } }];
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    try {
      const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
      const parsed = JSON.parse(raw) as { ollamaKeyFile?: unknown };
      const present = typeof parsed.ollamaKeyFile === "string";
      return { present, markerOk: present };
    } catch {
      return { present: false, markerOk: false };
    }
  },
  fingerprint: async (): Promise<Fingerprint> => ({}), // [af2-host A3-6] no artifact file: an empty fingerprint is unchanged, never "adopted"
  verify: async (): Promise<Check[]> => [],
};
