// [lc59 F2] Source-text checks (tsx cannot load under node) for the Queue chip, the Shell wiring and the CSS; style of ideasview.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "./colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const strip = read("TabStrip.tsx");
const shell = read("Shell.tsx");
const page = read("QueuePage.tsx");
const css = stripComments(read("app.css"));

test("TabStrip renders the Queue chip after the Ideas chip, only when `queue` is given", () => {
  assert.match(strip, /queue\?: \{ session: string; active: boolean \}/);
  assert.match(strip, /import \{[^}]*\bqueueHref\b[^}]*\} from "\.\/route\.ts"/);
  assert.match(strip, /class="ideas-chip"[\s\S]*?\{queue !== undefined && \(?\s*<a class="queue-chip" data-testid="queue-chip" href=\{queueHref\(queue\.session\)\} aria-current=\{queue\.active \? "page" : undefined\}>\s*<span class="queue-chip-label">Queue<\/span>/);
  assert.ok(strip.indexOf('"ideas-chip"') < strip.indexOf('"queue-chip"'));
});

test("Shell passes `queue=` only for a running session, imports QueuePage, renders it, and keeps lastSpace out of the queue view", () => {
  assert.match(shell, /import \{ QueuePage \} from "\.\/QueuePage\.tsx"/);
  assert.match(shell, /<TabStrip [^\n]*queue=\{sel\.session !== undefined && list\.some\(\(s\) => s\.name === sel\.session && s\.state === "running"\) \? \{ session: sel\.session, active: sel\.queue === true \} : undefined\}/);
  assert.match(shell, /resolved\.kind === "queue" \? <QueuePage session=\{resolved\.session\} \/>/);
  assert.match(shell, /if \(!sel\.ideas && !sel\.queue && sel\.session !== undefined/);
});

test("app.css: .queue-chip, its aria-current rule, hidden while a tab is renamed, and a rule inside a @media block", () => {
  assert.match(css, /\.queue-chip\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(css, /\.queue-chip\[aria-current="page"\]\s*{/);
  assert.match(css, /\.tabstrip\.renaming \.queue-chip\s*{\s*display:\s*none;?\s*}/);
  assert.match(css, /@media[^{]*{[^@]*\.queue-chip\s*{[^}]*}/);
});

test("no style attribute in QueuePage.tsx and TabStrip.tsx", () => {
  for (const src of [page, strip]) assert.doesNotMatch(src, /\sstyle=/);
});
