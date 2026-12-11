// Types for bridge-lock.mjs (imported by bridge.test.ts; the script itself runs as `node bridge-lock.mjs`).
export interface NpmLockPackage { version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; [k: string]: unknown }
export type NpmLockPackages = Record<string, NpmLockPackage>;
export interface BridgeRoot { name: string; version: string }
export function closure(packages: NpmLockPackages, roots: BridgeRoot[]): Map<string, NpmLockPackage>;
export function derive(lock: unknown, roots: BridgeRoot[]): {
  pkg: { name: string; version: string; private: boolean; dependencies: Record<string, string> };
  lock: { name: string; version: string; lockfileVersion: number; requires: boolean; packages: NpmLockPackages };
  count: number;
};
