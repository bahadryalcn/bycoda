import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { paneHostFixture } from "../support/paneHost";
export default defineConfig({
  plugins: [paneHostFixture("../sessions/session-usability-transport.tsx"), react(), tailwindcss()],
  build: {
    outDir: "temp/build/browser-session-usability",
    emptyOutDir: false,
    rolldownOptions: { input: "tests/browser/sessions/session-usability.html" },
  },
  preview: { host: "127.0.0.1", port: 1488, strictPort: true },
});
