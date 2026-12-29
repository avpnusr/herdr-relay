// [lc37] the user-wiki tooling rows. The FIXTURE rows run over temp trees; the real
// docs/wiki row ('real docs/wiki passes check') is allowed to FAIL until the writers'
// pages exist - the lead knows and treats it as the tracker for the writers' progress.
// NOTE: this file is NOT in npm test's glob yet (src/**, deploy/**, web/** only) - the
// lead owns package.json; run it directly: node --test scripts/wiki.test.ts.
import { tmpDir } from "../src/server/testtmp.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { FORBIDDEN, checkPages, checkDir, headingSlugs, webUrlOf, rewritePage, buildDir, publishWiki } from "./wiki.ts";

const scriptDir = new URL(".", import.meta.url).pathname;
const repoRoot = join(scriptDir, "..");
const wikiDir = join(repoRoot, "docs", "wiki");
// the test identity: the publish commits as the CONFIGURED identity; a fresh clone of
// the bare test remote does not inherit the main repo's local git config, so the row
// pins a test identity on the command line (the real CLI uses the owner's real config)
const realGit = (args: string[], cwd?: string): { code: number; stdout: string; stderr: string } => {
  const r = spawnSync("git", ["-c", "user.name=Wiki Test", "-c", "user.email=wiki-test@example.invalid", ...args], { cwd, encoding: "utf8" });
  return { code: r.status ?? 1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};

/** A fixture wiki tree: pages + the repo files they reference, under one temp root.
 *  Returns { root, wiki } where <root>/docs/wiki holds the pages and the non-page
 *  paths (screenshots/, deploy/...) live at the root as the repo files. */
const fixture = (pages: Record<string, string>, repoFiles: Record<string, string | Buffer> = {}): { root: string; wiki: string } => {
  const root = tmpDir("hw-wiki-");
  mkdirSync(join(root, "docs", "wiki"), { recursive: true });
  for (const [name, text] of Object.entries(pages)) writeFileSync(join(root, "docs", "wiki", name), text);
  for (const [rel, content] of Object.entries(repoFiles)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return { root, wiki: join(root, "docs", "wiki") };
};

const sidebarWith = (...names: string[]): string => names.map((n) => `- [${n.replace(/\.md$/, "")}](${n})`).join("\n") + "\n";

test("FORBIDDEN contains every planned token (assembled from parts where the gate greps) and the slugs are GitHub-style", () => {
  assert.equal(FORBIDDEN.length, 11, "the eleven planned entries");
  // the sensitive entries are assembled (grep this file: no real host/user/name literal)
  const text = readFileSync(new URL("./wiki.ts", import.meta.url), "utf8");
  for (const lit of [["kle", "in"], ["kh", "mls"], ["best", "blog"], ["fam", "plan"], ["fut", "plan"], ["gitea-release-", "action"], ["pf-", "strategy"]].map((p) => p.join(""))) {
    assert.ok(!text.includes(lit), `no literal ${JSON.stringify(lit.slice(0, 4))}... in wiki.ts`);
  }
  const slugs = headingSlugs("# Hello, World!\n## Foo\n# Hello, World!\n### C++ & you\n");
  assert.deepEqual([...slugs].sort(), ["c-you", "foo", "hello-world", "hello-world-1"], "GitHub-style slugs with the dedup suffix");
});

test("check: a broken link, a missing anchor, an orphan page and a forbidden string are each reported with file:line", () => {
  const pages = new Map<string, string>(Object.entries({
    "Home.md": "# Home\n\n[Install](Install.md)\n[Missing page](Nope.md)\n[Bad anchor](Install.md#no-such)\n",
    "Install.md": `# Install\n\nThe owner ${["kle", "in"].join("")} setup (a forbidden string).\n`,
    "_Sidebar.md": sidebarWith("Home.md", "Install.md"),
  }));
  const problems = checkPages(pages, {});
  assert.ok(problems.some((p) => p === "Home.md:4: broken link: Nope.md"), "the broken link");
  assert.ok(problems.some((p) => p === "Home.md:5: missing anchor: Install.md#no-such"), "the missing anchor");
  assert.ok(problems.some((p) => /forbidden string/.test(p) && p.startsWith("Install.md:3")), "the forbidden string (assembled in FORBIDDEN)");
  // an orphan: a page the sidebar never lists
  {
    const withOrphan = new Map(pages);
    withOrphan.set("Orphan.md", "# Orphan\n");
    const p2 = checkPages(withOrphan, {});
    assert.ok(p2.some((x) => x === "_Sidebar.md: orphan page: Orphan.md"), "the orphan page");
  }
  // a sidebar entry to a nonexistent page
  {
    const badSidebar = new Map(pages);
    badSidebar.set("_Sidebar.md", sidebarWith("Home.md", "Install.md", "Ghost.md"));
    const p3 = checkPages(badSidebar, {});
    assert.ok(p3.some((x) => x === "_Sidebar.md: broken link: Ghost.md"), "the sidebar's broken link");
  }
  // the allowed /home/ placeholders pass, other segments do not
  {
    const ok = checkPages(new Map(Object.entries({ "A.md": "/home/<user> /home/user /home/you /home/agent\n", "_Sidebar.md": sidebarWith("A.md") })), {});
    assert.equal(ok.length, 0, "the placeholder home paths are allowed");
    const bad = checkPages(new Map(Object.entries({ "A.md": "/home/someone\n", "_Sidebar.md": sidebarWith("A.md") })), {});
    assert.ok(bad.some((x) => x === "A.md:1: forbidden home path: /home/someone"), "a real home path is forbidden");
  }
});

test("check: a missing image and a missing repo file are reported; present ones are not", () => {
  const { root, wiki } = fixture({
    "Home.md": "# Home\n\n[Deploy](../../deploy/README.md)\n![Shot](../screenshots/shot.png)\n",
    "Install.md": "# Install\n",
    "_Sidebar.md": sidebarWith("Home.md", "Install.md"),
  }, { "deploy/README.md": "d" }); // the image starts MISSING (written below)
  {
    const problems = checkDir(wiki, root);
    assert.ok(problems.some((p) => p === "Home.md:4: image missing: ../screenshots/shot.png"), `the missing image (${problems.join("; ")})`);
    assert.equal(problems.length, 1, "nothing else (the repo file link resolves through the real path math)");
  }
  mkdirSync(join(root, "docs", "screenshots"), { recursive: true });
  writeFileSync(join(root, "docs", "screenshots", "shot.png"), "png");
  assert.equal(checkDir(wiki, root).length, 0, "clean once the image exists at its real path");
});

test("build: page links lose .md (anchors kept), images are rewritten AND copied, repo files become absolute web URLs", () => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const { root, wiki } = fixture({
    "Home.md": "# Home\n\n[Install](Install.md) and [a section](Install.md#step-2)\n![Shot](../screenshots/shot.png)\n[Deploy](../../deploy/README.md) and [e2e](../../docs/e2e.md#running)\n",
    "Install.md": "# Install\n\n## Step 2\n",
    "_Sidebar.md": sidebarWith("Home.md", "Install.md"),
    "_Footer.md": "the wiki\n",
  }, { "deploy/README.md": "d", "docs/e2e.md": "e", "docs/screenshots/shot.png": png });
  const out = join(root, "out");
  const written = buildDir(wiki, out, root, "https://git.example.internal/owner/repo");
  const home = readFileSync(join(out, "Home.md"), "utf8");
  assert.ok(home.includes("[Install](Install)"), "the page link lost .md");
  assert.ok(home.includes("[a section](Install#step-2)"), "the anchor kept");
  assert.ok(home.includes("![Shot](screenshots/shot.png)"), "the image rewritten");
  assert.ok(home.includes("[Deploy](https://git.example.internal/owner/repo/src/branch/main/deploy/README.md)"), "the ../../ repo file as an absolute URL of the RESOLVED path (never a hard-coded host)");
  assert.ok(home.includes("[e2e](https://git.example.internal/owner/repo/src/branch/main/docs/e2e.md#running)"), "the repo file with the anchor kept");
  assert.deepEqual(readFileSync(join(out, "screenshots", "shot.png")), png, "the image copied byte for byte");
  assert.ok(existsSync(join(out, "_Sidebar.md")) && existsSync(join(out, "_Footer.md")), "the chrome pages kept");
  assert.equal(written.length, 5, "4 pages + 1 image written");
  // the sidebar's own links are rewritten too (a wiki tree, not a repo tree)
  const sidebar = readFileSync(join(out, "_Sidebar.md"), "utf8");
  assert.ok(sidebar.includes("(Home)") && !sidebar.includes("(Home.md)"), "the sidebar links are wiki-shaped");
});

test("webUrlOf: ssh and scp remotes -> the https web URL; .git stripped; never a hard-coded host", () => {
  assert.equal(webUrlOf("ssh://git@git.example.internal:2222/owner/repo.git"), "https://git.example.internal/owner/repo");
  assert.equal(webUrlOf("git@git.example.internal:owner/repo.git"), "https://git.example.internal/owner/repo");
  assert.equal(webUrlOf("https://git.example.internal/owner/repo.git"), "https://git.example.internal/owner/repo");
  assert.equal(webUrlOf("ssh://git@git.example.internal:2222/owner/repo"), "https://git.example.internal/owner/repo");
});

test("publish: refuses without --yes; the dry run never touches a remote; the real run publishes to a LOCAL BARE repo (create + update)", { timeout: 60_000 }, async () => {
  // the fixture wiki + a LOCAL bare repo as the wiki origin (NEVER the real remote)
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const { root, wiki } = fixture({
    "Home.md": "# Home\n\n[Install](Install.md)\n![Shot](../screenshots/shot.png)\n",
    "Install.md": "# Install\n",
    "_Sidebar.md": sidebarWith("Home.md", "Install.md"),
  }, { "docs/screenshots/shot.png": png }); // the resolved source path of ../screenshots/shot.png
  const work = tmpDir("hw-wiki-pub-");
  const repoOrigin = `file://${join(root, "repo.git")}`; // a stand-in REPO origin (never the real remote)
  mkdirSync(join(root, "repo.git"), { recursive: true });
  const wikiBare = join(root, "repo.wiki.git"); // the derived wiki remote: <origin minus .git>.wiki.git
  mkdirSync(wikiBare);
  assert.equal(realGit(["init", "--bare", "-b", "main"], wikiBare).code, 0, "the local bare wiki remote");

  // refuses without --yes
  const refuse = publishWiki({ origin: "file:///nowhere/repo.git", yes: false, wikiDir: wiki, repoRoot: root, workDir: work });
  assert.equal(refuse.code, 1, "refused");
  assert.equal(refuse.message, "refusing to publish without --yes");
  // the dry run: the file list, no clone, no push
  const dry = publishWiki({ origin: repoOrigin, yes: true, dryRun: true, wikiDir: wiki, repoRoot: root, workDir: join(work, "dry"), log: () => {}, git: realGit });
  assert.equal(dry.code, 0, "the dry run succeeds");
  assert.equal(existsSync(join(work, "dry", "wiki")), false, "the dry run NEVER cloned");

  // the first publish (the wiki repo exists but has NO COMMITS: the fresh-init path)
  const p1 = publishWiki({ origin: repoOrigin, yes: true, wikiDir: wiki, repoRoot: root, workDir: join(work, "p1"), log: () => {}, git: realGit });
  assert.equal(p1.code, 0, `the first publish (fresh wiki) succeeded: ${p1.message}`);
  // verify through a fresh clone: the pages + the image are there, the commit message, the main branch
  {
    const probe = join(work, "probe1");
    assert.equal(realGit(["clone", `file://${wikiBare}`, "probe1"], work).code, 0, "clone the published wiki");
    assert.ok(existsSync(join(probe, "Home.md")) && existsSync(join(probe, "Install.md")) && existsSync(join(probe, "screenshots", "shot.png")), "the pages + the image published");
    const log = realGit(["log", "-1", "--format=%s"], probe).stdout.trim();
    assert.equal(log, "Publish wiki", "the commit message");
    const branch = realGit(["branch", "--show-current"], probe).stdout.trim();
    assert.equal(branch, "main", "the branch is main");
    const home = readFileSync(join(probe, "Home.md"), "utf8");
    assert.ok(home.includes("[Install](Install)"), "the links are wiki-shaped in the published tree");
  }
  // the UPDATE publish: change a page, publish again, verify the change arrived
  writeFileSync(join(wiki, "Install.md"), "# Install\n\nA new line.\n");
  const p2 = publishWiki({ origin: repoOrigin, yes: true, wikiDir: wiki, repoRoot: root, workDir: join(work, "p2"), log: () => {}, git: realGit });
  assert.equal(p2.code, 0, `the update publish succeeded: ${p2.message}`);
  {
    const probe = join(work, "probe2");
    assert.equal(realGit(["clone", `file://${wikiBare}`, "probe2"], work).code, 0, "clone again");
    assert.ok(readFileSync(join(probe, "Install.md"), "utf8").includes("A new line."), "the update arrived");
    const count = realGit(["rev-list", "--count", "HEAD"], probe).stdout.trim();
    assert.equal(Number(count), 2, "two commits: create + update");
  }
  // an unchanged re-publish: nothing to commit is a success, not a failure
  const p3 = publishWiki({ origin: repoOrigin, yes: true, wikiDir: wiki, repoRoot: root, workDir: join(work, "p3"), log: () => {}, git: realGit });
  assert.equal(p3.code, 0, `the unchanged publish: ${p3.message}`);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  void chmodSync; void readdirSync; void mkdtempSync; // (linter food)
});

test("real docs/wiki passes check", { timeout: 30_000 }, () => {
  // [TRACKER ROW - allowed to fail until the writers' pages exist] the real tree must
  // pass `check` with zero problems. When this is the only red row, the writers are
  // still working; the lead treats it as the progress tracker.
  assert.ok(existsSync(wikiDir), "docs/wiki exists (the writers have started)");
  const problems = checkDir(wikiDir, repoRoot);
  assert.deepEqual(problems, [], `the real docs/wiki passes check (${problems.length} problems)`);
});

test("publish: the temp clone takes the PROJECT checkout's identity (no global git identity needed)", { timeout: 60_000 }, () => {
  // found at the first real publish: a fresh clone has no user.name/email, so `git commit` died
  const { root, wiki } = fixture({
    "Home.md": "# Home\n",
    "_Sidebar.md": sidebarWith("Home.md"),
  }, {});
  const work = tmpDir("hw-wiki-id-");
  mkdirSync(join(root, "repo.git"), { recursive: true });
  const wikiBare = join(root, "repo.wiki.git");
  mkdirSync(wikiBare);
  assert.equal(realGit(["init", "--bare", "-b", "main"], wikiBare).code, 0);
  // the project checkout carries the identity LOCALLY; the environment has none
  assert.equal(realGit(["init", "-b", "main"], root).code, 0);
  assert.equal(realGit(["config", "user.name", "Local Owner"], root).code, 0);
  assert.equal(realGit(["config", "user.email", "owner@example.invalid"], root).code, 0);
  const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM, n: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  try {
    const r = publishWiki({ origin: `file://${join(root, "repo.git")}`, yes: true, wikiDir: wiki, repoRoot: root, workDir: work, log: () => {} });
    assert.equal(r.code, 0, r.message);
    const probe = tmpDir("hw-wiki-probe-");
    assert.equal(realGit(["clone", wikiBare, "p"], probe).code, 0);
    const who = realGit(["log", "-1", "--format=%an <%ae>"], join(probe, "p"));
    assert.equal(who.stdout.trim(), "Local Owner <owner@example.invalid>");
  } finally {
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", saved.g], ["GIT_CONFIG_SYSTEM", saved.s], ["GIT_CONFIG_NOSYSTEM", saved.n]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("build for a GitHub origin: repo files use /blob/main, images use the raw wiki URL; a Gitea origin keeps /src/branch/main and relative images", () => {
  const names = new Set(["Home.md", "Install.md"]);
  const text = "[i](Install.md#x) [d](../../deploy/README.md) ![s](../screenshots/a.png)";
  const gh = rewritePage(text, { repoWebUrl: "https://github.com/owner/repo", pageNames: names });
  assert.equal(gh, "[i](Install#x) [d](https://github.com/owner/repo/blob/main/deploy/README.md) ![s](https://raw.githubusercontent.com/wiki/owner/repo/screenshots/a.png)");
  const gt = rewritePage(text, { repoWebUrl: "https://git.example.internal/owner/repo", pageNames: names });
  assert.ok(gt.includes("https://git.example.internal/owner/repo/src/branch/main/deploy/README.md") && gt.includes("(screenshots/a.png)"));
});

test("[lc128] an HTML <img> (used to centre the logo) is checked, rewritten and copied like a Markdown image", () => {
  const text = '<p align="center"><img src="../../web/public/logo.png" alt="logo" width="160"></p>\n';
  const missing = checkPages(new Map([["Home.md", text]]), { exists: () => false });
  assert.ok(missing.some((p) => p === "Home.md:1: image missing: ../../web/public/logo.png"), missing.join("; "));
  assert.deepEqual(checkPages(new Map([["Home.md", text]]), { exists: (p) => p === "web/public/logo.png" }).filter((x) => x.includes("image")), []);
  const gt = rewritePage(text, { repoWebUrl: "https://git.example.internal/owner/repo", pageNames: new Set(["Home.md"]) });
  assert.ok(gt.includes('<img src="screenshots/logo.png" alt="logo" width="160">'), gt);
  const gh = rewritePage(text, { repoWebUrl: "https://github.com/owner/repo", pageNames: new Set(["Home.md"]) });
  assert.ok(gh.includes('src="https://raw.githubusercontent.com/wiki/owner/repo/screenshots/logo.png"'), gh);

  const dir = tmpDir("wiki-img-");
  try {
    mkdirSync(join(dir, "docs/wiki"), { recursive: true });
    mkdirSync(join(dir, "web/public"), { recursive: true });
    writeFileSync(join(dir, "docs/wiki/Home.md"), text);
    writeFileSync(join(dir, "web/public/logo.png"), "png");
    assert.ok(buildDir(join(dir, "docs/wiki"), join(dir, "out"), dir, "https://git.example.internal/owner/repo").includes("screenshots/logo.png"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[lc128] an <img> may only name a picture, in a form the tool can rewrite, and two pictures may not share a name", () => {
  const problems = (text: string) => checkPages(new Map([["Home.md", text]]), { exists: () => true }).filter((x) => x.includes("image"));
  assert.deepEqual(problems('<img src="../../deploy/setup.sh">\n'), ["Home.md:1: not an image: ../../deploy/setup.sh"]);
  assert.deepEqual(problems('<img src="../screenshots/">\n'), ["Home.md:1: not an image: ../screenshots/"]);
  for (const odd of ["<img src='../logo.png'>", "<img src=../logo.png>", '<IMG src="../logo.png">', "<img", '<img alt="x">']) {
    assert.deepEqual(problems(`${odd}\n`), ['Home.md:1: image tag the wiki cannot rewrite (write <img src="...">)'], odd);
  }

  const dir = tmpDir("wiki-img2-");
  try {
    mkdirSync(join(dir, "docs/wiki"), { recursive: true });
    mkdirSync(join(dir, "docs/screenshots"), { recursive: true });
    writeFileSync(join(dir, "docs/logo.png"), "a");
    writeFileSync(join(dir, "docs/screenshots/logo.png"), "b");
    writeFileSync(join(dir, "secret.sh"), "x");
    const build = (text: string) => {
      writeFileSync(join(dir, "docs/wiki/Home.md"), text);
      return () => buildDir(join(dir, "docs/wiki"), join(dir, "out"), dir, "https://git.example.internal/owner/repo");
    };
    assert.throws(build('<img src="../../secret.sh">\n'), /not an image: secret\.sh/);
    assert.equal(existsSync(join(dir, "out/screenshots/secret.sh")), false);
    assert.throws(build('<img src="../logo.png">\n![b](../screenshots/logo.png)\n'), /two pictures named logo\.png/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
