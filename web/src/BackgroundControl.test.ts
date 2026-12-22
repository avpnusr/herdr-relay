import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BG_DIMS, type Backgrounds, type BgChoice } from "../../src/shared/background.ts";
import { BG_DIM_HELP, BG_DIM_LABELS, BG_LIMIT_TEXT, BG_NOTE, BG_PRESET_NAMES, bgStatusText, chooseKind, choosePreset, currentChoice, defaultDim, dimFor, scopeSessionOf } from "./bgsettings.ts";
import { parseRoute } from "./route.ts";

const V = "0123456789abcdef";
const preset = (id: 1 | 2 | 3 | 4, dim: "subtle" | "medium" | "strong"): BgChoice => ({ kind: "preset", id, dim });
const img: BgChoice = { kind: "image", v: V, dim: "strong" };
const sess = { kind: "session", name: "a" } as const;
const def = { kind: "default" } as const;
const bg = (d: BgChoice, sessions: Record<string, BgChoice> = {}): Backgrounds => ({ default: d, sessions: Object.assign(Object.create(null), sessions) });

test("scopeSessionOf: the session of a session / tab / zoomed pane / legacy / ideas route; none on the home screen and for a hostile hash", () => {
  assert.equal(scopeSessionOf(parseRoute("#/s/alpha")), "alpha");
  assert.equal(scopeSessionOf(parseRoute("#/s/alpha/t/w1%3At1")), "alpha");
  assert.equal(scopeSessionOf(parseRoute("#/s/alpha/t/w1%3At1/p/w1%3Ap2")), "alpha");
  assert.equal(scopeSessionOf(parseRoute("#/usage")), undefined, "a global page has no session [lc67 C2-T1a]");
  assert.equal(scopeSessionOf(parseRoute("#/s/alpha/p/w1%3Ap2")), "alpha");
  assert.equal(scopeSessionOf(parseRoute("#/s/alpha/ideas")), "alpha");
  for (const h of ["", "#/", "#/s/a%2Fb", "#/s/..", "#/attention"]) assert.equal(scopeSessionOf(parseRoute(h)), undefined, h);
});

test("currentChoice: a session's own entry, undefined when it inherits (`constructor` has no entry), the default scope returns the default", () => {
  const b = bg(preset(2, "medium"), { a: img });
  assert.deepEqual(currentChoice(b, sess), img);
  assert.equal(currentChoice(b, { kind: "session", name: "b" }), undefined);
  assert.equal(currentChoice(b, { kind: "session", name: "constructor" }), undefined);
  assert.equal(currentChoice(b, { kind: "session", name: "toString" }), undefined);
  assert.deepEqual(currentChoice(bg(preset(2, "medium"), { constructor: img }), { kind: "session", name: "constructor" }), img);
  assert.deepEqual(currentChoice(b, def), preset(2, "medium"));
});

test("defaultDim: a NEW preset starts subtle (a gradient has little contrast), a NEW picture medium; an existing choice of the same kind keeps its dimming", () => {
  assert.equal(defaultDim("preset"), "subtle");
  assert.equal(defaultDim("image"), "medium");
  assert.equal(dimFor(undefined, "preset"), "subtle");
  assert.equal(dimFor(img, "preset"), "subtle", "from a picture to a preset is a new preset");
  assert.equal(dimFor(preset(1, "strong"), "preset"), "strong");
  assert.equal(dimFor(preset(1, "strong"), "image"), "medium");
  assert.equal(dimFor(img, "image"), "strong");
});

test("chooseKind: session + Use default -> inherit; None is an explicit override (session and default); the default scope has no inherit", () => {
  assert.equal(chooseKind(sess, "inherit", preset(1, "subtle")), "inherit");
  assert.deepEqual(chooseKind(sess, "none", undefined), { kind: "none" });
  assert.deepEqual(chooseKind(def, "none", preset(1, "subtle")), { kind: "none" });
  assert.equal(chooseKind(def, "inherit", undefined), undefined);
});

test("chooseKind: Preset keeps an existing preset (and its dimming), else preset 1 at subtle; My picture keeps a picture (v) and otherwise asks for a file", () => {
  assert.deepEqual(chooseKind(sess, "preset", preset(2, "strong")), preset(2, "strong"));
  assert.deepEqual(chooseKind(sess, "preset", undefined), preset(1, "subtle"));
  assert.deepEqual(chooseKind(sess, "preset", img), preset(1, "subtle"));
  assert.deepEqual(chooseKind(sess, "image", img), img);
  assert.equal(chooseKind(sess, "image", undefined), undefined);
  assert.equal(chooseKind(sess, "image", preset(1, "subtle")), undefined);
});

