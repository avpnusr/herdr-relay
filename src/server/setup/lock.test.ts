// [lc41] T2 + secrev m2: the lock. The door takes flock -n 9 on <cfgdir>/.setup.lock and
// exports HERDR_SETUP_LOCK_FD=9; the wizard verifies the INHERITED fd still names THE
// lock: realpath(fd9) === realpath(configDir)/.setup.lock EXACTLY and the fd's inode
// equals the file's (fstat vs lstat). A deleted lock reads "(deleted)" (decision 17d):
// the realpath refuses -> not held. A forged HERDR_SETUP_LOCK_FD with another file at
// fd 9 fails the exact-path compare.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lockHeld } from "./lock.ts";
import { fakeFs } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";

const entries: Record<string, FakeEntry> = {
  "/cfg": { kind: "dir", mode: 0o700, uid: 1000 },
  "/cfg/.setup.lock": { kind: "file", mode: 0o600, uid: 1000 },
  "/proc": { kind: "dir", mode: 0o755, uid: 0 },
  "/proc/self": { kind: "dir", mode: 0o755, uid: 0 },
  "/proc/self/fd": { kind: "dir", mode: 0o755, uid: 0 },
  "/proc/self/fd/9": { kind: "symlink", mode: 0o777, uid: 1000, target: "/cfg/.setup.lock" },
  "/proc/self/fd/8": { kind: "symlink", mode: 0o777, uid: 1000, target: "/cfg/other.lock" },
};

test("held with the inherited fd", async () => {
  assert.equal(await lockHeld(fakeFs(entries, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), true);
});

test("not held without the env", async () => {
  assert.equal(await lockHeld(fakeFs(entries, 1000), {}, "/cfg"), false);
  assert.equal(await lockHeld(fakeFs(entries, 1000), { HERDR_SETUP_LOCK_FD: "8" }, "/cfg"), false, "the door pins fd 9");
});

test("fd points elsewhere / a forged fd / a deleted lock / a suffix trick", async () => {
  // fd 9 exists but names another file: the exact-path compare fails
  const other: Record<string, FakeEntry> = { "/cfg": { kind: "dir", mode: 0o700, uid: 1000 }, "/proc/self/fd/9": { kind: "symlink", mode: 0o777, uid: 1000, target: "/cfg/other.lock" } };
  assert.equal(await lockHeld(fakeFs(other, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), false);
  // a forged HERDR_SETUP_LOCK_FD with fd 9 pointing at a DIFFERENT config dir's lock: the path is not THIS configDir's lock
  const forged: Record<string, FakeEntry> = { "/cfg": { kind: "dir", mode: 0o700, uid: 1000 }, "/other-cfg": { kind: "dir", mode: 0o700, uid: 1000 }, "/other-cfg/.setup.lock": { kind: "file", mode: 0o600, uid: 1000 }, "/proc/self/fd/9": { kind: "symlink", mode: 0o777, uid: 1000, target: "/other-cfg/.setup.lock" } };
  assert.equal(await lockHeld(fakeFs(forged, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), false, "another dir's lock is not ours");
  // a DELETED lock file: the fd's symlink dangles, realpath refuses (reads "(deleted)" on the real host)
  const dangling: Record<string, FakeEntry> = { "/cfg": { kind: "dir", mode: 0o700, uid: 1000 }, "/proc/self/fd/9": { kind: "symlink", mode: 0o777, uid: 1000, target: "/cfg/.setup.lock.deleted-gone" } };
  assert.equal(await lockHeld(fakeFs(dangling, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), false);
  // a suffix trick: /cfg/.setup.lock2 is NOT the lock
  const suffix: Record<string, FakeEntry> = { "/cfg": { kind: "dir", mode: 0o700, uid: 1000 }, "/cfg/.setup.lock2": { kind: "file", mode: 0o600, uid: 1000 }, "/proc/self/fd/9": { kind: "symlink", mode: 0o777, uid: 1000, target: "/cfg/.setup.lock2" } };
  assert.equal(await lockHeld(fakeFs(suffix, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), false, "the compare is EXACT, never a suffix");
  // a missing fd entirely
  assert.equal(await lockHeld(fakeFs({}, 1000), { HERDR_SETUP_LOCK_FD: "9" }, "/cfg"), false);
});
