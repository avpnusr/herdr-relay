// [lc35] T16 rows: the startup reconcile with fakepodman + a fake systemctl. Every row
// fails on the pre-T16 code (the module does not exist). The ps argv is asserted to
// carry THIS instance's label filter; another instance's container never even appears.
import { tmpDir } from "./testtmp.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { capUsed, reconcile, type ReconcileDeps } from "./containerreconcile.ts";
import type { SessionModes } from "./sessionmodes.ts";
import { createSessionModes } from "./sessionmodes.ts";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = tmpDir("hw-t16-");
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const mkModes = (names: string[]): SessionModes => {
  const home = mkdtempSync(join(root, "modes-"));
  mkdirSync(join(home, ".local/share/herdr-webui"), { recursive: true, mode: 0o700 }); // the ideas-dir rules: 0700 or the file is corrupt
  const m = createSessionModes({ home, log: () => {} });
  for (const n of names) {
    assert.equal(m.set(n, { backend: "podman", dir: "/nonexistent-root-x" }), "ok", `set ${n}`);
  }
  return m;
};

const mkDeps = (o: {
  ps?: { code: number; stdout: string };
  isActive?: (unit: string) => boolean;
  rmFails?: string[];
  systemctlThrows?: boolean;
  onUnitGone?: (name: string, unit: string) => Promise<void>;
}) => {
  const podmanCalls: string[][] = [];
  const systemctlCalls: string[][] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const netUnits = {
    start: async () => { throw new Error("never"); },
    stop: async () => {},
    remove: async () => {},
    adopt: async () => ({ adopted: [], removed: [] }),
    ready: () => true,
  };
  const deps: ReconcileDeps = {
    modes: mkModes([]),
    netUnits,
    instance: "cafe1234",
    dataDir: join(root, "dd"), // [T16-m2] the stale check reads <dataDir>/container-sessions/<name>
    podman: async (args) => {
      podmanCalls.push([...args]);
      if (args[0] === "ps") return o.ps ?? { code: 0, stdout: "" };
      if (args[0] === "rm") {
        if (o.rmFails !== undefined && o.rmFails.includes(args.at(-1) ?? "")) return { code: 1, stdout: "" };
        return { code: 0, stdout: "" };
      }
      return { code: 0, stdout: "" };
    },
    systemctl: async (args) => {
      systemctlCalls.push([...args]);
      // [review HIGH 2b] a THROWN systemctl (the runner rejects) must read as LIVE: the
      // fake throws when the row asks for it
      if (o.systemctlThrows === true) throw new Error("systemctl hiccup");
      // [T17-fix m4] the reconcile asks `show -p ActiveState --value -- <unit>`: the fake
      // answers the ActiveState VALUE, and an 'activating' unit must read as LIVE too
      if (args[0] === "--user" && args[1] === "show") {
        const unit = args.at(-1) ?? "";
        return { code: 0, stdout: o.isActive?.(unit) ? "active" : "inactive" };
      }
      return { code: 0, stdout: "" };
    },
    ...(o.onUnitGone !== undefined ? { onUnitGone: o.onUnitGone } : {}),
    audit: { log: (event, fields) => { audits.push({ event, fields: fields ?? {} }); } },
  };
  return { deps, podmanCalls, systemctlCalls, audits };
};

const CTR = "herdr-webui-sess-a-0123abcd";

