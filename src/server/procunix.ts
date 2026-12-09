// [T9-fix nit] the /proc/net/unix row parser, shared by the lifecycle's host ownership
// proof and the container's (T9a). Kept in a tiny module so containerproc does not drag
// the whole lifecycle (cli imports, timers) into the runtime chain. T17 builds all three
// fs seams (fs: FsSeam, fsAssets: FsAssets, procFs: ProcFs) from node:fs - none of them
// is a new implementation, just the shaped real one.

/** The listening inodes of `socket` in a /proc/net/unix table: Num RefCount Protocol
 *  Flags Type St Inode Path; only LISTENING rows (flags 00010000, state 01), the path
 *  compared exactly (a space-padded decoy never matches; spaces in the real path work
 *  because the path is everything after the 7th field). */
export function unixInodesFor(unix: string, socket: string): string[] {
  const out: string[] = [];
  for (const line of unix.split("\n")) {
    // Num RefCount Protocol Flags Type St Inode Path - the path is everything after the 7th field
    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m || m[8] !== socket || !/^\d+$/.test(m[7])) continue;
    if ((parseInt(m[4], 16) & 0x10000) === 0 || m[6] !== "01") continue; // not a listening row
    out.push(m[7]);
  }
  return out;
}
