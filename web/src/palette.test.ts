// The palettes are CSS blocks selected by data-palette on <html> [lc63 T0b]: light (the default look of the Team room), dark, contrast and auto (light, dark under prefers-color-scheme: dark).
// ONE token set; the terminal tokens (--term-*, --ansi-*) are NOT part of it: they sit in the plain :root block, dark in every palette, with one override for contrast.
// These tests parse the app CSS (cssSource() + the room's stylesheet) and hold the contrast rule: WCAG AA, 4.5 for text and 3.0 for UI (focus ring, state dots).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PALETTE_IDS, PALETTES } from "../../src/shared/settings.ts";
import { blockOf, colorLiterals, contrast, stripComments } from "./colortest.ts";
import { cssSource, roomCssSource } from "./csssource.ts";

const css = stripComments(cssSource());
const roomCss = stripComments(roomCssSource());
const block = (selector: string): Map<string, string> => blockOf(css, selector);

const SELECTORS = { light: ':root, [data-palette="light"], [data-palette="auto"]', dark: '[data-palette="dark"]', contrast: '[data-palette="contrast"]' } as const;
type Id = keyof typeof SELECTORS;
const IDS = Object.keys(SELECTORS) as Id[];
const plain = () => block(":root");

/** `@media (prefers-color-scheme: dark) { [data-palette="auto"] { ... } }` : the nested block is indented, so blockOf (line-start selectors) does not see it. */
const AUTO_MEDIA = /\n@media \(prefers-color-scheme: dark\)\s*{\s*\[data-palette="auto"\]\s*{([^}]*)}\s*}/;
function declarations(body: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of body.split(";")) { const i = d.indexOf(":"); if (i > 0) m.set(d.slice(0, i).trim(), d.slice(i + 1).trim()); }
  return m;
}
const autoDark = (): Map<string, string> => {
  const body = AUTO_MEDIA.exec(css)?.[1];
  assert.ok(body !== undefined, "the auto media block exists with exactly this shape");
  return declarations(body);
};
const palette = (id: Id): Map<string, string> => block(SELECTORS[id]);
const color = (id: Id, name: string): string => {
  const v = palette(id).get(name);
  assert.ok(v !== undefined, `${id} defines ${name}`);
  return v;
};
const isTerm = (n: string): boolean => /^--(?:term-|ansi-)/.test(n);

test("contrast(): the WCAG formula (black on white is 21, equal colours are 1)", () => {
  assert.equal(Math.round(contrast("#000", "#fff")), 21);
  assert.equal(contrast("#123456", "#123456"), 1);
});

test("light, dark, contrast and the auto media block define exactly the same variables, and none of them is a terminal token", () => {
  const light = [...palette("light").keys()].sort();
  for (const n of ["color-scheme", "--bg", "--surface", "--surface-2", "--fg", "--muted", "--faint", "--line", "--accent", "--on-accent", "--accent-bg", "--danger", "--ok", "--warn", "--ctl",
    "--backdrop", "--shadow-1", "--shadow-card", "--chip-ok-bg", "--chip-pause-fg", "--tint-milo", "--tint-rose"]) assert.ok(light.includes(n), n);
  for (const id of ["dark", "contrast"] as const) assert.deepEqual([...palette(id).keys()].sort(), light, id);
  assert.deepEqual([...autoDark().keys()].sort(), light, "auto (dark)");
  assert.deepEqual(light.filter(isTerm), []);
  assert.equal(light.filter((n) => n.startsWith("--tint-")).length, 15, "one tint per persona and spare");
});

test("color-scheme per palette: light, dark, dark; auto is `light dark` and its dark block says dark; the room sets none of its own", () => {
  assert.equal(color("light", "color-scheme"), "light");
  assert.equal(color("dark", "color-scheme"), "dark");
  assert.equal(color("contrast", "color-scheme"), "dark");
  assert.equal(blockOf(css, '[data-palette="auto"]').get("color-scheme"), "light dark");
  assert.equal(autoDark().get("color-scheme"), "dark");
  assert.doesNotMatch(plain().get("color-scheme") ?? "", /./, "the plain :root block sets no color-scheme: the palette decides");
  assert.doesNotMatch(roomCss, /color-scheme\s*:/);
});