test("T16 the reconcile table: adopted vs removed vs never-touched", async () => {
  // active unit + container -> adopted, NOT removed
  {
    const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => true });
    const r = await reconcile({ ...f.deps, modes: mkModes(["sess-a"]) });
    assert.deepEqual(r.adopted, ["sess-a"], "adopted");
    assert.deepEqual(r.removed, [], "nothing removed");
    assert.ok(!f.podmanCalls.some((a) => a[0] === "rm"), "rm never called");
  }
  // inactive unit + a container of THIS instance with the right name -> podman rm -f once
  {
    const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false });
    const r = await reconcile(f.deps);
    assert.deepEqual(r.removed, ["sess-a"], "removed");
    assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", CTR]], "rm -f --time 2 with exactly that name");
    assert.deepEqual(f.audits.filter((a) => a.event === "container_orphan_removed"), [{ event: "container_orphan_removed", fields: { count: 1 } }], "audited once with the count");
  }
  // another instance's containers are ISOLATED BY THE LABEL FILTER: the ps argv carries
  // this instance's label, so the output can only ever contain this instance's containers.
  // The row pins the filter argv (the isolation mechanism) and that reconcile never
  // invents a container beyond the (already filtered) ps output.
  {
    const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => true });
    const r = await reconcile(f.deps);
    assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "ps"), [["ps", "-a", "--filter", "label=herdr-webui.instance=cafe1234", "--format", "{{.Names}}"]], "the ps argv carries THIS instance's label filter");
    assert.deepEqual(r.adopted, ["sess-a"], "only the filtered output is reconciled");
  }
  // a foreign name shape / a shell metacharacter: kept, never passed to argv
  {
    const f = mkDeps({ ps: { code: 0, stdout: `evil;rm -rf /\nplain-ctr-0123abcd\n` }, isActive: () => false });
    const r = await reconcile(f.deps);
    assert.deepEqual(r.removed, [], "foreign shapes kept");
    assert.ok(!f.podmanCalls.some((a) => a[0] === "rm"), "never passed to argv");
  }
  // a failing rm: audited once, no throw
  {
    const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false, rmFails: [CTR] });
    const r = await reconcile(f.deps);
    assert.deepEqual(r.removed, [], "not removed");
    assert.deepEqual(f.audits.filter((a) => a.event === "container_orphan_remove_failed"), [{ event: "container_orphan_remove_failed", fields: { name: "sess-a" } }], "audited once");
  }
  // a failing ps: nothing removed, nothing adopted
  {
    const f = mkDeps({ ps: { code: 1, stdout: "" } });
    const r = await reconcile(f.deps);
    assert.deepEqual(r, { adopted: [], removed: [] });
    assert.ok(!f.podmanCalls.some((a) => a[0] === "rm"), "nothing removed");
  }
  // mode-file entries: ONLY those whose session dir is GONE count as stale (T16-m2) -
  // a stopped-but-intact session is legitimate data and never fires the audit
  {
    const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => true });
    const sessDir = join(root, "dd", "container-sessions", "sess-intact");
    mkdirSync(sessDir, { recursive: true, mode: 0o700 });
    const r = await reconcile({ ...f.deps, modes: mkModes(["sess-a", "sess-intact", "sess-gone"]) });
    assert.deepEqual(r.adopted, ["sess-a"]);
    assert.deepEqual(f.audits.filter((a) => a.event === "container_modes_stale"), [{ event: "container_modes_stale", fields: { count: 1 } }], "only the dir-less entry counts");
    assert.ok(!f.podmanCalls.some((a) => a[0] === "rm"), "the owner's entries are never touched");
  }
});

test("T17-fix3 HIGH 2b: a THROWN systemctl reads as LIVE - the container is untouched, ZERO podman rm (the destructive path fails closed)", async () => {
  const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, systemctlThrows: true });
  const r = await reconcile(f.deps);
  assert.deepEqual(r.adopted, ["sess-a"], "the unknown state is LIVE: adopted, never reaped");
  assert.deepEqual(r.removed, [], "nothing removed");
  assert.ok(!f.podmanCalls.some((a) => a[0] === "rm"), "podman rm NEVER runs on a possibly-live container");
});

test("T16 capUsed: the file's names + the hub's running names not in the file, once each", () => {
  const modes = mkModes(["a", "b"]);
  assert.equal(capUsed(modes, []), 2, "the file's entries");
  assert.equal(capUsed(modes, ["b"]), 2, "a session in both counts ONCE");
  assert.equal(capUsed(modes, ["b", "c"]), 3, "a hub session not in the file adds 1");
  assert.equal(capUsed(modes, ["c", "d"]), 4, "two hub sessions add 2");
});

