// The session mode file ([lc35] T2): which sessions are container sessions, in an
// app-owned file outside every mount. A MISSING file is "no container sessions"; an
// UNREADABLE or CORRUPT file refuses EVERY start (fail closed, audited once). set is
// ONE synchronous section (atomic temp+fsync+rename 0600). MOUNT_PATH_RE lives HERE
// (the one definition; T3 imports it).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOUNT_PATH_RE, createSessionModes, modeOf, modesPath } from "./sessionmodes.ts";

const homes: string[] = [];
const home = (): string => {
  const d = tmpDir("hw-modes-");
  homes.push(d);
  return d;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const logs = (): { lines: Array<{ event: string; fields: Record<string, string | number> }>; log: (e: string, f: Record<string, string | number>) => void } => {
  const lines: Array<{ event: string; fields: Record<string, string | number> }> = [];
  return { lines, log: (e, f) => void lines.push({ event: e, fields: f }) };
};
const fileOf = (h: string): string => modesPath(h);

test("MOUNT_PATH_RE: the mount/dir charset, defined once here", () => {
  for (const good of ["/a", "/a/b", "/home/u/.pi/agent+2", "/x=1@two", "/d.e._-"]) assert.ok(MOUNT_PATH_RE.test(good), good);
  for (const bad of ["rel", "", "a b", "a:b", "a\nb", "a,b", "/x/../y", "/..", "é", "/" + "a".repeat(1025), "/"]) {
    assert.ok(!MOUNT_PATH_RE.test(bad), JSON.stringify(bad).slice(0, 30));
  }
  assert.ok(MOUNT_PATH_RE.test("/" + "a".repeat(1024)), "1025 chars TOTAL is the spec maximum (^/ + {1,1024})");
  assert.ok(!MOUNT_PATH_RE.test("/x/../y"), "no .. inside");
  assert.ok(!MOUNT_PATH_RE.test("/x/..y"), "no .. substring at all (the T3 refusal row)");
});

test("a missing file is ok: no modes; set creates the dir 0700 and the file 0600", () => {
  const h = home();
  const { lines, log } = logs();
  const t = { v: 1_000_000 };
  const m = createSessionModes({ home: h, now: () => t.v, log });
  assert.equal(m.state(), "ok");
  assert.equal(m.get("sess-a"), undefined);
  assert.deepEqual(m.names(), []);
  assert.equal(modeOf(m, "sess-a"), "host");
  const oldUmask = process.umask(0o000);
  try {
    assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/proj" }), "ok");
    assert.equal(lstatSync(join(fileOf(h), "..")).mode & 0o777, 0o700, "the data dir");
    assert.equal(lstatSync(fileOf(h)).mode & 0o777, 0o600, "the mode file");
    const raw = JSON.parse(readFileSync(fileOf(h), "utf8"));
    assert.deepEqual(raw, { v: 1, sessions: { "sess-a": { backend: "podman", dir: "/r/proj" } } });
    assert.deepEqual(m.names(), ["sess-a"]);
    assert.deepEqual(m.get("sess-a"), { backend: "podman", dir: "/r/proj" });
    assert.equal(modeOf(m, "sess-a"), "podman");
  } finally {
    process.umask(oldUmask);
  }
  // a second store on the same home reads it back
  const m2 = createSessionModes({ home: h, now: () => t.v, log });
  assert.equal(m2.state(), "ok");
  assert.deepEqual(m2.get("sess-a"), { backend: "podman", dir: "/r/proj" });
  // remove deletes only that name
  assert.equal(m.set("sess-b", { backend: "podman", dir: "/r/p2" }), "ok");
  assert.equal(m.remove("sess-a"), "ok");
  assert.equal(m.get("sess-a"), undefined);
  assert.deepEqual(m.names(), ["sess-b"]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(fileOf(h), "utf8")).sessions), ["sess-b"], "the key is gone from the file");
  assert.deepEqual(lines, [], "a healthy path logs nothing");
});

