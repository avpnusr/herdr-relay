import { isAbsolute, relative, resolve } from "node:path";
import type { EntryClass } from "./format.ts";
import { isSessionName } from "../ids.ts";
import { BG_V_RE } from "../../shared/background.ts";

/**
 * Pure path helpers for the backup/restore feature [lc43]: the entry-name
 * allowlist, the config home-prefix rewrite and the key-path check.
 * No fs, no env — everything is decided from the arguments alone.
 */

/** [af2-host A3-7] the config-dir state files a key/restore target may never name (one shared list). */
export const STATE_FILE_BASES: readonly string[] = ["config.json", "settings.json", "token.hash", "vapid.json", "push.json", "install.json", "session-backends.json", "container-claude-token", "sessions.json", "integrations.json", "agent-oauth.json"];

// A plain file name for keydir entries: 1-128 chars of [A-Za-z0-9._-], not starting with "." (so never "." or "..").
const KEYDIR_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isAllowedEntry(name: string, cls: EntryClass): boolean {
  if (name.includes("\0") || name.includes("\\") || name.startsWith("/") || name.includes("..")) return false;
  const parts = name.split("/");
  if (parts.some((p) => p === "")) return false;
  const [root, second, third] = parts;
  // lc98-w7: the work records. restore.ts decides where they go: never onto a live queue log.
  if (root === "data" && cls === "data" && (second === "queue" || second === "work")) return isRecordName(parts.slice(1));
  if (parts.length > 3) return false;
  switch (root) {
    case "config":
      if (third !== undefined) return false;
      if (cls === "config") return second === "config.json" || second === "settings.json";
      if (cls === "identity") return second === "token.hash" || second === "vapid.json" || second === "push.json";
      return false;
    case "key":
      if (third !== undefined) return false;
      if (cls !== "key") return false;
      return second === "ollamaKeyFile" || second === "radiusKeyFile";
    case "keydir":
      if (second === undefined || third !== undefined) return false;
      return cls === "key" && KEYDIR_NAME_RE.test(second);
    case "data":
      if (cls !== "data") return false;
      if (second === "activity") return third === "events.jsonl";
      if (second === "backgrounds") return third !== undefined && third.endsWith(".jpg") && BG_V_RE.test(third.slice(0, -4));
      if (second === "ideas") {
        if (third === undefined || !third.endsWith(".jsonl")) return false;
        return isSessionName(third.slice(0, -".jsonl".length));
      }
      return false;
    default:
      return false;
  }
}

const jsonlSession = (s: string | undefined): boolean => s !== undefined && s.endsWith(".jsonl") && isSessionName(s.slice(0, -".jsonl".length));

/** queue/<session>.jsonl, queue/archive/<session>/<6+ digits>.jsonl, work/<session>/log.jsonl. */
function isRecordName([top, a, b, c, more]: string[]): boolean {
  if (more !== undefined) return false;
  if (top === "work") return isSessionName(a) && b === "log.jsonl" && c === undefined;
  if (b === undefined) return jsonlSession(a);
  return a === "archive" && isSessionName(b) && c !== undefined && /^[0-9]{6,}\.jsonl$/.test(c);
}

export interface Change { key: string; from: string; to: string }

export interface RewriteResult {
  config: Record<string, unknown>;
  changes: Change[];
  outside: { key: string; value: string }[];
}

// The longest old home whose prefix (exactly, or followed by "/") the value sits under; undefined when none does.
function longestHomeMatch(value: string, oldHomes: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const home of oldHomes) {
    if (value === home || value.startsWith(`${home}/`)) {
      if (best === undefined || home.length > best.length) best = home;
    }
  }
  return best;
}

// Rewrites one absolute-path string value; returns the new value, or undefined when there is no change.
function rewriteValue(value: string, oldHomes: readonly string[], newHome: string): string | undefined {
  const home = longestHomeMatch(value, oldHomes);
  if (home === undefined || home === newHome) return undefined;
  return newHome + value.slice(home.length);
}

export function rewriteConfig(raw: Record<string, unknown>, oldHomes: readonly string[], newHome: string): RewriteResult {
  const changes: Change[] = [];
  const outside: { key: string; value: string }[] = [];

  const walk = (node: unknown, key: string): unknown => {
    if (typeof node === "string") {
      if (key === "sessionPath") {
        // A colon-joined list: every element handled like a value, one Change for the whole string.
        const elements = node.split(":");
        for (const element of elements) {
          // Not changed: an absolute element under no old home is listed per element, anything else is not a path.
          if (element.startsWith("/") && longestHomeMatch(element, oldHomes) === undefined) {
            outside.push({ key, value: element });
          }
        }
        const rewritten = elements.map((element) => {
          const next = rewriteValue(element, oldHomes, newHome);
          return next !== undefined ? next : element;
        });
        const joined = rewritten.join(":");
        if (joined !== node) {
          const from = node;
          changes.push({ key, from, to: joined });
          return joined;
        }
        return node;
      }
      const next = rewriteValue(node, oldHomes, newHome);
      if (next !== undefined) {
        changes.push({ key, from: node, to: next });
        return next;
      }
      if (node.startsWith("/") && longestHomeMatch(node, oldHomes) === undefined) {
        outside.push({ key, value: node });
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, i) => walk(item, `${key}[${i}]`));
    }
    if (node !== null && typeof node === "object") {
      // Object.fromEntries (CreateDataProperty) keeps an own "__proto__" key from a
      // parsed config as an own key, so validateConfig refuses it; a plain out[k] = ...
      // assignment would hit the prototype setter and the key would vanish.
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, key === "" ? k : `${key}.${k}`)]));
    }
    return node;
  };

  const config = walk(raw, "") as Record<string, unknown>;
  return { config, changes, outside };
}

export function keyPathProblem(path: string, homeReal: string): string | undefined {
  if (!path.startsWith("/")) return "not an absolute path";
  if (resolve(path) !== path) return "path is not normalised";
  if (!path.startsWith(`${homeReal}/`)) return "outside the home";
  return undefined;
}

// A key must never land on a file the shell or the session startup reads, and never on a
// hidden path: dotfiles are login-time state (dotfile managers, shell init, agent
// configs), so a key only goes under an explicitly allowed root (the config root) or a
// plain directory. Fixed denylist kept as defence in depth.
const LOGIN_DIRS = [".ssh", ".gnupg", ".bashrc.d", ".profile.d", ".config/autostart", ".config/systemd", ".config/environment.d", ".config/fish"];

export function keyTargetProblem(path: string, homeReal: string, allowUnder: string[]): string | undefined {
  const rel = relative(homeReal, path);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return undefined; // not our walk; keyPathProblem handles it
  const under = allowUnder.some((a) => {
    const r = relative(resolve(a), resolve(path));
    // ".." is the PARENT of the allowed root: outside, not inside it
    return r === "" || (r !== ".." && !r.startsWith("../") && !isAbsolute(r));
  });
  if (!under && rel.split("/").some((c) => c.startsWith(".") && !c.startsWith(".."))) return "names a hidden or login-time path";
  for (const d of LOGIN_DIRS) {
    if (rel === d || rel.startsWith(`${d}/`)) return "names a startup or login file";
  }
  return undefined;
}

// Archive- or config-derived text for the plan output: strip control, separator and
// bidi/zero-width characters (they can hide a path or an error from the owner) and cap
// the length.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

export function safeText(s: string): string {
  const cleaned = s.replace(UNSAFE_TEXT, "?");
  return cleaned.length > 300 ? `${cleaned.slice(0, 300)}…` : cleaned;
}
