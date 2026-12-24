// [lc94-p10b] The member controls, pinned as source text (node cannot import .tsx): one action list for the row menu and the drawer, hostile names as text only, nothing sent to a pane.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const FILES = ["SidebarTeam.tsx", "TeamControls.tsx", "MemberMenu.tsx", "MemberEditor.tsx", "room/ModelMismatch.tsx"];

test("text nodes only, no style attribute, no prompt to a pane", () => {
  for (const f of FILES) assert.doesNotMatch(read(f), /sendPrompt|sendQuick|pane\.prompt|\sstyle=|innerHTML|dangerouslySetInnerHTML/, f);
});

test("the sidebar row menu and the drawer's More actions take their items from memberActions", () => {
  assert.match(read("SidebarTeam.tsx"), /memberActions\(e, \{ state, /);
  assert.match(read("room/AgentDrawer.tsx"), /memberActions\(own, \{ state: team, [^}]*drawer: true \}\)/);
  assert.match(read("room/DrawerHeader.tsx"), /team\.actions\.map\(\(a\) => <MenuItem key=\{a\.id\} icon=\{a\.icon\} data-testid=\{`member-menu-\$\{a\.id\}`\}/);
  assert.match(read("MemberMenu.tsx"), /aria-haspopup="menu" aria-expanded=\{open\}/);
});

test("reorder: up and down buttons with a live sentence, a pointer handle only in that mode", () => {
  const side = read("SidebarTeam.tsx"), controls = read("TeamControls.tsx");
  assert.match(side, /aria-live="polite">\{reorder\.live/);
  assert.match(controls, /aria-label=\{`Move \$\{entry\.label\} up`\}/);
  assert.match(side, /\{movable && <span class="side-handle" aria-hidden="true"/);
  assert.match(read("shell.css"), /\.side-handle \{[^}]*touch-action: none/);
});

test("Restart asks first; Keep current is offered only for a member this team manages", () => {
  assert.match(read("TeamControls.tsx"), /data-testid="team-restart-yes"/);
  assert.match(read("room/AgentDrawer.tsx"), /member !== undefined && member\.foreign !== true && changeable\(team\)/);
});

test("the edit dialog says what it cannot change and when a change applies", () => {
  const src = read("MemberEditor.tsx");
  assert.match(src, /lead\.md and are not edited here\. A model change is for this session only\./);
  assert.match(src, /not managed by the team script/);
  assert.match(src, /Applies with <bdi>\{name\}<\/bdi>'s next task\./);
});

test("the touch targets and the \"...\" on touch screens", () => {
  assert.match(read("shell.css"), /@media \(max-width: 719px\), \(pointer: coarse\) \{\s*\.side-more \{ width: 2\.75rem; height: 2\.75rem; opacity: 1; \}/);
});