test("fail closed: every corrupt shape refuses every name, one audit line", () => {
  const shapes: Array<[string, (h: string) => void]> = [
    ["invalid JSON", (h) => writeFileSync(fileOf(h), "not json {{")],
    ["v 2", (h) => writeFileSync(fileOf(h), '{"v":2,"sessions":{}}')],
    ["not an object", (h) => writeFileSync(fileOf(h), '"x"')],
    ["sessions an array", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":[]}')],
    ["a bad name", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"a/b":{"backend":"podman","dir":"/r"}}}')],
    ["a __proto__ name", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"__proto__":{"backend":"podman","dir":"/r"}}}')],
    ["backend host", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"sess-a":{"backend":"host","dir":"/r"}}}')],
    ["a dir with a space", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"sess-a":{"backend":"podman","dir":"/r x"}}}')],
    ["a relative dir", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"sess-a":{"backend":"podman","dir":"r/x"}}}')],
    ["an extra key", (h) => writeFileSync(fileOf(h), '{"v":1,"sessions":{"sess-a":{"backend":"podman","dir":"/r","x":1}}}')],
    ["a 1 MiB file", (h) => writeFileSync(fileOf(h), "x".repeat(1024 * 1024), { mode: 0o600 })],
    ["a 0644 file", (h) => { writeFileSync(fileOf(h), '{"v":1,"sessions":{}}', { mode: 0o644 }); }],
    ["a symlink at the path", (h) => { writeFileSync(join(h, "outside"), "{}"); symlinkSync(join(h, "outside"), fileOf(h)); }],
    ["a FIFO at the path", (h) => { assert.equal(spawnSync("mkfifo", [fileOf(h)]).status, 0); }],
  ];
  for (const [note, plant] of shapes) {
    const h = home();
    mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
    plant(h);
    const { lines, log } = logs();
    const m = createSessionModes({ home: h, now: () => 1_000_000, log });
    assert.equal(m.state(), "corrupt", note);
    assert.equal(m.get("sess-a"), undefined, `${note}: get refuses`);
    assert.equal(modeOf(m, "sess-a"), "refused", `${note}: modeOf refuses`);
    assert.equal(modeOf(m, "other"), "refused", `${note}: every name`);
    assert.deepEqual(m.names(), [], `${note}: no names`);
    assert.equal(m.set("x", { backend: "podman", dir: "/r" }), "failed", `${note}: set refuses too (fail closed)`);
    assert.equal(lines.filter((l) => l.event === "container_modes_corrupt").length, 1, `${note}: ONE audit line`);
  }
  // reload after a fix: ok again
  const h = home();
  mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h), "garbage", { mode: 0o600 });
  const { lines, log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.state(), "corrupt");
  writeFileSync(fileOf(h), '{"v":1,"sessions":{}}', { mode: 0o600 });
  m.reload();
  assert.equal(m.state(), "ok", "reload after the operator fixes the file");
  assert.equal(lines.length, 1, "no second line for the same incident");
});

test("a set failure changes nothing; a torn temp is ignored and swept after 10 minutes", () => {
  if (process.getuid?.() === 0) return; // skipped as root
  const h = home();
  const { log } = logs();
  const t = { v: 1_800_000_000_000 };
  const m = createSessionModes({ home: h, now: () => t.v, log });
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/p" }), "ok");
  const dataDir = join(fileOf(h), "..");
  chmodSync(dataDir, 0o500); // the temp cannot be created
  assert.equal(m.set("sess-b", { backend: "podman", dir: "/r/q" }), "failed");
  assert.equal(m.get("sess-b"), undefined, "memory unchanged");
  assert.deepEqual(m.names(), ["sess-a"]);
  chmodSync(dataDir, 0o700);
  // a torn temp: ignored, swept once older than 10 minutes
  const tmpName = `.session-backends.deadbeef.tmp`;
  writeFileSync(join(dataDir, tmpName), "torn", { mode: 0o600 });
  utimesSync(join(dataDir, tmpName), t.v / 1000, t.v / 1000); // young under the STORE's clock (a real mtime is ~a month old here)
  const m2 = createSessionModes({ home: h, now: () => t.v, log });
  assert.equal(m2.state(), "ok", "a torn temp is not corruption");
  assert.ok(existsSync(join(dataDir, tmpName)), "young temp stays");
  const m3 = createSessionModes({ home: h, now: () => t.v + 11 * 60_000, log });
  assert.ok(!existsSync(join(dataDir, tmpName)), "swept after 10 minutes");
  assert.equal(m3.state(), "ok");
});

