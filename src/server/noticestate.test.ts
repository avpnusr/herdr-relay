import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNoticeState } from "./noticestate.ts";

describe("absent clock", () => {
  it("first on starts at 0, later calls return the difference", () => {
    const s = createNoticeState();
    assert.equal(s.absent("a", "backend", true, 1000), 0);
    assert.equal(s.absent("a", "backend", true, 61_000), 60_000);
    assert.equal(s.absent("a", "backend", true, 121_000), 120_000);
  });
  it("off clears and returns 0, a later on starts again at 0", () => {
    const s = createNoticeState();
    s.absent("a", "backend", true, 1000);
    assert.equal(s.absent("a", "backend", false, 5000), 0);
    assert.equal(s.absent("a", "backend", true, 9000), 0);
    assert.equal(s.absent("a", "backend", true, 10_000), 1000);
  });
  it("off without a start is harmless", () => {
    assert.equal(createNoticeState().absent("a", "backend", false, 5), 0);
  });
  it("sessions and workers never share", () => {
    const s = createNoticeState();
    s.absent("a", "backend", true, 1000);
    assert.equal(s.absent("b", "backend", true, 5000), 0);
    assert.equal(s.absent("a", "tests", true, 5000), 0);
    assert.equal(s.absent("a", "backend", true, 5000), 4000);
    s.absent("b", "backend", false, 6000);
    assert.equal(s.absent("a", "backend", true, 6000), 5000);
  });
});

describe("blocked clock", () => {
  it("first on starts at 0, later calls return the difference", () => {
    const s = createNoticeState();
    assert.equal(s.blocked("a", "backend", "h1", true, 1000), 0);
    assert.equal(s.blocked("a", "backend", "h1", true, 121_000), 120_000);
  });
  it("a new head id restarts the clock", () => {
    const s = createNoticeState();
    s.blocked("a", "backend", "h1", true, 1000);
    assert.equal(s.blocked("a", "backend", "h2", true, 50_000), 0);
    assert.equal(s.blocked("a", "backend", "h2", true, 60_000), 10_000);
  });
  it("on=false clears", () => {
    const s = createNoticeState();
    s.blocked("a", "backend", "h1", true, 1000);
    assert.equal(s.blocked("a", "backend", "h1", false, 5000), 0);
    assert.equal(s.blocked("a", "backend", "h1", true, 9000), 0);
  });
  it("an undefined head id clears, even with on=true", () => {
    const s = createNoticeState();
    s.blocked("a", "backend", "h1", true, 1000);
    assert.equal(s.blocked("a", "backend", undefined, true, 5000), 0);
    assert.equal(s.blocked("a", "backend", "h1", true, 9000), 0);
  });
  it("sessions and workers never share; the absent clock is separate", () => {
    const s = createNoticeState();
    s.blocked("a", "backend", "h1", true, 1000);
    assert.equal(s.blocked("b", "backend", "h1", true, 5000), 0);
    assert.equal(s.blocked("a", "tests", "h1", true, 5000), 0);
    assert.equal(s.absent("a", "backend", true, 5000), 0);
    assert.equal(s.blocked("a", "backend", "h1", true, 5000), 4000);
  });
});

describe("listed", () => {
  it("list, isListed, list twice is one key, unlist", () => {
    const s = createNoticeState();
    assert.equal(s.isListed("a", "backend|down"), false);
    s.list("a", ["backend|down", "backend|down"]);
    assert.equal(s.isListed("a", "backend|down"), true);
    s.unlist("a", ["backend|down"]);
    assert.equal(s.isListed("a", "backend|down"), false);
  });
  it("unlist of an unknown key or session is harmless", () => {
    const s = createNoticeState();
    s.unlist("nope", ["x"]);
    s.list("a", ["k"]);
    s.unlist("a", ["other"]);
    assert.equal(s.isListed("a", "k"), true);
  });
  it("sessions are separate", () => {
    const s = createNoticeState();
    s.list("a", ["k"]);
    assert.equal(s.isListed("b", "k"), false);
  });
});

