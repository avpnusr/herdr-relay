// deploy/ideas/install.sh against a TEMP HOME only (nothing real is touched: the owner installs it at the end).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(REPO, "deploy", "ideas", "install.sh");
const NODE_DIR = dirname(process.execPath);

/** A temp root with a HOME inside it; `outside` is a sentinel dir next to it whose content must never change. */
function setup() {
  const root = tmpDir("hw-ideas-install-");
  const home = join(root, "home");
  mkdirSync(home);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel"), "x");
  const run = (o: { home?: string; path?: string; cwd?: string; env?: Record<string, string> } = {}) =>
    spawnSync("bash", [INSTALL], { env: { HOME: o.home ?? home, PATH: o.path ?? `${NODE_DIR}:/usr/bin:/bin`, ...o.env }, cwd: o.cwd ?? root, encoding: "utf8" });
  return { root, home, outside, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Every path under `dir` with its type, mode and content: a snapshot to prove "nothing changed". */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) { out.push(`d ${p} ${(st.mode & 0o777).toString(8)}`); walk(p); }
      else out.push(`${st.isSymbolicLink() ? "l" : "f"} ${p} ${(st.mode & 0o777).toString(8)} ${st.isSymbolicLink() ? "" : readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out;
}

const ls = (p: string) => lstatSync(p);

test("install: wrapper, program, skill and data dir are created with the right modes and markers", () => {
  const s = setup();
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    const wrapper = join(s.home, ".local", "bin", "herdr-ideas");
    const prog = join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
    const skill = join(s.home, ".pi", "agent", "skills", "herdr-ideas");
    const data = join(s.home, ".local", "share", "herdr-webui", "ideas");
    // the wrapper: a regular file, 0755, the marker line, the ABSOLUTE node and program
    assert.equal(ls(wrapper).isFile() && !ls(wrapper).isSymbolicLink(), true);
    assert.equal(ls(wrapper).mode & 0o777, 0o755);
    const w = readFileSync(wrapper, "utf8").split("\n");
    assert.equal(w[0], "#!/bin/sh");
    assert.equal(w[1], "# herdr-webui ideas wrapper");
    assert.equal(w[2], `exec '${join(NODE_DIR, "node")}' '${prog}/deploy/ideas/herdr-ideas.ts' "$@"`, "the absolute node (the one on PATH) and the absolute installed program");
    // the program: copies, marker, baked dir.ts, package.json
    for (const f of ["src/shared/ideas.ts", "src/server/ideasfile.ts", "src/server/ids.ts", "deploy/ideas/herdr-ideas.ts", "deploy/ideas/dir.ts", "package.json", ".herdr-webui-installed"]) {
      assert.ok(existsSync(join(prog, f)), `${f} exists`);
      assert.equal(ls(join(prog, f)).isSymbolicLink(), false, `${f} is a copy, not a symlink`);
    }
    for (const f of ["src/shared/ideas.ts", "src/server/ideasfile.ts", "src/server/ids.ts", "deploy/ideas/herdr-ideas.ts"]) {
      assert.equal(readFileSync(join(prog, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy of the source`);
    }
    assert.match(readFileSync(join(prog, "deploy", "ideas", "dir.ts"), "utf8"), new RegExp(`IDEAS_DIR: string \\| undefined = "${data.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}";`));
    assert.deepEqual(JSON.parse(readFileSync(join(prog, "package.json"), "utf8")), { type: "module" });
    // the skill
    assert.ok(existsSync(join(skill, "SKILL.md")) && existsSync(join(skill, ".herdr-webui-installed")));
    assert.equal(readFileSync(join(skill, "SKILL.md"), "utf8"), readFileSync(join(REPO, "deploy", "ideas", "SKILL.md"), "utf8"));
    // the data dir
    assert.equal(statSync(data).mode & 0o777, 0o700);
    assert.equal(ls(data).isDirectory(), true);
    // no stage leftovers (the ideas installer now also installs the queue command as its last action)
    assert.deepEqual(readdirSync(join(s.home, ".local", "share", "herdr-webui")).sort(), ["ideas", "ideas-cli", "queue", "queue-cli"]);
  } finally { s.cleanup(); }
});