test("a recycled name: remove deletes the entry so a host newSession can take the name", () => {
  const h = home();
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/p" }), "ok");
  assert.equal(m.remove("sess-a"), "ok");
  assert.equal(m.get("sess-a"), undefined);
  assert.ok(!JSON.parse(readFileSync(fileOf(h), "utf8")).sessions["sess-a"], "the file has no key");
  assert.equal(m.remove("nope"), "ok", "removing an unknown name is a no-op ok");
});

test("source rows: no async, no env, no XDG; the modes path is canonical", () => {
  const src = readFileSync(new URL("./sessionmodes.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bawait\b|\basync\b/.test(code), "ONE synchronous section");
  assert.ok(!/\bprocess\.env\b/.test(code), "no env");
  assert.ok(!/XDG/.test(code), "no XDG");
  assert.ok(!/fs\/promises/.test(code), "no promise fs");
  assert.ok(modesPath("/tmp/x/").endsWith(".local/share/herdr-webui/session-backends.json"));
  assert.equal(modesPath("/tmp/x/"), modesPath("/tmp/x"), "one canonical form");
});

// --- the T3-fix rows: gitSha, the m1 restore, the m4 second line, normalised dirs, the uid ---

test("gitSha rides in the entry: strict keys, 64 hex, round trip; anything else is corrupt", () => {
  const h = home();
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  const sha = "a".repeat(64);
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/p", gitSha: sha }), "ok");
  assert.deepEqual(m.get("sess-a"), { backend: "podman", dir: "/r/p", gitSha: sha });
  const raw = JSON.parse(readFileSync(fileOf(h), "utf8"));
  assert.deepEqual(raw.sessions["sess-a"], { backend: "podman", dir: "/r/p", gitSha: sha }, "in the file");
  // a bad hash refuses the set and is corrupt on load
  assert.equal(m.set("sess-b", { backend: "podman", dir: "/r/q", gitSha: "z" }), "failed", "not 64 hex");
  assert.equal(m.set("sess-c", { backend: "podman", dir: "/r/q", gitSha: 5 as unknown as string }), "failed", "not a string");
  mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { "sess-x": { backend: "podman", dir: "/r", gitSha: "short" } } }), { mode: 0o600 });
  const m2 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m2.state(), "corrupt", "a bad hash in the file is corrupt");
  writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { "sess-x": { backend: "podman", dir: "/r", gitSha: sha, extra: 1 } } }), { mode: 0o600 });
  const m3 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m3.state(), "corrupt", "a fourth key is still corrupt");
});

test("a non-normalised dir in the FILE is corrupt (resolve === p on load)", () => {
  const h = home();
  mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { "sess-a": { backend: "podman", dir: "/r/p/" } } }), { mode: 0o600 });
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.state(), "corrupt", "a trailing slash in the stored dir");
  writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { "sess-a": { backend: "podman", dir: "/r/./p" } } }), { mode: 0o600 });
  const m2 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m2.state(), "corrupt", "a /./ component");
  assert.equal(m2.set("x", { backend: "podman", dir: "/r/p/" }), "failed", "set refuses it too");
});

test("m1: a failed set RESTORES the previous entry (memory follows the disk)", () => {
  if (process.getuid?.() === 0) return;
  const h = home();
  const { log } = logs();
  const t = { v: 1_800_000_000_000 };
  const m = createSessionModes({ home: h, now: () => t.v, log });
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/first" }), "ok");
  chmodSync(join(fileOf(h), ".."), 0o500);
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/second" }), "failed");
  assert.deepEqual(m.get("sess-a"), { backend: "podman", dir: "/r/first" }, "the OLD value is back");
  chmodSync(join(fileOf(h), ".."), 0o700);
  assert.deepEqual(m.get("sess-a"), { backend: "podman", dir: "/r/first" }, "still after the chmod");
});

