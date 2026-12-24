import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTeamTrust, gateTeam, TEAM_SCRIPT, TEAM_LIB, TEAM_TEMPLATES, type TrustFs, type TrustStat } from "./teamtrust.ts";

const UID = 1000;
const OTHER = 1001;
const ROOT = 0;

interface Entry { uid: number; mode: number; kind?: "file" | "dir" | "symlink" }
const stat = (uid: number, mode: number, kind: "file" | "dir" | "symlink" = "file"): TrustStat => ({
  uid, mode,
  isFile: () => kind === "file",
  isDirectory: () => kind === "dir",
  isSymbolicLink: () => kind === "symlink",
});

// a fake filesystem from a table: path -> entry (ENOENT when absent); readdir derives children
const fakeFs = (table: Record<string, Entry>, realpaths: Record<string, string> = {}, errors: Record<string, string> = {}): TrustFs => {
  const lstat = async (p: string): Promise<TrustStat> => {
    const err = errors[p];
    if (err !== undefined) { const e = new Error(err) as NodeJS.ErrnoException; e.code = err; throw e; }
    const e = table[p];
    if (e === undefined) { const enoent = new Error("no") as NodeJS.ErrnoException; enoent.code = "ENOENT"; throw enoent; }
    return stat(e.uid, e.mode, e.kind ?? "file");
  };
  const realpath = async (p: string): Promise<string> => realpaths[p] ?? p;
  const readdir = async (p: string): Promise<string[]> => {
    if (errors[p] !== undefined) { const e = new Error(errors[p]) as NodeJS.ErrnoException; e.code = errors[p]; throw e; }
    const kids = new Set<string>();
    for (const k of Object.keys(table)) {
      if (!k.startsWith(`${p}/`)) continue;
      const rest = k.slice(p.length + 1);
      kids.add(rest.split("/")[0]!);
    }
    if (kids.size === 0 && table[p] === undefined) { const e = new Error("no") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
    return [...kids];
  };
  return { lstat, realpath, readdir };
};

// a healthy script dir at /opt/team: root-owned chain, own dir, own files
const GOOD: Record<string, Entry> = {
  "/": { uid: ROOT, mode: 0o755, kind: "dir" },
  "/opt": { uid: ROOT, mode: 0o755, kind: "dir" },
  "/opt/team": { uid: UID, mode: 0o700, kind: "dir" },
  [`/opt/team/${"herdr-team-full.sh"}`]: { uid: UID, mode: 0o755 },
  "/opt/team/lib": { uid: UID, mode: 0o755, kind: "dir" },
  "/opt/team/lib/herdr-team-lib.sh": { uid: UID, mode: 0o644 },
  "/opt/team/templates": { uid: UID, mode: 0o755, kind: "dir" },
  "/opt/team/templates/team.md": { uid: UID, mode: 0o600 },
  "/opt/team/templates/coord": { uid: UID, mode: 0o700, kind: "dir" },
};
const BASE = { dir: "/opt/team", pathDirs: [], uid: UID };

test("constants", () => {
  assert.equal(TEAM_SCRIPT, "herdr-team-full.sh");
  assert.equal(TEAM_LIB, "lib/herdr-team-lib.sh");
  assert.equal(TEAM_TEMPLATES, "templates");
});

test("a root-owned 0755 chain passes", async () => {
  assert.deepEqual(await checkTeamTrust({ ...BASE, fs: fakeFs(GOOD) }), { ok: true });
});

test("ancestor problems: group/world write fails, root-sticky passes, user-sticky fails", async () => {
  const group = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt": { uid: ROOT, mode: 0o775, kind: "dir" } }) });
  assert.deepEqual(group, { ok: false, reason: "dir" }, "a group-writable ancestor");
  const world = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt": { uid: ROOT, mode: 0o777, kind: "dir" } }) });
  assert.deepEqual(world, { ok: false, reason: "dir" }, "world-writable without sticky");
  const stickyRoot = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt": { uid: ROOT, mode: 0o1777, kind: "dir" } }) });
  assert.deepEqual(stickyRoot, { ok: true }, "a root-owned sticky 1777 ancestor passes (like /tmp)");
  const stickyUser = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt": { uid: UID, mode: 0o1777, kind: "dir" } }) });
  assert.deepEqual(stickyUser, { ok: false, reason: "dir" }, "the sticky exception is for ROOT-owned ancestors only");
  const foreign = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt": { uid: OTHER, mode: 0o755, kind: "dir" } }) });
  assert.deepEqual(foreign, { ok: false, reason: "dir" }, "an ancestor owned by another uid");
  const dir1777 = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt/team": { uid: UID, mode: 0o1777, kind: "dir" } }) });
  assert.deepEqual(dir1777, { ok: false, reason: "dir" }, "the dir itself may not be sticky-writable");
  const symlinked = await checkTeamTrust({ ...BASE, fs: fakeFs(GOOD, { "/opt/team": "/real/team" }) });
  assert.deepEqual(symlinked, { ok: false, reason: "dir" }, "realpath(dir) !== dir (a symlink in the chain)");
});

test("the script: symlink, directory, 0775, foreign owner -> script", async () => {
  const S = `/opt/team/${TEAM_SCRIPT}`;
  for (const [over, why] of [
    [{ uid: UID, mode: 0o755, kind: "symlink" as const }, "a symlink"],
    [{ uid: UID, mode: 0o755, kind: "dir" as const }, "a directory"],
    [{ uid: UID, mode: 0o775 }, "mode 0775"],
    [{ uid: OTHER, mode: 0o755 }, "owned by another uid"],
  ] as const) {
    const r = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [S]: over }) });
    assert.deepEqual(r, { ok: false, reason: "script" }, why);
  }
  const missing = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [S]: undefined } as unknown as Record<string, Entry>) });
  assert.deepEqual(missing, { ok: false, reason: "script" }, "the script is missing");
});

