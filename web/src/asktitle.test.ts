// lc67 p5 T7: the browser tab title carries the owner's open asks: "(N) " + the title read once at mount (fake document).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { askTitle, titleWith } from "./asktitle.ts";

const doc = (title = "herdr relay") => ({ title });

test("titleWith: a prefix only above zero; a bad count is no prefix", () => {
  assert.equal(titleWith("herdr relay", 2), "(2) herdr relay");
  for (const n of [0, -1, Number.NaN, 1.5]) assert.equal(titleWith("herdr relay", n), "herdr relay", String(n));
});

test("set: the original is read ONCE; a change of N never double-prefixes; 0 restores", () => {
  const d = doc();
  const t = askTitle(d);
  t.set(0);
  assert.equal(d.title, "herdr relay");
  t.set(2);
  assert.equal(d.title, "(2) herdr relay");
  t.set(3);
  assert.equal(d.title, "(3) herdr relay");
  t.set(3);
  assert.equal(d.title, "(3) herdr relay");
  t.set(0);
  assert.equal(d.title, "herdr relay");
});

test("an original that already carries a prefix (a reload of an old tab) is stripped before it is kept", () => {
  const d = doc("(4) herdr relay");
  const t = askTitle(d);
  t.set(1);
  assert.equal(d.title, "(1) herdr relay");
  t.restore();
  assert.equal(d.title, "herdr relay");
});

test("restore puts the original back, once; a set after a restore reads the title again", () => {
  const d = doc();
  const t = askTitle(d);
  t.set(2);
  t.restore();
  assert.equal(d.title, "herdr relay");
  d.title = "other";
  t.restore(); // nothing kept: leaves the foreign title alone
  assert.equal(d.title, "other");
  t.set(1);
  assert.equal(d.title, "(1) other");
});

test("no document: every call is a no-op", () => {
  const t = askTitle(undefined);
  t.set(3);
  t.restore();
});

test("source: the hook mounts once in the Shell (a null component: the poll does not re-render the Shell), restores on unmount, no timers", () => {
  const shell = readFileSync(new URL("Shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /<AskTitle session=\{ideaSession\} \/>/);
  const c = readFileSync(new URL("AskTitle.tsx", import.meta.url), "utf8");
  assert.match(c, /useAskCount\(session\)/);
  assert.match(c, /useEffect\(\(\) => \(\) => t\.current\.restore\(\), \[\]\)/);
  assert.match(c, /typeof document === "undefined"/);
  assert.doesNotMatch(c, /setTimeout|setInterval/);
});
