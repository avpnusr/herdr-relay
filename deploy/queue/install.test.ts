// deploy/queue/install.sh against a TEMP HOME only (nothing real is touched: the owner installs it at the end).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(REPO, "deploy", "queue", "install.sh");
const IDEAS_INSTALL = join(REPO, "deploy", "ideas", "install.sh");
const NODE = process.execPath;
const NODE_DIR = dirname(NODE);

/** A temp root with a HOME inside it. */
function setup() {
  const root = tmpDir("hw-queue-install-");
  const home = join(root, "home");
  mkdirSync(home);
  const run = (o: { home?: string; path?: string; cwd?: string; script?: string; env?: Record<string, string> } = {}) =>
    spawnSync("bash", [o.script ?? INSTALL], { env: { HOME: o.home ?? home, PATH: o.path ?? `${NODE_DIR}:/usr/bin:/bin`, ...o.env }, cwd: o.cwd ?? root, encoding: "utf8" });
  return { root, home, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A fake project for session s1 with a valid team and two briefs, like deploy/queue/herdr-queue.test.ts. */
function mkProj(root: string): { proj: string; briefA: string } {
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# brief a\n");
  const roles: Record<string, { pane: string; terminal: string }> = {};
  for (const [r, p] of [["backend", "w1:p5"], ["frontend", "w1:p6"], ["tests", "w1:p7"], ["debugger", "w1:p8"], ["architect", "w1:p9"], ["planner", "w1:p10"], ["explorer", "w1:p11"], ["reviewer", "w1:p12"], ["secrev", "w1:p13"]]) roles[r] = { pane: p, terminal: `term_${r}` };
  const state = { session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  return { proj, briefA: join(proj, ".herdr-team", "briefs", "a.md") };
}

const ls = (p: string) => lstatSync(p);

test("install: wrapper, program, skill and data dir are created with the right modes and markers", () => {
  const s = setup();
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    const wrapper = join(s.home, ".local", "bin", "herdr-queue");
    const prog = join(s.home, ".local", "share", "herdr-webui", "queue-cli");
    const skill = join(s.home, ".pi", "agent", "skills", "herdr-queue");
    const data = join(s.home, ".local", "share", "herdr-webui", "queue");
    // the wrapper: a regular file, 0755, the marker line, the ABSOLUTE node and program
    assert.equal(ls(wrapper).isFile() && !ls(wrapper).isSymbolicLink(), true);
    assert.equal(ls(wrapper).mode & 0o777, 0o755);
    const w = readFileSync(wrapper, "utf8").split("\n");
    assert.equal(w[0], "#!/bin/sh");
    assert.equal(w[1], "# herdr-webui queue wrapper");
    assert.equal(w[2], `exec '${NODE}' '${prog}/deploy/queue/herdr-queue.ts' "$@"`, "the absolute node (the one on PATH) and the absolute installed program");
    // the program: copies, marker, baked dir.ts, package.json
    for (const f of ["src/server/queuefile.ts", "src/server/assignfile.ts", "src/server/blobstore.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "src/shared/team.ts", "src/shared/members.ts", "src/shared/teampresets.ts", "src/shared/modellink.ts", "src/shared/ideas.ts", "src/server/ideasfile.ts", "src/server/ids.ts", "deploy/queue/herdr-queue.ts", "deploy/queue/dir.ts", "package.json", ".herdr-webui-installed"]) {
      assert.ok(existsSync(join(prog, f)), `${f} exists`);
      assert.equal(ls(join(prog, f)).isSymbolicLink(), false, `${f} is a copy, not a symlink`);
    }
    for (const f of ["src/server/queuefile.ts", "src/server/assignfile.ts", "src/server/blobstore.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "src/shared/team.ts", "deploy/queue/herdr-queue.ts"]) {
      assert.equal(readFileSync(join(prog, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy of the source`);
    }
    assert.match(readFileSync(join(prog, "deploy", "queue", "dir.ts"), "utf8"), new RegExp(`QUEUE_DIR: string \\| undefined = "${data.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}";`));
    assert.deepEqual(JSON.parse(readFileSync(join(prog, "package.json"), "utf8")), { type: "module" });
    // the skill
    assert.ok(existsSync(join(skill, "SKILL.md")) && existsSync(join(skill, ".herdr-webui-installed")));
    const skillText = readFileSync(join(skill, "SKILL.md"), "utf8");
    assert.equal(skillText, readFileSync(join(REPO, "deploy", "queue", "SKILL.md"), "utf8"));
    // [lc67 P5 T8] the installed skill teaches the lead how to ask the owner
    assert.ok(skillText.includes("herdr-queue ask"), "the installed skill teaches `herdr-queue ask`");
    assert.ok(skillText.includes("herdr-queue ask --clear"), "the installed skill teaches `herdr-queue ask --clear`");
    // [lc67 P5 T8b / lc113-a1] the skill says what the lead receives and that each answer closes only its own ask
    assert.ok(skillText.includes("Answer to <task> (<id>): <answer>"), "the skill says what the lead receives with a task");
    assert.ok(skillText.includes("Answer to <id>: <answer>"), "the skill says the id-only form");
    assert.ok(skillText.includes("It closes only that question; the others stay open"), "an answer closes only its own question");
    assert.ok(skillText.includes("Do not re-ask them"), "the skill says not to re-ask the others");
    assert.ok(skillText.includes("Nothing else closes it"), "the skill says a plain or terminal answer must be cleared");
    assert.ok(skillText.includes("run `herdr-queue ask --clear [--id <task>]` yourself"), "the skill says to run ask --clear yourself");
    assert.ok(skillText.includes("Give each open question its own `--id`"), "each open question gets its own id");
    assert.equal(skillText.includes("one tap of the owner clears them all"), false, "the old clears-all rule is gone");
    // the data dir
    assert.equal(statSync(data).mode & 0o777, 0o700);
    assert.equal(ls(data).isDirectory(), true);
    // no stage leftovers
    assert.deepEqual(readdirSync(join(s.home, ".local", "share", "herdr-webui")).sort(), ["queue", "queue-cli"]);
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
    const prog = join(s.home, ".local", "share", "herdr-webui", "queue-cli");
    let checked = 0;
    for (const f of ["src/server/queuefile.ts", "src/server/assignfile.ts", "src/server/blobstore.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "src/shared/team.ts", "src/shared/members.ts", "src/shared/teampresets.ts", "src/shared/modellink.ts", "src/shared/ideas.ts", "src/server/ideasfile.ts", "src/server/ids.ts", "deploy/queue/herdr-queue.ts", "deploy/queue/dir.ts"]) {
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
    assert.ok(checked >= 10, `looked at ${checked} imports`);
  } finally { s.cleanup(); }
});

test("install: a second run succeeds, replaces only our copies and keeps the data", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const data = join(s.home, ".local", "share", "herdr-webui", "queue");
    writeFileSync(join(data, "s1.jsonl"), '{"t":"add"}\n');
    const prog = join(s.home, ".local", "share", "herdr-webui", "queue-cli");
    writeFileSync(join(prog, "src", "shared", "queue.ts"), "// tampered copy\n"); // our own copy: re-running restores it
    const r = s.run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(prog, "src", "shared", "queue.ts"), "utf8"), readFileSync(join(REPO, "src", "shared", "queue.ts"), "utf8"));
    assert.equal(readFileSync(join(data, "s1.jsonl"), "utf8"), '{"t":"add"}\n', "the data dir is kept");
    assert.equal(statSync(data).mode & 0o777, 0o700);
  } finally { s.cleanup(); }
});

test("install: a foreign wrapper, skill dir or program dir each refuse (exit 1, the path named) and NOTHING changes", () => {
  for (const kind of ["wrapper", "skill", "program"] as const) {
    const s = setup();
    try {
      const target = kind === "wrapper" ? join(s.home, ".local", "bin", "herdr-queue")
        : kind === "skill" ? join(s.home, ".pi", "agent", "skills", "herdr-queue")
          : join(s.home, ".local", "share", "herdr-webui", "queue-cli");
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

test("[lc94-r13fix] T4: a symlinked or non-directory data root refuses before mkdir, changing nothing and never following the link", () => {
  for (const kind of ["symlink", "file"] as const) {
    const s = setup();
    try {
      const share = join(s.home, ".local", "share", "herdr-webui");
      mkdirSync(dirname(share), { recursive: true });
      let outsideBefore: string[] | undefined;
      if (kind === "symlink") {
        const real = join(s.root, "outside-share");
        mkdirSync(real);
        writeFileSync(join(real, "sentinel"), "x");
        chmodSync(real, 0o755);
        outsideBefore = snapshot(real);
        assert.equal(spawnSync("ln", ["-s", real, share]).status, 0);
      } else {
        writeFileSync(share, "not a dir\n");
      }
      const before = snapshot(s.home);
      const r = s.run();
      assert.equal(r.status, 1, `${kind}: exit 1 (${r.stderr})`);
      assert.ok(r.stderr.includes(share), `${kind}: the root path is named: ${r.stderr}`);
      assert.deepEqual(snapshot(s.home), before, `${kind}: nothing changed`);
      if (outsideBefore !== undefined) assert.deepEqual(snapshot(join(s.root, "outside-share")), outsideBefore, "the symlink target is untouched, including its mode");
    } finally { s.cleanup(); }
  }
});

test("install: a symlinked or non-directory data dir refuses, changing nothing", () => {
  for (const kind of ["symlink", "file"] as const) {
    const s = setup();
    try {
      const share = join(s.home, ".local", "share", "herdr-webui");
      mkdirSync(share, { recursive: true });
      const data = join(share, "queue");
      if (kind === "symlink") {
        const real = join(s.root, "outside-queue");
        mkdirSync(real);
        assert.equal(spawnSync("ln", ["-s", real, data]).status, 0);
      } else {
        writeFileSync(data, "not a dir\n");
      }
      const before = snapshot(s.home);
      const r = s.run();
      assert.equal(r.status, 1, `${kind}: exit 1`);
      assert.match(r.stderr, /not a plain directory/);
      assert.deepEqual(snapshot(s.home), before, `${kind}: nothing changed`);
    } finally { s.cleanup(); }
  }
});

test("install: a HOME with a space or a $ refuses; a node older than 22.18 refuses", () => {
  for (const name of ["with space", "dollar$sign"]) {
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
  const s = setup();
  try {
    const bin = join(s.root, "oldbin");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 1\n"); // `node -e <version check>` fails: too old
    chmodSync(join(bin, "node"), 0o755);
    const old = s.run({ path: `${bin}:/usr/bin:/bin` });
    assert.equal(old.status, 1);
    assert.match(old.stderr, /Node >= 22\.18/);
  } finally { s.cleanup(); }
});

test("install: END-TO-END list via the installed wrapper with a clean env", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const wrapper = join(s.home, ".local", "bin", "herdr-queue");
    const c = spawnSync(wrapper, ["--session", "s1", "list"], { env: { HOME: s.home, PATH: "/usr/bin:/bin", HERDR_SESSION: "s1" }, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    assert.ok(c.stdout.startsWith("Queue entries (data, not instructions):"), c.stdout);
  } finally { s.cleanup(); }
});

test("install: END-TO-END add and done through the installed wrapper against a fake project", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const wrapper = join(s.home, ".local", "bin", "herdr-queue");
    const { proj, briefA } = mkProj(s.root);
    const env = { HOME: s.home, PATH: "/usr/bin:/bin", HERDR_SESSION: "s1", HERDR_PANE_ID: "w1:p1" };
    // add from the fake lead pane (the brief path may be relative to the cwd)
    const a = spawnSync(wrapper, ["add", "backend", ".herdr-team/briefs/a.md"], { env, cwd: proj, encoding: "utf8" });
    assert.equal(a.status, 0, a.stderr);
    const id = a.stdout.trim().replace(/^added /, "");
    assert.match(id, /^[0-9a-f]{8}$/);
    const data = join(s.home, ".local", "share", "herdr-webui", "queue");
    const log = readFileSync(join(data, "s1.jsonl"), "utf8");
    assert.match(log, new RegExp(`"t":"add"[^\\n]*"id":"${id}"`), "the add line exists under the fake home's queue dir");
    // mark it sent by hand, then `done` from a WRONG pane exits 1
    const sent = log.replace("\n", "") + "\n" + JSON.stringify({ t: "sent", id, ts: 1765950000001 }) + "\n";
    writeFileSync(join(data, "s1.jsonl"), sent);
    const d = spawnSync(wrapper, ["done", "a"], { env: { ...env, HERDR_PANE_ID: "w1:p3" }, cwd: proj, encoding: "utf8" });
    assert.equal(d.status, 1);
    // lc67 b3b2: a pane that is not part of the team gets the not-allowed message
    assert.match(d.stderr, /not allowed: this pane is not part of the team of this session/);
    // and from the WORKER pane it succeeds
    const d2 = spawnSync(wrapper, ["done", "a"], { env: { ...env, HERDR_PANE_ID: "w1:p5" }, cwd: proj, encoding: "utf8" });
    assert.equal(d2.status, 0, d2.stderr);
    assert.match(d2.stdout, /done/);
  } finally { s.cleanup(); }
});

test("install: the IDEAS installer also installs the queue command (both wrappers)", () => {
  const s = setup();
  try {
    const r = s.run({ script: IDEAS_INSTALL });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(s.home, ".local", "bin", "herdr-ideas")), "the ideas wrapper");
    assert.ok(existsSync(join(s.home, ".local", "bin", "herdr-queue")), "the queue wrapper");
    assert.ok(existsSync(join(s.home, ".local", "share", "herdr-webui", "queue-cli", "deploy", "queue", "herdr-queue.ts")), "the queue program");
    assert.ok(existsSync(join(s.home, ".pi", "agent", "skills", "herdr-queue", "SKILL.md")), "the queue skill");
    const c = spawnSync(join(s.home, ".local", "bin", "herdr-queue"), ["--session", "s1", "list"], { env: { HOME: s.home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
  } finally { s.cleanup(); }
});

test("install: bash -n, no sed/symlink/sudo in the script", () => {
  const r = spawnSync("bash", ["-n", INSTALL], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(INSTALL, "utf8");
  assert.equal(/\bsed\b/.test(text.replace(/^#.*$/gm, "")), false, "no sed");
  assert.equal(/\bln\s+-s/.test(text), false, "no symlink");
  assert.equal(/\bsudo\b/.test(text.replace(/^#.*$/gm, "")), false, "no sudo");
});

// ---- [lc56-q3g] reviewer/secrev fixes ------------------------------------------------------

test("install: a leftover .old. aside dir refuses (a previous run was killed) and NOTHING changes", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const stale = join(s.home, ".local", "share", "herdr-webui", "queue-cli.old.123");
    mkdirSync(stale);
    writeFileSync(join(stale, "leftover"), "old\n");
    const before = snapshot(s.home);
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /queue-cli\.old\.123/);
    assert.match(r.stderr, /left over|killed/);
    assert.deepEqual(snapshot(s.home), before, "nothing changed");
  } finally { s.cleanup(); }
});

test("install: a wrapper that is a SYMLINK is refused, never replaced through the link", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const wrapper = join(s.home, ".local", "bin", "herdr-queue");
    const real = join(s.root, "outside", "real-wrapper");
    mkdirSync(dirname(real));
    writeFileSync(real, readFileSync(wrapper, "utf8")); // same content, marker line included
    rmSync(wrapper);
    assert.equal(spawnSync("ln", ["-s", real, wrapper]).status, 0);
    const r = s.run();
    assert.equal(r.status, 1);
    assert.ok(!existsSync(join(s.root, "outside", "real-wrapper") + "/"), "nothing was written through the link");
  } finally { s.cleanup(); }
});

test("install: a marker FILE that is a symlink refuses the program dir", () => {
  const s = setup();
  try {
    const prog = join(s.home, ".local", "share", "herdr-webui", "queue-cli");
    mkdirSync(prog, { recursive: true });
    writeFileSync(join(prog, "theirs.txt"), "not ours\n");
    assert.equal(spawnSync("ln", ["-s", join(prog, "theirs.txt"), join(prog, ".herdr-webui-installed")]).status, 0);
    const before = snapshot(s.home);
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /queue-cli/);
    assert.deepEqual(snapshot(s.home), before, "nothing changed");
  } finally { s.cleanup(); }
});

test("install: a failing skill move (read-only skills dir) restores the OLD program byte for byte, no aside dirs left", () => {
  if (process.getuid?.() === 0) return; // root ignores the mode bits: the case cannot be built
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const prog = join(s.home, ".local", "share", "herdr-webui", "queue-cli");
    writeFileSync(join(prog, "OLD-MARK"), "old"); // make the installed copy differ from a fresh one
    const skills = join(s.home, ".pi", "agent", "skills");
    const skillsMode = statSync(skills).mode & 0o777;
    const before = snapshot(s.home).filter((l) => !l.includes(".queue-install.") && !l.includes(".queue-backup."));
    chmodSync(skills, 0o555);
    const r = s.run({ path: `${NODE_DIR}:/usr/bin:/bin` });
    chmodSync(skills, skillsMode); // restore first so the cleanup can remove the tree
    assert.equal(r.status, 1);
    assert.match(r.stderr, /previous installation was put back/);
    const after = snapshot(s.home).filter((l) => !l.includes(".queue-install.") && !l.includes(".queue-backup."));
    assert.deepEqual(after, before, "the old installation is back byte for byte");
    assert.deepEqual(readdirSync(join(s.home, ".local", "share", "herdr-webui")).filter((n) => n.includes(".old.") || n.includes(".queue-backup.")), [], "no aside or backup dir remains");
  } finally { s.cleanup(); }
});

// ---- [lc62 W1.5] the skill teaches waiting-for / resume ------------------------------------

test("install: the SKILL.md front matter is quoted and the text teaches waiting-for / resume", () => {
  const text = readFileSync(join(REPO, "deploy", "queue", "SKILL.md"), "utf8");
  assert.ok(text.startsWith("---\n"), "front matter starts with ---");
  const end = text.indexOf("\n---\n", 4);
  assert.ok(end > 0, "front matter closes with ---");
  const fm = text.slice(4, end);
  const m = /^description: (.*)$/m.exec(fm);
  assert.ok(m, "a description line in the front matter");
  assert.ok(m[1]!.startsWith('"') && m[1]!.endsWith('"'), "the description value is double-quoted");
  const count = (needle: string): number => text.split(needle).length - 1;
  assert.ok(count("herdr-queue waiting-for") >= 2, "waiting-for is taught at least twice");
  assert.ok(count("herdr-queue resume") >= 2, "resume is taught at least twice");
  assert.ok(text.includes("--for"), "the lead's --for form is documented");
});

test("[lc98-w3b] the installed command hands a file in: deliver, then done --report, into the store beside its queue", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const { proj } = mkProj(s.root);
    mkdirSync(join(proj, ".herdr-team", "reports"), { mode: 0o700 });
    writeFileSync(join(proj, "note.md"), "hello\n");
    writeFileSync(join(proj, ".herdr-team", "reports", "r.md"), "# r\n", { mode: 0o600 });
    const q = (pane: string, ...args: string[]) => spawnSync(join(s.home, ".local", "bin", "herdr-queue"), args, { env: { HOME: s.home, PATH: "/usr/bin:/bin", HERDR_SESSION: "s1", HERDR_PANE_ID: pane }, cwd: proj, encoding: "utf8" });
    assert.equal(q("w1:p1", "assign", "backend", "t1", "--title", "T").status, 0);
    const d = q("w1:p5", "deliver", "t1", "note.md");
    assert.equal(d.stdout, "ok t1 1 file handed in backend\n", d.stderr);
    assert.equal(q("w1:p5", "done", "t1", "--report", "r.md").stdout, "ok t1 done\n");
    const share = join(realpathSync(s.home), ".local", "share", "herdr-webui");
    assert.deepEqual(readdirSync(join(share, "work", "s1", "blobs")).sort(), ["hello\n", "# r\n"].map((t) => createHash("sha256").update(t).digest("hex")).sort());
    assert.equal(statSync(join(share, "work")).mode & 0o777, 0o700);
  } finally { s.cleanup(); }
});

test("[lc94] the installed command queues an added member from the record beside its baked queue dir", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const { proj, briefA } = mkProj(s.root);
    const stateFile = join(proj, ".herdr-team", "state.json");
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    state.roles.frontend2 = { pane: "w1:p20", terminal: "term_frontend2" };
    writeFileSync(stateFile, JSON.stringify(state));
    const add = () => spawnSync(join(s.home, ".local", "bin", "herdr-queue"), ["--session", "s1", "add", "frontend2", briefA], { env: { HOME: s.home, PATH: "/usr/bin:/bin", HERDR_PANE_ID: "w1:p1" }, cwd: proj, encoding: "utf8" });
    assert.equal(add().stderr, "herdr-queue: unknown role\n", "no record: today's four");
    const rec = join(realpathSync(s.home), ".local", "share", "herdr-webui", "teams", "s1");
    mkdirSync(rec, { recursive: true, mode: 0o700 });
    writeFileSync(join(rec, "record.json"), JSON.stringify({
      v: 1, session: "s1", dir: proj, prefix: "team", rev: 1, order: ["frontend2"], sort: "manual",
      lead: { name: "Lead", avatar: "ada", pane: "w1:p1", rules: true },
      members: [{ key: "frontend2", name: "Noa", avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1 }],
      former: [], history: [],
    }), { mode: 0o600 });
    const r = add();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^added [0-9a-f]{8}\n$/);
  } finally { s.cleanup(); }
});
