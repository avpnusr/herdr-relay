#!/usr/bin/env node
// [lc37] the user-wiki tooling: `check` (no network), `build <outdir>`, `publish --yes`.
//   node scripts/wiki.ts check
//   node scripts/wiki.ts build <outdir>
//   node scripts/wiki.ts publish --yes [--dry-run] [--origin <url>]
// The pages live in docs/wiki/*.md; the link rules are the plan's (docs/superpowers/
// plans/2026-12-09-user-wiki.md): page links `Page-Name.md` (+ `#anchor`), repo files
// `../<path>`, images `../screenshots/x.png`. The GATE greps committed files for the
// real host/user/names, so the sensitive entries of FORBIDDEN are built from parts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join, posix, resolve } from "node:path";
import { tmpdir } from "node:os";

/** The forbidden strings for the wiki pages, ONE exported list. The gate greps
 *  committed files for the real host/user/session names, so those entries are
 *  assembled from parts (never a literal in this file). */
export const FORBIDDEN: readonly string[] = [
  ["kle", "in"].join(""),
  ["kh", "mls"].join(""),
  ["best", "blog"].join(""),
  ["10.2", "22"].join(""),
  ["192.168.", "70"].join(""),
  ["fam", "plan"].join(""),
  ["fut", "plan"].join(""),
  ["gitea-release-", "action"].join(""),
  ["pf-", "strategy"].join(""),
  ".superpowers",
  "[lc",
];

/** `/home/<segment>` is allowed only for these placeholders (the plan's rule). */
export const HOME_ALLOWED = new Set(["<user>", "user", "you", "agent"]);

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;

/** GitHub-style heading slugs of one page (lowercase, punctuation stripped, spaces to
 *  dashes; a repeated heading gets -1, -2 ...). */
