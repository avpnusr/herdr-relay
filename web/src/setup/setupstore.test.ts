// [w99197bf0-f1] The wizard's draft: load, save with a revision, old revision, reconnect. Fake socket.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg, type ClientMsg } from "../../../src/shared/protocol.ts";
import type { SetupDraft } from "../../../src/shared/setup.ts";
import { applyServerMsg, resetOnLogout, setConnection, setupHooks } from "../store.ts";
import { createSetupStore, setup } from "./setupstore.ts";

const draft = (over: Partial<SetupDraft> = {}): SetupDraft => ({ v: 1, rev: 3, step: 2, features: ["core"], answers: { port: 8787 }, ...over });
function rig(o: { online?: boolean } = {}) {
  const sent: ClientMsg[] = [];
  const net = { online: o.online ?? true };
  const s = createSetupStore({ send: (m) => { if (net.online) sent.push(m); return net.online; }, answerMs: 1000 });
  const state = (d: SetupDraft | null, installed: SetupDraft["features"] = []) => s.hooks.msg({ t: "setup.state", draft: d, installed });
  const saves = () => sent.filter((m) => m.t === "setup.save") as Extract<ClientMsg, { t: "setup.save" }>[];
  return { s, sent, net, state, saves, view: () => s.view.get() };
}

test("load asks setup.get; the draft is shown as the server has it", () => {
  const r = rig();
  assert.equal(r.view().phase, "loading");
  r.s.load();
  assert.deepEqual(r.sent, [{ t: "setup.get" }]);
  r.state(draft(), ["core"]);
  assert.deepEqual([r.view().phase, r.view().draft, r.view().step, r.view().answers, r.view().installed], ["ready", "open", 2, { port: 8787 }, ["core"]]);
  r.state(draft({ finished: true }));
  assert.equal(r.view().draft, "finished");
  const none = rig();
  none.state(null);
  assert.deepEqual([none.view().draft, none.view().step, none.view().features], ["none", 1, []]);
});

test("load with no answer says so instead of loading for ever; a later answer clears it", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const r = rig();
    r.s.load();
    mock.timers.tick(1000);
    assert.match(r.view().notice!, /No answer/);
    r.state(draft());
    assert.equal(r.view().notice, undefined);
  } finally { mock.timers.reset(); }
});

test("a change is saved with the revision; one save at a time, the next one carries the new revision", async () => {
  const r = rig();
  r.state(draft());
  r.s.update({ step: 3 });
  r.s.update({ answers: { workingDir: "/home/u/projects" } });
  assert.equal(r.saves().length, 1);
  assert.deepEqual(r.saves()[0], { t: "setup.save", rev: 3, step: 3, features: ["core"], answers: { port: 8787 } });
  r.state(draft({ rev: 4, step: 3 }));
  assert.deepEqual(r.saves()[1], { t: "setup.save", rev: 4, step: 3, features: ["core"], answers: { port: 8787, workingDir: "/home/u/projects" } });
  assert.equal(r.view().answers.workingDir, "/home/u/projects", "the older answer did not overwrite the newer edit");
  const done = r.s.flush();
  r.state(draft({ rev: 5, step: 3, answers: { workingDir: "/home/u/projects", port: 8787 } }));
  assert.equal(await done, true);
  assert.equal(r.saves().length, 2);
  for (const m of r.saves()) assert.deepEqual(parseClientMsg(JSON.stringify(m)), m, "the server's strict parser takes it");
});

test("a value the contract refuses is kept on screen and left out of the save; undefined removes an answer", () => {
  const r = rig();
  r.state(draft());
  r.s.update({ answers: { workingDir: "not a path", port: undefined } });
  assert.deepEqual(r.saves()[0]!.answers, {});
  assert.equal(r.view().answers.workingDir, "not a path");
  assert.equal("port" in r.view().answers, false);
});

test("an old revision: the edit is dropped, the newer draft is loaded and shown, and it says so", async () => {
  const r = rig();
  r.state(draft());
  r.s.update({ step: 4 });
  const done = r.s.flush();
  r.s.hooks.msg({ t: "setup.error", code: "rev", ref: "setup.save" });
  assert.equal(await done, false);
  assert.equal(r.sent.at(-1)!.t, "setup.get");
  assert.match(r.view().notice!, /another browser/);
  r.state(draft({ rev: 9, step: 6 }));
  assert.equal(r.view().step, 6);
  assert.match(r.view().notice!, /another browser/, "still said after the reload");
  assert.equal(r.saves().length, 1);
});

test("a refused or unanswered save keeps the edit, says so and can be tried again", async () => {
  const r = rig();
  r.state(draft());
  r.s.update({ step: 4 });
  let done = r.s.flush();
  r.s.hooks.msg({ t: "setup.error", code: "failed", ref: "setup.save" });
  assert.equal(await done, false);
  assert.match(r.view().notice!, /not saved/i);
  assert.equal(r.view().step, 4);
  done = r.s.flush();
  assert.equal(r.saves().length, 2);
  r.state(draft({ rev: 4, step: 4 }));
  assert.equal(await done, true);
  assert.equal(r.view().notice, undefined);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    r.s.update({ step: 5 });
    const late = r.s.flush();
    mock.timers.tick(1000);
    assert.equal(await late, false);
    assert.match(r.view().notice!, /No answer/);
  } finally { mock.timers.reset(); }
});

