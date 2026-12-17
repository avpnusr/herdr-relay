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
        if (o.rmFails !== undefined && o.rmFails.includes(args[2] ?? "")) return { code: 1, stdout: "" };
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
    assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", CTR]], "rm -f with exactly that name");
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