test("the lib: missing or 0666 -> lib; a symlink -> lib (regular file, not a link)", async () => {
  const L = `/opt/team/${TEAM_LIB}`;
  const missing = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [L]: undefined } as unknown as Record<string, Entry>) });
  assert.deepEqual(missing, { ok: false, reason: "lib" });
  const wide = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [L]: { uid: UID, mode: 0o666 } }) });
  assert.deepEqual(wide, { ok: false, reason: "lib" });
  const link = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [L]: { uid: UID, mode: 0o644, kind: "symlink" } }) });
  assert.deepEqual(link, { ok: false, reason: "lib" }, "the lib is not a symlink");
});

test("templates is walked recursively: foreign/writable files and symlinks fail templates", async () => {
  const T = "/opt/team/templates";
  const file = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [`${T}/protocol.md`]: { uid: UID, mode: 0o664 } }) });
  assert.deepEqual(file, { ok: false, reason: "templates" }, "a group-writable file deep inside");
  const link = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [`${T}/coord`]: { uid: UID, mode: 0o700, kind: "symlink" } }) });
  assert.deepEqual(link, { ok: false, reason: "templates" }, "a symlinked subdirectory");
  const isFile = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [T]: { uid: UID, mode: 0o644 } }) });
  assert.deepEqual(isFile, { ok: false, reason: "templates" }, "templates is not a directory");
  const wide = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, [T]: { uid: UID, mode: 0o777, kind: "dir" } }) });
  assert.deepEqual(wide, { ok: false, reason: "templates" }, "world-writable");
});