describe("forget", () => {
  it("keeps relevant keys, drops the others, touches only that session", () => {
    const s = createNoticeState();
    s.list("a", ["k1", "k2", "k3"]);
    s.list("b", ["k1", "k2"]);
    s.forget("a", new Set(["k2"]));
    assert.deepEqual(["k1", "k2", "k3"].map((k) => s.isListed("a", k)), [false, true, false]);
    assert.deepEqual(["k1", "k2"].map((k) => s.isListed("b", k)), [true, true]);
  });
  it("an unknown session is harmless; an empty relevant set drops all of that session", () => {
    const s = createNoticeState();
    s.forget("nope", new Set());
    s.list("a", ["k1"]);
    s.forget("a", new Set());
    assert.equal(s.isListed("a", "k1"), false);
  });
});

describe("seed", () => {
  it("lists on the first call (true), does nothing after (false)", () => {
    const s = createNoticeState();
    assert.equal(s.seed("a", ["k1"]), true);
    assert.equal(s.isListed("a", "k1"), true);
    assert.equal(s.seed("a", ["k2"]), false);
    assert.equal(s.isListed("a", "k2"), false);
  });
  it("an empty first seed still marks the session seeded", () => {
    const s = createNoticeState();
    assert.equal(s.seed("a", []), true);
    assert.equal(s.seed("a", ["k"]), false);
    assert.equal(s.isListed("a", "k"), false);
  });
  it("another session seeds again", () => {
    const s = createNoticeState();
    s.seed("a", ["k"]);
    assert.equal(s.seed("b", ["k"]), true);
  });
  it("a seeded key can be unlisted afterwards", () => {
    const s = createNoticeState();
    s.seed("a", ["k"]);
    s.unlist("a", ["k"]);
    assert.equal(s.isListed("a", "k"), false);
  });
});

describe("lastAttempt", () => {
  it("undefined, then set, then read; sessions separate", () => {
    const s = createNoticeState();
    assert.equal(s.lastAttempt("a"), undefined);
    s.setAttempt("a", 5000);
    assert.equal(s.lastAttempt("a"), 5000);
    assert.equal(s.lastAttempt("b"), undefined);
    s.setAttempt("a", 7000);
    assert.equal(s.lastAttempt("a"), 7000);
  });
});

describe("prune", () => {
  it("drops all state of an unknown session and keeps the known ones", () => {
    const s = createNoticeState();
    for (const n of ["a", "b"]) {
      s.absent(n, "backend", true, 1000);
      s.blocked(n, "backend", "h", true, 1000);
      s.list(n, ["k"]);
      s.seed(n, []);
      s.setAttempt(n, 1000);
    }
    s.prune(new Set(["a"]), 2000);
    assert.equal(s.isListed("a", "k"), true);
    assert.equal(s.lastAttempt("a"), 1000);
    assert.equal(s.absent("a", "backend", true, 2000), 1000);
    assert.equal(s.blocked("a", "backend", "h", true, 2000), 1000);
    assert.equal(s.seed("a", []), false);
    assert.equal(s.isListed("b", "k"), false);
    assert.equal(s.lastAttempt("b"), undefined);
    assert.equal(s.absent("b", "backend", true, 2000), 0);
    assert.equal(s.blocked("b", "backend", "h", true, 2000), 0);
    assert.equal(s.seed("b", ["z"]), true); // a pruned session seeds again
  });
  it("lastAttempt of a known session: exactly 3 600 000 old is kept, 3 600 001 dropped", () => {
    const s = createNoticeState();
    s.setAttempt("a", 1000);
    s.prune(new Set(["a"]), 3_601_000);
    assert.equal(s.lastAttempt("a"), 1000);
    s.prune(new Set(["a"]), 3_601_001);
    assert.equal(s.lastAttempt("a"), undefined);
  });
  it("a young lastAttempt survives", () => {
    const s = createNoticeState();
    s.setAttempt("a", 100_000);
    s.prune(new Set(["a"]), 200_000);
    assert.equal(s.lastAttempt("a"), 100_000);
  });
});

