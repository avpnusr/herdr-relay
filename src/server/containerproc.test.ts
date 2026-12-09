// [lc35] T9a rows: the pure parsers over TEMP /proc trees (the ProcFs seam maps the
// /proc and /sys/fs/cgroup paths onto a temp fixture tree). Every row fails on the
// pre-T9a code (the module does not exist).
import test from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { containerOwns, resolveInit, type InspectInfo, type ProcFs } from "./containerproc.ts";

const mkProcFs = (root: string): ProcFs => ({
  readFile: async (p) => readFileSync(join(root, p), "utf8"),
  readdir: async (p) => readdirSync(join(root, p)),
  readlink: async (p) => readlinkSync(join(root, p)),
  stat: async (p) => { const st = statSync(join(root, p)); return { dev: st.dev, ino: st.ino, rdev: 0 }; },
  lstat: async (p) => { const st = lstatSync(join(root, p)); return { dev: st.dev, ino: st.ino, isSymbolicLink: () => st.isSymbolicLink() }; },
});

const wr = (root: string, p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const socketFd = (root: string, pid: string, ino: string) => {
  const dir = join(root, "proc", pid, "fd");
  mkdirSync(dir, { recursive: true });
  rmSync(join(dir, "3"), { force: true }); // a fresh setup replaces the fd link
  symlinkSync(`socket:[${ino}]`, join(dir, "3"));
};

test("T9a resolveInit: every identity fact must match; any mismatch or missing field is undefined", async () => {
  const root = mkdtempSync(join(tmpdir(), "hw-t9a-"));
  try {
    const expect = { name: "sess-a", instance: "abc12345", sessionDirSource: "/dd/container-sessions/sess-a/cfg/herdr/sessions/sess-a" };
    const base: InspectInfo = {
      id: "abc123def456",
      pid: 4321,
      labels: { "herdr-webui.session": "sess-a", "herdr-webui.instance": "abc12345" },
      mounts: [{ source: expect.sessionDirSource, destination: "/cfg/herdr/sessions/sess-a" }], // the INTERNAL shape: podman's capitalised keys are mapped at the runtime's parse boundary
    };
    wr(root, "/proc/4321/cgroup", `0::/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-${base.id}.scope\n`);
    const fs = mkProcFs(root);
    // all match -> info
    assert.deepEqual(await resolveInit(base, expect, fs), { pid: 4321, scope: `/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-${base.id}.scope` });
    // wrong session label
    assert.equal(await resolveInit({ ...base, labels: { ...base.labels, "herdr-webui.session": "other" } }, expect, fs), undefined);
    // wrong instance label (the live service's container)
    assert.equal(await resolveInit({ ...base, labels: { ...base.labels, "herdr-webui.instance": "ffffffff" } }, expect, fs), undefined);
    // wrong mount source
    assert.equal(await resolveInit({ ...base, mounts: [{ source: "/elsewhere", destination: "/cfg/herdr/sessions/sess-a" }] }, expect, fs), undefined);
    // a mount at the right destination with a DIFFERENT source
    assert.equal(await resolveInit({ ...base, mounts: [{ source: "/dd/container-sessions/other/cfg/herdr/sessions/sess-a", destination: "/cfg/herdr/sessions/sess-a" }] }, expect, fs), undefined);
    // a REUSED pid: /proc/<pid>/cgroup shows ANOTHER container's scope
    wr(root, "/proc/4321/cgroup", `0::/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-999999.scope\n`);
    assert.equal(await resolveInit(base, expect, fs), undefined, "the scope id must be the inspected id");
    // a missing 0:: line / a missing cgroup file / a missing mount
    wr(root, "/proc/4321/cgroup", "1:name=systemd:/\n");
    assert.equal(await resolveInit(base, expect, fs), undefined);
    rmSync(join(root, "proc/4321/cgroup"), { force: true });
    assert.equal(await resolveInit(base, expect, fs), undefined);
    wr(root, "/proc/4321/cgroup", `0::/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-${base.id}.scope\n`);
    assert.equal(await resolveInit({ ...base, mounts: [] }, expect, fs), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T9a containerOwns: exactly one listening inode of the IN-CONTAINER path, held by a scope pid - every deviation is false", async () => {
  const root = mkdtempSync(join(tmpdir(), "hw-t9a-owns-"));
  try {
    const init = { pid: 4321, scope: "/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-abc.scope" };
    const sock = "/cfg/herdr/sessions/sess-a/herdr.sock";
    const unixRow = (ino: number, flags: string, path: string) =>
      `ffff000000000000 0002 000 0${flags} 0001 01 ${ino} ${path}`;
    const setup = (rows: string[], holders: Array<{ pid: string; ino: number }>) => {
      wr(root, "/proc/4321/net/unix", "Num       RefCount Protocol Flags    Type St Inode Path\n" + rows.join("\n") + "\n");
      wr(root, `/sys/fs/cgroup${init.scope}/cgroup.procs`, holders.map((h) => h.pid).join("\n") + "\n");
      for (const h of holders) socketFd(root, h.pid, String(h.ino));
    };
    // one listening inode held by a scope pid -> true
    setup([unixRow(9876, "10000", sock)], [{ pid: "4321", ino: 9876 }]);
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), true);
    // two listening rows -> false (ambiguity is a refusal)
    setup([unixRow(9876, "10000", sock), unixRow(9877, "10000", sock)], [{ pid: "4321", ino: 9876 }]);
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // the inode held by a pid OUTSIDE the scope -> false: pid 5555 (NOT in cgroup.procs)
    // holds THE socket inode; the only scope pid holds another one - the walk counts
    // scope pids ONLY, so the outside holder never satisfies the proof
    wr(root, "/proc/4321/net/unix", "Num       RefCount Protocol Flags    Type St Inode Path\n" + unixRow(9876, "10000", sock) + "\n");
    wr(root, `/sys/fs/cgroup${init.scope}/cgroup.procs`, "4321\n");
    socketFd(root, "4321", "42"); // the scope pid holds ANOTHER socket
    socketFd(root, "5555", "9876"); // OUTSIDE the scope, holding the real inode
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // a CONNECTED row only (flags without 00010000) -> false
    setup([unixRow(9876, "0000", sock)], [{ pid: "4321", ino: 9876 }]);
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // spaces in the path: a space-padded DECOY row never matches; the real row still does
    setup([unixRow(9876, "10000", sock), unixRow(9877, "10000", `${sock} `)], [{ pid: "4321", ino: 9876 }]);
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), true);
    // a vanished fd: the holder's link is gone -> false
    setup([unixRow(9876, "10000", sock)], [{ pid: "4321", ino: 9876 }]);
    rmSync(join(root, "proc/4321/fd/3"), { force: true });
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // any read error (the net table missing) -> false
    rmSync(join(root, "proc/4321/net/unix"), { force: true });
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // zero rows -> false
    setup([], []);
    assert.equal(await containerOwns(sock, init, mkProcFs(root)), false);
    // [T9-fix m3] the fd walk is BOUNDED and the rows prove it: the socket holder sits
    // BEYOND the budget (fd 4096 of one pid; the 8999th of 9000 pids), so removing the
    // cap turns the walk into a true and the row red
    {
      const many = Array.from({ length: 4097 }, (_, i) => String(i));
      const procFs = mkProcFs(root);
      const capped: typeof procFs = {
        ...procFs,
        readdir: async (p) => (p === `/proc/${init.pid}/fd` ? many : []),
        readlink: async (p) => (p.endsWith("/4096") ? "socket:[9876]" : "socket:[42]"), // the holder is BEYOND the 4096 budget
      };
      wr(root, "/proc/4321/net/unix", "Num       RefCount Protocol Flags    Type St Inode Path\n" + unixRow(9876, "10000", sock) + "\n");
      wr(root, `/sys/fs/cgroup${init.scope}/cgroup.procs`, "4321\n");
      assert.equal(await containerOwns(sock, init, capped), false, "over the per-pid ulimit: refuse (the holder beyond the budget is never reached)");
    }
    {
      const procFs = mkProcFs(root);
      const capped: typeof procFs = {
        ...procFs,
        readdir: async (p) => (/^\/proc\/\d+\/fd$/.test(p) ? ["a", "b"] : []),
        readlink: async (p) => (p.startsWith("/proc/8999/") ? "socket:[9876]" : "socket:[42]"), // the holder is the LAST pid, beyond the 16k link budget
      };
      wr(root, "/proc/4321/net/unix", "Num       RefCount Protocol Flags    Type St Inode Path\n" + unixRow(9876, "10000", sock) + "\n");
      wr(root, `/sys/fs/cgroup${init.scope}/cgroup.procs`, Array.from({ length: 9000 }, (_, i) => i).join("\n") + "\n");
      assert.equal(await containerOwns(sock, init, capped), false, "over the total link budget: refuse (the holder beyond the budget is never reached)");
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// [lc35] T10 rows: the container pane size via the NSpid mapping. The fake deps serve
// per-test maps (the statuses, the opened-fd rdev, cgroup.procs); the spies record the
// opened pids, the stty FDS (never a path) and the closes. Every row fails on the
// pre-T10 code (the function does not exist).
import { containerPaneSize, isPtyMajorDefault, type ContainerPaneDeps } from "./containerproc.ts";

const INIT = { pid: 100, scope: "/user.slice/libpod-abc.scope" } as const;

const paneDeps = (o: {
  initNspid: string;
  statuses: Record<number, string | ((read: number) => string)>;
  rdev?: number;
  procs?: string | ((read: number) => string);
  processInfo?: number[];
  openUndefined?: boolean;
}) => {
  let reads = 0;
  const opened: number[] = [];
  const closed: number[] = [];
  const sttyFds: number[] = [];
  const readPaths: string[] = [];
  const deps: ContainerPaneDeps = {
    init: INIT,
    fs: {
      readFile: async (p: string) => {
        readPaths.push(p);
        if (p === "/proc/100/status") return `NSpid:\t${o.initNspid}\n`;
        const m = /^\/proc\/(\d+)\/status$/.exec(p);
        if (m !== null) {
          const v = o.statuses[Number(m[1])];
          if (v === undefined) throw new Error("ENOENT");
          reads += 1;
          return typeof v === "function" ? `NSpid:\t${v(reads)}\n` : `NSpid:\t${v}\n`;
        }
        if (p === `/sys/fs/cgroup${INIT.scope}/cgroup.procs`) return typeof o.procs === "function" ? o.procs(reads) : o.procs ?? "1000\n";
        throw new Error("ENOENT");
      },
      readdir: async () => [],
      readlink: async (p: string) => { readPaths.push(p); throw new Error("ENOENT"); },
      stat: async (p: string) => { readPaths.push(p); throw new Error("ENOENT"); },
      lstat: async (p: string) => { readPaths.push(p); throw new Error("ENOENT"); },
    },
    processInfo: async () => o.processInfo ?? [7],
    openPty: async (hostPid: number) => {
      opened.push(hostPid);
      if (o.openUndefined === true) return undefined; // the process exited: the magic link is gone
      return { fd: 42, rdev: o.rdev ?? 136 << 8 };
    },
    stty: async (fd: number) => { sttyFds.push(fd); return { cols: 120, rows: 40 }; },
    close: (fd: number) => { closed.push(fd); },
    isPtyMajor: isPtyMajorDefault,
  };
  return { deps, opened, closed, sttyFds, readPaths, get reads() { return reads; } };
};

test("T10 containerPaneSize: the NSpid mapping - a flat container, a NESTED namespace at the computed index, the deeper decoy, the tie, no match, the first-4 cap", async () => {
  // a flat container: init NSpid '100 7' (2 fields -> index 1); the scope pid 1000 maps pid 7
  let f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" } });
  assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 });
  assert.deepEqual(f.sttyFds, [42], "stty with the OPENED FD (no -F path re-resolved at exec)");
  assert.deepEqual(f.closed, [42], "the fd is closed after the lookup");
  // a NESTED namespace: the init's chain has 3 fields -> the container-level index is 2;
  // the matching process's OWN chain is the same depth, so its ctr pid sits at index 2
  f = paneDeps({ initNspid: "100\t200\t7", statuses: { 1000: "1000\t999\t7" } });
  assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 }, "matched at the computed container-level index");
  // the DEEPER decoy: a process one level DEEPER than the init, whose LAST field equals
  // 7 but whose field at the container-level index differs -> NOT chosen (a lazy
  // .at(-1) match would take it)
  f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t42\t7" } });
  assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, "the last-field match is not a container-level match");
  assert.deepEqual(f.sttyFds, [], "stty never ran");
  // the tie: two scope pids whose LAST field is 7, only one matching at the index: it wins
  f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t42\t7", 1001: "1001\t7\t9" }, procs: "1000\n1001\n" });
  assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 }, "the container-level match wins over the last-field tie");
  assert.deepEqual(f.opened, [1001], "the pty of the RIGHT host pid was opened");
  // no match -> undefined
  f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t8" } });
  assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined);
  // the FIRST 4 container pids only: a match that would only exist for the 5th pid is never sought
  const statuses: Record<number, string> = {};
  for (let i = 0; i < 10; i++) statuses[1000 + i] = `${1000 + i}\t${1000 + i + 4000}`; // nothing maps 7..100
  statuses[1000] = "1000\t7"; // 7 maps host 1000, but 7 is the 5th of the list
  f = paneDeps({ initNspid: "100\t7", statuses, processInfo: [70, 80, 90, 100, 7] });
  assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, "the 5th container pid is never sought");
  assert.deepEqual(f.sttyFds, []);
});

