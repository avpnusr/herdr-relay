// The reach primitives ([lc35] T6): the pin and the reach root. The pin is the whole
// host-escape defence: a symlink refuses race-free (O_PATH|O_NOFOLLOW + fstat of THE FD),
// and a swap after the pin still reaches the ORIGINAL inode. The reach root is proven on
// a real temp filesystem: the hard link lands with nlink 2 and connects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { createReachRoot, pinSocket, reachDir, removeReachRoot, type PinDeps } from "./containerreach.ts";
import { setReachDataDir } from "./herdr/cli.ts";

const dirs: string[] = [];
// the trusted data dir for THIS file's process (node --test runs the whole file in one process):
// every createReachRoot row derives its reach root from it
const trustHome = mkdtempSync(join(tmpdir(), "hw-reach-trust-"));
dirs.push(trustHome);
setReachDataDir(join(trustHome, "appdata"));
const trustDir = join(trustHome, "appdata");
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-reach-"));
  dirs.push(d);
  return d;
};
process.on("exit", () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A real unix socket server that answers with its tag, so we can tell WHO answered. */
const unixServer = (path: string, tag: string): Promise<{ close(): void }> =>
  new Promise((resolve) => {
    const srv = createServer((s) => {
      s.on("data", () => s.write(tag));
    });
    srv.listen(path, () => resolve({ close: () => srv.close() }));
  });

const ask = (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const c = connect(path, () => c.write("who"));
    c.on("data", (d: Buffer) => { c.destroy(); resolve(d.toString("utf8")); });
    c.on("error", (e: Error) => reject(e));
  });

test("a real socket pins (also fails if O_PATH is dropped: ENXIO); a symlink, a file, a dir, a FIFO, a foreign socket refuse", async () => {
  const tag = `orig-${Math.random().toString(36).slice(2)}`;
  const sockPath = `/tmp/hw-reach-test-${Math.random().toString(36).slice(2)}`;
  const srv = await unixServer(sockPath, tag);
  try {
    const pinned = pinSocket(sockPath);
    assert.ok(pinned, "a real socket pins");
    assert.match(pinned!.path, /^\/proc\/self\/fd\/\d+$/);
    assert.equal(await ask(pinned!.path), tag, "connects through the fd path");
    assert.ok(pinned!.ino > 0, "the ino is captured");
    // an ABSOLUTE symlink to the socket: refused (fails on any lstat-then-connect impl: none is ever taken)
    const link = `${sockPath}-link`;
    symlinkSync(sockPath, link);
    assert.equal(pinSocket(link), undefined, "a symlink is refused race-free");
    // a regular file, a directory, a FIFO
    const h = tmp();
    writeFileSync(join(h, "file"), "x");
    assert.equal(pinSocket(join(h, "file")), undefined);
    assert.equal(pinSocket(h), undefined);
    assert.equal(spawnSync("mkfifo", [join(h, "fifo")]).status, 0, "mkfifo available");
    assert.equal(pinSocket(join(h, "fifo")), undefined, "a FIFO refuses");
    // a foreign-owner socket: injected fstat
    const foreign: PinDeps = {
      open: () => 7,
      fstat: () => ({ mode: 0o140000, uid: 12345, ino: 1 }),
      close: () => undefined,
    };
    assert.equal(pinSocket("/anywhere", foreign), undefined, "a foreign socket refuses");
    // release() closes exactly once (an injected close counter)
    let closes = 0;
    const counting: PinDeps = {
      open: () => 42,
      fstat: () => ({ mode: 0o140000, uid: process.getuid?.() ?? 0, ino: 7 }),
      close: () => { closes++; },
    };
    const once = pinSocket("/any", counting)!;
    once.release();
    once.release();
    assert.equal(closes, 1, "release closes exactly once");
    // the swap race: replace the socket with a symlink AFTER the pin - the pinned path still reaches the ORIGINAL server
    const otherPath = `/tmp/hw-reach-test-${Math.random().toString(36).slice(2)}`;
    const other = await unixServer(otherPath, `other-${Math.random().toString(36).slice(2)}`);
    try {
      const pinned2 = pinSocket(sockPath);
      assert.ok(pinned2);
      rmSync(sockPath);
      symlinkSync(otherPath, sockPath); // the swap: the PATH now points at the decoy
      assert.equal(await ask(pinned2!.path), tag, "the pinned fd still reaches the ORIGINAL inode");
      pinned2!.release();
    } finally {
      other.close();
    }
  } finally {
    srv.close();
  }
});

