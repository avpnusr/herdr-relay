// The e2e context choke point: EVERY browser context of the e2e must carry a `storageState`, so it starts with the same login (the login cookie) as every other
// context. There is no UI mode any more [lc63 T6]: the key `hw.ui` is ignored and has no writer.
//
// This test reads the SOURCES (no browser, no app): every browser-context creation in `tests/e2e/*.test.ts` and in the harness must carry a
// `storageState`, otherwise the context would silently start without the login.
//
// The scan skips the comments and the strings (a URL in a string is no comment) and keeps the line numbers (a comment becomes spaces).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const E2E = fileURLToPath(new URL(".", import.meta.url));
const NEEDLE = "new" + "Context("; // spelled in parts: this file must not scan itself

/** The source without its comments and strings (the line numbers stay: every removed character becomes a space). */
function code(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      out += " ".repeat(stop - i);
      i = stop;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) { if (src[j] === "\\") j++; j++; }
      const stop = Math.min(j + 1, src.length);
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Every browser-context creation of a source: a method call (`.` before the name), not a type declaration, with its arguments. */
function creations(src: string): { line: number; args: string }[] {
  const out: { line: number; args: string }[] = [];
  for (let i = src.indexOf(NEEDLE); i !== -1; i = src.indexOf(NEEDLE, i + 1)) {
    if (src[i - 1] !== ".") continue; // a declaration (`name(): Promise<...>`), not a call
    const open = i + NEEDLE.length - 1;
    let depth = 0;
    let j = open;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") { depth--; if (depth === 0) break; }
    }
    if (depth !== 0) continue; // no closing parenthesis: not a call
    if (/^\s*:/.test(src.slice(j + 1))) continue; // a type annotation
    out.push({ line: src.slice(0, i).split("\n").length, args: src.slice(open, j + 1) });
  }
  return out;
}

test("every e2e browser context carries a storageState (the same login)", () => {
  const files = [...readdirSync(E2E).filter((f) => f.endsWith(".test.ts")).map((f) => join(E2E, f)), join(E2E, "harness.ts")];
  const offenders: string[] = [];
  for (const file of files) {
    for (const c of creations(code(readFileSync(file, "utf8")))) {
      if (!c.args.includes("storageState")) offenders.push(`${file}:${c.line}`);
    }
  }
  assert.deepEqual(offenders, [], `these browser contexts carry no storageState (no login cookie, so a different app state):\n${offenders.join("\n")}`);
});
