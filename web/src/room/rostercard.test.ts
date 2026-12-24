// lc67 D4: source pins of the new card (RosterCard, ModelChip, room-team.css, the Roster's rule, the sidebar's extras). No render library in the repo: the sources are read as text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, colorLiterals, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const card = read("RosterCard.tsx");
const chip = read("ModelChip.tsx");
const roster = read("Roster.tsx");
const team = stripComments(read("room-team.css"));
const base = stripComments(read("room.css"));
const rule = (css: string, sel: string): string => { const i = css.indexOf(`${sel} {`); assert.ok(i >= 0, `rule ${sel}`); return css.slice(css.indexOf("{", i) + 1, css.indexOf("}", i)); };

test("RosterCard: the whole card is ONE button with the full label; Message is a SIBLING icon button after it, in the same cell", () => {
  assert.equal(card.match(/<button/g)?.length, 2, "the card button and the Message button, nothing else (the logo button is ProviderLogo)");
  assert.match(card, /<div class="r-cell">\s*<button\s+type="button" class="r-card"/);
  assert.match(card, /aria-label=\{`\$\{card\.label\}, \$\{roleLabel\(card\.roleName \?\? card\.role\)\}, \$\{status\}\. Open details\.`\}/);
  const closeCard = card.indexOf("</button>");
  const msg = card.indexOf('data-testid={`room-card-message-${card.paneId}`}');
  assert.ok(closeCard > 0 && msg > closeCard, "the Message button is after the card button closes (a button may not hold a button)");
  assert.match(card, /canMessage\(card, running\) && \(\s*<button type="button" class="r-card-msg"/);
  assert.match(card, /aria-label=\{`Message \$\{card\.label\}`\}[^\n]*<Icon name="chat" \/><\/button>/);
  assert.doesNotMatch(card, /terminal|Terminal/, "no terminal control on the card");
});
test("RosterCard: ids kept, halo from the card, no avatar badge, text nodes only", () => {
  for (const id of ['data-testid={`room-card-${card.paneId}`}', 'data-testid="card-task"', 'data-testid="card-task-title"', 'data-testid="card-task-src"']) assert.ok(card.includes(id), id);
  assert.match(card, /<Avatar card=\{card\} size=\{112\}/);
  assert.doesNotMatch(card, /badge=|avatarBadge|compact \?/);
  assert.match(card, /<strong dir="auto" data-testid="card-task-title">\{line\.title\}<\/strong>/);
  assert.match(card, /<small class="r-task-src" data-testid="card-task-src" dir="auto">\{line\.sub\}<\/small>/);
  assert.doesNotMatch(card, /style=|innerHTML|dangerouslySetInnerHTML/);
  assert.doesNotMatch(card, /In progress|No assignment known|is-none/);
  assert.match(card, /r-s-\$\{card\.state\}/, "the chip colour keeps its derived state class");
});
test("RosterCard: the sparkline row stays; a paused or noted line is text; nothing recorded = no task box", () => {
  assert.match(card, /<span class="r-act">/);
  assert.match(card, /\{task && <span class=\{`r-task/);
  assert.match(card, /line\.pause !== undefined && <span class="r-pause" data-testid="card-pause" dir="auto">\{line\.pause\}<\/span>/);
  assert.match(card, /line\.note !== undefined && <small class="r-task-note" data-testid="card-task-note" dir="auto">\{line\.note\}<\/small>/);
  assert.match(card, /line\.more !== undefined && <small class="r-task-more"/);
});
test("ModelChip: the title is the full id, the mark only for a known provider, text always", () => {
  assert.match(chip, /modelChip\(model\)/);
  assert.match(chip, /title=\{m\.full\}/);
  assert.match(chip, /m\.provider !== undefined && <ProviderMark provider=\{m\.provider\}/);
  assert.doesNotMatch(chip, /style=|innerHTML/);
  const logo = read("ProviderLogo.tsx");
  assert.match(logo, /<ProviderMark provider=\{facts\.provider\}/);
  assert.doesNotMatch(logo, /style=|innerHTML/);
  assert.match(card, /\{showModels && <ModelLine facts=\{facts\} \/>\}/, "[lc76 L4] a model name only with Show models on");
});
test("Roster: one RosterCard per working card; the brief is passed as `brief`", () => {
  assert.match(roster, /<RosterCard key=\{c\.paneId\} card=\{c\} now=\{now\} running=\{running\} leadName=\{leadName\}[^\n]*brief=\{taskFor\(c\)\}/);
  assert.doesNotMatch(roster, /density|is-dense/);
});
test("Sidebar: the same cards as the room: usage, guard and the room's feed go into cardsFor", () => {
  const side = read("../Sidebar.tsx");
  assert.match(side, /cardsFor\(p\.tree, queue, session, p\.now, \{ timeline, usage: u, guard, last, hidden, \.\.\.\(feed !== undefined \? \{ feed \} : \{\}\) \}\)/);
  assert.match(side, /useSignal\(usage\)/);
  assert.match(side, /useSignal\(quotaGuard\)/);
});
test("room-team.css: the card is laid out here; Message is 44 x 44 and reserves its place; tones on tokens; no dashed box, no density rules left in room.css", () => {
  assert.match(rule(team, ".r-card-msg"), /width:\s*44px;\s*height:\s*44px/);
  assert.match(rule(team, ".r-card-msg"), /position:\s*absolute/);
  assert.match(rule(team, ".r-cell"), /position:\s*relative/);
  for (const tone of ["work", "done", "wait", "attn", "pause", "quiet"]) assert.match(team, new RegExp(`\\.r-task\\.is-${tone}\\s*[,{]`), tone);
  const bg = (sel: string): string | undefined => blockOf(team, sel).get("background");
  assert.equal(bg(".r-task.is-work"), "var(--task-blue)");
  assert.equal(bg(".r-task.is-wait, .r-task.is-pause"), "var(--task-lav)");
  assert.equal(bg(".r-task.is-done"), "var(--task-mint)");
  assert.equal(bg(".r-task.is-attn"), "var(--attn-bg)", "needs-you is the warm attention box, never the blue of work");
  assert.doesNotMatch(team, /!important|style=/);
  assert.deepEqual(colorLiterals(team), []);
  assert.doesNotMatch(base, /\.r-roster\.is-dense|\.r-roster \.r-card|\.r-card-nm|\.r-card \{|\.r-cell \{/, "the replaced card rules are gone from room.css (the drawer keeps `.r-task.is-none`, its own box)");
  assert.doesNotMatch(base, /@container/, "the container-query card layout is replaced by the compact variant");
});
test("room-team.css: clipped, isolated agent text; the phone avatar is 96", () => {
  assert.match(team, /\.r-card \.r-task strong\s*{[^}]*-webkit-line-clamp:\s*2[^}]*unicode-bidi:\s*isolate/);
  assert.match(team, /@media \(max-width: 719px\)\s*{[^@]*\.r-card \.r-av\s*{[^}]*width:\s*96px/);
  assert.match(read("RoomPage.tsx"), /import "\.\/room-team\.css";/);
});
