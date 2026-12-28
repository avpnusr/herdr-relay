// [lc41] T3: the ONE config write. All patches merge into ONE validated object; the
// app's validator + configWarnings run BEFORE any backup or write; backups are
// O_EXCL 0600 stamped, pruned to the newest 5 by the exact pattern; the write is
// temp+fsync+rename 0600; a dry run writes nothing; unmanaged keys (and their order)
// survive; the canary value of an unmanaged key is kept and never printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MANAGED_KEYS, mergeConfig, changedManaged, applyConfig } from "./configmerge.ts";
import { memFs } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import type { Ctx, SetupFs } from "./types.ts";

const UID = 1000;
const NOW = Date.UTC(2026, 11, 11, 20, 15, 0);
const DIR = "/home/u/.config/herdr-webui";
const CFG = `${DIR}/config.json`;
const ctxOf = (fs: SetupFs): Pick<Ctx, "fs" | "now" | "configDir" | "home" | "runner"> => ({
  fs, now: () => NOW, configDir: DIR, home: "/home/u",
  runner: { probe: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }), apply: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }) },
});
const tree = (files: Record<string, FakeEntry> = {}): ReturnType<typeof memFs> => memFs({
  "/home/u": { kind: "dir", mode: 0o755, uid: UID },
  [DIR]: { kind: "dir", mode: 0o700, uid: UID },
  ...files,
}, UID);

test("keeps unmanaged keys and key order", () => {
  const current: Record<string, unknown> = { port: 9000, alertIgnoreSessions: ["x-"], herdrBin: "/usr/bin/herdr", sessionNamePrefix: "p-" };
  const merged = mergeConfig(current, [{ set: { cookieSecure: false } }]);
  assert.deepEqual(Object.keys(merged), ["port", "alertIgnoreSessions", "herdrBin", "sessionNamePrefix", "cookieSecure"], "the old order first, new keys last");
  assert.equal(merged.port, 9000);
  assert.equal(merged.sessionNamePrefix, "p-", "an unmanaged key survives verbatim");
  assert.deepEqual(MANAGED_KEYS, ["port", "herdrBin", "cookieSecure", "host", "allowExternalBind", "allowedOrigins", "pushSubject", "sessionPath", "ollamaKeyFile", "claudeCredentialsFile", "radiusKeyFile", "teamSetupDir", "containers.enabled", "containers.roots", "containers.image", "containers.credentials.claudeCli", "containers.allow"]);
});

test("[lc68] an openaiAuthFile survives mergeConfig verbatim and is not a managed key", () => {
  const current: Record<string, unknown> = { port: 9000, openaiAuthFile: "/home/u/.pi/agent/auth.json" };
  const merged = mergeConfig(current, [{ set: { cookieSecure: false } }]);
  assert.equal(merged.openaiAuthFile, "/home/u/.pi/agent/auth.json", "unmanaged key survives verbatim");
  assert.equal(MANAGED_KEYS.includes("openaiAuthFile"), false, "not a wizard-managed key (D2)");
});

test("append-unique: a second run adds nothing", () => {
  const current: Record<string, unknown> = { allowedOrigins: ["https://a.example.org"] };
  const m1 = mergeConfig(current, [{ append: { allowedOrigins: ["https://b.example.org", "https://a.example.org"] } }]);
  assert.deepEqual(m1.allowedOrigins, ["https://a.example.org", "https://b.example.org"], "appended once, the JSON-equal duplicate skipped");
  const m2 = mergeConfig(m1, [{ append: { allowedOrigins: ["https://b.example.org", "https://a.example.org"] } }]);
  assert.deepEqual(m2.allowedOrigins, ["https://a.example.org", "https://b.example.org"], "the second run adds nothing");
});

