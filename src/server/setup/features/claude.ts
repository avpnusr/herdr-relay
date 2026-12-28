// [lc41] T5: the claude feature - the usage meter's credentials file. Consent `claude`;
// the CHECK is lstat ONLY (a regular file, our uid, mode EXACTLY 0600; a file directly
// in $HOME is warned about): the CONTENT is never read by the wizard - not even to
// validate it (an fs seam whose reads throw for that path proves it in the row). The
// risk text is exported: `status` repeats it (T7).
import { dirname, join } from "node:path";
import type { Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

export const CLAUDE_RISK = "the Claude usage meter reads your OAuth token and sends it to an undocumented Anthropic endpoint (a ToS caveat): enable it only if you accept that";

export const feature: Feature = {
  id: "claude",
  title: "Claude usage meter (poll)",
  needs: [],
  defaultOn: () => false,
  risk: CLAUDE_RISK,
  check: async (ctx: Ctx): Promise<Check[]> => {
    const path = typeof ctx.answers["claude.path"] === "string" && ctx.answers["claude.path"] !== "" ? String(ctx.answers["claude.path"]) : `${ctx.home}/.claude/.credentials.json`;
    const st = await ctx.fs.lstat(path).catch(() => undefined);
    if (st === undefined) {
      return [{ id: "claude.file", ok: false, level: "block", text: "the Claude Code credentials file was not found: install Claude Code and log in first, then re-run" }];
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      return [{ id: "claude.file", ok: false, level: "block", text: "the credentials path is not a regular file (a symlink or something else): refusing - the wizard never follows it" }];
    }
    if (st.uid !== ctx.uid) {
      return [{ id: "claude.file", ok: false, level: "block", text: "the credentials file is owned by another user: refusing" }];
    }
    if ((st.mode & 0o777) !== 0o600) {
      return [{ id: "claude.file", ok: false, level: "block", text: "the credentials file mode must be exactly 0600 (Claude Code's own default): fix `chmod 600 <file>`, then re-run" }];
    }
    const checks: Check[] = [{ id: "claude.file", ok: true, level: "block", text: "the credentials file is a 0600 regular file of this user (the content is never read)" }];
    if (dirname(path) === ctx.home) {
      checks.push({ id: "claude.home", ok: true, level: "warn", text: "the credentials file lies directly in $HOME: consider moving it (e.g. ~/.claude/.credentials.json) and using --answers claude.path" });
    }
    return checks;
  },
  questions: (): Question[] => [
    {
      // [secrev N1] the consent gate is a CONFIRM: enabling the meter is the risky act
      // (true = risky, false = the safe default); the path question itself is plain
      id: "claude.enable",
      text: "enable the Claude usage meter?",
      risk: CLAUDE_RISK,
      kind: "confirm",
      default: false,
      consent: "claude",
      validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n"),
    },
    {
      id: "claude.path",
      text: "the absolute path of the Claude Code credentials file",
      kind: "text",
      default: "",
      validate: (v) => (typeof v === "string" && (v === "" || v.startsWith("/")) ? undefined : "an absolute path (Enter = ~/.claude/.credentials.json)"),
    },
  ],
  plan: async (a, ctx: Ctx): Promise<Step[]> => {
    if (a["claude.enable"] !== true) throw new Error("the Claude usage meter was not enabled (answer claude.enable)");
    const path = typeof a["claude.path"] === "string" && a["claude.path"] !== "" ? String(a["claude.path"]) : `${ctx.home}/.claude/.credentials.json`;
    // [secrev m2] the check ran on the DEFAULT path only: the ANSWERED path gets the
    // SAME rule here (a symlinked or group-readable credentials file is never written
    // into the config); the throw drops the feature (M3), never the whole install
    const st = await ctx.fs.lstat(path).catch(() => undefined);
    if (st === undefined) throw new Error(`the credentials file was not found: install Claude Code and log in first (${path})`);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error("the credentials path is not a regular file (a symlink or something else): refusing - the wizard never follows it");
    if (st.uid !== ctx.uid) throw new Error("the credentials file is owned by another user: refusing");
    if ((st.mode & 0o777) !== 0o600) throw new Error(`the credentials file mode must be exactly 0600: fix \`chmod 600 ${path}\`, then re-run`);
    return [{ id: "claude.config", feature: "claude", phase: "config", kind: "config", label: "point the config at the credentials file", patch: { set: { claudeCredentialsFile: path } } }];
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    try {
      const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
      const parsed = JSON.parse(raw) as { claudeCredentialsFile?: unknown };
      const present = typeof parsed.claudeCredentialsFile === "string";
      return { present, markerOk: present };
    } catch {
      return { present: false, markerOk: false };
    }
  },
  fingerprint: async (): Promise<Fingerprint> => ({}), // [af2-host A3-6] no artifact file: an empty fingerprint is unchanged, never "adopted"
  verify: async (): Promise<Check[]> => [],
};