test("[af2-host A3-2 + af2-host-r rev 3] a container whose unit already stopped is reaped first, then gets the STOP-side callback with its unit; active and unknown never do", async () => {
  const calls: string[] = [];
  const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false, onUnitGone: async (name, unit) => { calls.push(`${name}:${unit}`); } });
  const origPodman = f.deps.podman;
  f.deps.podman = async (args) => { if (args[0] === "rm") calls.push("rm"); return origPodman(args); };
  const r = await reconcile(f.deps);
  assert.deepEqual(calls, ["rm", "sess-a:herdr-webui-sess-a-0123abcd.service"], "rm -f first, then the scan callback with the exact unit");
  assert.deepEqual(r.removed, ["sess-a"]);
  const active: string[] = [];
  const fa = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => true, onUnitGone: async (name) => { active.push(name); } });
  await reconcile(fa.deps);
  assert.deepEqual(active, [], "an active unit is adopted, never scanned as stopped");
  const unknown: string[] = [];
  const fu = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, systemctlThrows: true, onUnitGone: async (name) => { unknown.push(name); } });
  await reconcile(fu.deps);
  assert.deepEqual(unknown, [], "an unknown unit state fails closed as live: no scan, no rm");
});

test("[af2-host-r P1-1] an old inactive container and a new active container of one session: the callback carries the old unit, the active one is adopted", async () => {
  const oldCtr = "herdr-webui-sess-a-aaaaaaaa";
  const newCtr = "herdr-webui-sess-a-bbbbbbbb";
  const newUnit = `${newCtr}.service`;
  const oldUnit = `${oldCtr}.service`;
  const calls: string[] = [];
  const f = mkDeps({
    ps: { code: 0, stdout: `${oldCtr}\n${newCtr}\n` },
    isActive: (unit) => unit === newUnit,
    onUnitGone: async (name, unit) => { calls.push(`${name}:${unit}`); },
  });
  const r = await reconcile(f.deps);
  assert.deepEqual(r.adopted, ["sess-a"], "the new active container is adopted");
  assert.deepEqual(r.removed, ["sess-a"], "the old inactive one is removed");
  assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", oldCtr]]);
  assert.deepEqual(calls, [`sess-a:${oldUnit}`], "the callback names the OLD unit, so the caller can ignore it when the mode entry points at the new unit");
});

test("[af2-host-r P1-2] reconcile scans a session whose container vanished while the service was down, once, and only when stopScanned === false", async () => {
  const U = "herdr-webui-sess-a-0123abcd.service";
  const base = { backend: "podman" as const, dir: "/nonexistent-root-x", unit: U };
  const m = mkModes([]);
  assert.equal(m.set("sess-a", { ...base, stopScanned: false }), "ok");
  const calls: string[] = [];
  const f = mkDeps({ ps: { code: 0, stdout: "" }, isActive: () => false, onUnitGone: async (name, unit) => { calls.push(`${name}:${unit}`); } });
  await reconcile({ ...f.deps, modes: m });
  assert.deepEqual(calls, [`sess-a:${U}`], "vanished container: the owed STOP scan runs with its unit");

  for (const [note, entry] of [
    ["already scanned", { ...base, stopScanned: true }],
    ["old entry without the field", { ...base }],
    ["already tampered", { ...base, stopScanned: false, gitTamper: true }],
  ] as const) {
    const mm = mkModes([]);
    assert.equal(mm.set("sess-a", entry as never), "ok");
    const cc: string[] = [];
    const ff = mkDeps({ ps: { code: 0, stdout: "" }, isActive: () => false, onUnitGone: async (name, unit) => { cc.push(`${name}:${unit}`); } });
    await reconcile({ ...ff.deps, modes: mm });
    assert.deepEqual(cc, [], `${note}: never re-judged`);
  }
  // active unit: skipped
  {
    const mm = mkModes([]);
    assert.equal(mm.set("sess-a", { ...base, stopScanned: false }), "ok");
    const cc: string[] = [];
    const ff = mkDeps({ ps: { code: 0, stdout: "" }, isActive: () => true, onUnitGone: async (name, unit) => { cc.push(`${name}:${unit}`); } });
    await reconcile({ ...ff.deps, modes: mm });
    assert.deepEqual(cc, [], "the active unit's session is left alone");
  }
  // unknown/thrown systemctl fails closed as live
  {
    const mm = mkModes([]);
    assert.equal(mm.set("sess-a", { ...base, stopScanned: false }), "ok");
    const cc: string[] = [];
    const ff = mkDeps({ ps: { code: 0, stdout: "" }, systemctlThrows: true, onUnitGone: async (name, unit) => { cc.push(`${name}:${unit}`); } });
    await reconcile({ ...ff.deps, modes: mm });
    assert.deepEqual(cc, [], "unknown state fails closed: no scan");
  }
  // a unit handled in the loop is not scanned again
  {
    const mm = mkModes([]);
    assert.equal(mm.set("sess-a", { ...base, stopScanned: false }), "ok");
    const cc: string[] = [];
    const ff = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false, onUnitGone: async (name, unit) => { cc.push(`${name}:${unit}`); } });
    await reconcile({ ...ff.deps, modes: mm });
    assert.deepEqual(cc, [`sess-a:${U}`], "exactly one scan for the exact unit");
  }
});