test("[lc94-p20] the data root is created 0700 on a fresh HOME under umask 022 and a loose one is repaired on re-run", () => {
  const s = setup();
  try {
    const root = join(s.home, ".local", "share", "herdr-webui");
    const first = spawnSync("bash", ["-c", 'umask 022; exec bash "$1"', "bash", INSTALL], { env: { HOME: s.home, PATH: `${NODE_DIR}:/usr/bin:/bin` }, cwd: s.root, encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(statSync(root).mode & 0o777, 0o700, "fresh data root is 0700");
    chmodSync(root, 0o755);
    const again = s.run();
    assert.equal(again.status, 0, again.stderr);
    assert.equal(statSync(root).mode & 0o777, 0o700, "a loose data root is repaired");
  } finally { s.cleanup(); }
});

test("install: every import specifier of the installed program is node:* or a relative path that exists inside the program dir", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const prog = join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
    let checked = 0;
    for (const f of ["src/shared/ideas.ts", "src/server/ideasfile.ts", "src/server/ids.ts", "deploy/ideas/herdr-ideas.ts", "deploy/ideas/dir.ts"]) {
      const text = readFileSync(join(prog, f), "utf8");
      for (const m of text.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g)) {
        const spec = m[1] ?? m[2] ?? m[3];
        checked++;
        if (spec.startsWith("node:")) continue;
        assert.ok(spec.startsWith("./") || spec.startsWith("../"), `${f}: bare specifier ${spec}`);
        const target = resolve(dirname(join(prog, f)), spec);
        assert.ok(target.startsWith(`${prog}/`), `${f}: ${spec} leaves the program dir`);
        assert.ok(existsSync(target), `${f}: ${spec} does not exist in the program dir`);
      }
    }
    assert.ok(checked >= 8, `looked at ${checked} imports`);
  } finally { s.cleanup(); }
});

test("install: a second run succeeds, replaces only our copies and keeps the data", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const data = join(s.home, ".local", "share", "herdr-webui", "ideas");
    writeFileSync(join(data, "keep.jsonl"), "owner data\n");
    const prog = join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
    writeFileSync(join(prog, "src", "shared", "ideas.ts"), "// tampered copy\n"); // our own copy: re-running restores it
    const before = snapshot(join(s.home, ".local", "bin"));
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(prog, "src", "shared", "ideas.ts"), "utf8"), readFileSync(join(REPO, "src", "shared", "ideas.ts"), "utf8"));
    assert.equal(readFileSync(join(data, "keep.jsonl"), "utf8"), "owner data\n");
    assert.deepEqual(snapshot(join(s.home, ".local", "bin")), before);
    assert.equal(statSync(data).mode & 0o777, 0o700);
  } finally { s.cleanup(); }
});

test("install: a foreign wrapper, skill dir or program dir each refuse (exit 1, the path named) and NOTHING changes", () => {
  for (const kind of ["wrapper", "skill", "program"] as const) {
    const s = setup();
    try {
      const target = kind === "wrapper" ? join(s.home, ".local", "bin", "herdr-ideas")
        : kind === "skill" ? join(s.home, ".pi", "agent", "skills", "herdr-ideas")
          : join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
      if (kind === "wrapper") { mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, "#!/bin/sh\necho somebody else\n"); }
      else { mkdirSync(target, { recursive: true }); writeFileSync(join(target, "theirs.txt"), "not ours\n"); }
      const before = snapshot(s.home);
      const r = s.run();
      assert.equal(r.status, 1, `${kind}: exit 1 (${r.stderr})`);
      assert.ok(r.stderr.includes(target), `${kind}: the found path is named: ${r.stderr}`);
      assert.deepEqual(snapshot(s.home), before, `${kind}: nothing changed`);
    } finally { s.cleanup(); }
  }
});

