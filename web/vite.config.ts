import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// The built client lands in ../dist/web, which the Node server serves as its static root.
export default defineConfig({
  root: "web",
  base: "./",
  plugins: [preact()],
  // a fresh id per build: main.tsx registers sw.js with it, so every deploy installs a new worker
  define: { __BUILD_ID__: JSON.stringify(String(Date.now())) },
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/ws": { target: "http://127.0.0.1:8787", ws: true },
    },
  },
});
