// F2: static rules over the sources (ids, no style=, text nodes only) + the pure decisions the dialog is built on (closeOnDone, confirmView) and the team CSS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeOnDone, confirmView } from "./team.ts";

const dir = new URL("./", import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8");
const picker = read("TeamPicker.tsx");
const dialog = read("NewSessionDialog.tsx");
const rawCss = read("app.css");

test("every test id of the picker and the dialog exists", () => {
  for (const id of ["team-job-", "team-touch-", "team-length-", "team-label", "team-role-", "team-reset", "team-picker"]) assert.ok(picker.includes(`"${id}`) || picker.includes(`\`${id}`) || picker.includes(`data-testid="${id}"`), id);
  for (const k of ["new", "feature", "fix", "cleanup", "review"]) assert.ok(picker.includes(`["${k}",`), `job ${k}`);
  for (const k of ["backend", "ui", "data", "security", "deploy"]) assert.ok(picker.includes(`["${k}",`), `touch ${k}`);
  for (const k of ["hours", "days", "several"]) assert.ok(picker.includes(`["${k}",`), `length ${k}`);
  for (const id of ["team-mode-solo", "team-mode-team", "team-confirm", "team-confirm-back", "team-confirm-start", "team-result", "team-open", "team-close"]) assert.ok(dialog.includes(`"${id}"`), id);
});

test("no style attribute, no innerHTML, no browser storage in the picker or the dialog", () => {
  for (const src of [picker, dialog]) {
    assert.doesNotMatch(src, /\sstyle=/);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/);
    assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie/);
  }
});

test("chips are type=button toggles with aria-pressed; an unavailable role is disabled and aria-disabled", () => {
  assert.match(picker, /<button\s+key=\{r\.key\} type="button"[^>]*aria-pressed=/);
  assert.match(picker, /disabled=\{!r\.available\}/);
  assert.match(picker, /aria-disabled=/);
});

test("the catalogue text (key, model, lane) is rendered only as text nodes", () => {
  assert.match(picker, /<span class="team-chip-lane">\{r\.lane\}<\/span>/);
  assert.match(picker, /<span class="team-chip-key">\{r\.key\}<\/span>/);
  assert.match(picker, /\{modelLabel\(r\.model\)\}/);
  assert.doesNotMatch(picker, /(?:aria-label|title|placeholder|alt)=\{r\.(?:lane|key|model)\}/, "never as an attribute value");
});

test("the dialog: catalogue requested in the mount effect, Team choice only for an array catalogue, confirm before onSubmit, formProblems gets the team flag", () => {
  assert.match(dialog, /useEffect\(\(\) => \{[^}]*requestTeamCatalog\(\)/);
  assert.match(dialog, /Array\.isArray\(catalog\) && \(\s*<fieldset/);
  assert.ok(dialog.indexOf("team-confirm") < dialog.indexOf("onSubmit(n, d, r)") || dialog.indexOf("setConfirming(true)") < dialog.indexOf("send(name, dir, roles, wantContainer"));
  assert.match(dialog, /if \(team\) setConfirming\(true\)/);
  assert.match(dialog, /formProblems\(name, dir, existing, team\)/);
  assert.match(dialog, /onClick=\{\(\) => send\(name, dir, roles, wantContainer \? true : undefined\)\}/, "only the confirm button sends a team (with the container choice)");
  assert.match(dialog, /ph === "done" && submitted !== undefined && closeOnDone\(submitted\.roles\)/);
  assert.match(dialog, /location\.hash = sessionHref\(submitted\.name\); onCancel\(\)/, "Solo still navigates and closes");
});

test("closeOnDone / confirmView decide close-or-stay and the count", () => {
  assert.equal(closeOnDone(undefined), true);
  assert.equal(closeOnDone([]), true);
  assert.equal(closeOnDone(["backend"]), false);
  assert.equal(confirmView(["a", "b", "c"], []).agents, 4);
});

test("team CSS: chips and buttons are tap-size, tokens only, no text-overflow, banner present", () => {
  assert.match(rawCss, /\/\* team \*\//);
  const rules = rawCss.slice(rawCss.indexOf("/* team */"));
  assert.match(rules, /\.team-chip\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-choice\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(rules, /\.team-reset\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(rules, /text-overflow/);
});

test("the dialog never adds the guidelines line itself (only teamResultText does, when workers started)", () => {
  assert.doesNotMatch(dialog, /GUIDELINES_LINE|lead-guidelines/);
});

test("'Use this path' resends through resendArgs (roles kept), never a bare send(name, resolved)", () => {
  assert.match(dialog, /resendArgs\(submitted!, to\)/);
  assert.match(dialog, /send\(r\.name, r\.cwd, r\.roles, submitted!\.container\)/);
  assert.doesNotMatch(dialog, /send\(submitted!\.name, resolved\)/);
});

test("team CSS: a role chip never shrinks when the scrolling list is taller than its box (flex: none)", () => {
  const rules = rawCss.slice(rawCss.indexOf("/* team */"));
  assert.match(rules, /\.team-chip\s*{[^}]*flex:\s*none|\.team-chip\s*{[^}]*flex-shrink:\s*0/);
});

test("[lc46 U5] the roles sit in a controlled details fold (open once touched), with a summary; the questions stay fieldsets with the same ids", () => {
  assert.match(picker, /<details class="team-roles-fold" data-testid="team-roles-fold" open=\{open\} onToggle=\{/);
  assert.match(picker, /<summary>\{rolesSummary\(pickedRoles\(state, catalog\)\)\}<\/summary>/);
  assert.match(picker, /const open = manual \?\? state\.touched;/, "the owner's own toggle wins over the default, so a re-render never snaps it shut");
  assert.equal(picker.match(/<fieldset class="team-group">/g)?.length, 3);
  assert.equal(picker.match(/<legend>/g)?.length, 3);
  assert.match(picker, /data-testid="team-reset"/);
  assert.match(picker, /data-testid=\{`team-role-\$\{r\.key\}`\}/);
});

test("[lc46 U5] CSS: the three questions are chip rows (input hidden but focusable), roles fold, history note on its own line on a phone", () => {
  const css = rawCss;
  assert.match(css, /\.team-group\s*{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.team-choice\s*{[^}]*border-radius:\s*var\(--radius-pill\)/);
  assert.match(css, /\.team-choice input\s*{[^}]*position:\s*absolute[^}]*opacity:\s*0/);
  assert.doesNotMatch(css.match(/\.team-choice input\s*{[^}]*}/)?.[0] ?? "", /display:\s*none|visibility:\s*hidden/, "still focusable");
  assert.match(css, /\.team-choice:has\(input:checked\)\s*{[^}]*background:\s*var\(--sel\)/);
  assert.match(css, /\.team-choice:has\(input:focus-visible\)\s*{[^}]*outline/);
  assert.match(css, /\.team-roles-fold summary\s*{[^}]*cursor:\s*pointer/);
  const phone = css.slice(css.lastIndexOf("@media (max-width: 719px) {\n  .scroll-bar"));
  assert.match(phone, /\.scroll-bar\s*{[^}]*flex-wrap:\s*wrap/);
  assert.match(phone, /\.scroll-note\s*{[^}]*flex:\s*1 0 100%[^}]*order:\s*1[^}]*white-space:\s*normal/);
});
