// lc69-T3: source rules of the layered avatar stylesheet and its three light tokens. CSS cannot be loaded by node: pinned as text, like avatarbadge.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "../colortest.ts";
import { AVATAR_SIZES } from "./avatarart.ts";
import { PERSONAS, SPARES } from "./personas.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = stripComments(read("room-avatar.css"));
const FILES = [...new Set([...PERSONAS, ...SPARES].map((p) => p.file))]; // [lc84] gate shares the lime art

/** The text between the braces that open at `open` (brace matched), and the index after the closing one. */
function block(src: string, open: number): [string, number] {
  let depth = 1, j = open + 1;
  while (j < src.length && depth > 0) { if (src[j] === "{") depth++; else if (src[j] === "}") depth--; j++; }
  return [src.slice(open + 1, j - 1), j];
}
const reduced = ((): string => { const at = css.indexOf("@media (prefers-reduced-motion: reduce)"); return at < 0 ? "" : block(css, css.indexOf("{", at))[0]; })();
const outsideReduced = (): string => { const at = css.indexOf("@media (prefers-reduced-motion: reduce)"); return at < 0 ? css : css.slice(0, at) + css.slice(block(css, css.indexOf("{", at))[1]); };
/** The body of the first rule whose selector list contains `sel` exactly (comma separated). */
function rule(sel: string, src = css): string | undefined {
  for (const m of src.matchAll(/(?:^|[}\s])([^{}@]+)\{([^{}]*)\}/g)) if (m[1].split(",").some((s) => s.trim() === sel)) return m[2];
  return undefined;
}
/** Split a selector list on the commas outside parentheses (`:is(a, b)` is one selector). */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const c of list) { if (c === "(") depth++; else if (c === ")") depth--; if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c; }
  return [...out, cur.trim()].filter(Boolean);
}
/** `css` outside the reduced-motion block with every @keyframes block taken out. */
function plain(): string {
  let src = outsideReduced();
  for (let at = src.indexOf("@keyframes"); at >= 0; at = src.indexOf("@keyframes")) src = src.slice(0, at) + src.slice(block(src, src.indexOf("{", at))[1]);
  return src;
}
const selectors = (): string[] => [...plain().matchAll(/(?:^|[}\s])([^{}@;]+)\{/g)].flatMap((m) => splitTop(m[1]));

test("no colour literal at all: no hex, no rgb(), no named colour (the lights are the --av-lt-* tokens)", () => {
  assert.deepEqual(colorLiterals(css), []);
  assert.doesNotMatch(css, /#|rgb/i);
});

test("every selector starts .r-avl, .r-av.r-avl, .r-avl.r-av or .r-avs-; no [style hook", () => {
  const sels = selectors();
  assert.ok(sels.length > 60, `selectors seen: ${sels.length}`);
  for (const s of sels) assert.match(s, /^\.(?:r-avl|r-av\.r-avl|r-avl\.r-av|r-avs-)/, s);
  assert.doesNotMatch(css, /\[style/);
});

test("!important only inside the prefers-reduced-motion block", () => {
  assert.doesNotMatch(outsideReduced(), /!important/);
  assert.match(reduced, /!important/);
});

test("every @keyframes is r-avl-c-* or r-avl-m-* and declares only opacity, transform, translate, scale", () => {
  let n = 0;
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    n++;
    assert.match(m[1], /^r-avl-[cm]-[a-z0-9-]+$/, m[1]);
    const [body] = block(css, m.index + m[0].length - 1);
    const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map((p) => p[1]);
    assert.ok(props.length > 0, m[1]);
    for (const p of props) assert.match(p, /^(?:opacity|transform|translate|scale)$/, `${m[1]}: ${p}`);
  }
  assert.ok(n >= 20, `keyframes: ${n}`);
  for (const [, name] of css.matchAll(/animation(?:-name)?\s*:\s*([\w-]+)/g)) if (name !== "none") assert.ok(css.includes(`@keyframes ${name}`), `${name} is defined`);
});

test("per person: --mx 30..70 with one decimal; the crew a mask rule (both prefixes) of a file that exists; Milo none", () => {
  for (const f of FILES) {
    const mx = /--mx:\s*(\d\d\.\d)%/.exec(rule(`.r-avl-${f}`) ?? "")?.[1];
    assert.ok(mx !== undefined && +mx >= 30 && +mx <= 70, `${f} --mx ${mx}`);
    const m = rule(`.r-avl-${f} .r-avl-ind`);
    if (f === "milo") { assert.equal(m, undefined); continue; }
    const url = `url(/avatars/${f}/indicator.webp)`;
    assert.ok(m?.includes(`-webkit-mask-image: ${url}`) && m.includes(`; mask-image: ${url}`), `${f} mask`);
    assert.ok(existsSync(new URL(`../../public/avatars/${f}/indicator.webp`, import.meta.url)), `${f} indicator on disk`);
  }
  assert.equal(FILES.length, 15);
});

test("the seven size classes equal AVATAR_SIZES", () => {
  const found = [...css.matchAll(/\.r-avs-(\d+)\s*\{([^}]*)\}/g)];
  assert.deepEqual(found.map((m) => +m[1]), [...AVATAR_SIZES]);
  for (const [, n, body] of found) assert.ok(body.includes(`width: ${n}px`) && body.includes(`height: ${n}px`), n);
});