describe("lead activity", () => {
  it("never observed: undefined", () => {
    assert.equal(createNoticeState().activeFrom("a", "w1:p1", "g1"), undefined);
  });
  it("active sets the start once; staying active keeps it", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    s.leadActive("a", "w1:p1", "g1", true, 5000);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), 1000);
  });
  it("inactive keeps the start; a later active period moves it", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    s.leadActive("a", "w1:p1", "g1", false, 2000);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), 1000);
    s.leadActive("a", "w1:p1", "g1", false, 3000);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), 1000);
    s.leadActive("a", "w1:p1", "g1", true, 9000);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), 9000);
  });
  it("a call for another gen or pane replaces the record", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    s.leadActive("a", "w1:p1", "g2", false, 2000);
    assert.equal(s.activeFrom("a", "w1:p1", "g2"), undefined);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), undefined);
    s.leadActive("a", "w1:p1", "g2", true, 3000);
    s.leadActive("a", "w1:p2", "g2", false, 4000);
    assert.equal(s.activeFrom("a", "w1:p2", "g2"), undefined);
    assert.equal(s.activeFrom("a", "w1:p1", "g2"), undefined);
  });
  it("a replaced record that is active again starts fresh", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    s.leadActive("a", "w1:p1", "g2", true, 7000);
    assert.equal(s.activeFrom("a", "w1:p1", "g2"), 7000);
  });
  it("only matching pane and gen are returned", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    assert.equal(s.activeFrom("a", "w1:p1", "gX"), undefined);
    assert.equal(s.activeFrom("a", "w1:pX", "g1"), undefined);
  });
  it("sessions never share; prune drops it with an unknown session", () => {
    const s = createNoticeState();
    s.leadActive("a", "w1:p1", "g1", true, 1000);
    assert.equal(s.activeFrom("b", "w1:p1", "g1"), undefined);
    s.leadActive("b", "w1:p1", "g1", true, 2000);
    s.prune(new Set(["a"]), 3000);
    assert.equal(s.activeFrom("a", "w1:p1", "g1"), 1000);
    assert.equal(s.activeFrom("b", "w1:p1", "g1"), undefined);
  });
});


describe("[lc109] notice state reminder repeats", () => {
  const MIN = 60_000;
  it("repeats after 30, 60, 120 and 240 min, then stops until the key changes", () => {
    const ns = createNoticeState();
    const t0 = 1_000_000;
    assert.equal(ns.remindDue("s", "architect|open:ab12cd34", t0), true);
    ns.remindSent("s", "architect|open:ab12cd34", t0);
    let at = t0;
    for (const wait of [30, 60, 120, 240]) {
      assert.equal(ns.remindDue("s", "architect|open:ab12cd34", at + wait * MIN - 1), false);
      at += wait * MIN;
      assert.equal(ns.remindDue("s", "architect|open:ab12cd34", at), true);
      ns.remindSent("s", "architect|open:ab12cd34", at);
    }
    assert.equal(ns.remindDue("s", "architect|open:ab12cd34", at + 1000 * MIN), false, "stops after the fifth reminder");
    assert.equal(ns.remindDue("s", "architect|open:ef56ab78", at + 1), true, "a changed key starts fresh");
  });
  it("forget drops the schedule of a key that is no longer relevant", () => {
    const ns = createNoticeState();
    ns.remindSent("s", "k1", 1000);
    ns.remindSent("s", "k1", 2000);
    assert.equal(ns.remindDue("s", "k1", 3000), false);
    ns.forget("s", new Set(["k2"]));
    assert.equal(ns.remindDue("s", "k1", 3000), true);
  });
  it("prune drops the schedule with a vanished session", () => {
    const ns = createNoticeState();
    ns.remindSent("s", "k", 1000);
    ns.prune(new Set(), 2000);
    assert.equal(ns.remindDue("s", "k", 2000), true);
  });
});


describe("[lc109] notice state session repeat gate", () => {
  const MIN = 60_000;
  it("repeats wait until the session's last reminder is 30 min old; first reminders stay immediate", () => {
    const ns = createNoticeState();
    const t0 = 1_000_000;
    ns.remindSent("s", "a", t0);
    assert.equal(ns.remindDue("s", "b", t0 + 1), true, "another key's first reminder is unaffected");
    ns.remindSent("s", "b", t0 + 1);
    assert.equal(ns.remindDue("s", "a", t0 + 30 * MIN), false, "a's own 30 min is due, but the session's last reminder is only 29 min old");
    assert.equal(ns.remindDue("s", "b", t0 + 30 * MIN), false, "same gate for b");
    assert.equal(ns.remindDue("s", "c", t0 + 10 * MIN), true, "a new key first reminder is not gated");
    assert.equal(ns.remindDue("s", "a", t0 + 30 * MIN + 1), true, "due once the session's last reminder is 30 min old");
  });
});