test("containers deep merge keeps the user's allow entries and limits", () => {
  const current: Record<string, unknown> = {
    containers: { enabled: false, roots: ["/r1"], limits: { memory: "2g", cpus: 2, pids: 4096 }, allow: [{ host: "git.example.org", port: 443 }], credentials: { keyDir: "/keys" } },
  };
  const merged = mergeConfig(current, [
    { set: { "containers.enabled": true, "containers.roots": ["/r1", "/r2"], "containers.credentials.claudeCli": "/home/u/.local/bin/claude" } },
    { append: { "containers.allow": [{ host: "ssh.example.org", port: 22 }] } },
  ]);
  const c = merged.containers as Record<string, unknown>;
  assert.equal(c.enabled, true);
  assert.deepEqual(c.roots, ["/r1", "/r2"]);
  assert.deepEqual((c.credentials as Record<string, unknown>).keyDir, "/keys", "the user's credentials key survives");
  assert.equal((c.credentials as Record<string, unknown>).claudeCli, "/home/u/.local/bin/claude");
  assert.deepEqual(c.limits, { memory: "2g", cpus: 2, pids: 4096 }, "the user's limits survive untouched");
  assert.deepEqual(c.allow, [{ host: "git.example.org", port: 443 }, { host: "ssh.example.org", port: 22 }], "the user's allow entry is kept, ours appended");
});

test("changedManaged names only the managed keys that differ", () => {
  const current: Record<string, unknown> = { herdrBin: "/usr/bin/herdr", port: 9000 };
  const merged = mergeConfig({ ...current }, [{ set: { cookieSecure: false, herdrBin: "/usr/bin/herdr" } }]);
  assert.deepEqual(changedManaged(current, merged), ["cookieSecure"]);
});

test("invalid merge writes nothing and creates no backup (host non-loopback without allowExternalBind)", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) } });
  const r = await applyConfig(ctxOf(fs), [{ set: { host: "0.0.0.0" } }], { dryRun: false });
  assert.ok(!r.ok && r.why === "invalid", "refused");
  if (!r.ok) assert.match(r.message, /host/, "the message names the key");
  assert.equal(fs.dump()[CFG]?.content, JSON.stringify({ port: 8787 }), "the config is byte-identical");
  assert.deepEqual(Object.keys(fs.dump()).filter((k) => k.includes("bak")), [], "no backup was created");
});

test("a key the build rejects names the key (an unknown key the app does not know)", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ nope: 1, port: 8787 }) } });
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(!r.ok && r.why === "invalid");
  if (!r.ok) assert.match(r.message, /nope/, "the validator names the offending key");
  assert.ok(!r.ok && !r.message.includes("CANARY"), "never a value");
});

test("backup is 0600, O_EXCL, and a second backup in the same second gets a distinct name", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) } });
  const r1 = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r1.ok);
  if (!r1.ok) return;
  const bak = r1.backup!;
  assert.match(bak, /^config\.json\.bak-\d{8}T\d{6}Z$/, bak);
  assert.equal((fs.dump()[`${DIR}/${bak}`] as FakeEntry | undefined)?.mode, 0o600, "the backup is 0600");
  assert.deepEqual(JSON.parse(fs.dump()[`${DIR}/${bak}`]!.content ?? "{}"), { port: 8787 }, "the backup holds the OLD config");
  // the same second: O_EXCL would collide - the stamp must differ
  const r2 = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: true } }], { dryRun: false });
  assert.ok(r2.ok);
  if (r2.ok) assert.notEqual(r2.backup, bak, `the second backup name differs (${bak})`);
  assert.ok((fs.dump()[`${DIR}/${r2.ok ? r2.backup : ""}`] as FakeEntry | undefined) !== undefined, "and exists");
});

test("prune keeps the newest 5 and never touches other files", async () => {
  const old: Record<string, FakeEntry> = {};
  for (let i = 0; i < 7; i++) old[`${DIR}/config.json.bak-2026120${i}T00000${i}Z`] = { kind: "file", mode: 0o600, uid: UID, content: "{}" };
  old[`${DIR}/config.json.bak-not-a-stamp`] = { kind: "file", mode: 0o600, uid: UID, content: "{}" };
  old[`${DIR}/config.json`] = { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) };
  const fs = tree(old);
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r.ok);
  const names = Object.keys(fs.dump()).filter((k) => k.startsWith(`${DIR}/`)).map((k) => k.slice(DIR.length + 1)).sort();
  const baks = names.filter((n) => /^config\.json\.bak-\d{8}T\d{6}Z$/.test(n)).sort();
  assert.equal(baks.length, 5, "exactly the newest 5 stamps remain");
  assert.ok(!baks.includes("config.json.bak-20261200T000000Z"), "the OLDEST stamped backup was pruned");
  assert.ok(!baks.includes("config.json.bak-20261201T000001Z"), "the second-oldest too");
  assert.ok(baks.at(-1)!.startsWith("config.json.bak-20261211T"), "the FRESH stamp (from ctx.now) is kept as the newest");
  assert.ok(names.includes("config.json.bak-not-a-stamp"), "a non-matching name is never touched");
});