test("the auto media block equals the dark block, value for value (no light-dark(): the block is written twice and held equal here)", () => {
  assert.deepEqual([...autoDark()], [...palette("dark")]);
  assert.doesNotMatch(css + roomCss, /light-dark\(/);
});

test("the cascade: light, then auto, then the media block, then dark, then contrast; a preview element can carry any of them", () => {
  const at = (s: string): number => css.indexOf(s);
  const order = [at(SELECTORS.light), at('\n[data-palette="auto"] {'), css.search(AUTO_MEDIA), at(SELECTORS.dark), at(SELECTORS.contrast)];
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), order.join(","));
  assert.ok(palette("light").size > 60);
});

test("the terminal tokens live in the plain :root block (dark in every palette), contrast overrides them, and no palette block holds one", () => {
  const p = plain();
  for (const n of ["--term-bg", "--term-fg", "--term-muted", "--term-cursor", "--term-cursor-accent", "--term-sel", "--term-match", "--term-match-active"]) assert.ok(p.has(n), n);
  assert.equal([...p.keys()].filter((n) => /^--ansi-\d+$/.test(n)).length, 16);
  const over = blockOf(css, ':root[data-palette="contrast"]');
  assert.deepEqual([...over.keys()].sort(), [...p.keys()].filter(isTerm).sort(), "the contrast override has the same terminal keys");
  for (const id of IDS) assert.deepEqual([...palette(id).keys()].filter(isTerm), [], id);
  assert.equal(p.get("--term-bg"), "#101319");
  assert.equal(over.get("--term-bg"), "#000000");
});

test("the plain :root keeps the non-colour tokens and no palette colour (shadows are colours: they live in the palette blocks)", () => {
  const p = plain();
  for (const n of ["--sidebar-w", "--tap", "--row-h", "--font-ui", "--font-mono", "--radius", "--radius-card", "--radius-hero", "--radius-ctl", "--space-1", "--fs-md", "--ease"]) assert.ok(p.has(n), n);
  assert.ok(!p.has("--bg") && !p.has("--shadow-1"));
  for (const n of palette("light").keys()) assert.ok(!p.has(n), `${n} belongs to the palette blocks`);
  assert.match(p.get("--font-ui") ?? "", /system-ui[^;]*sans-serif$/);
  assert.doesNotMatch(p.get("--font-ui") ?? "", /mono/i, "the UI font is sans");
});

test("colorLiterals finds every kind of colour literal and ignores variables, transparent, currentColor and color-mix over variables", () => {
  assert.deepEqual(colorLiterals("a { color: #fff; background: rgb(1 2 3); border-color: oklch(0.5 0.1 20); outline: 1px solid red; fill: hwb(1 2% 3%); }"), ["#fff", "rgb(", "oklch(", "hwb(", "red"]);
  assert.deepEqual(colorLiterals("a { color: var(--fg); background: transparent; border-color: currentColor; box-shadow: 0 0 0 4px color-mix(in srgb, var(--st-wait) 38%, transparent); }"), []);
  assert.deepEqual(colorLiterals(".red-box { color: var(--red); } .grid .black { margin: 0; }"), []);
  // lc69-t3: a url() is a path, not a colour (the avatar folders teal/coral/lime/indigo), but a real colour next to it or a hex inside it still counts
  assert.deepEqual(colorLiterals("a { mask-image: url(/avatars/teal/indicator.webp); -webkit-mask-image: url(/avatars/coral/indicator.webp); }"), []);
  assert.deepEqual(colorLiterals("a { color: teal; } b { background: red url(/avatars/lime/x.webp); } c { background: url(/x/#fff.png); }"), ["#fff", "teal", "red"]);
});

