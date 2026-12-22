// F2: static rules over the sources (ids, no style=, text nodes only) + the pure decisions the dialog is built on (closeOnDone, confirmView) and the team CSS (picker rewritten in lc51 T7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeOnDone, confirmView } from "./team.ts";
import { cssSource } from "./csssource.ts";

const dir = new URL("./", import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8");
const picker = read("TeamPicker.tsx");
const dialog = read("NewSessionDialog.tsx");
const rawCss = cssSource();

test("every test id of the picker and the dialog exists; the old question / fold ids are gone [lc51 T7]", () => {
  for (const id of ["team-picker", "team-status", "team-model-lead"]) assert.ok(picker.includes(`"${id}"`), id);
  for (const id of ["team-preset-", "team-role-", "team-model-"]) assert.ok(picker.includes(`\`${id}$`), id);
  for (const id of ["team-mode-solo", "team-mode-team", "team-confirm", "team-confirm-back", "team-confirm-start", "team-result", "team-open", "team-close"]) assert.ok(dialog.includes(`"${id}"`), id);
  for (const id of ["team-job-", "team-touch-", "team-length-", "team-label", "team-reset", "team-roles-fold"]) assert.ok(!picker.includes(id), `${id} is gone`);
  assert.doesNotMatch(picker, /teamsuggest|setAnswers|resetToSuggestion|rolesSummary|labelLines/);
});

test("no style attribute, no innerHTML, no browser storage in the picker or the dialog", () => {
  for (const src of [picker, dialog]) {
    assert.doesNotMatch(src, /\sstyle=/);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/);
    assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie/);
  }
});

test("[lc51 T7] three preset buttons with aria-pressed from presetOf; a click applies the preset", () => {
  assert.match(picker, /\(\["small", "Small"\], \["medium", "Medium"\], \["full", "Full"\]\)|\["small", "Small"\]/);
  assert.match(picker, /<button\s+key=\{id\} type="button"[^>]*data-testid=\{`team-preset-\$\{id\}`\}[^>]*aria-pressed=\{preset === id \? "true" : "false"\}/);
  assert.match(picker, /onClick=\{\(\) => onChange\(applyPreset\(id, catalog\)\)\}/);
  assert.match(picker, /const preset = presetOf\(state, catalog\);/);
});

test("[lc51 T7] one checkbox row per catalogue role; an unavailable role is disabled and says why", () => {
  assert.match(picker, /<input type="checkbox" data-testid=\{`team-role-\$\{r\.key\}`\} checked=\{on\} disabled=\{!r\.available\}/);
  assert.match(picker, /onChange=\{\(\) => onChange\(toggleRole\(state, r\.key, catalog\)\)\}/);
  assert.match(picker, /\{!r\.available && <span class="team-row-note">not available on this server<\/span>\}/);
  assert.match(picker, /const on = state\.selected\.includes\(r\.key\) && r\.available;/);
});

