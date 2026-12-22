// lc67 fx8: the key listener of a modal sits in a LAYOUT effect: it is attached in the same commit as the DOM, so an Escape pressed the moment the drawer is painted already closes it (a deferred useEffect leaves a window of a frame).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("AgentDrawer: the keydown listener is attached in useLayoutEffect, once, with the latest onClose through the ref", () => {
  for (const f of ["AgentDrawer.tsx"]) {
    const src = read(f);
    assert.match(src, /const closeRef = useLatest\(onClose\);[^\n]*\n\s*useLayoutEffect\(\(\) => \{\n\s*const onKey = /, `${f}: attached in a layout effect`);
    assert.match(src, /document\.removeEventListener\("keydown", onKey\);\s*\}, \[\]\);/, `${f}: deps []`);
    assert.doesNotMatch(src, /useEffect\(\(\) => \{\n\s*const onKey/, `${f}: no deferred attach`);
  }
});