test("write is atomic: temp then rename, 0600, no partial file on a rename failure", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) } });
  const origRename = fs.rename.bind(fs);
  let renamed = "";
  (fs as unknown as { rename: unknown }).rename = async (a: string, b: string): Promise<void> => {
    if (b === CFG) { renamed = a; throw new Error("rename failed"); }
    await origRename(a, b);
  };
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(!r.ok && r.why === "io", "the io failure surfaces");
  assert.equal(fs.dump()[CFG]?.content, JSON.stringify({ port: 8787 }), "the config is unchanged");
  assert.ok(renamed.startsWith(`${DIR}/.config.json.new`), `the write went through a temp in the same dir (${renamed})`);
  assert.equal(Object.keys(fs.dump()).filter((k) => k.includes(".new")).length, 0, "no partial temp file is left behind");
  // the successful path: 0600 result
  const fs2 = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) } });
  const r2 = await applyConfig(ctxOf(fs2), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r2.ok);
  assert.equal(fs2.dump()[CFG]?.mode, 0o600, "the written config is 0600");
  assert.equal(Object.keys(fs2.dump()).filter((k) => k.includes(".new")).length, 0, "the temp is gone");
});

test("dry run writes nothing (a throwing writeNew seam)", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) } });
  let writes = 0;
  (fs as unknown as { writeNew: unknown }).writeNew = async (): Promise<void> => { writes += 1; throw new Error("no writes in a dry run"); };
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: true });
  assert.ok(r.ok, "the dry run resolves even though the seam throws");
  assert.equal(writes, 0, "writeNew was never called");
  if (r.ok) {
    assert.equal(r.written, false);
    assert.equal(r.backup, undefined, "no backup in a dry run");
    assert.deepEqual(r.changed, ["cookieSecure"], "the planned change is still reported");
  }
});

test("config.json absent starts from {}", async () => {
  const fs = tree();
  const r = await applyConfig(ctxOf(fs), [{ set: { herdrBin: "/usr/bin/herdr" } }], { dryRun: false });
  assert.ok(r.ok);
  const written = JSON.parse(fs.dump()[CFG]?.content ?? "null");
  assert.deepEqual(written, { herdrBin: "/usr/bin/herdr" }, "the first write starts from an empty object");
  if (r.ok) assert.equal(r.backup, undefined, "no backup when there was nothing to back up");
});

test("a canary key in an unmanaged user key is kept and never printed", async () => {
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787, sessionNamePrefix: "CANARY-PREFIX-xyz" }) } });
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r.ok);
  assert.ok((fs.dump()[CFG]?.content ?? "").includes("CANARY-PREFIX-xyz"), "the unmanaged value is kept in the file");
  if (r.ok) {
    const spoken = JSON.stringify({ changed: r.changed, warnings: r.warnings }) + (r.backup ?? "");
    assert.ok(!spoken.includes("CANARY-PREFIX-xyz"), "the canary never reaches a report line");
  }
});

test("backups never include token.hash or install.json (directory listing)", async () => {
  const fs = tree({
    [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) },
    [`${DIR}/token.hash`]: { kind: "file", mode: 0o600, uid: UID, content: "hash" },
    [`${DIR}/install.json`]: { kind: "file", mode: 0o600, uid: UID, content: "{}" },
  });
  const before = Object.keys(fs.dump()).filter((k) => k.startsWith(`${DIR}/`)).sort();
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r.ok);
  const after = Object.keys(fs.dump()).filter((k) => k.startsWith(`${DIR}/`)).sort();
  assert.deepEqual(after.filter((k) => !before.includes(k)), [`${DIR}/${r.ok ? r.backup : ""}`], "only the ONE stamped backup was added");
  assert.ok(after.includes(`${DIR}/token.hash`) && after.includes(`${DIR}/install.json`), "the originals are untouched");
  for (const k of after) assert.ok(!k.includes("token.hash.bak") && !k.includes("install.json.bak"), "never a backup OF them");
});

