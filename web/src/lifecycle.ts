// Pure helpers for the session lifecycle dialogs: client-side pre-checks (the server validates again, these only save a round trip) and suggestions.
import { isCwd, MAX_CWD_BYTES, type SessionTree } from "../../src/shared/protocol.ts";
import { isSessionName } from "../../src/server/ids.ts";
import { teamRequestProblem, type TeamWhy } from "../../src/shared/team.ts";
import type { ContainerWhy } from "../../src/shared/containers.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";

const SUGGESTIONS = 8;

export function nameProblem(name: string, existing: string[]): string | undefined {
  if (name === "") return "Enter a name.";
  if (!isSessionName(name)) return "Use letters, digits, . _ - (start with a letter or digit, at most 64 characters, no \"..\").";
  if (existing.includes(name)) return "A session with this name already exists.";
  return undefined;
}

/** The parser's own validator decides (one rule for client and server); the branches only pick the reason to show. */
export function dirProblem(dir: string): string | undefined {
  const valid: boolean = isCwd(dir); // (a type guard would narrow `dir` to never below)
  if (valid) return undefined;
  if (!dir.startsWith("/")) return "Enter an absolute path (starting with /).";
  if (new TextEncoder().encode(dir).length > MAX_CWD_BYTES) return "The path is too long.";
  return "The path contains control or direction characters.";
}

/** A valid, unused session name from the last path segment ("/home/u/my proj" -> "my-proj"). */
export function suggestName(dir: string, existing: string[]): string {
  const last = dir.split("/").filter((s) => s !== "").pop() ?? "";
  let base = last.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/\.{2,}/g, ".").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40);
  if (!isSessionName(base)) base = "session";
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}-${i}`;
    if (!existing.includes(name)) return name;
  }
}

/** Distinct working directories of the followed sessions, most used first then alphabetical. An agent controls its cwd, so it is sanitized. */
export function suggestDirs(trees: ReadonlyMap<string, SessionTree>): string[] {
  const count = new Map<string, number>();
  for (const t of trees.values()) {
    for (const p of Object.values(t.panes)) {
      const dir = sanitizeLabel(p.cwd, 1024);
      if (dirProblem(dir) === undefined) count.set(dir, (count.get(dir) ?? 0) + 1);
    }
  }
  return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, SUGGESTIONS).map(([d]) => d);
}

/** With `team`, the script's own limits apply on top (the same rule the server uses, so a refusal never comes AFTER the session exists). */
export const formProblems = (name: string, dir: string, existing: string[], team = false): { name?: string; dir?: string } => {
  let n = nameProblem(name, existing);
  let d = dirProblem(dir);
  if (team) {
    const t = teamRequestProblem(name, dir);
    if (n === undefined && t === "name") n = "With a team the session name can have at most 41 characters.";
    if (d === undefined && t === "path") d = "With a team the path may only contain letters, digits and . _ / @ + : = , -";
  }
  return { ...(n !== undefined ? { name: n } : {}), ...(d !== undefined ? { dir: d } : {}) };
};

type Prog = { step: "server" | "workspace" | "agent" | "team" | "extra" | "failed"; code?: string; path?: string };

/** The server resolved the typed directory to another one (a symlink): the user confirms by resending that path. */
export const confirmPath = (p: Prog | undefined, typed: string): string | undefined =>
  p !== undefined && p.step === "failed" && p.code === "bad_request" && p.path !== undefined && p.path !== typed ? p.path : undefined;

/** Where the new-session dialog is. `done` clears the progress entry, so success = no entry but `finished` names this session. */
export function phase(submitted: boolean, entry: Prog | undefined, finished: boolean, up: boolean): "form" | "running" | "failed" | "done" | "lost" {
  if (!submitted) return "form";
  if (entry?.step === "failed") return "failed";
  if (finished) return "done";
  return entry !== undefined && up ? "running" : "lost";
}

export const stepText = (step: "server" | "workspace" | "agent" | "team" | "extra"): string =>
  step === "server" ? "starting server" : step === "workspace" ? "opening workspace" : step === "agent" ? "starting pi" : step === "team" ? "starting the team" : "adding specialists";

const TEAM_REFUSALS: Record<TeamWhy, string> = {
  off: "Teams are not set up on this server.",
  roles: "A role you picked is not available any more. Reopen the dialog.",
  name: "With a team the session name can have at most 41 characters.",
  path: "With a team the path may only contain letters, digits and . _ / @ + : = , -",
  coord: "The project's .herdr-team folder is not usable (a symlink or not a folder).",
  state_exists: "This folder has the team of another session that still exists (.herdr-team/state.json). Delete that session, or use another folder. If there is no such session, remove that file in a terminal.",
  tracked: "This project tracks a .herdr-team folder in git, so no team is started there.",
  foreign: "The project's .herdr-team folder holds files of another user.",
  git_error: "git could not check this project (is the folder trusted by git?).",
  cap: "Too many agents are running already (at most 30 including the new team).",
  rate: "At most 3 teams per hour. Try again later.",
  model: "That model is not available. Pick another one.",
};

/** The fixed text of a pre-flight refusal (`why` of a failed team start); undefined without a known why (the generic code text applies). */
export const teamRefusalText = (why: TeamWhy | ContainerWhy | undefined): string | undefined => (why !== undefined && Object.hasOwn(TEAM_REFUSALS, why) ? (TEAM_REFUSALS as Record<string, string>)[why] : undefined); // [lc35] a container why falls through to codeText until T19 maps it

export function codeText(code: string | undefined): string {
  switch (code) {
    case "exists": return "A session with this name already exists, or the server could not start (see the journal).";
    case "busy": return "Another session operation is running. Try again in a moment.";
    case "limit": return "A limit was reached: too many sessions, or too many requests at once.";
    case "forbidden": return "This name is not allowed here.";
    case "not_found": return "The session was not found.";
    case "agent_unavailable": return "pi did not start; the new session was removed.";
    case "timeout": return "The operation timed out.";
    case "bad_request": return "The name or directory was refused.";
    case "blocked": return "The agent is blocked. Answer in the terminal.";
    case "full": return "The list is full. Remove some items or run herdr-ideas compact in a terminal.";
    case "unconfirmed": return "Not confirmed: the request may have been delivered. Check before you send it again.";
    default: return "The operation failed.";
  }
}

/** The page banner for an error that belongs to no dialog: a refused stop names the session, everything else stays generic. */
export function requestErrorText(code: string, ref: string | undefined): string {
  if (ref?.startsWith("stop:")) return `Stopping ${sanitizeLabel(ref.slice(5), 64)} failed (${code}).`;
  if (ref?.startsWith("tree:")) return `Following ${sanitizeLabel(ref.slice(5), 64)} failed (${code}).`;
  if (code === "blocked" || code === "unconfirmed") return codeText(code);
  return `Request failed (${code}).`;
}