test("install: a wrapper that is a symlink (even to our own file) is refused, never followed", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const wrapper = join(s.home, ".local", "bin", "herdr-ideas");
    const real = join(s.root, "outside", "real-wrapper");
    writeFileSync(real, readFileSync(wrapper)); // same content, marker line included
    rmSync(wrapper);
    symlink(real, wrapper);
    const r = s.run();
    assert.equal(r.status, 1);
    assert.equal(readdirSync(join(s.root, "outside")).sort().join(","), "real-wrapper,sentinel", "nothing was written through the symlink");
  } finally { s.cleanup(); }
});
function symlink(target: string, path: string): void {
  const r = spawnSync("ln", ["-s", target, path]);
  assert.equal(r.status, 0);
}

test("[lc94-r13fix] T4: a symlinked or non-directory data root refuses before mkdir, changing nothing and never following the link", () => {
  for (const kind of ["symlink", "file"] as const) {
    const s = setup();
    try {
      const share = join(s.home, ".local", "share", "herdr-webui");
      mkdirSync(dirname(share), { recursive: true });
      let outsideBefore: string[] | undefined;
      if (kind === "symlink") {
        outsideBefore = snapshot(s.outside);
        symlink(s.outside, share);
      } else {
        writeFileSync(share, "not a dir\n");
      }
      const before = snapshot(s.home);
      const r = s.run();
      assert.equal(r.status, 1, `${kind}: exit 1 (${r.stderr})`);
      assert.ok(r.stderr.includes(share), `${kind}: the root path is named: ${r.stderr}`);
      assert.deepEqual(snapshot(s.home), before, `${kind}: nothing changed`);
      if (outsideBefore !== undefined) assert.deepEqual(snapshot(s.outside), outsideBefore, "the symlink target is untouched, including its mode");
    } finally { s.cleanup(); }
  }
});

test("install: a HOME with a space or a $ refuses", () => {
  for (const name of ["with space", "dollar$sign", "quote'x"]) {
    const s = setup();
    try {
      const odd = join(s.root, name);
      mkdirSync(odd);
      const r = s.run({ home: odd });
      assert.equal(r.status, 1, name);
      assert.match(r.stderr, /refusing path/);
      assert.deepEqual(readdirSync(odd), [], "nothing was written");
    } finally { s.cleanup(); }
  }
});

test("install: a node older than 22.18 or a relative node refuses", () => {
  const s = setup();
  try {
    const bin = join(s.root, "oldbin");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 1\n"); // `node -e <version check>` fails: too old
    chmodSync(join(bin, "node"), 0o755);
    const old = s.run({ path: `${bin}:/usr/bin:/bin` });
    assert.equal(old.status, 1);
    assert.match(old.stderr, /Node >= 22\.18/);
    // a relative PATH entry resolves node to a relative path
    const rel = s.run({ path: `oldbin:/usr/bin:/bin`, cwd: s.root });
    assert.equal(rel.status, 1);
    assert.match(rel.stderr, /not an absolute path/);
    assert.equal(existsSync(join(s.home, ".local")), false, "nothing was created");
  } finally { s.cleanup(); }
});

test("install: it never writes outside the temp HOME", () => {
  const s = setup();
  try {
    const before = snapshot(s.outside);
    assert.equal(s.run().status, 0);
    assert.deepEqual(snapshot(s.outside), before);
    assert.deepEqual(readdirSync(s.root).sort(), ["home", "outside"], "no stage dir or file next to HOME");
  } finally { s.cleanup(); }
});