test("m4: a corrupt -> fixed -> corrupt AGAIN logs a SECOND line", () => {
  const h = home();
  mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  const { lines, log } = logs();
  writeFileSync(fileOf(h), "garbage", { mode: 0o600 });
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.state(), "corrupt");
  assert.equal(lines.length, 1, "the first incident");
  writeFileSync(fileOf(h), '{"v":1,"sessions":{}}', { mode: 0o600 });
  m.reload();
  assert.equal(m.state(), "ok");
  assert.equal(lines.length, 1, "the fix logs nothing");
  writeFileSync(fileOf(h), "garbage again", { mode: 0o600 });
  m.reload();
  assert.equal(m.state(), "corrupt");
  assert.equal(lines.filter((l) => l.event === "container_modes_corrupt").length, 2, "the SECOND incident logs again");
});

test("m6: the data dir itself is checked on the read path (ideas rules, no mkdir)", () => {
  const h = home();
  const dataDir = join(h, ".local", "share", "herdr-webui");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h), '{"v":1,"sessions":{}}', { mode: 0o600 });
  const { lines, log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.state(), "ok", "a healthy 0700 dir");
  // a loose data dir
  chmodSync(dataDir, 0o755);
  const m2 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m2.state(), "corrupt", "a 0755 data dir is corrupt");
  chmodSync(dataDir, 0o700);
  // a symlinked data dir
  const h2 = home();
  mkdirSync(join(h2, "real-data"), { recursive: true, mode: 0o700 });
  mkdirSync(join(h2, ".local", "share"), { recursive: true, mode: 0o700 });
  symlinkSync(join(h2, "real-data"), join(h2, ".local", "share", "herdr-webui"));
  const m3 = createSessionModes({ home: h2, now: () => 1_000_000, log });
  assert.equal(m3.state(), "corrupt", "a symlinked data dir is corrupt (realpath === itself)");
  void lines;
});

test("gitIno and hadGit: strict shapes, fail closed on load AND on set", () => {
  const t = { v: 1_000_000 };
  const h = home();
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => t.v, log });
  const ino = "/home/u/dev/proj/.git|123456";
  const entry = { backend: "podman", dir: "/r/p", gitSha: "a".repeat(64), gitIno: ino, hadGit: true };
  assert.equal(m.set("sess-a", entry as never), "ok", "a full entry round trips");
  assert.deepEqual(m.get("sess-a"), entry);
  assert.equal(m.set("x", { backend: "podman", dir: "/r", gitIno: "x|y" } as never), "failed", "a non-numeric ino");
  assert.equal(m.set("x", { backend: "podman", dir: "/r", gitIno: "|123" } as never), "failed", "an empty path");
  assert.equal(m.set("x", { backend: "podman", dir: "/r", hadGit: "true" } as never), "failed", "a non-boolean hadGit");
  assert.equal(m.set("x", { backend: "podman", dir: "/r", gitIno: ino, extra: 1 } as never), "failed", "an extra key");
  // [T9b t2] the persisted gitTamper verdict: a strict boolean key on set AND load; the next start reads it
  assert.equal(m.set("t", { backend: "podman", dir: "/r", gitTamper: true }), "ok", "gitTamper set");
  assert.equal(m.get("t")?.gitTamper, true, "gitTamper round-trips");
  assert.equal(m.set("t2", { backend: "podman", dir: "/r", gitTamper: "yes" } as never), "failed", "gitTamper must be a boolean");
  const h2 = home();
  mkdirSync(dirname(fileOf(h2)), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h2), '{"v":1,"sessions":{"s":{"backend":"podman","dir":"/r","gitTamper":true}}}', { mode: 0o600 });
  const m2 = createSessionModes({ home: h2, log: () => {} });
  assert.equal(m2.state(), "ok", "gitTamper loads");
  assert.equal(m2.get("s")?.gitTamper, true, "the persisted verdict survives a reload");
  writeFileSync(fileOf(h2), '{"v":1,"sessions":{"s":{"backend":"podman","dir":"/r","gitTamper":"x"}}}', { mode: 0o600 });
  m2.reload();
  assert.equal(m2.state(), "corrupt", "a non-boolean gitTamper corrupts");
  // [T9-fix m4] the unit key: the exact unit shape, strict on set AND load
  assert.equal(m.set("u", { backend: "podman", dir: "/r", unit: "herdr-webui-sess-a-0123abcd.service" }), "ok", "the unit key sets");
  assert.equal(m.get("u")?.unit, "herdr-webui-sess-a-0123abcd.service", "and round-trips");
  assert.equal(m.set("u2", { backend: "podman", dir: "/r", unit: "not-a-unit" } as never), "failed", "a non-unit string refuses");
  writeFileSync(fileOf(h2), '{"v":1,"sessions":{"s":{"backend":"podman","dir":"/r","unit":"herdr-webui-sess-a-0123abcd.service"}}}', { mode: 0o600 });
  m2.reload();
  assert.equal(m2.state(), "ok", "the unit key loads");
  assert.equal(m2.get("s")?.unit, "herdr-webui-sess-a-0123abcd.service");
  writeFileSync(fileOf(h2), '{"v":1,"sessions":{"s":{"backend":"podman","dir":"/r","unit":"evil"}}}', { mode: 0o600 });
  m2.reload();
  assert.equal(m2.state(), "corrupt", "a bad unit string corrupts on load");
  // corrupt on load: a bad ino format, a non-boolean hadGit, a four-key entry
  const plant = (hh: string, e: unknown): void => {
    mkdirSync(join(hh, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
    writeFileSync(fileOf(hh), JSON.stringify({ v: 1, sessions: { "sess-b": e } }), { mode: 0o600 });
  };
  for (const [note, e] of [
    ["a bad ino format", { backend: "podman", dir: "/r", gitIno: "x|y" }],
    ["a non-boolean hadGit", { backend: "podman", dir: "/r", hadGit: "true" }],
    ["a four-key entry", { backend: "podman", dir: "/r", gitIno: ino, extra: 1 }],
  ] as Array<[string, unknown]>) {
    const hh = home();
    plant(hh, e);
    const { lines: fl, log: flog } = logs();
    const fm = createSessionModes({ home: hh, now: () => t.v, log: flog });
    assert.equal(fm.state(), "corrupt", `${note}: corrupt`);
    assert.equal(fl.filter((l) => l.event === "container_modes_corrupt").length, 1, `${note}: one line`);
  }
});

