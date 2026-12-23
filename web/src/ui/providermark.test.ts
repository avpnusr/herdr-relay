// lc67-c1-t3: ProviderMark. The pure mapping (providermark.ts) is tested for real; the component and ui.css are pinned as source text like the rest of the UI tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "../colortest.ts";
import { MARK_PATHS, providerKey, providerLetter } from "./providermark.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const tsx = read("ProviderMark.tsx");
const ui = stripComments(read("ui.css"));

test("providerKey: Claude, Ollama, OpenAI and Radius ids get their mark, everything else the letter badge", () => {
  for (const id of ["claude-bridge", "claude", "anthropic"]) assert.equal(providerKey(id), "claude", id);
  for (const id of ["ollama-cloud", "ollama"]) assert.equal(providerKey(id), "ollama", id);
  for (const id of ["openai-codex", "openai", "codex"]) assert.equal(providerKey(id), "openai", id);
  assert.equal(providerKey("radius"), "radius");
  for (const id of ["", "claude-bridge-2", "my-ollama", "my-radius", "openai-x", "__proto__", "constructor"]) assert.equal(providerKey(id), "letter", id);
});

test("providerKey ignores case and surrounding spaces", () => {
  assert.equal(providerKey(" Claude-Bridge "), "claude");
  assert.equal(providerKey("OLLAMA"), "ollama");
  assert.equal(providerKey(" Radius "), "radius");
  assert.equal(providerKey("OpenAI-Codex"), "openai");
});

test("providerLetter: the first letter in capitals, or ? when there is none", () => {
  assert.equal(providerLetter("radius"), "R");
  assert.equal(providerLetter("codex"), "C");
  assert.equal(providerLetter("éclair"), "É");
  assert.equal(providerLetter("-x"), "X");
  assert.equal(providerLetter(""), "?");
  assert.equal(providerLetter("42"), "?");
});

const RADIUS = "M0 6h6v18H0zM6 0h18v6H6zM21 6C21 14.284 14.284 21 6 21V15C10.971 15 15 10.971 15 6zM24 19.757 19.757 24 14.272 18.515C15.955 17.4 17.4 15.955 18.515 14.272z";

test("the mark paths: one path const per mark, drawing commands only, six public marks and our own Radius redraw", () => {
  assert.deepEqual(Object.keys(MARK_PATHS).sort(), ["claude", "deepseek", "google", "ollama", "openai", "openrouter", "radius"]);
  for (const id of ["google", "deepseek", "openrouter"]) assert.equal(providerKey(id), id, `${id}: the key only, never a model name`);
  for (const id of ["google-ish", "deepseek-r1", "openrouter/x"]) assert.equal(providerKey(id), "letter", id);
  for (const [n, d] of Object.entries(MARK_PATHS)) {
    assert.match(d, /^[MLHVCSQTAZmlhvcsqtaz0-9 .,-]+$/, n);
    if (n !== "radius") assert.ok(d.length > 300, `${n} is a real logo path`);
  }
  assert.equal(MARK_PATHS.radius, RADIUS, "radius = four filled pieces on the 24 grid, one d");
  assert.ok(RADIUS.length > 100 && RADIUS.length < 400);
  assert.ok(MARK_PATHS.claude.startsWith("m4.7144 15.9555"), "claude = the simple-icons Claude path");
  assert.ok(MARK_PATHS.ollama.startsWith("M16.361 10.26"), "ollama = the simple-icons Ollama path");
  assert.ok(MARK_PATHS.openai.startsWith("M22.2819 9.8211a"), "openai = the simple-icons OpenAI path");
  const src = read("providermark.ts");
  assert.equal((src.match(/^\s+(claude|ollama|openai|radius|google|deepseek|openrouter): "/gm) ?? []).length, 7, "each path is written once");
  const code = src.split("\n").filter((l) => !/^\/\/ (OpenAI path|Google, OpenRouter): simple-icons /.test(l)).join("\n");
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b|rgb\(|style=|fetch\(|http/, "no colour literal, style, fetch or url outside the one licence line");
  assert.match(src, /^\/\/ OpenAI path: simple-icons \d+\.\d+\.\d+, icons\/openai\.svg, CC0-1\.0, copied once/m);
});

test("ProviderMark.tsx: inline svg (viewBox 24, currentColor, aria-hidden), a letter badge otherwise, no img, no fetch, no style, no html injection", () => {
  assert.match(tsx, /viewBox="0 0 24 24"/);
  assert.match(tsx, /fill="currentColor"/);
  assert.equal((tsx.match(/<path /g) ?? []).length, 1, "one <path>");
  assert.match(tsx, /<svg[^>]*aria-hidden="true"/);
  assert.match(tsx, /<span class="ui-mark ui-mark-letter" aria-hidden="true"/);
  assert.match(tsx, /providerKey\(provider\)/);
  assert.match(tsx, /providerLetter\(provider\)/);
  assert.doesNotMatch(tsx, /<img|fetch\(|\sstyle=|innerHTML|href=|xlink/);
  assert.ok(tsx.split("\n").length < 60);
});

test("ProviderMark.tsx: the name is never part of the mark; a title is optional", () => {
  assert.match(tsx, /title\?: string/);
  assert.doesNotMatch(tsx, /aria-label|role=/, "decorative: the provider name stays as text next to it");
  assert.match(tsx, /title !== undefined/);
});

test("ui.css: .ui-mark is a 1rem square on tokens; the letter badge is neutral (idle on idle-bg is AA-checked in ui.test.ts)", () => {
  const mark = /\n\.ui-mark\s*{([^}]*)}/.exec(`\n${ui}`)?.[1] ?? "";
  assert.match(mark, /width:\s*var\(--mark-size,\s*1rem\)/);
  assert.match(mark, /height:\s*var\(--mark-size,\s*1rem\)/);
  assert.match(mark, /flex:\s*none/);
  const letter = /\n\.ui-mark-letter\s*{([^}]*)}/.exec(`\n${ui}`)?.[1] ?? "";
  assert.match(letter, /background:\s*var\(--idle-bg\)/);
  assert.match(letter, /color:\s*var\(--idle\)/);
  assert.match(letter, /font-size:\s*calc\(var\(--mark-size,\s*1rem\)/);
  assert.deepEqual(colorLiterals(`${mark}${letter}`), []);
});
