// [lc94-p10a] the avatar picker: the pure helpers, and AvatarPicker.tsx pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { AVATAR_IDS } from "../../src/shared/members.ts";
import { firstUnusedAvatar, usedByText } from "./avatarpicker.ts";
import { roomCssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("usedByText: every member with that face by name; nothing for a free face", () => {
  const used = [{ name: "Ada", avatar: "ada" }, { name: "Kit", avatar: "kit" }, { name: "Nova", avatar: "ada" }] as const;
  assert.equal(usedByText(used, "ada"), "Used by Ada, Nova");
  assert.equal(usedByText(used, "kit"), "Used by Kit");
  assert.equal(usedByText(used, "teal"), undefined);
  assert.equal(usedByText([], "ada"), undefined);
});

test("firstUnusedAvatar: the first of AVATAR_IDS nobody has; the first one when all are taken", () => {
  assert.equal(firstUnusedAvatar([]), AVATAR_IDS[0]);
  assert.equal(firstUnusedAvatar([{ name: "A", avatar: AVATAR_IDS[0] }, { name: "B", avatar: AVATAR_IDS[2] }]), AVATAR_IDS[1]);
  assert.equal(firstUnusedAvatar(AVATAR_IDS.map((avatar) => ({ name: avatar, avatar }))), AVATAR_IDS[0]);
});

test("every face has its art", () => {
  for (const id of AVATAR_IDS) assert.ok(existsSync(new URL(`../public/avatars/${id}.webp`, import.meta.url)), id);
});

test("AvatarPicker.tsx: a fieldset of native radios over all AVATAR_IDS, the art decorative, the face named in text, who uses it in text", () => {
  const src = read("AvatarPicker.tsx");
  assert.match(src, /<fieldset class="r-avpick" data-testid="avatar-picker">\s*<legend>Avatar<\/legend>/);
  assert.match(src, /AVATAR_IDS\.map\(/);
  assert.match(src, /<input type="radio" class="sr-only" name="member-avatar" value=\{id\} checked=\{id === value\} onChange=\{\(\) => onChange\(id\)\} \/>/);
  assert.match(src, /<img src=\{avatarUrl\(\{ file: id \}\)\} alt=""/);
  assert.match(src, /<span class="sr-only">\{id\[0\]!\.toUpperCase\(\) \+ id\.slice\(1\)\}<\/span>/);
  assert.match(src, /usedByText\(used, id\)/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML/);
  assert.match(src, /import "\.\/room\/room-avatarpicker\.css";/);
});

test("room-avatarpicker.css: read by the CSS tests, a tap target per face, the chosen one differs in width (not only colour), a focus ring", () => {
  const css = read("room/room-avatarpicker.css");
  assert.ok(roomCssSource().includes(css));
  assert.match(css, /\.r-avpick-one \{[^}]*min-width: var\(--tap\);[^}]*border: 1px solid/);
  assert.match(css, /\.r-avpick-one:has\(:checked\) \{[^}]*border-width: 3px/);
  assert.match(css, /\.r-avpick-one:has\(:focus-visible\) \{[^}]*outline:/);
});
