import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { paneHostFixture } from "../support/paneHost";
export default defineConfig({
  plugins: [paneHostFixture(), react(), tailwindcss()],
  build: {
    outDir: "temp/build/browser-servers",
    emptyOutDir: false,
    rolldownOptions: { input: "tests/browser/terminal/servers.html" },
  },
  preview: { host: "127.0.0.1", port: 18518, strictPort: true },
});
