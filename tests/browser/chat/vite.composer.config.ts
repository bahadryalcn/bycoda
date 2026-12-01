import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { paneHostFixture } from "../support/paneHost";

// Bundle the actual Composer to avoid hundreds of development module requests.
export default defineConfig({
  plugins: [paneHostFixture(), react(), tailwindcss()],
  build: {
    outDir: "temp/build/browser-composer",
    emptyOutDir: false,
    rolldownOptions: {
      input: [
        "tests/browser/chat/composer-extras.html",
        "tests/browser/source-control/git-generation.html",
        "tests/browser/workspace/workspace-layout.html",
        "tests/browser/crews/crew-scene.html",
      ],
    },
  },
  preview: { host: "127.0.0.1", port: 1436, strictPort: true },
});