test("persona files: uid-only chain, no group/world write anywhere from home down", async () => {
  const HOME = "/home/u";
  const AG = `${HOME}/.pi/agent/agents`;
  const persona = `${AG}/architect.md`;
  const goodTable: Record<string, Entry> = {
    ...GOOD,
    [HOME]: { uid: UID, mode: 0o700, kind: "dir" },
    [`${HOME}/.pi`]: { uid: UID, mode: 0o700, kind: "dir" },
    [`${HOME}/.pi/agent`]: { uid: UID, mode: 0o700, kind: "dir" },
    [AG]: { uid: UID, mode: 0o700, kind: "dir" },
    [persona]: { uid: UID, mode: 0o600 },
  };
  assert.deepEqual(await checkTeamTrust({ ...BASE, fs: fakeFs(goodTable), home: HOME, personaFiles: [persona] }), { ok: true }, "a chain owned by the service user passes");
  for (const [over, why] of [
    [{ uid: OTHER, mode: 0o600 }, "the file owned by another uid"],
    [{ uid: UID, mode: 0o660 }, "a group-writable file"],
  ] as const) {
    const r = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...goodTable, [persona]: over }), home: HOME, personaFiles: [persona] });
    assert.deepEqual(r, { ok: false, reason: "persona" }, why);
  }
  const midDir = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...goodTable, [`${HOME}/.pi/agent`]: { uid: UID, mode: 0o770, kind: "dir" } }), home: HOME, personaFiles: [persona] });
  assert.deepEqual(midDir, { ok: false, reason: "persona" }, "a group-writable directory between home and the file");
  const rootOwned = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...goodTable, [HOME]: { uid: ROOT, mode: 0o755, kind: "dir" } }), home: HOME, personaFiles: [persona] });
  assert.deepEqual(rootOwned, { ok: false, reason: "persona" }, "the persona chain must be owned by uid ONLY (not root)");
});

test("pathDirs: no write bit even with sticky; ENOENT skipped; other errors fail", async () => {
  const PATHS: Record<string, Entry> = {
    "/": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/opt": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/usr": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/usr/bin": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/opt/team": { uid: UID, mode: 0o700, kind: "dir" },
    ["/opt/team/herdr-team-full.sh"]: { uid: UID, mode: 0o755 },
    "/opt/team/lib": { uid: UID, mode: 0o755, kind: "dir" },
    ["/opt/team/lib/herdr-team-lib.sh"]: { uid: UID, mode: 0o644 },
    "/opt/team/templates": { uid: UID, mode: 0o755, kind: "dir" },
  };
  const o = { ...BASE, fs: fakeFs(PATHS) };
  assert.deepEqual(await checkTeamTrust({ ...o, pathDirs: ["/usr/bin"] }), { ok: true }, "a root 0755 PATH dir");
  const wideFs = fakeFs({ ...PATHS, "/wide": { uid: UID, mode: 0o1777, kind: "dir" } });
  const sticky = await checkTeamTrust({ ...BASE, fs: wideFs, pathDirs: ["/wide"] });
  assert.deepEqual(sticky, { ok: false, reason: "path" }, "a pathDirs entry 1777 FAILS (no sticky exception here)");
  const group = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...PATHS, "/wide": { uid: ROOT, mode: 0o775, kind: "dir" } }), pathDirs: ["/wide"] });
  assert.deepEqual(group, { ok: false, reason: "path" }, "a group-writable entry");
  const foreignPath = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...PATHS, "/wide": { uid: OTHER, mode: 0o755, kind: "dir" } }), pathDirs: ["/wide"] });
  assert.deepEqual(foreignPath, { ok: false, reason: "path" }, "a foreign-owned entry");
  const missingDir = await checkTeamTrust({ ...BASE, fs: fakeFs(PATHS), pathDirs: ["/gone"] });
  assert.deepEqual(missingDir, { ok: true }, "a missing entry is skipped");
  const accErr = await checkTeamTrust({ ...BASE, fs: fakeFs(PATHS, {}, { "/wide": "EACCES" }), pathDirs: ["/wide"] });
  assert.deepEqual(accErr, { ok: false, reason: "path" }, "an EACCES fails");
  // a symlink to a writable dir fails too: realpath resolves it first
  const linkFs = fakeFs({ ...PATHS, "/wide": { uid: UID, mode: 0o1777, kind: "dir" } }, { "/link": "/wide" });
  const viaLink = await checkTeamTrust({ ...BASE, fs: linkFs, pathDirs: ["/link"] });
  assert.deepEqual(viaLink, { ok: false, reason: "path" }, "an entry that is a symlink to a writable dir");
});

