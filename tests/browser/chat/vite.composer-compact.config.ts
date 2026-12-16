import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { paneHostFixture } from "../support/paneHost";
export default defineConfig({
  resolve: {
    alias: [
      {
        find: "../model/messageSuggestion",
        replacement: fileURLToPath(new URL("./messageSuggestion.fixture.ts", import.meta.url)),
      },
    ],
  },
  plugins: [paneHostFixture(), react(), tailwindcss()],
  build: {
    outDir: "temp/build/browser-composer-compact",
    emptyOutDir: false,
    rolldownOptions: { input: "tests/browser/chat/composer-compact.html" },
  },
  preview: { host: "127.0.0.1", port: 51510, strictPort: true },
});
