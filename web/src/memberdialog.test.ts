// [lc94-p11a] MemberDialog.tsx, the "+" of My team and their wiring, pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomCssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("MemberDialog.tsx: a labelled modal with the specialists, every field, the shared pickers, and nothing sent to a pane", () => {
  const src = read("MemberDialog.tsx"), fields = read("WorkerFields.tsx");
  assert.match(src, /role="dialog" aria-modal="true" aria-labelledby="member-title" tabIndex=\{-1\} data-testid="member-dialog"/);
  assert.match(src, /<SpecialistPicker /);
  assert.match(src, /<WorkerFields prefix="member" /);
  for (const id of ["name", "role", "description", "text"]) assert.match(fields, new RegExp(`id=\\{\`\\$\\{prefix\}-${id}\`\\}`));
  assert.match(fields, /<AvatarPicker /);
  assert.match(fields, /<ModelButton testid=\{`\$\{prefix\}-model`\}/);
  assert.match(src, /<ModelPicker /);
  assert.match(fields, /Describe this team member's responsibilities, expertise and how they should collaborate with the team\./);
  assert.match(fields, /Role instructions/);
  assert.match(fields, /data-testid=\{`\$\{prefix\}-expand`\} aria-pressed=\{expanded\}/);
  assert.match(src, /<fieldset class="r-md-fields" disabled=\{busy\}>\n                <WorkerFields/, "the form stays mounted while it runs");
  assert.match(src, /role="status"/);
  assert.match(read("memberadd.ts"), /"Joined\. Role instructions were given at start, but could not be confirmed\."/);
  assert.match(src, /a\.confirmed === false \? UNCONFIRMED_TEXT/);
  assert.match(src, /Discard this new member\?/);
  assert.match(src, /lockBehind\(/);
  assert.match(src, /\}, \[phase, confirming\]\);/, "a disabled or removed control never leaves the focus behind the dialog");
  for (const f of ["MemberDialog.tsx", "WorkerFields.tsx", "SpecialistPicker.tsx", "TemplateManager.tsx"]) assert.doesNotMatch(read(f), /sendPrompt|sendQuick|pane\.prompt|\sstyle=|innerHTML|dangerouslySetInnerHTML/, f);
});

test("[lc94-p11b] specialists: radio tiles in three groups with a search from 12; the chip, the restore, the question and the checkbox", () => {
  const picker = read("SpecialistPicker.tsx"), src = read("MemberDialog.tsx");
  for (const t of ["Built-in specialists", "My templates", "Custom worker", "Manage templates", "Read only"]) assert.match(picker, new RegExp(t));
  assert.match(picker, /type="radio" class="sr-only" name="member-template"/);
  assert.match(picker, /SEARCH_FROM = 12/);
  assert.match(picker, /e\.key === "Enter" && from\.tagName === "INPUT"\) e\.preventDefault\(\)/, "choosing with the keyboard never submits the form, and the button still works");
  assert.match(picker, /BUILTINS_WHY_TEXT\[/);
  assert.match(picker, /PERSONAL_WHY_TEXT\[/);
  assert.match(src, /data-testid="member-customized">Customized</);
  assert.match(src, /Restore template instructions/);
  assert.match(src, /Replace your changed instructions\?/);
  assert.match(src, /data-testid="member-ask-keep"[^>]*onClick=\{\(\) => answerReplace\(false\)\}>Keep</);
  assert.match(src, /data-testid="member-ask-replace"[^>]*onClick=\{\(\) => answerReplace\(true\)\}>Replace</);
  assert.match(src, /data-testid="member-save"/);
  assert.match(src, /Save as reusable template/);
});

test("[lc94-p11b] TemplateManager.tsx: create, edit, duplicate, delete with a confirm; a built-in can only be duplicated", () => {
  const src = read("TemplateManager.tsx");
  for (const id of ["template-new", "template-save", "template-cancel", "template-back", "template-keep", "template-delete-yes"]) assert.match(src, new RegExp(`data-testid="${id}"`));
  assert.match(src, /<WorkerFields prefix="template" /);
  const builtins = src.slice(src.indexOf("Built-in specialists"));
  assert.match(builtins, /duplicateDraft/);
  assert.doesNotMatch(builtins.slice(0, builtins.indexOf("</ul>")), /editDraft|askDelete/);
});

test("room-templates.css: part of the room sheets; two columns on a wide window, a horizontal row below", () => {
  const css = read("room/room-templates.css");
  assert.ok(roomCssSource().includes(css));
  assert.match(css, /\.r-tp-row \{[^}]*overflow-x: auto/);
  assert.match(css, /@media \(min-width: 700px\)[\s\S]*\.r-md-cols \{[^}]*grid-template-columns/);
  assert.equal(css.match(/overflow(-y)?: (auto|scroll)/g), null, "the dialog stays the one scroller");
});

test("[lc94-r7fix] MemberDialog.tsx: decisions come from memberadd.ts; Escape closes the picker first; the model problem belongs to its button; the dialog follows its own session", () => {
  const src = read("MemberDialog.tsx");
  assert.match(src, /checkAdd\(a, state, list\)/);
  assert.match(src, /trySubmit\(tree\.instance, state, list\)/);
  assert.doesNotMatch(src, /problemsOf|submitAdd|takenName/);
  assert.match(src, /if \(picking !== undefined\) setPicking\(undefined\);\s*else if \(managing\) templateBack\(\);/);
  assert.match(read("WorkerFields.tsx"), /describedBy=\{shown\("model"\) !== undefined \? `\$\{prefix\}-model-problem` : undefined\}/);
  assert.match(read("ModelPicker.tsx"), /aria-describedby=\{describedBy\}/);
  assert.match(src, /const own = edit\?\.session \?\? a\?\.session;/);
  assert.match(src, /followTree\(own\)/);
  assert.match(src, /if \(up && own !== undefined\) requestMembers\(own\)/);
  assert.match(src, /The first request may still have worked\. Check My team before you add another one\./);
  assert.match(src, /refusalText\(a\.code \?\? "failed", /);
});

test("SidebarTeam.tsx: the + opens the dialog only when manageable is true, else says why; an unfinished add stays visible", () => {
  const src = read("SidebarTeam.tsx");
  assert.match(src, /data-testid="team-add" aria-haspopup="dialog" aria-label="Add team member"/);
  assert.match(src, /if \(manageable === true\)/);
  assert.match(src, /CODE_TEXT\[manageable\]/);
  assert.match(src, /data-testid="team-add-why"/);
  assert.match(src, /data-testid="team-add-pending"/);
});

test("Shell.tsx asks for members.state of the shown session on every (re)connect and hosts the dialog outside the drawer and the More sheet", () => {
  const src = read("Shell.tsx");
  assert.match(src, /useEffect\(\(\) => \{ if \(conn === "up" && ideaSession !== undefined\) requestMembers\(ideaSession\); \}, \[conn, ideaSession\]\);/);
  assert.match(src, /\{\(adds \|\| edits \|\| templatesOnly\) && <MemberDialog \/>\}/);
});

test("room-memberdialog.css: part of the room sheets; full screen on a phone, a sticky footer, one scroller", () => {
  const css = read("room/room-memberdialog.css");
  assert.ok(roomCssSource().includes(css));
  assert.match(css, /\.r-md-foot \{[^}]*position: sticky/);
  assert.match(css, /\.r-md\.dialog \{[^}]*height: 100dvh/);
  assert.equal(css.match(/overflow(-y)?: (auto|scroll)/g), null);
});