test("install: bash -n and the script never symlinks or seds", () => {
  const r = spawnSync("bash", ["-n", INSTALL], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(INSTALL, "utf8");
  assert.equal(/\bsed\b/.test(text.replace(/^#.*$/gm, "")), false, "no sed");
  assert.equal(/\bln\s+-s/.test(text), false, "no symlink");
  assert.equal(/\bsudo\b/.test(text.replace(/^#.*$/gm, "")), false, "no sudo");
});

test("install: a HOME with a trailing slash or a double slash installs, bakes the normalised dir, and the command works", () => {
  for (const suffix of ["/", "//"]) {
    const s = setup();
    try {
      const r = s.run({ home: `${s.home}${suffix}` });
      assert.equal(r.status, 0, r.stderr);
      const prog = join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
      const data = join(s.home, ".local", "share", "herdr-webui", "ideas");
      assert.ok(readFileSync(join(prog, "deploy", "ideas", "dir.ts"), "utf8").includes(`= "${data}";`), "the baked dir has no // and no trailing slash");
      assert.ok(!readFileSync(join(s.home, ".local", "bin", "herdr-ideas"), "utf8").includes("//"), "no // in the wrapper");
      const c = spawnSync(join(s.home, ".local", "bin", "herdr-ideas"), ["--session", "t", "add", "works"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
      assert.equal(c.status, 0, c.stderr);
      assert.ok(existsSync(join(data, "t.jsonl")));
    } finally { s.cleanup(); }
  }
  const s = setup();
  try { assert.equal(s.run({ home: "/" }).status, 1, "HOME=/ refuses"); } finally { s.cleanup(); }
});

test("install: a failing move (program, skill or wrapper step) leaves the OLD installation in place and working", () => {
  for (const step of ["p", "s", "w"]) {
    const s = setup();
    try {
      assert.equal(s.run().status, 0);
      const wrapper = join(s.home, ".local", "bin", "herdr-ideas");
      // make the installed copies differ from what the repo would install: the old install must come back as it was
      const prog = join(s.home, ".local", "share", "herdr-webui", "ideas-cli");
      writeFileSync(join(prog, "OLD-MARK"), "old");
      writeFileSync(join(s.home, ".pi", "agent", "skills", "herdr-ideas", "OLD-MARK"), "old");
      const before = snapshot(s.home).filter((l) => !l.includes(".ideas-install."));
      // a `mv` first on PATH that fails when it moves the staged p, s or w
      const fake = join(s.root, "fakebin");
      mkdirSync(fake);
      writeFileSync(join(fake, "mv"), `#!/bin/sh\nfor a in "$@"; do case "$a" in */${step}) exit 1;; esac; done\nexec /bin/mv "$@"\n`, { mode: 0o755 });
      const r = s.run({ path: `${fake}:${NODE_DIR}:/usr/bin:/bin` });
      assert.equal(r.status, 1, `step ${step}: ${r.stderr}`);
      assert.match(r.stderr, /previous installation was put back/);
      assert.deepEqual(snapshot(s.home).filter((l) => !l.includes(".ideas-install.")), before, `step ${step}: nothing changed`);
      const c = spawnSync(wrapper, ["--session", "t", "list"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
      assert.equal(c.status, 0, `step ${step}: the old command still works: ${c.stderr}`);
      assert.deepEqual(readdirSync(join(s.home, ".local", "share", "herdr-webui")).filter((n) => n.startsWith(".ideas-install.")), [], "the stage dir is gone");
    } finally { s.cleanup(); }
  }
});

test("install: a HOME behind a symlink is baked resolved and the command works; a missing HOME refuses", () => {
  const s = setup();
  try {
    const link = join(s.root, "homelink");
    symlinkSync(s.home, link);
    const r = s.run({ home: link });
    assert.equal(r.status, 0, r.stderr);
    const data = join(s.home, ".local", "share", "herdr-webui", "ideas"); // the REAL path, not through the link
    assert.ok(readFileSync(join(s.home, ".local", "share", "herdr-webui", "ideas-cli", "deploy", "ideas", "dir.ts"), "utf8").includes(`= "${data}";`), "the baked dir is the resolved path");
    assert.ok(!readFileSync(join(s.home, ".local", "bin", "herdr-ideas"), "utf8").includes("homelink"), "no link in the wrapper");
    const c = spawnSync(join(link, ".local", "bin", "herdr-ideas"), ["--session", "t", "add", "through a link"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    assert.ok(existsSync(join(data, "t.jsonl")));
    const missing = s.run({ home: join(s.root, "nope") });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /does not exist/);
  } finally { s.cleanup(); }
});
