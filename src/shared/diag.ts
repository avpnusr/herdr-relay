// [lc49 T1] the diagnostics snapshot the server sends and every renderer consumes.
// Strict parse: unknown keys are NEVER copied (no path, hostname or command output can
// ride a field into the client); a bad commit id is dropped from versions (not fatal);
// a bad number, disk shape or count refuses the whole snapshot.
export interface DiskDiag { id: "home" | "root"; usedB: number; freeB: number; totalB: number }
export interface Diag {
  uptimeS: number;
  versions: { running?: string; checkout?: string; build?: string }; // 7 lowercase hex or absent
  disks: DiskDiag[]; // 0 to 2 entries, ids unique (a failing statfs drops that disk)
  load5?: number; cores: number; memFreeB: number; memTotalB: number;
  git?: { tamper: string[]; unverified: string[] }; // [lc54 B8] flagged container projects, names only
}

const HEX7 = /^[0-9a-f]{7}$/;
// a copy of SESSION_RE (src/server/ids.ts): shared must never import from the server
export const SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const GIT_FLAGS_MAX = 20;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isDiskId = (v: unknown): v is DiskDiag["id"] => v === "home" || v === "root";

export function parseDiag(raw: unknown): Diag | undefined {
  if (!obj(raw)) return undefined;
  const m = raw;
  if (!num(m.uptimeS) || !num(m.cores) || !num(m.memFreeB) || !num(m.memTotalB)) return undefined;
  if (m.load5 !== undefined && !num(m.load5)) return undefined;
  const versions: Diag["versions"] = {};
  if (m.versions !== undefined) {
    if (!obj(m.versions)) return undefined;
    for (const k of ["running", "checkout", "build"] as const) {
      const v = m.versions[k];
      if (v === undefined) continue;
      // a commit that is not 7 lowercase hex is dropped, never fatal: any reader may fail
      if (typeof v !== "string" || !HEX7.test(v)) continue;
      versions[k] = v;
    }
  }
  if (!Array.isArray(m.disks) || m.disks.length > 2) return undefined;
  const seen = new Set<DiskDiag["id"]>();
  const disks: DiskDiag[] = [];
  for (const d of m.disks) {
    if (!obj(d)) return undefined;
    if (!isDiskId(d.id) || seen.has(d.id)) return undefined; // unknown or duplicated id: hostile shape
    if (!num(d.usedB) || !num(d.freeB) || !num(d.totalB)) return undefined;
    seen.add(d.id);
    disks.push({ id: d.id, usedB: d.usedB, freeB: d.freeB, totalB: d.totalB });
  }
  const out: Diag = { uptimeS: m.uptimeS, versions, disks, cores: m.cores, memFreeB: m.memFreeB, memTotalB: m.memTotalB };
  if (m.load5 !== undefined) out.load5 = m.load5;
  if (m.git !== undefined) {
    // the lists are arrays (else the whole snapshot refuses, like the disks rule); a bad ENTRY
    // is dropped, not fatal; deduped, first 20; the key exists only when something is flagged
    if (!obj(m.git) || !Array.isArray(m.git.tamper) || !Array.isArray(m.git.unverified)) return undefined;
    const clean = (arr: unknown[]): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const v of arr) {
        if (typeof v !== "string" || !SESSION_NAME_RE.test(v) || seen.has(v)) continue;
        seen.add(v);
        out.push(v);
        if (out.length >= GIT_FLAGS_MAX) break;
      }
      return out;
    };
    const tamper = clean(m.git.tamper);
    const unverified = clean(m.git.unverified);
    if (tamper.length > 0 || unverified.length > 0) out.git = { tamper, unverified };
  }
  return out;
}