test("reduced motion: .r-avl, .r-avl * -> animation: none !important, the faces and lights stay (dots lit, waiting tilted, blinks off)", () => {
  assert.match(reduced, /\.r-avl,\s*\.r-avl \*\s*\{[^}]*animation:\s*none !important/);
  assert.match(reduced, /\.r-avl\.l-working \.r-avl-dot[^{]*\{[^}]*opacity:\s*1/);
  assert.match(reduced, /\.r-avl\.l-waiting \.r-avl-rig\s*\{[^}]*rotate\(-10deg\)/);
  assert.match(reduced, /\.r-avl\.l-waiting\.r-avl-milo \.r-avl-rig\s*\{[^}]*rotate\(-11deg\)/);
  assert.match(reduced, /\.r-avl-blink[^{]*\{[^}]*opacity:\s*0/);
  assert.ok(css.trimEnd().endsWith("}") && css.lastIndexOf("@media (prefers-reduced-motion: reduce)") > css.lastIndexOf("@keyframes"), "the block comes after everything else");
});

test("the layered root switches the old loops and the halo filter off (0,3,0 beats room.css)", () => {
  const body = /\.r-avl\.r-av:is\(([^)]*)\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(body, "neutraliser exists");
  for (const s of ["working", "waiting", "input", "idle", "done", "blocked"]) assert.ok(body[1].includes(`.is-${s}`), s);
  assert.match(body[2], /animation:\s*none/);
  assert.match(body[2], /filter:\s*none/);
});

test("every animation is behind .t-live (frame and still never move), the idle ones also behind :not(.is-paused,.is-unknown)", () => {
  let n = 0;
  for (const [, sel, body] of plain().matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?:^|[;\s])animation:\s*(?!none)[a-z]/.test(body)) continue;
    n++;
    assert.match(sel, /\.t-live/, sel.trim());
    if (sel.includes(".l-idle")) assert.ok(sel.includes(":not(.is-paused,.is-unknown)"), `idle ${sel.trim()}`);
  }
  assert.ok(n >= 25, `animated rules: ${n}`);
  assert.match(css, /\.r-avl\.t-live \.r-avl-rig\s*\{[^}]*will-change:\s*transform/);
});

test("the static faces: waiting is tilted (Milo 11 deg), the frame tier shows the dots", () => {
  assert.match(css, /\.r-avl\.l-waiting \.r-avl-rig\s*\{[^}]*rotate\(-10deg\)/);
  assert.match(css, /\.r-avl-milo\.l-waiting \.r-avl-rig\s*\{[^}]*rotate\(-11deg\)/);
  assert.match(css, /\.r-avl\.t-frame \.r-avl-dot,[^{]*\{[^}]*opacity:\s*1/);
  assert.match(css, /\.r-avl-blink\s*\{[^}]*opacity:\s*0/);
});

test("base.css: the four palette blocks (light, dark, auto media, contrast) each define the three light tokens", () => {
  const lines = read("../base.css").split("\n").filter((l) => l.includes("--halo-work:"));
  assert.equal(lines.length, 4);
  for (const l of lines) for (const t of ["work", "attn", "done"]) assert.match(l, new RegExp(`--av-lt-${t}:\\s*#[0-9A-Fa-f]{6};`), t);
  for (const t of ["work", "attn", "done"]) assert.equal(read("../base.css").split(`--av-lt-${t}:`).length - 1, 4, t);
});

test("Milo's rig is as tall as the square root and 125% wide (his 640x512 character fills the canvas height; picture check lc69-T6)", () => {
  assert.match(css, /\.r-avl-milo \.r-avl-rig\s*\{[^}]*inset:\s*0 -12\.5%/);
});

test("one-shots [lc76]: the done bounce only for a change that was seen; a nod and Milo's antenna pulse", () => {
  assert.match(css, /\.r-avl\.t-live\.l-done\.is-just-done \.r-avl-rig\s*{\s*animation:\s*r-avl-c-bounce/);
  assert.doesNotMatch(css, /\.r-avl\.t-live\.l-done \.r-avl-rig/, "a finished card does not bounce at page load");
  assert.match(css, /\.r-avl\.t-live\.is-nod\s*{\s*animation:\s*r-avl-c-nod/);
  assert.match(css, /\.r-avl-milo\.t-live\.is-ping \.r-avl-ant\s*{\s*animation:\s*r-avl-m-ping/);
});
