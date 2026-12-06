// The palettes are CSS blocks selected by data-palette on <html>. These tests parse app.css (the single source of truth) and hold the contrast rule
// of docs/superpowers/specs/2026-12-03-settings-and-palettes-design.md: graphite and contrast pass everywhere, teal (today's look) has a listed set of exceptions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PALETTE_IDS, PALETTES } from "../../src/shared/settings.ts";
import { blockOf, colorLiterals, contrast, stripComments } from "./colortest.ts";

const css = stripComments(readFileSync(new URL("app.css", import.meta.url), "utf8"));
const block = (selector: string): Map<string, string> => blockOf(css, selector);

const SELECTORS = { teal: ':root, [data-palette="teal"]', graphite: '[data-palette="graphite"]', contrast: '[data-palette="contrast"]' } as const;
type Id = keyof typeof SELECTORS;
const IDS = Object.keys(SELECTORS) as Id[];
const palette = (id: Id) => block(SELECTORS[id]);
const plain = () => block(":root");

const color = (id: Id, name: string): string => {
  const v = palette(id).get(name);
  assert.ok(v !== undefined, `${id} defines ${name}`);
  return v;
};

test("contrast(): the WCAG formula (black on white is 21, equal colours are 1)", () => {
  assert.equal(Math.round(contrast("#000", "#fff")), 21);
  assert.equal(contrast("#123456", "#123456"), 1);
});

test("every palette block defines exactly the variables of the teal block, including the terminal tokens", () => {
  const teal = [...palette("teal").keys()].sort();
  for (const n of ["--ansi-0", "--ansi-15", "--term-cursor", "--term-cursor-accent", "--term-sel", "--backdrop", "--term-bg", "--term-fg", "--ctl", "--bg", "--accent"]) assert.ok(teal.includes(n), n);
  assert.equal(teal.filter((n) => /^--ansi-\d+$/.test(n)).length, 16);
  for (const id of ["graphite", "contrast"] as const) assert.deepEqual([...palette(id).keys()].sort(), teal, id);
});

test("the plain :root keeps the non-colour tokens and no palette colour", () => {
  const p = plain();
  for (const n of ["--sidebar-w", "--tap", "--row-h", "--shadow-1", "--shadow-2", "--font-mono", "--radius", "--space-1", "--fs-md"]) assert.ok(p.has(n), n);
  assert.ok(!p.has("--bg"));
  assert.match(css, /(?:^|\n):root\s*{[^}]*color-scheme:\s*dark/);
  for (const n of palette("teal").keys()) assert.ok(!p.has(n), `${n} belongs to the palette blocks`);
});

test("colorLiterals finds every kind of colour literal and ignores variables, transparent, currentColor and color-mix over variables", () => {
  assert.deepEqual(colorLiterals("a { color: #fff; background: rgb(1 2 3); border-color: oklch(0.5 0.1 20); outline: 1px solid red; fill: hwb(1 2% 3%); }"), ["#fff", "rgb(", "oklch(", "hwb(", "red"]);
  assert.deepEqual(colorLiterals("a { color: var(--fg); background: transparent; border-color: currentColor; box-shadow: 0 0 0 4px color-mix(in srgb, var(--st-wait) 38%, transparent); }"), []);
  assert.deepEqual(colorLiterals(".red-box { color: var(--red); } .grid .black { margin: 0; }"), []);
});

test("no colour literal outside the palette blocks except --shadow-* (variables, transparent, currentColor and color-mix over variables only)", () => {
  let rest = css;
  for (const id of IDS) rest = rest.replace(new RegExp(`(?:^|\\n)${SELECTORS[id].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{[^}]*}`), "\n");
  const noShadow = rest.replace(/--shadow-\d\s*:[^;]*;/g, "");
  assert.deepEqual(colorLiterals(noShadow), []);
});

