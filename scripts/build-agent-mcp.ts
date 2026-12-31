#!/usr/bin/env node
// w114e39fb-m1 (A5): bundle the stdio MCP adapter and everything it imports into one file that
// runs without the repository. `node scripts/build-agent-mcp.ts [outDir]`; default dist/agent-mcp.
// The file carries the licences of everything inside it; its SHA-256 is written next to it.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const repo = resolve(import.meta.dirname, "..");
const outDir = resolve(process.argv[2] ?? resolve(repo, "dist", "agent-mcp"));

const MIT = (copyright: string): string => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
/** Packages that exist only inside the SDK's own files and are not installed here. */
const NOT_INSTALLED: Readonly<Record<string, string>> = {
  "ajv-formats": MIT("Copyright (c) 2020 Evgeny Poberezkin"),
  "content-type": MIT("Copyright (c) 2015 Douglas Christopher Wilson"),
};

/** The packages of the bundled modules, and those a module says it carries itself (`//#region …`). */
function packagesIn(moduleIds: readonly string[]): string[] {
  const found = new Set<string>();
  for (const id of moduleIds) {
    const own = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1];
    if (own === undefined) continue;
    found.add(own);
    for (const inner of readFileSync(id, "utf8").matchAll(/^\/\/#region \S*\/node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+)\//gm)) {
      found.add(inner[1]!);
    }
  }
  return [...found].sort();
}

/** Fails the build rather than shipping a package without its licence. */
function licenceOf(name: string): string {
  const dir = join(repo, "node_modules", name);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f)).sort() : [];
  const text = files.length > 0 ? files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n") : NOT_INSTALLED[name];
  if (text === undefined) throw new Error(`no licence text for the bundled package ${name}`);
  return text;
}

const built = await build({
  configFile: false,
  root: repo,
  publicDir: false,
  logLevel: "warn",
  ssr: { noExternal: true },
  build: {
    ssr: "deploy/agent-mcp/relay-mcp.ts",
    outDir,
    emptyOutDir: false,
    target: "node22",
    minify: false,
    rolldownOptions: { output: { entryFileNames: "relay-mcp.mjs", codeSplitting: false } },
  },
});

const chunks = [built].flat().flatMap((r) => "output" in r ? r.output : []);
const moduleIds = chunks.flatMap((c) => c.type === "chunk" ? c.moduleIds : []);
const file = join(outDir, "relay-mcp.mjs");
const notices = packagesIn(moduleIds)
  .map((name) => `---- licence of ${name} ----\n${licenceOf(name).trimEnd()}`)
  .join("\n\n");
appendFileSync(file, `\n${notices.split("\n").map((line) => `// ${line}`.trimEnd()).join("\n")}\n`);
writeFileSync(`${file}.sha256`, `${createHash("sha256").update(readFileSync(file)).digest("hex")}  relay-mcp.mjs\n`);