test("T17-fix2 BUG #1: the REAL procfs reads return non-empty text (st_size is 0 there: the bounded EOF loop is the reader) and a refusal THROWS", { timeout: 5000 }, async () => {
  const { realProcFs } = await import("./containerseams.ts");
  const pf = realProcFs();
  const cg = await pf.readFile("/proc/self/cgroup");
  assert.ok(cg.startsWith("0::"), "the cgroup line reads (non-empty)");
  const st = await pf.readFile("/proc/self/status");
  assert.ok(st.startsWith("Name:"), "the status file reads");
  // a refusal THROWS, never '' (an empty read would silently mismatch)
  await assert.rejects(pf.readFile("/proc/self/enoent-not-here"), "ENOENT throws");
  // the container-writable path keeps the st.size fd read: a planted FIFO refuses (empty), never blocks
  const h = mkdtempSync(join(tmpdir(), "hw-proc-"));
  try {
    const { execFileSync } = await import("node:child_process");
    const { realFsSeam } = await import("./containerseams.ts");
    execFileSync("mkfifo", [join(h, "fifo")]);
    const t0 = Date.now();
    await assert.rejects(realFsSeam().readFile(join(h, "fifo")), "the FIFO read refuses (a THROW) at once");
    assert.ok(Date.now() - t0 < 1000, "within 1 s, never a wedge");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T10-fix m1/m2: a pid reuse between the open and the re-check is refused; ONE map pass capped at 1024 statuses with an early stop; the fd is closed on every path", async () => {
  // m1: the map pass sees the matching NSpid, the RE-CHECK (after the open) sees a
  // REUSED pid: refused, no stty, the fd CLOSED
  {
    const f = paneDeps({
      initNspid: "100\t7",
      statuses: { 1000: (read) => (read <= 1 ? "1000\t7" : "1000\t9999") }, // reused after the map pass
    });
    assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, "the re-check refuses the reused pid");
    assert.deepEqual(f.sttyFds, [], "stty never ran on the reused pid's device");
    assert.deepEqual(f.closed, [42], "the opened fd is closed on the refusal path too");
  }
  // m1: the pid LEFT the scope between the map and the re-check (the second cgroup.procs
  // read no longer lists it): refused, the fd closed
  {
    const f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" }, procs: (read) => (read <= 1 ? "1000\n" : "1001\n") });
    assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, "no longer a scope pid: refused");
    assert.deepEqual(f.sttyFds, [], "stty never ran");
    assert.deepEqual(f.closed, [42], "the opened fd is closed on the refusal path");
  }
  // m2: ONE map pass, capped at the first 1024 procs: a 5000-proc scope reads <= 1024 statuses
  {
    const statuses: Record<number, string> = {};
    for (let i = 0; i < 5000; i++) statuses[1000 + i] = `${1000 + i}\t${1000 + i + 50000}`; // nothing maps 7
    let statusReads = 0;
    const f = paneDeps({ initNspid: "100\t7", statuses, procs: Array.from({ length: 5000 }, (_, i) => 1000 + i).join("\n") + "\n" });
    const orig = f.deps.fs.readFile;
    f.deps.fs.readFile = async (p: string) => { if (/^\/proc\/(?!100\/)/.test(p) && p.endsWith("/status")) statusReads += 1; return orig(p); };
    assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, "beyond the cap: no match");
    assert.ok(statusReads <= 1024, `ONE capped pass, read ${statusReads} statuses (never 4 x 5000)`);
  }
  // m2: the early stop - when the wanted pid is found at host 1003, no further statuses are read
  {
    const statuses: Record<number, string> = {};
    for (let i = 0; i < 5000; i++) statuses[1000 + i] = `${1000 + i}\t${1000 + i - 996}`; // host 1003 maps ctr 7
    let statusReads = 0;
    const f = paneDeps({ initNspid: "100\t7", statuses, procs: Array.from({ length: 5000 }, (_, i) => 1000 + i).join("\n") + "\n" });
    const orig = f.deps.fs.readFile;
    f.deps.fs.readFile = async (p: string) => { if (/^\/proc\/(?!100\/)/.test(p) && p.endsWith("/status")) statusReads += 1; return orig(p); };
    assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 });
    assert.ok(statusReads <= 5, `the early stop: ${statusReads} statuses, not the whole 5000`);
  }
});