test("the palettes select on an attribute of any element (a preview can carry its own palette); graphite and contrast come after teal in the cascade", () => {
  assert.match(css, /\[data-palette="graphite"\]\s*{/);
  assert.ok(css.indexOf(SELECTORS.teal) < css.indexOf(SELECTORS.graphite) && css.indexOf(SELECTORS.graphite) < css.indexOf(SELECTORS.contrast));
});

const TEXT = ["--fg", "--muted", "--accent", "--danger"];
const BACKS = ["--bg", "--surface", "--surface-2", "--field", "--hover", "--accent-bg", "--sel", "--banner-bg", "--st-wait-bg", "--st-run-bg", "--st-idle-bg", "--st-end-bg"];
const PAIRS: [string, string][] = [
  ["--on-accent", "--accent"], ["--on-sel", "--sel"], ["--on-danger", "--danger-bg"], ["--banner-fg", "--banner-bg"],
  ["--st-wait", "--st-wait-bg"], ["--st-run", "--st-run-bg"], ["--st-idle", "--st-idle-bg"], ["--st-end", "--st-end-bg"],
  ["--st-wait", "--bg"], ["--st-run", "--bg"], ["--st-idle", "--bg"], ["--st-done", "--bg"], ["--ctl", "--bg"],
];
const allPairs = (): [string, string][] => [...TEXT.flatMap((t) => BACKS.map((b): [string, string] => [t, b])), ...PAIRS];

for (const id of ["graphite", "contrast"] as const) {
  test(`${id}: every text token on every background token, and every paired token, is at least 4.5 : 1`, () => {
    const low = allPairs().map(([t, b]) => [t, b, contrast(color(id, t), color(id, b))] as const).filter(([, , r]) => r < 4.5);
    assert.deepEqual(low.map(([t, b, r]) => `${t} on ${b}: ${r.toFixed(2)}`), []);
  });

  test(`${id}: ANSI 1-7 and 9-15 are at least 4.5 : 1 on the terminal background, bright black (8) at least 2.5 : 1`, () => {
    const bg = color(id, "--term-bg");
    for (let i = 1; i < 16; i++) {
      const r = contrast(color(id, `--ansi-${i}`), bg);
      assert.ok(r >= (i === 8 ? 2.5 : 4.5), `--ansi-${i} on --term-bg is ${r.toFixed(2)}`);
    }
    assert.ok(contrast(color(id, "--term-fg"), bg) >= 4.5);
    assert.ok(contrast(color(id, "--term-cursor"), bg) >= 3);
  });
}

// Teal is today's look and is not retuned: the failures below are known and the ONLY allowed ones, so a new failure still shows.
const TEAL_EXCEPTIONS = new Set(["--hover", "--accent-bg", "--sel", "--banner-bg", "--st-wait-bg", "--st-run-bg", "--st-idle-bg", "--st-end-bg"].map((b) => `--muted on ${b}`));

test("teal: --fg and --accent pass everywhere; the only failures are the listed --muted on tinted backgrounds", () => {
  const failing = allPairs().filter(([t, b]) => contrast(color("teal", t), color("teal", b)) < 4.5).map(([t, b]) => `${t} on ${b}`);
  assert.deepEqual(failing.filter((f) => !TEAL_EXCEPTIONS.has(f)), []);
  for (const e of TEAL_EXCEPTIONS) assert.ok(failing.includes(e), `${e} is listed but passes: shorten the exception list`);
  assert.ok(!failing.some((f) => f.startsWith("--fg ") || f.startsWith("--accent ")));
});

test("teal's terminal colours are exactly xterm's own defaults (teal changes nothing), the legacy ANSI table is exempt from the contrast rule", () => {
  const xterm = ["#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf", "#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec"];
  assert.deepEqual(xterm.map((_, i) => color("teal", `--ansi-${i}`).toLowerCase()), xterm);
  assert.equal(color("teal", "--term-cursor"), "#ffffff");
  assert.equal(color("teal", "--term-cursor-accent"), "#000000");
  assert.equal(color("teal", "--term-sel"), "rgba(255, 255, 255, 0.3)");
});

test("the status-bar colour of each palette is its --bg (what the server renders into the theme-color meta)", () => {
  assert.deepEqual(IDS, [...PALETTE_IDS]);
  for (const id of IDS) assert.equal(color(id, "--bg").toLowerCase(), PALETTES[id].statusBar, id);
});

test("specific tuned values: graphite --muted #9aa5b1, contrast --danger #ff8f8f, cursor accents, scrims", () => {
  assert.equal(color("graphite", "--muted"), "#9aa5b1");
  assert.equal(color("contrast", "--danger"), "#ff8f8f");
  assert.equal(color("graphite", "--term-cursor-accent"), "#111315");
  assert.equal(color("contrast", "--term-cursor-accent"), "#000000");
  assert.equal(color("graphite", "--term-cursor"), "#6cb6ff");
  assert.equal(color("contrast", "--term-cursor"), "#ffd400");
  for (const id of ["graphite", "contrast"] as const) assert.equal(color(id, "--backdrop"), "rgba(0, 0, 0, 0.7)");
});

test("the three palettes really differ (a preview element with its own data-palette shows a different --bg)", () => {
  assert.equal(new Set(IDS.map((id) => color(id, "--bg"))).size, 3);
  assert.equal(new Set(IDS.map((id) => color(id, "--accent"))).size, 3);
});

// Every token of every block against the exact values of the spec (lines 33-35): a value cannot drift to another colour that still passes contrast.
const hex = (v: string) => (/^#[0-9a-f]{3}$/i.test(v) ? `#${[...v.slice(1)].map((c) => c + c).join("")}` : v).toLowerCase();
const tokens = (list: string): Record<string, string> => Object.fromEntries([...list.matchAll(/(--[\w-]+)\s+(#[0-9a-fA-F]{3,6})/g)].map((m) => [m[1], hex(m[2])]));
const ansiOf = (list: string): Record<string, string> => Object.fromEntries(list.trim().split(/\s+/).map((c, i) => [`--ansi-${i}`, hex(c)]));
const actual = (id: Id): Record<string, string> => Object.fromEntries([...palette(id)].map(([k, v]) => [k, hex(v)]));

const GRAPHITE: Record<string, string> = {
  ...tokens("--bg #111315 --surface #181b1e --surface-2 #1f2327 --field #0d0f10 --hover #262b30 --fg #e3e6ea --muted #9aa5b1 --line #2a2f35 --line-strong #4a525b --accent #6cb6ff --on-accent #06182a --accent-bg #17314d --sel #283a52 --on-sel #eef3f8 --danger #ff8f8f --danger-bg #b32f2f --on-danger #fff --banner-bg #3a2c0a --banner-fg #ffd27a --st-wait #f5a524 --st-wait-bg #3a2d12 --st-run #6cb6ff --st-run-bg #16304d --st-idle #9aa4ad --st-idle-bg #23282d --st-done #56d38f --st-end #56d38f --st-end-bg #143626 --term-bg #111315 --term-fg #e3e6ea --ctl #e879f9"),
  ...ansiOf("#22262a #ff6b6b #56d38f #f2c94c #6cb6ff #d28bf2 #4fd1c5 #e3e6ea #555d66 #ff8f8f #7be6aa #ffe07a #9bcfff #e3adff #7fe4da #ffffff"),
  "--term-cursor": "#6cb6ff", "--term-cursor-accent": "#111315", "--term-sel": "rgba(108, 182, 255, 0.35)", "--backdrop": "rgba(0, 0, 0, 0.7)",
};
const CONTRAST: Record<string, string> = {
  ...tokens("--bg #000 --surface #0a0a0a --surface-2 #141414 --field #000 --hover #222 --fg #fff --muted #c9c9c9 --line #6a6a6a --line-strong #fff --accent #ffd400 --on-accent #000 --accent-bg #3a3000 --sel #003a7a --on-sel #fff --danger #ff8f8f --danger-bg #d00000 --on-danger #fff --banner-bg #4a3b00 --banner-fg #ffe680 --st-wait #ffb000 --st-wait-bg #4a3200 --st-run #4dc3ff --st-run-bg #00324d --st-idle #d0d0d0 --st-idle-bg #262626 --st-done #4dff9a --st-end #4dff9a --st-end-bg #00381d --term-bg #000 --term-fg #fff --ctl #ff5cff"),
  ...ansiOf("#000000 #ff5555 #55ff55 #ffff55 #6aa5ff #ff77ff #55ffff #ffffff #8a8a8a #ff8080 #80ff80 #ffff80 #99c2ff #ff9fff #80ffff #ffffff"),
  "--term-cursor": "#ffd400", "--term-cursor-accent": "#000000", "--term-sel": "rgba(77, 195, 255, 0.45)", "--backdrop": "rgba(0, 0, 0, 0.7)",
};
const TEAL_NEW: Record<string, string> = {
  ...ansiOf("#2e3436 #cc0000 #4e9a06 #c4a000 #3465a4 #75507b #06989a #d3d7cf #555753 #ef2929 #8ae234 #fce94f #729fcf #ad7fa8 #34e2e2 #eeeeec"),
  "--term-cursor": "#ffffff", "--term-cursor-accent": "#000000", "--term-sel": "rgba(255, 255, 255, 0.3)", "--backdrop": "rgba(3, 9, 12, 0.7)", "--ctl": "#e879f9",
};

test("graphite: every token equals the spec's table", () => assert.deepEqual(actual("graphite"), GRAPHITE));
test("contrast: every token equals the spec's table", () => assert.deepEqual(actual("contrast"), CONTRAST));
test("teal: the new tokens (terminal colours, cursor, selection, scrim, --ctl) equal the spec's values", () => {
  const a = actual("teal");
  assert.deepEqual(Object.fromEntries(Object.keys(TEAL_NEW).map((k) => [k, a[k]])), TEAL_NEW);
});

test("wiring pin: every terminal re-themes on a palette change (subscribed in its creation effect, released in the cleanup, style read once per change)", () => {
  const src = readFileSync(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  const create = src.indexOf("made.term.open(el)");
  const sub = src.indexOf("palette.subscribe(");
  const cleanup = src.indexOf("return () => {", sub);
  const off = src.indexOf("paletteSub();", cleanup);
  assert.ok(create > 0 && sub > create, "subscribed after the terminal is opened, in the creation effect");
  assert.ok(off > cleanup && src.indexOf("made.dispose();", cleanup) > off, "released in the effect's cleanup before the terminal is disposed");
  assert.match(src.slice(sub, cleanup), /const cs = getComputedStyle\(document\.documentElement\);[^\n]*options\.theme = termTheme\(/);
});
