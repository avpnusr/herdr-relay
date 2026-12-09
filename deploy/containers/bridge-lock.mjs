// Derives a minimal npm project (package.json + package-lock.json) for `pi-claude-bridge` from the OWNER'S existing
// package-lock.json (the one next to their installed pi packages), so bridge.sh can `npm ci` exactly the versions and integrity
// hashes the owner already runs instead of resolving ranges again from the registry.
//   node bridge-lock.mjs <owner package-lock.json> <exact version> <out dir>
// The subtree = pi-claude-bridge plus everything reachable through `dependencies` and `optionalDependencies` (node resolution:
// the nested node_modules first, then the parents). Peer dependencies are NOT followed (pi supplies @earendil-works/* itself;
// the owner's own tree has none either). A missing required dependency, a missing package or a version mismatch exits 1.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function closure(packages, rootName, rootVersion) {
  const rootKey = `node_modules/${rootName}`;
  const root = packages[rootKey];
  if (root === undefined) throw new Error(`${rootName} is not in the lock file`);
  if (root.version !== rootVersion) throw new Error(`the lock file has ${rootName}@${root.version}, expected ${rootVersion}`);
  const parentOf = (k) => (k.includes("/node_modules/") ? k.slice(0, k.lastIndexOf("/node_modules/")) : "");
  const resolve = (dep, from) => {
    for (let base = from; ; base = parentOf(base)) {
      const cand = `${base === "" ? "" : `${base}/`}node_modules/${dep}`;
      if (packages[cand] !== undefined) return cand;
      if (base === "") return undefined;
    }
  };
  const keep = new Map();
  const queue = [rootKey];
  while (queue.length > 0) {
    const k = queue.pop();
    if (keep.has(k)) continue;
    const e = packages[k];
    keep.set(k, e);
    for (const [group, required] of [["dependencies", true], ["optionalDependencies", false]]) {
      for (const dep of Object.keys(e[group] ?? {})) {
        const r = resolve(dep, k);
        if (r === undefined) {
          if (required) throw new Error(`required dependency ${dep} of ${k} is not in the lock file`);
          continue;
        }
        // the image is Debian (glibc): the musl build of the SDK's claude binary (about 150 MB) is never used (the bridge picks the glibc one first)
        if (!required && /-musl$/.test(dep)) continue;
        queue.push(r);
      }
    }
  }
  return keep;
}

export function derive(lock, rootName, rootVersion) {
  if (lock === null || typeof lock !== "object" || typeof lock.packages !== "object" || lock.packages === null) throw new Error("not an npm lockfile (no packages map)");
  const keep = closure(lock.packages, rootName, rootVersion);
  const packages = { "": { name: "hw-bridge", version: "0.0.0", dependencies: { [rootName]: rootVersion } } };
  for (const k of [...keep.keys()].sort()) packages[k] = keep.get(k);
  return {
    pkg: { name: "hw-bridge", version: "0.0.0", private: true, dependencies: { [rootName]: rootVersion } },
    lock: { name: "hw-bridge", version: "0.0.0", lockfileVersion: lock.lockfileVersion ?? 3, requires: true, packages },
    count: keep.size,
  };
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [lockPath, version, out] = process.argv.slice(2);
  try {
    if (lockPath === undefined || version === undefined || out === undefined) throw new Error("usage: bridge-lock.mjs <package-lock.json> <version> <out dir>");
    const d = derive(JSON.parse(readFileSync(lockPath, "utf8")), "pi-claude-bridge", version);
    writeFileSync(join(out, "package.json"), `${JSON.stringify(d.pkg, null, 2)}\n`);
    writeFileSync(join(out, "package-lock.json"), `${JSON.stringify(d.lock, null, 2)}\n`);
    console.log(`${d.count} packages`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
