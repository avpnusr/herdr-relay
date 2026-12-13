// [lc41] T4: the probes. herdr resolves on the EFFECTIVE sessionPath (the config's
// sessionPath, else defaultSessionPath(home)) - never the app PATH; the version answer
// is the first token after "herdr " (the T0 shape); a mismatch is a BLOCKING question
// (default no, --yes refuses exit 1 - the flow rows live in features/core + install);
// the port is asked about only when start is chosen and no service is installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { probeHerdr, probeNode, probePort, probeSystemd, probeTool, effectiveSessionPath } from "./checks.ts";
import { fakeFs, fakeRunner, memFs } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import type { Ctx } from "./types.ts";

const UID = 1000;
const DIR = "/home/u/.config/herdr-webui";

const ctxOf = (o: { entries?: Record<string, FakeEntry>; sessionPath?: string; path?: string; runner?: ReturnType<typeof fakeRunner> } = {}): Pick<Ctx, "env" | "fs" | "home" | "repo" | "runner" | "bins" | "configDir" | "uid"> => ({
  env: { PATH: o.path ?? "/usr/bin:/bin", HOME: "/home/u" },
  fs: memFs({
    "/home/u": { kind: "dir", mode: 0o755, uid: UID },
    [DIR]: { kind: "dir", mode: 0o700, uid: UID },
    ...(o.entries ?? {}),
  }, UID),
  home: "/home/u",
  repo: "/home/u/dev/herdr-webui",
  runner: (o.runner ?? fakeRunner()).runner,
  bins: { node: "/usr/bin/node", systemctl: "/usr/bin/systemctl", herdr: "/session/bin/herdr" },
  configDir: DIR,
  uid: UID,
});

const herdir = (o: { version?: string; path?: string; sessionPath?: string } = {}): ReturnType<typeof fakeRunner> =>
  fakeRunner((r) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: `${o.version ?? "herdr 0.9.5"}\n` };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    return {};
  });

test("herdr found on the effective sessionPath, not the app PATH", async () => {
  // a config sessionPath wins over the ambient PATH; herdr lives THERE
  const cfg: Record<string, FakeEntry> = {
    [`${DIR}/config.json`]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ sessionPath: "/session/bin" }) },
    "/session/bin": { kind: "dir", mode: 0o755, uid: UID },
    "/session/bin/herdr": { kind: "file", mode: 0o755, uid: UID },
  };
  const r = await probeHerdr(ctxOf({ entries: cfg, path: "/usr/bin:/bin", runner: herdir() }) as never);
  assert.equal(r.path, "/session/bin/herdr", "resolved on the sessionPath");
  assert.equal(r.version, "0.9.5", "the first token after `herdr `");
  assert.ok(r.check.ok, "0.9.5 is the pinned version");
  // NO config: defaultSessionPath(home) = the ambient absolute PATH entries
  const r2 = await probeHerdr(ctxOf({
    path: "/session/bin:/usr/bin:/bin",
    entries: { "/session/bin": { kind: "dir", mode: 0o755, uid: UID }, "/session/bin/herdr": { kind: "file", mode: 0o755, uid: UID } },
    runner: herdir(),
  }) as never);
  assert.equal(r2.path, "/session/bin/herdr", "the default sessionPath comes from the ambient PATH");
  assert.equal(await effectiveSessionPath(ctxOf() as never), "/usr/bin:/bin", "no config: the absolute PATH entries");
});

test("herdr missing -> blocking check with the install hint", async () => {
  const r = await probeHerdr(ctxOf({ runner: herdir() }) as never);
  assert.equal(r.path, "", "nothing found");
  assert.equal(r.version, undefined);
  assert.equal(r.check.ok, false);
  assert.equal(r.check.level, "block");
  assert.ok(/install herdr/.test(r.check.text), "the text says what to do");
});

test("herdr version mismatch is a blocking check; the healthy versions pass", async () => {
  for (const v of ["0.9.4", "0.9.6", "1.0.0"]) {
    const r = await probeHerdr(ctxOf({
      entries: { "/usr/bin/herdr": { kind: "file", mode: 0o755, uid: UID } },
      runner: herdir({ version: `herdr ${v}` }),
    }) as never);
    assert.equal(r.check.ok, false, `${v} is not the pinned 0.9.5`);
    assert.equal(r.check.level, "block");
    assert.equal(r.check.id, "herdr-version");
    assert.ok(r.check.text.includes(v), "the text names the found version");
  }
  // a garbage answer is a mismatch too
  const r2 = await probeHerdr(ctxOf({ entries: { "/usr/bin/herdr": { kind: "file", mode: 0o755, uid: UID } }, runner: herdir({ version: "garbage" }) }) as never);
  assert.equal(r2.check.ok, false);
});

