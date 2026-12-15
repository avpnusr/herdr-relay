// [lc49 T3] the diagnostics snapshot collector. Pure over the seams so every test uses
// fakes; every failing read yields an absent field (or 0 where the type demands a number),
// never a throw, and never a path or hostname in the result (only fixed words, integers
// and 7-hex commit ids reach the message - the Global Constraints rule).
import * as fs from "node:fs";
import * as os from "node:os";
import { readCheckoutCommit, readBuildCommit } from "./gitcommit.ts";
import type { Diag, DiskDiag } from "../shared/diag.ts";

const HEX7 = /^[0-9a-f]{7}$/;

export interface DiagSeams {
  home: string;
  statfs(path: string): { bsize: number; blocks: number; bfree: number; bavail: number };
  devOf(path: string): number;
  loadavg(): number[];
  cores(): number;
  freemem(): number;
  totmem(): number;
  uptime(): number;
  checkout(): string | undefined;
  build(): string | undefined;
  running: string | undefined;
}

// only a validated 7-hex commit survives; a stray path-shaped seam value never does
const hex7 = (v: unknown): string | undefined => (typeof v === "string" && HEX7.test(v) ? v : undefined);

const num = (v: number): boolean => Number.isFinite(v);

// One disk from an ALREADY READ statfs; a non-finite number drops exactly that disk.
function diskFrom(id: DiskDiag["id"], st: { bsize: number; blocks: number; bfree: number; bavail: number }): DiskDiag | undefined {
  const totalB = st.blocks * st.bsize;
  const usedB = (st.blocks - st.bfree) * st.bsize;
  const freeB = st.bavail * st.bsize;
  if (!num(totalB) || !num(usedB) || !num(freeB)) return undefined;
  return { id, usedB, freeB, totalB };
}

export function collectDiag(s: DiagSeams): Diag {
  // every seam is read defensively ONCE per collect (a seam may be expensive or counting);
  // a throw is undefined / 0, never a crash, and only that one read is lost
  const safe = (f: () => number): number => {
    try {
      const v = f();
      return num(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  let h: { bsize: number; blocks: number; bfree: number; bavail: number } | undefined;
  let r: typeof h | undefined;
  try {
    h = s.statfs(s.home);
  } catch {
    /* the home disk is absent */
  }
  try {
    r = s.statfs("/");
  } catch {
    /* the root disk is absent */
  }
  const disks: DiskDiag[] = [];
  const home = h !== undefined ? diskFrom("home", h) : undefined;
  if (home !== undefined) disks.push(home);
  // the root disk is only a DIFFERENT filesystem: different st_dev AND different
  // statfs numbers, else it is the same disk with the same numbers twice. A home
  // statfs that failed must not take the root disk down with it (each disk drops alone).
  try {
    if (s.devOf("/") !== s.devOf(s.home)) {
      const differs = h === undefined || r === undefined || r.bsize !== h.bsize || r.blocks !== h.blocks || r.bfree !== h.bfree;
      const root = differs && r !== undefined ? diskFrom("root", r) : undefined;
      if (root !== undefined) disks.push(root);
    }
  } catch {
    /* no root disk */
  }
  let load5: number | undefined;
  try {
    const la = s.loadavg();
    if (la.length >= 3 && !(la[0] === 0 && la[1] === 0 && la[2] === 0) && num(la[1]!)) load5 = la[1]!; // all-zero = no reading
  } catch {
    /* load unknown */
  }
  let co: string | undefined;
  let bu: string | undefined;
  try {
    co = hex7(s.checkout()); // each reader runs ONCE per snapshot
  } catch {
    /* checkout unknown */
  }
  try {
    bu = hex7(s.build());
  } catch {
    /* build unknown */
  }
  const ru = s.running !== undefined ? hex7(s.running) : undefined;
  const versions: Diag["versions"] = {};
  if (ru !== undefined) versions.running = ru; // a rejected commit is ABSENT, never an undefined key
  if (co !== undefined) versions.checkout = co;
  if (bu !== undefined) versions.build = bu;
  try {
    return {
      uptimeS: safe(s.uptime),
      versions,
      disks,
      ...(load5 !== undefined ? { load5 } : {}),
      cores: safe(s.cores),
      memFreeB: safe(s.freemem),
      memTotalB: safe(s.totmem),
    };
  } catch {
    return { uptimeS: 0, versions: {}, disks: [], cores: 0, memFreeB: 0, memTotalB: 0 }; // never throws
  }
}

/** The real seams (prod): freemem() is MemAvailable on Linux (what the verdict wants). */
export function createDiag(
  o: {
    running: string | undefined;
    repoRoot: string;
    buildFile: string;
    /** [T3b] the clock, default Date.now (injected so the 1 s test is deterministic) */
    now?: () => number;
    /** [T3b] a seams override for tests; default = the real OS seams below */
    seams?: DiagSeams;
  },
): () => Diag {
  const now = o.now ?? Date.now;
  const seams: DiagSeams = o.seams ?? {
    home: os.homedir(),
    statfs: (p: string) => {
      const st = fs.statfsSync(p);
      return { bsize: st.bsize, blocks: st.blocks, bfree: st.bfree, bavail: st.bavail };
    },
    devOf: (p: string) => fs.statSync(p).dev,
    loadavg: () => os.loadavg(),
    cores: () => os.availableParallelism(),
    freemem: () => os.freemem(), // MemAvailable, not MemFree
    totmem: () => os.totalmem(),
    uptime: () => process.uptime(),
    checkout: () => readCheckoutCommit(o.repoRoot),
    build: () => readBuildCommit(o.buildFile),
    running: o.running,
  };
  // [T3b] a server-wide 1 s cache: the ws limit gates the asks (4/s per connection), this
  // gates the COST, so parallel connections inside one second share one collected snapshot
  let last: { at: number; v: Diag } | undefined;
  return () => {
    const t = now();
    if (last !== undefined && t - last.at < 1000) return last.v;
    const v = collectDiag(seams);
    last = { at: t, v };
    return v;
  };
}