test("[af2-host-r2 P2-2] reconcile snapshots the owed units before its first await: a session whose entry switches to a new unit during podman ps is not scanned", async () => {
  const U0 = "herdr-webui-sess-a-aaaaaaaa.service";
  const U1 = "herdr-webui-sess-a-bbbbbbbb.service";
  const m = mkModes([]);
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/nonexistent-root-x", unit: U0, stopScanned: false }), "ok");
  const calls: string[] = [];
  const f = mkDeps({ ps: { code: 0, stdout: "" }, isActive: () => false, onUnitGone: async (name, unit) => { calls.push(`${name}:${unit}`); } });
  const orig = f.deps.podman;
  f.deps.podman = async (args) => {
    if (args[0] === "ps") {
      // begin writes the NEW unit with stopScanned: false while reconcile waits for podman
      assert.equal(m.set("sess-a", { backend: "podman", dir: "/nonexistent-root-x", unit: U1, stopScanned: false }), "ok");
    }
    return orig(args);
  };
  await reconcile({ ...f.deps, modes: m });
  assert.deepEqual(calls, [], "the new inactive unit was not in the snapshot, so it is not scanned");
  assert.equal(m.get("sess-a")?.stopScanned, false, "the session being started still owes its own STOP scan");
  assert.equal(m.get("sess-a")?.unit, U1);
});

test("[af2-host-r2 P2-3] reconcile removes an orphan with rm -f --time 2 and marks the matching entry gitUnverified when rm fails", async () => {
  const U = `${CTR}.service`;
  const m = mkModes([]);
  assert.equal(m.set("sess-a", { backend: "podman", dir: "/nonexistent-root-x", unit: U, stopScanned: false }), "ok");
  const f = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false, rmFails: [CTR] });
  const r = await reconcile({ ...f.deps, modes: m });
  assert.deepEqual(r.removed, [], "nothing removed");
  assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", CTR]], "the rm argv has the short grace");
  assert.equal(m.get("sess-a")?.gitUnverified, true, "the failed removal leaves the pending STOP scan mark on the entry of that unit");
  assert.equal(m.get("sess-a")?.stopScanned, false, "the scan is still owed");
  assert.deepEqual(f.audits.filter((a) => a.event === "container_orphan_remove_failed"), [{ event: "container_orphan_remove_failed", fields: { name: "sess-a" } }]);
  // another unit: the entry is untouched
  const m2 = mkModes([]);
  assert.equal(m2.set("sess-a", { backend: "podman", dir: "/nonexistent-root-x", unit: "herdr-webui-sess-a-ffffffff.service", stopScanned: false }), "ok");
  const f2 = mkDeps({ ps: { code: 0, stdout: `${CTR}\n` }, isActive: () => false, rmFails: [CTR] });
  await reconcile({ ...f2.deps, modes: m2 });
  assert.equal(m2.get("sess-a")?.gitUnverified, undefined, "a different unit's entry is not marked");
});