// --- [lc40] T3: the team key (integer 2..17, lead + workers) ---

test("[lc40] T3: the team key round-trips, rides with the other keys, and reloads (a restart keeps the profile)", () => {
  const h = home();
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/r/p", team: 5 }), "ok", "set with team");
  assert.deepEqual(m.get("sess-a"), { backend: "podman", dir: "/r/p", team: 5 });
  assert.equal(JSON.parse(readFileSync(fileOf(h), "utf8")).sessions["sess-a"]!.team, 5, "in the file");
  // a fresh store over the same home (a restart) reads it back
  const m2 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.deepEqual(m2.get("sess-a"), { backend: "podman", dir: "/r/p", team: 5 }, "reload keeps it");
  // it rides with the other strict keys (unit, gitSha)
  const sha = "b".repeat(64);
  assert.equal(m.set("sess-b", { backend: "podman", dir: "/r/q", gitSha: sha, unit: "herdr-webui-sess-b-0123abcd.service", team: 17 }), "ok", "team 17 is the maximum");
  assert.deepEqual(m.get("sess-b"), { backend: "podman", dir: "/r/q", gitSha: sha, unit: "herdr-webui-sess-b-0123abcd.service", team: 17 });
  assert.equal(m.set("sess-c", { backend: "podman", dir: "/r/q", team: 2 }), "ok", "team 2 is the minimum");
  // the pre-T3 style entry (no team) still sets and loads
  assert.equal(m.set("sess-old", { backend: "podman", dir: "/r/o" }), "ok", "an entry without team still sets");
  assert.deepEqual(m.get("sess-old"), { backend: "podman", dir: "/r/o" });
  // set refusals: everything outside integer 2..17
  for (const bad of [1, 18, 0, -3, 2.5, 100]) assert.equal(m.set("x", { backend: "podman", dir: "/r/q", team: bad }), "failed", `team ${bad} refuses on set`);
  assert.equal(m.set("x", { backend: "podman", dir: "/r/q", team: "5" as never }), "failed", "a string");
  assert.equal(m.set("x", { backend: "podman", dir: "/r/q", team: true as never }), "failed", "a boolean");
  assert.equal(m.set("x", { backend: "podman", dir: "/r/q", team: null as never }), "failed", "null");
});

