// [lc59 F2 -> lc63 T6] The Classic queue page is gone: the room's queue (room/RoomQueue.tsx) is the only queue view. Source-text pins of the removal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { stripComments } from "./colortest.ts";
import { cssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const strip = read("TabStrip.tsx");
const shell = read("Shell.tsx");
const css = stripComments(cssSource());

test("TabStrip has no Queue chip (the sidebar's Worker queue entry replaced it) [lc63 T1a-5]", () => {
  assert.doesNotMatch(strip, /queue-chip|queueHref|queue\?:/);
  assert.doesNotMatch(strip, /\sstyle=/);
});

test("QueuePage.tsx is deleted; the Shell neither imports nor renders it, and has no `queue` page kind or selection flag", () => {
  assert.equal(existsSync(new URL("./QueuePage.tsx", import.meta.url)), false);
  assert.doesNotMatch(shell, /QueuePage|resolved\.kind === "queue"|sel\.queue\b/);
  assert.match(shell, /startQueue\(ideaSession\)/, "the ONE queue loop stays: the room and the sidebar badge read it");
});

test("the app CSS has no .queue-chip and no Classic queue page rule (.queue-page, .queue-worker...) any more; the room's own .r-q-* rules are separate", () => {
  assert.doesNotMatch(css, /queue-chip/);
  assert.doesNotMatch(css, /\.queue-(page|worker|message|note|held|warning|running|more|done|empty|list|task|age)\b/);
});
