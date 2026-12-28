// [w99197bf0-f1] "Check again by itself": every 10 s while the page is visible, at most 10 minutes.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { startRecheck } from "./recheck.ts";

test("every 10 s while visible, nothing while hidden, over after 10 minutes, stoppable", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let runs = 0, visible = true;
    const stop = startRecheck(() => runs++, () => visible);
    mock.timers.tick(9_999);
    assert.equal(runs, 0);
    mock.timers.tick(1);
    assert.equal(runs, 1);
    visible = false;
    mock.timers.tick(30_000);
    assert.equal(runs, 1);
    visible = true;
    for (let i = 0; i < 100; i++) mock.timers.tick(10_000);
    assert.equal(runs, 1 + 56, "60 ticks in all, three of them hidden");
    stop();
    const again = startRecheck(() => runs++, () => true);
    again();
    mock.timers.tick(60_000);
    assert.equal(runs, 57);
  } finally { mock.timers.reset(); }
});