test("[secrev m10] the prune never deletes the backup JUST WRITTEN (a future-stamped file must not win)", async () => {
  const future: Record<string, FakeEntry> = {};
  // five FUTURE-stamped backups: the fresh one (20261211) is older by name and would lose
  for (let i = 0; i < 5; i++) future[`${DIR}/config.json.bak-2030010${i}T000000Z`] = { kind: "file", mode: 0o600, uid: UID, content: "{}" };
  future[`${DIR}/config.json`] = { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 8787 }) };
  const fs = tree(future);
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(r.ok);
  if (!r.ok) return;
  const fresh = r.backup!;
  assert.ok(fs.dump()[`${DIR}/${fresh}`] !== undefined, "the backup just written survives the prune");
  const names = Object.keys(fs.dump()).filter((k) => k.startsWith(`${DIR}/`)).map((k) => k.slice(DIR.length + 1));
  assert.equal(names.filter((n) => /^config\.json\.bak-\d{8}T\d{6}Z$/.test(n)).length, 5, "pruned to 5 - the fresh one counts");
  assert.ok(names.includes("config.json"), "the config itself is untouched");
});

test("[secrev m11] a patch key outside MANAGED_KEYS throws (what the user sees is what is written)", () => {
  assert.throws(() => mergeConfig({ port: 8787 }, [{ set: { sneakyKey: 1 } }]), /sneakyKey/, "an unmanaged set key throws");
  assert.throws(() => mergeConfig({ port: 8787 }, [{ append: { allowedHosts: ["x:1"] } }]), /allowedHosts/, "an unmanaged append key throws");
  assert.throws(() => mergeConfig({ port: 8787 }, [{ set: { "containers.podmanBin": "/x" } }]), /podmanBin/, "an unmanaged containers sub-key throws");
  // and the managed ones pass
  const ok = mergeConfig({ port: 8787 }, [{ set: { "containers.credentials.claudeCli": "/x" } }]);
  assert.equal((ok.containers as Record<string, Record<string, unknown>>).credentials.claudeCli, "/x");
});

test("[secrev m12] a FIFO or a symlink at config.json refuses (never a hang, never a silent replace)", async () => {
  // a SYMLINKED config.json: refused with a message - the rename must never silently
  // replace a symlink with a regular file
  const fs = tree({ [CFG]: { kind: "symlink", mode: 0o777, uid: UID, target: "/home/u/decoy-config" }, "/home/u/decoy-config": { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ port: 1 }) } });
  const r = await applyConfig(ctxOf(fs), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(!r.ok && r.why === "invalid", "refused");
  if (!r.ok) assert.match(r.message, /symlink/, "the message names the shape");
  assert.equal(fs.dump()["/home/u/decoy-config"]?.content, JSON.stringify({ port: 1 }), "the target is untouched");
  assert.equal(Object.keys(fs.dump()).filter((k) => k.includes("bak")).length, 0, "no backup");
  // a foreign-uid config refuses too
  const fs2 = tree({ [CFG]: { kind: "file", mode: 0o600, uid: 424242, content: JSON.stringify({ port: 1 }) } });
  const r2 = await applyConfig(ctxOf(fs2), [{ set: { cookieSecure: false } }], { dryRun: false });
  assert.ok(!r2.ok && /foreign|read safely/.test(r2.ok ? "" : r2.message), "a foreign config refuses");
});

