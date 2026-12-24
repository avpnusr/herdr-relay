// [lc40] T5: the team capability check (containerteamcap): the OCI runtime minimum
// (decision 3 + the T0-measured multi-line version string), the image-rev label, the
// bridge tree packages, the teamSetupDir shape + trust; the 60 s caching of the two
// podman execs and the NEVER-cached stats/readdir/trust; the change-only
// container_team_unavailable audit. All fakes, no podman, no disk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTeamCapability, imageRevOk, ociRuntimeOk, TEAM_DIR_ENTRIES, TEAM_IMAGE_LABEL, TEAM_IMAGE_REV } from "./containerteamcap.ts";
import type { ContainersConfig } from "./containersconfig.ts";

const cfg = {
  enabled: true, podmanBin: "/usr/bin/podman", image: "localhost/herdr-webui-agent", roots: [],
  limits: { memory: "2g", cpus: 2, pids: 4096 }, teamLimits: { memory: "8g", cpus: 4, pids: 4096 },
  maxSessions: 2, maxTeamSessions: 1,
  credentials: { piAgentFrom: "/h/.pi/agent", piInstallDir: "/h/i", nodeDir: "/h/n", bridgeDir: "/bridge", claudeTokenFile: "/h/t", keyDir: "/h/k" },
  signingAgentDir: "/h/s", allow: [],
} as unknown as ContainersConfig;

const info = (name: string, version: string): string => JSON.stringify({ host: { ociRuntime: { name, version, path: "/usr/bin/" + name } } });
// the T0-measured shape: a MULTI-LINE version string whose first line carries the name and the numbers
const RUNC = (v: string): string => info("runc", `runc version ${v}\ncommit: v${v}-0-g46365c62\nspec: 1.3.0\ngo: go1.27.4\nlibseccomp: 2.6.0`);

test("ociRuntimeOk: the runc minimum (1.2.8, 1.3.3, >= 1.4), crun always refused (MIN_CRUN undefined), garbage/missing refused", () => {
  // runc: minor 2 needs patch >= 8, minor 3 needs patch >= 3, minor >= 4 ok, below 1.2 refused
  const table: Array<[string, boolean]> = [
    ["1.2.7", false], ["1.2.8", true], ["1.2.9", true],
    ["1.3.2", false], ["1.3.3", true], ["1.4.0", true], ["1.5.3", true],
    ["1.1.9", false], ["1.0.0", false], ["0.9.1", false], ["2.0.0", true],
  ];
  for (const [v, ok] of table) assert.equal(ociRuntimeOk(JSON.parse(RUNC(v))), ok, `runc ${v}`);
  // the name from the SAME line (the version string's own first word), not the name field alone
  assert.equal(ociRuntimeOk(JSON.parse(info("runc", "crun version 1.5.0\n"))), false, "a lying name field: the line-1 word wins");
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 1.5.0\n"))), false, "crun is refused (no fixed version measured, MIN_CRUN undefined)");
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 99.0.0\n"))), false, "crun any version refused");
  // garbage and missing shapes
  for (const bad of [undefined, null, "x", {}, { host: {} }, { host: { ociRuntime: {} } }, { host: { ociRuntime: { name: "runc" } } }, { host: { ociRuntime: { name: "runc", version: "garbage" } } }, { host: { ociRuntime: { name: "runc", version: "" } } }]) {
    assert.equal(ociRuntimeOk(bad), false, `garbage ${JSON.stringify(bad ?? null)!.slice(0, 40)}`);
  }
  // the version may also be a single line
  assert.equal(ociRuntimeOk(JSON.parse(info("runc", "runc version 1.2.8"))), true, "a single-line version");
});

test("imageRevOk: trim + ^[0-9]+$ + >= TEAM_IMAGE_REV (2); the T0 shapes (empty for missing, never <no value>)", () => {
  assert.equal(TEAM_IMAGE_REV, 2, "the pinned rev");
  assert.equal(TEAM_IMAGE_LABEL, "herdr-webui.image-rev", "the label name");
  for (const [out, ok] of [
    ["2\n", true], ["2", true], ["3\n", true], [" 3 \n", true],
    ["1\n", false], ["\n", false], ["", false], ["<no value>\n", false], ["x\n", false], ["2.5\n", false], ["-1\n", false], ["02\n", true],
  ] as Array<[string, boolean]>) assert.equal(imageRevOk(out), ok, JSON.stringify(out));
});

