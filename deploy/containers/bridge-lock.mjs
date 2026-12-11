// Derives a minimal npm project (package.json + package-lock.json) for SEVERAL root packages (bridge.sh: pi-claude-bridge,
// pi-intercom, pi-ollama-cloud) from the OWNER'S existing package-lock.json (the one next to their installed pi packages), so
// bridge.sh can `npm ci` exactly the versions and integrity hashes the owner already runs instead of resolving ranges again.
//   node bridge-lock.mjs <owner package-lock.json> <out dir> <name@exact version>...
// The subtree = the roots plus everything reachable through `dependencies` and `optionalDependencies` (node resolution:
// the nested node_modules first, then the parents). Peer dependencies are NOT followed (pi supplies @earendil-works/* itself;
// the owner's own tree has none either). A missing required dependency, a missing package or a version mismatch exits 1, and so does a
// kept esbuild without its linux-x64 binary package (`npm ci --ignore-scripts` has no postinstall fallback to fetch it).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function closure(packages, roots) {
  if (roots.length === 0) throw new Error("no root packages given");
  const queue = [];
  for (const { name, version } of roots) {
    const root = packages[`node_modules/${name}`];
    if (root === undefined) throw new Error(`${name} is not in the lock file`);
    if (root.version !== version) throw new Error(`the lock file has ${name}@${root.version}, expected ${version}`);
    queue.push(`node_modules/${name}`);
  }
  const parentOf = (k) => (k.includes("/node_modules/") ? k.slice(0, k.lastIndexOf("/node_modules/")) : "");
  const resolve = (dep, from) => {
    for (let base = from; ; base = parentOf(base)) {
      const cand = `${base === "" ? "" : `${base}/`}node_modules/${dep}`;
      if (packages[cand] !== undefined) return cand;
      if (base === "") return undefined;
    }
  };
  const keep = new Map();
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

const REGISTRY = "https://registry.npmjs.org/";

/** LOCKED must mean "registry tarballs with hashes" (secrev m3): a kept entry that is a link, has no integrity hash or does not resolve to the public registry (a git/file/other-registry source) is refused. The root project entry "" is never in `keep`. */
function assertRegistryEntries(keep) {
  for (const [k, e] of keep) {
    if (e.link === true) throw new Error(`${k} is a link, not a registry package`);
    if (typeof e.integrity !== "string" || e.integrity === "") throw new Error(`${k} has no integrity hash`);
    if (typeof e.resolved !== "string" || !e.resolved.startsWith(REGISTRY)) throw new Error(`${k} does not resolve to ${REGISTRY}`);
  }
}

export function derive(lock, roots) {
  if (lock === null || typeof lock !== "object" || typeof lock.packages !== "object" || lock.packages === null) throw new Error("not an npm lockfile (no packages map)");
  const keep = closure(lock.packages, roots);
  assertRegistryEntries(keep);
  if (keep.has("node_modules/esbuild") && !keep.has("node_modules/@esbuild/linux-x64")) throw new Error("esbuild is in the closure but @esbuild/linux-x64 is not in the lock file");
  const dependencies = Object.fromEntries(roots.map((r) => [r.name, r.version]));
  const packages = { "": { name: "hw-bridge", version: "0.0.0", dependencies } };
  for (const k of [...keep.keys()].sort()) packages[k] = keep.get(k);
  return {
    pkg: { name: "hw-bridge", version: "0.0.0", private: true, dependencies },
    lock: { name: "hw-bridge", version: "0.0.0", lockfileVersion: lock.lockfileVersion ?? 3, requires: true, packages },
    count: keep.size,
  };
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [lockPath, out, ...specs] = process.argv.slice(2);
  try {
    if (lockPath === undefined || out === undefined || specs.length === 0) throw new Error("usage: bridge-lock.mjs <package-lock.json> <out dir> <name@version>...");
    const roots = specs.map((spec) => {
      const at = spec.lastIndexOf("@");
      if (at < 1) throw new Error(`'${spec}' is not name@version`);
      return { name: spec.slice(0, at), version: spec.slice(at + 1) };
    });
    const d = derive(JSON.parse(readFileSync(lockPath, "utf8")), roots);
    writeFileSync(join(out, "package.json"), `${JSON.stringify(d.pkg, null, 2)}\n`);
    writeFileSync(join(out, "package-lock.json"), `${JSON.stringify(d.lock, null, 2)}\n`);
    console.log(`${d.count} packages`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
