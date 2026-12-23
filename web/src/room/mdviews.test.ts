// [lc65 M3] Every view that shows agent text renders it through <Markdown> (elements and text nodes only, so `**bold**` becomes <strong> and `<img onerror>` stays text; see markdown.test.ts),
// and the one-line previews (card lines, the hero headline) go through mdPlain. No DOM in the repo's tests: the views are pinned as source, the pure parts are called.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lineOf } from "./cardlines.ts";
import { hasQuestion, questionOf } from "./roomview.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

const SITES: ReadonlyArray<[string, string, RegExp]> = [
  ["MessagesView.tsx", "the message body", /id=\{`r-mv-t-\$\{i\}`\}[^>]*><Markdown text=\{r\.text\} truncated=\{r\.truncated\} links=\{open\} \/><\/div>/],
  ["ConversationView.tsx", "the bubble", /\{it\.text !== "" && <Markdown text=\{it\.text\} copy truncated=\{it\.truncated\} \/>\}\s*\n\s*\{it\.truncated && <small class="r-conv-note">… \(cut\)<\/small>\}/],
  ["ConversationView.tsx", "the message body between agents", /<Markdown text=\{text\} copy=\{!long \|\| open\} truncated=\{truncated\} links=\{!long \|\| open\} \/>/],
  ["ConversationView.tsx", "the echo of a sent prompt", /<Markdown text=\{e\.text\} \/>/],
  ["AgentDrawer.tsx", "the last message", /id="r-drawer-last"><Markdown text=\{open \? lastView\.full : lastView\.text\} links=\{open \|\| lastView\.fits\} \/><\/div>/],
  ["OverviewTab.tsx", "an assignment message line (the ellipsis stays in the markdown text)", /id=\{id\}[^>]*><Markdown text=\{m\.truncated \? clipEnd\(m\.full\) : m\.full\} links=\{open \|\| fits\} \/><\/div>/],
  ["AttentionCard.tsx", "the hero's context, open", /id="r-hero-rest">\{openText \? <Markdown text=\{v\.rest\} \/> : mdPlain\(v\.rest\)\}<\/div>/],
  ["../ReplyDialog.tsx", "the expanded last message", /aria-label="Full last message"><Markdown text=\{lastView\.full\} links=\{false\} \/><\/div>/],
  ["../ReplyDialog.tsx", "the scrollable last message", /aria-label="Last message, scrollable"><Markdown text=\{lastView\.text\} links=\{false\} \/><\/div>/],
];
for (const [file, what, re] of SITES) {
  test(`${file}: ${what} is a <Markdown>`, () => {
    const src = read(file);
    assert.match(src, /import \{ Markdown \} from "\.{1,2}\/Markdown\.tsx";/);
    assert.match(src, re);
  });
}

test("P1 folded boxes turn links off: every clipped site uses its open condition; AgentDrawer gives is-open the same condition", () => {
  assert.match(read("AgentDrawer.tsx"), /class=\{`r-dmsg-text\$\{open \|\| lastView\.fits \? " is-open" : ""\}`\}/);
  assert.match(read("MessagesView.tsx"), /const open = expanded \|\| fits;/);
  assert.match(read("ConversationView.tsx"), /const long = text\.length > LONG_UNITS \|\| text\.split\("\\n"\)\.length > LONG_LINES;/);
  assert.match(read("OverviewTab.tsx"), /const open = expanded && !fits;/);
  for (const s of ["MessagesView.tsx", "ConversationView.tsx", "OverviewTab.tsx", "AgentDrawer.tsx", "../ReplyDialog.tsx"]) {
    assert.match(read(s), /<Markdown [^>]*links=\{/, s);
  }
});

test("the wrappers keep their own box: id, aria and tabindex stay (the Reply dialog region is still focusable)", () => {
  const r = read("../ReplyDialog.tsx");
  assert.match(r, /id="reply-last-text" data-testid="reply-last-text" dir="auto" tabindex=\{0\} role="region" aria-label="Full last message"/);
  assert.match(r, /id="reply-last-text" data-testid="reply-last-text" dir="auto" tabindex=\{0\} role="region" aria-label="Last message, scrollable"/);
});

test("a card line and the hero headline carry no markdown marks (mdPlain); hostile text stays text", () => {
  assert.equal(lineOf("**Done**: see `npm test` and [docs](http://x)"), "Done: see npm test and docs (http://x/)");
  assert.equal(lineOf("# Plan\n\n- one\n- two"), "Plan one two");
  assert.equal(lineOf("```\nrm -rf /\n```"), "rm -rf /");
  assert.equal(lineOf("<img src=x onerror=1>"), "<img src=x onerror=1>");
  assert.equal(questionOf("intro\n\n**Shall I deploy it?**").headline, "Shall I deploy it?");
  assert.equal(questionOf("`a`\n\n_two_\nlines").headline, "two lines");
  assert.equal(questionOf("**Shall I deploy it?**\n\nthanks").headline, "Shall I deploy it?", "a bold question still counts as the question");
  assert.equal(hasQuestion("**Shall I deploy it?**\n\nthanks"), true);
});