test("O_PATH and O_NOFOLLOW are both passed: the flags are captured and asserted AFTER the call", () => {
  const srvPath = "/no/matter"; // never opened: the deps are injected
  let seenFlags = 0;
  const deps: PinDeps = {
    open: (_p, flags) => {
      seenFlags = flags;
      throw new Error("ENOENT"); // missing: refused before the fstat
    },
    fstat: () => { throw new Error("unreachable"); },
    close: () => undefined,
  };
  assert.equal(pinSocket(srvPath, deps), undefined); // the call swallows, the flags live on
  assert.ok((seenFlags & 0o10000000) !== 0, "O_PATH must be passed (without it no socket can be opened at all: the real-socket row fails)");
  assert.ok((seenFlags & 0o400000) !== 0, "O_NOFOLLOW must be passed (fs.constants.O_NOFOLLOW = 0o400000 on Linux)");
});

test("batch3 M1a: a planted symlink at ANY level refuses and NOTHING is created at the target", async () => {
  const h = tmp();
  const dataDir = join(h, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const sessionDir = join(h, "sessions", "sess-a");
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const unix = createServer(() => undefined);
  await new Promise<void>((res) => unix.listen(join(sessionDir, "herdr.sock"), res));
  try {
    // for each level in [container-reach, <hex>, herdr, herdr/sessions, <name>]: plant a symlink to a decoy dir
    const reachRoot = join(dataDir, "r", "abcd1234");
    const levels = [join(dataDir, "r"), reachRoot, join(reachRoot, "herdr"), join(reachRoot, "herdr", "sessions"), join(reachRoot, "herdr", "sessions", "sess-a")];
    for (const level of levels) {
      const decoy = join(h, "decoy-" + Math.random().toString(36).slice(2));
      mkdirSync(decoy, { recursive: true });
      mkdirSync(join(level, ".."), { recursive: true, mode: 0o700 });
      try { rmSync(level, { recursive: true }); } catch { /* gone */ }
      symlinkSync(decoy, level);
      const r = await createReachRoot({ dataDir, hex: "abcd1234", name: "sess-a", sessionDir, sockets: ["herdr.sock"] });
      assert.ok(!r.ok, `a symlink at ${level} refuses`);
      assert.deepEqual(readdirSync(decoy), [], "the decoy target is still EMPTY");
      rmSync(level);
    }
  } finally {
    unix.close();
  }
});

test("M3: a failure never rmSyncs a caller-chosen dir (the removal uses the TRUSTED dataDir)", async () => {
  const h = tmp();
  const callerDir = join(h, "other-data"); // a DIFFERENT dataDir in the call: the root derives from the TRUSTED dir, and the removal too
  mkdirSync(callerDir, { recursive: true, mode: 0o700 });
  const sessionDir = join(h, "sessions", "sess-a");
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const reachRoot = join(trustDir, "r", "ffff0000");
  mkdirSync(join(trustDir, "r"), { recursive: true, mode: 0o700 });
  const decoy = join(h, "decoy-target");
  mkdirSync(decoy, { recursive: true });
  symlinkSync(decoy, reachRoot);
  const r = await createReachRoot({ dataDir: callerDir, hex: "ffff0000", name: "sess-a", sessionDir, sockets: ["herdr.sock"] });
  assert.ok(!r.ok, "the symlinked level refuses");
  assert.ok(existsSync(reachRoot), "the symlink itself stays (levelsOk false: never rm'd)");
  assert.deepEqual(readdirSync(decoy), [], "the decoy is untouched");
  assert.deepEqual(readdirSync(callerDir), [], "the caller-chosen dir is untouched");
});

test("createReachRoot: the pinned sockets are hard-linked into the synthetic root (nlink 2, real connect); a planted symlink never links", async () => {
  const h = tmp();
  const dataDir = join(h, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const sessionDir = join(h, "sessions", "sess-a");
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  try {
    const inPlace = `${sessionDir}/herdr.sock`;
    // recreate a listening socket IN the session dir
    const tag2 = `inplace-${Math.random().toString(36).slice(2)}`;
    const unix = createServer((s) => s.on("data", () => s.write(tag2)));
    await new Promise<void>((res) => unix.listen(inPlace, res));
    const r = await createReachRoot({ dataDir, hex: "abcd1234", name: "sess-a", sessionDir, sockets: ["herdr.sock"] });
    assert.ok(r.ok, "the root is built");
    assert.equal(r.ok && r.root, reachDir(trustDir, "abcd1234"));
    const link = join(reachDir(trustDir, "abcd1234"), "herdr", "sessions", "sess-a", "herdr.sock");
    assert.ok(existsSync(link), "the hard link exists");
    assert.equal(statSync(link).nlink, 2, "nlink 2: a real hard link");
    assert.equal(await ask(link), tag2, "the link connects to the ORIGINAL server");
    unix.close();
    removeReachRoot(trustDir, "abcd1234");
    assert.ok(!existsSync(reachDir(trustDir, "abcd1234")), "removed");
    // a planted symlink at the socket: never linked
    const decoyPath = `/tmp/hw-reach-test-${Math.random().toString(36).slice(2)}`;
    const decoy = await unixServer(decoyPath, `decoy-${Math.random().toString(36).slice(2)}`);
    try {
      symlinkSync(decoyPath, inPlace);
      const bad = await createReachRoot({ dataDir, hex: "abcd1234", name: "sess-a", sessionDir, sockets: ["herdr.sock"] });
      assert.ok(!bad.ok, "a planted symlink is refused at the pin");
      assert.ok(!existsSync(join(reachDir(trustDir, "abcd1234"), "herdr", "sessions", "sess-a", "herdr.sock")), "no link was made");
    } finally {
      decoy.close();
    }
    // a bad hex refuses
    assert.ok(!(await createReachRoot({ dataDir, hex: "xyz", name: "sess-a", sessionDir, sockets: [] })).ok);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});


test("m2 race: a 1000-iteration swap loop never links a decoy (temp-name + ino verify + rename)", async () => {
  const h = tmp();
  const dataDir = join(h, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const sessionDir = join(h, "sessions", "sess-a");
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const realPath = join(sessionDir, "herdr.sock");
  const decoyPath = join(h, "decoy.sock");
  let decoyConnections = 0;
  const decoyTag = `decoy-${Math.random().toString(36).slice(2)}`;
  const decoy = createServer((s) => { decoyConnections++; s.write(decoyTag); });
  await new Promise<void>((res) => decoy.listen(decoyPath, res));
  const realInos = new Set<number>(); // every REAL socket the swapper ever created
  let stopSwapping = false;
  let realSrv: ReturnType<typeof createServer> | null = null;
  const swapper = (async (): Promise<void> => {
    let flip = false;
    while (!stopSwapping) {
      // close and remove the previous phase's entry first
      if (realSrv) { realSrv.close(); realSrv = null; }
      try { rmSync(realPath); } catch { /* gone */ }
      if (flip) {
        symlinkSync(decoyPath, realPath); // the decoy phase: a planted symlink
        await new Promise((r) => setTimeout(r, 1));
      } else {
        // the real phase: a LIVE socket held open for a few ms so the pin can catch it
        const unix = createServer(() => undefined);
        await new Promise<void>((res) => unix.listen(realPath, res));
        try { realInos.add(lstatSync(realPath).ino); } catch { /* raced */ }
        realSrv = unix;
        await new Promise((r) => setTimeout(r, 4));
      }
      flip = !flip;
    }
    if (realSrv) realSrv.close();
  })();
  let okCount = 0;
  let refuseCount = 0;
  const sampledAnswers: string[] = [];
  try {
    for (let i = 0; i < 1000; i++) {
      rmSync(join(trustDir, "r"), { recursive: true, force: true });
      const r = await createReachRoot({ dataDir, hex: "abcd1234", name: "sess-a", sessionDir, sockets: ["herdr.sock"] });
      if (r.ok) {
        okCount++;
        const link = join(r.root, "herdr", "sessions", "sess-a", "herdr.sock");
        const st = lstatSync(link); // the link exists: it must be a REAL socket with a known ino
        assert.ok(st.isSocket(), "every accepted link is a socket");
        assert.ok(realInos.has(st.ino), "every accepted link names a REAL socket inode (never the decoy's)");
        if (i % 50 === 0) {
          // a sampled connect through the link: the pinned-inode server answers
          try { sampledAnswers.push(await askTimeout(link, 500)); } catch { /* the real server may already be closed by the swapper: fine */ }
        }
      } else refuseCount++;
    }
  } finally {
    stopSwapping = true;
    await swapper;
    decoy.close();
  }
  assert.ok(okCount > 0, "the loop produced accepted links");
  assert.equal(decoyConnections, 0, "the decoy host sockets got ZERO connections through a reach link");
  assert.ok(sampledAnswers.every((a) => a !== decoyTag), "no sampled connect reached the decoy");
});

/** ask() with a timeout: a vanished socket must not hang the row. */
const askTimeout = (path: string, ms: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const c = connect(path, () => c.write("who"));
    const timer = setTimeout(() => { c.destroy(); reject(new Error("timeout")); }, ms);
    c.on("data", (d: Buffer) => { clearTimeout(timer); c.destroy(); resolve(d.toString("utf8")); });
    c.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