test("T10 containerPaneSize: the pty check (a pipe/file/tty major refuses, 136..143 proceeds, ONE stty on the fd) and the pid-collision + failure rows", async () => {
  // major 136..143 proceeds: stty with the FD once
  for (const maj of [136, 140, 143]) {
    const f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" }, rdev: maj << 8 });
    assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 }, `major ${maj} proceeds`);
    assert.deepEqual(f.sttyFds, [42], "stty with the OPENED fd, once");
    assert.deepEqual(f.closed, [42]);
  }
  // a pipe (rdev 0), a real tty (major 4) and major 1 refuse: no stty at all
  for (const bad of [0, 4 << 8, 1 << 8]) {
    const f = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" }, rdev: bad });
    assert.equal(await containerPaneSize("sess-a", "p1", f.deps), undefined, `rdev ${bad} refuses`);
    assert.deepEqual(f.sttyFds, [], "stty never called");
    assert.deepEqual(f.closed, [42], "the fd is closed on the refuse path");
  }
  // the pid-collision row: the container pid 42 ALSO exists as a HOST process: the host
  // process is never consulted (only /proc/<scope-pid> paths are read)
  {
    const f = paneDeps({ initNspid: "100\t42", statuses: { 1000: "1000\t42" }, processInfo: [42] });
    assert.deepEqual(await containerPaneSize("sess-a", "p1", f.deps), { cols: 120, rows: 40 });
    assert.ok(!f.readPaths.some((p) => p === "/proc/42" || p.startsWith("/proc/42/")), "the host pid 42 is never consulted");
    assert.deepEqual(f.opened, [1000]);
  }
  // the failure rows: processInfo throws, an empty list, the magic link gone (the process
  // exited), a missing init NSpid, no container level -> undefined, never a throw
  {
    const throwing = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" } });
    throwing.deps.processInfo = () => Promise.reject(new Error("x"));
    assert.equal(await containerPaneSize("sess-a", "p1", throwing.deps), undefined);
    const empty = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" }, processInfo: [] });
    assert.equal(await containerPaneSize("sess-a", "p1", empty.deps), undefined);
    const gone = paneDeps({ initNspid: "100\t7", statuses: { 1000: "1000\t7" }, openUndefined: true });
    assert.equal(await containerPaneSize("sess-a", "p1", gone.deps), undefined, "the magic link vanished between the calls");
    assert.deepEqual(gone.closed, [], "nothing was opened, nothing to close");
    const noNspid = paneDeps({ initNspid: "", statuses: { 1000: "1000\t7" } });
    assert.equal(await containerPaneSize("sess-a", "p1", noNspid.deps), undefined, "no NSpid line on the init");
    const flatInit = paneDeps({ initNspid: "100", statuses: { 1000: "1000\t7" } });
    assert.equal(await containerPaneSize("sess-a", "p1", flatInit.deps), undefined, "no container level");
  }
});