test("[lc51 T7] model menus: a <select> per role (disabled while unchecked) and for the lead, only when the server offered models; labelled; the default is marked", () => {
  assert.match(picker, /const menus = models !== undefined && models\.length > 0;/);
  assert.match(picker, /\{menus && \(\s*<select[^>]*data-testid=\{`team-model-\$\{r\.key\}`\}[^>]*aria-label=\{`Model for \$\{roleLabel\(r\.key\)\}`\}[^>]*disabled=\{!on\}/);
  assert.match(picker, /\{menus && lead !== undefined && \(\s*<div class="team-row team-row-lead">/);
  assert.match(picker, /data-testid="team-model-lead" aria-label="Model for the lead"/);
  assert.match(picker, /setModel\(state, r\.key, \(e\.target as HTMLSelectElement\)\.value, defs\)/);
  assert.match(picker, /setModel\(state, "lead", \(e\.target as HTMLSelectElement\)\.value, defs\)/);
  assert.match(picker, /\{m\}\{m === def \? " \(default\)" : ""\}/, "the default option says so");
  assert.match(picker, /const options = \(def: string \| undefined\) => modelOptions\(def, list\);/, "the default first, once: modelOptions (team.test.ts)");
});

test("[lc51 T7] team-status: Solo / the preset name / Custom, plus what a preset skipped; all text nodes", () => {
  assert.match(picker, /data-testid="team-status" role="status"/);
  assert.match(picker, /"Custom"/);
  assert.match(picker, /skippedByPreset\(preset, catalog\)/);
  assert.match(picker, /Solo/);
});

test("the catalogue text (key, lane) and model ids are rendered only as text nodes", () => {
  assert.match(picker, /<span class="team-row-lane">\{r\.lane\}<\/span>/);
  assert.match(picker, /<span class="team-row-name">\{roleLabel\(r\.key\)\}<\/span>/);
  assert.doesNotMatch(picker, /(?:title|placeholder|alt)=\{r\.(?:lane|key|model)\}/, "never as an attribute value");
});

test("the dialog: catalogue requested in the mount effect, Team choice only for an array catalogue, confirm before onSubmit, formProblems gets the team flag", () => {
  assert.match(dialog, /useEffect\(\(\) => \{[^}]*requestTeamCatalog\(\)/);
  assert.match(dialog, /Array\.isArray\(catalog\) && \(\s*<fieldset/);
  assert.ok(dialog.indexOf("team-confirm") < dialog.indexOf("onSubmit(n, d, r)") || dialog.indexOf("setConfirming(true)") < dialog.indexOf("send(name, dir, roles, wantContainer"));
  assert.match(dialog, /if \(team\) setConfirming\(true\)/);
  assert.match(dialog, /formProblems\(name, dir, existing, team\)/);
  assert.match(dialog, /onClick=\{\(\) => send\(name, dir, roles, wantContainer \? true : undefined, models\)\}/, "only the confirm button sends a team (with the container choice and the models)");
  assert.match(dialog, /ph === "done" && submitted !== undefined && closeOnDone\(submitted\.roles\)/);
  assert.match(dialog, /location\.hash = sessionHref\(submitted\.name\); onCancel\(\)/, "Solo still navigates and closes");
});

test("closeOnDone / confirmView decide close-or-stay and the count", () => {
  assert.equal(closeOnDone(undefined), true);
  assert.equal(closeOnDone([]), true);
  assert.equal(closeOnDone(["backend"]), false);
  assert.equal(confirmView(["a", "b", "c"], undefined, []).agents, 4);
});

test("team CSS [lc51 T7]: rows, presets, selects and the confirm list are tap-size, tokens only, no text-overflow, no nested scroll box", () => {
  assert.match(rawCss, /\/\* team \*\//);
  const rules = rawCss.slice(rawCss.indexOf("/* team */"), rawCss.indexOf("/* ideas */"));
  assert.match(rules, /\.team-preset\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-row\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-model\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-choice\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-preset\[aria-pressed="true"\][^{}]*{[^}]*background:\s*var\(--sel\)/); // [theme-t9] the selector list also carries the :hover form
  assert.match(rules, /\.team-lines\s*{/);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(rules, /text-overflow/);
  assert.doesNotMatch(rules, /overflow-y:\s*auto|max-height/, "the dialog scrolls, not a box inside it");
  for (const gone of ["team-roles-fold", "team-chip", "team-label", "team-reset"]) assert.ok(!rawCss.includes(gone), `${gone} rules are gone`);
});

test("the dialog never adds the guidelines line itself (only teamResultText does, when workers started)", () => {
  assert.doesNotMatch(dialog, /GUIDELINES_LINE|lead-guidelines/);
});

test("'Use this path' resends through resendArgs (roles kept), never a bare send(name, resolved)", () => {
  assert.match(dialog, /resendArgs\(submitted!, to\)/);
  assert.match(dialog, /send\(r\.name, r\.cwd, r\.roles, submitted!\.container, r\.models\)/, "the re-send keeps the models");
  assert.doesNotMatch(dialog, /send\(submitted!\.name, resolved\)/);
});

test("[lc51 T7] phone: a row stacks its menu under the name (no overflow at 390 px), the model id wraps", () => {
  const css = rawCss.slice(rawCss.indexOf("/* team */"), rawCss.indexOf("/* ideas */"));
  assert.match(css, /\.team-row\s*{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.team-model\s*{[^}]*max-width:\s*100%/);
  assert.match(css, /\.team-row-pick\s*{[^}]*flex:\s*1 1 12rem/);
  assert.match(css, /\.team-row-lane, \.team-row-note\s*{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.team-presets\s*{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.team-choice input\s*{[^}]*position:\s*absolute[^}]*opacity:\s*0/, "the mode chips keep their hidden-but-focusable input");
  assert.doesNotMatch(css.match(/\.team-choice input\s*{[^}]*}/)?.[0] ?? "", /display:\s*none|visibility:\s*hidden/);
});

test("[lc51 T6] the dialog: models go out only for a team AND only when the server offered a model list; the confirm screen lists every role with its model", () => {
  assert.match(dialog, /const meta = useSignal\(teamMeta\);/);
  assert.match(dialog, /const listed = teamOn && \(meta\?\.models\.length \?\? 0\) > 0;/, "an empty list (an old server) means no menus and no models");
  assert.match(dialog, /confirmView\(roles, models, catalog \?\? \[\], listed \? meta\?\.lead : undefined\)/);
  assert.match(dialog, /view\.lines\.map\(\(l\) => <li key=\{l\}>\{l\}<\/li>\)/, "the lines are text nodes");
  assert.match(dialog, /models\?: Record<string, string> \}/);
  assert.match(dialog, /<TeamPicker catalog=\{catalog\} state=\{picker\} onChange=\{setPicker\} models=\{menus \? meta!\.models : undefined\} lead=\{menus \? meta!\.lead : undefined\} \/>/);
  assert.doesNotMatch(dialog, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
});

test("[lc76 3c] portraits beside each preset and role, a composition row, friendly role names; the form logic stays in team.ts", () => {
  assert.match(picker, /import \{ Avatar \} from "\.\/room\/Avatar\.tsx"/);
  assert.match(picker, /import \{ roleLabel \} from "\.\/room\/rolelabel\.ts"/);
  assert.doesNotMatch(picker, /import \{[^}]*roleLabel[^}]*\} from "\.\/team\.ts"/);
  assert.match(picker, /data-testid="team-compose"/);
  assert.match(picker, /<Avatar card=\{avatarCard\(r\.key\)\}/);
  assert.ok((picker.match(/<Avatar/g) ?? []).length >= 4, "presets, lead, roles and the composition row have a portrait");
  const rules = rawCss.slice(rawCss.indexOf("/* team picker [lc76 3c]"), rawCss.indexOf("/* end team picker */"));
  assert.match(rules, /\.team-compose\s*{[^}]*display:\s*flex/);
  assert.match(rules, /\.team-row-av\s*{[^}]*flex:\s*none/);
  assert.match(read("team.ts"), /Main developer/, "the confirm wording in team.ts is unchanged");
});
