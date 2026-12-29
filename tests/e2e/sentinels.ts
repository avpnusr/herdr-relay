// Central synthetic sentinel fixture: fixed fake keys for tests and a scanner that proves none of them appear in
// rendered DOM/URLs/storage/console, server log/audit or named setup/diagnostics/backup output. It never prints a
// matched value (only the sink label) and never touches the real home.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Page } from "playwright-core";

export const SENTINEL_PREFIX = "sk-SENTINEL-lc130-";

export const SENTINELS = Object.freeze({
  authAccess: `${SENTINEL_PREFIX}auth-access-7f3a9c2e`,
  authRefresh: `${SENTINEL_PREFIX}auth-refresh-4b1d8e6a`,
  codexAccess: `${SENTINEL_PREFIX}codex-access-2c9e5d17`,
  codexRefresh: `${SENTINEL_PREFIX}codex-refresh-8a6f0b3d`,
  apiKey: `${SENTINEL_PREFIX}api-key-1e7c4a90`,
  ollamaKey: `${SENTINEL_PREFIX}ollama-key-5d2b8f61`,
  localKey: `${SENTINEL_PREFIX}local-key-9f4a1c72`,
  providerKey: `${SENTINEL_PREFIX}provider-key-3b8d6e45`,
});

/** A fixed synthetic sentinel for a label (lowercase letters, digits, hyphens). */
export function makeSentinel(label: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(label)) throw new Error("makeSentinel: label must be lowercase letters, digits and hyphens");
  return `${SENTINEL_PREFIX}${label}`;
}

export interface SentinelScan {
  /** Browser page: rendered text/HTML, input values, current + resource URLs, localStorage/sessionStorage and cookies. */
  page?: Page;
  /** Named text blobs (evaluated now; functions may be async). */
  texts?: Record<string, string | (() => string | Promise<string>) | null | undefined>;
  /** Named files (label -> path) or plain paths. */
  files?: Record<string, string> | readonly string[];
  /** Named directories (label -> path) or plain paths; walked without following symlinks. */
  dirs?: Record<string, string> | readonly string[];
  /** Directory/file base names skipped while walking (default: node_modules, .git, .cache, dist). */
  skip?: readonly string[];
  /** Console messages captured by the test (e.g. E2EPage.problems.console). */
  console?: readonly string[];
  /** Uncaught page errors captured by the test (e.g. E2EPage.problems.pageErrors). */
  pageErrors?: readonly string[];
  /** Convenience: E2EPage.problems-style object. */
  problems?: { console?: readonly string[]; pageErrors?: readonly string[] };
  maxFileBytes?: number;
  maxFiles?: number;
}

export interface HarnessLike {
  home?: string;
  configDir?: string;
  serverLog?: () => string;
}

const DEFAULT_SKIP = ["node_modules", ".git", ".cache", "dist"];

function fileScan(label: string, buf: Buffer, secrets: readonly string[]): string | null {
  for (let i = 0; i < secrets.length; i++) {
    if (buf.indexOf(Buffer.from(secrets[i]!, "utf8")) !== -1) return label;
  }
  return null;
}

function textScan(text: string, label: string, secrets: readonly string[]): string | null {
  for (let i = 0; i < secrets.length; i++) if (text.includes(secrets[i]!)) return label;
  return null;
}

/** Build a scan from a harness: server log plus every file under its config dir (settings, audit, setup state). */
export function harnessSecretScan(h: HarnessLike, page?: Page | null, extra: Partial<SentinelScan> = {}): SentinelScan {
  const texts: Record<string, string | (() => string | Promise<string>) | null | undefined> = {
    ...(h.serverLog !== undefined ? { "server log": () => h.serverLog!() } : {}),
    ...(extra.texts ?? {}),
  };
  const dirs: Record<string, string> = {};
  if (h.configDir !== undefined) dirs["config dir"] = h.configDir;
  if (Array.isArray(extra.dirs)) extra.dirs.forEach((d, i) => { dirs[`dir ${i + 1}`] = d; });
  else if (extra.dirs !== undefined) Object.assign(dirs, extra.dirs);
  return {
    ...(page !== undefined && page !== null ? { page } : {}),
    ...extra,
    texts,
    dirs,
  };
}