/** All CSS (the app files and the room's) with the palette blocks and the terminal tokens taken out. */
function withoutPalettes(text: string): string {
  let rest = text.replace(AUTO_MEDIA, "\n");
  for (const sel of [...Object.values(SELECTORS), '[data-palette="auto"]', ':root[data-palette="contrast"]']) rest = rest.replace(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{[^}]*}`), "\n");
  return rest.replace(/--(?:term|ansi)-[\w-]+\s*:[^;]*;/g, "");
}

test("no colour literal in ANY css (the app files and room/room.css) outside the palette blocks and the terminal tokens", () => {
  assert.deepEqual(colorLiterals(withoutPalettes(css)), []);
  assert.deepEqual(colorLiterals(withoutPalettes(roomCss)), []);
  assert.ok(roomCss.length > 5000, "the room stylesheet was read");
});

test("the three palettes really differ (a preview element with its own data-palette shows a different --bg)", () => {
  assert.equal(new Set(IDS.map((id) => color(id, "--bg"))).size, 3);
  assert.equal(new Set(IDS.map((id) => color(id, "--accent"))).size, 3);
  assert.equal(color("light", "--bg"), "#FFFCFA", "light is the room's page colour");
});

const TEXT = ["--fg", "--muted", "--accent", "--danger"];
const BACKS = ["--bg", "--surface", "--surface-2", "--field", "--hover", "--side-bg", "--accent-bg", "--sel", "--banner-bg", "--st-wait-bg", "--st-run-bg", "--st-idle-bg", "--st-end-bg"];
const PAIRS: [string, string][] = [
  ["--on-accent", "--accent"], ["--on-sel", "--sel"], ["--on-danger", "--danger-bg"], ["--banner-fg", "--banner-bg"],
  ["--st-wait", "--st-wait-bg"], ["--st-run", "--st-run-bg"], ["--st-idle", "--st-idle-bg"], ["--st-end", "--st-end-bg"],
  ["--st-wait", "--bg"], ["--st-run", "--bg"], ["--st-idle", "--bg"], ["--st-done", "--bg"], ["--ctl", "--bg"],
  ["--accent-strong", "--accent-bg"], ["--fg", "--tint-milo"], ["--muted", "--tint-milo"],
  ...["ok", "input", "idle", "pause"].map((s): [string, string] => [`--chip-${s}-fg`, `--chip-${s}-bg`]),
];
const allPairs = (): [string, string][] => [...TEXT.flatMap((t) => BACKS.map((b): [string, string] => [t, b])), ...PAIRS];
// UI parts (not text): the focus ring on both surfaces, the state dots, the control frame. 3.0.
const UI: [string, string][] = [["--accent", "--bg"], ["--accent", "--surface"], ["--accent", "--field"], ["--ok", "--surface"], ["--ok", "--bg"], ["--warn", "--surface"], ["--warn", "--bg"], ["--ctl", "--surface"]];

for (const id of IDS) {
  test(`${id}: every text token on every background token, and every paired token (chips included), is at least 4.5 : 1`, () => {
    const low = allPairs().map(([t, b]) => [t, b, contrast(color(id, t), color(id, b))] as const).filter(([, , r]) => r < 4.5);
    assert.deepEqual(low.map(([t, b, r]) => `${t} on ${b}: ${r.toFixed(2)}`), []);
  });

  test(`${id}: the focus ring, the state dots and the control frame are at least 3.0 : 1 on the surfaces they sit on`, () => {
    const low = UI.map(([t, b]) => [t, b, contrast(color(id, t), color(id, b))] as const).filter(([, , r]) => r < 3);
    assert.deepEqual(low.map(([t, b, r]) => `${t} on ${b}: ${r.toFixed(2)}`), []);
  });

  test(`${id}: every persona tint carries --fg and --muted at 4.5 : 1`, () => {
    for (const [n] of [...palette(id)].filter(([k]) => k.startsWith("--tint-"))) {
      assert.ok(contrast(color(id, "--fg"), color(id, n)) >= 4.5, `--fg on ${n}`);
      assert.ok(contrast(color(id, "--muted"), color(id, n)) >= 4.5, `--muted on ${n}`);
    }
  });
}

test("terminals: the fixed ANSI table, the foreground and the cursor read on the terminal background in every palette; the search highlight keeps the text readable and shows against the background", () => {
  const fixed = plain();
  const over = blockOf(css, ':root[data-palette="contrast"]');
  for (const [name, t] of [["fixed", fixed], ["contrast", over]] as const) {
    const bg = t.get("--term-bg") as string;
    for (let i = 1; i < 16; i++) {
      const r = contrast(t.get(`--ansi-${i}`) as string, bg);
      assert.ok(r >= (i === 8 ? 2.5 : 4.5), `${name} --ansi-${i} on --term-bg is ${r.toFixed(2)}`);
    }
    assert.ok(contrast(t.get("--term-fg") as string, bg) >= 4.5, `${name} fg`);
    assert.ok(contrast(t.get("--term-muted") as string, bg) >= 4.5, `${name} muted`);
    assert.ok(contrast(t.get("--term-cursor") as string, bg) >= 3, `${name} cursor`);
    for (const m of ["--term-match", "--term-match-active"]) {
      const v = t.get(m) as string;
      assert.ok(contrast(t.get("--term-fg") as string, v) >= 4.5, `${name} ${m}: the text stays readable on the highlight`);
      assert.ok(contrast(v, bg) >= 3, `${name} ${m} shows against the background`);
      assert.match(v, /^#[0-9A-Fa-f]{6}$/, `${m} is #RRGGBB (the search add-on takes nothing else)`);
    }
  }
});

