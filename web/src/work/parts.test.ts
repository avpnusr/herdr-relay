// lc98-f0: the source rules of the shared building blocks and the two page shells.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { roomCssSource } from "../csssource.ts";
import { PERSONAS, SPARES } from "../room/personas.ts";

const dir = new URL("./", import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8");
const css = read("work.css").replace(/\/\*[\s\S]*?\*\//g, "");

test("work.css is scanned with the room's stylesheets and its rules stay inside .w-", () => {
  assert.ok(roomCssSource().includes(read("work.css").split("\n")[0]!));
  for (const m of css.matchAll(/(?:^|[{}])\s*([^{}@;]+)\{/g)) for (const s of m[1]!.split(",")) assert.match(s.trim(), /^\.w-/, s);
  assert.doesNotMatch(css, /font-size\s*:[^;}]*\bpx\b/);
  assert.doesNotMatch(css, /!important|@import|url\(/);
});

test("no style attribute and no innerHTML in the work components", () => {
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) assert.doesNotMatch(read(f), /\sstyle=|innerHTML/, f);
});

test("every face has its tint", () => {
  for (const p of [...PERSONAS, ...SPARES]) assert.match(css, new RegExp(`\\.w-face\\[data-av="${p.file}"\\] \\{ --tint: var\\(--tint-${p.file}\\); \\}`), p.file);
});

test("phone: the controls of the blocks are 44px", () => {
  const phone = /@media \(max-width: 719px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(phone, /\.w-choices button \{[^}]*min-height: 2\.75rem/);
  assert.match(phone, /\.w-crumbs a \{[^}]*min-height: 2\.75rem/);
});

test("status is never colour alone, progress is native and hidden when the total is unknown", () => {
  const parts = read("parts.tsx");
  assert.match(parts, /StatusTag\(\{ tone, children \}: \{ tone: StatusTone; children: ComponentChildren \}\)/);
  assert.match(parts, /if \(!\(total > 0\)\) return null;/);
  assert.match(parts, /<progress class="w-track"/);
  assert.match(parts, /aria-pressed=\{/);
});

test("the deliverables library: the way to the queue stays, agent text only as text, nothing invented [lc98-f3]", () => {
  const src = read("LibraryPage.tsx");
  assert.ok(src.includes('testid="deliverables-page"') && src.includes('title="Deliverables"'));
  assert.match(src, /roomQueueHref\(session\)/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|style=|\d+ of \d+|%/);
});

test("the dialog and the viewer: house dialog, one scroll area, agent text only as text or Markdown [lc98-f1a]", () => {
  const dlg = read("AssignmentDialog.tsx"), view = read("DeliverableViewer.tsx");
  assert.match(dlg, /role="dialog" aria-modal="true"/);
  assert.match(dlg, /lockBehind\(root\.current\)/);
  assert.match(dlg, /opener\?\.isConnected \? opener/);
  assert.equal([...css.matchAll(/\.w-dlg[^{]*\{[^}]*overflow-y: auto/g)].length, 1);
  assert.match(view, /<Markdown text=\{text\}/);
  assert.match(view, /target="_blank" rel="noopener noreferrer"/);
  for (const src of [dlg, view]) assert.doesNotMatch(src, /fetch\(|WebSocket|dangerouslySetInnerHTML/);
  assert.doesNotMatch(view, /fileUrl\([^)]*name/);
  assert.match(view, /p\.content\?\.state !== "missing" && <a[^>]*data-testid="deliverable-download"/); // [lc98-f7] no link to a file that is gone
  assert.match(css, /\.w-actions \{ position: sticky; bottom: -2\.5rem;/); // the page's bottom padding, taken back [lc98-f11]
});

test("the mission screens: props only, rows that say whether they are open, a completion that is the owner's statement [lc98-f2a]", () => {
  const list = read("MissionList.tsx"), detail = read("MissionDetail.tsx"), row = read("AssignmentRow.tsx"), editor = read("MissionEditor.tsx"), dialog = read("dialog.tsx");
  for (const src of [list, detail, row, editor, dialog]) assert.doesNotMatch(src, /fetch\(|WebSocket|dangerouslySetInnerHTML|<Markdown/);
  assert.ok(list.includes('testid="missions-page"')); // the id of the shell this replaces
  assert.match(detail, /onLink\(c\.id, true\)/); // R111: an existing assignment can be linked,
  assert.match(row, /onUnlink\(part\.id\)/); // and a wrong link undone
  assert.match(detail, /if \(!active\) \{ setCompleting\(false\); setLinking\(false\); \}/); // no dialog comes back on reopen
  assert.match(row, /<details class="w-more" open=\{usage\}/); // shown open whenever it asks for the cost
  assert.match(row, /aria-expanded=\{open \? "true" : "false"\} aria-controls=\{panel\}/);
  assert.match(detail, /useState<readonly number\[\]>\(\[\]\); \/\/ never pre-ticked/);
  assert.match(dialog, /lockBehind\(root\.current!\)/);
  assert.match(dialog, /opener\?\.isConnected/);
  assert.match(editor, /const \[opened\] = useState\(\(\) => mission\);/); // a newer record must not replace the input
  assert.match(css, /\.w-row-head \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 6\.5rem 10\.5rem;/); // one column for every row's state
});

test("[lc98-f6] what stands beside a row is outside its head button: it can hold a button of its own (the age)", () => {
  const src = read("AssignmentRow.tsx");
  const from = src.indexOf('class="w-row-head"');
  const head = src.slice(from, src.indexOf("</button>", from));
  assert.ok(from > 0 && head.includes("row.title"), "the head button was found");
  assert.doesNotMatch(head, /\{extra\}/);
  assert.match(src, /class="w-row-extra"/);
});

test("[lc98-f6] in the drawer: a row's dialog lies above it, and the drawer goes before the assignment dialog of the shell opens", () => {
  const src = (f: string): string => readFileSync(new URL(`../${f}`, dir), "utf8");
  assert.match(src("room/room-drawer-info.css"), /\.r-drawer ~ \.backdrop\s*\{[^}]*z-index:\s*31/);
  assert.match(src("room/AgentDrawer.tsx"), /useRecords\(session, [\s\S]{0,300}?onClose\)/);
  assert.match(read("useRowActions.tsx"), /o\.leave\(\);\s*queueMicrotask\(\(\) => openAssign\(/);
});

test("every list that draws assignment rows outside the drawer is a size container, so its rows stack by their own width [lc98-f12]", () => {
  const sheets = css + read("../room/room-queue.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const contained = [...sheets.matchAll(/([^{}]+)\{[^}]*container-type:\s*inline-size/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
  const drawer = ["useRecords.tsx", "OverviewTab.tsx", "AgentDrawer.tsx", "AssignmentRow.tsx"]; // the drawer's rows have their own rule
  const lists: string[] = [];
  for (const at of ["./", "../room/", "../"]) for (const f of readdirSync(new URL(at, dir)).filter((n) => n.endsWith(".tsx") && !drawer.includes(n))) {
    const src = read(at + f);
    for (const row of src.matchAll(/<AssignmentRow\b|records\.draw\(/g)) {
      const list = [...src.slice(0, row.index).matchAll(/<ul class="([^"]+)"/g)].at(-1)?.[1];
      assert.ok(list !== undefined, `${f}: rows outside a list`);
      const selector = `.${list!.split(" ").join(".")}`;
      assert.ok(contained.includes(selector), `${f}: ${selector} is not a container`);
      lists.push(selector);
    }
  }
  assert.deepEqual(lists.sort(), [".r-work-list.is-records", ".w-rows"]);
});

test("the mission hero: the records first, the lead's words after them, both sources in one small line [lc98-f12]", () => {
  const hero = /<Hero [^\n]*testid="mission-briefing">([\s\S]*?)<\/Hero>/.exec(read("MissionDetail.tsx"))![1]!;
  assert.ok(hero.indexOf("{m.briefing.records}") >= 0 && hero.indexOf("{m.briefing.records}") < hero.indexOf("{m.briefing.lead}"), "records first");
  assert.equal(hero.match(/<small>/g)?.length, 1);
  assert.match(hero, /From the team's records, then \$\{m\.lead\.name\}'s words/);
});

test("the library offers In review as its own filter, next to what waits for you [lc98-f12]", () => {
  assert.match(read("LibraryPage.tsx"), /const ORDER[^=]*= \["all", "ready", "in_review", /);
});

test("Activity counts the briefing's work as the mission page does [lc98-f12]", () => {
  assert.match(read("ActivityPage.tsx"), /briefingOf\(\{[\s\S]*?\.\.\.openWork\(assignmentsNow\),[\s\S]*?\}\);/);
});

test("\"Review requested.\" is still said when the row no longer needs a review [lc98-f12]", () => {
  // no caller may take the component away with the need: it is told, and stays
  for (const f of ["AssignmentRow.tsx", "DeliverableRoute.tsx"]) assert.match(read(f), /<ReviewRequest [^\n]*needed=\{/, f);
  for (const line of read("AssignmentRow.tsx").split("\n")) assert.doesNotMatch(line.split("<ReviewRequest").slice(0, -1).join(""), /notReviewed|unreviewed/, "the need is a prop, not a guard");
  assert.match(read("ReviewRequest.tsx"), /if \(!needed\) return done \? <p [^>]*data-testid="review-said">\{said\}<\/p> : null;/);
});