/** Scan all sinks and throw on the first sentinel found; the error names only the sink, never the value. */
export async function assertNoSecret(secrets: readonly string[], scan: SentinelScan = {}): Promise<void> {
  const vals = [...new Set(secrets)];
  for (const v of vals) {
    if (typeof v !== "string" || v.length < 8 || !v.startsWith(SENTINEL_PREFIX)) throw new Error("assertNoSecret: values must be synthetic sentinels from tests/e2e/sentinels.ts");
  }
  const maxBytes = scan.maxFileBytes ?? 8 * 1024 * 1024;
  const maxFiles = scan.maxFiles ?? 500;
  const check = (text: string, label: string) => {
    const hit = textScan(text, label, vals);
    if (hit !== null) throw new Error(`synthetic sentinel found in ${hit}`);
  };
  const checkBuf = (buf: Buffer, label: string) => {
    const hit = fileScan(label, buf, vals);
    if (hit !== null) throw new Error(`synthetic sentinel found in ${hit}`);
  };

  if (scan.page !== undefined) {
    const page = scan.page;
    const data = await page.evaluate(() => {
      const ls: Record<string, string> = {};
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; ls[k] = localStorage.getItem(k) ?? ""; } } catch { /* storage unavailable */ }
      const ss: Record<string, string> = {};
      try { for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!; ss[k] = sessionStorage.getItem(k) ?? ""; } } catch { /* storage unavailable */ }
      const inputs = Array.from(document.querySelectorAll("input, textarea, select")).map((el) => (el as HTMLInputElement).value ?? "");
      let resources: string[] = [];
      try { resources = performance.getEntriesByType("resource").map((e) => e.name); } catch { /* none */ }
      let html = "";
      try { html = document.documentElement?.outerHTML ?? ""; } catch { /* none */ }
      let text = "";
      try { text = document.body?.innerText ?? document.documentElement?.textContent ?? ""; } catch { /* none */ }
      return { href: location.href, html, text, inputs, ls, ss, resources, cookie: document.cookie };
    });
    check(JSON.stringify(data), "page (DOM/URL/storage)");
    try {
      const cookies = await page.context().cookies();
      check(JSON.stringify(cookies), "page cookies");
    } catch { /* page closed: the evaluate above would have thrown */ }
  }

  for (const [label, value] of Object.entries(scan.texts ?? {})) {
    if (value === undefined || value === null) continue;
    const text = typeof value === "function" ? await value() : value;
    if (typeof text === "string") check(text, label);
  }
  for (const c of scan.console ?? []) check(c, "page console");
  for (const e of scan.pageErrors ?? []) check(e, "page errors");
  for (const c of scan.problems?.console ?? []) check(c, "page console");
  for (const e of scan.problems?.pageErrors ?? []) check(e, "page errors");

  const files: Record<string, string> = {};
  if (Array.isArray(scan.files)) scan.files.forEach((p, i) => { files[`file ${i + 1}: ${p}`] = p; });
  else if (scan.files !== undefined) Object.assign(files, scan.files);
  for (const [label, path] of Object.entries(files)) {
    let st;
    try { st = lstatSync(path); } catch { continue; } // a sink that was not created yet cannot leak
    if (!st.isFile() || st.isSymbolicLink()) continue;
    if (st.size > maxBytes) throw new Error(`assertNoSecret: ${label} is larger than the scan limit (${st.size} bytes)`);
    checkBuf(readFileSync(path as string), label);
  }

  const dirs: Record<string, string> = {};
  if (Array.isArray(scan.dirs)) scan.dirs.forEach((p, i) => { dirs[`dir ${i + 1}: ${p}`] = p; });
  else if (scan.dirs !== undefined) Object.assign(dirs, scan.dirs);
  const skip = new Set(scan.skip ?? DEFAULT_SKIP);
  let count = 0;
  const walk = (root: string, label: string, dir: string, depth: number) => {
    if (count >= maxFiles) throw new Error(`assertNoSecret: ${label} exceeded the ${maxFiles}-file scan limit`);
    if (depth > 16) return;
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names.sort()) {
      const p = join(dir, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (skip.has(name)) continue;
        walk(root, label, p, depth + 1);
      } else if (st.isFile()) {
        count++;
        if (count > maxFiles) throw new Error(`assertNoSecret: ${label} exceeded the ${maxFiles}-file scan limit`);
        if (st.size > maxBytes) throw new Error(`assertNoSecret: ${label}: ${relative(root, p)} is larger than the scan limit`);
        checkBuf(readFileSync(p), `${label}: ${relative(root, p)}`);
      }
    }
  };
  for (const [label, dir] of Object.entries(dirs)) walk(resolve(dir), label, resolve(dir), 0);
}

/** Convenience wrapper: scan the harness server log + config dir, a page and any extra sinks. */
export async function assertNoSecretInHarness(
  h: HarnessLike, page: Page | null | undefined, secrets: readonly string[], extra: Partial<SentinelScan> = {},
): Promise<void> {
  return assertNoSecret(secrets, harnessSecretScan(h, page, extra));
}