test("probeNode and probeSystemd", async () => {
  const ok = await probeNode(ctxOf({ runner: herdir() }) as never);
  assert.equal(ok.ok, true, "v22.23.5 >= 22.18");
  const old = await probeNode(ctxOf({
    runner: fakeRunner((r) => (r.opts.argv[1] === "--version" && r.opts.argv[0]?.endsWith("node") ? { code: 0, stdout: "v20.1.0\n" } : {})),
  }) as never);
  assert.equal(old.ok, false);
  assert.equal(old.level, "block");
  assert.ok(/Node/.test(old.text), "the text explains");
  const sd = await probeSystemd(ctxOf({ runner: herdir() }) as never);
  assert.equal(sd.ok, true, "running");
  const off = await probeSystemd(ctxOf({ runner: fakeRunner((r) => (r.opts.argv.includes("is-system-running") ? { code: 1, stdout: "offline\n" } : {})) }) as never);
  assert.equal(off.ok, false);
  assert.ok(/linger|machinectl/.test(off.text), "the explanation");
});

test("probeTool finds pi/jq/claude on the effective sessionPath", async () => {
  const entries: Record<string, FakeEntry> = {
    "/usr/bin/jq": { kind: "file", mode: 0o755, uid: UID },
    "/usr/bin/pi": { kind: "file", mode: 0o755, uid: UID },
  };
  const ctx = ctxOf({ entries }) as never;
  assert.equal((await probeTool(ctx, "jq")).path, "/usr/bin/jq");
  assert.equal((await probeTool(ctx, "pi")).path, "/usr/bin/pi");
  assert.equal((await probeTool(ctx, "claude")).path, "", "missing");
  assert.equal((await probeTool(ctx, "claude")).found, false);
});

test("probePort: a listening port is busy, a free one is not (the WHEN-asked rule is core's)", async () => {
  // a REAL listener: the probe must see it busy
  const srv = createServer(() => {});
  await new Promise<void>((res) => srv.listen(0, "127.0.0.1", () => res()));
  const busyPort = (srv.address() as { port: number }).port;
  const ctx = ctxOf() as never;
  assert.equal(await probePort(ctx, busyPort), true, "a listening port is busy");
  srv.close();
  await new Promise<void>((res) => srv.close(() => res()));
  let free = busyPort + 1;
  for (let i = 0; i < 20; i++) {
    if (!(await probePort(ctx, free))) break;
    free += 1;
  }
  assert.equal(await probePort(ctx, free), false, "a free port answers false");
});

test("[M4 bugfix] session-backends.json lives in the DATA dir: its dirs refuse resolution; unparsable fails closed", async () => {
  const { refusedDirs } = await import("./checks.ts");
  const { resolveBinary } = await import("./resolve.ts");
  const UID2 = 1000;
  const entries: Record<string, FakeEntry> = {
    "/home/u": { kind: "dir", mode: 0o755, uid: UID2 },
    "/home/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID2 },
    "/home/u/.local/share/herdr-webui": { kind: "dir", mode: 0o700, uid: UID2 },
    "/home/u/.local/share/herdr-webui/session-backends.json": { kind: "file", mode: 0o600, uid: UID2, content: JSON.stringify({ v: 1, sessions: { "s-a": { backend: "podman", dir: "/home/u/containers/proj" } } }) },
    "/home/u/containers/proj/bin": { kind: "dir", mode: 0o755, uid: UID2 },
    "/home/u/containers/proj/bin/node": { kind: "file", mode: 0o755, uid: UID2 },
  };
  const fs = fakeFs(entries, UID2);
  const ctx = { env: { PATH: "/home/u/containers/proj/bin", HOME: "/home/u" }, fs, home: "/home/u", repo: "/home/u/dev/herdr-webui", configDir: "/home/u/.config/herdr-webui", uid: UID2, dataDir: "/home/u/.local/share/herdr-webui" };
  const refuse = await refusedDirs(ctx as never);
  assert.ok(refuse.includes("/home/u/containers/proj"), "the mode-file dir IS in the refused list (read from the DATA dir, not the config dir)");
  const r = await resolveBinary("node", { env: ctx.env, uid: UID2, fs, refuse });
  assert.ok(!r.ok && r.reason === "forbidden_dir", "a binary under a container session dir refuses");
  // a config-dir copy (the OLD wrong location) changes nothing
  const entries2: Record<string, FakeEntry> = { ...entries, "/home/u/.config/herdr-webui/session-backends.json": { kind: "file", mode: 0o600, uid: UID2, content: JSON.stringify({ v: 1, sessions: { "s-x": { backend: "podman", dir: "/home/u/other" } } }) } };
  const refuse2 = await refusedDirs({ ...ctx, fs: fakeFs(entries2, UID2) } as never);
  assert.ok(!refuse2.includes("/home/u/other"), "the config dir is NOT read for the mode file");
  // unparsable: FAIL CLOSED (everything refuses)
  const entries3: Record<string, FakeEntry> = { ...entries, "/home/u/.local/share/herdr-webui/session-backends.json": { kind: "file", mode: 0o600, uid: UID2, content: "not json" } };
  const refuse3 = await refusedDirs({ ...ctx, fs: fakeFs(entries3, UID2) } as never);
  assert.ok(refuse3.includes("/"), "unparsable refuses everything (fail closed)");
});