test("reconnect: an unsaved edit is sent again on the same revision, and dropped with a note on a newer one", async () => {
  const r = rig();
  r.state(draft());
  r.net.online = false;
  r.s.update({ step: 5 });
  assert.equal(await r.s.flush(), false);
  assert.match(r.view().notice!, /Not connected/);
  r.net.online = true;
  r.state(draft()); // the answer to the reconnect's setup.get
  assert.deepEqual([r.saves().length, r.saves()[0]!.step, r.view().step], [1, 5, 5]);
  r.s.hooks.down(); // the socket drops before the answer
  r.state(draft({ rev: 4, step: 5 })); // the save had arrived
  assert.deepEqual([r.view().step, r.view().notice, r.saves().length], [5, undefined, 1]);
  r.s.update({ step: 6 });
  r.s.hooks.down();
  r.state(draft({ rev: 8, step: 1 }));
  assert.equal(r.view().step, 1);
  assert.match(r.view().notice!, /another browser/);
});

test("other answers are kept for the step pages; a malformed one is dropped; logout forgets all", () => {
  const r = rig();
  r.s.hooks.msg({ t: "setup.check", items: [{ id: "a", state: "ok", text: "fine" }] });
  r.s.hooks.msg({ t: "setup.check", items: [{ id: "a", state: "great" as "ok", text: "no" }] });
  r.s.hooks.msg({ t: "setup.error", code: "busy", ref: "setup.apply" });
  assert.equal(r.s.answers.get()["setup.check"]!.items[0]!.state, "ok");
  assert.equal(r.s.answers.get()["setup.error"]!.code, "busy");
  r.state(draft());
  r.s.hooks.reset();
  assert.deepEqual([r.view().phase, r.s.answers.get()], ["loading", {}]);
});

test("the store hands setup.* answers, a dropped socket and a logout to the wizard", () => {
  assert.equal(typeof setupHooks.msg, "function");
  applyServerMsg({ t: "setup.state", draft: draft(), installed: [] });
  assert.equal(setup.view.get().phase, "ready");
  applyServerMsg({ t: "setup.test", model: "anthropic/x", result: "failed" });
  assert.equal(setup.answers.get()["setup.test"]!.result, "failed");
  setConnection("up");
  setup.update({ step: 7 }); // no transport here: stays unsaved
  setConnection("down");
  resetOnLogout();
  assert.equal(setup.view.get().phase, "loading");
});

// review w99197bf0-f1-rev1
test("rev1-1: only an answer with the content that was sent confirms a save, so another browser's draft is never taken as ours and overwritten", async () => {
  const r = rig();
  r.state(draft()); // rev 3; another browser saves rev 4 meanwhile
  r.s.update({ step: 4 });
  r.s.hooks.msg({ t: "setup.error", code: "rev", ref: "setup.save" }); // -> setup.get
  r.s.update({ step: 5 }); // Next again, before the answer: a save with the old revision
  const theirs = draft({ rev: 4, step: 7, answers: { port: 9000 } });
  const done = r.s.flush();
  r.state(theirs); // the answer to setup.get
  r.s.hooks.msg({ t: "setup.error", code: "rev", ref: "setup.save" }); // the answer to the second save
  assert.equal(await done, false);
  r.state(theirs);
  assert.deepEqual([r.view().step, r.view().answers], [7, { port: 9000 }], "their draft is shown");
  assert.match(r.view().notice!, /another browser/);
  assert.equal(r.saves().filter((m) => m.rev === 4).length, 0, "nothing was written over it");
});

test("rev1-5: a value the contract refuses is never reported as saved, and a later setup.state does not wipe it", async () => {
  const r = rig();
  r.state(draft());
  r.s.update({ answers: { workingDir: "not a path" } });
  assert.equal(await r.s.flush(), false);
  assert.match(r.view().notice!, /not valid/i);
  r.state(draft()); // any later state with nothing in flight
  assert.equal(r.view().answers.workingDir, "not a path");
  r.s.update({ step: 3 });
  const done = r.s.flush();
  r.state(draft({ rev: 4, step: 3 }));
  assert.equal(await done, false, "the rest is saved, the wrong value is still not");
  assert.match(r.view().notice!, /not valid/i);
  r.s.update({ answers: { workingDir: "/home/u/p" } });
  const ok = r.s.flush();
  r.state(draft({ rev: 5, step: 3, answers: { port: 8787, workingDir: "/home/u/p" } }));
  assert.equal(await ok, true);
  assert.equal(r.view().notice, undefined);
});

test("rev1-6: a setup.error for setup.get says the server could not read the setup, not that it did not answer", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const r = rig();
    r.s.load();
    r.s.hooks.msg({ t: "setup.error", code: "failed", ref: "setup.get" });
    assert.match(r.view().notice!, /could not read the setup/);
    mock.timers.tick(5000);
    assert.match(r.view().notice!, /could not read the setup/);
  } finally { mock.timers.reset(); }
});
