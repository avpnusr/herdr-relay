// Path component walk for the backup/restore feature [lc43]: every EXISTING directory
// component of a path is lstat-checked (no symlink, owned by the user, a real directory)
// before anything is read from or written into it. Generic and pure of collector types:
// the restore applier (T4b) uses the same walk. A missing component stops the walk with
// undefined — the later read reports absent.
import { lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export function componentProblem(path: string, homeReal: string, o?: { uid?: number; allowSymlink?: string }): string | undefined {
  const uid = o?.uid ?? process.getuid?.() ?? 0;
  const rel = relative(resolve(homeReal), dirname(resolve(path)));
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return undefined; // not below homeReal: not our walk (a directory NAMED ..x is still walked)
  let cur = resolve(homeReal);
  for (const part of rel.split("/")) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return undefined; // missing component: the later read reports absent
    }
    if (st.isSymbolicLink()) {
      if (o?.allowSymlink !== undefined && cur === resolve(o.allowSymlink)) continue; // e.g. the dotfiles-managed config root
      return "symlink in path; copy it by hand";
    }
    if (!st.isDirectory()) return "not a directory in path; copy it by hand";
    if (st.uid !== uid) return "foreign owner in path; copy it by hand";
    // shortcut: assumes the user-private-group convention (gid == uid); a shared primary group is treated as "others"
    const gid = process.getgid?.() ?? -1;
    const others = st.mode & 0o002 || (st.mode & 0o020 && !(st.gid === gid && gid === uid));
    if (others && !(st.mode & 0o1000)) return "writable by others in path; copy it by hand";
  }
  return undefined;
}
