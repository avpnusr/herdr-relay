// lc67 D9: fit fixes found in the pictures at 768 px and 390 px (a clipped usage chip, a clipped briefing title, a wrapped "Your team" heading beside the pill).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../colortest.ts";
import { cssFile } from "../csssource.ts";

const team = stripComments(readFileSync(new URL("room-team.css", import.meta.url), "utf8"));
const shell = stripComments(cssFile("shell.css"));
const media = (css: string, q: string): string => [...css.matchAll(new RegExp(`@media ${q.replace(/[()]/g, "\\$&")}\\s*{([\\s\\S]*?)\\n}`, "g"))].map((m) => m[1]).join("\n");

test("top bar: between 720 and 1439 px the search is an icon, so a usage ring keeps its percentage", () => {
  const m = media(shell, "(min-width: 720px) and (max-width: 1439px)");
  assert.match(m, /\.top-search\s*{[^}]*min-width:\s*2\.25rem;[^}]*padding:\s*0;[^}]*justify-content:\s*center/);
  assert.match(m, /\.top-search-t, \.top-search-k\s*{\s*display:\s*none;/);
  assert.match(shell, /(?:^|\n)\.ring-w\s*{[^}]*flex:\s*none;/, "a ring is never squeezed; the usage block wraps instead");
});

test("briefing: narrower than 1181 px the portrait is smaller and the title may take 4 lines (a result title was cut at 'pas…')", () => {
  const m = media(stripComments(readFileSync(new URL("room-brief.css", import.meta.url), "utf8")), "(max-width: 1180px)");
  assert.match(m, /\.r-brief\s*{[^}]*gap:\s*var\(--space-4\)/);
  assert.match(m, /\.r-brief-av \.r-av\s*{\s*width:\s*72px;\s*height:\s*72px;/);
  assert.match(m, /\.r-brief-t\s*{\s*-webkit-line-clamp:\s*4;/);
});

test("Your team header: on a phone the pill joins the heading's row and the row is tall enough for it: no row appears or disappears with the pill [lc67 FX4 N2]", () => {
  const m = media(team, "(max-width: 719px)");
  assert.match(m, /\.r-sec\s*{[^}]*min-height:\s*2\.75rem;[^}]*align-items:\s*center;/);
  assert.doesNotMatch(m, /\.r-updates\s*{[^}]*flex:\s*1 0 100%/, "no full-width row for the pill");
  assert.doesNotMatch(m, /\.r-updates button\s*{[^}]*width:\s*100%/);
});
