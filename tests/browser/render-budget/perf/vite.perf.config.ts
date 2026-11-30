import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { reactCompiler } from "../../../../scripts/build/react-compiler";
// @ts-expect-error -- untyped .mjs build helper, the same one the app's vite.config.ts imports
import { workerRuntimePlugins } from "../../../../scripts/build/worker-runtime.mjs";

// Same transform pipeline as the app (React, React Compiler, Tailwind, module workers), so a build of the
// fixture is minified, production React like the shipped renderer. The dev variant exists only for the
// separate render-count pass (react-scan needs development React). The runner passes the output folders.
const repository = fileURLToPath(new URL("../../../../", import.meta.url));

export default defineConfig({
  root: repository,
  plugins: [react(), reactCompiler(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("../../../../src", import.meta.url)) } },
  clearScreen: false,
  logLevel: "warn",
  define: { __BYCODA_BUILD_IDENTITY__: "null" },
  worker: { format: "es", plugins: workerRuntimePlugins },
  optimizeDeps: {
    entries: [
      "tests/browser/render-budget/perf/fixture.html",
      "tests/browser/render-budget/perf/fixture-scan.html",
    ],
    include: [
      "@tauri-apps/api/webviewWindow",
      "@tauri-apps/plugin-process",
      "@tauri-apps/plugin-updater",
      "zustand/vanilla",
    ],
  },
  build: {
    target: ["chrome107", "edge107", "firefox104", "safari16"],
    sourcemap: true,
    rolldownOptions: {
      input: { fixture: "tests/browser/render-budget/perf/fixture.html" },
    },
  },
  server: { host: "127.0.0.1", hmr: false, watch: null },
});