test("[lc40] T3: a bad team value in the FILE is corrupt (fail closed, one line); the bounds load", () => {
  const t = { v: 1_000_000 };
  for (const [note, team] of [
    ["team 1", 1],
    ["team 18", 18],
    ["team 2.5", 2.5],
    ["a string", "5"],
    ["a boolean", true],
    ["null", null],
  ] as Array<[string, unknown]>) {
    const h = home();
    mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
    writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { s: { backend: "podman", dir: "/r", team } } }), { mode: 0o600 });
    const { lines, log } = logs();
    const m = createSessionModes({ home: h, now: () => t.v, log });
    assert.equal(m.state(), "corrupt", `${note}: corrupt on load`);
    assert.equal(modeOf(m, "s"), "refused", `${note}: refuses every container session`);
    assert.equal(lines.filter((l) => l.event === "container_modes_corrupt").length, 1, `${note}: one line`);
  }
  // the bounds and the pre-T3 style entry load
  const h = home();
  mkdirSync(join(h, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(h), JSON.stringify({ v: 1, sessions: { lo: { backend: "podman", dir: "/r", team: 2 }, hi: { backend: "podman", dir: "/r", team: 17 }, old: { backend: "podman", dir: "/r" } } }), { mode: 0o600 });
  const m = createSessionModes({ home: h, now: () => t.v, log: () => {} });
  assert.equal(m.state(), "ok", "2, 17 and a team-less entry all load");
  assert.equal(m.get("lo")?.team, 2);
  assert.equal(m.get("hi")?.team, 17);
  assert.equal(m.get("old")?.team, undefined);
});

test("[af2-host-r P1-2] stopScanned round-trips, accepts false/true, rejects a non-boolean, and old entries still load", () => {
  const h = home();
  const { log } = logs();
  const m = createSessionModes({ home: h, now: () => 1_000_000, log });
  const base = { backend: "podman" as const, dir: "/r/p" };
  assert.equal(m.set("s-new", { ...base, stopScanned: false }), "ok");
  assert.deepEqual(m.get("s-new"), { ...base, stopScanned: false });
  assert.equal(m.set("s-done", { ...base, stopScanned: true }), "ok");
  assert.deepEqual(m.get("s-done"), { ...base, stopScanned: true });
  const m2 = createSessionModes({ home: h, now: () => 1_000_000, log });
  assert.deepEqual(m2.get("s-new"), { ...base, stopScanned: false }, "false reloads");
  assert.deepEqual(m2.get("s-done"), { ...base, stopScanned: true }, "true reloads");
  assert.equal(m2.set("bad", { ...base, stopScanned: "false" as never }), "failed", "a string refuses on set");
  // a file value that is not boolean is corrupt
  const hh = home();
  mkdirSync(join(hh, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(hh), JSON.stringify({ v: 1, sessions: { s: { ...base, stopScanned: 1 } } }), { mode: 0o600 });
  const { lines, log: flog } = logs();
  const fm = createSessionModes({ home: hh, now: () => 1_000_000, log: flog });
  assert.equal(fm.state(), "corrupt");
  assert.equal(lines.filter((l) => l.event === "container_modes_corrupt").length, 1);
  // an old entry without the field (even with other keys) still loads unchanged
  const ho = home();
  mkdirSync(join(ho, ".local", "share", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(ho), JSON.stringify({ v: 1, sessions: { s: { ...base, unit: "herdr-webui-s-0123abcd.service" } } }), { mode: 0o600 });
  const om = createSessionModes({ home: ho, now: () => 1_000_000, log: logs().log });
  assert.equal(om.state(), "ok");
  assert.deepEqual(om.get("s"), { ...base, unit: "herdr-webui-s-0123abcd.service" });
});