test("the status-bar colour of each palette is its --bg (what the server renders into the theme-color meta); auto is the light one, with the dark one for the dark meta", () => {
  assert.deepEqual([...PALETTE_IDS].sort(), ["auto", "contrast", "dark", "light"]);
  for (const id of IDS) assert.equal(color(id, "--bg").toLowerCase(), PALETTES[id].statusBar.toLowerCase(), id);
  assert.equal(PALETTES.auto.statusBar.toLowerCase(), color("light", "--bg").toLowerCase());
  assert.equal(PALETTES.auto.statusBarDark?.toLowerCase(), color("dark", "--bg").toLowerCase());
});

test("terminal wiring: termTheme reads only --term-* and --ansi-* (never a page token); the search decorations read --term-match and --term-match-active", () => {
  const term = readFileSync(new URL("term.ts", import.meta.url), "utf8");
  const fn = term.slice(term.indexOf("export function termTheme"), term.indexOf("/** Cols/rows the container would hold"));
  assert.ok(fn.length > 200);
  const reads = [...fn.matchAll(/["'`](--[\w-]+(?:\$\{[^}]*\})?[\w-]*)["'`]/g)].map((m) => m[1]);
  assert.ok(reads.length >= 6, reads.join(","));
  assert.deepEqual(reads.filter((n) => !/^--(?:term-|ansi-)/.test(n)), []);
  const hist = readFileSync(new URL("ScrollHistory.tsx", import.meta.url), "utf8");
  assert.match(hist, /matchBackground:\s*hex\("--term-match"\)/);
  assert.match(hist, /activeMatchBackground:\s*hex\("--term-match-active"\)/);
  assert.doesNotMatch(hist, /hex\("--(?:accent|accent-bg|bg|surface)/);
});

test("the terminal frame and the history overlay are dark in every palette (color-scheme: dark), the gap between cells is the terminal surface", () => {
  assert.match(css, /\.term-frame,\s*\.scroll-overlay\s*{[^}]*color-scheme:\s*dark/);
  assert.match(css, /(?:^|\n)\.main\s*{[^}]*background:\s*var\(--term-bg\)/);
  assert.match(css, /\.frame-hint\s*{[^}]*color:\s*var\(--term-muted\)/);
});

test("the background presets are built from the terminal tokens, not from the page's", () => {
  const presets = css.split("\n").filter((l) => /^\[data-bgp="\d"\]/.test(l));
  assert.equal(presets.length, 4);
  for (const l of presets) assert.doesNotMatch(l, /var\(--(?:accent|fg|bg|surface)(?![\w-])/, l.slice(0, 40));
  const raw = cssSource(); // the end marker is a comment: look in the raw text
  assert.doesNotMatch(raw.slice(raw.indexOf(".main[data-bg] {"), raw.indexOf("/* end backgrounds */")), /var\(--(?:bg|surface|fg|accent)(?![\w-])/);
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

// lc67-c1-t1: the Team Room 2.0 token layer (colours in the palette blocks, scales in the plain :root) and the retuned dark/light palettes.
const STATUS = ["work", "done", "idle", "attn", "err", "pause"];
const NEW_COLOURS = [...STATUS, ...STATUS.map((s) => `${s}-bg`), "attn-strong", "attn-line", "on-attn", "accent-fg", "task-blue", "task-lav", "task-mint", "halo-work", "halo-attn", "live"].map((n) => `--${n}`);

test("the 2.0 colour tokens (status language, accent-fg, task surfaces, halos) exist in light, dark, contrast and the auto media block", () => {
  for (const n of NEW_COLOURS) {
    for (const id of IDS) assert.ok(palette(id).has(n), `${id} defines ${n}`);
    assert.ok(autoDark().has(n), `auto (dark) defines ${n}`);
  }
});

test("the 2.0 scales sit in the plain :root: space 7..12, radii 1..3, type 2xl/3xl, durations 1..3; the old scales stay", () => {
  const p = plain();
  for (let i = 1; i <= 12; i++) assert.ok(p.has(`--space-${i}`), `--space-${i}`);
  for (const n of ["--r-1", "--r-2", "--r-3", "--fs-2xl", "--fs-3xl", "--dur-1", "--dur-2", "--dur-3", "--fs-xs", "--fs-xl", "--radius-card", "--tap"]) assert.ok(p.has(n), n);
  assert.deepEqual(["--r-1", "--r-2", "--r-3"].map((n) => p.get(n)), ["12px", "16px", "22px"]);
  assert.deepEqual(["--dur-1", "--dur-2", "--dur-3"].map((n) => p.get(n)), ["150ms", "220ms", "300ms"]);
  assert.match(p.get("--fs-2xl") ?? "", /rem$/);
  assert.match(p.get("--fs-3xl") ?? "", /rem$/);
  const px = (n: string) => parseInt(p.get(n) ?? "", 10);
  for (let i = 2; i <= 12; i++) assert.ok(px(`--space-${i}`) > px(`--space-${i - 1}`), `--space-${i} grows`);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*{\s*\*\s*{[^}]*transition:\s*none\s*!important/, "reduced motion switches every transition off, the --dur-* ones included");
});

test("the retuned palettes: dark ground #101114 (auto copy too), light ground #FFFCFA, accent #1234ED on light and #8998FF on dark with the right ink", () => {
  assert.equal(color("dark", "--bg"), "#101114");
  assert.equal(autoDark().get("--bg"), "#101114");
  assert.equal(color("light", "--bg"), "#FFFCFA");
  assert.equal(color("light", "--accent"), "#1234ED");
  assert.equal(color("dark", "--accent"), "#8998FF");
  assert.equal(autoDark().get("--accent"), "#8998FF");
  assert.equal(color("dark", "--on-accent"), "#101114");
  assert.equal(color("light", "--on-accent"), "#FFFFFF");
  assert.equal(color("contrast", "--bg"), "#000000", "contrast is unchanged");
  assert.equal(color("contrast", "--accent"), "#FFD400");
});

for (const id of IDS) {
  test(`${id}: the 2.0 status tokens carry their text on their own soft surface, the page and the cards at 4.5 : 1; ink on the strong fills; the dot is 3.0 : 1`, () => {
    const low: string[] = [];
    const need = (t: string, b: string, min: number) => { const r = contrast(color(id, t), color(id, b)); if (r < min) low.push(`${t} on ${b}: ${r.toFixed(2)}`); };
    for (const s of STATUS) for (const b of [`--${s}-bg`, "--bg", "--surface"]) need(`--${s}`, b, 4.5);
    need("--on-attn", "--attn-strong", 4.5);
    need("--attn", "--attn-bg", 4.5);
    need("--accent-fg", "--accent-bg", 4.5);
    need("--accent-fg", "--bg", 4.5);
    for (const t of ["task-blue", "task-lav", "task-mint"]) { need("--fg", `--${t}`, 4.5); need("--muted", `--${t}`, 4.5); }
    need("--live", "--bg", 3);
    need("--attn-strong", "--bg", 1.5); // a fill, not text: it only has to be a visible shape
    assert.deepEqual(low, []);
  });
}

// lc76-p0: provider accents (design E). A logo or a usage ring in this colour is a UI part: 3.0 on the page and on the cards.
const PROVIDERS = ["claude", "ollama", "radius", "openai"];
for (const id of IDS) {
  test(`${id}: every provider accent exists and is at least 3.0 : 1 on --bg and --surface`, () => {
    const low: string[] = [];
    for (const p of PROVIDERS) for (const b of ["--bg", "--surface"]) {
      const r = contrast(color(id, `--prov-${p}`), color(id, b));
      if (r < 3) low.push(`--prov-${p} on ${b}: ${r.toFixed(2)}`);
    }
    assert.deepEqual(low, []);
  });
}
