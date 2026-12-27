import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";
import { buildCommit, buildCommitPlugin } from "./buildcommit.ts";

const commit = buildCommit(undefined, process.env); // [lc109] HERDR_BUILD_COMMIT (release copy, no .git) or HEAD; 7 hex, undefined when neither is valid

// The built client lands in ../dist/web, which the Node server serves as its static root.
export default defineConfig({
  root: "web",
  base: "./",
  plugins: [preact(), buildCommitPlugin(fileURLToPath(new URL("../dist/build.json", import.meta.url)), commit)],
  // a fresh id per build: main.tsx registers sw.js with it, so every deploy installs a new worker
  define: { __BUILD_ID__: JSON.stringify(String(Date.now())), __BUILD_COMMIT__: JSON.stringify(commit ?? null) },
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/ws": { target: "http://127.0.0.1:8787", ws: true },
    },
  },
});