test("choosePreset: the clicked preset with the kept dimming of a preset, subtle otherwise", () => {
  assert.deepEqual(choosePreset(preset(1, "strong"), 3), preset(3, "strong"));
  assert.deepEqual(choosePreset(undefined, 4), preset(4, "subtle"));
  assert.deepEqual(choosePreset(img, 2), preset(2, "subtle"));
});

const src = readFileSync(new URL("BackgroundControl.tsx", import.meta.url), "utf8");
test("source: no style=, no innerHTML / dangerouslySetInnerHTML, a file input accepting image/*, the device switch and the note text", () => {
  assert.doesNotMatch(src, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
  assert.match(src, /<input ref=\{file\} type="file" class="bg-file" accept="image\/\*"/);
  assert.match(src, /<label class="bg-pick"/, "the file input sits inside its label (safest on iOS, keyboard focusable)");
  assert.match(src, /aria-label="Show backgrounds on this device" aria-pressed=/, "a static accessible name, the state is aria-pressed only");
  assert.match(src, /selectOnArrow=\{false\}/, "arrowing over the choice chips never opens the file picker");
  assert.match(src, /setBgOff\(/);
  assert.match(BG_NOTE, /^High contrast keeps coloured text most readable over a picture\.$/);
  assert.deepEqual(Object.values(BG_PRESET_NAMES), ["Aurora", "Dusk", "Dots", "Waves"]);
});

test("source: the control reads the route (hashchange) and the panel lists a Background section; the module imports background.ts eagerly (the pending registers)", () => {
  assert.match(src, /addEventListener\("hashchange"/);
  assert.match(src, /from "\.\/background\.ts"/);
  const panel = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /\{ id: "background", title: "Background", rows: \[\{ id: "bg", title: "Behind the terminals", Control: BackgroundControl \}\] \}/);
  assert.match(panel, /^import \{ BackgroundControl \} from "\.\/BackgroundControl\.tsx";$/m);
});

test("source: ChipGroup lives in its own module, used by SettingsPanel and BackgroundControl (no second copy); arrows only move the focus when selectOnArrow is false", () => {
  const panel = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");
  const chips = readFileSync(new URL("ChipGroup.tsx", import.meta.url), "utf8");
  assert.match(panel, /import \{ ChipGroup \} from "\.\/ChipGroup\.tsx";/);
  assert.doesNotMatch(panel, /function ChipGroup/);
  assert.doesNotMatch(src, /function Chips\b/);
  assert.match(src, /import \{ ChipGroup \} from "\.\/ChipGroup\.tsx";/);
  assert.match(chips, /if \(selectOnArrow\) choose\(ids\[next\]\); else chips\.current\.get\(ids\[next\]\)\?\.focus\(\);/);
});

test("rapid taps: every chip group of the control moves the focus only on arrows (3 puts in a second would hit the 2/s settings limit); a `limit` error reads as plain prose", () => {
  assert.equal(src.match(/selectOnArrow=\{false\}/g)?.length, 3, "scope, kind and dimming groups");
  assert.equal(bgStatusText("Could not save the background (limit)."), BG_LIMIT_TEXT);
  assert.match(BG_LIMIT_TEXT, /^Too many changes at once\. Wait a second and try again\.$/);
  assert.equal(bgStatusText("Could not save the background (bad_request)."), "Could not save the background (bad_request).");
  assert.equal(bgStatusText(undefined), "");
  assert.match(src, /bgStatusText\(st\.text\)/, "the component shows the mapped text");
});

test("the picture-strength labels read in the order of how visible the picture is (the stored dimming is the inverse)", () => {
  // subtle dimming = the veil covers least = the picture is strongest; chips run left to right Strong, Medium, Faint
  assert.deepEqual(BG_DIMS.map((d) => BG_DIM_LABELS[d]), ["Strong", "Medium", "Faint"]);
  assert.match(BG_DIM_HELP, /how visible the picture/i);
});

test("scopeSessionOf: the timeline has no session (no session chip in Settings > Background)", () => {
  assert.equal(scopeSessionOf(parseRoute("#/timeline")), undefined);
});