const mkDeps = (o: {
  info?: { code: number; stdout: string };
  label?: { code: number; stdout: string };
  tree?: boolean;
  entries?: readonly string[];
  trust?: boolean;
} = {}) => {
  const calls: string[][] = [];
  const stats: string[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  let clock = 1_000_000;
  return {
    calls, stats, audits,
    advance: (ms: number) => { clock += ms; },
    deps: {
      exec: async (args: readonly string[]) => {
        calls.push([...args]);
        if (args[0] === "info") return o.info ?? { code: 0, stdout: RUNC("1.5.3") };
        if (args[0] === "image") return o.label ?? { code: 0, stdout: "2\n" };
        return { code: 1, stdout: "" };
      },
      exists: async (p: string) => { stats.push(p); return o.tree !== false; },
      stat: async (p: string) => {
        stats.push(p);
        return p.endsWith("/personas") ? { uid: process.getuid?.() ?? 0, mode: 0o040755, isFile: false } : { uid: process.getuid?.() ?? 0, mode: 0o644, isFile: true };
      },
      readdir: async (p: string) => {
        stats.push(p);
        if (p.endsWith("/lib")) return ["herdr-team-lib.sh"];
        if (p.endsWith("/personas")) return ["frontend-developer.md"];
        return [...(o.entries ?? TEAM_DIR_ENTRIES)];
      },
      trust: async () => { stats.push("trust"); return o.trust !== false; },
      now: () => clock,
      audit: { log: (event: string, fields: Record<string, string | number>) => { audits.push({ event, fields }); } },
    },
  };
};
const DIR = "/opt/deployed-team";
const mk = (o: Parameters<typeof mkDeps>[0], noDir = false) => {
  const d = mkDeps(o);
  return { ...d, cap: createTeamCapability(cfg, noDir ? undefined : DIR, d.deps as never) };
};

test("check(): the happy path and the exact podman execs; each why in order: podman, image (label, tree), root (unset, trust, shape)", async () => {
  // happy: ok, no audit
  const ok = mk({});
  assert.deepEqual(await ok.cap.check(), { ok: true });
  assert.deepEqual(ok.audits, [], "a healthy install logs nothing");
  assert.deepEqual(ok.calls, [["info", "--format", "json"], ["image", "inspect", "--format", '{{index .Labels "herdr-webui.image-rev"}}', "localhost/herdr-webui-agent"]], "the two podman execs");
  assert.deepEqual(ok.stats, ["/bridge/node_modules/pi-intercom/package.json", "/bridge/node_modules/pi-ollama-cloud/package.json", "/bridge/node_modules/tsx/package.json", "trust", DIR, `${DIR}/DEPLOYED_FROM`, `${DIR}/herdr-team-small.sh`, `${DIR}/specialists.json`, `${DIR}/personas`, `${DIR}/personas`, `${DIR}/personas/frontend-developer.md`, `${DIR}/lib`], "the tree stats, the trust, the readdirs, the deploy stats and the personas walk - never cached");
  // why podman: the OCI runtime below the minimum (or a failed info exec)
  const badRunc = mk({ info: { code: 0, stdout: RUNC("1.2.7") } });
  assert.deepEqual(await badRunc.cap.check(), { ok: false, why: "podman" }, "runc 1.2.7");
  assert.deepEqual(badRunc.audits.at(-1), { event: "container_team_unavailable", fields: { what: "oci" } }, "what: oci");
  const failedInfo = mk({ info: { code: 1, stdout: "" } });
  assert.deepEqual(await failedInfo.cap.check(), { ok: false, why: "podman" }, "a failed info exec");
  // why image: the label (missing, rc 125, below the rev) and the tree packages
  for (const label of [{ code: 0, stdout: "\n" }, { code: 125, stdout: "" }, { code: 0, stdout: "1\n" }]) {
    const bad = mk({ label });
    assert.deepEqual(await bad.cap.check(), { ok: false, why: "image" }, `label ${JSON.stringify(label)}`);
    assert.deepEqual(bad.audits.at(-1), { event: "container_team_unavailable", fields: { what: "image" } }, "what: image");
  }
  const noTree = mk({ tree: false });
  assert.deepEqual(await noTree.cap.check(), { ok: false, why: "image" }, "a missing tree package");
  assert.deepEqual(noTree.audits.at(-1), { event: "container_team_unavailable", fields: { what: "tree" } }, "what: tree");
  // why root: teamSetupDir unset, trust failed, the deploy dir shape wrong
  const unset = mk({}, true);
  assert.deepEqual(await unset.cap.check(), { ok: false, why: "root" }, "teamSetupDir unset");
  assert.deepEqual(unset.audits.at(-1), { event: "container_team_unavailable", fields: { what: "teamdir" } }, "what: teamdir");
  const untrusted = mk({ trust: false });
  assert.deepEqual(await untrusted.cap.check(), { ok: false, why: "root" }, "checkTeamTrust failed");
  assert.deepEqual(untrusted.audits.at(-1), { event: "container_team_unavailable", fields: { what: "teamdir" } });
  // the shape: an extra entry, a missing entry, and a SYMLINKED entry (the readdir names
  // match, trust catches it -> root either way)
  for (const entries of [
    ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib", "templates", "extra"],
    ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib"],
    ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib", "personas", "templates"],
    ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib", "personas", "templates", "specialists.json", "extra"],
  ]) {
    const bad = mk({ entries });
    assert.deepEqual(await bad.cap.check(), { ok: false, why: "root" }, `shape ${JSON.stringify(entries)}`);
  }
  const sym = mk({ entries: TEAM_DIR_ENTRIES, trust: false });
  assert.deepEqual(await sym.cap.check(), { ok: false, why: "root" }, "a symlinked entry: the names match, the trust check catches it");
  assert.equal(TEAM_DIR_ENTRIES.length, 7);
  assert.deepEqual([...TEAM_DIR_ENTRIES].sort(), ["DEPLOYED_FROM", "herdr-team-full.sh", "herdr-team-small.sh", "lib", "personas", "specialists.json", "templates"]);
});

test("caching: the info/label verdicts are cached 60 s (no second podman exec), the stats/readdir/trust NEVER; audit only on change", async () => {
  const d = mkDeps({});
  const cap = createTeamCapability(cfg, DIR, d.deps as never);
  assert.deepEqual(await cap.check(), { ok: true });
  const execs = d.calls.length;
  const stats = d.stats.length;
  assert.deepEqual(await cap.check(), { ok: true }, "still ok");
  assert.equal(d.calls.length, execs, "no new podman exec within 60 s");
  assert.equal(d.stats.length, stats + 12, "the tree stats + trust + the readdirs + the deploy stats + the personas walk ran AGAIN (never cached)");
  // after 60 s the podman execs re-run
  d.advance(61_000);
  assert.deepEqual(await cap.check(), { ok: true });
  assert.equal(d.calls.length, execs + 2, "both execs re-ran after the window");
  // the audit is change-only: the same why logs once, a RETURN after an ok logs again
  const bad = mkDeps({ info: { code: 0, stdout: RUNC("1.2.7") } });
  const cap2 = createTeamCapability(cfg, DIR, bad.deps as never);
  assert.deepEqual(await cap2.check(), { ok: false, why: "podman" });
  assert.deepEqual(await cap2.check(), { ok: false, why: "podman" });
  assert.equal(bad.audits.filter((a) => a.event === "container_team_unavailable").length, 1, "the same why logs once");
  // the WHY changing (podman -> image) logs the new what once (past the 60 s cache window)
  bad.advance(61_000);
  (bad.deps as { exec: unknown }).exec = async (args: readonly string[]) =>
    args[0] === "info" ? { code: 0, stdout: RUNC("1.5.3") } : { code: 0, stdout: "\n" };
  assert.deepEqual(await cap2.check(), { ok: false, why: "image" });
  assert.equal(bad.audits.filter((a) => a.event === "container_team_unavailable").length, 2, "the new why logs");
  // trustNow() answers the trust seam directly (execTeam calls it before every exec)
  assert.equal(await cap2.trustNow(), true);
});

// --- [lc40] T5-FIX (secrev m2/m3/m6): the version triple, the crun compare, the deploy file shapes --

test("m2: pre-release and distro-suffixed builds are REFUSED (the version triple must END)", () => {
  for (const v of ["1.4.0-rc.2", "1.2.8-rc.1", "1.5.3+ds1", "1.5.3~ds1"]) {
    assert.equal(ociRuntimeOk(JSON.parse(RUNC(v))), false, `runc ${v} refused`);
  }
  assert.equal(ociRuntimeOk(JSON.parse(RUNC("1.2.8"))), true, "the plain triple still passes");
  assert.equal(ociRuntimeOk(JSON.parse(info("runc", "runc version 1.5.3\ncommit: v1.5.3\n"))), true, "a newline after the triple ends it");
});

test("m3: the crun minimum is a NUMERIC triple compare (1.10.0 >= 1.9.0; a string compare would say no), via the test-only seam", () => {
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 1.10.0\n")), "1.9.0"), true, "1.10.0 >= 1.9.0 numerically");
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 1.8.9\n")), "1.9.0"), false, "below the minimum");
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 1.9.0\n")), "1.9.0"), true, "exactly the minimum");
  assert.equal(ociRuntimeOk(JSON.parse(info("crun", "crun version 1.10.0\n"))), false, "without a recorded MIN_CRUN every crun is refused");
});

test("m6: DEPLOYED_FROM, herdr-team-small.sh and specialists.json are regular; personas/ files are regular .md; all ours-or-root, no write bits; lib/ holds EXACTLY herdr-team-lib.sh", async () => {
  const ours = process.getuid?.() ?? 0;
  const mk6 = (o: {
    deployed?: { uid: number; mode: number; isFile: boolean } | "missing";
    small?: { uid: number; mode: number; isFile: boolean } | "missing";
    specialists?: { uid: number; mode: number; isFile: boolean } | "missing";
    personas?: { uid: number; mode: number; isFile: boolean } | "missing";
    personaEntries?: readonly string[];
    personaFile?: { uid: number; mode: number; isFile: boolean } | "missing";
    libEntries?: readonly string[];
  } = {}) => {
    const d = mkDeps({});
    const stat = async (p: string) => {
      if (p.endsWith("/DEPLOYED_FROM")) {
        if (o.deployed === "missing") throw new Error("ENOENT");
        return o.deployed ?? { uid: ours, mode: 0o644, isFile: true };
      }
      if (p.endsWith("/herdr-team-small.sh")) {
        if (o.small === "missing") throw new Error("ENOENT");
        return o.small ?? { uid: ours, mode: 0o644, isFile: true };
      }
      if (p.endsWith("/specialists.json")) {
        if (o.specialists === "missing") throw new Error("ENOENT");
        return o.specialists ?? { uid: ours, mode: 0o644, isFile: true };
      }
      if (p.endsWith("/personas")) {
        if (o.personas === "missing") throw new Error("ENOENT");
        return o.personas ?? { uid: ours, mode: 0o040755, isFile: false };
      }
      if (p.includes("/personas/")) {
        if (o.personaFile === "missing") throw new Error("ENOENT");
        return o.personaFile ?? { uid: ours, mode: 0o644, isFile: true };
      }
      throw new Error("ENOENT");
    };
    const readdir = async (p: string) => {
      if (p.endsWith("/lib")) return [...(o.libEntries ?? ["herdr-team-lib.sh"])];
      if (p.endsWith("/personas")) return [...(o.personaEntries ?? ["frontend-developer.md"])];
      return [...TEAM_DIR_ENTRIES];
    };
    const deps = { ...d.deps, stat, readdir } as never;
    return { cap: createTeamCapability(cfg, DIR, deps), audits: d.audits };
  };
  // healthy
  assert.deepEqual(await mk6().cap.check(), { ok: true }, "the healthy shape passes");
  // every bad DEPLOYED_FROM / small.sh / specialists.json shape refuses root
  for (const [note, over] of [
    ["DEPLOYED_FROM a dir", { deployed: { uid: ours, mode: 0o644, isFile: false } }],
    ["DEPLOYED_FROM foreign-uid", { deployed: { uid: 424242, mode: 0o644, isFile: true } }],
    ["DEPLOYED_FROM group-writable", { deployed: { uid: ours, mode: 0o664, isFile: true } }],
    ["DEPLOYED_FROM world-writable", { deployed: { uid: ours, mode: 0o646, isFile: true } }],
    ["small.sh missing", { small: "missing" }], // readdir still lists it: the stat refuses
    ["small.sh foreign-uid", { small: { uid: 424242, mode: 0o644, isFile: true } }],
    ["small.sh a dir", { small: { uid: ours, mode: 0o755, isFile: false } }],
    ["specialists.json missing", { specialists: "missing" }],
    ["specialists.json foreign-uid", { specialists: { uid: 424242, mode: 0o644, isFile: true } }],
    ["specialists.json a dir", { specialists: { uid: ours, mode: 0o755, isFile: false } }],
    ["specialists.json group-writable", { specialists: { uid: ours, mode: 0o664, isFile: true } }],
    ["specialists.json world-writable", { specialists: { uid: ours, mode: 0o646, isFile: true } }],
    ["personas missing", { personas: "missing" }],
    ["personas a file", { personas: { uid: ours, mode: 0o644, isFile: true } }],
    ["personas foreign-uid", { personas: { uid: 424242, mode: 0o040755, isFile: false } }],
    ["personas group-writable", { personas: { uid: ours, mode: 0o040775, isFile: false } }],
    ["personas world-writable", { personas: { uid: ours, mode: 0o040757, isFile: false } }],
    ["personas a symlink", { personas: { uid: ours, mode: 0o120777, isFile: false } }],
    ["personas empty", { personaEntries: [] }],
    ["persona bad name", { personaEntries: ["../evil.md"] }],
    ["persona not .md", { personaEntries: ["frontend-developer.txt"] }],
    ["persona missing", { personaFile: "missing" }],
    ["persona foreign-uid", { personaFile: { uid: 424242, mode: 0o644, isFile: true } }],
    ["persona a dir", { personaFile: { uid: ours, mode: 0o755, isFile: false } }],
    ["persona group-writable", { personaFile: { uid: ours, mode: 0o664, isFile: true } }],
    ["persona world-writable", { personaFile: { uid: ours, mode: 0o646, isFile: true } }],
  ] as Array<[string, Parameters<typeof mk6>[0]]>) {
    const bad = mk6(over ?? {});
    assert.deepEqual(await bad.cap.check(), { ok: false, why: "root" }, `${note}: refused`);
    assert.deepEqual(bad.audits.at(-1), { event: "container_team_unavailable", fields: { what: "teamdir" } }, `${note}: what teamdir`);
  }
  // root-owned entries are fine (a root-made deploy)
  assert.deepEqual(await mk6({ deployed: { uid: 0, mode: 0o644, isFile: true }, specialists: { uid: 0, mode: 0o644, isFile: true }, personas: { uid: 0, mode: 0o040755, isFile: false }, personaFile: { uid: 0, mode: 0o644, isFile: true } }).cap.check(), { ok: true }, "root-owned deploy entries pass");
  // lib/ must hold EXACTLY herdr-team-lib.sh
  for (const entries of [[], ["herdr-team-lib.sh", "extra.sh"], ["other.sh"], ["herdr-team-lib.sh", "subdir"]] as Array<readonly string[]>) {
    const bad = mk6({ libEntries: entries });
    assert.deepEqual(await bad.cap.check(), { ok: false, why: "root" }, `lib ${JSON.stringify(entries)}: refused`);
  }
});