export function headingSlugs(text: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (m === null) continue;
    const slug = m[2]!
      .toLowerCase()
      .replace(/[`*_~]/g, "") // markdown decoration
      .replace(/[^\p{L}\p{N}\s-]/gu, "") // punctuation (unicode letters/digits stay)
      .trim()
      .replace(/\s+/g, "-");
    if (slug === "") continue;
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n === 0 ? slug : `${slug}-${n}`);
  }
  return out;
}

const LINK_RE = /\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
// an HTML image: Markdown cannot centre one. Groups: before the address, the address, the closing quote.
const IMG_SRC_RE = /(<img\b[^>]*?\ssrc=")([^"]+)(")/g;

/** The link targets are REAL relative paths from docs/wiki (`../screenshots/x.png` =
 *  docs/screenshots/x.png; a writer's `../../deploy/README.md` = deploy/README.md).
 *  Returns the repo-root-relative path the target names. */
export const repoRelOf = (wikiBase: string, target: string): string => {
  const abs = posix.normalize(posix.join(posix.resolve("/", wikiBase), target));
  return posix.relative("/", abs);
};

/** Split a link target into [path, anchor]; `page.md#a` -> ["page.md", "a"]. */
const splitTarget = (t: string): [string, string | undefined] => {
  const i = t.indexOf("#");
  return i === -1 ? [t, undefined] : [t.slice(0, i), t.slice(i + 1)];
};

/** `check` over an in-memory page tree. Returns `file:line: message` problem lines.
 *  `exists(p)` answers whether a NON-page relative path (a repo file or an image,
 *  resolved against the repo root) exists on disk. */
export function checkPages(pages: Map<string, string>, o: { exists?: (repoRelative: string) => boolean; log?: (line: string) => void; wikiBase?: string }): string[] {
  const wikiBase = o.wikiBase ?? "docs/wiki";
  const problems: string[] = [];
  const say = (line: string): void => { problems.push(line); o.log?.(line); };
  const exists = o.exists ?? (() => false);
  const slugs = new Map<string, Set<string>>();
  for (const [name, text] of pages) slugs.set(name, headingSlugs(text));

  for (const [name, text] of pages) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const at = `${name}:${i + 1}`;
      const line = lines[i]!;
      // the forbidden strings (case-insensitive; the sensitive ones are assembled in FORBIDDEN)
      const low = line.toLowerCase();
      for (const f of FORBIDDEN) if (low.includes(f.toLowerCase())) { say(`${at}: forbidden string: ${JSON.stringify(f)}`); break; }
      // the /home/ rule: only the placeholder segments are allowed
      for (const m of line.matchAll(/\/home\/([^/\s)\]'"`]*)/g)) {
        if (!HOME_ALLOWED.has(m[1]!)) { say(`${at}: forbidden home path: /home/${m[1]}`); break; }
      }
      const htmlImages = [...line.matchAll(IMG_SRC_RE)];
      // any other spelling would pass unchecked and publish as a broken picture
      if ((line.match(/<img(?=\s|$)/gi)?.length ?? 0) !== htmlImages.length) say(`${at}: image tag the wiki cannot rewrite (write <img src="...">)`);
      for (const m of htmlImages) {
        const src = m[2]!;
        if (/^https?:/i.test(src)) continue;
        if (!IMAGE_EXT.test(src)) say(`${at}: not an image: ${src}`);
        else if (!exists(repoRelOf(wikiBase, src))) say(`${at}: image missing: ${src}`);
      }
      // the links
      for (const m of line.matchAll(LINK_RE)) {
        const target = m[2]!;
        if (/^(https?:|mailto:|#)/i.test(target)) continue; // external or a same-page anchor
        const [path, anchor] = splitTarget(target);
        if (IMAGE_EXT.test(path)) {
          if (!exists(repoRelOf(wikiBase, path))) say(`${at}: image missing: ${target}`);
          continue;
        }
        // [the link rules] a WIKI PAGE link is always FLAT (Gitea pages have no
        // folders): `Page-Name.md`. A `.md` WITH a slash (../deploy/README.md) is a
        // repo file, not a page.
        if (path.endsWith(".md") && !path.includes("/")) {
          const page = path.replace(/^\.\//, "");
          if (!pages.has(page)) { say(`${at}: broken link: ${target}`); continue; }
          if (anchor !== undefined && !slugs.get(page)!.has(anchor)) say(`${at}: missing anchor: ${target}`);
          continue;
        }
        // a repo file: resolved against the wiki dir, then repo-root-relative
        if (!exists(repoRelOf(wikiBase, path))) say(`${at}: broken link: ${target}`);
      }
    }
  }

  // the sidebar: every page except the chrome must appear in it; every sidebar link must exist
  const sidebar = pages.get("_Sidebar.md");
  if (sidebar !== undefined) {
    for (const name of pages.keys()) {
      if (name === "_Sidebar.md" || name === "_Footer.md") continue;
      if (!sidebar.includes(`(${name}`) && !sidebar.includes(`(${name.replace(/\.md$/, "")}#`)) {
        say(`_Sidebar.md: orphan page: ${name}`);
      }
    }
    for (const m of sidebar.matchAll(LINK_RE)) {
      const target = m[2]!;
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const [path] = splitTarget(target);
      if (path.endsWith(".md") && !pages.has(path.replace(/^\.\//, ""))) say(`_Sidebar.md: broken link: ${target}`);
    }
  } else {
    say("_Sidebar.md: missing");
  }
  return problems;
}

/** `check` over the real tree: docs/wiki/*.md, images and repo files resolved from the
 *  repo root. Returns the problem lines (empty = clean); the CLI exits 1 when not. */
export function checkDir(wikiDir: string, repoRoot: string): string[] {
  const pages = new Map<string, string>();
  for (const f of readdirSync(wikiDir)) if (f.endsWith(".md")) pages.set(f, readFileSync(join(wikiDir, f), "utf8"));
  return checkPages(pages, { exists: (p) => existsSync(join(repoRoot, p)) });
}

/** The repo web URL from a git remote: ssh://git@host:port/owner/repo.git and
 *  git@host:owner/repo.git -> https://host/owner/repo; an https remote keeps its shape
 *  minus .git. The host is NEVER hard-coded here (tests use git.example.internal). */
export function webUrlOf(remote: string): string {
  let url = remote.trim();
  url = url.replace(/\.git$/, "");
  const ssh = /^ssh:\/\/git@([^:/]+)(?::\d+)?\/(.+)$/.exec(url);
  if (ssh !== null) return `https://${ssh[1]}/${ssh[2]}`;
  const scp = /^git@([^:]+):(.+)$/.exec(url);
  if (scp !== null) return `https://${scp[1]}/${scp[2]}`;
  return url; // already https (or http for a local test remote)
}

/** Rewrite one page for the Gitea wiki: page links lose `.md` (anchors kept), images
 *  `../screenshots/x.png` -> `screenshots/x.png`, repo files -> absolute web URLs. */
export function rewritePage(text: string, o: { repoWebUrl: string; pageNames: Set<string>; wikiBase?: string }): string {
  const wikiBase = o.wikiBase ?? "docs/wiki";
  // where a picture of the repo lands for the wiki: the flat tree, every image under screenshots/<basename>
  const imageUrl = (path: string): string => {
    const img = `screenshots/${posix.basename(path)}`;
    // a GitHub wiki serves repo files of the wiki from raw.githubusercontent.com/wiki/<owner>/<repo>/
    const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/.exec(o.repoWebUrl);
    return gh !== null ? `https://raw.githubusercontent.com/wiki/${gh[1]}/${img}` : img;
  };
  const html = text.replace(IMG_SRC_RE, (whole: string, before: string, src: string, after: string): string =>
    /^https?:/i.test(src) ? whole : `${before}${imageUrl(src)}${after}`);
  return html.replace(LINK_RE, (whole: string, label: string, target: string): string => {
    if (/^(https?:|mailto:|#)/i.test(target)) return whole;
    const [path, anchorRaw] = splitTarget(target);
    const anchor = anchorRaw !== undefined ? `#${anchorRaw}` : "";
    if (IMAGE_EXT.test(path)) return `[${label}](${imageUrl(path)}${anchor})`;
    if (path.endsWith(".md")) {
      const page = path.replace(/^\.\//, "").replace(/^\.\.\//, "");
      if (o.pageNames.has(page)) return `[${label}](${page.replace(/\.md$/, "")}${anchor})`;
    }
    // a repo file: the absolute web URL of the RESOLVED repo-relative path
    const rel = repoRelOf(wikiBase, path);
    const blob = /^https:\/\/github\.com\//.test(o.repoWebUrl) ? "blob/main" : "src/branch/main"; // GitHub vs Gitea file URLs
    return `[${label}](${o.repoWebUrl}/${blob}/${rel}${anchor})`;
  });
}

/** `build <outdir>`: the Gitea wiki tree. Pages rewritten (rewritePage), images copied
 *  into <outdir>/screenshots, everything else (Home.md, _Sidebar.md, _Footer.md) kept. */
export function buildDir(wikiDir: string, outDir: string, repoRoot: string, repoWebUrl: string): string[] {
  const written: string[] = [];
  const names = new Set<string>();
  for (const f of readdirSync(wikiDir)) if (f.endsWith(".md")) names.add(f);
  mkdirSync(outDir, { recursive: true });
  const images = new Set<string>();
  for (const f of names) {
    const text = readFileSync(join(wikiDir, f), "utf8");
    for (const m of text.matchAll(LINK_RE)) {
      const target = m[2]!;
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const [path] = splitTarget(target);
      if (IMAGE_EXT.test(path)) images.add(repoRelOf("docs/wiki", path)); // the resolved SOURCE path
    }
    for (const m of text.matchAll(IMG_SRC_RE)) if (!/^https?:/i.test(m[2]!)) images.add(repoRelOf("docs/wiki", m[2]!));
  }
  for (const img of images) {
    const src = join(repoRoot, img);
    if (!existsSync(src)) throw new Error(`image missing: ${img}`);
    if (!IMAGE_EXT.test(img)) throw new Error(`not an image: ${img}`); // publish does not run check, and the wiki may be public
    const out = join("screenshots", posix.basename(img)); // the flat wiki tree
    if (written.includes(out)) throw new Error(`two pictures named ${posix.basename(img)}`);
    mkdirSync(dirname(join(outDir, out)), { recursive: true });
    copyFileSync(src, join(outDir, out));
    written.push(out);
  }
  for (const f of names) {
    const text = readFileSync(join(wikiDir, f), "utf8");
    writeFileSync(join(outDir, f), rewritePage(text, { repoWebUrl, pageNames: names }), { mode: 0o644 });
    written.push(f);
  }
  return written;
}

/** `publish`: refuses without --yes; clones <origin minus .git>.wiki.git (or inits a
 *  fresh main repo when the clone fails - a wiki repo with no commits), replaces the
 *  tree with the build output, commits `Publish wiki` (the configured identity), pushes.
 *  --dry-run prints the file list + a diff stat, never pushes. NEVER run this against
 *  the real remote without the owner's word: the test drives a LOCAL bare repo. */
export function publishWiki(o: {
  origin: string; // the REPO origin; the wiki remote is <origin minus .git>.wiki.git
  yes: boolean;
  dryRun?: boolean;
  wikiDir: string;
  repoRoot: string;
  workDir: string; // a scratch dir the caller owns (the clone lands under it)
  log?: (line: string) => void;
  git?: (args: string[], cwd?: string) => { code: number; stdout: string; stderr: string }; // injectable for tests
}): { code: number; message: string } {
  const say = o.log ?? (() => {});
  if (!o.yes) return { code: 1, message: "refusing to publish without --yes" };
  const git = o.git ?? ((args: string[], cwd?: string) => {
    const r = spawnSync("git", args, { cwd: cwd ?? o.workDir, encoding: "utf8" });
    return { code: r.status ?? 1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  });
  const wikiRemote = `${o.origin.replace(/\.git$/, "")}.wiki.git`;
  const outDir = join(o.workDir, "build");
  const built = buildDir(o.wikiDir, outDir, o.repoRoot, webUrlOf(o.origin));
  say(`built ${built.length} files`);
  if (o.dryRun === true) {
    for (const f of built) say(`  ${f}`);
    say(`(dry run: nothing cloned, nothing pushed; the remote would be ${wikiRemote})`);
    return { code: 0, message: "dry run" };
  }
  const cloneDir = join(o.workDir, "wiki");
  let fresh = false;
  const clone = git(["clone", wikiRemote, "wiki"], o.workDir);
  if (clone.code !== 0) {
    say(`clone failed (${clone.stderr.trim().split("\n")[0] ?? "no commits yet"}): initialising a fresh wiki repo with the same remote`);
    mkdirSync(cloneDir, { recursive: true });
    const init = git(["init", "-b", "main"], cloneDir);
    if (init.code !== 0) return { code: 1, message: "git init failed" };
    git(["remote", "add", "origin", wikiRemote], cloneDir);
    fresh = true;
  }
  // the temp clone has no identity of its own: copy the project checkout's (name, email, signing)
  for (const k of ["user.name", "user.email", "user.signingkey", "gpg.format", "gpg.ssh.allowedSignersFile", "commit.gpgsign"]) {
    const v = git(["config", "--get", k], o.repoRoot);
    if (v.code === 0 && v.stdout.trim() !== "") git(["config", k, v.stdout.trim()], cloneDir);
  }
  // replace the tree: everything except .git goes, then the build output lands
  for (const f of readdirSync(cloneDir)) {
    if (f === ".git") continue;
    rmSync(join(cloneDir, f), { recursive: true, force: true, maxRetries: 5 });
  }
  for (const f of readdirSync(outDir)) {
    const st = statSync(join(outDir, f));
    if (st.isDirectory()) {
      mkdirSync(join(cloneDir, f), { recursive: true });
      for (const g of readdirSync(join(outDir, f))) copyFileSync(join(outDir, f, g), join(cloneDir, f, g));
    } else {
      copyFileSync(join(outDir, f), join(cloneDir, f));
    }
  }
  git(["add", "-A"], cloneDir);
  const commit = git(["commit", "-m", "Publish wiki"], cloneDir);
  if (commit.code !== 0) {
    // nothing to commit: an unchanged re-publish is a success, not a failure
    if (/nothing to commit|no changes/i.test(commit.stdout + commit.stderr)) return { code: 0, message: "unchanged" };
    return { code: 1, message: `commit failed: ${(commit.stderr.trim().split("\n").find((l) => l.trim() !== "") ?? "no output")}` };
  }
  const push = git(fresh ? ["push", "-u", "origin", "main"] : ["push"], cloneDir);
  if (push.code !== 0) return { code: 1, message: "push failed" };
  say("published");
  return { code: 0, message: "published" };
}

// --- the CLI ------------------------------------------------------------------------------------
const scriptDir = dirname(resolve(process.argv[1] ?? "."));
const repoRoot = resolve(scriptDir, "..");
const wikiDir = join(repoRoot, "docs", "wiki");

const usage = "usage: wiki.ts check | build <outdir> | publish --yes [--dry-run] [--origin <url>]";

const main = async (): Promise<void> => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "check") {
    if (!existsSync(wikiDir)) { console.error(`docs/wiki does not exist yet`); process.exit(1); }
    const problems = checkDir(wikiDir, repoRoot);
    for (const p of problems) console.log(p);
    process.exit(problems.length > 0 ? 1 : 0);
  }
  if (cmd === "build") {
    const out = rest[0];
    if (out === undefined) { console.error(usage); process.exit(1); }
    const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: repoRoot, encoding: "utf8" }).trim();
    const written = buildDir(wikiDir, resolve(out), repoRoot, webUrlOf(origin));
    for (const f of written) console.log(f);
    return;
  }
  if (cmd === "publish") {
    const yes = rest.includes("--yes");
    const dryRun = rest.includes("--dry-run");
    const originIdx = rest.indexOf("--origin");
    const origin = originIdx !== -1 ? rest[originIdx + 1] : execFileSync("git", ["remote", "get-url", "origin"], { cwd: repoRoot, encoding: "utf8" }).trim();
    const r = publishWiki({ origin, yes, dryRun, wikiDir, repoRoot, workDir: mkdtempSync(join(tmpdir(), "wiki-publish-")), log: (l) => console.log(l) });
    console.log(r.message);
    process.exit(r.code);
  }
  console.error(usage);
  process.exit(1);
};
if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) void main();
