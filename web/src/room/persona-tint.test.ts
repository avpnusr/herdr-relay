// Every person has a tint rule in room.css (no style attributes are allowed, so the card colour comes from data-av) [lc62 A5b].
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PERSONAS, SPARES } from "./personas.ts";

const css = readFileSync(new URL("./room.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const base = readFileSync(new URL("../base.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const light = /(?:^|\n):root, \[data-palette="light"\], \[data-palette="auto"\]\s*{([^}]*)}/.exec(base)?.[1] ?? "";

test("every persona and spare has a .r-card[data-av] rule that reads its tint token; the light token is the persona's tint", () => {
  const seen = new Set<string>();
  for (const p of [...PERSONAS, ...SPARES]) {
    if (seen.has(p.file)) continue; // the alias shares a file
    seen.add(p.file);
    assert.match(css, new RegExp(`\\.r-card\\[data-av="${p.file}"\\]\\s*{[^}]*--tint:\\s*var\\(--tint-${p.file}\\)\\s*;`), p.file);
    assert.match(light, new RegExp(`--tint-${p.file}:\\s*${p.tint}\\s*;`, "i"), `${p.file}: light token`);
  }
  assert.equal(seen.size, 15);
});
test("no rule for a file that is not a persona", () => {
  const files = new Set([...PERSONAS, ...SPARES].map((p) => p.file));
  for (const m of css.matchAll(/\.r-card\[data-av="([^"]+)"\]/g)) assert.ok(files.has(m[1]), m[1]);
});