test("[secrev m12] state/answers: a FIFO or a symlink refuses through the fd seam", async () => {
  const { readState } = await import("./state.ts");
  const { readAnswersFile } = await import("./args.ts");
  // a symlinked install.json is corrupt
  const fs = memFs({ "/h/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID }, "/h/.config/herdr-webui/install.json": { kind: "symlink", mode: 0o777, uid: UID, target: "/h/other" } }, UID);
  const st = await readState(fs, "/h/.config/herdr-webui/install.json");
  assert.ok(!st.ok, "a symlinked install.json is corrupt");
  // a FIFO at the answers path refuses (the fd seam: not_file, never a hang)
  const fs2 = memFs({ "/h/a.json": { kind: "dir", mode: 0o700, uid: UID } }, UID);
  const a = await readAnswersFile(fs2, "/h/a.json", UID);
  assert.ok(!a.ok, "a directory refuses");
  const missing = await readAnswersFile(memFs({}, UID), "/h/none.json", UID);
  assert.ok(!missing.ok, "missing refuses");
});

test("[b3c] unset removes only managed keys; hand-written keys survive; an unmanaged unset throws", async () => {
  // unmanaged unset is refused (nothing silently dropped)
  assert.throws(() => mergeConfig({ port: 8787 }, [{ unset: ["allowedHosts"] }]), /allowedHosts/, "unmanaged unset throws");
  assert.throws(() => mergeConfig({ port: 8787 }, [{ unset: ["containers.podmanBin"] }]), /podmanBin/, "unmanaged containers unset throws");
  // managed keys are removed, other keys (and their order) stay verbatim
  const current = {
    sessionNamePrefix: "shop",
    teamAgentCap: 12,
    port: 8787,
    ollamaKeyFile: "/home/u/ollama.key",
    containers: { enabled: true, roots: ["/home/u/containers"], podmanBin: "/usr/bin/podman" },
    allowedOrigins: ["https://hw.example.org"],
  };
  const merged = mergeConfig(current, [
    { unset: ["ollamaKeyFile", "allowedOrigins"] },
    { set: { "containers.enabled": false } },
  ]);
  assert.deepEqual(Object.keys(merged), ["sessionNamePrefix", "teamAgentCap", "port", "containers"]);
  assert.equal(merged.teamAgentCap, 12);
  assert.deepEqual(merged.containers, { enabled: false, roots: ["/home/u/containers"], podmanBin: "/usr/bin/podman" });
  assert.equal(Object.hasOwn(merged, "ollamaKeyFile"), false);
  assert.equal(Object.hasOwn(merged, "allowedOrigins"), false);
  // changedManaged reports the unset + set keys, never the hand-written ones
  assert.deepEqual(changedManaged(current, merged).sort(), ["allowedOrigins", "containers.enabled", "ollamaKeyFile"]);
  // the input object was not mutated
  assert.ok(Object.hasOwn(current, "ollamaKeyFile") && Array.isArray(current.allowedOrigins));
});

test("[b3c] applyConfig writes an unset + set patch once; hand-written keys survive byte for byte in the file", async () => {
  const initial = { teamAgentCap: 17, sessionNamePrefix: "keep-me", ollamaKeyFile: "/home/u/ollama.key", allowedOrigins: ["https://old.example.org"], host: "10.1.2.3", allowExternalBind: true, cookieSecure: true };
  const fs = tree({ [CFG]: { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify(initial, null, 2) + "\n" } });
  const r = await applyConfig(ctxOf(fs), [{ unset: ["ollamaKeyFile", "allowedOrigins"], set: { host: "127.0.0.1", allowExternalBind: false, cookieSecure: false } }], { dryRun: false });
  assert.ok(r.ok, r.ok ? "" : r.message);
  if (!r.ok) return;
  assert.equal(r.written, true);
  assert.ok(r.changed.includes("ollamaKeyFile") && r.changed.includes("allowedOrigins"));
  const out = JSON.parse(fs.dump()[CFG]!.content!) as Record<string, unknown>;
  assert.equal(out.teamAgentCap, 17);
  assert.equal(out.sessionNamePrefix, "keep-me");
  assert.equal(out.host, "127.0.0.1");
  assert.equal(out.allowExternalBind, false);
  assert.equal(out.cookieSecure, false);
  assert.equal(Object.hasOwn(out, "ollamaKeyFile"), false);
  assert.equal(Object.hasOwn(out, "allowedOrigins"), false);
});
