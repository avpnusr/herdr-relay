// lc77: a deploy reaches an open page by itself. The decision (checkForUpdate) with fake parts; the wiring is tests/e2e/autoupdate.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assetsOf, checkForUpdate, recentTarget, type UpdateDeps } from "./autoupdate.ts";
import { hasDraft, setDraft } from "./composer.ts";
import { trees } from "./store.ts";

const html = (js: string) => `<link rel="icon" href="./icon-192.png"><script type="module" crossorigin src="./assets/${js}"></script><link rel="stylesheet" crossorigin href="./assets/index-a_B-1.css">`;

const run = async (over: { served?: string; missing?: string; busy?: boolean; reloadedFor?: string; pageDown?: boolean; seen?: string; back?: boolean } = {}) => {
  const got: string[] = [];
  const reloads: string[] = [];
  const d: UpdateDeps = {
    running: "assets/index-old.js",
    get: async (url) => {
      got.push(url);
      return { ok: !(over.pageDown && url === "./index.html") && url !== over.missing, text: async () => html(over.served ?? "index-new.js") };
    },
    busy: () => over.busy === true,
    reloadedFor: () => over.reloadedFor ?? null,
    reload: (s) => { reloads.push(s); },
  };
  const seen = await checkForUpdate(d, "seen" in over ? over.seen : "assets/index-new.js", over.back);
  return { got, reloads, seen };
};

test("assetsOf: the built script and style, nothing else", () => {
  assert.deepEqual(assetsOf(html("index-new.js")), ["assets/index-new.js", "assets/index-a_B-1.css"]);
});
test("another script seen before: every file is fetched, then one reload", async () => {
  const r = await run();
  assert.deepEqual(r.got, ["./index.html", "./assets/index-new.js", "./assets/index-a_B-1.css"]);
  assert.deepEqual(r.reloads, ["assets/index-new.js"]);
});
test("seen for the first time: wait for the next check (a deploy may be about to restart), unless the server just came back", async () => {
  const first = await run({ seen: undefined });
  assert.deepEqual(first.reloads, []);
  assert.equal(first.seen, "assets/index-new.js");
  assert.deepEqual((await run({ seen: undefined, back: true })).reloads, ["assets/index-new.js"]);
});
test("no reload: same script, busy user, a file not there yet, page not served, already reloaded for it", async () => {
  for (const over of [{ served: "index-old.js" }, { busy: true }, { missing: "./assets/index-a_B-1.css" }, { pageDown: true }, { reloadedFor: "assets/index-new.js" }]) {
    assert.deepEqual((await run(over)).reloads, [], JSON.stringify(over));
  }
});
test("recentTarget: a reload is not repeated for 10 minutes, then it is", () => {
  assert.equal(recentTarget("assets/index-new.js 1000", 1000 + 599_999), "assets/index-new.js");
  assert.equal(recentTarget("assets/index-new.js 1000", 1000 + 600_000), null);
  assert.equal(recentTarget(null, 5), null);
});
test("hasDraft: unsent text counts, not for a pane that is gone", () => {
  setDraft("s", "w1:p1", "unsent");
  assert.equal(hasDraft(), true, "no tree yet: keep it");
  trees.set(new Map([["s", { instance: "i", panes: {} } as never]]));
  assert.equal(hasDraft(), false);
});