test("the FIRST failing reason wins: dir before script before lib before templates before persona before path", async () => {
  const table: Record<string, Entry> = {
    "/": { uid: ROOT, mode: 0o777, kind: "dir" }, // everything wrong at once
    "/opt": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/opt/team": { uid: OTHER, mode: 0o1777, kind: "dir" },
    ["/opt/team/herdr-team-full.sh"]: { uid: OTHER, mode: 0o1777 },
    ["/opt/team/lib/herdr-team-lib.sh"]: { uid: OTHER, mode: 0o666 },
    "/opt/team/templates": { uid: OTHER, mode: 0o777, kind: "dir" },
  };
  const r = await checkTeamTrust({ ...BASE, fs: fakeFs(table), personaFiles: ["/home/u/.pi/agent/agents/x.md"], pathDirs: ["/wide"] });
  assert.deepEqual(r, { ok: false, reason: "dir" }, "dir first");
  const withGoodDir = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...table, "/": { uid: ROOT, mode: 0o755, kind: "dir" }, "/opt/team": { uid: UID, mode: 0o700, kind: "dir" } }) });
  assert.deepEqual(withGoodDir, { ok: false, reason: "script" }, "then script (the chain clean, the script still hostile)");
});

// --- B4 fix: the lib DIRECTORY is checked (M2); pathDirs ancestors are checked (m1) ----------------

test("the lib directory is checked before its file: 0775 -> lib (M2)", async () => {
  const r = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt/team/lib": { uid: UID, mode: 0o775, kind: "dir" } }) });
  assert.deepEqual(r, { ok: false, reason: "lib" }, "a group-writable lib directory");
  const symlink = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt/team/lib": { uid: UID, mode: 0o755, kind: "symlink" } }) });
  assert.deepEqual(symlink, { ok: false, reason: "lib" }, "the lib directory is not a symlink");
  const foreign = await checkTeamTrust({ ...BASE, fs: fakeFs({ ...GOOD, "/opt/team/lib": { uid: OTHER, mode: 0o755, kind: "dir" } }) });
  assert.deepEqual(foreign, { ok: false, reason: "lib" }, "a foreign-owned lib directory");
});

test("pathDirs ancestors are checked after realpath: a 0775 parent fails path (m1)", async () => {
  const PATHS: Record<string, Entry> = {
    "/": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/w": { uid: ROOT, mode: 0o775, kind: "dir" }, // a group-writable parent
    "/w/bin": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/opt": { uid: ROOT, mode: 0o755, kind: "dir" },
    "/opt/team": { uid: UID, mode: 0o700, kind: "dir" },
    ["/opt/team/herdr-team-full.sh"]: { uid: UID, mode: 0o755 },
    "/opt/team/lib": { uid: UID, mode: 0o755, kind: "dir" },
    ["/opt/team/lib/herdr-team-lib.sh"]: { uid: UID, mode: 0o644 },
    "/opt/team/templates": { uid: UID, mode: 0o755, kind: "dir" },
  };
  const r = await checkTeamTrust({ ...BASE, fs: fakeFs(PATHS), pathDirs: ["/w/bin"] });
  assert.deepEqual(r, { ok: false, reason: "path" }, "the entry itself is clean but its parent is not");
});

test("persona files with home undefined fail persona (m2, closed)", async () => {
  const r = await checkTeamTrust({ ...BASE, fs: fakeFs(GOOD), personaFiles: ["/home/u/.pi/agent/agents/x.md"], home: undefined, uid: UID });
  assert.deepEqual(r, { ok: false, reason: "persona" }, "no home: nothing is trusted");
});

test("[lc94-r5fix P2-4] gateTeam refuses a symlinked teamSetupDir (configured dir passed to checkTeamTrust)", async () => {
  const r = await gateTeam({
    host: true, dir: "/link", pathDirs: [], uid: UID,
    fs: fakeFs(GOOD, { "/link": "/opt/team" }),
  });
  assert.deepEqual(r, { ok: false, reason: "dir" });
});
