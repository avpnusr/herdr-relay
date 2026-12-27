// [lc49 T2] the hardened commit readers for the diag message. A .git that is odd (a
// FIFO, a symlink, an oversized file, a .. in a ref) must never block, escape or leak:
// every read is one small hardened syscall session (O_NOFOLLOW|O_NONBLOCK, fstat regular
// file, a hard size cap) and only a validated 7-hex prefix ever leaves the function.
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants as fsConst } from "node:fs";
import { join, resolve } from "node:path";
import { parseReleaseJson } from "./setup/release.ts";

const SMALL_CAP = 4096; // HEAD, .git, commondir, a loose ref file: one short line
const PACKED_CAP = 1024 * 1024; // packed-refs can genuinely be big
const BUILD_CAP = 1024; // build.json is {"commit":"<7>"}, tiny
const RELEASE_CAP = 64 * 1024; // release.json is tiny but the parser caps at 64 KiB
const REF_RE = /^refs\/[A-Za-z0-9._/-]{1,200}$/; // no newlines, no whitespace, no escapes
const HEX40 = /^[0-9a-f]{40}$/;

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One read: no symlink following, no blocking, regular files only, at most `cap` bytes. */
function readSmall(path: string, cap: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > cap) return undefined; // a FIFO/dir is not a file; oversized is refused, never truncated
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, null);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/** 40 hex in (any whitespace around it), 7 hex out; anything else is undefined. */
const commit7 = (s: string | undefined): string | undefined => {
  if (s === undefined) return undefined;
  const t = s.trim();
  return HEX40.test(t) ? t.slice(0, 7) : undefined;
};

export function readCheckoutCommit(repoRoot: string): string | undefined {
  try {
    const dotGit = join(repoRoot, ".git");
    let gitDir: string;
    let common: string;
    const st = lstatSync(dotGit); // lstat: a symlinked .git is refused outright
    if (st.isDirectory()) {
      gitDir = dotGit;
      common = dotGit;
    } else if (st.isFile()) {
      // the worktree shape: one level is followed, the ref lives in the common dir
      const g = /^gitdir: (.+)$/.exec(readSmall(dotGit, SMALL_CAP)?.trim() ?? "")?.[1]?.trim();
      if (g === undefined) return undefined;
      gitDir = resolve(repoRoot, g);
      const cd = readSmall(join(gitDir, "commondir"), SMALL_CAP)?.trim();
      common = cd !== undefined ? resolve(gitDir, cd) : gitDir;
    } else {
      return undefined;
    }
    const head = readSmall(join(gitDir, "HEAD"), SMALL_CAP)?.trim();
    if (head === undefined) return undefined;
    const ref = /^ref: (.+)$/.exec(head)?.[1]?.trim();
    if (ref === undefined) return commit7(head); // detached HEAD: the sha is on the line itself
    if (ref.includes("..") || !REF_RE.test(ref)) return undefined; // never resolve outside, never trust a shape
    const loose = commit7(readSmall(join(common, ref), SMALL_CAP));
    if (loose !== undefined) return loose;
    const packed = readSmall(join(common, "packed-refs"), PACKED_CAP)?.split("\n");
    if (packed === undefined) return undefined;
    for (const line of packed) {
      if (line.startsWith("#") || line.startsWith("^") || line.length === 0) continue;
      const sp = line.indexOf(" ");
      if (sp < 0) continue;
      if (line.slice(sp + 1).trim() === ref) return commit7(line.slice(0, sp));
    }
    return undefined;
  } catch {
    return undefined; // never throws
  }
}

export function readBuildCommit(buildFile: string): string | undefined {
  const txt = readSmall(buildFile, BUILD_CAP);
  if (txt === undefined) return undefined;
  try {
    const j: unknown = JSON.parse(txt);
    if (obj(j) && typeof j.commit === "string" && /^[0-9a-f]{7}$/.test(j.commit)) return j.commit;
  } catch {
    return undefined; // bad JSON
  }
  return undefined;
}

/** [lc109 wire] The release.json of a running release: its 40-hex commit cut to 7 hex,
 *  or undefined (a tarball release has commit:null, so Diagnostics says unreadable). */
export function readReleaseCommit(releaseFile: string): string | undefined {
  const txt = readSmall(releaseFile, RELEASE_CAP);
  if (txt === undefined) return undefined;
  const parsed = parseReleaseJson(txt);
  if (!parsed.ok || parsed.info.commit === null) return undefined;
  return parsed.info.commit.slice(0, 7);
}

/** [lc109 wire] The release.json's source (the checkout folder it was built from). */
export function readReleaseSource(releaseFile: string): string | undefined {
  const txt = readSmall(releaseFile, RELEASE_CAP);
  if (txt === undefined) return undefined;
  const parsed = parseReleaseJson(txt);
  return parsed.ok ? parsed.info.source : undefined;
}
